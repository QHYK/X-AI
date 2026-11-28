'use client';

import { useState } from 'react';
import { RichContentRenderer } from '@/components/rich-content-renderer.js';
import { prepareLegacyRichTextConversion } from '@/lib/library-format.js';
import styles from './legacy-rich-text-converter.module.css';

/** Creates an opt-in draft only; the caller decides whether and how to persist it. */
export function LegacyRichTextConverter({
  source,
  onUseDraft,
  disabled = false,
}: {
  source: string;
  onUseDraft: (source: string) => void;
  disabled?: boolean;
}) {
  const [prepared, setPrepared] = useState<{
    original: string;
    source: string | null;
    issues: string[];
  } | null>(null);
  const draft = prepared?.original === source ? prepared : null;
  return (
    <section
      className={styles.converter}
      aria-label="历史内容格式转换"
    >
      <button
        type="button"
        disabled={disabled}
        onClick={() =>
          setPrepared({ original: source, ...prepareLegacyRichTextConversion(source) })
        }
      >
        转换为 Markdown+HTML 并预览
      </button>
      {draft ? (
        <>
          <div className={styles.previews}>
            <div>
              <h3>原始格式安全预览</h3>
              <RichContentRenderer
                source={source}
                format="legacy_html"
                showIssues
              />
            </div>
            <div>
              <h3>新格式草稿预览</h3>
              {draft.source === null ? (
                <p>无法保真转换；保留原始格式。</p>
              ) : (
                <RichContentRenderer
                  source={draft.source}
                  format="markdown_html"
                  showIssues
                />
              )}
            </div>
          </div>
          {draft.issues.length ? (
            <ul className={styles.issues}>
              {draft.issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          ) : null}
          {draft.source !== null ? (
            <p className={styles.notice}>
              本次保留受限 HTML 源码，仅在两个安全预览等价时切换格式；请人工核对后确认。
            </p>
          ) : null}
          <div className={styles.actions}>
            <button
              type="button"
              onClick={() => setPrepared(null)}
            >
              取消
            </button>
            <button
              type="button"
              disabled={disabled || draft.source === null}
              onClick={() => {
                if (draft.source !== null) {
                  onUseDraft(draft.source);
                  setPrepared(null);
                }
              }}
            >
              确认使用新格式草稿
            </button>
          </div>
        </>
      ) : null}
    </section>
  );
}
