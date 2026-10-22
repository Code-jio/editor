# Model Metadata Workbench

基于 Vue 3、Vite、Three.js、Pinia 和 Element Plus 的浏览器本地模型
`userData` 编辑器。

## 功能

- 一次拖入一个或多个 GLB、glTF、FBX、OBJ 主模型及其本地依赖；
- 多模型按可见队列严格串行加载，单项失败不阻断后续模型；
- 以模型根分组的完整对象树，展示对象类型、来源、统计和 `userData` 数量；
- 场景树与 Three.js 视口双向选择；
- 表单和完整 JSON 两种 `userData` 编辑模式；
- 未应用草稿、非法输入和未导出修改保护；
- 已应用元数据及平移、旋转、缩放、重置的撤销／重做；
- 导出选中模型或全部模型为 GLB；
- 导出的根节点及子节点保留已经应用的 JSON 兼容 `userData`。

文件只在当前浏览器页面内处理，不上传到服务端，也不提供持久化工作区。

## 本地运行

要求 Node.js 20.19 或更高版本，以及 pnpm 11.9。

```powershell
pnpm install
pnpm dev
```

然后在桌面浏览器打开 Vite 输出的本地地址。编辑器要求窗口宽度至少为
800px；1024px 以下使用单侧栏紧凑模式。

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
2. 等待队列完成，失败项可以重试或移除；
3. 在场景树或视口选择对象；
4. 使用 Form 或 JSON 编辑 `userData`，然后点击 Apply；
5. 使用“导出选中”或“导出全部”生成 GLB。

如果队列提示缺少本地依赖，展开该任务即可看到当前缺少的资源路径。
点击“补齐依赖并重试”，选择缺少的 `.bin`、`.mtl` 或纹理文件（可多选）。
不用重新选择主模型，已经成功加载的模型和编辑草稿会保留；如果下一次仍发现
缺失文件，可以继续补齐，先前补入的文件会保留到任务结束。

补充文件仅供当前失败任务使用，不会自动匹配到同批或其他批次的模型。
仍按相对路径优先、唯一文件名回退来解析；同名文件无法唯一匹配时会报错。
同一路径（包括仅大小写不同）已存在或一次选择中重复时，整次补充都会拒绝，
不会覆盖已有文件。若误选了内容损坏但路径正确的文件，或仍有路径歧义，请移除
该失败任务，再将正确主模型及依赖一起加载。远程资源链接仍会被阻止。

### 撤销和重做

使用工具栏按钮，或 `Ctrl/Cmd+Z` 撤销、`Ctrl+Y` / `Ctrl/Cmd+Shift+Z`
重做。输入框内仍使用浏览器原生文本撤销。每次 Apply 和每次完整的变换拖动
分别记为一步，最多保留最近 100 步；失败或未改变内容的操作不占用历史。

存在未应用草稿时，先选择应用、放弃或取消，再执行历史操作。撤销后做新修改
会丢弃重做分支；撤销／重做到最近导出状态时，未导出标记会同步恢复。
移除模型会清除其历史，清空场景或关闭页面会清除全部历史。
导入、删除模型和跨页面恢复目前不属于撤销范围。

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

确定性测试模型位于 `tests/fixtures/generated/`，由
`tests/fixtures/generate-fixtures.mjs` 生成，不包含第三方模型资产。

详细需求、软件设计和实施记录位于 `docs/superpowers/`。
