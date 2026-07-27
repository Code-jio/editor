import { MAX_BATCH_BYTES } from '@/config/performance'
import {
  createFileDescriptor,
  createResourceBundle,
  isSupportedMainFile,
  type ObjectUrlPort,
  type ResourceBundle,
  type ResourceFileReader,
} from '@/services/import/ResourceBundle'
import type {
  BatchId,
  EditorWarning,
  ResourceBundleId,
} from '@/types/editor'
import type { EditorError } from '@/types/errors'

export interface ResourceBundleRegistryOptions {
  readonly batchIdFactory?: () => BatchId
  readonly bundleIdFactory?: () => ResourceBundleId
  readonly fileReader?: ResourceFileReader
  readonly objectUrls?: ObjectUrlPort
  readonly batchWarningBytes?: number
}

export interface ResourceBundleCreationSuccess {
  readonly ok: true
  readonly batchId: BatchId
  readonly bundleId: ResourceBundleId
  readonly bundle: ResourceBundle
  readonly warnings: readonly EditorWarning[]
  readonly unrecognizedFiles: readonly string[]
}

export interface ResourceBundleCreationFailure {
  readonly ok: false
  readonly batchId: BatchId
  readonly error: EditorError
  readonly warnings: readonly EditorWarning[]
  readonly unrecognizedFiles: readonly string[]
}

export type ResourceBundleCreationResult =
  | ResourceBundleCreationSuccess
  | ResourceBundleCreationFailure

interface RegistryEntry {
  readonly bundle: ResourceBundle
  readonly references: Set<string>
}

function createRandomBatchId(): BatchId {
  return `batch-${crypto.randomUUID()}` as BatchId
}

function createRandomBundleId(): ResourceBundleId {
  return `bundle-${crypto.randomUUID()}` as ResourceBundleId
}

export class ResourceBundleRegistry {
  readonly #batchIdFactory: () => BatchId
  readonly #bundleIdFactory: () => ResourceBundleId
  readonly #fileReader: ResourceFileReader | undefined
  readonly #objectUrls: ObjectUrlPort | undefined
  readonly #batchWarningBytes: number
  readonly #entries = new Map<ResourceBundleId, RegistryEntry>()
  readonly #batchIndex = new Map<BatchId, ResourceBundleId>()

  constructor(options: ResourceBundleRegistryOptions = {}) {
    this.#batchIdFactory = options.batchIdFactory ?? createRandomBatchId
    this.#bundleIdFactory = options.bundleIdFactory ?? createRandomBundleId
    this.#fileReader = options.fileReader
    this.#objectUrls = options.objectUrls
    this.#batchWarningBytes = options.batchWarningBytes ?? MAX_BATCH_BYTES
  }

  create(files: readonly File[]): ResourceBundleCreationResult {
    const batchId = this.#batchIdFactory()
    const descriptors = files.map(createFileDescriptor)
    const mainFiles = descriptors.filter(isSupportedMainFile)
    const warnings = this.#createBatchWarnings(files)

    if (mainFiles.length === 0) {
      return {
        ok: false,
        batchId,
        error: {
          code: 'NO_SUPPORTED_MAIN_FILE',
          severity: 'blocking',
          scope: { kind: 'workspace' },
          userMessage:
            'No supported GLB, glTF, FBX, or OBJ main file was found.',
          recoverable: true,
        },
        warnings,
        unrecognizedFiles: files.map((file) => file.name),
      }
    }

    const bundleId = this.#bundleIdFactory()
    if (this.#entries.has(bundleId)) {
      throw new Error(`Duplicate ResourceBundleId: ${bundleId}`)
    }
    if (this.#batchIndex.has(batchId)) {
      throw new Error(`Duplicate BatchId: ${batchId}`)
    }

    const bundle = createResourceBundle({
      batchId,
      bundleId,
      files,
      fileReader: this.#fileReader,
      objectUrls: this.#objectUrls,
    })
    this.#entries.set(bundleId, {
      bundle,
      references: new Set(),
    })
    this.#batchIndex.set(batchId, bundleId)

    return {
      ok: true,
      batchId,
      bundleId,
      bundle,
      warnings,
      unrecognizedFiles: [],
    }
  }

  get(bundleId: ResourceBundleId): ResourceBundle | undefined {
    return this.#entries.get(bundleId)?.bundle
  }

  getByBatchId(batchId: BatchId): ResourceBundle | undefined {
    const bundleId = this.#batchIndex.get(batchId)
    return bundleId === undefined ? undefined : this.get(bundleId)
  }

  listBundleIds(): readonly ResourceBundleId[] {
    return [...this.#entries.keys()]
  }

  retain(bundleId: ResourceBundleId, referenceId: string): ResourceBundle {
    const entry = this.#entries.get(bundleId)
    if (entry === undefined) {
      throw new Error(`Unknown ResourceBundleId: ${bundleId}`)
    }
    entry.references.add(referenceId)
    return entry.bundle
  }

  releaseReference(
    bundleId: ResourceBundleId,
    referenceId: string,
    options: { readonly retryable?: boolean } = {},
  ): void {
    const entry = this.#entries.get(bundleId)
    if (entry === undefined || options.retryable === true) {
      return
    }
    if (!entry.references.delete(referenceId)) {
      return
    }
    if (entry.references.size === 0) {
      this.release(bundleId)
    }
  }

  release(bundleId: ResourceBundleId): void {
    const entry = this.#entries.get(bundleId)
    if (entry === undefined) {
      return
    }

    entry.bundle.release()
    this.#entries.delete(bundleId)
    this.#batchIndex.delete(entry.bundle.batchId)
  }

  dispose(): void {
    for (const bundleId of [...this.#entries.keys()]) {
      this.release(bundleId)
    }
  }

  #createBatchWarnings(files: readonly File[]): EditorWarning[] {
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0)
    if (totalBytes < this.#batchWarningBytes) {
      return []
    }

    return [
      {
        code: 'LARGE_BATCH',
        message: `This batch contains ${totalBytes} bytes and may use substantial memory.`,
      },
    ]
  }
}
