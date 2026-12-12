import type { ReactNode } from 'react';

export function safeArticleUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export function highlightKeyword(value: string | null, keyword: string): ReactNode {
  if (!value) return '—';
  const lower = value.toLocaleLowerCase();
  const needle = keyword.toLocaleLowerCase();
  if (!needle) return value;
  const parts: ReactNode[] = [];
  let from = 0;
  let index = lower.indexOf(needle, from);
  while (index !== -1) {
    parts.push(value.slice(from, index));
    parts.push(<mark key={index}>{value.slice(index, index + keyword.length)}</mark>);
    from = index + keyword.length;
    index = lower.indexOf(needle, from);
  }
  parts.push(value.slice(from));
  return parts;
}
