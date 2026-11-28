'use client';

import NextLink from 'next/link.js';
import { useMemo, useState } from 'react';
import layoutStyles from '../../admin-layout.module.css';
import {
  filterLibraryItems,
  knownTypes,
  knownPlatforms,
  libraryAdminApiBase,
  libraryResponse,
  type AdminLibraryItem,
} from './library-ui.js';
import styles from './library.module.css';

const Link = NextLink as unknown as typeof NextLink.default;

export function ContentManager({
  initialItems,
  initialError,
}: {
  initialItems: AdminLibraryItem[];
  initialError: string | null;
}) {
  const [items, setItems] = useState(initialItems);
  const [error, setError] = useState(initialError);
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [deleting, setDeleting] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  const [type, setType] = useState('');
  const [platform, setPlatform] = useState('');
  const visible = useMemo(
    () => filterLibraryItems(items, search, type, platform),
    [items, search, type, platform],
  );
  const types = [...new Set([...knownTypes, ...items.map((item) => item.type)])];
  const platforms = [...new Set([...knownPlatforms, ...items.map((item) => item.platform)])];

  async function reload() {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(libraryAdminApiBase(window.location.pathname), {
        cache: 'no-store',
      });
      const data = await libraryResponse<{ items: AdminLibraryItem[]; total: number }>(response);
      setItems(data.items);
      setMessage(`已加载 ${data.total} 条内容。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '加载失败。');
    } finally {
      setLoading(false);
    }
  }

  async function remove(item: AdminLibraryItem) {
    if (!window.confirm(`确认删除 #${item.id}「${item.title}」？此操作不会删除 CDN 文件。`)) return;
    setDeleting(item.id);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch(`${libraryAdminApiBase(window.location.pathname)}/${item.id}`, {
        method: 'DELETE',
        cache: 'no-store',
      });
      await libraryResponse<{ ok: true }>(response);
      setItems((current) => current.filter((entry) => entry.id !== item.id));
      setMessage(`已删除 #${item.id}。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '删除失败。');
    } finally {
      setDeleting(null);
    }
  }

  return (
    <main className={styles.page}>
      <header className={layoutStyles.contentHeader}>
        <div>
          <p className={layoutStyles.headerEyebrow}>X-AI-field · Library</p>
          <h1 className={layoutStyles.headerTitle}>Contents</h1>
          <p className={layoutStyles.headerDescription}>管理内容资料、推荐理由与首页精选顺序。</p>
        </div>
        <div className={layoutStyles.headerActions}>
          <Link
            href="/library/contents/new"
            className={styles.primaryButton}
          >
            新增内容
          </Link>
        </div>
      </header>

      <section
        className={styles.stats}
        aria-label="内容统计"
      >
        <div>
          <strong>{items.length}</strong>
          <span>总内容</span>
        </div>
        <div>
          <strong>{items.filter((item) => item.featured_order !== null).length}</strong>
          <span>首页精选</span>
        </div>
        <div>
          <strong>{items.filter((item) => item.cover_path === null).length}</strong>
          <span>缺失封面</span>
        </div>
      </section>

      <section
        className={styles.panel}
        aria-label="内容列表"
      >
        <div className={styles.filters}>
          <label>
            标题搜索
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜索标题"
            />
          </label>
          <label>
            类型
            <select
              value={type}
              onChange={(event) => setType(event.target.value)}
            >
              <option value="">全部类型</option>
              {types.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
          <label>
            平台
            <select
              value={platform}
              onChange={(event) => setPlatform(event.target.value)}
            >
              <option value="">全部平台</option>
              {platforms.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={() => void reload()}
            disabled={loading || deleting !== null}
          >
            刷新列表
          </button>
        </div>
        {error ? (
          <p
            role="alert"
            className={styles.error}
          >
            {error}
          </p>
        ) : null}
        {message ? (
          <p
            role="status"
            className={styles.success}
          >
            {message}
          </p>
        ) : null}
        {loading ? <p role="status">正在加载内容…</p> : null}
        {!loading && !error && visible.length === 0 ? (
          <p className={styles.empty}>没有符合条件的内容。</p>
        ) : null}
        {visible.length ? (
          <div className={styles.tableScroll}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>ID</th>
                  <th>标题</th>
                  <th>类型</th>
                  <th>平台</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((item) => (
                  <tr key={item.id}>
                    <td>#{item.id}</td>
                    <td className={styles.titleCell}>{item.title}</td>
                    <td>{item.type}</td>
                    <td>{item.platform}</td>
                    <td>
                      <div className={styles.statuses}>
                        {item.featured_order !== null ? (
                          <span>精选 #{item.featured_order}</span>
                        ) : null}
                        {item.classic ? <span>经典</span> : null}
                        {item.cover_path === null ? <span>无封面</span> : null}
                      </div>
                    </td>
                    <td>
                      <div className={styles.rowActions}>
                        <Link href={`/library/contents/${item.id}`}>编辑</Link>
                        <button
                          type="button"
                          disabled={deleting !== null || loading}
                          onClick={() => void remove(item)}
                        >
                          {deleting === item.id ? '删除中…' : '删除'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>
    </main>
  );
}
