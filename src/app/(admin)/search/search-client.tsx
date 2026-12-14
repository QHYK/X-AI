'use client';

import { useRef, useState, type FormEvent } from 'react';
import type { ContentSearchItem } from '@/lib/content-search.js';
import { highlightKeyword, safeArticleUrl } from './search-ui.js';
import styles from './search.module.css';

type Results = {
  items: ContentSearchItem[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
};

const typeLabels: Record<ContentSearchItem['type'], string> = {
  event: 'Event',
  event_candidate: 'Event Candidate',
  company_group: 'Company Group',
  digest: 'Digest',
  long_form: 'Long-form',
  inspiration: 'Inspiration',
};

function typeLabel(type: ContentSearchItem['type']): string {
  return typeLabels[type] ?? type;
}

export function ContentSearch() {
  const [input, setInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [results, setResults] = useState<Results | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const controller = useRef<AbortController | null>(null);

  async function search(q: string, page: number) {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setKeyword(q);
    setLoading(true);
    setError('');
    setResults(null);
    try {
      const response = await fetch(`./api/admin/search?q=${encodeURIComponent(q)}&page=${page}`, {
        signal: current.signal,
        cache: 'no-store',
      });
      if (!response.ok)
        throw new Error(response.status === 401 ? '请重新登录。' : '搜索失败，请重试。');
      const data = (await response.json()) as Results;
      if (controller.current === current) setResults(data);
    } catch (cause) {
      if (controller.current === current)
        setError(cause instanceof Error ? cause.message : '搜索失败，请重试。');
    } finally {
      if (controller.current === current) setLoading(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const q = input.trim();
    if (!q) {
      controller.current?.abort();
      controller.current = null;
      setKeyword('');
      setResults(null);
      setLoading(false);
      setError('');
      return;
    }
    void search(q, 1);
  }

  return (
    <section>
      <form
        className={styles.form}
        onSubmit={submit}
      >
        <label htmlFor="content-search-keyword">Keyword</label>
        <div className={styles.controls}>
          <input
            id="content-search-keyword"
            value={input}
            maxLength={200}
            onChange={(event) => setInput(event.target.value)}
          />
          <button type="submit">Search</button>
        </div>
      </form>
      {loading && <p role="status">搜索中…</p>}
      {error && (
        <p
          role="alert"
          className={styles.error}
        >
          {error}
        </p>
      )}
      {results && (
        <>
          <p role="status">
            共 {results.pagination.total} 条结果 · 第 {results.pagination.page} /{' '}
            {results.pagination.totalPages} 页
          </p>
          {results.items.length === 0 ? (
            <p>没有匹配结果。</p>
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Type</th>
                    <th>Source Name</th>
                    <th>Daily Date</th>
                    <th>Title</th>
                    <th>Summary</th>
                    <th>URL</th>
                  </tr>
                </thead>
                <tbody>
                  {results.items.map((item) => {
                    const url = safeArticleUrl(item.url);
                    return (
                      <tr key={`${item.type}:${item.id}`}>
                        <td className={styles.noWrap}>{typeLabel(item.type)}</td>
                        <td className={styles.sourceName}>{item.source_name ?? '—'}</td>
                        <td className={styles.noWrap}>{item.daily_date.slice(0, 10)}</td>
                        <td>{highlightKeyword(item.title_zh, keyword)}</td>
                        <td className={styles.summary}>
                          {highlightKeyword(item.summary_zh, keyword)}
                        </td>
                        <td>
                          {url ? (
                            <a
                              href={url}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              原文
                            </a>
                          ) : (
                            '—'
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {results.pagination.totalPages > 1 && (
            <nav
              className={styles.pagination}
              aria-label="搜索结果分页"
            >
              <button
                type="button"
                disabled={loading || results.pagination.page <= 1}
                onClick={() => void search(keyword, results.pagination.page - 1)}
              >
                上一页
              </button>
              <span>
                {results.pagination.page} / {results.pagination.totalPages}
              </span>
              <button
                type="button"
                disabled={loading || results.pagination.page >= results.pagination.totalPages}
                onClick={() => void search(keyword, results.pagination.page + 1)}
              >
                下一页
              </button>
            </nav>
          )}
        </>
      )}
    </section>
  );
}
