import type { ModelId, ObjectUuid, QueueItemId } from './editor'

export type UserDataValidationCode =
  | 'ROOT_NOT_OBJECT'
  | 'UNSUPPORTED_TYPE'
  | 'NON_FINITE_NUMBER'
  | 'SPARSE_ARRAY'
  | 'CIRCULAR_REFERENCE'
  | 'NON_PLAIN_OBJECT'
  | 'DANGEROUS_KEY'
  | 'GLTF_EXTENSIONS_PRESENT'

export interface UserDataValidationIssue {
  path: string
  code: UserDataValidationCode
  severity: 'error' | 'warning'
  message: string
}

export class UserDataValidationError extends TypeError {
  readonly code = 'INVALID_USER_DATA'
  readonly path: string
  readonly issues: readonly UserDataValidationIssue[]

  constructor(issues: readonly UserDataValidationIssue[]) {
    const firstBlockingIssue = issues.find((issue) => issue.severity === 'error')
    const firstIssue = firstBlockingIssue ?? issues[0]
    const path = firstIssue?.path ?? '$'
    const detail = firstIssue?.message ?? 'userData validation failed'

    super(`Invalid userData at ${path}: ${detail}`)
    this.name = 'UserDataValidationError'
    this.path = path
    this.issues = [...issues]
  }
}

export type EditorErrorCode =
  | 'NO_SUPPORTED_MAIN_FILE'
  | 'UNSUPPORTED_FORMAT'
  | 'MISSING_DEPENDENCY'
  | 'AMBIGUOUS_DEPENDENCY'
  | 'REMOTE_DEPENDENCY_BLOCKED'
  | 'FILE_READ_FAILED'
  | 'MODEL_PARSE_FAILED'
  | 'WEBGL_INITIALIZATION_FAILED'
  | 'INVALID_USER_DATA'
  | 'EXPORT_PREFLIGHT_FAILED'
  | 'EXPORT_GENERATION_FAILED'
  | 'DOWNLOAD_CREATION_FAILED'

export interface EditorError {
  code: EditorErrorCode
  severity: 'blocking'
  scope:
    | { kind: 'workspace' }
    | { kind: 'queue-item'; queueItemId: QueueItemId }
    | { kind: 'model'; modelId: ModelId }
    | { kind: 'object'; modelId: ModelId; uuid: ObjectUuid }
  userMessage: string
  technicalMessage?: string
  resourcePath?: string
  recoverable: boolean
}
