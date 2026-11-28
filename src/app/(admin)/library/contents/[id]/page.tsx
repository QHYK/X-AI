import { notFound } from 'next/navigation.js';
import { getLibraryDatabasePool } from '@/db/index.js';
import { requireAdminPageSession } from '@/lib/admin-page-auth.js';
import { libraryAssetBaseUrl, parseLibraryId } from '@/lib/library-contracts.js';
import { libraryRow, toAdminLibraryItem } from '@/lib/library-contents.js';
import { LibraryContentForm } from '../content-form.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function EditLibraryContentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireAdminPageSession();
  let id: number;
  try {
    id = parseLibraryId((await params).id);
  } catch {
    notFound();
  }
  let assetBase: string | null = null;
  try {
    assetBase = libraryAssetBaseUrl();
  } catch {
    /* Keep the editable form visible when image preview configuration is unavailable. */
  }
  const item = await libraryRow(getLibraryDatabasePool(), id);
  if (!item) notFound();
  return (
    <LibraryContentForm
      initialItem={toAdminLibraryItem(item, assetBase)}
      assetBase={assetBase}
    />
  );
}
