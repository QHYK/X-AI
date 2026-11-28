import { getLibraryDatabasePool } from '@/db/index.js';
import { requireAdminPageSession } from '@/lib/admin-page-auth.js';
import { libraryAssetBaseUrl } from '@/lib/library-contracts.js';
import { libraryRows, selectLibraryRows, toAdminLibraryItem } from '@/lib/library-contents.js';
import { ContentManager } from './content-manager.js';
import type { AdminLibraryItem } from './library-ui.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function ContentsPage() {
  await requireAdminPageSession();
  let items: AdminLibraryItem[] = [];
  let loadError: string | null = null;
  try {
    const base = libraryAssetBaseUrl();
    items = selectLibraryRows(await libraryRows(getLibraryDatabasePool()), {}, true).map((row) =>
      toAdminLibraryItem(row, base),
    );
  } catch (error) {
    console.error('Library admin page load failed.', error);
    loadError = 'Library 内容加载失败，请检查服务配置后重试。';
  }
  return (
    <ContentManager
      initialItems={items}
      initialError={loadError}
    />
  );
}
