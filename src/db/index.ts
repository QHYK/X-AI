/**
 * 数据库连接与 Drizzle 实例的唯一创建入口。
 *
 * 进程内复用 pg 连接池，供 API、Dashboard 与 Workflow job 共享。
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { databasePoolOptions } from './pool-options.js';
import * as librarySchema from './library-schema.js';
import * as schema from './schema.js';

// AI database
let pool: Pool | null = null;

/** 延迟创建并返回进程级 pg 连接池，避免模块加载时就要求数据库配置。 */
export function getDatabasePool() {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error('DATABASE_URL is required to initialize the database connection.');
  }

  pool ??= new Pool({
    ...databasePoolOptions('web'),
    connectionString,
    ssl:
      process.env.DATABASE_SSL === 'true'
        ? {
            rejectUnauthorized: false,
          }
        : undefined,
  });

  return pool;
}

export function getDatabase() {
  return drizzle(getDatabasePool(), { schema });
}

export type Database = ReturnType<typeof getDatabase>;

// Library database: independent and initialized only when its entry point is used.
let libraryPool: Pool | null = null;

export class LibraryDatabaseUnavailableError extends Error {
  readonly status = 503;
}

export function getLibraryDatabasePool(): Pool {
  const connectionString = process.env.LIBRARY_DATABASE_URL;
  if (!connectionString) {
    throw new LibraryDatabaseUnavailableError('LIBRARY_DATABASE_URL is required.');
  }

  const sslSetting = process.env.LIBRARY_DATABASE_SSL;
  if (sslSetting !== undefined && sslSetting !== 'true' && sslSetting !== 'false') {
    throw new LibraryDatabaseUnavailableError('LIBRARY_DATABASE_SSL must be true or false.');
  }

  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new LibraryDatabaseUnavailableError('LIBRARY_DATABASE_URL is invalid.');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname) {
    throw new LibraryDatabaseUnavailableError('LIBRARY_DATABASE_URL must be a PostgreSQL URL.');
  }
  const sslMode = url.searchParams.get('sslmode');
  const urlSsl = url.searchParams.get('ssl');
  const urlTlsFiles = ['sslrootcert', 'sslcert', 'sslkey'].some((key) => url.searchParams.has(key));
  if (
    (sslSetting === 'true' &&
      ((sslMode !== null && !['require', 'verify-ca', 'verify-full'].includes(sslMode)) ||
        (urlSsl !== null && urlSsl !== 'true') ||
        (url.searchParams.get('uselibpqcompat') === 'true' && sslMode !== 'verify-full'))) ||
    (sslSetting === 'false' &&
      ((sslMode && sslMode !== 'disable') ||
        urlSsl === 'true' ||
        urlTlsFiles ||
        url.searchParams.get('sslnegotiation') === 'direct'))
  ) {
    throw new LibraryDatabaseUnavailableError(
      'Library URL TLS settings conflict with LIBRARY_DATABASE_SSL.',
    );
  }

  if (!libraryPool) {
    libraryPool = new Pool({
      ...databasePoolOptions('web'),
      connectionString,
      ssl:
        sslSetting === 'true'
          ? { rejectUnauthorized: true }
          : sslSetting === 'false'
            ? false
            : undefined,
      query_timeout: 15_000,
      statement_timeout: 15_000,
    });
    libraryPool.on('error', (error) => {
      console.error('Idle Library database client error.', error);
    });
  }
  return libraryPool;
}

export function getLibraryDatabase() {
  return drizzle(getLibraryDatabasePool(), { schema: librarySchema });
}

export type LibraryDatabase = ReturnType<typeof getLibraryDatabase>;
