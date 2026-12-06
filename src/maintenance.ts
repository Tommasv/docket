import type { Pool } from 'pg'

export type MaintenanceResult = {
    rescued: number
    deleted: number
}

const BATCH_SIZE = 1000
const MAX_BATCHES = 50

export const runMaintenance = async (
    pool: Pool,
    schemaName: string,
    schema: string,
    retention: {
        completedMs: number
        failedMs: number
    },
): Promise<MaintenanceResult | null> => {
    const client = await pool.connect()
    const lockKey = `docket:maintenance:${schemaName}`

    try {
        const { rows: [{ locked }] } = await client.query<{
            locked: boolean
        }>(
            'SELECT pg_try_advisory_lock(hashtext($1)) AS locked',
            [lockKey],
        )

        if (! locked) {
            return null
        }

        try {
            const { rows: [{ rescued }] } = await client.query<{
                rescued: number
            }>(
                `SELECT ${schema}.rescue_expired() AS rescued`,
            )
            let deleted = 0

            for (let batch = 0; batch < MAX_BATCHES; batch++) {
                const { rows: [{ count }] } = await client.query<{
                    count: number
                }>(
                    `SELECT ${schema}.cleanup(
                        CASE WHEN $1::float8 > 0 THEN now() - $1::float8 * interval '1 millisecond'
                            ELSE '-infinity' END,
                        CASE WHEN $2::float8 > 0 THEN now() - $2::float8 * interval '1 millisecond'
                            ELSE '-infinity' END,
                        $3
                    ) AS count`,
                    [
                        retention.completedMs,
                        retention.failedMs,
                        BATCH_SIZE,
                    ],
                )
                deleted += count

                if (count === 0) {
                    break
                }
            }

            await client.query(`DELETE FROM ${schema}.workers WHERE last_seen_at < now() - interval '1 hour'`)

            return {
                rescued,
                deleted,
            }
        } finally {
            await client.query('SELECT pg_advisory_unlock(hashtext($1))', [lockKey])
        }
    } finally {
        client.release()
    }
}
