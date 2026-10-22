# Model Metadata Workbench

基于 Vue 3、Vite、Three.js、Pinia 和 Element Plus 的浏览器本地模型
`userData` 编辑器。

## 功能

- 一次拖入 GLB、glTF、FBX、OBJ、STL、PLY、PCD、XYZ、PTS、LAS/LAZ、STEP/STP、IGES/IGS、IFC 主模型及其本地依赖；
- 多模型按可见队列严格串行加载，单项失败不阻断后续模型；
- 工作区统一为米；可靠单位自动换算，其余文件选择源单位，并在详情查看尺寸；
- 以模型根分组的完整对象树，展示对象类型、来源、统计和 `userData` 数量；
- 场景树与 Three.js 视口双向选择；
- 表单和完整 JSON 两种 `userData` 编辑模式；
- 使用 `<完整模型文件名>.userdata.json` 配套文件接入业务属性；点云逐点属性独立保留；
- 未应用草稿、非法输入和未导出修改保护；
- 已应用元数据及平移、旋转、缩放、重置的撤销／重做；
- 导出选中模型或全部模型为 GLB；
- 导出的根节点及子节点保留已经应用的 JSON 兼容 `userData`。
- GLB/glTF 单模型优化：冻结编辑基线、减面/Draco/纹理参数、实际产物预览、同相机对比，以及应用后的撤销／重做。

普通导入和编辑在浏览器本地处理；使用优化功能时，当前模型基线会发送到本机 sharpGLTF 服务，在本机编码，不发送到云端。暂不提供持久化工作区。

优化功能的启动方式、操作流程与格式边界见 [GLB/glTF 优化工作台](docs/optimization-workbench.md)。

## 本地运行

要求 Node.js 20.19 或更高版本，以及 pnpm 11.9。

```powershell
pnpm install
pnpm dev
```

然后在桌面浏览器打开 Vite 输出的本地地址。编辑器要求窗口宽度至少为
800px；1024px 以下使用单侧栏紧凑模式。

拖动侧栏与画布之间的分隔边缘可调整宽度，双击恢复默认；聚焦边缘后支持方向键
微调。场景树范围为 240–460px，属性栏为 320–560px，上限随窗口空间收紧，
始终为画布保留至少 320px。紧凑模式的活动侧栏同样可以调宽。

视口使用 MSAA 与有像素预算限制的超采样，支持圆形点云及显示密度变化。
渲染范围、资源限制与验证方式见 [视口清晰度说明](docs/viewport-rendering.md)。

## 在线部署

生产站点通过 GitHub Actions 自动部署到 GitHub Pages：

```text
https://code-jio.github.io/editor/
```

推送到 `codex/model-editor` 分支时，工作流会执行完整质量检查、使用
`/editor/` 作为生产资源基础路径构建 `dist/`，然后发布到 GitHub Pages。
其他内部工作分支不会触发生产部署。

首次启用时，在 GitHub 仓库的 `Settings → Pages` 中将
`Build and deployment → Source` 设置为 `GitHub Actions`。此后也可以在
仓库的 `Actions` 页面手动运行 `Deploy GitHub Pages` 工作流。

在本地验证 Pages 构建：

```powershell
$env:DEPLOY_BASE_PATH = '/editor/'
pnpm build
pnpm preview
```

然后访问 `http://localhost:4173/editor/`。如果仓库名称发生变化，需要同步修改
工作流中的 `DEPLOY_BASE_PATH`。

## 使用流程

1. 将模型和同批次依赖文件一起拖入中央区域，或点击“加载模型”；
2. 若提示“确认模型单位”，选择源单位并查看尺寸预览；等待队列完成，失败项可以重试或移除；
3. 在场景树或视口选择对象；
4. 使用 Form 或 JSON 编辑 `userData`，然后点击 Apply；
5. 使用“导出选中”或“导出全部”生成 GLB。

### 单位与模型尺寸

GLB / glTF、FBX 的有效单位声明及已换算的 CAD/BIM 输出自动处理；STL、OBJ
和点云等单位不明的文件需要选择毫米、厘米、米、英寸等源单位。可勾选仅对同批
其余未知单位文件沿用选择，也可跳过单个文件。对象“详情”显示源单位、导入缩放
和当前 X/Y/Z 尺寸。

换算等比应用到模型及位置，不按外观大小猜测比例；原有业务 `userData` 保留。
导出 GLB 后重新导入不会重复缩放。单位换算不代替地理坐标重投影或模型配准。
具体格式规则、程序接入与边界见 [单位与尺寸说明](docs/model-units.md)。

### 撤销和重做

使用工具栏按钮，或 `Ctrl/Cmd+Z` 撤销、`Ctrl+Y` / `Ctrl/Cmd+Shift+Z`
重做。输入框内仍使用浏览器原生文本撤销。每次 Apply 和每次完整的变换拖动
分别记为一步，最多保留最近 100 步；失败或未改变内容的操作不占用历史。

存在未应用草稿时，先选择应用、放弃或取消，再执行历史操作。撤销后做新修改
会丢弃重做分支；撤销／重做到最近导出状态时，未导出标记会同步恢复。
移除模型会清除其历史，清空场景或关闭页面会清除全部历史。
导入、删除模型和跨页面恢复目前不属于撤销范围。

### 模型格式与内置插件

“格式支持”菜单展示当前可用能力。导入按现有适配器接口分工，重型解析器按需
加载，所有文件和 WASM 转换均在本机浏览器处理。远程模型依赖继续阻止加载；
解码器由应用自身提供，无需连接第三方 CDN。

| 格式 / 扩展 | 当前支持与边界 |
| --- | --- |
| GLB / glTF 2.0 | 场景、网格、材质、动画、JSON `extras`，外部资源需一起选择 |
| Draco | `KHR_draco_mesh_compression`，本地 WASM 解码 |
| Meshopt | `EXT_meshopt_compression` 和 `KHR_meshopt_compression` |
| KTX2 / Basis | `KHR_texture_basisu`，依据实际 WebGL 能力转码；预乘 alpha 纹理明确拒绝 |
| FBX | Three.js FBXLoader 支持的场景、网格、材质和动画；贴图需一起选择 |
| OBJ / MTL | 网格与材质库；缺失依赖可补齐后重试 |
| STL | ASCII / 二进制三角网格，支持解码器提供的顶点颜色；选择源单位后换算到米 |
| PLY | ASCII / 大小端二进制、顶点颜色；有面为网格，无面为点云。面支持三角形和四边形，其他多边形明确拒绝 |
| PCD | 0.7 ASCII / binary / LZF binary_compressed；颜色、法线、强度及支持的自定义字段 |
| XYZ / PTS | XYZ、XYZRGB；PTS 额外支持带强度的 XYZI / XYZIRGB，并校验声明点数 |
| LAS / LAZ | LAS 1.0–1.4 格式 0–10；LAZ 格式 0–3、6–8，本地 WASM 解码；坐标、颜色、分类、强度、逐点 user-data 等 |
| STEP / STP、IGES / IGS | OpenCascade 曲面网格化，统一为米，保留解析器返回的层级、名称及面颜色 |
| IFC | Web-IFC 网格化，统一为米并转换轴向，保留构件 ID、可用属性集、单位与空间层级 |

Three.js 内置 glTF 材质、纹理、灯光及实例扩展的完整接受列表位于
[`gltfCapabilities.ts`](src/services/import/adapters/gltfCapabilities.ts)。未知必需扩展会
明确报错；未知可选扩展会提示可能丢失效果。接受扩展不表示能够逐字重写原始
glTF 文档，也不保证保留任意自定义扩展。

所有导出统一为 GLB：Draco / Meshopt 几何导出为未压缩网格，KTX2 纹理解码为
PNG，文件可能增大。GPU 无法完成纹理解码时会报错，不会用缺失贴图的文件
代替成功结果。点云的点大小等显示参数不属于 glTF 保真范围。

glTF 异步读取与解码默认设有 60 秒上限；清空时会取消当前请求、终止解码
Worker，并释放资源。失败、取消或 Worker 崩溃后，后续导入仍可继续。
解码资源和附带许可见 [本地解码器说明](docs/decoder-assets.md)。

CAD/BIM 导入保留的是网格和已提取的元数据，不提供 B-Rep、参数化建模、PMI
或原格式回写。IFC2X3、IFC4、IFC4X3 取决于底层解析器对具体实体的支持；
当前自制回归样本覆盖 IFC4。清空场景会终止正在运行的 CAD/BIM Worker；单次
解析设有 120 秒超时。大型工业模型仍受浏览器内存和 GPU 能力限制。
详细属性范围、单位转换与第三方说明见 [CAD/BIM 导入说明](docs/cad-import.md)。

PCD、XYZ、PTS、LAS/LAZ 单文件上限为 200 万点、256 MiB，不自动抽样。
大坐标点云使用局部坐标与对象平移保留原位置；选定源单位后，点及原点一起换算到米，
源轴向与 CRS 不自动转换。
点云导出为 GLB POINTS，不回写原始点云文件。业务属性配套文件、字段精度及保留
范围见 [点云与 userData 接入说明](docs/point-cloud-import.md)。

3MF、Collada、USD、E57、RCP 等尚未接入；GIS、3D Tiles 与坐标重投影留到后续。

如果队列提示缺少本地依赖，展开该任务即可看到当前缺少的资源路径。
点击“补齐依赖并重试”，选择缺少的 `.bin`、`.mtl` 或纹理文件（可多选）。
不用重新选择主模型，已经成功加载的模型和编辑草稿会保留；如果下一次仍发现
缺失文件，可以继续补齐，先前补入的文件会保留到任务结束。

补充文件仅供当前失败任务使用，不会自动匹配到同批或其他批次的模型。
仍按相对路径优先、唯一文件名回退来解析；同名文件无法唯一匹配时会报错。
同一路径（包括仅大小写不同）已存在或一次选择中重复时，整次补充都会拒绝，
不会覆盖已有文件。若误选了内容损坏但路径正确的文件，或仍有路径歧义，请移除
该失败任务，再将正确主模型及依赖一起加载。远程资源链接仍会被阻止。

导出由 Three.js `GLTFExporter.parseAsync()` 完成。应用修改时，编辑器把规范化
后的 JSON 对象写回目标 `Object3D.userData`；GLTFExporter 会将这些值写入 glTF
节点的 `extras`，重新通过 `GLTFLoader` 加载后恢复到对应对象的 `userData`。

`userData.gltfExtensions` 具有导出器特殊语义。本版本不提供自定义 glTF 扩展
创作能力，检测到该字段时会显示说明并在导出预检中警告。

## 质量检查

```powershell
pnpm fixtures:check
pnpm lint
pnpm typecheck
pnpm test
pnpm test:coverage
pnpm test:e2e
pnpm build
```

验证已启动的生产子路径预览（例如另一个终端在 4174 端口运行 preview）：

```powershell
$env:PLAYWRIGHT_BASE_URL = 'http://127.0.0.1:4174/editor/'
pnpm exec playwright test tests/e2e/modelFormats.spec.ts --project=chromium --output=test-results/production-import
Remove-Item Env:PLAYWRIGHT_BASE_URL
```

确定性测试模型位于 `tests/fixtures/generated/`，由
`tests/fixtures/generate-fixtures.mjs` 生成，不包含第三方模型资产。

详细需求、软件设计和实施记录位于 `docs/superpowers/`。
