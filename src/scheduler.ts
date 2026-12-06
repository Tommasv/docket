import { CronExpressionParser } from 'cron-parser'
import type { Pool } from 'pg'
import { toMilliseconds } from './duration.js'
import { enqueueParams, enqueueSql } from './enqueue.js'
import type { JobOptions, TaskMap } from './types.js'

export type ScheduleDefinition<T extends TaskMap = TaskMap> = {
    [K in keyof T & string]: {
        name: string
        cron: string
        timezone?: string
        task: K
        payload?: T[K]
        queue?: string
        options?: JobOptions
    }
}[keyof T & string]

type StoredOptions = {
    priority?: number
    maxAttempts?: number
    backoffBase?: number
    backoffMax?: number
    timeout?: number
}

type ScheduleRow = {
    name: string
    cron: string
    timezone: string
    queue: string
    task: string
    payload: unknown
    options: StoredOptions
    next_run_at: Date
    db_now: Date
}

export const nextRun = (cron: string, timezone: string, after: Date): Date => {
    return CronExpressionParser.parse(cron, {
        currentDate: after,
        tz: timezone,
    }).next().toDate()
}

const storeOptions = (options: JobOptions = {}): StoredOptions => {
    return {
        priority: options.priority,
        maxAttempts: options.maxAttempts,
        backoffBase: options.backoffBase === undefined ? undefined : toMilliseconds(options.backoffBase),
        backoffMax: options.backoffMax === undefined ? undefined : toMilliseconds(options.backoffMax),
        timeout: options.timeout === undefined ? undefined : toMilliseconds(options.timeout),
    }
}

export const syncSchedules = async (pool: Pool, schema: string, schedules: ScheduleDefinition[]): Promise<void> => {
    for (const schedule of schedules) {
        const timezone = schedule.timezone ?? 'UTC'

        await pool.query(
            `INSERT INTO ${schema}.schedules (name, cron, timezone, queue, task, payload, options, next_run_at)
            VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8)
            ON CONFLICT (name) DO UPDATE SET
                next_run_at = CASE
                    WHEN schedules.cron IS DISTINCT FROM excluded.cron
                        OR schedules.timezone IS DISTINCT FROM excluded.timezone
                    THEN excluded.next_run_at
                    ELSE schedules.next_run_at
                END,
                cron = excluded.cron,
                timezone = excluded.timezone,
                queue = excluded.queue,
                task = excluded.task,
                payload = excluded.payload,
                options = excluded.options`,
            [
                schedule.name,
                schedule.cron,
                timezone,
                schedule.queue ?? 'default',
                schedule.task,
                JSON.stringify(schedule.payload ?? {}),
                JSON.stringify(storeOptions(schedule.options)),
                nextRun(schedule.cron, timezone, new Date()),
            ],
        )
    }
}

export const runDueSchedules = async (pool: Pool, schema: string): Promise<number> => {
    const client = await pool.connect()

    try {
        await client.query('BEGIN')

        const { rows } = await client.query<ScheduleRow>(
            `SELECT name, cron, timezone, queue, task, payload, options, next_run_at, now() AS db_now
            FROM ${schema}.schedules
            WHERE enabled AND next_run_at <= now()
            ORDER BY next_run_at
            FOR UPDATE SKIP LOCKED`,
        )

        for (const row of rows) {
            await client.query(enqueueSql(schema), enqueueParams(row.task, row.payload, {
                ...row.options,
                queue: row.queue,
                uniqueKey: `cron:${row.name}:${row.next_run_at.toISOString()}`,
            }))
            await client.query(
                `UPDATE ${schema}.schedules SET next_run_at = $2, last_run_at = now() WHERE name = $1`,
                [
                    row.name,
                    nextRun(row.cron, row.timezone, row.db_now),
                ],
            )
        }

        await client.query('COMMIT')

        return rows.length
    } catch (error) {
        await client.query('ROLLBACK')

        throw error
    } finally {
        client.release()
    }
}
