'use client';

import { useEffect, useState } from 'react';
import { isValidLibraryAssetPath, libraryAssetUrl } from '@/lib/library-contracts.js';
import styles from './admin-asset-field.module.css';

type Kind = 'cover' | 'icon';

function stem(filename: string): string {
  try {
    return decodeURIComponent(filename).replace(/\.(jpe?g|png|webp)$/i, '');
  } catch {
    return '';
  }
}

function remoteStem(value: string): string {
  try {
    return stem(new URL(value).pathname.split('/').at(-1) ?? '');
  } catch {
    return '';
  }
}

function previewUrl(base: string | null, relative: string | null): string | null {
  if (!base || !relative || !isValidLibraryAssetPath(relative)) return null;
  try {
    return libraryAssetUrl(base, relative);
  } catch {
    return null;
  }
}

async function json(response: Response): Promise<Record<string, unknown>> {
  const body = (await response.json()) as Record<string, unknown>;
  if (!response.ok) throw new Error(typeof body.error === 'string' ? body.error : '图片操作失败。');
  return body;
}

export function AdminAssetField({
  label,
  kind,
  value,
  fallbackPath = null,
  assetBase,
  endpoint,
  onChange,
}: {
  label: string;
  kind: Kind;
  value: string | null;
  fallbackPath?: string | null;
  assetBase: string | null;
  endpoint: () => string;
  onChange: (value: string | null) => void;
}) {
  const [mode, setMode] = useState<'file' | 'url'>('file');
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<'check' | 'save' | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filePreview, setFilePreview] = useState<string | null>(null);
  const [savedPreview, setSavedPreview] = useState<{ path: string; data: string } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (filePreview) URL.revokeObjectURL(filePreview);
    };
  }, [filePreview]);

  const relative = value ?? fallbackPath;
  const cdnUrl = previewUrl(assetBase, relative);
  const image =
    mode === 'file' && file && filePreview
      ? filePreview
      : savedPreview?.path === value
        ? savedPreview.data
        : cdnUrl;

  async function checkName() {
    setBusy('check');
    setMessage(null);
    setError(null);
    try {
      const query = new URLSearchParams({ kind, name });
      const body = await json(await fetch(`${endpoint()}?${query}`, { cache: 'no-store' }));
      setMessage(
        body.available === true
          ? '文件名可用；保存时会再次检查。'
          : `文件名已存在：${(body.conflicts as string[]).join('、')}`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '查重失败。');
    } finally {
      setBusy(null);
    }
  }

  async function saveImage() {
    setBusy('save');
    setMessage(null);
    setError(null);
    try {
      const form = new FormData();
      form.set('kind', kind);
      form.set('name', name);
      if (mode === 'file' && file) form.set('file', file);
      if (mode === 'url') form.set('url', url);
      const body = await json(await fetch(endpoint(), { method: 'POST', body: form }));
      if (typeof body.path !== 'string' || typeof body.previewDataUrl !== 'string') {
        throw new Error('图片服务返回了无效结果。');
      }
      setFile(null);
      setFilePreview(null);
      setSavedPreview({ path: body.path, data: body.previewDataUrl });
      setFailed(null);
      onChange(body.path);
      setMessage('图片已保存，资源路径已填入表单；内容记录仍需单独保存。');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '图片处理失败。');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className={styles.box}>
      <label className={styles.field}>
        <span>
          {label}相对路径 {value === null ? '（NULL）' : ''}
        </span>
        <input
          value={value ?? ''}
          onChange={(event) => {
            setSavedPreview(null);
            onChange(event.target.value);
          }}
        />
      </label>
      <button
        type="button"
        className={styles.textButton}
        onClick={() => {
          setSavedPreview(null);
          onChange(null);
        }}
      >
        设为 NULL
      </button>
      <div className={styles.controls}>
        <label className={styles.field}>
          <span>图片来源</span>
          <select
            value={mode}
            onChange={(event) => setMode(event.target.value as 'file' | 'url')}
          >
            <option value="file">本地图片</option>
            <option value="url">远程 URL</option>
          </select>
        </label>
        {mode === 'file' ? (
          <label className={styles.field}>
            <span>选择 JPEG、PNG 或 WebP</span>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={(event) => {
                const next = event.target.files?.[0] ?? null;
                setFile(next);
                setFilePreview(next ? URL.createObjectURL(next) : null);
                if (next) setName(stem(next.name));
              }}
            />
          </label>
        ) : (
          <label className={styles.field}>
            <span>远程图片 URL</span>
            <input
              type="url"
              value={url}
              onChange={(event) => {
                setUrl(event.target.value);
                setName(remoteStem(event.target.value));
              }}
            />
          </label>
        )}
        <label className={styles.field}>
          <span>文件主名称</span>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <div className={styles.actions}>
          <button
            type="button"
            disabled={busy !== null || !name}
            onClick={checkName}
          >
            {busy === 'check' ? '检查中…' : 'Check 文件名'}
          </button>
          <button
            type="button"
            disabled={busy !== null || !name || (mode === 'file' ? !file : !url)}
            onClick={saveImage}
          >
            {busy === 'save' ? '处理中…' : mode === 'file' ? '上传并处理' : '下载并处理'}
          </button>
        </div>
      </div>
      <div className={styles.preview}>
        <strong>
          {label}预览{value === null && fallbackPath ? '（类型默认）' : ''}
        </strong>
        {image && failed !== image ? (
          // Admin preview uses a plain image so a failed CDN request cannot crash the form.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={image}
            alt={`${label}预览`}
            onError={() => setFailed(image)}
          />
        ) : (
          <p>资源暂不可用或未设置</p>
        )}
        {cdnUrl ? (
          <a
            href={cdnUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            打开资源 URL
          </a>
        ) : null}
      </div>
      {message ? <p role="status">{message}</p> : null}
      {error ? (
        <p
          role="alert"
          className={styles.error}
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}
