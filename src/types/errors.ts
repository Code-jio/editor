export type UserDataValidationReason =
  | 'ACCESSOR_PROPERTY'
  | 'CYCLIC_REFERENCE'
  | 'NON_ENUMERABLE_PROPERTY'
  | 'NON_FINITE_NUMBER'
  | 'NON_PLAIN_ARRAY'
  | 'NON_PLAIN_OBJECT'
  | 'OWN_PROTO_PROPERTY'
  | 'SPARSE_ARRAY'
  | 'SYMBOL_KEY'
  | 'UNSUPPORTED_VALUE'

export class UserDataValidationError extends TypeError {
  readonly code = 'INVALID_USER_DATA'

  constructor(
    readonly path: string,
    readonly reason: UserDataValidationReason,
    detail: string,
  ) {
    super(`Invalid userData at ${path}: ${detail}`)
    this.name = 'UserDataValidationError'
  }
}
