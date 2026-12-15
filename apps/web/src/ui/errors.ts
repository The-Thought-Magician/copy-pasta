import { ConnectionLostError, RequestError } from '../net/connection.ts'

export function errorText(error: unknown): string {
  if (error instanceof ConnectionLostError) {
    return 'The laptop is not connected. Try again when it is back.'
  }
  if (error instanceof RequestError) return error.message
  return 'Something went wrong. Try again.'
}
