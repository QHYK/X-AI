import { defineConfig } from 'drizzle-kit';
import { config } from 'dotenv';

config({ path: '.env.local' });
config({ path: '.env' });

export default defineConfig({
  schema: './src/db/library-schema.ts',
  out: './drizzle-library',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.LIBRARY_MIGRATION_DATABASE_URL || process.env.LIBRARY_DATABASE_URL || '',
  },
});
