# 视口清晰度与显示效果

本轮沿用炭灰画布、奶油白面板和铜色选中状态，优化三维边缘、点云形状及辅助信息的层次。

## 渲染分辨率

保留 WebGL 原生 MSAA。普通屏幕优先使用 1.5 倍渲染比例，高分屏按设备比例处理，最高 2 倍；两者不叠乘。总绘图缓冲不超过 800 万像素，同时受实际 GPU 的最大 renderbuffer／viewport 边长约束。超大窗口会降低比例以控制开销，因此 1.5 倍是目标而非无条件下限。

实际 WebGL renderer 用 `setDrawingBufferSize(width, height, ratio)` 同时更新尺寸和比例，避免先对旧的大窗口应用新比例而产生瞬时超额分配。画布 CSS 尺寸与指针坐标保持不变。尺寸、屏幕密度或浏览器缩放变化会重新计算比例；上下文恢复后重新应用渲染配置。渲染仍按需触发，不新增持续动画循环。

此预算限制的是绘图缓冲像素数，并不是整个应用的显存／内存预算。4x MSAA 有多个采样，原始模型和纹理也各自占用资源；本轮没有进行百万点帧率或低端 GPU 性能验收。

## 点云与选中框

标准、无贴图的 PointsMaterial 使用圆形边缘 shader。有实际 MSAA 时，不透明点用 alpha-to-coverage；透明点保留原有 alpha blending，避免重复计算透明度。无 MSAA 时采用圆形裁切，并由视口超采样平滑边缘。带贴图、自定义 shader 或既有 alpha-test/hash 的材质保留原显示逻辑。[Three.js 材质文档](https://threejs.org/docs/pages/Material.html#alphaToCoverage)说明了 alpha-to-coverage 的 MSAA 前提。

显示装饰通过有引用计数的 lease 管理。多个模型共享材质时，移除一个模型不会提前恢复其他模型的材质；最后一个使用者释放后还原 shader hook 和 alpha-to-coverage。上下文恢复会重新按实际采样能力安装。

点大小、源坐标、geometry attributes、业务 userData，以及可导出的透明度／材质参数保持原值。圆点 shader 是编辑器的显示约定，不写入 GLB；重导入后由编辑器重新应用。

网格线降低亮度和透明度，辅助坐标轴使用较柔和的颜色。选中框使用局部单位顶点加对象变换，修复大测绘坐标下毫米级边界因 Float32 世界顶点失真而压扁的问题。框会跟随变换、动画和重置更新，空节点不显示虚假的单位框。

导航提示通过画布右下角帮助按需展开，详见 [工作台交互与界面约定](./ui-design.md)。没有使用 CSS blur/filter 模糊画布，也没有增加景深、泛光等遮蔽模型细节的效果。

## 验证

- 固定视角的网格／26,884 点合成点云截图，对照 1440 × 900 与 800 × 600 窗口。
- 抗锯齿改造时，DPR 1 的 750 × 721 CSS 视口：绘图缓冲由 750 × 721 变为 1125 × 1081，实际上下文为 4x MSAA。后续精简 UI 后，画布扩大到 750 × 778，缓冲相应为 1125 × 1167。
- 浏览器测试覆盖 DPR 1、1.25、2 的仿真变化与恢复。CDP 不自动发出真实换屏事件，因此端到端测试显式触发 resize；MediaQuery 的重复绑定与清理另有组件测试。未实测物理显示器之间拖动窗口。
- 实际 WebGL shader 编译、圆点边缘与透明色测试；GLB 属性／alphaMode 往返；上下文丢失及恢复。
- 大坐标选中框、连续变换与原点复位、动画、共享材质和资源清理回归。

实现入口为 `viewportResolution.ts`、`pointCloudAppearance.ts`、`EditorEngine.ts` 与 `SelectionController.ts`，不需要额外的后处理依赖。
