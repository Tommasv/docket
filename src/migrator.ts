import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { Pool } from 'pg'
import { SchemaVersionError } from './errors.js'

type Migration = {
    version: number
    name: string
    sql: string
}

const migrationsDir = fileURLToPath(new URL('./db/migrations/', import.meta.url))

export const quoteSchema = (schema: string): string => {
    if (! /^[a-z_][a-z0-9_]{0,62}$/.test(schema)) {
        throw new Error(`Invalid schema name "${schema}", use lowercase letters, digits and underscores`)
    }

    return `"${schema}"`
}

export const loadMigrations = async (): Promise<Migration[]> => {
    const files = (await readdir(migrationsDir)).filter((file) => /^\d{4}_[\w-]+\.sql$/.test(file)).sort()

    return Promise.all(files.map(async (file) => ({
        version: Number(file.slice(0, 4)),
        name: file.slice(5, -4),
        sql: await readFile(migrationsDir + file, 'utf8'),
    })))
}

export const migrate = async (pool: Pool, schema: string): Promise<number[]> => {
    const migrations = await loadMigrations()
    const client = await pool.connect()

    try {
        await client.query('BEGIN')
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`docket:migrate:${schema}`])
        await client.query(`CREATE SCHEMA IF NOT EXISTS ${quoteSchema(schema)}`)
        await client.query(`SET LOCAL search_path TO ${quoteSchema(schema)}`)
        await client.query(`CREATE TABLE IF NOT EXISTS migrations (
            version integer PRIMARY KEY,
            name text NOT NULL,
            applied_at timestamptz NOT NULL DEFAULT now()
        )`)

        const { rows } = await client.query<{
            version: number
        }>('SELECT version FROM migrations')
        const applied = new Set(rows.map((row) => row.version))
        const done: number[] = []

        for (const migration of migrations) {
            if (applied.has(migration.version)) {
                continue
            }

            await client.query(migration.sql)
            await client.query('INSERT INTO migrations (version, name) VALUES ($1, $2)', [
                migration.version,
                migration.name,
            ])
            done.push(migration.version)
        }

        await client.query('COMMIT')

        return done
    } catch (error) {
        await client.query('ROLLBACK')

        throw error
    } finally {
        client.release()
    }
}

export const currentVersion = async (pool: Pool, schema: string): Promise<number> => {
    const table = `${quoteSchema(schema)}.migrations`
    const { rows: [{ exists }] } = await pool.query<{
        exists: boolean
    }>(
        'SELECT to_regclass($1) IS NOT NULL AS exists',
        [table],
    )

    if (! exists) {
        return 0
    }

    const { rows } = await pool.query<{
        version: number | null
    }>(`SELECT max(version) AS version FROM ${table}`)

    return rows[0].version ?? 0
}

export const assertSchemaVersion = async (pool: Pool, schema: string): Promise<void> => {
    const migrations = await loadMigrations()
    const latest = Math.max(...migrations.map((migration) => migration.version))
    const current = await currentVersion(pool, schema)

    if (current < latest) {
        throw new SchemaVersionError(
            `Schema "${schema}" is at version ${current}, this Docket needs ${latest}. Run "docket migrate" first.`,
        )
    }

    if (current > latest) {
        throw new SchemaVersionError(
            `Schema "${schema}" is at version ${current}, newer than this Docket (${latest}). Upgrade Docket.`,
        )
    }
}
