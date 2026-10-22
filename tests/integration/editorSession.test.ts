import { createPinia } from 'pinia'
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import {
  createEditorSession,
  type BeforeUnloadPort,
  type EditorSession,
} from '@/editor/createEditorSession'
import type {
  AdapterInput,
  AdapterResult,
  ModelImportAdapter,
} from '@/services/import/adapters/ModelImportAdapter'
import { OperationCancelled } from '@/services/import/ModelLoadQueue'
import type {
  DraftConfirmationContext,
  DraftResolution,
  ExportArtifact,
  ModelId,
  ObjectUuid,
  OperationToken,
  UserDataDraftWriteStamp,
} from '@/types/editor'
import type { JsonObject } from '@/types/json'
import type {
  ConfirmationGateway,
  DownloadPort,
} from '@/types/ports'

interface Deferred<T> {
  readonly promise: Promise<T>
  resolve(value: T): void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

async function waitFor(
  predicate: () => boolean,
  message: string,
): Promise<void> {
  const deadline = performance.now() + 3_000
  while (!predicate()) {
    if (performance.now() >= deadline) {
      throw new Error(message)
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }
}

class ControlledAdapter implements ModelImportAdapter {
  readonly formats = ['glb'] as const
  readonly calls: AdapterInput[] = []
  private readonly results: Array<Promise<AdapterResult>> = []

  enqueue(result: AdapterResult | Promise<AdapterResult>): void {
    this.results.push(Promise.resolve(result))
  }

  async parse(input: AdapterInput): Promise<AdapterResult> {
    this.calls.push(input)
    const result = this.results.shift()
    if (result === undefined) {
      throw new Error('No controlled adapter result was queued.')
    }
    return result
  }
}

class FakeConfirmationGateway implements ConfirmationGateway {
  readonly draftCalls: DraftConfirmationContext[] = []
  readonly dirtyCalls: ModelId[][] = []
  readonly warningCalls: ExportArtifact['warnings'][] = []
  draftResolution: DraftResolution = 'discard'
  discardDirty = true
  acceptWarnings = true
  draftFailure: unknown
  dirtyFailure: unknown
  warningFailure: unknown

  async resolveDraft(
    context: DraftConfirmationContext,
  ): Promise<DraftResolution> {
    this.draftCalls.push(context)
    if (this.draftFailure !== undefined) {
      throw this.draftFailure
    }
    return this.draftResolution
  }

  async confirmDiscardDirtyModels(
    modelIds: readonly ModelId[],
  ): Promise<boolean> {
    this.dirtyCalls.push([...modelIds])
    if (this.dirtyFailure !== undefined) {
      throw this.dirtyFailure
    }
    return this.discardDirty
  }

  async confirmExportWarnings(
    warnings: ExportArtifact['warnings'],
  ): Promise<boolean> {
    this.warningCalls.push([...warnings])
    if (this.warningFailure !== undefined) {
      throw this.warningFailure
    }
    return this.acceptWarnings
  }
}

class ControlledConfirmationGateway extends FakeConfirmationGateway {
  readonly draftGates: Deferred<DraftResolution>[] = []

  enqueueDraftGate(gate: Deferred<DraftResolution>): void {
    this.draftGates.push(gate)
  }

  override async resolveDraft(
    context: DraftConfirmationContext,
  ): Promise<DraftResolution> {
    this.draftCalls.push(context)
    const gate = this.draftGates.shift()
    if (gate === undefined) {
      throw new Error('No controlled draft confirmation was queued.')
    }
    return gate.promise
  }
}

class FakeDownloadPort implements DownloadPort {
  readonly calls: Array<{
    artifact: ExportArtifact
    token: OperationToken
  }> = []
  gate: Deferred<void> | undefined
  failure: unknown
  disposeFailure: unknown
  disposeCalls = 0

  async download(
    artifact: ExportArtifact,
    token: OperationToken,
  ): Promise<void> {
    this.calls.push({ artifact, token })
    if (this.gate !== undefined) {
      await this.gate.promise
    }
    if (this.failure !== undefined) {
      throw this.failure
    }
  }

  dispose(): void {
    this.disposeCalls += 1
    if (this.disposeFailure !== undefined) {
      throw this.disposeFailure
    }
  }
}

class FakeBeforeUnloadPort implements BeforeUnloadPort {
  readonly listeners = new Set<(event: BeforeUnloadEvent) => void>()
  addCalls = 0
  removeCalls = 0
  addFailure: unknown
  removeFailure: unknown

  addEventListener(
    _type: 'beforeunload',
    listener: (event: BeforeUnloadEvent) => void,
  ): void {
    this.addCalls += 1
    if (this.addFailure !== undefined) {
      throw this.addFailure
    }
    this.listeners.add(listener)
  }

  removeEventListener(
    _type: 'beforeunload',
    listener: (event: BeforeUnloadEvent) => void,
  ): void {
    this.removeCalls += 1
    if (this.removeFailure !== undefined) {
      throw this.removeFailure
    }
    this.listeners.delete(listener)
  }

  dispatch(): BeforeUnloadEvent {
    const event = new Event('beforeunload', {
      cancelable: true,
    }) as BeforeUnloadEvent
    for (const listener of [...this.listeners]) {
      listener(event)
    }
    return event
  }
}

function adapterResult(root: THREE.Object3D): AdapterResult {
  return { root, animations: [], warnings: [] }
}

function createModelRoot(name: string): THREE.Group {
  const root = new THREE.Group()
  root.name = name
  root.userData = { name }
  return root
}

function appendGlbs(session: EditorSession, ...names: string[]): void {
  session.appendFiles(
    names.map(
      (name) =>
        new File([new Uint8Array([1, 2, 3])], `${name}.glb`, {
          type: 'model/gltf-binary',
        }),
    ),
  )
}

function draftWriteStamp(
  session: EditorSession,
  sequence = session.store.userDataLocalWriteSequence + 1,
): UserDataDraftWriteStamp {
  const { selectedModelId, selectedUuid, userDataDraftRevision } =
    session.store
  if (selectedModelId === null || selectedUuid === null) {
    throw new Error('A selected object is required for a local draft write.')
  }
  return {
    draftRevision: userDataDraftRevision,
    sequence,
    modelId: selectedModelId,
    objectUuid: selectedUuid,
  }
}

function editStructuredDraft(
  session: EditorSession,
  value: JsonObject,
): boolean {
  return session.updateStructuredUserDataDraft(
    value,
    draftWriteStamp(session),
  )
}

function editJsonDraft(
  session: EditorSession,
  value: string,
): boolean {
  return session.updateJsonUserDataDraft(
    value,
    draftWriteStamp(session),
  )
}

function watchStoreWrites(session: EditorSession): Array<ReturnType<typeof vi.spyOn>> {
  const store = session.store
  return [
    vi.spyOn(store, 'setWorkspacePhase'),
    vi.spyOn(store, 'setQueuePhase'),
    vi.spyOn(store, 'setWorkspaceGeneration'),
    vi.spyOn(store, 'setModels'),
    vi.spyOn(store, 'setSceneTree'),
    vi.spyOn(store, 'setQueueItems'),
    vi.spyOn(store, 'setSelection'),
    vi.spyOn(store, 'clearSelection'),
    vi.spyOn(store, 'setDraftState'),
    vi.spyOn(store, 'resetDraft'),
    vi.spyOn(store, 'setOperationFlag'),
    vi.spyOn(store, 'addFeedback'),
  ]
}

async function waitForModels(
  session: EditorSession,
  count: number,
): Promise<void> {
  await waitFor(
    () =>
      session.store.models.length === count
      && session.store.queueItems.every(
        (item) => item.status !== 'loading' && item.status !== 'queued',
      ),
    `Expected ${count} committed models.`,
  )
}

function createHarness(options: {
  adapter?: ControlledAdapter
  confirmation?: FakeConfirmationGateway
  download?: FakeDownloadPort
  beforeUnload?: FakeBeforeUnloadPort
  exporter?: (
    input: THREE.Object3D | THREE.Object3D[],
  ) => Promise<ArrayBuffer>
  diagnostics?: (error: unknown) => void
  scheduleRender?: (callback: FrameRequestCallback) => number
  raycastTarget?: () => THREE.Object3D | undefined
  beforeImportPaint?: (signal?: AbortSignal) => Promise<void>
} = {}): {
  session: EditorSession
  adapter: ControlledAdapter
  confirmation: FakeConfirmationGateway
  download: FakeDownloadPort
  beforeUnload: FakeBeforeUnloadPort
} {
  const adapter = options.adapter ?? new ControlledAdapter()
  const confirmation =
    options.confirmation ?? new FakeConfirmationGateway()
  const download = options.download ?? new FakeDownloadPort()
  const beforeUnload = options.beforeUnload ?? new FakeBeforeUnloadPort()
  const session = createEditorSession({
    pinia: createPinia(),
    confirmation,
    download,
    beforeUnload,
    diagnosticReporter: options.diagnostics,
    beforeImportPaint: options.beforeImportPaint ?? (() => Promise.resolve()),
    importOptions: { adapters: [adapter] },
    exportOptions: {
      exporterFactory: () => ({
        parseAsync: async (input) =>
          options.exporter?.(input) ?? new ArrayBuffer(8),
      }),
    },
    engineOptions: {
      scheduleRender: options.scheduleRender,
      raycasterFactory:
        options.raycastTarget === undefined
          ? undefined
          : () => ({
              setFromCamera: () => undefined,
              intersectObjects: () => {
                const object = options.raycastTarget?.()
                return object === undefined ? [] : [{ object }]
              },
            }),
    },
  })

  return {
    session,
    adapter,
    confirmation,
    download,
    beforeUnload,
  }
}

describe('EditorSession transactions', () => {
  it('publishes loading before parsing and resumes only after the paint opportunity', async () => {
    const paint = deferred<void>()
    const harness = createHarness({ beforeImportPaint: () => paint.promise })
    harness.adapter.enqueue(adapterResult(createModelRoot('AfterPaint')))
    appendGlbs(harness.session, 'after-paint')
    expect(harness.session.store.queueItems[0]).toMatchObject({ status: 'loading', phase: 'reading' })
    expect(harness.adapter.calls).toHaveLength(0)
    paint.resolve()
    await waitForModels(harness.session, 1)
    expect(harness.adapter.calls).toHaveLength(1)
    harness.session.dispose()
  })

  it.each(['clear', 'dispose'] as const)('does not begin stale parsing after %s during the paint opportunity', async (operation) => {
    const paint = deferred<void>()
    let signal: AbortSignal | undefined
    const harness = createHarness({ beforeImportPaint: (value) => {
      signal = value
      return paint.promise
    } })
    harness.adapter.enqueue(adapterResult(createModelRoot('StalePaint')))
    appendGlbs(harness.session, 'stale-paint')
    expect(harness.adapter.calls).toHaveLength(0)
    if (operation === 'clear') await harness.session.clearWorkspace()
    else harness.session.dispose()
    expect(signal?.aborted).toBe(true)
    paint.resolve()
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(harness.adapter.calls).toHaveLength(0)
    expect(harness.session.store.models).toHaveLength(0)
    if (operation === 'clear') {
      expect(harness.session.store.queueItems[0]?.status).toBe('cancelled')
      harness.session.dispose()
    }
  })

  it('allows discarding an invalid draft without applying it during undo', async () => {
    const harness = createHarness()
    const root = createModelRoot('InvalidGuard')
    harness.adapter.enqueue(adapterResult(root))
    appendGlbs(harness.session, 'invalid-guard')
    await waitForModels(harness.session, 1)
    editStructuredDraft(harness.session, { value: 1 })
    await harness.session.applyUserDataDraft()
    await harness.session.requestEditorMode('json')
    editJsonDraft(harness.session, '{invalid')
    harness.confirmation.draftResolution = 'apply'
    expect(await harness.session.undo()).toBe(false)
    expect(root.userData).toEqual({ value: 1 })
    harness.confirmation.draftResolution = 'discard'
    expect(await harness.session.undo()).toBe(true)
    expect(root.userData).toEqual({ name: 'InvalidGuard' })
    expect(harness.session.store.validationIssues).toEqual([])
    harness.session.dispose()
  })

  it('applies a dirty draft before undo and then redoes that applied edit', async () => {
    const harness = createHarness()
    const root = createModelRoot('ApplyGuard')
    harness.adapter.enqueue(adapterResult(root))
    appendGlbs(harness.session, 'apply-guard')
    await waitForModels(harness.session, 1)
    editStructuredDraft(harness.session, { value: 1 })
    await harness.session.applyUserDataDraft()
    editStructuredDraft(harness.session, { value: 2 })
    harness.confirmation.draftResolution = 'apply'
    expect(await harness.session.undo()).toBe(true)
    expect(root.userData).toEqual({ value: 1 })
    expect(await harness.session.redo()).toBe(true)
    expect(root.userData).toEqual({ value: 2 })
    harness.session.dispose()
  })

  it('does not replay or discard a draft after export starts during its confirmation', async () => {
    const confirmation = new ControlledConfirmationGateway()
    const historyGate = deferred<DraftResolution>()
    const exportGate = deferred<DraftResolution>()
    confirmation.enqueueDraftGate(historyGate)
    confirmation.enqueueDraftGate(exportGate)
    const harness = createHarness({ confirmation })
    const root = createModelRoot('ExportGuard')
    harness.adapter.enqueue(adapterResult(root))
    appendGlbs(harness.session, 'export-guard')
    await waitForModels(harness.session, 1)
    editStructuredDraft(harness.session, { value: 1 })
    await harness.session.applyUserDataDraft()
    editStructuredDraft(harness.session, { value: 2 })
    const undo = harness.session.undo()
    await waitFor(() => confirmation.draftCalls.length === 1, 'history guard')
    const exported = harness.session.exportAll()
    expect(await harness.session.undo()).toBe(false)
    historyGate.resolve('discard')
    expect(await undo).toBe(false)
    expect(root.userData).toEqual({ value: 1 })
    expect(harness.session.store.userDataDraft).toEqual({ value: 2 })
    await waitFor(() => confirmation.draftCalls.length === 2, 'export guard')
    exportGate.resolve('cancel')
    await exported
    harness.session.dispose()
  })

  it('rejects queued history across clear and releases history after dispose', async () => {
    const harness = createHarness()
    const root = createModelRoot('ClearHistory')
    harness.adapter.enqueue(adapterResult(root))
    appendGlbs(harness.session, 'clear-history')
    await waitForModels(harness.session, 1)
    editStructuredDraft(harness.session, { value: 1 })
    await harness.session.applyUserDataDraft()
    const cleared = harness.session.clearWorkspace()
    expect(await harness.session.undo()).toBe(false)
    await cleared
    expect(harness.session.store.historyState).toEqual({ canUndo: false, canRedo: false })
    harness.session.dispose()
    expect(await harness.session.redo()).toBe(false)
  })

  it('preserves newer draft writes while a history confirmation is open', async () => {
    const confirmation = new ControlledConfirmationGateway()
    const gate = deferred<DraftResolution>()
    confirmation.enqueueDraftGate(gate)
    const harness = createHarness({ confirmation })
    const root = createModelRoot('StaleHistoryGuard')
    harness.adapter.enqueue(adapterResult(root))
    appendGlbs(harness.session, 'stale-history')
    await waitForModels(harness.session, 1)
    editStructuredDraft(harness.session, { value: 1 })
    await harness.session.applyUserDataDraft()
    editStructuredDraft(harness.session, { value: 2 })
    const undo = harness.session.undo()
    await waitFor(() => confirmation.draftCalls.length === 1, 'history guard')
    const staleStamp = draftWriteStamp(harness.session)
    expect(harness.session.updateStructuredUserDataDraft({ value: 3 }, staleStamp)).toBe(false)
    harness.session.store.setDraftState({
      baseline: { value: 1 }, draft: { value: 4 }, jsonText: '{"value":4}',
      editorMode: 'json', dirty: true, validationIssues: [],
    })
    gate.resolve('discard')
    expect(await undo).toBe(false)
    expect(root.userData).toEqual({ value: 1 })
    expect(harness.session.store.userDataDraft).toEqual({ value: 4 })
    harness.session.dispose()
  })

  it('recovers the inspector after a history observer Store write fails', async () => {
    const harness = createHarness({ diagnostics: () => undefined })
    const root = createModelRoot('HistoryRecovery')
    root.userData = { value: 0 }
    harness.adapter.enqueue(adapterResult(root))
    appendGlbs(harness.session, 'history-recovery')
    await waitForModels(harness.session, 1)
    editStructuredDraft(harness.session, { value: 1 })
    await harness.session.applyUserDataDraft()
    harness.session.store.setDraftState = vi.fn(() => { throw new Error('observer failed') })
    expect(await harness.session.undo()).toBe(true)
    expect(root.userData).toEqual({ value: 0 })
    expect(harness.session.store.userDataDraft).toEqual({ value: 0 })
    expect(harness.session.store.historyState.canRedo).toBe(true)
    harness.session.dispose()
  })

  it('undoes applied metadata through the draft guard and refreshes inspector, tree, and exported state', async () => {
    const harness = createHarness()
    const root = createModelRoot('History')
    root.userData = { value: 0 }
    harness.adapter.enqueue(adapterResult(root))
    appendGlbs(harness.session, 'history')
    await waitForModels(harness.session, 1)
    editStructuredDraft(harness.session, { value: 1 })
    await harness.session.applyUserDataDraft()
    await harness.session.exportAll()
    editStructuredDraft(harness.session, { value: 2, extra: true })
    await harness.session.applyUserDataDraft()
    editStructuredDraft(harness.session, { value: 3 })
    harness.confirmation.draftResolution = 'cancel'
    expect(await harness.session.undo()).toBe(false)
    expect(harness.session.store.userDataDraft).toEqual({ value: 3 })
    harness.confirmation.draftResolution = 'discard'
    expect(await harness.session.undo()).toBe(true)
    expect(root.userData).toEqual({ value: 1 })
    expect(harness.session.store.userDataBaseline).toEqual({ value: 1 })
    expect(harness.session.store.models[0]?.isDirty).toBe(false)
    expect(harness.session.store.operationAvailability.canRedo).toBe(true)
    expect(await harness.session.redo()).toBe(true)
    expect(root.userData).toEqual({ value: 2, extra: true })
    expect(harness.session.store.models[0]?.isDirty).toBe(true)
    harness.session.dispose()
  })

  it('loads serially and lets only the first committed model take selection', async () => {
    const firstGate = deferred<AdapterResult>()
    const firstRoot = createModelRoot('First')
    const secondRoot = createModelRoot('Second')
    const harness = createHarness()
    harness.adapter.enqueue(firstGate.promise)
    harness.adapter.enqueue(adapterResult(secondRoot))

    appendGlbs(harness.session, 'first', 'second')
    await waitFor(
      () => harness.adapter.calls.length === 1,
      'The first import did not start.',
    )
    expect(harness.adapter.calls).toHaveLength(1)

    firstGate.resolve(adapterResult(firstRoot))
    await waitForModels(harness.session, 2)

    expect(harness.adapter.calls.map((call) => call.item.mainFile.displayName))
      .toEqual(['first.glb', 'second.glb'])
    expect(harness.session.store.models.map((model) => model.displayName))
      .toEqual(['First', 'Second'])
    expect(harness.session.store.models.map((model) => model.byteLength))
      .toEqual([3, 3])
    expect(harness.session.store.selectedUuid).toBe(firstRoot.uuid)
    expect(harness.session.store.selectedUuid).not.toBe(secondRoot.uuid)
    expect(harness.session.store.sceneTree[0]?.children).toHaveLength(2)
  })

  it('synchronizes selected-part transform capability, mode, disablement, reset, and dirty revision', async () => {
    const root = createModelRoot('Assembly')
    const part = new THREE.Mesh(
      new THREE.BoxGeometry(),
      new THREE.MeshBasicMaterial(),
    )
    part.name = 'MovablePart'
    part.position.set(1, 2, 3)
    root.add(part)
    const originalPosition = part.position.clone()
    const harness = createHarness()
    harness.adapter.enqueue(adapterResult(root))

    appendGlbs(harness.session, 'assembly')
    await waitForModels(harness.session, 1)
    expect(harness.session.store.selectedTransformable).toBe(false)

    expect(
      await harness.session.requestSelection(part.uuid as ObjectUuid),
    ).toBe(true)
    expect(harness.session.store.selectedTransformable).toBe(true)
    expect(harness.session.store.selectedTransformResettable).toBe(false)

    harness.session.setTransformMode('scale')
    expect(harness.session.store.transformMode).toBe('scale')

    harness.session.setTransformInteractionEnabled(false)
    part.position.set(9, 8, 7)
    expect(harness.session.resetSelectedTransform()).toBe(false)
    expect(part.position.toArray()).toEqual([9, 8, 7])

    harness.session.setTransformInteractionEnabled(true)
    expect(harness.session.resetSelectedTransform()).toBe(true)
    expect(part.position.equals(originalPosition)).toBe(true)
    expect(harness.session.store.models[0]?.contentRevision).toBe(1)
    expect(harness.session.store.models[0]?.isDirty).toBe(true)
    expect(harness.session.store.selectedTransformResettable).toBe(false)

    expect(
      await harness.session.requestSelection(root.uuid as ObjectUuid),
    ).toBe(true)
    expect(harness.session.store.selectedTransformable).toBe(false)
    harness.session.dispose()
  })

  it('shares one draft guard across tree and viewport apply, discard, cancel, and invalid JSON branches', async () => {
    const root = createModelRoot('DraftRoot')
    const first = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial(),
    )
    first.name = 'FirstChild'
    first.userData = { value: 'old' }
    const second = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial(),
    )
    second.name = 'SecondChild'
    root.add(first, second)
    const harness = createHarness({
      raycastTarget: () => second,
    })
    harness.adapter.enqueue(adapterResult(root))
    appendGlbs(harness.session, 'draft')
    await waitForModels(harness.session, 1)

    expect(
      await harness.session.requestSelection(first.uuid as ObjectUuid),
    ).toBe(true)
    editStructuredDraft(harness.session, { value: 'cancelled' })
    harness.confirmation.draftResolution = 'cancel'
    expect(
      await harness.session.requestSelection(second.uuid as ObjectUuid),
    ).toBe(false)
    expect(harness.session.store.selectedUuid).toBe(first.uuid)

    harness.confirmation.draftResolution = 'discard'
    const viewport = document.createElement('div')
    Object.defineProperties(viewport, {
      clientWidth: { value: 100 },
      clientHeight: { value: 100 },
    })
    harness.session.mountViewport(viewport)
    const canvas = viewport.querySelector('canvas')
    if (canvas !== null) {
      canvas.getBoundingClientRect = () =>
        new DOMRect(0, 0, 100, 100)
    }
    expect(
      await harness.session.requestViewportSelection(10, 10),
    ).toBe(true)
    expect(harness.session.store.selectedUuid).toBe(second.uuid)
    expect(first.userData).toEqual({ value: 'old' })

    expect(
      await harness.session.requestSelection(first.uuid as ObjectUuid),
    ).toBe(true)
    editStructuredDraft(harness.session, { value: 'applied' })
    harness.confirmation.draftResolution = 'apply'
    expect(
      await harness.session.requestSelection(second.uuid as ObjectUuid),
    ).toBe(true)
    expect(first.userData).toEqual({ value: 'applied' })

    expect(
      await harness.session.requestSelection(first.uuid as ObjectUuid),
    ).toBe(true)
    editJsonDraft(harness.session, '{"value":')
    expect(await harness.session.requestEditorMode('form')).toBe(false)
    expect(
      await harness.session.requestViewportSelection(10, 10),
    ).toBe(false)
    expect(harness.session.store.selectedUuid).toBe(first.uuid)
  })

  it('commits local draft edits once and rejects stale causal stamps', async () => {
    const root = createModelRoot('CausalDraftRoot')
    const child = new THREE.Group()
    child.name = 'CausalDraftChild'
    child.userData = { value: 'child' }
    root.add(child)
    const harness = createHarness()
    harness.adapter.enqueue(adapterResult(root))
    appendGlbs(harness.session, 'causal-draft')
    await waitForModels(harness.session, 1)

    const firstStamp = draftWriteStamp(harness.session)
    expect(
      harness.session.updateStructuredUserDataDraft(
        { value: 'first' },
        firstStamp,
      ),
    ).toBe(true)
    expect(
      harness.session.updateStructuredUserDataDraft(
        { value: 'duplicate' },
        firstStamp,
      ),
    ).toBe(false)
    expect(harness.session.store.userDataDraft).toEqual({
      value: 'first',
    })

    const invalidFormStamp = draftWriteStamp(harness.session)
    expect(
      harness.session.updateInvalidUserDataDraft(
        [
          {
            path: '$.value',
            code: 'UNSUPPORTED_TYPE',
            severity: 'error',
            message: 'Invalid local form value.',
          },
        ],
        invalidFormStamp,
      ),
    ).toBe(true)
    expect(harness.session.store.userDataDraftDirty).toBe(true)
    expect(harness.beforeUnload.dispatch().defaultPrevented).toBe(true)
    expect(
      await harness.session.requestSelection(child.uuid as ObjectUuid),
    ).toBe(false)

    harness.session.discardUserDataDraft()
    const invalidJsonStamp = draftWriteStamp(harness.session)
    expect(
      harness.session.updateJsonUserDataDraft(
        '{"value":',
        invalidJsonStamp,
      ),
    ).toBe(true)
    expect(harness.session.store.userDataJsonText).toBe('{"value":')
    expect(harness.session.store.validationIssues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ severity: 'error' }),
      ]),
    )

    expect(await harness.session.requestSelection(
      child.uuid as ObjectUuid,
    )).toBe(false)
    harness.session.discardUserDataDraft()
    expect(
      await harness.session.requestSelection(child.uuid as ObjectUuid),
    ).toBe(true)
    expect(
      harness.session.updateStructuredUserDataDraft(
        { value: 'late-root-write' },
        invalidJsonStamp,
      ),
    ).toBe(false)
    expect(harness.session.store.userDataDraft).toEqual({
      value: 'child',
    })
  })

  it('rejects draft writes while export or destructive operations own the workspace', async () => {
    const root = createModelRoot('OperationOwnedDraft')
    const harness = createHarness()
    harness.adapter.enqueue(adapterResult(root))
    appendGlbs(harness.session, 'operation-owned-draft')
    await waitForModels(harness.session, 1)

    harness.session.store.setWorkspacePhase('exporting')
    expect(
      harness.session.updateStructuredUserDataDraft(
        { value: 'during-export' },
        draftWriteStamp(harness.session),
      ),
    ).toBe(false)

    harness.session.store.setWorkspacePhase('ready')
    harness.session.store.setOperationFlag('isRemovingModel', true)
    expect(
      harness.session.updateJsonUserDataDraft(
        '{"value":"during-remove"}',
        draftWriteStamp(harness.session),
      ),
    ).toBe(false)
    expect(
      harness.session.updateInvalidUserDataDraft(
        [
          {
            path: '$',
            code: 'UNSUPPORTED_TYPE',
            severity: 'error',
            message: 'Blocked invalid edit.',
          },
        ],
        draftWriteStamp(harness.session),
      ),
    ).toBe(false)
  })

  it('rolls selection back when the Store commit fails and cannot apply the target draft to the old object', async () => {
    const root = createModelRoot('SelectionTransaction')
    const first = new THREE.Group()
    first.name = 'OldSelection'
    first.userData = { owner: 'old' }
    const second = new THREE.Group()
    second.name = 'RejectedSelection'
    second.userData = { owner: 'target' }
    root.add(first, second)
    const diagnostics: unknown[] = []
    const harness = createHarness({
      diagnostics: (error) => diagnostics.push(error),
    })
    harness.adapter.enqueue(adapterResult(root))
    appendGlbs(harness.session, 'selection-transaction')
    await waitForModels(harness.session, 1)
    expect(
      await harness.session.requestSelection(first.uuid as ObjectUuid),
    ).toBe(true)

    const store = harness.session.store
    const oldDraft = JSON.parse(
      JSON.stringify(store.userDataDraft),
    ) as Record<string, unknown>
    const originalSetSelection = store.setSelection
    const originalSetDraftState = store.setDraftState
    const setDraftState = vi.fn(originalSetDraftState)
    store.setSelection = () => {
      throw new Error('selection Store commit failed')
    }
    store.setDraftState = setDraftState

    expect(
      await harness.session.requestSelection(second.uuid as ObjectUuid),
    ).toBe(false)
    expect(setDraftState).not.toHaveBeenCalled()
    expect(store.selectedUuid).toBe(first.uuid)
    expect(store.userDataDraft).toEqual(oldDraft)
    expect(store.feedback).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'error',
          detail: expect.stringContaining('selection Store commit failed'),
        }),
      ]),
    )

    store.setSelection = originalSetSelection
    store.setDraftState = originalSetDraftState
    editStructuredDraft(harness.session, { owner: 'applied-old' })
    expect(await harness.session.applyUserDataDraft()).toBe(true)
    expect(first.userData).toEqual({ owner: 'applied-old' })
    expect(second.userData).toEqual({ owner: 'target' })
    expect(diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: 'selection Store commit failed',
        }),
      ]),
    )

    const rollbackFailure = new Error('selection rollback failed')
    const selectedUuid = store.selectedUuid
    Object.defineProperty(store, 'selectedUuid', {
      configurable: true,
      get: () => selectedUuid,
      set: () => {
        throw rollbackFailure
      },
    })
    store.setSelection = () => {
      throw new Error('second selection commit failed')
    }
    expect(
      await harness.session.requestSelection(second.uuid as ObjectUuid),
    ).toBe(false)
    expect(diagnostics.at(-1)).toBeInstanceOf(AggregateError)
    expect((diagnostics.at(-1) as AggregateError).errors).toEqual(
      expect.arrayContaining([rollbackFailure]),
    )
    expect(store.feedback.at(-1)?.detail).toContain(
      'selection rollback failed',
    )
  })

  it('serializes concurrent selection guards and never lets an old discard touch a newly selected draft', async () => {
    const root = createModelRoot('ConcurrentSelection')
    const first = new THREE.Group()
    first.name = 'First'
    first.userData = { owner: 'first' }
    const second = new THREE.Group()
    second.name = 'Second'
    second.userData = { owner: 'second' }
    const third = new THREE.Group()
    third.name = 'Third'
    third.userData = { owner: 'third' }
    root.add(first, second, third)

    const confirmation = new ControlledConfirmationGateway()
    const firstGate = deferred<DraftResolution>()
    const secondGate = deferred<DraftResolution>()
    confirmation.enqueueDraftGate(firstGate)
    confirmation.enqueueDraftGate(secondGate)
    const harness = createHarness({ confirmation })
    harness.adapter.enqueue(adapterResult(root))
    appendGlbs(harness.session, 'concurrent-selection')
    await waitForModels(harness.session, 1)
    await harness.session.requestSelection(first.uuid as ObjectUuid)
    editStructuredDraft(harness.session, {
      owner: 'pending-first',
    })

    const originalSetDraftState = harness.session.store.setDraftState
    let injectedSecondDraft = false
    harness.session.store.setDraftState = (draftState) => {
      originalSetDraftState(draftState)
      if (
        !injectedSecondDraft
        && harness.session.store.selectedUuid === second.uuid
      ) {
        injectedSecondDraft = true
        editStructuredDraft(harness.session, {
          owner: 'pending-second',
        })
      }
    }

    const selectSecond = harness.session.requestSelection(
      second.uuid as ObjectUuid,
    )
    const selectThird = harness.session.requestSelection(
      third.uuid as ObjectUuid,
    )
    await waitFor(
      () => confirmation.draftCalls.length > 0,
      'The first draft guard did not start.',
    )

    expect(confirmation.draftCalls).toHaveLength(1)
    expect(confirmation.draftCalls[0]?.currentUuid).toBe(first.uuid)

    firstGate.resolve('discard')
    await expect(selectSecond).resolves.toBe(true)
    await waitFor(
      () => confirmation.draftCalls.length === 2,
      'The queued selection did not re-evaluate the new draft.',
    )
    expect(confirmation.draftCalls[1]?.currentUuid).toBe(second.uuid)
    expect(harness.session.store.userDataDraft).toEqual({
      owner: 'pending-second',
    })

    secondGate.resolve('cancel')
    await expect(selectThird).resolves.toBe(false)
    expect(harness.session.store.selectedUuid).toBe(second.uuid)
    expect(harness.session.store.userDataDraft).toEqual({
      owner: 'pending-second',
    })
    expect(harness.session.store.userDataDraftDirty).toBe(true)
  })

  it('serializes selected, explicit, and all exports and rejects stale completion', async () => {
    const firstRoot = createModelRoot('ExportFirst')
    const secondRoot = createModelRoot('ExportSecond')
    const exportGate = deferred<ArrayBuffer>()
    const exportedInputs: THREE.Object3D[][] = []
    const harness = createHarness({
      exporter: async (input) => {
        exportedInputs.push(Array.isArray(input) ? input : [input])
        if (exportedInputs.length === 1) {
          return exportGate.promise
        }
        return new ArrayBuffer(8)
      },
    })
    harness.adapter.enqueue(adapterResult(firstRoot))
    harness.adapter.enqueue(adapterResult(secondRoot))
    appendGlbs(harness.session, 'export-first', 'export-second')
    await waitForModels(harness.session, 2)

    editStructuredDraft(harness.session, { edited: true })
    await harness.session.applyUserDataDraft()
    const firstExport = harness.session.exportSelectedModel()
    await waitFor(
      () => exportedInputs.length === 1,
      'The first export did not start.',
    )
    await expect(harness.session.exportAll()).rejects.toThrow(/progress/iu)
    exportGate.resolve(new ArrayBuffer(8))
    await firstExport
    expect(harness.download.calls[0]?.token.operationId).toMatch(/^export-/u)
    expect(harness.session.store.models[0]?.isDirty).toBe(false)

    await harness.session.exportModel(
      harness.session.store.models[1]!.modelId,
    )
    await harness.session.exportAll()
    expect(exportedInputs.map((roots) => roots.length)).toEqual([1, 1, 2])
    expect(
      new Set(
        harness.download.calls.map((call) => call.token.operationId),
      ).size,
    ).toBe(3)

    const staleGate = deferred<void>()
    harness.download.gate = staleGate
    const staleExport = harness.session.exportAll()
    await waitFor(
      () => harness.download.calls.length === 4,
      'The stale download did not start.',
    )
    await harness.session.clearWorkspace()
    staleGate.resolve()
    await expect(staleExport).rejects.toBeInstanceOf(OperationCancelled)
    expect(harness.session.store.models).toEqual([])
  })

  it('coalesces duplicate model-removal requests before the queued transaction starts', async () => {
    const firstRoot = createModelRoot('RemoveOnceFirst')
    const secondRoot = createModelRoot('RemoveOnceSecond')
    const harness = createHarness()
    harness.adapter.enqueue(adapterResult(firstRoot))
    harness.adapter.enqueue(adapterResult(secondRoot))
    appendGlbs(harness.session, 'remove-once-first', 'remove-once-second')
    await waitForModels(harness.session, 2)

    const removal = harness.session.removeSelectedModel()
    const duplicate = harness.session.removeSelectedModel()
    await Promise.all([removal, duplicate])

    expect(duplicate).toBe(removal)
    expect(harness.session.store.models.map((model) => model.displayName))
      .toEqual(['RemoveOnceSecond'])
  })

  it('coalesces duplicate workspace clears into one generation change', async () => {
    const root = createModelRoot('ClearOnce')
    const harness = createHarness()
    harness.adapter.enqueue(adapterResult(root))
    appendGlbs(harness.session, 'clear-once')
    await waitForModels(harness.session, 1)
    const generation = harness.session.store.workspaceGeneration

    const clearing = harness.session.clearWorkspace()
    const duplicate = harness.session.clearWorkspace()
    await Promise.all([clearing, duplicate])

    expect(duplicate).toBe(clearing)
    expect(harness.session.store.workspaceGeneration).toBe(generation + 1)
    expect(harness.session.store.models).toEqual([])
  })

  it('confirms dirty removal and selects a neighboring model only after commit', async () => {
    const firstRoot = createModelRoot('RemoveFirst')
    const secondRoot = createModelRoot('RemoveSecond')
    const harness = createHarness()
    harness.adapter.enqueue(adapterResult(firstRoot))
    harness.adapter.enqueue(adapterResult(secondRoot))
    appendGlbs(harness.session, 'remove-first', 'remove-second')
    await waitForModels(harness.session, 2)

    editStructuredDraft(harness.session, { dirty: true })
    await harness.session.applyUserDataDraft()
    harness.confirmation.discardDirty = false
    await harness.session.removeSelectedModel()
    expect(harness.session.store.models).toHaveLength(2)

    harness.confirmation.discardDirty = true
    await harness.session.removeSelectedModel()
    expect(harness.session.store.models).toHaveLength(1)
    expect(harness.session.store.models[0]?.displayName).toBe('RemoveSecond')
    expect(harness.session.store.selectedUuid).toBe(secondRoot.uuid)
    expect(harness.confirmation.dirtyCalls).toHaveLength(2)
  })

  it('invalidates active import on clear, disposes late resources, and never resurrects it', async () => {
    const resultGate = deferred<AdapterResult>()
    const root = createModelRoot('Late')
    const geometry = new THREE.BufferGeometry()
    const material = new THREE.MeshBasicMaterial()
    const disposeGeometry = vi.spyOn(geometry, 'dispose')
    const disposeMaterial = vi.spyOn(material, 'dispose')
    root.add(new THREE.Mesh(geometry, material))
    const harness = createHarness()
    harness.adapter.enqueue(resultGate.promise)
    appendGlbs(harness.session, 'late')
    await waitFor(
      () => harness.adapter.calls.length === 1,
      'The active import did not start.',
    )
    const generation = harness.session.store.workspaceGeneration

    await harness.session.clearWorkspace()
    expect(harness.session.store.workspaceGeneration).toBe(generation + 1)
    resultGate.resolve(adapterResult(root))
    await waitFor(
      () => disposeGeometry.mock.calls.length === 1,
      'The stale imported resources were not disposed.',
    )

    expect(disposeGeometry).toHaveBeenCalledTimes(1)
    expect(disposeMaterial).toHaveBeenCalledTimes(1)
    expect(harness.session.store.models).toEqual([])
    expect(root.parent).toBeNull()
  })

  it('disposes only failed-import resources that no committed model still owns', async () => {
    const sharedGeometry = new THREE.BufferGeometry()
    sharedGeometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0, 0], 3),
    )
    sharedGeometry.setAttribute(
      'skinIndex',
      new THREE.Uint16BufferAttribute([0, 0, 0, 0], 4),
    )
    sharedGeometry.setAttribute(
      'skinWeight',
      new THREE.Float32BufferAttribute([1, 0, 0, 0], 4),
    )
    const sharedTexture = new THREE.Texture()
    const sharedMaterial = new THREE.MeshBasicMaterial({
      map: sharedTexture,
    })
    const sharedBone = new THREE.Bone()
    const sharedSkeleton = new THREE.Skeleton([sharedBone])
    const committedMesh = new THREE.SkinnedMesh(
      sharedGeometry,
      sharedMaterial,
    )
    committedMesh.add(sharedBone)
    committedMesh.bind(sharedSkeleton)
    const committedRoot = createModelRoot('CommittedResources')
    committedRoot.add(committedMesh)

    const newGeometry = new THREE.BufferGeometry()
    const newTexture = new THREE.Texture()
    const newMaterial = new THREE.MeshBasicMaterial({
      map: newTexture,
    })
    const failedRoot = createModelRoot('FailedResources')
    const sharingMesh = new THREE.SkinnedMesh(
      sharedGeometry,
      sharedMaterial,
    )
    sharingMesh.bind(sharedSkeleton)
    failedRoot.add(
      sharingMesh,
      new THREE.Mesh(newGeometry, newMaterial),
    )
    // Preserve the committed parent while making registration encounter an
    // already-owned object identity after collecting shared and new resources.
    failedRoot.children.push(committedMesh)

    const sharedDisposals = [
      vi.spyOn(sharedGeometry, 'dispose'),
      vi.spyOn(sharedTexture, 'dispose'),
      vi.spyOn(sharedMaterial, 'dispose'),
      vi.spyOn(sharedSkeleton, 'dispose'),
    ]
    const newDisposals = [
      vi.spyOn(newGeometry, 'dispose'),
      vi.spyOn(newTexture, 'dispose'),
      vi.spyOn(newMaterial, 'dispose'),
    ]
    const harness = createHarness()
    harness.adapter.enqueue(adapterResult(committedRoot))
    harness.adapter.enqueue(adapterResult(failedRoot))
    appendGlbs(harness.session, 'committed-resources', 'failed-resources')
    await waitFor(
      () =>
        harness.session.store.queueItems.some(
          (item) => item.status === 'failed',
        ),
      'The overlapping registration did not fail.',
    )

    for (const dispose of sharedDisposals) {
      expect(dispose).not.toHaveBeenCalled()
    }
    for (const dispose of newDisposals) {
      expect(dispose).toHaveBeenCalledTimes(1)
    }
    expect(harness.session.store.models).toHaveLength(1)

    harness.session.dispose()
    for (const dispose of sharedDisposals) {
      expect(dispose).toHaveBeenCalledTimes(1)
    }
    for (const dispose of newDisposals) {
      expect(dispose).toHaveBeenCalledTimes(1)
    }
  })

  it('prompts before unload only while dirty and disposes owned ports once', async () => {
    const root = createModelRoot('Unload')
    const harness = createHarness()

    expect(harness.beforeUnload.dispatch().defaultPrevented).toBe(false)
    harness.adapter.enqueue(adapterResult(root))
    appendGlbs(harness.session, 'unload')
    await waitForModels(harness.session, 1)
    expect(harness.beforeUnload.dispatch().defaultPrevented).toBe(false)

    editStructuredDraft(harness.session, { pending: true })
    expect(harness.beforeUnload.dispatch().defaultPrevented).toBe(true)
    harness.session.discardUserDataDraft()
    expect(harness.beforeUnload.dispatch().defaultPrevented).toBe(false)
    editStructuredDraft(harness.session, { committed: true })
    await harness.session.applyUserDataDraft()
    expect(harness.beforeUnload.dispatch().defaultPrevented).toBe(true)

    harness.session.dispose()
    harness.session.dispose()
    expect(harness.download.disposeCalls).toBe(1)
    expect(harness.beforeUnload.addCalls).toBe(1)
    expect(harness.beforeUnload.removeCalls).toBe(1)
    expect(harness.beforeUnload.listeners.size).toBe(0)
  })

  it('contains confirmation, download, Store-listener, registration, and render failures', async () => {
    const diagnostics: unknown[] = []
    const root = createModelRoot('Committed')
    const harness = createHarness({
      diagnostics: (error) => diagnostics.push(error),
      scheduleRender: () => {
        throw new Error('render schedule failed')
      },
    })
    harness.adapter.enqueue(adapterResult(root))
    appendGlbs(harness.session, 'committed')
    await waitForModels(harness.session, 1)
    expect(harness.session.store.models).toHaveLength(1)
    expect(diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ message: 'render schedule failed' }),
      ]),
    )

    const originalSetModels = harness.session.store.setModels
    harness.session.store.setModels = () => {
      throw new Error('store listener failed')
    }
    harness.adapter.enqueue(adapterResult(root))
    appendGlbs(harness.session, 'duplicate')
    await waitFor(
      () =>
        harness.session.store.queueItems.some(
          (item) => item.status === 'failed',
        ),
      'The duplicate registration did not fail transactionally.',
    )
    harness.session.store.setModels = originalSetModels
    expect(root.parent).not.toBeNull()
    expect(diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ message: 'store listener failed' }),
      ]),
    )

    editStructuredDraft(harness.session, { changed: true })
    harness.confirmation.draftFailure = new Error('confirmation failed')
    await expect(
      harness.session.requestSelection(null),
    ).rejects.toThrow('confirmation failed')
    expect(harness.session.store.selectedUuid).toBe(root.uuid)
    expect(harness.session.store.feedback).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'error',
          detail: expect.stringContaining('confirmation failed'),
        }),
      ]),
    )

    harness.confirmation.draftFailure = undefined
    await harness.session.applyUserDataDraft()
    harness.download.failure = new Error('download failed')
    await expect(harness.session.exportAll()).rejects.toThrow('download failed')
    expect(harness.session.store.feedback).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'error',
          detail: expect.stringContaining('download failed'),
        }),
      ]),
    )
    expect(harness.session.store.workspacePhase).toBe('ready')
    expect(harness.session.store.models[0]?.isDirty).toBe(true)
  })

  it('reports exporter and warning-confirmation failures without changing rejection semantics', async () => {
    const root = createModelRoot('ExportFailures')
    root.userData = {
      gltfExtensions: {
        EXT_example: { enabled: true },
      },
    }
    const exportFailure = new Error('export generation failed')
    const diagnostics: unknown[] = []
    const harness = createHarness({
      diagnostics: (error) => diagnostics.push(error),
      exporter: async () => {
        throw exportFailure
      },
    })
    harness.adapter.enqueue(adapterResult(root))
    appendGlbs(harness.session, 'export-failures')
    await waitForModels(harness.session, 1)

    harness.confirmation.warningFailure =
      new Error('warning confirmation failed')
    await expect(harness.session.exportAll()).rejects.toThrow(
      'warning confirmation failed',
    )
    expect(harness.session.store.feedback.at(-1)).toEqual(
      expect.objectContaining({
        detail: expect.stringContaining('warning confirmation failed'),
      }),
    )

    harness.confirmation.warningFailure = undefined
    await expect(harness.session.exportAll()).rejects.toThrow(
      'GLB generation failed',
    )
    expect(harness.session.store.feedback.at(-1)).toEqual(
      expect.objectContaining({
        detail: expect.stringContaining('GLB generation failed'),
      }),
    )

    const originalAddFeedback = harness.session.store.addFeedback
    harness.session.store.addFeedback = () => {
      throw new Error('feedback sink failed')
    }
    await expect(harness.session.exportAll()).rejects.toThrow(
      'GLB generation failed',
    )
    harness.session.store.addFeedback = originalAddFeedback
    expect(diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ message: 'feedback sink failed' }),
      ]),
    )
  })

  it.each([
    {
      name: 'selection',
      start: (
        session: EditorSession,
        childUuid: ObjectUuid,
      ): Promise<unknown> => session.requestSelection(childUuid),
      expected: false,
    },
    {
      name: 'model removal',
      start: (session: EditorSession): Promise<unknown> =>
        session.removeSelectedModel(),
      expected: undefined,
    },
    {
      name: 'workspace clearing',
      start: (session: EditorSession): Promise<unknown> =>
        session.clearWorkspace(),
      expected: undefined,
    },
    {
      name: 'editor-mode switching',
      start: (session: EditorSession): Promise<unknown> =>
        session.requestEditorMode('json'),
      expected: false,
    },
  ])('invalidates pending $name confirmation on dispose', async ({
    start,
    expected,
  }) => {
    const root = createModelRoot('DisposePending')
    const child = new THREE.Group()
    child.name = 'DisposeTarget'
    root.add(child)
    const confirmation = new ControlledConfirmationGateway()
    const gate = deferred<DraftResolution>()
    confirmation.enqueueDraftGate(gate)
    const harness = createHarness({ confirmation })
    harness.adapter.enqueue(adapterResult(root))
    appendGlbs(harness.session, 'dispose-pending')
    await waitForModels(harness.session, 1)
    editStructuredDraft(harness.session, { pending: true })

    const pending = start(
      harness.session,
      child.uuid as ObjectUuid,
    )
    await waitFor(
      () => confirmation.draftCalls.length === 1,
      'The pending confirmation did not start.',
    )
    harness.session.dispose()
    const postDisposeWrites = watchStoreWrites(harness.session)

    gate.resolve('discard')
    await expect(pending).resolves.toBe(expected)
    for (const write of postDisposeWrites) {
      expect(write).not.toHaveBeenCalled()
    }
  })

  it('keeps feedback formatting total for revoked proxies, throwing getters, and iterable aggregate errors', async () => {
    const root = createModelRoot('HostileFailures')
    const diagnostics: unknown[] = []
    const harness = createHarness({
      diagnostics: (error) => diagnostics.push(error),
    })
    harness.adapter.enqueue(adapterResult(root))
    appendGlbs(harness.session, 'hostile-failures')
    await waitForModels(harness.session, 1)

    const revoked = Proxy.revocable(new Error('revoked failure'), {})
    const revokedFailure = revoked.proxy
    revoked.revoke()
    const throwingFailure = new Proxy(new Error('throwing failure'), {
      get(target, property, receiver) {
        if (property === 'name' || property === 'message') {
          throw new Error(`blocked ${String(property)}`)
        }
        return Reflect.get(target, property, receiver)
      },
    })
    const iterableFailure = new AggregateError(
      [],
      'iterable aggregate',
    )
    Object.defineProperty(iterableFailure, 'errors', {
      value: new Set([
        new Error('nested iterable failure'),
        throwingFailure,
      ]),
    })
    let infiniteReads = 0
    const infiniteFailure = new AggregateError([], 'infinite aggregate')
    Object.defineProperty(infiniteFailure, 'errors', {
      value: {
        *[Symbol.iterator]() {
          while (true) {
            infiniteReads += 1
            yield new Error(`infinite failure ${infiniteReads}`)
          }
        },
      },
    })

    for (const failure of [
      revokedFailure,
      throwingFailure,
      infiniteFailure,
      iterableFailure,
    ]) {
      editStructuredDraft(harness.session, {
        failureIndex: diagnostics.length,
      })
      harness.confirmation.draftFailure = failure
      let caught: unknown
      try {
        await harness.session.requestSelection(null)
      } catch (error: unknown) {
        caught = error
      }

      expect(Object.is(caught, failure)).toBe(true)
      expect(harness.session.store.feedback.at(-1)).toEqual(
        expect.objectContaining({
          level: 'error',
          title: 'Selection confirmation failed',
          detail: expect.any(String),
        }),
      )
      expect((harness.session.store.feedback.at(-1)?.detail ?? '').length)
        .toBeGreaterThan(0)
    }
    expect(harness.session.store.feedback.at(-1)?.detail).toContain(
      'nested iterable failure',
    )
    expect(infiniteReads).toBe(32)
  })

  it('retries a transient critical Store commit after applying userData', async () => {
    const root = createModelRoot('TransientStoreCommit')
    root.userData = { value: 'old' }
    const harness = createHarness({ diagnostics: () => undefined })
    harness.adapter.enqueue(adapterResult(root))
    appendGlbs(harness.session, 'transient-store-commit')
    await waitForModels(harness.session, 1)
    editStructuredDraft(harness.session, { value: 'new' })

    const originalSetDraftState = harness.session.store.setDraftState
    const setDraftState = vi
      .fn(originalSetDraftState)
      .mockImplementationOnce(() => {
        throw new Error('transient draft Store failure')
      })
    harness.session.store.setDraftState = setDraftState

    await expect(harness.session.applyUserDataDraft()).resolves.toBe(true)
    expect(setDraftState).toHaveBeenCalledTimes(2)
    expect(root.userData).toEqual({ value: 'new' })
    expect(harness.session.store.userDataBaseline).toEqual({
      value: 'new',
    })
    expect(harness.session.store.userDataDraft).toEqual({ value: 'new' })
    expect(harness.session.store.userDataDraftDirty).toBe(false)
    expect(harness.session.store.models[0]?.isDirty).toBe(true)
    expect(harness.beforeUnload.dispatch().defaultPrevented).toBe(true)
  })

  it('compensates Engine and preserves the dirty draft when a critical Store commit permanently fails', async () => {
    const root = createModelRoot('PermanentStoreCommit')
    root.userData = { value: 'old' }
    const harness = createHarness({ diagnostics: () => undefined })
    harness.adapter.enqueue(adapterResult(root))
    appendGlbs(harness.session, 'permanent-store-commit')
    await waitForModels(harness.session, 1)
    editStructuredDraft(harness.session, { value: 'new' })

    harness.session.store.setDraftState = vi.fn(() => {
      throw new Error('permanent draft Store failure')
    })

    await expect(harness.session.applyUserDataDraft()).resolves.toBe(false)
    expect(root.userData).toEqual({ value: 'old' })
    expect(harness.session.store.userDataBaseline).toEqual({
      value: 'old',
    })
    expect(harness.session.store.userDataDraft).toEqual({ value: 'new' })
    expect(harness.session.store.userDataDraftDirty).toBe(true)
    expect(harness.session.store.models[0]?.isDirty).toBe(false)
    expect(harness.session.store.operationAvailability.canUndo).toBe(false)
    expect(harness.beforeUnload.dispatch().defaultPrevented).toBe(true)
    expect(harness.session.store.feedback.at(-1)).toEqual(
      expect.objectContaining({
        level: 'error',
        detail: expect.stringContaining('permanent draft Store failure'),
      }),
    )
  })

  it('re-reads Engine truth when Store commit and Engine compensation both fail', async () => {
    const root = createModelRoot('DoubleCommitFailure')
    let actualUserData: Record<string, unknown> = { value: 'old' }
    let userDataWrites = 0
    Object.defineProperty(root, 'userData', {
      configurable: true,
      get: () => actualUserData,
      set: (value: Record<string, unknown>) => {
        userDataWrites += 1
        if (userDataWrites > 1) {
          throw new Error('Engine compensation failed')
        }
        actualUserData = value
      },
    })
    const harness = createHarness({ diagnostics: () => undefined })
    harness.adapter.enqueue(adapterResult(root))
    appendGlbs(harness.session, 'double-commit-failure')
    await waitForModels(harness.session, 1)
    editStructuredDraft(harness.session, { value: 'new' })
    harness.session.store.setDraftState = vi.fn(() => {
      throw new Error('Store commit failed')
    })

    await expect(harness.session.applyUserDataDraft()).resolves.toBe(false)

    expect(root.userData).toEqual({ value: 'new' })
    expect(harness.session.store.userDataBaseline).toEqual({ value: 'new' })
    expect(harness.session.store.userDataDraft).toEqual({ value: 'new' })
    expect(harness.session.store.userDataDraftDirty).toBe(false)
    expect(harness.session.store.models[0]?.isDirty).toBe(true)
    expect(harness.beforeUnload.dispatch().defaultPrevented).toBe(true)
    expect(harness.session.store.feedback.at(-1)?.detail).toContain(
      'Engine compensation failed',
    )
  })

  it('does not continue apply recovery writes after diagnostics dispose the session', async () => {
    const root = createModelRoot('DisposeDuringApplyRecovery')
    const sessionReference: { current?: EditorSession } = {}
    let disposeOnDiagnostic = false
    let writesAtDispose:
      | {
          draftCalls: number
          flagCalls: number
          feedbackCount: number
          modelIds: ModelId[]
        }
      | undefined
    const harness = createHarness({
      diagnostics: () => {
        const currentSession = sessionReference.current
        if (!disposeOnDiagnostic || currentSession === undefined) {
          return
        }
        disposeOnDiagnostic = false
        currentSession.dispose()
        writesAtDispose = {
          draftCalls: setDraftState.mock.calls.length,
          flagCalls: setOperationFlag.mock.calls.length,
          feedbackCount: currentSession.store.feedback.length,
          modelIds: currentSession.store.models.map(
            (model) => model.modelId,
          ),
        }
      },
    })
    const session = harness.session
    sessionReference.current = session
    harness.adapter.enqueue(adapterResult(root))
    appendGlbs(session, 'dispose-during-apply-recovery')
    await waitForModels(session, 1)
    editStructuredDraft(session, { value: 'new' })
    const setDraftState = vi.fn(() => {
      throw new Error('trigger diagnostic disposal')
    })
    const setOperationFlag = vi.spyOn(session.store, 'setOperationFlag')
    session.store.setDraftState = setDraftState
    disposeOnDiagnostic = true

    await expect(session.applyUserDataDraft()).resolves.toBe(false)

    expect(writesAtDispose).toBeDefined()
    expect(setDraftState).toHaveBeenCalledTimes(
      writesAtDispose!.draftCalls,
    )
    expect(setOperationFlag).toHaveBeenCalledTimes(
      writesAtDispose!.flagCalls,
    )
    expect(session.store.feedback).toHaveLength(
      writesAtDispose!.feedbackCount,
    )
    expect(session.store.models.map((model) => model.modelId)).toEqual(
      writesAtDispose!.modelIds,
    )
  })

  it('cleans every constructed owner when beforeunload registration fails and never removes an unregistered listener', () => {
    const beforeUnload = new FakeBeforeUnloadPort()
    const download = new FakeDownloadPort()
    const primaryFailure = new Error('beforeunload registration failed')
    const cleanupFailure = new Error('download cleanup failed')
    beforeUnload.addFailure = primaryFailure
    download.disposeFailure = cleanupFailure

    let thrown: unknown
    try {
      createEditorSession({
        pinia: createPinia(),
        beforeUnload,
        download,
      })
    } catch (error: unknown) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(AggregateError)
    expect((thrown as AggregateError).errors).toEqual(
      expect.arrayContaining([primaryFailure, cleanupFailure]),
    )
    expect(download.disposeCalls).toBe(1)
    expect(beforeUnload.addCalls).toBe(1)
    expect(beforeUnload.removeCalls).toBe(0)
    expect(beforeUnload.listeners.size).toBe(0)
  })
})
