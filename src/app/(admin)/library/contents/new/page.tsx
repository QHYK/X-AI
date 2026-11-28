import { requireAdminPageSession } from '@/lib/admin-page-auth.js';
import { libraryAssetBaseUrl } from '@/lib/library-contracts.js';
import { LibraryContentForm } from '../content-form.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function NewLibraryContentPage() {
  await requireAdminPageSession();
  let assetBase: string | null = null;
  try {
    assetBase = libraryAssetBaseUrl();
  } catch {
    /* Form explains configuration failure. */
  }
  return <LibraryContentForm assetBase={assetBase} />;
}
