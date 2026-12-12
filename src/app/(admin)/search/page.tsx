import { requireAdminPageSession } from '@/lib/admin-page-auth.js';
import { ContentSearch } from './search-client.js';
import layoutStyles from '../admin-layout.module.css';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function ContentSearchPage() {
  await requireAdminPageSession();
  return (
    <main className={layoutStyles.contentPage}>
      <header className={layoutStyles.contentHeader}>
        <div>
          <p className={layoutStyles.headerEyebrow}>X-AI-field · Administration</p>
          <h1 className={layoutStyles.headerTitle}>Content Search</h1>
        </div>
      </header>
      <ContentSearch />
    </main>
  );
}
