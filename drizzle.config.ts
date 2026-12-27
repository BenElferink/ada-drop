import { defineConfig } from 'drizzle-kit'

// `bun run db:generate` writes SQL migrations from src/db/schema.ts (no database needed);
// `bun run db:migrate` applies them to DATABASE_URL.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './src/db/migrations',
  dbCredentials: { url: process.env.DATABASE_URL ?? '' },
  strict: true,
  verbose: true,
})
