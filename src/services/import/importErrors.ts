import { ResourceResolutionError } from '@/services/import/ResourceBundle'
import { MetadataSidecarError } from '@/services/import/metadataSidecar'
import { MODEL_FORMAT_LABEL } from '@/services/import/importCapabilities'
import type { LoadQueueItem } from '@/types/editor'
import type {
  EditorError,
  EditorErrorCode,
} from '@/types/errors'

const USER_MESSAGES: Record<EditorErrorCode, string> = {
  NO_SUPPORTED_MAIN_FILE:
    `未找到支持的模型主文件，请选择 ${MODEL_FORMAT_LABEL}。`,
  UNSUPPORTED_FORMAT: 'This model format is not supported.',
  MISSING_DEPENDENCY: 'A required local model dependency is missing.',
  AMBIGUOUS_DEPENDENCY:
    'A model dependency matches more than one local file.',
  REMOTE_DEPENDENCY_BLOCKED:
    'Remote model dependencies are not allowed.',
  FILE_READ_FAILED: 'The model file could not be read.',
  MODEL_PARSE_FAILED: 'The model could not be parsed.',
  WEBGL_INITIALIZATION_FAILED: 'The 3D viewport could not be initialized.',
  INVALID_USER_DATA: 'The model contains invalid userData.',
  EXPORT_PREFLIGHT_FAILED: 'The model is not ready to export.',
  EXPORT_GENERATION_FAILED: 'The GLB file could not be generated.',
  DOWNLOAD_CREATION_FAILED: 'The exported file could not be downloaded.',
}

export class MainFileReadError extends Error {
  override readonly cause: unknown

  constructor(cause: unknown) {
    super('The model main file could not be read.', { cause })
    this.name = 'MainFileReadError'
    this.cause = cause
  }
}

export class ModelImportError extends Error implements EditorError {
  readonly code: EditorErrorCode
  readonly severity = 'blocking' as const
  readonly scope: EditorError['scope']
  readonly userMessage: string
  readonly technicalMessage: string | undefined
  readonly resourcePath: string | undefined
  readonly recoverable: boolean
  override readonly cause: unknown

  constructor(error: EditorError, cause?: unknown) {
    super(error.userMessage, { cause })
    this.name = 'ModelImportError'
    this.code = error.code
    this.scope = error.scope
    this.userMessage = error.userMessage
    this.technicalMessage = error.technicalMessage
    this.resourcePath = error.resourcePath
    this.recoverable = error.recoverable
    this.cause = cause
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  if (typeof error === 'string') {
    return error
  }
  return 'Unknown model import failure.'
}

export function toModelImportError(
  item: LoadQueueItem,
  error: unknown,
): ModelImportError {
  let primaryError = error
  while (
    primaryError instanceof AggregateError &&
    primaryError.errors.length > 0
  ) {
    primaryError = primaryError.errors[0]
  }
  if (primaryError instanceof ModelImportError) {
    return error === primaryError
      ? primaryError
      : new ModelImportError(primaryError, error)
  }

  let code: EditorErrorCode = 'MODEL_PARSE_FAILED'
  let resourcePath = item.mainFile.normalizedPath
  let recoverable = true

  if (primaryError instanceof ResourceResolutionError) {
    code = primaryError.code
    resourcePath = primaryError.resourcePath
    recoverable = primaryError.recoverable
  } else if (primaryError instanceof MainFileReadError) {
    code = 'FILE_READ_FAILED'
  } else if (primaryError instanceof MetadataSidecarError) {
    code = 'INVALID_USER_DATA'
    resourcePath = primaryError.resourcePath
  }

  return new ModelImportError(
    {
      code,
      severity: 'blocking',
      scope: {
        kind: 'queue-item',
        queueItemId: item.queueItemId,
      },
      userMessage: primaryError instanceof MetadataSidecarError ? primaryError.message : USER_MESSAGES[code],
      technicalMessage: errorMessage(
        primaryError instanceof MainFileReadError
          ? primaryError.cause
          : primaryError,
      ),
      resourcePath,
      recoverable,
    },
    error,
  )
}

export function unsupportedFormatError(
  item: LoadQueueItem,
): ModelImportError {
  return new ModelImportError({
    code: 'UNSUPPORTED_FORMAT',
    severity: 'blocking',
    scope: {
      kind: 'queue-item',
      queueItemId: item.queueItemId,
    },
    userMessage: USER_MESSAGES.UNSUPPORTED_FORMAT,
    technicalMessage: `No import adapter is registered for "${item.format}".`,
    resourcePath: item.mainFile.normalizedPath,
    recoverable: false,
  })
}
