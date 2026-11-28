// 统一后台页面布局
import type { ReactNode } from 'react';
import { requireAdminPageSession } from '@/lib/admin-page-auth.js';
import { AdminSidebar } from './admin-sidebar.js';
import './admin-tokens.css';
import styles from './admin-layout.module.css';

export default async function AdminLayout({ children }: { children: ReactNode }) {
  await requireAdminPageSession();
  return (
    <div
      className={styles.layout}
      data-admin
    >
      <AdminSidebar />
      <div
        className={styles.content}
        id="admin-content"
        tabIndex={-1}
      >
        {children}
      </div>
    </div>
  );
}
