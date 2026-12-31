import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'sqlite',
  schema: './schema.mts',
  out: './drizzle',
  dbCredentials: { url: 'drizzle.db' },
});
