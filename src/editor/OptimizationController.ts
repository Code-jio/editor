import { reactive } from 'vue'

import { disposeCollectedModelResources } from '@/editor/ResourceRegistry'
import { OptimizationClient, sha256 } from '@/services/optimization/OptimizationClient'
import type { OptimizationIdentity } from '@/services/optimization/optimizationIdentity'
import { OPTIMIZATION_ID } from '@/services/optimization/optimizationIdentity'
import type { ExportArtifact, ImportedModel, ModelId, ModelView } from '@/types/editor'
import { optimizationDefaults } from '@/types/optimization'
import type { OptimizationDisplay, OptimizationParameters, OptimizationState, OptimizationView } from '@/types/optimization'

export interface OptimizationPorts {
  selectedModel(): ModelView | undefined
  isBlocked(): boolean
  hasDraft(): boolean
  prepare(): Promise<boolean>
  freeze(model: ModelView): Promise<ExportArtifact>
  parse(data: ArrayBuffer, identity: OptimizationIdentity, signal: AbortSignal): Promise<ImportedModel>
  preview(modelId: ModelId, model: ImportedModel): void
  clearPreview(): void
  setView(view: OptimizationView, display: OptimizationDisplay): void
  apply(modelId: ModelId, revision: number): boolean
  download(data: ArrayBuffer, fileName: string): Promise<void>
}

interface Baseline {
  modelId: ModelId
  revision: number
  rootUuid: string
  uuids: Set<string>
  assetId: string
  warnings: string[]
}

function unavailable(model: ModelView | undefined): string | null {
  if (!model) return '选择一个 GLB 或 glTF 模型。'
  if (model.source.format !== 'glb' && model.source.format !== 'gltf') return '当前优化仅支持 GLB / glTF。'
  if (model.warnings.some((warning) => warning.code === 'UNSUPPORTED_OPTIONAL_GLTF_EXTENSION')) {
    return '模型包含无法完整往返保存的 glTF 扩展，暂不能优化。'
  }
  let conflict = false
  model.root.traverse((object) => { if (Object.hasOwn(object.userData, OPTIMIZATION_ID)) conflict = true })
  return conflict ? `模型包含保留字段 ${OPTIMIZATION_ID}，请先更名。` : null
}

function delay(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const abort = () => { clearTimeout(timer); reject(signal.reason) }
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, 350)
    signal.addEventListener('abort', abort, { once: true })
  })
}

/** Owns request lifetimes and bytes. The engine owns every accepted preview. */
export class OptimizationController {
  readonly parameters = reactive<OptimizationParameters>({ ...optimizationDefaults })
  readonly state = reactive<OptimizationState>({
    status: 'idle', stage: '', error: null, modelName: '', eligible: false,
    unavailableReason: '选择一个 GLB 或 glTF 模型。', ktx2Available: false,
    baselineBytes: null, baselineRevision: null, result: null,
    view: 'result', display: 'material', autoPreview: true, applied: false,
  })
  private baseline: Baseline | null = null
  private artifact: ArrayBuffer | null = null
  private requestId = 0
  private jobId: string | null = null
  private abort: AbortController | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private disposed = false
  private applying = false

  constructor(private readonly ports: OptimizationPorts, private readonly client = new OptimizationClient()) {}

  private release(kind: 'assets' | 'jobs', id: string): void {
    // Cleanup is best effort when the service has stopped; it also expires its
    // own temporary assets. Never let a disconnected cleanup reject a UI event.
    void this.client.release(kind, id).catch(() => undefined)
  }

  private cancel(): number {
    ++this.requestId
    clearTimeout(this.timer)
    this.abort?.abort()
    this.abort = null
    if (this.jobId) this.release('jobs', this.jobId)
    this.jobId = null
    return this.requestId
  }

  syncSelection(): void {
    if (this.disposed) return
    const model = this.ports.selectedModel()
    this.state.modelName = model?.source.fileName ?? ''
    this.state.unavailableReason = unavailable(model)
    this.state.eligible = this.state.unavailableReason === null
    if (!this.baseline || this.applying) return
    if (model?.modelId !== this.baseline.modelId) {
      this.close()
    } else if (model.contentRevision !== this.baseline.revision || this.ports.hasDraft()) {
      this.cancel()
      this.ports.clearPreview()
      this.artifact = null
      this.state.status = 'stale'
      this.state.stage = '模型已修改，请重新建立基线。'
      this.state.applied = false
    }
  }

  async refreshService(): Promise<void> {
    try {
      const caps = await this.client.capabilities(AbortSignal.timeout(5000))
      if (!this.disposed) { this.state.ktx2Available = caps.ktx2Available; this.state.error = null }
    } catch (error) {
      if (!this.disposed) this.state.error = error instanceof Error ? error.message : String(error)
    }
  }

  async start(): Promise<void> {
    if (this.disposed || this.ports.isBlocked()) return
    this.close()
    const id = this.requestId
    const abort = new AbortController()
    this.abort = abort
    this.state.status = 'connecting'
    try {
      if (!await this.ports.prepare() || id !== this.requestId) {
        if (id === this.requestId) this.state.status = 'idle'
        return
      }
      const model = this.ports.selectedModel()
      const reason = unavailable(model)
      if (!model || reason) throw new Error(reason ?? '请选择模型。')
      const caps = await this.client.capabilities(abort.signal)
      if (id !== this.requestId) return
      this.state.ktx2Available = caps.ktx2Available
      this.state.status = 'freezing'
      this.state.stage = '正在保存当前编辑基线'
      const revision = model.contentRevision
      const uuids = new Set<string>()
      model.root.traverse((object) => uuids.add(object.uuid))
      const artifact = await this.ports.freeze(model)
      if (id !== this.requestId) return
      const selected = this.ports.selectedModel()
      if (selected?.modelId !== model.modelId || selected.contentRevision !== revision || this.ports.hasDraft() || this.ports.isBlocked()) {
        throw new Error('建立基线时模型发生变化，请重试。')
      }
      // A create request must return its owned ID even if the UI is cancelled.
      // Aborting after the server accepts it would leave an unreachable asset.
      const uploaded = await this.client.upload(artifact.data, AbortSignal.timeout(15_000))
      if (id !== this.requestId) { this.release('assets', uploaded.assetId); return }
      this.baseline = {
        modelId: model.modelId, revision, rootUuid: model.root.uuid, uuids, assetId: uploaded.assetId,
        warnings: model.source.gltfExtensions?.includes('KHR_texture_basisu')
          ? ['源 KTX2 纹理在编辑基线中解码为 PNG；再次选择压缩会重新编码。'] : [],
      }
      this.state.baselineBytes = artifact.data.byteLength
      this.state.baselineRevision = revision
      await this.run()
    } catch (error) {
      if (id === this.requestId) this.fail(error)
    }
  }

  updateParameters(patch: Partial<OptimizationParameters>): void {
    Object.assign(this.parameters, patch)
    if (this.disposed || !this.baseline || this.state.status === 'stale') return
    const rebase = this.state.applied
    this.cancel()
    this.ports.clearPreview()
    this.state.result = null
    this.artifact = null
    this.state.status = 'running'
    this.state.stage = '等待参数更新'
    this.timer = setTimeout(() => { void (rebase ? this.start() : this.run()) }, 400)
  }

  private async run(): Promise<void> {
    const baseline = this.baseline
    if (!baseline || this.disposed) return
    const id = this.cancel()
    const abort = new AbortController()
    this.abort = abort
    this.state.status = 'running'
    this.state.error = null
    this.state.applied = false
    this.state.stage = 'queued'
    try {
      let job = await this.client.createJob(baseline.assetId, baseline.revision, id, { ...this.parameters }, AbortSignal.timeout(15_000))
      if (id !== this.requestId) { this.release('jobs', job.jobId); return }
      this.jobId = job.jobId
      while (job.status === 'queued' || job.status === 'running') {
        this.state.stage = job.stage
        await delay(abort.signal)
        job = await this.client.job(job.jobId, abort.signal)
      }
      if (job.status !== 'completed' || !job.result) throw new Error(job.error ?? '优化未完成，请重试。')
      const result = job.result
      const ids = Object.values(result.identity)
      if (ids.length !== baseline.uuids.size || ids.some((uuid) => !baseline.uuids.has(uuid)) || new Set(ids).size !== ids.length) {
        throw new Error('优化改变了对象身份映射，已阻止应用。')
      }
      const bytes = await this.client.result(job.jobId, abort.signal)
      if (bytes.byteLength !== result.byteLength || await sha256(bytes) !== result.sha256) {
        throw new Error('优化产物校验失败，请重试。')
      }
      const imported = await this.ports.parse(bytes, { nodes: result.identity, rootUuid: baseline.rootUuid }, abort.signal)
      const model = this.ports.selectedModel()
      if (id !== this.requestId || model?.modelId !== baseline.modelId || model.contentRevision !== baseline.revision || this.ports.hasDraft()) {
        disposeCollectedModelResources(imported.resources)
        return
      }
      if (this.ports.isBlocked()) {
        disposeCollectedModelResources(imported.resources)
        throw new Error('当前编辑操作尚未结束，请结束操作后重试预览。')
      }
      this.ports.preview(baseline.modelId, imported)
      this.ports.setView(this.state.view, this.state.display)
      this.artifact = bytes
      this.state.result = { ...result, warnings: [...baseline.warnings, ...result.warnings] }
      this.state.status = 'ready'
      this.state.stage = 'completed'
    } catch (error) {
      if (id === this.requestId) this.fail(error)
    }
  }

  setView(view: OptimizationView): void {
    try {
      this.ports.setView(view, this.state.display)
      this.state.view = view
      this.state.error = null
    } catch (error) { this.state.error = error instanceof Error ? error.message : String(error) }
  }

  setDisplay(display: OptimizationDisplay): void {
    try {
      this.ports.setView(this.state.view, display)
      this.state.display = display
      this.state.error = null
    } catch (error) { this.state.error = error instanceof Error ? error.message : String(error) }
  }

  apply(): void {
    if (this.ports.isBlocked() || this.ports.hasDraft() || this.state.status !== 'ready' || this.state.applied || !this.baseline) return
    this.applying = true
    try {
      if (!this.ports.apply(this.baseline.modelId, this.baseline.revision)) throw new Error('模型已改变，请重新建立优化基线。')
      this.baseline.revision = this.ports.selectedModel()!.contentRevision
      this.state.applied = true
    } catch (error) { this.fail(error) }
    finally { this.applying = false }
  }

  async download(): Promise<void> {
    if (this.state.status !== 'ready' || !this.artifact) return
    try { await this.ports.download(this.artifact, this.state.modelName.replace(/\.(glb|gltf)$/i, '') + '-optimized.glb') }
    catch (error) { this.fail(error) }
  }

  close(): void {
    this.cancel()
    this.ports.clearPreview()
    if (this.baseline) this.release('assets', this.baseline.assetId)
    this.baseline = null
    this.artifact = null
    Object.assign(this.state, { status: 'idle', stage: '', error: null, result: null, baselineBytes: null, baselineRevision: null, applied: false })
  }

  dispose(): void { this.close(); this.disposed = true }

  private fail(error: unknown): void {
    this.ports.clearPreview()
    this.state.status = 'error'
    this.state.error = error instanceof Error ? error.message : String(error)
  }
}
