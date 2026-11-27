import { getLibraryDatabasePool } from '@/db/index.js';
import { adminApiError } from '@/lib/admin-auth.js';
import {
  libraryAssetBaseUrl,
  parseLibraryQuery,
  parseLibraryWriteInput,
} from '@/lib/library-contracts.js';
import {
  createLibraryContent,
  libraryRows,
  selectLibraryRows,
  toAdminLibraryItem,
} from '@/lib/library-contents.js';
import { libraryDenied, libraryError, libraryJson, readLibraryJson } from '@/lib/library-http.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  const denied = await adminApiError(request);
  if (denied) return libraryDenied(denied);
  try {
    const query = parseLibraryQuery(request.url, true);
    const base = libraryAssetBaseUrl();
    const rows = selectLibraryRows(await libraryRows(getLibraryDatabasePool()), query, true);
    return libraryJson({
      items: rows.map((row) => toAdminLibraryItem(row, base)),
      total: rows.length,
    });
  } catch (error) {
    return libraryError(error, 'admin list');
  }
}

export async function POST(request: Request): Promise<Response> {
  const denied = await adminApiError(request);
  if (denied) return libraryDenied(denied);
  try {
    const body = await readLibraryJson(request);
    const input = parseLibraryWriteInput(body);
    const base = libraryAssetBaseUrl();
    const row = await createLibraryContent(getLibraryDatabasePool(), input);
    return libraryJson({ item: toAdminLibraryItem(row, base) }, 201);
  } catch (error) {
    return libraryError(error, 'create');
  }
}
