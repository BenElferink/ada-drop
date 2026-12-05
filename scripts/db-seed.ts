// Seeds a LOCAL database with the sample airdrops from src/db/seed-data.ts.
// Usage: DATABASE_URL=postgres://localhost:5432/ada_drop npm run db:seed
import { getDb, isLocalUrl } from '../src/db/client'
import { seed } from '../src/db/seed-data'

const main = async () => {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('Set DATABASE_URL to a local Postgres database')
  if (!isLocalUrl(url)) throw new Error('Refusing to seed a non-local database: sample data is for localhost only')

  await seed(getDb()!)
  console.log('Seeded sample airdrops')
  process.exit(0)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
