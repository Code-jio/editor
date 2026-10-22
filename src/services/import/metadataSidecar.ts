import type { Object3D } from 'three'

import type { ResourceAttempt } from './ResourceBundle'
import { userDataCodec } from '@/utils/userDataCodec'

export class MetadataSidecarError extends Error {
  constructor(readonly resourcePath: string, message: string, cause?: unknown) {
    super(message, { cause })
    this.name = 'MetadataSidecarError'
  }
}

/** A companion file contains a JSON object merged into the model root's userData. */
export async function applyMetadataSidecar(
  root: Object3D,
  attempt: ResourceAttempt,
  signal?: AbortSignal,
): Promise<void> {
  const sidecar = await attempt.readMetadataSidecar?.()
  signal?.throwIfAborted()
  if (sidecar == null) return
  try {
    const incoming = userDataCodec.normalize(JSON.parse(sidecar.text.replace(/^\uFEFF/u, '')) as unknown)
    const current = userDataCodec.normalize(root.userData)
    for (const key of Object.keys(incoming)) {
      if (Object.hasOwn(current, key)) {
        throw new Error(`属性“${key}”与模型自带数据重复，请在配套文件中改名。`)
      }
    }
    root.userData = userDataCodec.normalize({ ...current, ...incoming })
  } catch (error) {
    throw new MetadataSidecarError(sidecar.resourcePath,
      `无法接入 userData 配套文件：${error instanceof Error ? error.message : String(error)}`, error)
  }
}
