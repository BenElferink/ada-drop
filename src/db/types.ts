import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import type * as schema from './schema'

/** Any Drizzle Postgres database over this schema: Neon, node-postgres, or PGlite in tests. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>
