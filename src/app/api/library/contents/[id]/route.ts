import { getLibraryDatabasePool } from '@/db/index.js';
import { libraryAssetBaseUrl, parseLibraryId } from '@/lib/library-contracts.js';
import { libraryPublicRow, toPublicLibraryItem } from '@/lib/library-contents.js';
import { libraryError, libraryJson } from '@/lib/library-http.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const id = parseLibraryId((await context.params).id);
    const base = libraryAssetBaseUrl();
    const row = await libraryPublicRow(getLibraryDatabasePool(), id);
    return row
      ? libraryJson({ source: 'library', item: toPublicLibraryItem(row, base) })
      : libraryJson({ error: 'Library content not found.' }, 404);
  } catch (error) {
    return libraryError(error, 'detail');
  }
}
