'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { RichContentRenderer } from '@/components/rich-content-renderer.js';
import { applyMarkdownEdit, type MarkdownEdit } from '@/lib/markdown-editor-actions.js';
import {
  richTextFontSize,
  richTextPalette,
  validateLibraryRichText,
} from '@/lib/library-format.js';
import styles from './markdown-editor.module.css';

type Snapshot = { value: string; start: number; end: number };

export function MarkdownEditor({
  value,
  onChange,
  label,
  disabled = false,
  id,
  rows = 14,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  disabled?: boolean;
  id?: string;
  rows?: number;
}) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const generatedId = useId();
  const selection = useRef({ start: 0, end: 0 });
  const pending = useRef<Snapshot | null>(null);
  const emitted = useRef(value);
  const undo = useRef<Snapshot[]>([]);
  const redo = useRef<Snapshot[]>([]);
  const lastTyping = useRef(0);
  const [view, setView] = useState<'write' | 'preview'>('write');
  const [link, setLink] = useState('');
  const [size, setSize] = useState<number>(18);
  const [toolError, setToolError] = useState<string | null>(null);
  const issues = validateLibraryRichText(value, 'markdown_html');

  useEffect(() => {
    if (value !== emitted.current) {
      undo.current = [];
      redo.current = [];
      emitted.current = value;
    }
  }, [value]);

  useLayoutEffect(() => {
    const next = pending.current;
    if (!next || next.value !== value || !textarea.current) return;
    textarea.current.focus();
    textarea.current.setSelectionRange(next.start, next.end);
    selection.current = { start: next.start, end: next.end };
    pending.current = null;
  }, [value]);

  function remember(start: number, end: number, typing = false) {
    const now = Date.now();
    if (!typing || now - lastTyping.current > 600) {
      undo.current.push({ value, start, end });
      if (undo.current.length > 100) undo.current.shift();
    }
    lastTyping.current = typing ? now : 0;
    redo.current = [];
  }

  function emit(next: Snapshot) {
    pending.current = next;
    emitted.current = next.value;
    onChange(next.value);
  }

  function apply(edit: MarkdownEdit) {
    if (disabled) return;
    setView('write');
    const active =
      textarea.current && document.activeElement === textarea.current ? textarea.current : null;
    const { start, end } = active
      ? { start: active.selectionStart, end: active.selectionEnd }
      : selection.current;
    const result = applyMarkdownEdit(value, start, end, edit);
    if ('error' in result) {
      setToolError(result.error);
      return;
    }
    remember(start, end);
    setToolError(null);
    emit({ value: result.value, start: result.selectionStart, end: result.selectionEnd });
  }

  function travel(direction: 'undo' | 'redo') {
    setView('write');
    const from = direction === 'undo' ? undo.current : redo.current;
    const to = direction === 'undo' ? redo.current : undo.current;
    const previous = from.pop();
    if (!previous) return;
    to.push({ value, ...selection.current });
    setToolError(null);
    emit(previous);
  }

  function trackSelection(element: HTMLTextAreaElement) {
    selection.current = { start: element.selectionStart, end: element.selectionEnd };
  }

  function button(text: string, edit: MarkdownEdit, title?: string) {
    return (
      <button
        type="button"
        title={title ?? text}
        disabled={disabled}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => apply(edit)}
      >
        {text}
      </button>
    );
  }

  return (
    <section
      className={styles.editor}
      aria-label={label}
    >
      <div
        className={styles.toolbar}
        role="toolbar"
        aria-label={`${label}格式工具栏`}
        onMouseDownCapture={() => {
          if (textarea.current) trackSelection(textarea.current);
        }}
      >
        {button('B', { kind: 'bold' }, '加粗')}
        {button('I', { kind: 'italic' }, '斜体')}
        {button('S', { kind: 'strike' }, '删除线')}
        <select
          aria-label="标题级别"
          disabled={disabled}
          defaultValue=""
          onChange={(event) => {
            apply({ kind: 'heading', level: Number(event.currentTarget.value) });
            event.currentTarget.value = '';
          }}
        >
          <option value="">标题</option>
          {[1, 2, 3, 4, 5, 6].map((level) => (
            <option
              key={level}
              value={level}
            >
              H{level + 1 > 6 ? 6 : level + 1}
            </option>
          ))}
        </select>
        {button('引用', { kind: 'quote' })}
        {button('1.', { kind: 'ordered' }, '有序列表')}
        {button('•', { kind: 'unordered' }, '无序列表')}
        <label className={styles.linkControl}>
          <span>链接</span>
          <input
            aria-label="链接 URL"
            value={link}
            onChange={(event) => setLink(event.target.value)}
            disabled={disabled}
            placeholder="https:// 或 /路径"
          />
        </label>
        {button('插入链接', { kind: 'link', href: link })}
        <select
          aria-label="文字颜色"
          disabled={disabled}
          defaultValue=""
          onChange={(event) => {
            apply({ kind: 'textColor', color: event.currentTarget.value });
            event.currentTarget.value = '';
          }}
        >
          <option value="">文字颜色</option>
          {richTextPalette.map((option) => (
            <option
              key={option.name}
              value={option.text}
            >
              {option.name}
            </option>
          ))}
        </select>
        <select
          aria-label="背景高亮"
          disabled={disabled}
          defaultValue=""
          onChange={(event) => {
            const color = event.currentTarget.value;
            apply(
              color === 'none' ? { kind: 'clearBackground' } : { kind: 'backgroundColor', color },
            );
            event.currentTarget.value = '';
          }}
        >
          <option value="">背景高亮</option>
          <option value="none">默认背景（移除）</option>
          {richTextPalette
            .filter((option) => option.background !== null)
            .map((option) => (
              <option
                key={option.name}
                value={option.background!}
              >
                {option.name}
              </option>
            ))}
        </select>
        <label className={styles.sizeControl}>
          <span>字号</span>
          <input
            type="number"
            min={richTextFontSize.min}
            max={richTextFontSize.max}
            value={size}
            disabled={disabled}
            onChange={(event) => setSize(Number(event.target.value))}
          />
        </label>
        {richTextFontSize.presets.map((preset) => (
          <span key={preset}>{button(`${preset}px`, { kind: 'fontSize', size: preset })}</span>
        ))}
        {button('应用字号', { kind: 'fontSize', size })}
        <button
          type="button"
          disabled={disabled || undo.current.length === 0}
          onClick={() => travel('undo')}
        >
          撤销
        </button>
        <button
          type="button"
          disabled={disabled || redo.current.length === 0}
          onClick={() => travel('redo')}
        >
          重做
        </button>
      </div>

      <div className={styles.mobileTabs}>
        <button
          type="button"
          aria-pressed={view === 'write'}
          onClick={() => setView('write')}
        >
          编辑
        </button>
        <button
          type="button"
          aria-pressed={view === 'preview'}
          onClick={() => setView('preview')}
        >
          预览
        </button>
      </div>
      <div
        className={styles.panes}
        data-view={view}
      >
        <div className={styles.writePane}>
          <label htmlFor={id ?? generatedId}>{label}</label>
          <textarea
            ref={textarea}
            id={id ?? generatedId}
            value={value}
            rows={rows}
            disabled={disabled}
            spellCheck={false}
            onSelect={(event) => trackSelection(event.currentTarget)}
            onKeyUp={(event) => trackSelection(event.currentTarget)}
            onChange={(event) => {
              remember(selection.current.start, selection.current.end, true);
              trackSelection(event.currentTarget);
              emitted.current = event.currentTarget.value;
              onChange(event.currentTarget.value);
              setToolError(null);
            }}
            onKeyDown={(event) => {
              const shortcut = event.metaKey || event.ctrlKey;
              if (shortcut && event.key.toLowerCase() === 'z') {
                event.preventDefault();
                travel(event.shiftKey ? 'redo' : 'undo');
              } else if (shortcut && event.key.toLowerCase() === 'y') {
                event.preventDefault();
                travel('redo');
              } else if (shortcut && event.key.toLowerCase() === 'b') {
                event.preventDefault();
                apply({ kind: 'bold' });
              } else if (shortcut && event.key.toLowerCase() === 'i') {
                event.preventDefault();
                apply({ kind: 'italic' });
              }
            }}
          />
        </div>
        <div
          className={styles.previewPane}
          aria-label={`${label}预览`}
        >
          <RichContentRenderer
            source={value}
            format="markdown_html"
          />
        </div>
      </div>
      {toolError ? (
        <p
          className={styles.error}
          role="alert"
        >
          {toolError}
        </p>
      ) : null}
      {issues.length ? (
        <ul
          className={styles.error}
          aria-label="内容格式问题"
        >
          {issues.map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
