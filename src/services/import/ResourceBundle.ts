import type {
  BatchId,
  EditorWarning,
  FileDescriptorDto,
  ResourceBundleId,
  ResourceFileId,
} from '@/types/editor'
import type { EditorErrorCode } from '@/types/errors'
import {
  getVirtualBasename,
  getVirtualFilePath,
  normalizeResourceRequest,
  normalizeVirtualPath,
  resolveVirtualPath,
} from '@/utils/filePaths'

const SUPPORTED_MAIN_EXTENSIONS = new Set(['glb', 'gltf', 'fbx', 'obj'])

type ResourceResolutionErrorCode = Extract<
  EditorErrorCode,
  | 'MISSING_DEPENDENCY'
  | 'AMBIGUOUS_DEPENDENCY'
  | 'REMOTE_DEPENDENCY_BLOCKED'
>

export interface ResourceFileReader {
  readAsArrayBuffer(file: File): Promise<ArrayBuffer>
  readAsText(file: File): Promise<string>
}

export interface ObjectUrlPort {
  createObjectURL(blob: Blob): string
  revokeObjectURL(url: string): void
}

export interface ResourceAttempt {
  readMainAsArrayBuffer(): Promise<ArrayBuffer>
  readMainAsText(): Promise<string>
  resolve(requestUrl: string): string
  listResolutionWarnings(): readonly EditorWarning[]
  dispose(): void
}

export interface ResourceBundle {
  readonly bundleId: ResourceBundleId
  readonly batchId: BatchId
  listMainFiles(): readonly FileDescriptorDto[]
  createAttempt(mainFile: FileDescriptorDto): ResourceAttempt
  release(): void
}

export interface CreateResourceBundleOptions {
  readonly bundleId: ResourceBundleId
  readonly batchId: BatchId
  readonly files: readonly File[]
  readonly fileReader?: ResourceFileReader
  readonly objectUrls?: ObjectUrlPort
}

interface FileDescriptor extends FileDescriptorDto {
  readonly file: File
}

export class ResourceResolutionError extends Error {
  readonly code: ResourceResolutionErrorCode
  readonly severity = 'blocking' as const
  readonly resourcePath: string
  readonly recoverable: boolean
  readonly candidates: readonly string[]

  constructor(
    code: ResourceResolutionErrorCode,
    resourcePath: string,
    candidates: readonly string[] = [],
  ) {
    const detail =
      candidates.length === 0
        ? resourcePath
        : `${resourcePath} (${candidates.join(', ')})`
    super(`${code}: ${detail}`)
    this.name = 'ResourceResolutionError'
    this.code = code
    this.resourcePath = resourcePath
    this.recoverable = code !== 'REMOTE_DEPENDENCY_BLOCKED'
    this.candidates = [...candidates]
  }
}

const DEFAULT_FILE_READER: ResourceFileReader = {
  readAsArrayBuffer: (file) => file.arrayBuffer(),
  readAsText: (file) => file.text(),
}

const DEFAULT_OBJECT_URLS: ObjectUrlPort = {
  createObjectURL: (blob) => URL.createObjectURL(blob),
  revokeObjectURL: (url) => URL.revokeObjectURL(url),
}

function createFileDescriptor(
  file: File,
  resourceFileId: ResourceFileId,
): FileDescriptor {
  const virtualPath = getVirtualFilePath(file)
  const normalizedPath = normalizeVirtualPath(virtualPath)
  const displayName = file.name

  return Object.freeze({
    file,
    resourceFileId,
    displayName,
    virtualPath,
    normalizedPath,
    extension: getFileExtension(displayName),
    byteLength: file.size,
  })
}

function getFileExtension(fileName: string): string {
  const extensionSeparator = fileName.lastIndexOf('.')
  return extensionSeparator === -1
    ? ''
    : fileName.slice(extensionSeparator + 1).toLocaleLowerCase()
}

export function isSupportedMainFileName(fileName: string): boolean {
  return SUPPORTED_MAIN_EXTENSIONS.has(getFileExtension(fileName))
}

function isSupportedMainFile(descriptor: FileDescriptor): boolean {
  return isSupportedMainFileName(descriptor.displayName)
}

function createResourceFileId(
  bundleId: ResourceBundleId,
  stableIndex: number,
): ResourceFileId {
  return `${bundleId}:resource-file:${stableIndex}` as ResourceFileId
}

function toFileDescriptorDto(
  descriptor: FileDescriptor,
): FileDescriptorDto {
  return Object.freeze({
    resourceFileId: descriptor.resourceFileId,
    displayName: descriptor.displayName,
    virtualPath: descriptor.virtualPath,
    normalizedPath: descriptor.normalizedPath,
    extension: descriptor.extension,
    byteLength: descriptor.byteLength,
  })
}

function findCandidates(
  files: readonly FileDescriptor[],
  predicate: (file: FileDescriptor) => boolean,
): FileDescriptor[] {
  return files.filter(predicate)
}

function candidatePaths(
  candidates: readonly FileDescriptor[],
): readonly string[] {
  return candidates.map((candidate) => candidate.normalizedPath)
}

function hasUriScheme(value: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/iu.test(value)
}

function isValidDataUri(value: string): boolean {
  return /^data:[^,\s]*,[\s\S]*$/iu.test(value)
}

class LocalResourceAttempt implements ResourceAttempt {
  readonly #mainFile: FileDescriptor
  readonly #files: readonly FileDescriptor[]
  readonly #fileReader: ResourceFileReader
  readonly #objectUrls: ObjectUrlPort
  readonly #onDispose: () => void
  readonly #ownedUrls = new Set<string>()
  readonly #fileUrls = new Map<File, string>()
  readonly #warnings: EditorWarning[] = []
  readonly #warningKeys = new Set<string>()
  #disposed = false

  constructor(
    mainFile: FileDescriptor,
    files: readonly FileDescriptor[],
    fileReader: ResourceFileReader,
    objectUrls: ObjectUrlPort,
    onDispose: () => void,
  ) {
    this.#mainFile = mainFile
    this.#files = files
    this.#fileReader = fileReader
    this.#objectUrls = objectUrls
    this.#onDispose = onDispose
  }

  readMainAsArrayBuffer(): Promise<ArrayBuffer> {
    this.#assertActive()
    return this.#fileReader.readAsArrayBuffer(this.#mainFile.file)
  }

  readMainAsText(): Promise<string> {
    this.#assertActive()
    return this.#fileReader.readAsText(this.#mainFile.file)
  }

  resolve(requestUrl: string): string {
    this.#assertActive()
    const trimmedUrl = requestUrl.trim()
    const normalizedRequest = normalizeResourceRequest(requestUrl)

    if (this.#ownedUrls.has(requestUrl)) {
      return requestUrl
    }
    if (/^data:/iu.test(normalizedRequest)) {
      if (
        requestUrl === trimmedUrl &&
        /^data:/iu.test(trimmedUrl) &&
        isValidDataUri(trimmedUrl)
      ) {
        return requestUrl
      }
      throw new ResourceResolutionError(
        'REMOTE_DEPENDENCY_BLOCKED',
        requestUrl,
      )
    }
    if (
      normalizedRequest.startsWith('//') ||
      hasUriScheme(normalizedRequest)
    ) {
      throw new ResourceResolutionError(
        'REMOTE_DEPENDENCY_BLOCKED',
        requestUrl,
      )
    }

    const descriptor = this.#resolveLocalFile(requestUrl)
    const existingUrl = this.#fileUrls.get(descriptor.file)
    if (existingUrl !== undefined) {
      return existingUrl
    }

    const objectUrl = this.#objectUrls.createObjectURL(descriptor.file)
    this.#fileUrls.set(descriptor.file, objectUrl)
    this.#ownedUrls.add(objectUrl)
    return objectUrl
  }

  listResolutionWarnings(): readonly EditorWarning[] {
    return this.#warnings.map((warning) => ({ ...warning }))
  }

  dispose(): void {
    if (this.#disposed) {
      return
    }
    this.#disposed = true

    try {
      for (const objectUrl of this.#ownedUrls) {
        try {
          this.#objectUrls.revokeObjectURL(objectUrl)
        } catch {
          // Revocation is best-effort, but every owned URL is still attempted.
        }
      }
    } finally {
      this.#ownedUrls.clear()
      this.#fileUrls.clear()
      this.#onDispose()
    }
  }

  #resolveLocalFile(requestUrl: string): FileDescriptor {
    const relativePath = resolveVirtualPath(
      this.#mainFile.normalizedPath,
      requestUrl,
    )
    const exactRelative = findCandidates(
      this.#files,
      (file) => file.normalizedPath === relativePath,
    )
    const exactMatch = this.#selectCandidate(
      exactRelative,
      requestUrl,
      false,
    )
    if (exactMatch !== undefined) {
      return exactMatch
    }

    const lowerRelativePath = relativePath.toLocaleLowerCase()
    const insensitiveRelative = findCandidates(
      this.#files,
      (file) =>
        file.normalizedPath.toLocaleLowerCase() === lowerRelativePath,
    )
    const insensitiveMatch = this.#selectCandidate(
      insensitiveRelative,
      requestUrl,
      true,
    )
    if (insensitiveMatch !== undefined) {
      return insensitiveMatch
    }

    const requestedBasename = getVirtualBasename(relativePath)
    const exactBasename = findCandidates(
      this.#files,
      (file) => getVirtualBasename(file.normalizedPath) === requestedBasename,
    )
    const basenameMatch = this.#selectCandidate(
      exactBasename,
      requestUrl,
      false,
    )
    if (basenameMatch !== undefined) {
      return basenameMatch
    }

    const lowerBasename = requestedBasename.toLocaleLowerCase()
    const insensitiveBasename = findCandidates(
      this.#files,
      (file) =>
        getVirtualBasename(file.normalizedPath).toLocaleLowerCase() ===
        lowerBasename,
    )
    const insensitiveBasenameMatch = this.#selectCandidate(
      insensitiveBasename,
      requestUrl,
      true,
    )
    if (insensitiveBasenameMatch !== undefined) {
      return insensitiveBasenameMatch
    }

    throw new ResourceResolutionError('MISSING_DEPENDENCY', requestUrl)
  }

  #selectCandidate(
    candidates: readonly FileDescriptor[],
    requestUrl: string,
    warnOnMatch: boolean,
  ): FileDescriptor | undefined {
    if (candidates.length > 1) {
      throw new ResourceResolutionError(
        'AMBIGUOUS_DEPENDENCY',
        requestUrl,
        candidatePaths(candidates),
      )
    }

    const candidate = candidates[0]
    if (candidate !== undefined && warnOnMatch) {
      this.#recordCaseMismatchWarning(requestUrl, candidate)
    }
    return candidate
  }

  #recordCaseMismatchWarning(
    requestUrl: string,
    candidate: FileDescriptor,
  ): void {
    const key = `${requestUrl}\0${candidate.normalizedPath}`
    if (this.#warningKeys.has(key)) {
      return
    }
    this.#warningKeys.add(key)
    this.#warnings.push({
      code: 'DEPENDENCY_CASE_MISMATCH',
      message: `Resolved "${requestUrl}" using case-insensitive matching.`,
      resourcePath: candidate.normalizedPath,
    })
  }

  #assertActive(): void {
    if (this.#disposed) {
      throw new Error('ResourceAttempt has been disposed')
    }
  }
}

export class LocalResourceBundle implements ResourceBundle {
  readonly bundleId: ResourceBundleId
  readonly batchId: BatchId
  readonly #fileReader: ResourceFileReader
  readonly #objectUrls: ObjectUrlPort
  readonly #attempts = new Set<LocalResourceAttempt>()
  #files: FileDescriptor[]
  #mainFiles: FileDescriptor[]
  readonly #filesById = new Map<ResourceFileId, FileDescriptor>()
  readonly #mainFileIds = new Set<ResourceFileId>()
  #released = false

  constructor(options: CreateResourceBundleOptions) {
    this.bundleId = options.bundleId
    this.batchId = options.batchId
    this.#fileReader = options.fileReader ?? DEFAULT_FILE_READER
    this.#objectUrls = options.objectUrls ?? DEFAULT_OBJECT_URLS
    this.#files = options.files.map((file, index) =>
      createFileDescriptor(
        file,
        createResourceFileId(options.bundleId, index),
      ),
    )
    this.#mainFiles = this.#files.filter(isSupportedMainFile)
    for (const descriptor of this.#files) {
      this.#filesById.set(descriptor.resourceFileId, descriptor)
    }
    for (const descriptor of this.#mainFiles) {
      this.#mainFileIds.add(descriptor.resourceFileId)
    }
  }

  listMainFiles(): readonly FileDescriptorDto[] {
    return this.#mainFiles.map(toFileDescriptorDto)
  }

  createAttempt(mainFile: FileDescriptorDto): ResourceAttempt {
    if (this.#released) {
      throw new Error('ResourceBundle has been released')
    }
    const ownedMainFile = this.#filesById.get(mainFile.resourceFileId)
    if (
      ownedMainFile === undefined ||
      !this.#mainFileIds.has(mainFile.resourceFileId)
    ) {
      throw new Error('Main file does not belong to this ResourceBundle')
    }

    const attempt = new LocalResourceAttempt(
      ownedMainFile,
      this.#files,
      this.#fileReader,
      this.#objectUrls,
      () => this.#attempts.delete(attempt),
    )
    this.#attempts.add(attempt)
    return attempt
  }

  release(): void {
    if (this.#released) {
      return
    }
    this.#released = true

    for (const attempt of [...this.#attempts]) {
      attempt.dispose()
    }
    this.#attempts.clear()
    this.#filesById.clear()
    this.#mainFileIds.clear()
    this.#mainFiles = []
    this.#files = []
  }
}

export function createResourceBundle(
  options: CreateResourceBundleOptions,
): ResourceBundle {
  return new LocalResourceBundle(options)
}
