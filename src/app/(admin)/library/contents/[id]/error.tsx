'use client';

import NextLink from 'next/link.js';
import styles from '../library.module.css';

const Link = NextLink as unknown as typeof NextLink.default;

export default function LibraryDetailError({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className={styles.page}>
      <section className={styles.panel}>
        <h1>内容加载失败</h1>
        <p
          role="alert"
          className={styles.error}
        >
          无法读取 Library 内容，请稍后重试。
        </p>
        <div className={styles.rowActions}>
          <button
            type="button"
            onClick={reset}
          >
            重试
          </button>
          <Link href="/library/contents">返回 Contents</Link>
        </div>
      </section>
    </main>
  );
}
