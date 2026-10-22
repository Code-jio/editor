# 点云与 userData 接入

点云可与其他模型一起加载、选择、平移／旋转／缩放，并编辑整份点云的业务属性。状态栏单独显示点数；点击实际点或从场景树选择点云。屏幕拾取范围为 5 CSS 像素，点显示大小为 3 像素。

## 格式范围

| 格式 | 支持范围 |
| --- | --- |
| PCD 0.7 | ASCII、小端 binary、LZF binary_compressed；XYZ、打包 RGB/RGBA、法线、强度、标签及支持的自定义字段 |
| XYZ | 每行 3 列 XYZ，或 6 列 XYZRGB；RGB 为 0–255 整数 |
| PTS | 首行为点数；每行 XYZ、XYZI、XYZRGB 或 XYZIRGB；同一文件列数必须一致 |
| LAS | 1.0–1.4，点记录格式 0–10；波形只导入常规点字段，不保留波形载荷 |
| LAZ | 本地 WASM 解码格式 0–3、6–8；压缩波形格式 4/5/9/10 明确拒绝 |
| PLY | 已有 ASCII／大小端二进制支持；无面时生成点云，保留坐标和顶点颜色，未接入任意 PLY 自定义字段 |

PCD、XYZ、PTS、LAS/LAZ 单文件限制为 **200 万点、256 MiB**；不做静默抽样。PCD 解压数据和最终属性数组也检查内存上限；文本单行上限 16 KiB。空文件、损坏压缩、非有限坐标、点数／列数不匹配都会报错，该项失败不阻断后续任务。LAS/LAZ 在专用 Worker 中解码，120 秒超时，取消、失败和完成后均终止 Worker。

## 接入业务 userData

将模型及配套 JSON **同时选择或拖入**：

```text
site.laz
site.laz.userdata.json
```

配套文件内容直接是要合并的 JSON 对象，不需要再包一层 `userData`：

```json
{
  "assetId": "SITE-042",
  "project": "厂区扫描",
  "survey": { "team": "测绘组", "reviewed": false },
  "tags": ["点云", "现场采集"]
}
```

文件名包含模型的完整扩展名；目录结构存在时必须位于模型同一目录。此规则也适用于已有网格格式。只匹配当前批次的完整相对路径，不跨目录猜测同名文件；大小写回退会提示警告。

配套 JSON 上限 1 MiB，必须为 JSON 对象，遵守编辑器既有的安全键与有限数值校验。重复配套文件、非法 JSON，或与原生顶层字段（如 `pointCloud`）重名会使本次导入失败，保留原生信息而不覆盖。字段应使用自己的业务命名空间，例如 `survey`。属性合并发生在模型入场景之前，失败时释放已解析的模型资源。

载入后可在属性面板修改业务字段，并使用撤销／重做。GLB 导出将对象 `userData` 写入节点 `extras`，重新导入恢复。配套文件的作用范围是解析得到的原始模型根对象，不会把同一字段复制到每个点或所有子节点；单位换算增加父节点时，业务属性仍保留在原对象上。

## 对象属性与逐点属性

`userData.pointCloud` 存放来源格式、点数、原点、字段映射和可用头部信息。**强度、分类等逐点数组保存在 geometry attributes 中**，不塞入属性面板的巨大 JSON，也不提供逐点分类编辑。

- PCD：强度、标签使用 `_intensity`、`_label`，其余字段使用 `_pcd_<name>`。I32/U32 以 Uint16 高低字保存，映射中记录重建方式；非坐标 Float64 字段明确拒绝，避免无提示精度下降。原始法线另存，显示用标准法线归一化。
- LAS/LAZ：保留强度、分类、回波、扫描字段、源 ID、RGB、NIR 和 GPS；文件里的逐点 `User Data` 字节保存为 `_user_data`，与对象级业务 `userData` 独立。GPS 使用四个 Uint16 保留原始 Float64 位。完整 schema 见 [LAS/LAZ 说明](las-import.md)。
- glTF 自定义语义导出后为大写，例如 `_USER_DATA`；Three.js 重新加载后为小写。读取逐点值应使用 BufferAttribute 的分量访问方法，不能假定底层数组没有对齐填充。

## 坐标、导出与限制

新点云格式以首点作为局部原点，几何使用相对原点的 Float32，原点云对象平移保留源位置。这样改善大测绘坐标下的小尺度细节，但不是原始坐标字节的无损归档；特别大的局部跨度仍可能舍入。

解析后通过“确认模型单位”选择源坐标单位，整个对象（包括局部点和原点平移）等比换算到工作区的米；元数据中的源原点、LAS scale/offset 和逐点业务字段不改写。LAS 的 scale/offset 解码不等于单位识别，CRS WKT／GeoTIFF 信息仅存储，**不自动重投影或换轴**。与 CAD 混合时仍需确认坐标系和原点一致；经纬度坐标不能靠选择长度单位变成米制投影。详细规则见 [单位与尺寸说明](model-units.md)。

导出为 GLB 的 POINTS 图元，保留已导入的点属性与业务 JSON，不回写 PCD、LAS 或 LAZ。显示点大小不属于 glTF 标准。LAS Extra Bytes、自定义 VLR/EVLR 载荷、波形数据未接入，遇到时给出明确警告。E57、RCP、COPC 空间索引流式加载、3D Tiles 及 GIS 协议仍未接入；本轮没有百万点交互性能验收。

## 验证依据

仓库自制样本覆盖三种 PCD 编码、XYZ/PTS、地理坐标 LAS 和真实压缩 LAZ。测试包含业务属性合并、撤销／重做、GLB 导出重导入，以及逐点属性、GPS 和原点保留。格式参考 [PCL PCD 文档](https://pointclouds.org/documentation/tutorials/pcd_file_format.html)、[ASPRS LAS 1.4 R15](https://www.asprs.org/wp-content/uploads/2019/07/LAS_1_4_r15.pdf) 和 [glTF 2.0 访问器规范](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#accessor-data-types)。
