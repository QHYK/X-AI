import { getLibraryDatabasePool } from '@/db/index.js';
import { adminApiError } from '@/lib/admin-auth.js';
import {
  libraryAssetBaseUrl,
  parseLibraryId,
  parseLibraryWriteInput,
} from '@/lib/library-contracts.js';
import {
  deleteLibraryContent,
  libraryRow,
  lockLibraryContent,
  toAdminLibraryItem,
  updateLibraryContent,
} from '@/lib/library-contents.js';
import { libraryDenied, libraryError, libraryJson, readLibraryJson } from '@/lib/library-http.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context): Promise<Response> {
  const denied = await adminApiError(request);
  if (denied) return libraryDenied(denied);
  try {
    const id = parseLibraryId((await context.params).id);
    const base = libraryAssetBaseUrl();
    const row = await libraryRow(getLibraryDatabasePool(), id);
    return row
      ? libraryJson({ item: toAdminLibraryItem(row, base) })
      : libraryJson({ error: 'Library content not found.' }, 404);
  } catch (error) {
    return libraryError(error, 'admin detail');
  }
}

export async function PUT(request: Request, context: Context): Promise<Response> {
  const denied = await adminApiError(request);
  if (denied) return libraryDenied(denied);
  try {
    const id = parseLibraryId((await context.params).id);
    const body = await readLibraryJson(request);
    const base = libraryAssetBaseUrl();
    const client = await getLibraryDatabasePool().connect();
    let open = false;
    try {
      await client.query('BEGIN');
      open = true;
      const previous = await lockLibraryContent(client, id);
      if (!previous) return libraryJson({ error: 'Library content not found.' }, 404);
      const input = parseLibraryWriteInput(body, previous);
      const row = await updateLibraryContent(client, id, input);
      await client.query('COMMIT');
      open = false;
      return libraryJson({ item: toAdminLibraryItem(row!, base) });
    } finally {
      if (open) await client.query('ROLLBACK');
      client.release();
    }
  } catch (error) {
    return libraryError(error, 'update');
  }
}

export async function DELETE(request: Request, context: Context): Promise<Response> {
  const denied = await adminApiError(request);
  if (denied) return libraryDenied(denied);
  try {
    const id = parseLibraryId((await context.params).id);
    if (request.body !== null) await readLibraryJson(request);
    return (await deleteLibraryContent(getLibraryDatabasePool(), id))
      ? libraryJson({ ok: true })
      : libraryJson({ error: 'Library content not found.' }, 404);
  } catch (error) {
    return libraryError(error, 'delete');
  }
}
