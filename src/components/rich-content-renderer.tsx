import { createElement, Fragment, type ReactNode } from 'react';
import {
  sanitizeLibraryRichText,
  type LibraryRichTextFormat,
  type SafeRichTextNode,
} from '@/lib/library-format.js';
import styles from './rich-content-renderer.module.css';

function renderNode(node: SafeRichTextNode, key: number): ReactNode {
  if (node.type === 'text') return node.value ?? '';
  const children = node.children?.map(renderNode) ?? [];
  if (node.type === 'root') return createElement(Fragment, { key }, ...children);
  const properties: Record<string, unknown> = { ...node.properties, key };
  if (
    node.tagName === 'a' &&
    typeof properties.href === 'string' &&
    !properties.href.startsWith('/')
  ) {
    properties.target = '_blank';
    properties.rel = 'noopener noreferrer';
  }
  return createElement(node.tagName!, properties, ...children);
}

export function RichContentRenderer({
  source,
  format,
  showIssues = false,
  className,
}: {
  source: string;
  format: LibraryRichTextFormat;
  showIssues?: boolean;
  className?: string;
}) {
  const { tree, issues } = sanitizeLibraryRichText(source, format);
  return (
    <div className={className ? `${styles.content} ${className}` : styles.content}>
      {showIssues && issues.length ? (
        <ul
          className={styles.issues}
          aria-label="格式兼容问题"
        >
          {issues.map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      ) : null}
      <div className={format === 'legacy_html' ? styles.legacy : styles.markdown}>
        {renderNode(tree, 0)}
      </div>
    </div>
  );
}
