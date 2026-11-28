'use client';

import NextLink from 'next/link.js';
import { useRouter } from 'next/navigation.js';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { RichContentRenderer } from '@/components/rich-content-renderer.js';
import { type LibraryWriteInput } from '@/lib/library-contracts.js';
import { isSafeLibraryLink } from '@/lib/library-format.js';
import { LegacyRichTextConverter } from '../../components/legacy-rich-text-converter.js';
import { MarkdownEditor } from '../../components/markdown-editor.js';
import { MultiSelect, type MultiSelectOption } from '../../components/multi-select.js';
import layoutStyles from '../../admin-layout.module.css';
import {
  audienceLines,
  knownPlatforms,
  knownTypes,
  libraryAdminApiBase,
  libraryResponse,
  newLibraryDraft,
  parseAudienceLines,
  scoreNames,
  scoreOptions,
  writeDraft,
  type AdminLibraryItem,
  type ScoreKey,
} from './library-ui.js';
import styles from './library.module.css';
import { ResourceFields } from './resource-fields.js';

const Link = NextLink as unknown as typeof NextLink.default;
const languageOptions: MultiSelectOption[] = [
  { value: 'zh', label: '中文 (zh)' },
  { value: 'en', label: 'English (en)' },
  { value: 'ja', label: '日本語 (ja)' },
  { value: 'es', label: 'Español (es)' },
  { value: 'fr', label: 'Français (fr)' },
  { value: 'de', label: 'Deutsch (de)' },
  { value: 'ko', label: '한국어 (ko)' },
  { value: 'ru', label: 'Русский (ru)' },
];
const presetTags = [
  '数学',
  '物理',
  '化学',
  '生物',
  '计算机',
  '投资',
  '经济',
  '心理学',
  '哲学',
  '历史',
  '自然',
  '创业',
  '个人成长',
  'DIY',
  'Science',
  '包罗万象',
];

function NullableField({
  id,
  label,
  value,
  onChange,
  maxLength,
  openLink = false,
}: {
  id: string;
  label: string;
  value: string | null;
  onChange: (value: string | null) => void;
  maxLength?: number;
  openLink?: boolean;
}) {
  const safeLink = openLink && value && isSafeLibraryLink(value) ? value : null;
  return (
    <div className={styles.field}>
      <div className={styles.fieldLabel}>
        <label htmlFor={id}>
          {label} {value === null ? <em>NULL</em> : null}
        </label>
        <button
          type="button"
          className={styles.textButton}
          onClick={() => onChange(null)}
        >
          设为 NULL
        </button>
      </div>
      <div className={styles.inputWithAction}>
        <input
          id={id}
          value={value ?? ''}
          maxLength={maxLength}
          onChange={(event) => onChange(event.target.value)}
        />
        {safeLink ? (
          <a
            className={styles.externalLink}
            href={safeLink}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`打开${label}`}
            title={`打开${label}`}
          >
            <svg
              viewBox="0 0 24 24"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M13 5h6v6M19 5l-9 9" />
              <path d="M19 13v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5" />
            </svg>
          </a>
        ) : null}
      </div>
    </div>
  );
}

function ScoreField({
  name,
  draft,
  onChange,
}: {
  name: ScoreKey;
  draft: LibraryWriteInput;
  onChange: (next: LibraryWriteInput) => void;
}) {
  const value = draft.score[name];
  const label = draft.score_labels[name];
  const matching = scoreOptions[name].some(([score, text]) => score === value && text === label);
  return (
    <label className={styles.field}>
      <span>{scoreNames[name]}</span>
      <select
        value={matching ? `${value}:${label}` : 'current'}
        onChange={(event) => {
          const option = scoreOptions[name].find(
            ([score, text]) => `${score}:${text}` === event.target.value,
          );
          if (option)
            onChange({
              ...draft,
              score: { ...draft.score, [name]: option[0] },
              score_labels: { ...draft.score_labels, [name]: option[1] },
            });
        }}
      >
        {!matching ? (
          <option value="current">
            当前值：{value === undefined ? '缺键' : value === null ? 'NULL' : value} /{' '}
            {label === undefined ? '缺键' : label === null ? 'NULL' : label}
          </option>
        ) : null}
        {scoreOptions[name].map(([score, text]) => (
          <option
            key={score}
            value={`${score}:${text}`}
          >
            {score}：{text}
          </option>
        ))}
      </select>
    </label>
  );
}

export function LibraryContentForm({
  initialItem,
  assetBase,
}: {
  initialItem?: AdminLibraryItem;
  assetBase: string | null;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState<LibraryWriteInput>(() =>
    initialItem ? writeDraft(initialItem) : newLibraryDraft(),
  );
  const [saved, setSaved] = useState<LibraryWriteInput>(() => ({ ...draft }));
  const [audienceText, setAudienceText] = useState(() => audienceLines(draft.audiences));
  const [existingTags, setExistingTags] = useState<string[]>([]);
  const [tagLoadError, setTagLoadError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const typeOptions = useMemo(() => [...new Set([...knownTypes, draft.type])], [draft.type]);
  const platformOptions = useMemo(
    () => [...new Set([...knownPlatforms, draft.platform])],
    [draft.platform],
  );
  const availableLanguages = useMemo(() => {
    const fixed = new Set(languageOptions.map((option) => option.value));
    return [
      ...languageOptions,
      ...(initialItem?.languages ?? [])
        .filter((value) => !fixed.has(value))
        .map((value) => ({ value, label: value })),
    ];
  }, [initialItem]);
  const availableTags = useMemo(
    () =>
      [...new Set([...presetTags, ...existingTags, ...draft.tags])].map((value) => ({
        value,
        label: value,
      })),
    [existingTags, draft.tags],
  );

  useEffect(() => {
    const controller = new AbortController();
    async function loadTags() {
      try {
        const response = await fetch(libraryAdminApiBase(window.location.pathname), {
          cache: 'no-store',
          signal: controller.signal,
        });
        const data = await libraryResponse<{ items: AdminLibraryItem[] }>(response);
        if (!controller.signal.aborted) setExistingTags(data.items.flatMap((item) => item.tags));
      } catch {
        if (!controller.signal.aborted) setTagLoadError(true);
      }
    }
    void loadTags();
    return () => controller.abort();
  }, []);

  function change<K extends keyof LibraryWriteInput>(key: K, value: LibraryWriteInput[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
    setError(null);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !assetBase) return;
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const base = libraryAdminApiBase(window.location.pathname);
      const response = await fetch(initialItem ? `${base}/${initialItem.id}` : base, {
        method: initialItem ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
        cache: 'no-store',
      });
      const data = await libraryResponse<{ item: AdminLibraryItem }>(response);
      const persisted = writeDraft(data.item);
      setDraft(persisted);
      setSaved(persisted);
      setAudienceText(audienceLines(persisted.audiences));
      setMessage('已保存。全量 PUT 会以当前表单覆盖此前保存的字段。');
      if (!initialItem) {
        router.replace(`/library/contents/${data.item.id}`);
      } else {
        router.refresh();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存失败，输入已保留。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className={styles.page}>
      <header className={layoutStyles.contentHeader}>
        <div>
          <p className={layoutStyles.headerEyebrow}>X-AI-field · Library</p>
          <h1 className={layoutStyles.headerTitle}>
            {initialItem ? `编辑 #${initialItem.id}` : '新增内容'}
          </h1>
          <p className={layoutStyles.headerDescription}>
            保存整份表单；最后一次成功保存会覆盖此前的字段值。
          </p>
        </div>
        <div className={layoutStyles.headerActions}>
          <Link
            href="/library/contents"
            onClick={(event) => {
              if (dirty && !window.confirm('有未保存的修改，确定离开？')) event.preventDefault();
            }}
          >
            返回 Contents
          </Link>
        </div>
      </header>
      {!assetBase ? (
        <p
          role="alert"
          className={styles.error}
        >
          Library 资源基础地址未配置，暂无法保存内容。
        </p>
      ) : null}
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
      <form
        onSubmit={(event) => void submit(event)}
        className={styles.form}
      >
        <section className={styles.panel}>
          <h2>基础信息</h2>
          <div className={styles.basicFields}>
            <label className={styles.field}>
              <span>标题 *</span>
              <input
                required
                maxLength={500}
                value={draft.title}
                onChange={(event) => change('title', event.target.value)}
              />
            </label>
            <div className={styles.basicMetaGrid}>
              <label className={styles.field}>
                <span>类型</span>
                <input
                  list="library-types"
                  maxLength={50}
                  value={draft.type}
                  onChange={(event) => change('type', event.target.value)}
                />
                <datalist id="library-types">
                  {typeOptions.map((option) => (
                    <option
                      key={option}
                      value={option}
                    />
                  ))}
                </datalist>
              </label>
              <label className={styles.field}>
                <span>平台</span>
                <input
                  list="library-platforms"
                  maxLength={100}
                  value={draft.platform}
                  onChange={(event) => change('platform', event.target.value)}
                />
                <datalist id="library-platforms">
                  {platformOptions.map((option) => (
                    <option
                      key={option}
                      value={option}
                    />
                  ))}
                </datalist>
              </label>
              <label className={styles.field}>
                <span>加入日期</span>
                <input
                  type="date"
                  required
                  value={draft.added_at}
                  onChange={(event) => change('added_at', event.target.value)}
                />
              </label>
              <NullableField
                id="library-time-cost"
                label="时间成本"
                value={draft.time_cost}
                maxLength={50}
                onChange={(value) => change('time_cost', value)}
              />
            </div>
            <NullableField
              id="library-author"
              label="作者"
              value={draft.author}
              maxLength={200}
              onChange={(value) => change('author', value)}
            />
            <NullableField
              id="library-link"
              label="内容链接"
              value={draft.link}
              openLink
              onChange={(value) => change('link', value)}
            />
            <NullableField
              id="library-homepage"
              label="创作者主页"
              value={draft.homepage}
              maxLength={500}
              openLink
              onChange={(value) => change('homepage', value)}
            />
          </div>
        </section>

        <section className={styles.panel}>
          <h2>内容与推荐</h2>
          <label className={styles.field}>
            <span>Summary（纯文本）</span>
            <textarea
              value={draft.summary}
              rows={5}
              onChange={(event) => change('summary', event.target.value)}
            />
          </label>
          {draft.why_recommend_format === 'markdown_html' ? (
            <MarkdownEditor
              label="推荐理由"
              value={draft.why_recommend}
              onChange={(value) => change('why_recommend', value)}
              disabled={busy}
            />
          ) : (
            <div className={styles.legacy}>
              <p>历史 HTML 保持原文；修改其他字段不会转换格式。</p>
              <label className={styles.field}>
                <span>历史 HTML 原文</span>
                <textarea
                  value={draft.why_recommend}
                  rows={8}
                  onChange={(event) => change('why_recommend', event.target.value)}
                />
              </label>
              <h3>安全预览</h3>
              <RichContentRenderer
                source={draft.why_recommend}
                format="legacy_html"
                showIssues
              />
              <LegacyRichTextConverter
                source={draft.why_recommend}
                disabled={busy}
                onUseDraft={(source) =>
                  setDraft((current) => ({
                    ...current,
                    why_recommend: source,
                    why_recommend_format: 'markdown_html',
                  }))
                }
              />
            </div>
          )}
        </section>

        <section className={styles.panel}>
          <h2>分类与评分</h2>
          <div className={styles.classificationFields}>
            <div className={styles.multiSelectGrid}>
              <MultiSelect
                id="library-languages"
                label="语言"
                values={draft.languages}
                options={availableLanguages}
                allowCreate={false}
                onChange={(values) => change('languages', values)}
              />
              <MultiSelect
                id="library-tags"
                label="标签"
                values={draft.tags}
                options={availableTags}
                allowCreate
                onChange={(values) => change('tags', values)}
              />
            </div>
            {tagLoadError ? (
              <p className={styles.fieldHint}>历史标签候选加载失败；已选标签仍会保留。</p>
            ) : null}
            <label className={styles.field}>
              <span>适合人群（每行一条）</span>
              <textarea
                value={audienceText}
                rows={4}
                onChange={(event) => {
                  const text = event.target.value;
                  setAudienceText(text);
                  change('audiences', parseAudienceLines(text));
                }}
              />
              <span className={styles.fieldHint}>
                空文本表示空数组；空行保留为空字符串。条目内换行显示为 \n，反斜线显示为 \\。
              </span>
            </label>
          </div>
          <div className={styles.scoreGrid}>
            {(
              [
                'difficulty',
                'depth',
                'expertise_required',
                'originality',
                'production_cost',
              ] as ScoreKey[]
            ).map((name) => (
              <ScoreField
                key={name}
                name={name}
                draft={draft}
                onChange={setDraft}
              />
            ))}
          </div>
        </section>

        <section className={styles.panel}>
          <h2>资源与精选</h2>
          <ResourceFields
            type={draft.type}
            coverPath={draft.cover_path}
            iconPath={draft.icon_path}
            assetBase={assetBase}
            onCoverPath={(value) => change('cover_path', value)}
            onIconPath={(value) => change('icon_path', value)}
          />
          <div className={styles.grid}>
            <label className={styles.field}>
              <span>精选顺序（NULL 为非精选）</span>
              <input
                type="number"
                min={1}
                max={2147483647}
                value={draft.featured_order ?? ''}
                onChange={(event) =>
                  change(
                    'featured_order',
                    event.target.value === '' ? null : Number(event.target.value),
                  )
                }
              />
            </label>
            <label className={styles.checkbox}>
              <input
                type="checkbox"
                checked={draft.classic}
                onChange={(event) => change('classic', event.target.checked)}
              />
              经典内容
            </label>
          </div>
        </section>
        <div className={styles.saveBar}>
          <span>{dirty ? '有未保存修改' : '当前表单已保存'}</span>
          <button
            type="submit"
            className={styles.primaryButton}
            disabled={busy || !assetBase}
          >
            {busy ? '保存中…' : '保存整份内容'}
          </button>
        </div>
      </form>
    </main>
  );
}
