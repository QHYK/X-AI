'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import styles from './multi-select.module.css';

export type MultiSelectOption = { value: string; label: string };

export function MultiSelect({
  id,
  label,
  values,
  options,
  allowCreate,
  onChange,
}: {
  id: string;
  label: string;
  values: string[];
  options: MultiSelectOption[];
  allowCreate: boolean;
  onChange: (values: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const uniqueOptions = useMemo(() => {
    const seen = new Set<string>();
    return options.filter((option) => {
      if (seen.has(option.value)) return false;
      seen.add(option.value);
      return true;
    });
  }, [options]);
  const labels = new Map(uniqueOptions.map((option) => [option.value, option.label]));
  const needle = query.toLocaleLowerCase();
  const candidates = uniqueOptions.filter(
    (option) =>
      !values.includes(option.value) &&
      (option.label.toLocaleLowerCase().includes(needle) ||
        option.value.toLocaleLowerCase().includes(needle)),
  );
  const canCreate =
    allowCreate &&
    query.trim().length > 0 &&
    [...query].length <= 50 &&
    !values.includes(query) &&
    !uniqueOptions.some((option) => option.value === query);

  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, []);

  function select(value: string) {
    if (!values.includes(value)) onChange([...values, value]);
    setQuery('');
    setOpen(true);
    inputRef.current?.focus();
  }

  return (
    <div
      className={styles.field}
      ref={rootRef}
    >
      <label
        className={styles.label}
        htmlFor={id}
      >
        {label}
      </label>
      <div
        className={styles.control}
        onClick={() => {
          setOpen(true);
          inputRef.current?.focus();
        }}
      >
        {values.map((value, index) => (
          <span
            className={styles.chip}
            key={`${value}:${index}`}
          >
            <span>{labels.get(value) ?? value}</span>
            <button
              type="button"
              aria-label={`移除${label}：${labels.get(value) ?? value}`}
              onClick={(event) => {
                event.stopPropagation();
                onChange(values.filter((_, at) => at !== index));
              }}
            >
              <svg
                viewBox="0 0 16 16"
                width="12"
                height="12"
                aria-hidden="true"
              >
                <path
                  d="M3 3l10 10M13 3L3 13"
                  stroke="currentColor"
                  strokeWidth="1.5"
                />
              </svg>
            </button>
          </span>
        ))}
        <input
          id={id}
          ref={inputRef}
          role="combobox"
          aria-autocomplete="list"
          aria-label={`搜索${label}`}
          aria-expanded={open}
          aria-controls={`${id}-options`}
          value={query}
          placeholder={values.length ? '' : `搜索${label}`}
          onFocus={() => setOpen(true)}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setOpen(false);
            if (event.key === 'Enter' && open) {
              event.preventDefault();
              const next = candidates[0]?.value ?? (canCreate ? query : null);
              if (next !== null) select(next);
            }
          }}
        />
      </div>
      {open ? (
        <div
          className={styles.menu}
          id={`${id}-options`}
          role="listbox"
          aria-multiselectable="true"
        >
          {candidates.map((option) => (
            <button
              key={option.value}
              type="button"
              role="option"
              aria-selected="false"
              onClick={() => select(option.value)}
            >
              {option.label}
            </button>
          ))}
          {canCreate ? (
            <button
              type="button"
              onClick={() => select(query)}
            >
              创建“{query}”
            </button>
          ) : null}
          {!candidates.length && !canCreate ? <p>没有可选项</p> : null}
        </div>
      ) : null}
    </div>
  );
}
