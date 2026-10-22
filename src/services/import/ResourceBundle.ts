import { IMPORT_PLUGINS } from '@/services/import/importCapabilities'
import { MetadataSidecarError } from '@/services/import/metadataSidecar'
import type {
  BatchId,
  EditorWarning,
  FileDescriptorDto,
  ResourceBundleId,
  ResourceFileId,
} from '@/types/editor'
import type { EditorErrorCode } from '@/types/errors'
import {
  canonicalizeResourceRequest,
  getCanonicalVirtualBasename,
  getVirtualFilePath,
  normalizeLocalFilePath,
  resolveCanonicalVirtualPath,
} from '@/utils/filePaths'

const SUPPORTED_MAIN_EXTENSIONS = new Set<string>(IMPORT_PLUGINS.flatMap((plugin) => [...plugin.formats]))
const MAX_RESOURCE_FILE_ID_ATTEMPTS = 100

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
  readMetadataSidecar?(): Promise<{ text: string, resourcePath: string } | null>
  resolve(requestUrl: string): string
  listResolutionWarnings(): readonly EditorWarning[]
  dispose(): void
}

export interface ResourceBundle {
  readonly bundleId: ResourceBundleId
  readonly batchId: BatchId
  listMainFiles(): readonly FileDescriptorDto[]
  addDependencies(mainFile: FileDescriptorDto, files: readonly File[]): void
  createAttempt(mainFile: FileDescriptorDto): ResourceAttempt
  release(): void
}

export interface CreateResourceBundleOptions {
  readonly bundleId: ResourceBundleId
  readonly batchId: BatchId
  readonly files: readonly File[]
  readonly fileReader?: ResourceFileReader
  readonly objectUrls?: ObjectUrlPort
  readonly resourceFileIdFactory?: () => ResourceFileId
}

interface FileDescriptor extends FileDescriptorDto {
  readonly file: File
}

interface ResourcePathIndexes {
  readonly exactRelativePath: Map<string, FileDescriptor[]>
  readonly insensitiveRelativePath: Map<string, FileDescriptor[]>
  readonly exactBasename: Map<string, FileDescriptor[]>
  readonly insensitiveBasename: Map<string, FileDescriptor[]>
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

export class DependencySupplementError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DependencySupplementError'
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
  const normalizedPath = normalizeLocalFilePath(virtualPath)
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

function createResourceFileId(): ResourceFileId {
  return `resource-file:${globalThis.crypto.randomUUID()}` as ResourceFileId
}

function issueUniqueResourceFileId(
  factory: () => ResourceFileId,
  issuedIds: Set<ResourceFileId>,
): ResourceFileId {
  for (
    let attempt = 0;
    attempt < MAX_RESOURCE_FILE_ID_ATTEMPTS;
    attempt += 1
  ) {
    const resourceFileId = factory()
    if (!issuedIds.has(resourceFileId)) {
      issuedIds.add(resourceFileId)
      return resourceFileId
    }
  }

  throw new Error('Unable to issue a unique ResourceFileId')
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

function addToIndex(
  index: Map<string, FileDescriptor[]>,
  key: string,
  descriptor: FileDescriptor,
): void {
  const candidates = index.get(key)
  if (candidates === undefined) {
    index.set(key, [descriptor])
    return
  }

  candidates.push(descriptor)
}

function createResourcePathIndexes(
  files: readonly FileDescriptor[],
): ResourcePathIndexes {
  const indexes: ResourcePathIndexes = {
    exactRelativePath: new Map(),
    insensitiveRelativePath: new Map(),
    exactBasename: new Map(),
    insensitiveBasename: new Map(),
  }

  for (const descriptor of files) {
    const basename = getCanonicalVirtualBasename(
      descriptor.normalizedPath,
    )
    addToIndex(
      indexes.exactRelativePath,
      descriptor.normalizedPath,
      descriptor,
    )
    addToIndex(
      indexes.insensitiveRelativePath,
      descriptor.normalizedPath.toLowerCase(),
      descriptor,
    )
    addToIndex(indexes.exactBasename, basename, descriptor)
    addToIndex(
      indexes.insensitiveBasename,
      basename.toLowerCase(),
      descriptor,
    )
  }

  return indexes
}

function candidatePaths(
  candidates: readonly FileDescriptor[],
): readonly string[] {
  return candidates.map((candidate) => candidate.normalizedPath)
}

function hasUriScheme(value: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/iu.test(value)
}

function hasEncodedUriBoundary(value: string): boolean {
  return (
    /^[a-z][a-z0-9+.-]*%3a/iu.test(value) ||
    /^(?:(?:%2f)|(?:%5c)){2}/iu.test(value)
  )
}

function hexNibble(code: number): number {
  if (code >= 0x30 && code <= 0x39) {
    return code - 0x30
  }
  if (code >= 0x41 && code <= 0x46) {
    return code - 0x41 + 10
  }
  if (code >= 0x61 && code <= 0x66) {
    return code - 0x61 + 10
  }
  return -1
}

function base64Value(code: number): number {
  if (code >= 0x41 && code <= 0x5a) {
    return code - 0x41
  }
  if (code >= 0x61 && code <= 0x7a) {
    return code - 0x61 + 26
  }
  if (code >= 0x30 && code <= 0x39) {
    return code - 0x30 + 52
  }
  if (code === 0x2b) {
    return 62
  }
  if (code === 0x2f) {
    return 63
  }
  return -1
}

function isBase64Whitespace(code: number): boolean {
  return (
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0c ||
    code === 0x0d ||
    code === 0x20
  )
}

function isStrictBase64Payload(value: string, startIndex: number): boolean {
  // Scan in place: validation must not materialize decoded embedded resources.
  let characterCount = 0
  let paddingCount = 0
  let seenPadding = false

  for (let index = startIndex; index < value.length; index += 1) {
    let code = value.charCodeAt(index)
    if (code === 0x25) {
      if (index + 2 >= value.length) {
        return false
      }
      const highNibble = hexNibble(value.charCodeAt(index + 1))
      const lowNibble = hexNibble(value.charCodeAt(index + 2))
      if (highNibble === -1 || lowNibble === -1) {
        return false
      }
      code = highNibble * 16 + lowNibble
      index += 2
    }

    if (isBase64Whitespace(code)) {
      continue
    }
    if (code === 0x3d) {
      seenPadding = true
      paddingCount += 1
      characterCount += 1
      if (paddingCount > 2) {
        return false
      }
      continue
    }

    const decodedValue = base64Value(code)
    if (decodedValue === -1 || seenPadding) {
      return false
    }
    characterCount += 1
  }

  if (characterCount === 0) {
    return true
  }
  if (paddingCount > 0) {
    return characterCount % 4 === 0
  }
  // Browser forgiving-base64 accepts unpadded remainders 2 and 3.
  return characterCount % 4 !== 1
}

function isValidDataUri(value: string): boolean {
  if (!/^data:/iu.test(value)) {
    return false
  }

  const commaIndex = value.indexOf(',', 5)
  if (commaIndex === -1) {
    return false
  }
  for (let index = 5; index < commaIndex; index += 1) {
    if (/\s/u.test(value[index]!)) {
      return false
    }
  }

  const base64Suffix = ';base64'
  const hasBase64Suffix =
    commaIndex >= base64Suffix.length &&
    value
      .slice(commaIndex - base64Suffix.length, commaIndex)
      .toLowerCase() === base64Suffix

  return (
    !hasBase64Suffix ||
    isStrictBase64Payload(value, commaIndex + 1)
  )
}

type AttemptCleanup = () => void

class LocalResourceAttempt implements ResourceAttempt {
  readonly #mainFile: FileDescriptor
  readonly #pathIndexes: ResourcePathIndexes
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
    pathIndexes: ResourcePathIndexes,
    fileReader: ResourceFileReader,
    objectUrls: ObjectUrlPort,
    onDispose: () => void,
    registerCleanup: (
      attempt: LocalResourceAttempt,
      cleanup: AttemptCleanup,
    ) => void,
  ) {
    this.#mainFile = mainFile
    this.#pathIndexes = pathIndexes
    this.#fileReader = fileReader
    this.#objectUrls = objectUrls
    this.#onDispose = onDispose
    registerCleanup(this, () => this.#disposeInternal())
  }

  readMainAsArrayBuffer(): Promise<ArrayBuffer> {
    this.#assertActive()
    return this.#fileReader.readAsArrayBuffer(this.#mainFile.file)
  }

  readMainAsText(): Promise<string> {
    this.#assertActive()
    return this.#fileReader.readAsText(this.#mainFile.file)
  }

  async readMetadataSidecar(): Promise<{ text: string, resourcePath: string } | null> {
    this.#assertActive()
    const path = `${this.#mainFile.normalizedPath}.userdata.json`
    // Business data must never fall back to an unrelated directory's basename.
    const candidates = this.#pathIndexes.exactRelativePath.get(path)
      ?? this.#pathIndexes.insensitiveRelativePath.get(path.toLowerCase())
      ?? []
    if (candidates.length > 1) {
      throw new ResourceResolutionError('AMBIGUOUS_DEPENDENCY', path, candidatePaths(candidates))
    }
    const file = candidates[0]
    if (file === undefined) return null
    if (file.byteLength > 1024 * 1024) {
      throw new MetadataSidecarError(file.normalizedPath, 'userData 配套文件超过 1 MiB，请只提供对象级业务属性。')
    }
    if (file.normalizedPath !== path) this.#recordCaseMismatchWarning(path, file)
    let text: string
    try {
      text = await this.#fileReader.readAsText(file.file)
    } catch (error) {
      throw new MetadataSidecarError(file.normalizedPath, '无法读取 userData 配套文件。', error)
    }
    this.#assertActive()
    return { text, resourcePath: file.normalizedPath }
  }

  resolve(requestUrl: string): string {
    this.#assertActive()

    if (this.#ownedUrls.has(requestUrl)) {
      return requestUrl
    }
    if (/^data:/iu.test(requestUrl)) {
      if (isValidDataUri(requestUrl)) {
        return requestUrl
      }
      throw new ResourceResolutionError(
        'REMOTE_DEPENDENCY_BLOCKED',
        requestUrl,
      )
    }

    const canonicalRequest = canonicalizeResourceRequest(requestUrl)
    if (/^data:/iu.test(canonicalRequest)) {
      throw new ResourceResolutionError(
        'REMOTE_DEPENDENCY_BLOCKED',
        requestUrl,
      )
    }
    if (
      canonicalRequest.startsWith('//') ||
      hasUriScheme(canonicalRequest) ||
      hasEncodedUriBoundary(canonicalRequest)
    ) {
      throw new ResourceResolutionError(
        'REMOTE_DEPENDENCY_BLOCKED',
        requestUrl,
      )
    }

    const descriptor = this.#resolveLocalFile(
      canonicalRequest,
      requestUrl,
    )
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
    this.#disposeInternal()
  }

  #disposeInternal(): void {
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

  #resolveLocalFile(
    canonicalRequest: string,
    requestUrl: string,
  ): FileDescriptor {
    const relativePath = resolveCanonicalVirtualPath(
      this.#mainFile.normalizedPath,
      canonicalRequest,
    )
    const exactRelative =
      this.#pathIndexes.exactRelativePath.get(relativePath) ?? []
    const exactMatch = this.#selectCandidate(
      exactRelative,
      requestUrl,
      false,
    )
    if (exactMatch !== undefined) {
      return exactMatch
    }

    const lowerRelativePath = relativePath.toLowerCase()
    const insensitiveRelative =
      this.#pathIndexes.insensitiveRelativePath.get(
        lowerRelativePath,
      ) ?? []
    const insensitiveMatch = this.#selectCandidate(
      insensitiveRelative,
      requestUrl,
      true,
    )
    if (insensitiveMatch !== undefined) {
      return insensitiveMatch
    }

    const requestedBasename =
      getCanonicalVirtualBasename(relativePath)
    const exactBasename =
      this.#pathIndexes.exactBasename.get(requestedBasename) ?? []
    const basenameMatch = this.#selectCandidate(
      exactBasename,
      requestUrl,
      false,
    )
    if (basenameMatch !== undefined) {
      return basenameMatch
    }

    const lowerBasename = requestedBasename.toLowerCase()
    const insensitiveBasename =
      this.#pathIndexes.insensitiveBasename.get(lowerBasename) ?? []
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

type BundleReleaseState =
  | 'active'
  | 'releasing'
  | 'release-pending'
  | 'released'

export class LocalResourceBundle implements ResourceBundle {
  readonly bundleId: ResourceBundleId
  readonly batchId: BatchId
  readonly #fileReader: ResourceFileReader
  readonly #objectUrls: ObjectUrlPort
  readonly #attemptCleanups = new Map<
    LocalResourceAttempt,
    AttemptCleanup
  >()
  readonly #pathIndexes: ResourcePathIndexes
  #files: FileDescriptor[]
  #mainFiles: FileDescriptor[]
  readonly #filesById = new Map<ResourceFileId, FileDescriptor>()
  readonly #mainFileIds = new Set<ResourceFileId>()
  readonly #supplements = new Map<ResourceFileId, {
    files: readonly FileDescriptor[]
    indexes: ResourcePathIndexes
  }>()
  #releaseState: BundleReleaseState = 'active'

  constructor(options: CreateResourceBundleOptions) {
    this.bundleId = options.bundleId
    this.batchId = options.batchId
    this.#fileReader = options.fileReader ?? DEFAULT_FILE_READER
    this.#objectUrls = options.objectUrls ?? DEFAULT_OBJECT_URLS
    const resourceFileIdFactory =
      options.resourceFileIdFactory ?? createResourceFileId
    const issuedResourceFileIds = new Set<ResourceFileId>()
    this.#files = options.files.map((file) =>
      createFileDescriptor(
        file,
        issueUniqueResourceFileId(
          resourceFileIdFactory,
          issuedResourceFileIds,
        ),
      ),
    )
    this.#pathIndexes = createResourcePathIndexes(this.#files)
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

  addDependencies(mainFile: FileDescriptorDto, files: readonly File[]): void {
    const ownedMainFile = this.#getOwnedMainFile(mainFile)
    if (files.length === 0) {
      return
    }
    const previous = this.#supplements.get(ownedMainFile.resourceFileId)
    const combined = [...this.#files, ...(previous?.files ?? [])]
    const occupiedPaths = new Set(
      combined.map((descriptor) => descriptor.normalizedPath.toLowerCase()),
    )
    const issuedIds = new Set(combined.map((descriptor) => descriptor.resourceFileId))
    const additions: FileDescriptor[] = []

    for (const file of files) {
      if (isSupportedMainFileName(file.name)) {
        throw new DependencySupplementError(
          `“${file.name}”是主模型。这里只补充依赖文件；请通过“加载模型”导入新模型。`,
        )
      }
      const descriptor = createFileDescriptor(
        file,
        issueUniqueResourceFileId(createResourceFileId, issuedIds),
      )
      const key = descriptor.normalizedPath.toLowerCase()
      if (occupiedPaths.has(key)) {
        throw new DependencySupplementError(
          `路径“${descriptor.virtualPath}”已存在，本次文件均未加入。请只选择尚未加入的依赖；已有文件不会被覆盖。`,
        )
      }
      occupiedPaths.add(key)
      additions.push(descriptor)
    }

    // Commit only after the entire selection is valid. Each main file has its
    // own immutable lookup snapshot; other queue items retain the original.
    this.#supplements.set(ownedMainFile.resourceFileId, {
      files: [...(previous?.files ?? []), ...additions],
      indexes: createResourcePathIndexes([...combined, ...additions]),
    })
  }

  #getOwnedMainFile(mainFile: FileDescriptorDto): FileDescriptor {
    if (this.#releaseState !== 'active') {
      throw new Error(
        this.#releaseState === 'released'
          ? 'ResourceBundle has been released'
          : 'ResourceBundle release is pending',
      )
    }
    const resourceFileId = mainFile.resourceFileId
    const ownedMainFile = this.#filesById.get(resourceFileId)
    if (
      ownedMainFile === undefined ||
      !this.#mainFileIds.has(resourceFileId)
    ) {
      throw new Error('Main file does not belong to this ResourceBundle')
    }

    return ownedMainFile
  }

  createAttempt(mainFile: FileDescriptorDto): ResourceAttempt {
    const ownedMainFile = this.#getOwnedMainFile(mainFile)
    const attempt = new LocalResourceAttempt(
      ownedMainFile,
      this.#supplements.get(ownedMainFile.resourceFileId)?.indexes
        ?? this.#pathIndexes,
      this.#fileReader,
      this.#objectUrls,
      () => this.#attemptCleanups.delete(attempt),
      (registeredAttempt, cleanup) => {
        this.#attemptCleanups.set(registeredAttempt, cleanup)
      },
    )
    return attempt
  }

  release(): void {
    if (
      this.#releaseState === 'released' ||
      this.#releaseState === 'releasing'
    ) {
      return
    }
    this.#releaseState = 'releasing'

    const errors: unknown[] = []
    for (const [attempt, cleanup] of [
      ...this.#attemptCleanups.entries(),
    ]) {
      try {
        cleanup()
        this.#attemptCleanups.delete(attempt)
      } catch (error) {
        this.#attemptCleanups.set(attempt, cleanup)
        errors.push(error)
      }
    }

    if (errors.length > 0) {
      this.#releaseState = 'release-pending'
      throw new AggregateError(
        errors,
        'One or more resource attempts could not be disposed.',
      )
    }

    try {
      this.#filesById.clear()
      this.#mainFileIds.clear()
      this.#supplements.clear()
      this.#pathIndexes.exactRelativePath.clear()
      this.#pathIndexes.insensitiveRelativePath.clear()
      this.#pathIndexes.exactBasename.clear()
      this.#pathIndexes.insensitiveBasename.clear()
      this.#mainFiles = []
      this.#files = []
      this.#releaseState = 'released'
    } catch (error) {
      this.#releaseState = 'release-pending'
      throw error
    }
  }
}

export function createResourceBundle(
  options: CreateResourceBundleOptions,
): ResourceBundle {
  return new LocalResourceBundle(options)
}
