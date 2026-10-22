import { ModelImportError } from '@/services/import/importErrors'
import type { EditorWarning, LoadQueueItem } from '@/types/editor'

// Keep this list aligned with the pinned Three.js GLTFLoader and the decoders
// installed by gltfDecoders. An unsupported required extension must not silently
// degrade to a plausible but incomplete model.
export const SUPPORTED_GLTF_EXTENSIONS = [
  'KHR_draco_mesh_compression', 'EXT_meshopt_compression',
  'KHR_meshopt_compression', 'KHR_texture_basisu',
  'KHR_lights_punctual', 'KHR_materials_clearcoat',
  'KHR_materials_dispersion', 'KHR_materials_ior',
  'KHR_materials_sheen', 'KHR_materials_specular',
  'KHR_materials_transmission', 'KHR_materials_iridescence',
  'KHR_materials_anisotropy', 'KHR_materials_unlit',
  'KHR_materials_volume', 'KHR_texture_transform',
  'KHR_mesh_quantization', 'KHR_materials_emissive_strength',
  'EXT_materials_bump', 'EXT_texture_webp', 'EXT_texture_avif',
  'EXT_mesh_gpu_instancing',
] as const

const supported = new Set<string>(SUPPORTED_GLTF_EXTENSIONS)

function names(value: unknown, field: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some((name) => typeof name !== 'string')) {
    throw new SyntaxError(`glTF ${field} must be an array of extension names.`)
  }
  return value as string[]
}

export function inspectGltfExtensions(
  json: unknown,
  item: LoadQueueItem,
): { used: ReadonlySet<string>; warnings: EditorWarning[] } {
  if (json === null || typeof json !== 'object' || Array.isArray(json)) {
    throw new SyntaxError('The glTF document must be an object.')
  }
  const document = json as Record<string, unknown>
  const used = new Set(names(document.extensionsUsed, 'extensionsUsed'))
  const required = names(document.extensionsRequired, 'extensionsRequired')
  for (const name of required) {
    if (!supported.has(name)) {
      throw new ModelImportError({
        code: 'UNSUPPORTED_FORMAT', severity: 'blocking',
        scope: { kind: 'queue-item', queueItemId: item.queueItemId },
        userMessage: `此模型需要尚未支持的 glTF 扩展：${name}。`,
        technicalMessage: `Unsupported required glTF extension: ${name}`,
        resourcePath: item.mainFile.normalizedPath, recoverable: false,
      })
    }
    if (!used.has(name)) {
      throw new SyntaxError(`Required glTF extension ${name} is absent from extensionsUsed.`)
    }
  }
  return {
    used,
    warnings: [...used].filter((name) => !supported.has(name)).map((name) => ({
      code: 'UNSUPPORTED_OPTIONAL_GLTF_EXTENSION',
      message: `可选 glTF 扩展 ${name} 尚未支持；其效果可能未显示，导出时不保证保留。`,
      resourcePath: item.mainFile.normalizedPath,
    })),
  }
}
