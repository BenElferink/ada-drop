import { defineConfig } from 'drizzle-kit'

// `npm run db:generate` writes SQL migrations from src/db/schema.ts (no database needed);
// `npm run db:migrate` applies them to DATABASE_URL.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './src/db/migrations',
  dbCredentials: { url: process.env.DATABASE_URL ?? '' },
  strict: true,
  verbose: true,
})
