import pg from 'pg'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Docket } from '../../src/index.js'
import { createTestDocket, DATABASE_URL, destroyTestDocket, waitFor } from '../helpers.js'

let docket: Docket
let s: string

const one = async <R extends pg.QueryResultRow>(sql: string, values: unknown[] = []): Promise<R> => {
    const { rows } = await docket.pool.query<R>(sql, values)

    return rows[0]
}

const enqueue = async (sql = '\'send-email\', \'{"to":"a@example.test"}\''): Promise<number> => {
    const row = await one<{
        job_id: string
        created: boolean
    }>(`SELECT * FROM ${s}.enqueue(${sql})`)

    return Number(row.job_id)
}

const claim = async (worker: string, maxJobs = 1): Promise<{
    id: string
    attempts: number
}[]> => {
    const { rows } = await docket.pool.query<{
        id: string
        attempts: number
    }>(
        `SELECT id, attempts FROM ${s}.claim($1, ARRAY['default'], $2)`,
        [
            worker,
            maxJobs,
        ],
    )

    return rows
}

const job = async (id: number) => one<{
    state: string
    attempts: number
    max_attempts: number
    run_at: Date
    errors: {
        attempt: number
        message: string
    }[]
    result: unknown
    finished_at: Date | null
    delay_ms: number
}>(
    `SELECT *, (extract(epoch FROM run_at - now()) * 1000)::float8 AS delay_ms FROM ${s}.jobs WHERE id = $1`,
    [id],
)

beforeEach(async () => {
    docket = await createTestDocket()
    s = docket.schema
})

afterEach(async () => {
    await destroyTestDocket(docket)
})

describe('enqueue', () => {
    it('inserts a job with defaults and named options', async () => {
        const id = await enqueue(`'report', '{"month":7}', queue => 'reports', priority => 5, delay => '1 hour',
            max_attempts => 3, timeout => '30 seconds'`)
        const row = await one<Record<string, unknown>>(
            `SELECT queue, task, payload, priority, max_attempts, timeout::text, state,
                run_at > now() + interval '59 minutes' AS delayed
            FROM ${s}.jobs WHERE id = $1`,
            [id],
        )

        expect(row).toEqual({
            queue: 'reports',
            task: 'report',
            payload: {
                month: 7,
            },
            priority: 5,
            max_attempts: 3,
            timeout: '00:00:30',
            state: 'available',
            delayed: true,
        })
    })

    it('returns the existing job for a pending unique key', async () => {
        const first = await one<{
            job_id: string
            created: boolean
        }>(
            `SELECT * FROM ${s}.enqueue('sync', unique_key => 'product:1')`,
        )
        const second = await one<{
            job_id: string
            created: boolean
        }>(
            `SELECT * FROM ${s}.enqueue('sync', unique_key => 'product:1')`,
        )

        expect(first.created).toBe(true)
        expect(second).toEqual({
            job_id: first.job_id,
            created: false,
        })

        await docket.pool.query(`UPDATE ${s}.jobs SET state = 'completed' WHERE id = $1`, [first.job_id])
        const third = await one<{
            job_id: string
            created: boolean
        }>(
            `SELECT * FROM ${s}.enqueue('sync', unique_key => 'product:1')`,
        )

        expect(third.created).toBe(true)
        expect(third.job_id).not.toBe(first.job_id)
    })

    it('keeps a unique key unique under concurrent enqueues', async () => {
        const pool = new pg.Pool({
            connectionString: DATABASE_URL,
            max: 20,
        })
        const results = await Promise.all(Array.from({
            length: 20,
        }, () => pool.query<{
            job_id: string
            created: boolean
        }>(
            `SELECT * FROM ${s}.enqueue('sync', unique_key => 'race')`,
        )))
        await pool.end()

        expect(results.filter((result) => result.rows[0].created)).toHaveLength(1)
        expect(new Set(results.map((result) => result.rows[0].job_id)).size).toBe(1)
        expect((await one<{
            count: number
        }>(`SELECT count(*)::int AS count FROM ${s}.jobs`)).count).toBe(1)
    })
})

describe('claim', () => {
    it('orders by priority, then run_at and id, and skips future jobs', async () => {
        const low = await enqueue("'a'")
        const high = await enqueue("'b', priority => 10")
        await enqueue("'c', priority => 100, delay => '1 hour'")
        const second = await enqueue("'d'")

        const claimed = await claim('w1', 10)

        expect(claimed.map((row) => Number(row.id)).sort()).toEqual([low, high, second].sort())
        expect(await claim('w2', 10)).toEqual([])

        const ordered = await docket.pool.query<{
            id: string
        }>(
            `SELECT id FROM ${s}.jobs WHERE state = 'running' ORDER BY priority DESC, run_at, id`,
        )

        expect(Number(ordered.rows[0].id)).toBe(high)
    })

    it('hands each job to exactly one of two concurrent transactions', async () => {
        for (let index = 0; index < 10; index++) {
            await enqueue()
        }

        const [a, b] = await Promise.all([claim('w1', 6), claim('w2', 6)])
        const ids = [...a, ...b].map((row) => row.id)

        expect(ids).toHaveLength(10)
        expect(new Set(ids).size).toBe(10)
    })

    it('filters by task names', async () => {
        await enqueue("'php-task'")
        const node = await enqueue("'node-task'")
        const { rows } = await docket.pool.query<{
            id: string
        }>(
            `SELECT id FROM ${s}.claim('w1', ARRAY['default'], 10, ARRAY['node-task'])`,
        )

        expect(rows.map((row) => Number(row.id))).toEqual([node])
    })
})

describe('complete and fail', () => {
    it('completes with a result', async () => {
        const id = await enqueue()
        await claim('w1')
        const ok = await one<{
            ok: boolean
        }>(`SELECT ${s}.complete($1, 'w1', 1, '{"sent":true}') AS ok`, [id])

        expect(ok.ok).toBe(true)
        expect(await job(id)).toMatchObject({
            state: 'completed',
            result: {
                sent: true,
            },
        })
    })

    it('ignores results from a worker that no longer owns the attempt', async () => {
        const id = await enqueue()
        await claim('w1')
        await docket.pool.query(`UPDATE ${s}.jobs SET lease_until = now() - interval '1 second' WHERE id = $1`, [id])
        await one(`SELECT ${s}.rescue_expired()`)
        await docket.pool.query(`UPDATE ${s}.jobs SET run_at = now() WHERE id = $1`, [id])
        await claim('w2')

        const late = await one<{
            ok: boolean
        }>(`SELECT ${s}.complete($1, 'w1', 1) AS ok`, [id])
        const lateFail = await one<{
            state: string | null
        }>(`SELECT ${s}.fail($1, 'w1', 1, 'late') AS state`, [id])

        expect(late.ok).toBe(false)
        expect(lateFail.state).toBeNull()
        expect(await job(id)).toMatchObject({
            state: 'running',
            attempts: 2,
        })
        expect((await one<{
            ok: boolean
        }>(`SELECT ${s}.complete($1, 'w2', 2) AS ok`, [id])).ok).toBe(true)
    })

    it('retries with growing backoff and dies after max attempts', async () => {
        const id = await enqueue("'flaky', max_attempts => 3, backoff_base => '10 seconds'")
        const delays: number[] = []

        for (let attempt = 1; attempt <= 3; attempt++) {
            await docket.pool.query(`UPDATE ${s}.jobs SET run_at = now() WHERE id = $1`, [id])
            await claim('w1')
            const { state } = await one<{
                state: string
            }>(
                `SELECT ${s}.fail($1, 'w1', $2, $3, stack => 'at handler') AS state`,
                [
                    id,
                    attempt,
                    `boom ${attempt}`,
                ],
            )

            expect(state).toBe(attempt < 3 ? 'available' : 'dead')

            if (attempt < 3) {
                delays.push((await job(id)).delay_ms)
            }
        }

        expect(delays[0]).toBeGreaterThanOrEqual(7_400)
        expect(delays[0]).toBeLessThanOrEqual(12_600)
        expect(delays[1]).toBeGreaterThanOrEqual(14_900)
        expect(delays[1]).toBeLessThanOrEqual(25_100)

        const dead = await job(id)

        expect(dead.finished_at).not.toBeNull()
        expect(dead.errors.map((error) => [error.attempt, error.message])).toEqual([
            [1, 'boom 1'],
            [2, 'boom 2'],
            [3, 'boom 3'],
        ])
    })

    it('caps the backoff at backoff_max', async () => {
        const id = await enqueue("'flaky', backoff_base => '1 hour', backoff_max => '2 seconds'")
        await claim('w1')
        await one(`SELECT ${s}.fail($1, 'w1', 1, 'boom')`, [id])

        expect((await job(id)).delay_ms).toBeLessThanOrEqual(2_600)
    })

    it('marks permanent failures dead immediately', async () => {
        const id = await enqueue()
        await claim('w1')
        const { state } = await one<{
            state: string
        }>(
            `SELECT ${s}.fail($1, 'w1', 1, 'invalid address', permanent => true) AS state`,
            [id],
        )

        expect(state).toBe('dead')
    })

    it('keeps only the last 20 errors', async () => {
        const id = await enqueue("'flaky', max_attempts => 25, backoff_base => '0 seconds'")

        for (let attempt = 1; attempt <= 22; attempt++) {
            await claim('w1')
            await one(`SELECT ${s}.fail($1, 'w1', $2, $3)`, [
                id,
                attempt,
                `boom ${attempt}`,
            ])
        }

        const { errors } = await job(id)

        expect(errors).toHaveLength(20)
        expect(errors[0].attempt).toBe(3)
        expect(errors[19].attempt).toBe(22)
    })

    it('releases a job without counting the attempt', async () => {
        const id = await enqueue()
        await claim('w1')

        expect((await one<{
            ok: boolean
        }>(`SELECT ${s}.release($1, 'w1', 1) AS ok`, [id])).ok).toBe(true)
        expect(await job(id)).toMatchObject({
            state: 'available',
            attempts: 0,
        })
    })
})

describe('rescue, retry, cancel, run_now and cleanup', () => {
    it('rescues expired leases as failed attempts', async () => {
        const id = await enqueue("'x', max_attempts => 2")
        await claim('w1')
        await docket.pool.query(`UPDATE ${s}.jobs SET lease_until = now() - interval '1 second'`)

        expect((await one<{
            count: number
        }>(`SELECT ${s}.rescue_expired() AS count`)).count).toBe(1)
        expect(await job(id)).toMatchObject({
            state: 'available',
            attempts: 1,
        })
        expect((await job(id)).errors[0].message).toContain('Lease expired')

        await docket.pool.query(`UPDATE ${s}.jobs SET run_at = now()`)
        await claim('w1')
        await docket.pool.query(`UPDATE ${s}.jobs SET lease_until = now() - interval '1 second'`)
        await one(`SELECT ${s}.rescue_expired()`)

        expect((await job(id)).state).toBe('dead')
    })

    it('retries dead jobs with one extra attempt or a reset', async () => {
        const id = await enqueue("'x', max_attempts => 1")
        await claim('w1')
        await one(`SELECT ${s}.fail($1, 'w1', 1, 'boom')`, [id])

        expect((await one<{
            ok: boolean
        }>(`SELECT ${s}.retry($1) AS ok`, [id])).ok).toBe(true)
        expect(await job(id)).toMatchObject({
            state: 'available',
            attempts: 1,
            max_attempts: 2,
        })
        expect((await one<{
            ok: boolean
        }>(`SELECT ${s}.retry($1) AS ok`, [id])).ok).toBe(false)

        await docket.pool.query(`UPDATE ${s}.jobs SET state = 'dead'`)
        await one(`SELECT ${s}.retry($1, reset_attempts => true)`, [id])

        expect(await job(id)).toMatchObject({
            attempts: 0,
            max_attempts: 2,
        })
    })

    it('refuses to retry when another pending job holds the unique key', async () => {
        const id = await enqueue("'x', unique_key => 'k'")
        await one(`SELECT ${s}.cancel($1)`, [id])
        await enqueue("'x', unique_key => 'k'")

        await expect(docket.pool.query(`SELECT ${s}.retry($1)`, [id])).rejects.toThrow('same unique key')
    })

    it('cancels only waiting jobs and runs scheduled jobs now', async () => {
        const waiting = await enqueue()
        const scheduled = await enqueue("'x', delay => '1 day'")

        expect((await one<{
            ok: boolean
        }>(`SELECT ${s}.run_now($1) AS ok`, [scheduled])).ok).toBe(true)
        expect((await job(scheduled)).delay_ms).toBeLessThanOrEqual(0)
        expect((await one<{
            ok: boolean
        }>(`SELECT ${s}.cancel($1) AS ok`, [waiting])).ok).toBe(true)
        expect((await one<{
            ok: boolean
        }>(`SELECT ${s}.cancel($1) AS ok`, [waiting])).ok).toBe(false)
        expect((await job(waiting)).state).toBe('cancelled')
    })

    it('deletes finished jobs older than the retention', async () => {
        const old = await enqueue()
        const fresh = await enqueue()
        const dead = await enqueue()
        const waiting = await enqueue()
        await docket.pool.query(`UPDATE ${s}.jobs SET state = 'completed', finished_at = now() - interval '2 days'
            WHERE id = $1`, [old])
        await docket.pool.query(`UPDATE ${s}.jobs SET state = 'completed', finished_at = now() WHERE id = $1`, [fresh])
        await docket.pool.query(`UPDATE ${s}.jobs SET state = 'dead', finished_at = now() - interval '2 days'
            WHERE id = $1`, [dead])

        const { count } = await one<{
            count: number
        }>(
            `SELECT ${s}.cleanup(now() - interval '1 day', '-infinity') AS count`,
        )
        const { rows } = await docket.pool.query<{
            id: string
        }>(`SELECT id FROM ${s}.jobs ORDER BY id`)

        expect(count).toBe(1)
        expect(rows.map((row) => Number(row.id))).toEqual([fresh, dead, waiting])
    })
})

describe('notifications', () => {
    it('notifies the schema channel with the queue name for jobs ready now', async () => {
        const client = new pg.Client({
            connectionString: DATABASE_URL,
        })
        const received: string[] = []
        await client.connect()
        client.on('notification', (message) => received.push(`${message.channel}:${message.payload}`))
        await client.query(`LISTEN ${s}`)

        await enqueue("'x', queue => 'emails'")
        await enqueue("'x', queue => 'later', delay => '1 hour'")
        await waitFor(async () => received.length > 0)
        await client.end()

        expect(received).toEqual([`${docket.schemaName}:emails`])
    })
})
