import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core';

export type LibraryScoreKey =
  'difficulty' | 'originality' | 'depth' | 'production_cost' | 'expertise_required';

export const libraryContents = pgTable(
  'contents',
  {
    id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
    title: varchar('title', { length: 500 }).notNull(),
    type: varchar('type', { length: 50 }).notNull(),
    platform: varchar('platform', { length: 100 }).notNull(),
    author: varchar('author', { length: 200 }).default(''),
    link: text('link'),
    homepage: varchar('homepage', { length: 500 }).default(''),
    summary: text('summary').notNull(),
    whyRecommend: text('why_recommend').notNull(),
    whyRecommendFormat: text('why_recommend_format').notNull().default('markdown_html'),
    timeCost: varchar('time_cost', { length: 50 }).default(''),
    classic: boolean('classic').notNull().default(false),
    score: jsonb('score').$type<Partial<Record<LibraryScoreKey, number | null>>>().notNull(),
    scoreLabels: jsonb('score_labels')
      .$type<Partial<Record<LibraryScoreKey, string | null>>>()
      .notNull(),
    addedAt: date('added_at', { mode: 'string' }).notNull(),
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    languages: text('languages')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    audiences: text('audiences')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    coverPath: text('cover_path'),
    iconPath: text('icon_path'),
    featuredOrder: integer('featured_order'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_type').on(table.type),
    index('idx_platform').on(table.platform),
    index('idx_classic').on(table.classic),
    index('idx_added_at').on(table.addedAt),
    uniqueIndex('contents_featured_order_unique')
      .on(table.featuredOrder)
      .where(sql`${table.featuredOrder} IS NOT NULL`),
    check(
      'contents_why_recommend_format_check',
      sql`${table.whyRecommendFormat} IN ('legacy_html', 'markdown_html')`,
    ),
    check(
      'contents_link_bytes_check',
      sql`${table.link} IS NULL OR octet_length(${table.link}) <= 65535`,
    ),
    check('contents_summary_bytes_check', sql`octet_length(${table.summary}) <= 65535`),
    check('contents_why_recommend_bytes_check', sql`octet_length(${table.whyRecommend}) <= 65535`),
    check('contents_tags_check', sql`library_array_is_valid(${table.tags}, 50)`),
    check('contents_languages_check', sql`library_array_is_valid(${table.languages}, 10)`),
    check('contents_audiences_check', sql`library_array_is_valid(${table.audiences}, 200)`),
    check(
      'contents_featured_order_check',
      sql`${table.featuredOrder} IS NULL OR ${table.featuredOrder} > 0`,
    ),
  ],
);
