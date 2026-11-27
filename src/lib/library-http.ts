import { LibraryDatabaseUnavailableError } from '@/db/index.js';
import { LibraryConfigurationError, LibraryInputError } from './library-contracts.js';

export const libraryNoStore = { 'Cache-Control': 'no-store' };

export class LibraryMediaTypeError extends Error {
  readonly status = 415;
}

export async function readLibraryJson(request: Request): Promise<unknown> {
  if (
    request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json'
  ) {
    throw new LibraryMediaTypeError('Content-Type must be application/json.');
  }
  try {
    return await request.json();
  } catch {
    throw new LibraryInputError('Invalid JSON body.');
  }
}

export function libraryJson(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: libraryNoStore });
}

export function libraryDenied(response: Response): Response {
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

export function libraryError(error: unknown, operation: string): Response {
  if (error instanceof LibraryInputError) {
    return libraryJson(
      { error: error.message, ...(error.issues ? { issues: error.issues } : {}) },
      400,
    );
  }
  if (error instanceof LibraryMediaTypeError) return libraryJson({ error: error.message }, 415);
  if (
    error instanceof LibraryConfigurationError ||
    error instanceof LibraryDatabaseUnavailableError
  ) {
    return libraryJson({ error: 'Library is unavailable.' }, 503);
  }
  const code = (error as { code?: unknown } | null)?.code;
  const constraint = (error as { constraint?: unknown } | null)?.constraint;
  if (code === '23505' && constraint === 'contents_featured_order_unique') {
    return libraryJson({ error: 'Featured order is already in use.' }, 409);
  }
  if (['23514', '23502', '22001', '22008', '22007', '22P02'].includes(String(code))) {
    return libraryJson({ error: 'Invalid Library content.' }, 400);
  }
  if (
    [
      'ECONNREFUSED',
      'ECONNRESET',
      'EHOSTUNREACH',
      'ENETUNREACH',
      'EPIPE',
      'ENOTFOUND',
      'ETIMEDOUT',
      'DEPTH_ZERO_SELF_SIGNED_CERT',
      'SELF_SIGNED_CERT_IN_CHAIN',
      'CERT_HAS_EXPIRED',
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      'ERR_TLS_CERT_ALTNAME_INVALID',
      '53300',
      '57P01',
      '28P01',
      '42P01',
      '57014',
    ].includes(String(code)) ||
    String(code).startsWith('08')
  ) {
    console.error(`Library ${operation} unavailable.`, { code });
    return libraryJson({ error: 'Library is unavailable.' }, 503);
  }
  console.error(`Library ${operation} failed.`, {
    code: typeof code === 'string' ? code : 'unknown',
  });
  return libraryJson({ error: 'Library request failed.' }, 500);
}
