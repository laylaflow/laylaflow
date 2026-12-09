/** Typed operational errors safe to map to HTTP without exposing provider/SQL details. */
export class ServiceError extends Error {
  readonly code: string
  readonly statusCode: number
  readonly cause?: unknown

  constructor(code: string, statusCode: number, message: string, cause?: unknown) {
    super(message)
    this.name = 'ServiceError'
    this.code = code
    this.statusCode = statusCode
    this.cause = cause
  }
}
