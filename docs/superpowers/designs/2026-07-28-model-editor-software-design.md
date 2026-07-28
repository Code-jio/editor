# Vue 3 Three.js 模型元数据编辑器软件设计方案

- 日期：2026-07-28
- 版本：1.0
- 状态：已确认，作为实现基线
- 上游需求：
  `../specs/2026-07-28-model-editor-design.md`
- 适用范围：Chrome / Edge 桌面端纯浏览器本地应用
- 技术栈：Vue 3、Vite、TypeScript、Three.js、Element Plus、Pinia

## 1. 文档目的

本文档把已经确认的产品边界转换为可实施的软件设计，固定以下内容：

1. 系统边界、模块分层和依赖方向；
2. Three.js 场景对象与 Vue 响应式状态的所有权；
3. 多模型加载队列和本地依赖解析契约；
4. 场景树、视口选择和 `userData` 草稿的状态模型；
5. 单模型与全部场景 GLB 导出的数据保真策略；
6. 并发互斥、资源释放、错误分类和安全边界；
7. 单元、组件、集成和端到端测试的验证接口。

本文档不是逐任务实施计划。软件设计通过后，再生成包含依赖版本、精确文件、
测试先行步骤、命令和提交检查点的实施计划。

## 2. 设计目标与原则

### 2.1 设计目标

- 一次拖拽接收一个或多个主模型及其本地依赖。
- 多个主模型严格串行加载，单项失败不影响后续项或现有场景。
- 多个成功模型在一个工作区中共存，同时保持独立的来源、资源和修改状态。
- 场景树和 Three.js 视口共享唯一选择状态。
- 编辑结果最终写回真实 `Object3D.userData`，而不是只停留在界面状态中。
- 导出选中模型或全部模型时，只包含模型内容，不包含编辑器辅助对象。
- 导出 GLB 重新加载后，范围内已应用的 JSON 兼容 `userData` 保持相等。
- 移除、清空、取消和页面卸载均有明确的资源释放和数据保护行为。

### 2.2 设计原则

1. **真实场景单一所有者**：`EditorEngine` 独占 Three.js 场景图和对象引用。
2. **界面状态轻量化**：Pinia 只保存可序列化 DTO，不深度代理 `Object3D`。
3. **显式提交编辑**：表单和 JSON 编辑共用草稿，只有“应用”才修改模型。
4. **事务式加载**：单个模型完全解析成功后才提交到工作区。
5. **串行控制峰值**：加载队列同时只运行一个解析任务。
6. **先校验后导出**：不依赖导出器控制台警告来发现 `userData` 丢失。
7. **按所有权释放**：模型资源、尝试级 Blob URL 和编辑器资源分别管理。
8. **失败局部化**：队列项错误不升级为整个工作区不可用。
9. **适配器隔离格式差异**：格式加载器只通过统一导入结果进入内核。
10. **自动化证明保真**：使用 GLB 导出后回读测试证明 `userData` 往返契约。

## 3. 系统边界

### 3.1 运行时边界

应用完全运行在浏览器标签页中：

```mermaid
flowchart LR
    User["用户与本地文件"] --> UI["Vue 编辑器界面"]
    UI --> Session["EditorSession 应用层"]
    Session --> Engine["Three.js EditorEngine"]
    Session --> Import["本地模型导入服务"]
    Session --> Export["GLB 导出服务"]
    Import --> Memory["浏览器内存与 Blob URL"]
    Export --> Download["浏览器文件下载"]
```

首版没有后端、数据库、账号、云端上传或跨标签页持久化。浏览器刷新或关闭后，
工作区内容消失；存在未应用或未导出修改时通过离开页面提示保护。

### 3.2 信任边界

拖入的模型、材质、纹理和 JSON 都视为不可信输入：

- 不执行模型中的字符串内容；
- 不使用 `eval`、`Function` 或动态脚本解析 JSON；
- 不主动请求模型声明的远程 HTTP/HTTPS 依赖；
- `data:` URI 可由格式加载器解析，`blob:` URI 只接受本会话创建的资源；
- 界面错误不显示用户文件系统绝对路径；
- `userData` 拒绝会改变原型链的危险键。

### 3.3 非目标

软件设计不增加上游需求已排除的能力，包括变换、材质、几何体、动画编辑、
撤销重做、ZIP、后端、桌面壳、移动端和自定义 glTF 扩展创作。

## 4. 总体架构

### 4.1 分层与依赖方向

```mermaid
flowchart TB
    Components["表现层\nVue Components"] --> Session["应用层\nEditorSession"]
    Store["Pinia DTO Store"] <--> Session
    Session --> Queue["ModelLoadQueue"]
    Session --> ImportService["ModelImportService"]
    Session --> ExportService["GlbExportService"]
    Session --> Engine["EditorEngine"]
    ImportService --> Adapters["Import Adapters"]
    Adapters --> ThreeLoaders["Three.js Loaders"]
    ExportService --> ThreeExporter["GLTFExporter"]
    Engine --> ThreeRuntime["Scene / Camera / Renderer"]
    Engine --> Disposer["ResourceRegistry"]
```

依赖规则：

- Vue 组件不得直接遍历或修改真实场景图。
- 格式适配器不得写 Pinia、操作弹窗或改变当前选择。
- `EditorEngine` 不依赖 Vue、Pinia、Element Plus 或具体组件。
- `editorStore` 不保存 `Scene`、`Object3D`、材质、纹理或加载器实例。
- 用户确认由应用层发起，领域服务只返回结构化结果。
- 所有用户可见错误最终由 `EditorSession` 转换为 Store 中的反馈 DTO。

### 4.2 运行时对象关系

一个编辑器页面只允许存在一个 `EditorSession`：

```text
EditorShell
└─ EditorSession
   ├─ EditorEngine
   │  ├─ workspaceScene
   │  ├─ modelRecords
   │  ├─ objectIndex
   │  └─ ResourceRegistry
   ├─ ModelLoadQueue
   ├─ ModelImportService
   ├─ GlbExportService
   └─ editorStore
```

`EditorShell` 创建会话并通过 Vue `provide/inject` 提供给子组件。子组件调用
同一个会话实例，避免多个 composable 调用意外创建多个渲染器或加载队列。

## 5. 领域模型

### 5.1 基础标识与 JSON 类型

```ts
type Brand<T, Name extends string> = T & { readonly __brand: Name }

type ModelId = Brand<string, 'ModelId'>
type BatchId = Brand<string, 'BatchId'>
type QueueItemId = Brand<string, 'QueueItemId'>
type ResourceBundleId = Brand<string, 'ResourceBundleId'>
type ObjectUuid = Brand<string, 'ObjectUuid'>

type JsonPrimitive = string | number | boolean | null
type JsonValue = JsonPrimitive | JsonValue[] | JsonObject
type JsonObject = { [key: string]: JsonValue }
```

品牌类型只用于 TypeScript 编译期阻止不同字符串标识误用；运行时仍是字符串。

### 5.2 模型记录

真实模型记录只存在于 `EditorEngine`：

```ts
interface ModelView {
  modelId: ModelId
  instanceOrdinal: number
  source: ModelSource
  root: THREE.Object3D
  animations: THREE.AnimationClip[]
  statistics: ModelStatistics
  warnings: EditorWarning[]
  contentRevision: number
  exportedRevision: number
}

interface ModelRecord extends ModelView {
  resourceLease: ModelResourceLease
}

interface ModelSource {
  batchId: BatchId
  fileName: string
  virtualPath: string
  format: 'glb' | 'gltf' | 'fbx' | 'obj'
  byteLength: number
}

interface ModelStatistics {
  nodeCount: number
  meshCount: number
  triangleCount: number
  materialCount: number
  textureCount: number
  animationCount: number
}
```

`ModelRecord` 是 Engine 私有所有权记录，`resourceLease` 不得通过公共查询返回。
`getModel()` 和 `listModels()` 每次返回新的 `ModelView`：复制 `source`、`statistics`、
动画数组和警告数组及警告项；`root` 保留真实对象引用，供导出与只读场景服务使用。
调用方修改视图快照不得改变 Engine 内部记录。

修改状态使用版本号而不是单独布尔值：

```ts
const isModelDirty =
  model.contentRevision !== model.exportedRevision
```

- 模型加载完成时两个版本均为 `0`。
- 每次成功应用 `userData` 后 `contentRevision += 1`。
- 单模型导出成功后，只把该模型的 `exportedRevision` 更新为本次导出快照版本。
- 全部导出成功后，分别更新范围内每个模型的导出版本。
- 如果未来允许导出期间继续编辑，只有当前版本仍等于快照版本时才能标记为已导出。

### 5.3 Store 中的模型摘要

Pinia 保存的是模型摘要，不包含真实对象：

```ts
interface ModelSummaryDto {
  modelId: ModelId
  sourceName: string
  format: ModelSource['format']
  displayName: string
  rootUuid: ObjectUuid
  statistics: ModelStatistics
  warningCount: number
  contentRevision: number
  exportedRevision: number
  isDirty: boolean
}
```

### 5.4 场景树 DTO

```ts
interface SceneTreeNodeDto {
  key: string
  kind: 'virtual-root' | 'object'
  modelId?: ModelId
  objectUuid?: ObjectUuid
  parentKey?: string
  label: string
  sourceName?: string
  objectType?: string
  userDataKeyCount: number
  hasUserData: boolean
  isModelRoot: boolean
  isDirtyModel: boolean
  searchableText: string
  children: SceneTreeNodeDto[]
}
```

约束：

- 虚拟根 `key` 由 Store 固定生成，不对应 Three.js 对象。
- 真实节点的 `key` 使用当前会话 UUID。
- `searchableText` 在构建 DTO 时生成，包含名称、类型和 `userData` 顶层键。
- 空名称只改变 `label`，不写回 `Object3D.name`。
- 同名模型通过 `instanceOrdinal` 形成显示后缀，不修改源模型。

### 5.5 加载批次和队列项

```ts
type QueueItemStatus =
  | 'queued'
  | 'loading'
  | 'succeeded'
  | 'failed'
  | 'cancelled'

type LoadPhase =
  | 'waiting'
  | 'reading'
  | 'resolving-dependencies'
  | 'parsing'
  | 'committing'
  | 'finished'

interface LoadQueueItem {
  queueItemId: QueueItemId
  batchId: BatchId
  bundleId: ResourceBundleId
  mainFile: FileDescriptorDto
  format: ModelSource['format']
  stableOrder: number
  attempt: number
  status: QueueItemStatus
  phase: LoadPhase
  progress: number | null
  warnings: EditorWarning[]
  error: EditorError | null
}

type ResourceFileId = Brand<string, 'ResourceFileId'>

interface FileDescriptorDto {
  resourceFileId: ResourceFileId
  displayName: string
  virtualPath: string
  normalizedPath: string
  extension: string
  byteLength: number
}
```

队列项和历史快照只持有可序列化的 `FileDescriptorDto`，不得持有 `File`。
`resourceFileId` 是每个 bundle 实例独立生成、不可由 `bundleId`、路径或输入顺序
推导的 capability ID；它在该实例生命周期内稳定，由 `ResourceBundle` 用于查回
私有文件索引。DTO 自身不能读取文件，也不能延长文件所有权。

`progress = null` 表示加载器没有可靠的字节级进度，此时界面显示阶段和不定进度，
不能伪造百分比。

### 5.6 统一导入结果

```ts
interface ImportedModel {
  root: THREE.Object3D
  animations: THREE.AnimationClip[]
  source: ModelSource
  statistics: ModelStatistics
  warnings: EditorWarning[]
  resources: CollectedModelResources
}

interface CollectedModelResources {
  geometries: Set<THREE.BufferGeometry>
  materials: Set<THREE.Material>
  textures: Set<THREE.Texture>
  skeletons: Set<THREE.Skeleton>
}
```

`ImportedModel` 在提交给 `EditorEngine` 前属于当前加载尝试。它只携带已收集但
尚未登记的资源集合，不提前持有 Engine 的资源租约。`registerModel()` 成功时
由 `ResourceRegistry.acquire()` 建立 `ModelResourceLease` 并把所有权转移给
`EditorEngine`；注册前失败、取消或结果过期时由尝试方直接释放资源集合。
`instanceOrdinal` 由 Engine 根据当前工作区模型分配，不由导入适配器推测。

### 5.7 共享结果与界面 DTO

```ts
interface BatchAppendResult {
  batchId: BatchId
  queuedItemIds: QueueItemId[]
  unrecognizedFiles: string[]
  warnings: EditorWarning[]
}

interface EditorWarning {
  code: string
  message: string
  modelId?: ModelId
  objectUuid?: ObjectUuid
  queueItemId?: QueueItemId
  resourcePath?: string
}

type EngineEvent =
  | { type: 'model-added'; modelId: ModelId }
  | { type: 'model-removed'; modelId: ModelId }
  | { type: 'selection-rendered'; uuid: ObjectUuid | null }
  | { type: 'webgl-context-lost' }
  | { type: 'webgl-context-restored' }

type QueueEvent =
  | { type: 'batch-added'; batchId: BatchId }
  | { type: 'item-updated'; queueItemId: QueueItemId }
  | { type: 'idle' }

type LoadQueueItemDto = Omit<LoadQueueItem, 'mainFile'> & {
  mainFileName: string
  mainFileSize: number
}

interface SelectedObjectDto {
  uuid: ObjectUuid
  modelId: ModelId
  name: string
  objectType: string
  hierarchyPath: string
}

interface UserDataUpdateResult {
  changed: boolean
  modelId: ModelId
  contentRevision: number
}

interface FeedbackMessage {
  id: string
  level: 'success' | 'warning' | 'error'
  title: string
  detail?: string
  persistent: boolean
}
```

### 5.8 应用层端口

浏览器对话框与下载副作用通过端口注入 `EditorSession`，避免领域协调逻辑直接
依赖 Element Plus 或 DOM：

```ts
type DraftResolution = 'apply' | 'discard' | 'cancel'

type DraftConfirmationReason =
  | { kind: 'selection'; targetUuid: ObjectUuid | null }
  | { kind: 'export'; scope: ExportScope }
  | { kind: 'remove-model'; modelId: ModelId }
  | { kind: 'clear-workspace' }
  | { kind: 'switch-editor-mode'; targetMode: 'form' | 'json' }

interface DraftConfirmationContext {
  currentUuid: ObjectUuid
  currentModelId: ModelId
  reason: DraftConfirmationReason
}

interface ConfirmationGateway {
  resolveDraft(context: DraftConfirmationContext): Promise<DraftResolution>
  confirmDiscardDirtyModels(modelIds: readonly ModelId[]): Promise<boolean>
  confirmExportWarnings(warnings: readonly EditorWarning[]): Promise<boolean>
}

interface DownloadPort {
  download(artifact: ExportArtifact, token: OperationToken): Promise<void>
  dispose(): void
}
```

`EditorDialogHost` 实现确认端口，`downloadArtifact()` 实现下载端口。测试使用可控
假实现，精确验证取消、确认、失败和迟到完成路径。

## 6. 状态所有权

| 状态 | 唯一所有者 | 对外表现 |
| --- | --- | --- |
| Three.js Scene、Camera、Renderer | `EditorEngine` | 方法和事件 |
| 真实 `Object3D`、动画、资源租约 | `EditorEngine` | 无租约的 `ModelView` 快照 |
| 对象身份、UUID 到对象、UUID 到模型索引 | `EditorEngine` | UUID / ModelId 只读查询 |
| 加载顺序和队列项状态 | `ModelLoadQueue` | 队列快照 |
| 批次 `File` 和路径索引 | `ResourceBundle`（Registry 只管理其生命周期） | `FileDescriptorDto`、尝试级解析器 |
| 当前选择 UUID | `EditorSession`，镜像到 Store | 组件 DTO |
| `userData` 编辑草稿 | `EditorSession`，镜像到 Store | JSON 兼容对象 |
| 工作区、按钮、反馈状态 | `editorStore` | Vue 响应式状态 |
| 对话框的临时选择 | 发起操作的应用层流程 | Promise 结果 |

Three.js 对象不进入深度响应式系统。`EditorSession` 实例使用 `markRaw()`，
需要被 Vue 持有的外部对象引用使用 `shallowRef()` 或普通私有字段。

## 7. 核心模块设计

### 7.1 `EditorEngine`

职责：

- 初始化和销毁 Scene、Camera、Renderer、OrbitControls；
- 注册和移除私有 `ModelRecord`，查询时只返回 `ModelView` 快照；
- 维护对象身份、UUID 与模型归属索引；
- 执行射线拾取、选择高亮、适配视角和按需渲染；
- 生成场景树和统计所需的只读快照；
- 协调模型资源注册与释放。

公开契约：

```ts
interface EditorEngineOptions {
  diagnosticReporter?: (error: unknown) => void
}

interface EditorEngine {
  mount(container: HTMLElement): void
  resize(width: number, height: number): void
  registerModel(model: ImportedModel): ModelId
  removeModel(modelId: ModelId): void
  clearModels(): void
  getObject(uuid: ObjectUuid): THREE.Object3D | undefined
  getModel(modelId: ModelId): ModelView | undefined
  getOwningModelId(uuid: ObjectUuid): ModelId | undefined
  listModelIds(): readonly ModelId[]
  listModels(): readonly ModelView[]
  updateUserData(
    uuid: ObjectUuid,
    value: JsonObject,
  ): UserDataUpdateResult
  markExported(revisions: ReadonlyMap<ModelId, number>): void
  pick(clientX: number, clientY: number): ObjectUuid | null
  setSelection(uuid: ObjectUuid | null): void
  frameAll(): void
  frameModel(modelId: ModelId): void
  requestRender(): void
  subscribe(listener: (event: EngineEvent) => void): () => void
  dispose(): void
}
```

索引不允许由组件修改：

```ts
Map<ModelId, ModelRecord>
Map<ObjectUuid, THREE.Object3D>
Map<ObjectUuid, ModelId>
WeakMap<THREE.Object3D, ModelId>
```

`updateUserData()` 是写回模型元数据和增加内容版本的唯一入口；
`markExported()` 只在当前内容版本与导出快照一致时更新导出版本。组件和 Store
不得绕过这两个方法修改模型记录。

注册模型时使用显式栈迭代遍历建立准备快照，禁止递归依赖。遍历首先按对象身份拒绝
重复根、已归属子对象、重叠子图、内部重复引用和循环，然后才允许修改 UUID、场景
和资源租约；10,000 层深链不得因调用栈溢出失败。发现不同对象具有同一工作区 UUID
时，重新生成冲突对象及其后代的运行时 UUID，并记录诊断警告。移除模型时同步删除
UUID 索引和 `WeakMap` 身份所有权，使对象可在资源语义允许时重新注册。

`registerModel()` 在 `ResourceRegistry.acquire()` 前读取并复制所有用户可控的记录
字段；取得租约后只执行基于本地快照的内建提交。事件监听器和渲染调度器属于提交后
观察者：它们的异常不能让已提交的注册或移除表现为失败。异常交给注入的
`diagnosticReporter`；默认使用可用的 `globalThis.reportError`，reporter 自身异常被
隔离。渲染调度失败必须复位 queued/frame 状态，允许后续调度继续尝试。

Engine、SelectionController 和 ResourceRegistry 共用清理聚合器。单个析构错误按
原对象抛出；多个错误以扁平 `AggregateError` 抛出，保留每个原始错误，同时继续
完成剩余对象、索引、DOM、监听器和资源清理。

### 7.2 `SelectionController`

`SelectionController` 是 `EditorEngine` 内部协作者：

- 把拾取交点提升为可选择对象 UUID；
- 对 Mesh、SkinnedMesh、Line、Points 执行射线命中；
- 选择 Group、Bone 等无几何节点时只响应树请求；
- 维护 `BoxHelper` 或等价高亮辅助对象；
- 高亮对象只存在于编辑器辅助层，不修改源材质和 `userData`。

拾取只返回请求目标，不直接更新 Store。最终选择必须经过 `EditorSession` 的草稿
保护流程。

### 7.3 `ResourceRegistry`

`ResourceRegistry` 管理已经提交到工作区的 GPU 资源：

```ts
interface ModelResourceLease {
  release(): void
}

function disposeCollectedModelResources(
  resources: CollectedModelResources,
): void
```

注册模型时收集该模型唯一的：

- `BufferGeometry`
- `Material`
- 材质引用的 `Texture`
- Skeleton 相关可释放资源

Registry 对共享对象使用引用计数。同一模型内重复引用只计一次；不同模型共享资源
时计数增加。模型移除时递减，计数归零才调用 `dispose()`。

`disposeCollectedModelResources()` 是注册前失败、取消或结果过期路径的唯一释放
入口。它对四类资源集合逐项释放且整体幂等，避免导入服务、队列和 Session 各自
实现一套不一致的清理逻辑。

临时导出克隆通常共享原模型的几何体、材质和纹理，因此导出完成后只解除临时
对象关系，不对这些共享资源调用 `dispose()`。

### 7.4 `ResourceBundle`

每次拖拽建立一个只读 `ResourceBundle`：

```ts
interface ResourceBundle {
  readonly bundleId: ResourceBundleId
  readonly batchId: BatchId
  listMainFiles(): readonly FileDescriptorDto[]
  createAttempt(mainFile: FileDescriptorDto): ResourceAttempt
  release(): void
}

interface ResourceAttempt {
  readMainAsArrayBuffer(): Promise<ArrayBuffer>
  readMainAsText(): Promise<string>
  resolve(requestUrl: string): string
  listResolutionWarnings(): readonly EditorWarning[]
  dispose(): void
}
```

真实 `File` 只存在于 `ResourceBundle` 的私有 descriptor 和
`resourceFileId -> descriptor` 索引中。`listMainFiles()` 不暴露该 descriptor；
`createAttempt()` 只接收 DTO，先且只读取一次 `resourceFileId`，再用同一快照值
完成当前 bundle 的 descriptor 查找和主文件资格判断。默认 ID 使用实例级随机
capability；bundle 内发生碰撞时重新生成。因此伪造、跨 bundle、用相同
`bundleId` 重建后的旧 DTO 或已释放 ID 均不能重新获得 `File`。

构造 bundle 时预建大小写敏感/不敏感的规范化相对路径索引，以及大小写敏感/
不敏感的 basename 索引。依赖解析只做 O(1) 候选查询，不在每次请求时重新遍历
和规范化全部文件；`release()` 同时清空四类路径索引。

路径处理顺序：

1. 使用 `webkitRelativePath`，不可用时使用 `File.name`。
2. 将反斜杠转换为 `/`。
3. 去除查询参数和片段。
4. 在单一入口安全解码 URL 编码一次，产出 canonical request；后续分类、相对
   路径解析和匹配复用同一 canonical 值，禁止再次解码。
5. 解码后再次规范化反斜杠，再以主模型虚拟目录解析 `.` 和 `..`。
6. 在任何 basename fallback 前，对 canonical request 进行 URI 分类；HTTP(S)
   scheme、仍含编码 scheme/authority 边界的嵌套编码、Windows UNC，以及解码
   后由前导空白暴露出的协议相对 URL 均阻断。
7. 合法 `data:` URI 原样返回；明显非法的 `data:` 请求阻断，不进入本地回退。
8. 首先按大小写敏感的规范化相对路径精确匹配。
9. 精确路径不存在时，允许唯一的大小写不敏感相对路径匹配并产生警告。
10. 仍未命中时，依次尝试大小写敏感和不敏感的唯一文件名回退。
11. 任一回退层级存在多个候选时返回阻断冲突。

Blob URL 属于一次 `ResourceAttempt`，由该尝试统一撤销。批次保留 `File` 引用
以支持失败项重试，但不会永久保存文件内容。`release()` 会幂等销毁 active
attempt、清空私有文件索引；已进入队列历史的 DTO 可以继续展示，但不能恢复文件。

`ResourceBundleRegistry` 负责创建、按 ID 查询和引用计数批次。队列项处于
`queued`、`loading` 或可重试的 `failed` 状态时持有批次引用；相关项全部成功、
取消或移除后释放批次文件索引。

### 7.5 `ModelLoadQueue`

公开契约：

```ts
interface ModelLoadQueue {
  appendBatch(bundle: ResourceBundle): BatchAppendResult
  retry(queueItemId: QueueItemId): void
  remove(queueItemId: QueueItemId): void
  cancelPending(predicate?: (item: LoadQueueItem) => boolean): void
  clearForWorkspaceReset(nextGeneration: number): void
  getSnapshot(): readonly LoadQueueItem[]
  subscribe(listener: (event: QueueEvent) => void): () => void
  dispose(): void
}

type LoadQueueExecutor = (
  item: LoadQueueItem,
  attempt: ResourceAttempt,
  context: ImportContext,
) => Promise<void>
```

`ModelLoadQueue` 构造时注入一个 `LoadQueueExecutor`。队列只负责顺序、状态和
重试；执行器由 `EditorSession` 提供，并在一次 Promise 中完成
“调用导入服务 → 校验代际 → 注册到 Engine”。执行器 resolve 后队列项才进入
`succeeded`；任一环节 reject 都记录为当前项失败。队列不直接依赖
`EditorEngine`。

代际失效属于内部 `OperationCancelled`，队列把当前项记为 `cancelled`，不生成
用户可见的解析失败；其他异常才转换为结构化 `EditorError`。

队列泵规则：

- 只允许一个 `loading` 项。
- 新批次追加到队尾，不改变现有顺序。
- 失败项保留错误和批次引用，队列立即继续下一项。
- 重试先清空原错误，`attempt += 1`，再作为新执行位置加入队尾。
- 只允许移除 `queued`、`failed`、`cancelled` 项。
- 成功项只作为历史反馈展示，模型生命周期由 `EditorEngine` 管理。
- 正在解析的加载器无法可靠中止时，使用工作区代际令牌使结果失效。
- `clearForWorkspaceReset()` 原子取消未开始项、把活动项标记为取消中并清除
  非活动历史；活动 Promise 返回后只释放结果，不再生成失败反馈。

### 7.6 `ModelImportService`

```ts
interface ModelImportService {
  import(
    item: LoadQueueItem,
    attempt: ResourceAttempt,
    context: ImportContext,
  ): Promise<ImportedModel>
}

interface ImportContext {
  workspaceGeneration: number
  operationId: string
  reportPhase(phase: LoadPhase): void
  reportProgress(progress: number | null): void
}
```

服务根据扩展名选择适配器：

```ts
interface ModelImportAdapter {
  readonly formats: readonly ModelSource['format'][]
  parse(input: AdapterInput): Promise<AdapterResult>
}

interface AdapterInput {
  item: LoadQueueItem
  attempt: ResourceAttempt
  manager: THREE.LoadingManager
}

interface AdapterResult {
  root: THREE.Object3D
  animations: THREE.AnimationClip[]
  warnings: EditorWarning[]
}
```

格式策略：

- `GltfImportAdapter` 使用 `GLTFLoader`；主文件以文本或 ArrayBuffer 解析，
  `LoadingManager.setURLModifier()` 将外部 URI 映射到当前尝试的 Blob URL。
- `FbxImportAdapter` 使用 `FBXLoader.parse()`，纹理由同一个 LoadingManager
  解析。
- `ObjImportAdapter` 先读取 OBJ 的 `mtllib` 声明；存在可解析 MTL 时由
  `MTLLoader` 生成材质，再交给 `OBJLoader`；缺少 MTL 时使用默认材质并警告。
- 适配器只返回解析结果，不直接加入工作区 Scene。

解析后统一执行：

1. 根对象存在性检查；
2. 遍历统计；
3. 动画收集；
4. 未知或不支持材质/扩展扫描；
5. 资源集合登记；
6. 生成 `ImportedModel`。

任何步骤失败都释放本次尝试产生但尚未提交的资源。

### 7.7 `UserDataCodec`

```ts
interface UserDataValidationIssue {
  path: string
  code:
    | 'ROOT_NOT_OBJECT'
    | 'UNSUPPORTED_TYPE'
    | 'NON_FINITE_NUMBER'
    | 'SPARSE_ARRAY'
    | 'CIRCULAR_REFERENCE'
    | 'NON_PLAIN_OBJECT'
    | 'DANGEROUS_KEY'
    | 'GLTF_EXTENSIONS_PRESENT'
  severity: 'error' | 'warning'
  message: string
}

interface UserDataCodec {
  validate(input: unknown): UserDataValidationIssue[]
  normalize(input: unknown): JsonObject
  clone(input: unknown): JsonObject
  equals(left: JsonObject, right: JsonObject): boolean
}
```

校验规则：

- 根值必须是普通对象；
- 对象原型只允许 `Object.prototype` 或 `null`；
- 数组只允许当前 realm 的 `Array.prototype`，不得读取可伪造的继承属性来判断；
- 数字必须是有限值；
- 数组不得包含空槽；
- 拒绝 `undefined`、函数、Symbol、BigInt 和循环引用；
- 拒绝 Date、Map、Set、DOM、Three.js 实例和其他自定义类实例；
- 拒绝会通过对象赋值改变原型链的 `__proto__` 键；
- 递归深度上限为 `256`；超出时返回阻断级 `UNSUPPORTED_TYPE`，不得冒出
  `RangeError`，也不得继续进入 `JSON.stringify()`；
- 检测到 `gltfExtensions` 生成非阻断警告；
- 递归校验成功后执行 JSON 序列化往返，返回规范化深拷贝。

`normalize()` 只在没有阻断错误时返回，否则抛出带路径信息的领域错误。
`equals()` 执行结构化深比较，对象键顺序不影响结果，数组顺序保持有意义。

### 7.8 `GlbExportService`

```ts
type ExportScope =
  | { kind: 'all' }
  | { kind: 'model'; modelId: ModelId }

interface ExportRequest {
  scope: ExportScope
  token: OperationToken
}

interface ExportArtifact {
  fileName: string
  data: ArrayBuffer
  mimeType: 'model/gltf-binary'
  exportedRevisions: ReadonlyMap<ModelId, number>
  warnings: EditorWarning[]
}

interface GlbExportService {
  preflight(scope: ExportScope): ExportPreflightResult
  export(request: ExportRequest): Promise<ExportArtifact>
}

interface ExportPreflightResult {
  scope: ExportScope
  modelIds: ModelId[]
  errors: EditorError[]
  warnings: EditorWarning[]
  canExport: boolean
}

interface ExportModelSource {
  listModels(): readonly ModelView[]
  getModel(modelId: ModelId): ModelView | undefined
}
```

`GlbExportService` 构造时注入 `ExportModelSource`，只读取明确范围内的模型，
不通过 Store 或全局单例查找 Engine。

导出服务分为同步预检和异步生成两个阶段。`EditorSession` 在调用预检前获取导出
锁并创建 `OperationToken`；同步预检不接收 token，异步 `export()` 和下载端口
共享该 token，并在每个 `await` 边界后验证它仍属于当前工作区：

1. 解析导出范围；
2. 遍历范围内所有节点并运行 `UserDataCodec.validate()`；
3. 检测 ShaderMaterial、未知扩展、格式转换和动画歧义；
4. 返回阻断问题与可确认警告；
5. 用户确认后记录模型版本快照；
6. 克隆模型根到临时 Scene；
7. 汇总范围内动画；
8. 调用 `GLTFExporter.parseAsync()`；
9. 返回 ArrayBuffer 和版本快照，不直接修改 Store。

导出核心选项固定为：

```ts
{
  binary: true,
  onlyVisible: false,
  animations,
  includeCustomExtensions: false,
}
```

普通 `Object3D.userData` 由导出器序列化到 glTF 节点 `extras`。
`includeCustomExtensions: false` 显式保证首版不会把
`userData.gltfExtensions` 当作正式扩展发布；该字段仍作为普通 JSON 元数据
保留，并向用户说明语义变化。

带骨骼模型使用 `SkeletonUtils.clone()`。其他对象可以使用递归 `clone()`，
但导出暂存完成后必须检查原对象与克隆对象的 `userData` 规范化值相等。

生产环境不会在每次导出时重新解析生成的 GLB，因为大型模型会造成第二次解析和
接近双倍的内存峰值。保真由确定性校验、Three.js 导出契约和自动化回读测试保证。

### 7.9 `EditorSession`

`EditorSession` 是组件唯一业务入口：

```ts
interface EditorSession {
  mountViewport(element: HTMLElement): void
  unmountViewport(): void
  resizeViewport(width: number, height: number): void
  requestViewportSelection(
    clientX: number,
    clientY: number,
  ): Promise<boolean>
  appendFiles(files: readonly File[]): void
  requestSelection(uuid: ObjectUuid | null): Promise<boolean>
  applyUserDataDraft(): Promise<boolean>
  discardUserDataDraft(): void
  exportAll(): Promise<void>
  exportSelectedModel(): Promise<void>
  exportModel(modelId: ModelId): Promise<void>
  removeSelectedModel(): Promise<void>
  clearWorkspace(): Promise<void>
  retryQueueItem(id: QueueItemId): void
  removeQueueItem(id: QueueItemId): void
  frameAll(): void
  frameSelectedModel(): void
  dispose(): void
}
```

它负责：

- 将内核、队列和导出事件同步为 Store DTO；
- 在选择、导出、移除和清空前解决未应用草稿；
- 发起警告与数据丢失确认；
- 按导出版本快照更新 dirty 状态；
- 维护 `workspaceGeneration`；
- 注册和解除 `beforeunload`；
- 确保组件销毁时只执行一次总清理。

`requestViewportSelection()` 先调用 `engine.pick()` 得到 UUID，再复用
`requestSelection()` 的草稿保护。组件不得为拾取绕过会话直接调用 Engine。
模型根节点的快捷导出调用 `exportModel(modelId)`，不能依赖当时的选择状态。

## 8. 关键流程

### 8.1 多模型加载

```mermaid
sequenceDiagram
    actor User as 用户
    participant UI as DropOverlay
    participant Session as EditorSession
    participant Queue as ModelLoadQueue
    participant Bundle as ResourceBundle
    participant Import as ModelImportService
    participant Engine as EditorEngine

    User->>UI: 拖入主模型与依赖
    UI->>Session: appendFiles(files)
    Session->>Bundle: 建立批次文件索引
    Session->>Queue: 按稳定顺序追加主模型
    loop 每个队列项
        Queue->>Bundle: createAttempt(mainFile)
        Queue->>Session: executeQueueItem(item, attempt, context)
        Session->>Import: import(item, attempt, context)
        alt 解析成功且代际有效
            Import-->>Session: ImportedModel
            Session->>Engine: registerModel(model)
            Engine-->>Session: modelAdded
            Session-->>Queue: resolve
        else 解析失败
            Import-->>Session: EditorError
            Session-->>Queue: reject
            Queue-->>Session: itemFailed，继续下一项
        else 结果已过期
            Session->>Import: 释放未提交结果
            Session-->>Queue: OperationCancelled
        end
        Queue->>Bundle: dispose attempt Blob URLs
    end
```

提交点只有一个：`EditorEngine.registerModel()`。在此之前的对象不可被树、视口或
导出服务观察到。对象身份验证、记录字段快照、UUID 冲突计划和场景索引准备均在
资源所有权转移前完成；一旦取得租约，后续公共查询可以找到对应 `ModelView`，提交后
诊断异常不会撤销模型或把租约遗留在不可查询状态。

### 8.2 清空时处理迟到结果

`EditorSession` 保存单调递增的 `workspaceGeneration`：

```text
开始加载 item A，捕获 generation = 4
→ 用户清空场景
→ generation 更新为 5
→ item A Promise 稍后成功
→ 发现 4 !== 5
→ 不注册模型，立即释放 ImportedModel
```

这样不依赖第三方加载器是否支持取消，也不会让已清空的模型重新出现。
加载项使用 `queueItemId + attempt` 形成 `operationId`；导出在预检前生成新的
`operationId` 并获取导出锁。预检与警告确认在该锁内完成，随后同一个 token
贯穿 GLB 生成、下载构造和版本提交；同步预检本身无需接收 token。

### 8.3 选择与草稿保护

```mermaid
flowchart TD
    Request["树或视口请求新 UUID"] --> Changed{"当前草稿已修改？"}
    Changed -- 否 --> Select["更新 Engine 选择"]
    Changed -- 是 --> Choice{"应用 / 放弃 / 取消"}
    Choice -- 应用 --> Validate{"校验成功？"}
    Validate -- 是 --> Write["写回 Object3D.userData"]
    Write --> Select
    Validate -- 否 --> Stay["停留当前节点并显示路径错误"]
    Choice -- 放弃 --> Reset["丢弃草稿"]
    Reset --> Select
    Choice -- 取消 --> Stay
    Select --> Draft["从新对象建立规范化草稿"]
```

树和视口都调用 `requestSelection()`，不得分别实现草稿保护。

### 8.4 `userData` 编辑

1. 根据选中 UUID 从 `EditorEngine` 读取真实对象。
2. `UserDataCodec.clone(object.userData)` 生成基线和工作草稿。
3. 表单模式和 JSON 模式编辑同一份 Store 草稿。
4. JSON 模式只有在文本成功解析且根值为普通对象时更新结构化草稿。
5. JSON 文本即使暂时非法也会设置 `userDataDraftDirty = true`；此时切换到表单
   模式会被阻止，避免无效文本被最后一次合法结构化值覆盖。
6. “应用”运行完整校验和规范化。
7. 把规范化结果交给 `EditorEngine.updateUserData()`；结果与真实对象相等时
   不增加版本，否则整体替换 `object.userData`，确保已删除字段不会残留。
8. `EditorEngine` 在实际发生修改时增加所属模型 `contentRevision`。
9. 重建受影响树节点的 `userData` 摘要并请求渲染。
10. 将新值同时设为草稿基线，`userDataDraftDirty = false`。

“取消”只把草稿恢复为当前真实对象数据，不改变模型版本。

### 8.5 导出

```mermaid
sequenceDiagram
    actor User as 用户
    participant Session as EditorSession
    participant Export as GlbExportService
    participant Engine as EditorEngine
    participant Three as GLTFExporter
    participant Browser as 浏览器下载

    User->>Session: 导出全部或选中模型
    Session->>Session: 解决未应用草稿
    Session->>Session: 获取导出锁并创建 OperationToken
    Session->>Export: preflight(scope)
    alt 存在阻断问题
        Export-->>Session: errors
        Session-->>User: 定位模型和节点
    else 存在非阻断警告
        Export-->>Session: warnings
        Session-->>User: 确认是否继续
    end
    Session->>Export: export(scope, token)
    Export->>Engine: 读取模型根与版本快照
    Export->>Export: 克隆到临时 Scene
    Export->>Three: parseAsync(binary = true)
    Three-->>Export: ArrayBuffer
    Export-->>Session: ExportArtifact
    Session->>Browser: 创建 Blob 并触发下载
    Session->>Engine: markExported(版本快照)
    Engine-->>Session: 模型摘要已更新
    Session->>Session: 释放导出锁
```

下载触发后立即撤销临时下载 URL 可能导致部分浏览器尚未读取，因此在下一事件循环
或短暂延迟后撤销；页面销毁时也执行兜底撤销。浏览器无法告知应用用户最终是否
在操作系统保存对话框中取消，界面文案使用“已生成并发起下载”，不声称磁盘写入
已经完成。

### 8.6 移除与清空

移除选中模型：

1. 从任意选中子节点解析所属 `modelId`；
2. 解决当前未应用草稿；
3. 如果该模型 dirty，确认放弃未导出修改；
4. 从场景移除根对象并删除索引；
5. 释放该模型资源租约；
6. 选择相邻模型根；没有模型时清空选择。

清空场景：

1. 解决当前未应用草稿；
2. 汇总所有 dirty 模型并统一确认；
3. 增加 `workspaceGeneration`；
4. 取消未开始队列项；
5. 逐个移除模型并释放资源；
6. 清空树、选择、统计和非历史错误；
7. 保留失败队列项只会造成语义混乱，因此清空操作同时移除未成功队列历史。

## 9. UI 组件设计

### 9.1 组件树

```text
App.vue
└─ EditorShell.vue
   ├─ EditorToolbar.vue
   ├─ SceneTreePanel.vue
   ├─ ModelViewport.vue
   │  └─ ModelDropOverlay.vue
   ├─ UserDataInspector.vue
   │  ├─ UserDataFormEditor.vue
   │  └─ UserDataJsonEditor.vue
   ├─ ModelLoadQueuePanel.vue
   ├─ EditorDialogHost.vue
   └─ ModelStatusBar.vue
```

### 9.1.1 视觉方向

采用“暗色维度检视工作台”：中央石墨黑视口是主场，深蓝灰侧栏保持 CAD/DCC
工具的连续仪器面板质感，不使用卡片式后台、玻璃效果或装饰性渐变。

- 青色表示当前选择，琥珀表示草稿或未导出，红色表示阻断错误，绿色只表示成功；
- 状态不能只依赖颜色，必须同时提供文字、图标或可访问名称；
- IBM Plex Sans 与 IBM Plex Mono 通过本地包进入构建，不发起字体网络请求；
- 树行、表单和状态栏采用 28–32px 的紧凑信息密度；
- 顶栏 44px，状态栏 28px，工作区占据剩余 `100dvh`；
- 左栏默认 300px、范围 240–460px；右栏默认 380px、范围 320–560px；
- 调整柄可聚焦并使用 `role="separator"`，支持方向键、Shift 加速和双击复位；
- 队列显示为可折叠的底部任务托盘，关闭后工具栏和状态栏仍显示数量摘要；
- 小于 1024px 时侧栏进入一次展开一个的窄桌面模式，小于 800px 提示扩大窗口。

### 9.2 组件契约

#### `EditorShell`

- 创建并提供唯一 `EditorSession`；
- 管理三栏尺寸和全局遮罩；
- 不包含格式解析或 Three.js 业务逻辑。

#### `EditorToolbar`

- 接收按钮可用性和工作区统计；
- 发出加载、导出、移除、清空、适配和聚焦意图；
- 不直接访问 Store 以外的领域对象。

#### `SceneTreePanel`

- 接收 `SceneTreeNodeDto[]`、当前键和搜索词；
- 发出 `request-select` 和模型级操作；
- 使用作用域插槽展示类型、名称、`userData` 标记和 dirty 标记；
- 只操作 DTO，不持有 `Object3D`。

#### `ModelViewport`

- 在挂载时把容器交给 `EditorSession.mountViewport()`；
- 通过 `ResizeObserver` 上报 CSS 尺寸；
- 将指针坐标传给会话拾取入口；
- 卸载时解除观察，不单独销毁共享会话。

#### `UserDataInspector`

- 接收选择摘要、草稿、基线、校验问题和编辑模式；
- 表单与 JSON 子编辑器只发出草稿变更；
- “应用 / 取消”调用会话入口；
- 虚拟根或无选择时显示不可编辑说明。

#### `ModelLoadQueuePanel`

- 展示稳定顺序、尝试次数、阶段、进度、警告和错误；
- 只有合法状态显示“重试 / 移除”；
- 错误展开后展示结构化原因与缺失资源相对路径。

#### `EditorDialogHost`

- 通过会话注入的确认网关承载草稿三选一、dirty 删除和导出预检；
- 使用专用 `ElDialog`，不以二选一 MessageBox 模拟三选一流程；
- 模态点击关闭禁用，Esc 和关闭按钮映射为安全取消；
- destructive 操作不是默认焦点，关闭后焦点回到触发元素；
- Session 只依赖确认网关接口，不直接导入 Element Plus。

### 9.3 `ElTree` / `ElTreeV2` 适配

节点少于 3,000 时使用 `ElTree`，达到阈值后使用 `ElTreeV2`。由于二者暴露方法
并不完全相同，`SceneTreePanel` 内部定义统一适配器：

```ts
interface TreeViewAdapter {
  setData(nodes: SceneTreeNodeDto[]): void
  setCurrentKey(key: string | null): void
  setExpandedKeys(keys: readonly string[]): void
  reveal(key: string): void
  filter(matchedKeys: ReadonlySet<string>): void
}
```

- 搜索服务先计算直接命中节点及其全部祖先，树组件只负责显示匹配集合。
- 视口选中后先展开祖先，再设置当前键并滚动到节点。
- 切换树实现时保留当前选择、展开键和搜索词。
- `ElTreeV2` 使用固定节点高度；自定义节点内容不得换行破坏虚拟滚动计算。
- 普通 `ElTree` 通过响应式 data、节点 `expand()/collapse()`、
  `setCurrentKey()` 和 `nextTick + scrollIntoView()` 实现适配行为；
  `ElTreeV2` 使用 `setData()`、`setExpandedKeys()`、`setCurrentKey()` 和
  `scrollToNode()`，不得假设两套组件有相同原生方法。

动态 `userData` 表单行为使用与字段名无关的稳定 `fieldId`，字段重命名不能导致
焦点、校验路径或测试定位丢失。JSON 模式保留非法原始文本，直到用户修复或放弃。

### 9.5 可访问性与测试定位

- 工具栏、场景树、视口、Inspector 和状态栏使用具名 landmark；
- Canvas 对读屏隐藏，场景树提供等价键盘选择路径；
- 文件拖拽始终有可键盘操作的多文件选择入口；
- 不定进度不设置虚假 `aria-valuenow`；
- JSON 阻断错误使用 `role="alert"`，普通状态更新使用 `aria-live="polite"`；
- 支持 `prefers-reduced-motion`、清晰 `:focus-visible`、200% 缩放和高对比模式；
- E2E 优先按 role/name 定位，`data-testid` 只用于 Canvas、虚拟树和并发状态，
  动态名称、UUID 和用户字段名不拼接进 test id。

### 9.4 操作可用性

| 操作 | 空工作区 | 队列运行 | 可编辑就绪 | 导出中 |
| --- | --- | --- | --- | --- |
| 拖入新批次 | 可用 | 可用，追加队尾 | 可用 | 禁用 |
| 查看/选择已加载模型 | 不适用 | 可用 | 可用 | 只读可用 |
| 编辑并应用 `userData` | 不适用 | 可用 | 可用 | 禁用 |
| 导出全部/选中 | 禁用 | 禁用 | 按范围可用 | 禁用 |
| 移除选中模型 | 禁用 | 禁用 | 可用 | 禁用 |
| 清空场景/队列 | 按内容可用 | 可用，需确认 | 可用 | 禁用 |
| 重试/移除失败项 | 按队列状态 | 可用 | 可用 | 禁用 |
| 视角操作 | 可用 | 可用 | 可用 | 可用 |

## 10. Store 设计

```ts
interface EditorStoreState {
  workspacePhase: 'empty' | 'ready' | 'exporting'
  queuePhase: 'idle' | 'running'
  workspaceGeneration: number
  models: ModelSummaryDto[]
  sceneTree: SceneTreeNodeDto[]
  queueItems: LoadQueueItemDto[]
  selectedUuid: ObjectUuid | null
  selectedModelId: ModelId | null
  selectedObjectSummary: SelectedObjectDto | null
  userDataDraft: JsonObject | null
  userDataBaseline: JsonObject | null
  userDataJsonText: string
  userDataEditorMode: 'form' | 'json'
  userDataDraftDirty: boolean
  validationIssues: UserDataValidationIssue[]
  feedback: FeedbackMessage[]
  aggregateStatistics: ModelStatistics
}
```

派生状态通过 getters 计算：

- `hasModels`
- `hasDraftChanges`，其值来自 `userDataDraftDirty`
- `hasDirtyModels`
- `canExportAll`
- `canExportSelected`
- `canRemoveSelectedModel`
- `canClearWorkspace`
- `selectedModelIsDirty`

Store action 只更新 DTO，不调用加载器或导出器。异步业务流程留在
`EditorSession`，防止 Store 演变为持有所有基础设施的隐式服务定位器。

## 11. 并发与一致性

### 11.1 互斥策略

- 加载任务之间：严格串行。
- 加载与编辑：允许并行，编辑对象必须已经提交到工作区。
- 加载与导出：不允许，避免导出范围在生成期间变化。
- 加载与移除单个模型：不允许。
- 加载与清空：允许；清空增加代际、取消未开始项并丢弃迟到结果。
- 导出与应用编辑：不允许，保持版本快照稳定。
- 导出与视角操作：允许，视角和编辑器辅助对象不进入导出范围。

### 11.2 操作令牌

所有长操作携带：

```ts
interface OperationToken {
  workspaceGeneration: number
  operationId: string
}
```

Promise 完成时先验证代际和操作 ID。过期结果只能释放，不能提交 Store 或场景。

### 11.3 防重复提交

- `exportAll()` 和 `exportSelectedModel()` 共用一个导出锁。
- 队列泵通过内部 `pumpPromise` 保证只有一个执行循环。
- `dispose()` 幂等；重复调用不重复释放资源。
- 用户快速双击按钮时，第二次请求在应用层直接返回已有操作状态。

## 12. 错误与反馈设计

### 12.1 统一错误

```ts
interface EditorError {
  code: EditorErrorCode
  severity: 'blocking'
  scope:
    | { kind: 'workspace' }
    | { kind: 'queue-item'; queueItemId: QueueItemId }
    | { kind: 'model'; modelId: ModelId }
    | { kind: 'object'; modelId: ModelId; uuid: ObjectUuid }
  userMessage: string
  technicalMessage?: string
  resourcePath?: string
  recoverable: boolean
}

type EditorErrorCode =
  | 'NO_SUPPORTED_MAIN_FILE'
  | 'UNSUPPORTED_FORMAT'
  | 'MISSING_DEPENDENCY'
  | 'AMBIGUOUS_DEPENDENCY'
  | 'REMOTE_DEPENDENCY_BLOCKED'
  | 'FILE_READ_FAILED'
  | 'MODEL_PARSE_FAILED'
  | 'WEBGL_INITIALIZATION_FAILED'
  | 'INVALID_USER_DATA'
  | 'EXPORT_PREFLIGHT_FAILED'
  | 'EXPORT_GENERATION_FAILED'
  | 'DOWNLOAD_CREATION_FAILED'
```

### 12.2 警告

警告包含稳定 code、作用域和用户可读说明：

- 大文件、节点、三角面或纹理；
- OBJ 缺少 MTL；
- FBX/OBJ 到 GLB 的转换差异；
- ShaderMaterial 不受支持；
- 未知 glTF 扩展；
- `userData.gltfExtensions` 作为普通 extras 导出；
- 多模型动画名称或轨道目标歧义。

阻断错误不允许“仍然继续”；非阻断警告可以由用户确认后继续。

### 12.3 用户反馈位置

- 队列项错误固定显示在队列面板；
- 当前对象 `userData` 问题显示在对应编辑字段和面板摘要；
- 导出预检使用可展开对话框，按模型与节点分组；
- WebGL 和工作区级错误显示在中央视口；
- 短暂成功反馈使用消息提示，但关键结果同时更新持久状态。

控制台只用于开发诊断，不作为唯一错误反馈。

## 13. `userData` 与 GLB 数据保真

### 13.1 映射规则

首版只编辑 `Object3D.userData`。导出映射为：

```text
Object3D.userData
→ GLTFExporter JSON 序列化
→ glTF node.extras
→ GLB JSON Chunk
→ GLTFLoader
→ Object3D.userData
```

空对象不会生成 `extras`，重新加载后仍表现为空 `userData`。

### 13.2 `gltfExtensions`

`GLTFLoader` 可能把无法识别的扩展暂存在
`userData.gltfExtensions`。首版的固定行为是：

- 不提供扩展 Schema 或创作界面；
- 允许查看该字段；
- 通用 JSON 编辑器中修改该字段时始终显示语义警告；
- 导出使用 `includeCustomExtensions: false`；
- 数据作为普通 `extras.gltfExtensions` 保留；
- 不承诺它继续作为实际 glTF 扩展生效。

如果未来支持正式扩展，需要新的设计和验收，不能只把该选项切换为 `true`。

### 13.3 保真验收定位

运行时 UUID 不进入文件，也不作为往返验证依据。测试生成模型本地定位符：

```ts
interface ObjectLocator {
  modelOrdinal: number
  childIndexPath: number[]
  expectedName: string
  expectedType: string
}
```

加载导出 GLB 后按场景根顺序和 `childIndexPath` 定位，再校验名称、类型和
`userData` 深度相等。名称仅用于断言，不单独作为定位键，避免同名节点歧义。

## 14. 资源和性能设计

### 14.1 生命周期

| 资源 | 创建 | 释放 |
| --- | --- | --- |
| 尝试级 Blob URL | `ResourceAttempt.resolve()` | 当前尝试完成、失败或取消 |
| 已提交几何体/材质/纹理 | 模型注册 | 最后一个资源租约释放 |
| 选择辅助对象 | 首次选择 | 选择变更时更新，Engine 销毁时释放 |
| 临时导出 Scene | 导出生成阶段 | 生成完成或失败后解除引用 |
| 下载 Blob URL | 生成下载链接 | 下载触发后的延迟任务或页面清理 |
| Renderer / Controls | 视口挂载 | 会话销毁 |

### 14.2 渲染调度

- 默认按需渲染。
- OrbitControls `start/change/end` 期间请求动画帧。
- 加载提交、选择变化、尺寸变化和相机适配主动请求渲染。
- `devicePixelRatio` 上限为 2。
- `ResizeObserver` 提供 CSS 像素尺寸，零尺寸时暂停 resize 和渲染。

### 14.3 风险阈值

集中配置：

```ts
interface PerformanceWarningThresholds {
  batchBytes: number        // 100 MB
  nodeCount: number         // 2,000
  triangleCount: number     // 500,000
  textureDimension: number  // 4,096
  virtualTreeNodeCount: number // 3,000
}
```

除虚拟树切换外，其余阈值只产生警告，不拒绝模型。统计过程避免读取完整纹理像素，
只读取已解码图像尺寸和几何体索引信息。

### 14.4 大模型限制说明

浏览器内存、GPU 能力和第三方模型复杂度不可控。应用不宣称任意规模均可成功，
但必须保证：

- 队列串行；
- 失败可恢复；
- 迟到结果不会污染工作区；
- 能释放已经创建的资源；
- 用户能看到规模和阶段信息。

## 15. 文件结构

实施目标结构：

```text
src/
├─ App.vue
├─ main.ts
├─ components/editor/
│  ├─ EditorShell.vue
│  ├─ EditorToolbar.vue
│  ├─ SceneTreePanel.vue
│  ├─ ModelViewport.vue
│  ├─ ModelDropOverlay.vue
│  ├─ ModelLoadQueuePanel.vue
│  ├─ ModelStatusBar.vue
│  ├─ EditorDialogHost.vue
│  ├─ UserDataInspector.vue
│  ├─ UserDataFormEditor.vue
│  └─ UserDataJsonEditor.vue
├─ composables/
│  └─ useEditorSession.ts
├─ editor/
│  ├─ EditorEngine.ts
│  ├─ SelectionController.ts
│  ├─ ResourceRegistry.ts
│  ├─ createEditorSession.ts
│  └─ events.ts
├─ services/import/
│  ├─ ModelImportService.ts
│  ├─ ModelLoadQueue.ts
│  ├─ ResourceBundle.ts
│  ├─ ResourceBundleRegistry.ts
│  ├─ importErrors.ts
│  └─ adapters/
│     ├─ ModelImportAdapter.ts
│     ├─ GltfImportAdapter.ts
│     ├─ FbxImportAdapter.ts
│     └─ ObjImportAdapter.ts
├─ services/export/
│  ├─ GlbExportService.ts
│  ├─ exportPreflight.ts
│  └─ downloadArtifact.ts
├─ stores/
│  └─ editorStore.ts
├─ config/
│  └─ performance.ts
├─ types/
│  ├─ editor.ts
│  ├─ errors.ts
│  ├─ json.ts
│  └─ ports.ts
├─ utils/
│  ├─ userDataCodec.ts
│  ├─ sceneTree.ts
│  ├─ modelStatistics.ts
│  └─ filePaths.ts
└─ styles/
   └─ editor.css

tests/
├─ unit/
│  ├─ ResourceBundle.test.ts
│  ├─ ModelLoadQueue.test.ts
│  ├─ userDataCodec.test.ts
│  ├─ performance.test.ts
│  ├─ sceneTree.test.ts
│  ├─ modelStatistics.test.ts
│  └─ exportPreflight.test.ts
├─ components/
│  ├─ SceneTreePanel.test.ts
│  ├─ EditorShell.test.ts
│  ├─ EditorAppAssembly.test.ts
│  ├─ ModelLoadQueuePanel.test.ts
│  └─ UserDataInspector.test.ts
├─ integration/
│  ├─ modelImport.test.ts
│  └─ glbUserDataRoundTrip.test.ts
├─ e2e/
│  └─ modelEditor.spec.ts
└─ fixtures/
   ├─ README.md
   ├─ generated/
   └─ sources/
```

每个文件只承担一个主要职责；格式差异留在适配器，跨模块业务流程留在会话层。

## 16. 测试设计

### 16.1 单元测试

不启动真实 WebGL，重点验证纯逻辑：

- 路径规范化、相对路径、唯一名称回退、同名冲突和远程依赖阻断；
- Blob URL 尝试级所有权与幂等释放；
- 队列稳定顺序、单并发、失败继续、重试入队和代际失效；
- `userData` 普通 JSON、非有限数字、稀疏数组、危险键、循环和特殊实例；
- 树 DTO、祖先搜索集合、空名称和模型 dirty 标记；
- 统计与导出范围解析；
- 预检错误和警告分级。

### 16.2 组件测试

使用 Vue Test Utils 验证：

- 组件只发出意图，不直接修改 Three.js 对象；
- 普通树和虚拟树适配器保持选择与展开；
- 两种编辑模式共用草稿；
- 节点切换的应用、放弃、取消三个分支；
- 队列项按钮合法状态；
- 导出、移除和清空按钮可用性矩阵；
- 错误在界面中可见。

### 16.3 集成测试

使用 Vitest Browser Mode + Playwright provider 在 Chromium 中测试真实
`File`、`Blob`、`URL`、图像解码和 Three.js 接口：

- 四种格式适配器读取合法最小模型；
- glTF 外部 BIN 和纹理通过 URL Modifier 解析；
- OBJ + MTL + 纹理解析；
- 模型注册、索引和释放；
- SkinnedMesh 克隆后的骨骼关系；
- `Object3D.userData` 导出为 GLB 后经 `GLTFLoader` 回读相等；
- `gltfExtensions` 在首版设置下作为普通 metadata 保留并产生警告。

### 16.4 端到端测试

Playwright 使用真实拖拽和下载捕获，覆盖上游需求列出的十四个主流程。测试夹具
必须在 `tests/fixtures/README.md` 中记录来源、许可和生成方式。

四种格式夹具由仓库内生成器原创生成，固定字节序、JSON 键顺序、四字节 padding、
LF 和 2×2 PNG 内容；`manifest.json` 记录 SHA-256、大小、层级和语义。
`fixtures:check` 在临时目录重生并逐字节比较，不覆盖工作区。

导出测试直接解析捕获的 ArrayBuffer，不依赖操作系统下载目录：

```text
编辑根节点与子节点 userData
→ 应用
→ 导出选中模型
→ 捕获 GLB ArrayBuffer
→ GLTFLoader.parseAsync
→ 按 ObjectLocator 定位
→ 深度比较 userData
→ 导出全部并重复验证多模型范围
```

### 16.5 质量门

实施完成前固定运行：

```text
pnpm run fixtures:check
pnpm run lint
pnpm run typecheck
pnpm run test
pnpm run test:coverage
pnpm run test:e2e
pnpm run build
```

关键 UI 还必须在 Chrome 和 Edge 桌面端进行真实界面验证。任何未运行检查都必须
标明原因，不能以静态审阅代替运行证据。

## 17. 需求追踪

| 需求 | 设计落点 | 主要验证 |
| --- | --- | --- |
| 多文件拖拽与四种主格式 | ResourceBundle、Import Adapters | 适配器集成测试、E2E |
| 多主模型串行队列 | ModelLoadQueue | 单并发单测、失败继续 E2E |
| 失败重试与移除 | QueueItem 状态机 | 队列单测、队列面板组件测试 |
| 后续批次追加 | appendBatch | 顺序单测、多批次 E2E |
| 多模型场景树 | SceneTree DTO、TreeViewAdapter | 树单测、组件测试 |
| 展示 `userData` 信息 | SceneTreeNodeDto、Inspector | 组件测试、E2E |
| 树与视口双向选择 | SelectionController、EditorSession | 选择流程 E2E |
| 表单与 JSON 编辑 | UserDataInspector、UserDataCodec | 单元与组件测试 |
| 未应用修改保护 | EditorSession 草稿流程 | 三分支组件/E2E |
| 导出选中模型 | ExportScope model | 导出范围与回读测试 |
| 导出全部模型 | ExportScope all | 多模型回读测试 |
| `userData` 保真 | extras 映射、回读契约 | GLB round-trip 集成测试 |
| 移除与清空 | generation、ResourceRegistry | 迟到结果与释放测试 |
| 浏览器本地隐私 | 系统与信任边界 | 网络请求拦截 E2E |

## 18. 风险与处置

| 风险 | 影响 | 设计处置 |
| --- | --- | --- |
| FBX/OBJ 材质不能完全映射到 glTF | 外观变化 | 预检警告，不承诺无损 |
| ShaderMaterial 无法导出 | 材质丢失 | 导出前明确警告并列出节点 |
| 大模型双倍克隆内存 | 导出崩溃 | 只克隆场景对象关系，共享重资源；不生产回读 |
| SkinnedMesh 普通 clone 骨骼错误 | 动画或蒙皮损坏 | 固定使用 SkeletonUtils.clone |
| 依赖文件重名 | 加载错误资源 | 精确路径优先，歧义阻断 |
| 加载器不可取消 | 清空后模型复活 | workspaceGeneration 丢弃迟到结果 |
| Three.js 对象被 Vue 深度代理 | 性能和身份问题 | Engine 独占，Store 只存 DTO |
| JSON 隐式类型转换 | 导出后数据变化 | 递归类型校验、有限数字和往返规范化 |
| `gltfExtensions` 语义混淆 | 错误扩展声明 | `includeCustomExtensions: false` 和用户警告 |
| 资源在模型间共享 | 重复 dispose | Registry 引用计数 |
| 浏览器无法确认磁盘保存 | 状态文案不准确 | 只报告已生成并发起下载 |
| ElTreeV2 API 与 ElTree 不一致 | 大树切换行为变化 | TreeViewAdapter 统一契约 |

## 19. 架构决策摘要

### AD-01：使用常驻 Tree，不使用 TreeSelect

理由：层级浏览、搜索、状态标记和模型级操作需要持续可见空间；下拉选择器不适合
编辑器主导航。节点过多时由同一组件切换到 `ElTreeV2`。

### AD-02：Three.js 场景图不进入 Pinia

理由：深度响应式代理会增加遍历成本，并可能破坏对象身份、资源管理和第三方库
行为。Store 保存 DTO，Engine 保存真实对象。

### AD-03：加载队列严格串行

理由：浏览器模型解析主要占用主线程和内存。串行加载降低峰值并让错误归属、
取消和用户反馈更确定。

### AD-04：统一导出 GLB

理由：单文件便于交付，外部纹理和 Buffer 被统一封装；不需要重新构建源格式
目录结构。

### AD-05：`userData` 使用 glTF `extras`

理由：这是 glTF 的应用自定义数据标准位置，Three.js 导入导出器已有双向映射。
首版不把通用 JSON 编辑器扩展为 glTF Extension 创作工具。

### AD-06：修改状态使用模型级版本

理由：布尔 dirty 无法安全表达导出期间的版本快照。内容版本与导出版本可精确
判断哪个模型在某次导出后仍有新修改。

### AD-07：生产导出不执行强制回读

理由：回读会显著增加大型模型的延迟和内存峰值。保真通过输入约束、确定性导出
和自动化回读测试证明。

## 20. 软件设计完成标准

本方案进入实施计划阶段前应满足：

1. 上游十二项 MVP 验收标准均能追踪到模块和测试；
2. Three.js 真实对象、Store DTO 和编辑草稿的所有权没有重叠；
3. 加载提交点、导出快照点和资源释放点均已明确；
4. `userData` 的合法类型、GLB 映射和 `gltfExtensions` 行为没有歧义；
5. 队列、导出、清空和页面销毁之间的互斥与迟到结果策略已明确；
6. 错误能够定位到工作区、队列项、模型或对象；
7. 自动化测试能够证明多模型导入、编辑和双范围导出的关键契约；
8. 实施计划可以基于本文档拆分任务，无需重新决定核心架构。

## 21. API 依据与版本策略

本方案使用以下官方接口行为作为设计依据：

- Vue 外部状态集成与浅层响应：
  <https://vuejs.org/guide/extras/reactivity-in-depth.html>
- Vue 生命周期：
  <https://vuejs.org/guide/essentials/lifecycle.html>
- Element Plus Tree：
  <https://element-plus.org/en-US/component/tree.html>
- Element Plus Virtualized Tree：
  <https://element-plus.org/en-US/component/tree-v2.html>
- Three.js LoadingManager：
  <https://threejs.org/docs/#api/en/loaders/managers/LoadingManager>
- Three.js GLTFExporter：
  <https://threejs.org/docs/#examples/en/exporters/GLTFExporter>
- Three.js GLTFLoader：
  <https://threejs.org/docs/#examples/en/loaders/GLTFLoader>
- Three.js SkeletonUtils：
  <https://threejs.org/docs/#examples/en/utils/SkeletonUtils>

仓库尚未初始化依赖，因此本文档不虚构具体安装版本。实施计划生成时读取当时的
稳定版本，核对上述接口后一次性固定 `package.json` 和锁文件；实施期间不使用
无界版本范围。
