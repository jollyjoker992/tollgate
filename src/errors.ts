import type { Api } from './types';

export type ErrorType =
  | 'invalid_request_error'
  | 'authentication_error'
  | 'billing_error'
  | 'permission_error'
  | 'not_found_error'
  | 'request_too_large'
  | 'rate_limit_error'
  | 'api_error';

/** An error in the shape the caller's SDK expects for the API it is using. */
export function errorResponse(
  api: Api,
  status: number,
  type: ErrorType,
  message: string,
  headers?: Record<string, string>,
): Response {
  const body =
    api === 'messages'
      ? { type: 'error', error: { type, message } }
      : { error: { message, type, param: null, code: type } };
  return Response.json(body, { status, headers });
}

export const apiOfPath = (path: string): Api => (path.startsWith('/v1/messages') ? 'messages' : 'chat');
