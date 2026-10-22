/** The built-in import plugins and their file aliases share one source of truth. */
export const IMPORT_PLUGINS = [
  { id: 'gltf', label: 'glTF 2.0 / GLB', formats: ['glb', 'gltf'], detail: '场景、材质、动画和 extras；支持 Draco、Meshopt、KTX2 / Basis。' },
  { id: 'fbx', label: 'FBX', formats: ['fbx'], detail: '网格、材质和动画；贴图请一并选择。' },
  { id: 'obj', label: 'OBJ / MTL', formats: ['obj'], detail: '网格和材质；MTL 与贴图请一并选择。' },
  { id: 'stl', label: 'STL', formats: ['stl'], detail: 'ASCII / 二进制三角网格；文件通常不声明单位。' },
  { id: 'ply', label: 'PLY', formats: ['ply'], detail: 'ASCII / 二进制网格和点云，保留顶点颜色。' },
  { id: 'point-cloud', label: 'PCD / XYZ / PTS', formats: ['pcd', 'xyz', 'pts'], detail: '点云、颜色与支持的逐点字段；对象业务属性可通过同名 .userdata.json 接入。' },
  { id: 'las', label: 'LAS / LAZ', formats: ['las', 'laz'], detail: '激光点云，保留源坐标、颜色、强度与分类；LAS 的逐点 user-data 字节与对象 userData 分开保存。' },
  { id: 'cad', label: 'STEP / IGES', formats: ['step', 'stp', 'iges', 'igs'], detail: '曲面网格化为米制模型，保留可用名称与颜色；不提供参数化 CAD 编辑。' },
  { id: 'ifc', label: 'IFC', formats: ['ifc'], detail: 'BIM 网格与构件属性，统一为米制；导出为 GLB，不回写 IFC。' },
] as const

export type ModelFormat = typeof IMPORT_PLUGINS[number]['formats'][number]

const MODEL_FORMATS: ReadonlySet<string> = new Set(
  IMPORT_PLUGINS.flatMap((plugin) => [...plugin.formats]),
)

export function toModelFormat(extension: string): ModelFormat | undefined {
  const normalized = extension.toLowerCase()
  return MODEL_FORMATS.has(normalized) ? normalized as ModelFormat : undefined
}

export const MODEL_FORMAT_LABEL = 'GLB · glTF · FBX · OBJ · STL · PLY · PCD · XYZ · PTS · LAS · LAZ · STEP · IGES · IFC'
export const MODEL_FILE_ACCEPT = [
  ...MODEL_FORMATS,
  'bin', 'mtl', 'png', 'jpg', 'jpeg', 'webp', 'ktx2', 'bmp', 'tga', 'gif', 'json',
].map((extension) => `.${extension}`).join(',')
