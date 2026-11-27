import { getLibraryDatabasePool } from '@/db/index.js';
import { libraryAssetBaseUrl, parseLibraryQuery } from '@/lib/library-contracts.js';
import { libraryPublicRows, selectLibraryRows, toPublicLibraryItem } from '@/lib/library-contents.js';
import { libraryError, libraryJson } from '@/lib/library-http.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  try {
    const query = parseLibraryQuery(request.url);
    const base = libraryAssetBaseUrl();
    const rows = selectLibraryRows(await libraryPublicRows(getLibraryDatabasePool()), query);
    return libraryJson({
      source: 'library',
      total: rows.length,
      items: rows.map((row) => toPublicLibraryItem(row, base)),
    });
  } catch (error) {
    return libraryError(error, 'list');
  }
}
