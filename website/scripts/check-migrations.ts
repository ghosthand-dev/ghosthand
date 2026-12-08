import pg from 'pg'
import { readMigrationFiles } from 'drizzle-orm/migrator'
import { fileURLToPath } from 'node:url'

const DATABASE_TIMEOUT_MS = 10_000

// Preview shares production's database. Check its ledger without applying any migration.
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
const migrations = readMigrationFiles({
  migrationsFolder: fileURLToPath(new URL('../../db/drizzle', import.meta.url)),
})
const client = new pg.Client({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: DATABASE_TIMEOUT_MS,
  statement_timeout: DATABASE_TIMEOUT_MS,
})
console.log('Checking migration ledger (read only)...')
await client.connect()
try {
  await client.query('BEGIN READ ONLY')
  const { rows } = await client.query<{ name: string; hash: string }>(
    'SELECT name, hash FROM drizzle.__drizzle_migrations',
  )
  const missing = migrations.filter((migration) => !rows.some((row) => row.name === migration.name && row.hash === migration.hash))
  if (missing.length) {
    for (const migration of missing) console.error(`Not applied or changed: ${migration.name}`)
    console.error('Preview deploy stopped. Review and explicitly apply production migrations first.')
    process.exitCode = 1
  } else {
    console.log(`All ${migrations.length} local migrations match the database ledger.`)
  }
} finally {
  await client.end()
}