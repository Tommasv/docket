import pg from 'pg'
import type { Pool, PoolClient } from 'pg'
import { enqueueParams, enqueueSql } from './enqueue.js'
import { assertSchemaVersion, migrate, quoteSchema } from './migrator.js'
import {
    JOB_COLUMNS,
    toJob,
    type EnqueueOptions,
    type EnqueueResult,
    type Job,
    type JobRow,
    type QueueStats,
    type TaskMap,
} from './types.js'
import { Worker, type WorkerOptions } from './worker.js'

export type DocketOptions = {
    connectionString?: string
    pool?: Pool
    schema?: string
}

type StatsRow = {
    queue: string
    available: number
    scheduled: number
    retrying: number
    running: number
    completed: number
    dead: number
    cancelled: number
    oldest_available_at: Date | null
}

export type DocketHandle = Pick<
    Docket,
    'pool' | 'schema' | 'schemaName' | 'close' | 'stats' | 'retry' | 'cancel' | 'runNow' | 'deleteJob' | 'assertSchema'
>

export class Docket<T extends TaskMap = TaskMap> {
    readonly pool: Pool
    readonly schemaName: string
    readonly schema: string
    private readonly ownsPool: boolean

    constructor(options: DocketOptions = {}) {
        this.schemaName = options.schema ?? 'docket'
        this.schema = quoteSchema(this.schemaName)
        this.ownsPool = options.pool === undefined
        this.pool = options.pool ?? new pg.Pool({
            connectionString: options.connectionString ?? process.env.DATABASE_URL,
        })
    }

    async migrate(): Promise<number[]> {
        return migrate(this.pool, this.schemaName)
    }

    async assertSchema(): Promise<void> {
        await assertSchemaVersion(this.pool, this.schemaName)
    }

    async enqueue<K extends keyof T & string>(
        task: K,
        payload: T[K],
        options: EnqueueOptions = {},
    ): Promise<EnqueueResult> {
        const client = options.client ?? this.pool
        const { rows: [row] } = await client.query<{
            job_id: string
            created: boolean
        }>(
            enqueueSql(this.schema),
            enqueueParams(task, payload, options),
        )

        return {
            id: Number(row.job_id),
            created: row.created,
        }
    }

    async getJob<K extends keyof T & string>(id: number): Promise<Job<T[K]> | null> {
        const { rows } = await this.pool.query<JobRow>(
            `SELECT ${JOB_COLUMNS} FROM ${this.schema}.jobs WHERE id = $1`,
            [id],
        )

        return rows.length === 0 ? null : toJob<T[K]>(rows[0])
    }

    async retry(id: number, options: {
        resetAttempts?: boolean
    } = {}): Promise<boolean> {
        return this.callBoolean(`${this.schema}.retry($1, $2)`, [
            id,
            options.resetAttempts ?? false,
        ])
    }

    async cancel(id: number): Promise<boolean> {
        return this.callBoolean(`${this.schema}.cancel($1)`, [id])
    }

    async runNow(id: number): Promise<boolean> {
        return this.callBoolean(`${this.schema}.run_now($1)`, [id])
    }

    async deleteJob(id: number): Promise<boolean> {
        const { rowCount } = await this.pool.query(
            `DELETE FROM ${this.schema}.jobs WHERE id = $1 AND state IN ('completed', 'dead', 'cancelled')`,
            [id],
        )

        return rowCount === 1
    }

    async stats(): Promise<QueueStats[]> {
        const { rows } = await this.pool.query<StatsRow>(
            `SELECT queue,
                count(*) FILTER (WHERE state = 'available' AND run_at <= now())::int AS available,
                count(*) FILTER (WHERE state = 'available' AND run_at > now() AND attempts = 0)::int AS scheduled,
                count(*) FILTER (WHERE state = 'available' AND run_at > now() AND attempts > 0)::int AS retrying,
                count(*) FILTER (WHERE state = 'running')::int AS running,
                count(*) FILTER (WHERE state = 'completed')::int AS completed,
                count(*) FILTER (WHERE state = 'dead')::int AS dead,
                count(*) FILTER (WHERE state = 'cancelled')::int AS cancelled,
                min(run_at) FILTER (WHERE state = 'available' AND run_at <= now()) AS oldest_available_at
            FROM ${this.schema}.jobs
            GROUP BY queue
            ORDER BY queue`,
        )

        return rows.map((row) => ({
            queue: row.queue,
            available: row.available,
            scheduled: row.scheduled,
            retrying: row.retrying,
            running: row.running,
            completed: row.completed,
            dead: row.dead,
            cancelled: row.cancelled,
            oldestAvailableAt: row.oldest_available_at,
        }))
    }

    async transaction<R>(callback: (client: PoolClient) => Promise<R>): Promise<R> {
        const client = await this.pool.connect()

        try {
            await client.query('BEGIN')
            const result = await callback(client)
            await client.query('COMMIT')

            return result
        } catch (error) {
            await client.query('ROLLBACK')

            throw error
        } finally {
            client.release()
        }
    }

    async setNotifications(enabled: boolean): Promise<void> {
        await this.pool.query(
            `ALTER TABLE ${this.schema}.jobs ${enabled ? 'ENABLE' : 'DISABLE'} TRIGGER jobs_notify`,
        )
    }

    worker(options: WorkerOptions<T>): Worker<T> {
        return new Worker(this, options)
    }

    async close(): Promise<void> {
        if (this.ownsPool) {
            await this.pool.end()
        }
    }

    private async callBoolean(call: string, values: unknown[]): Promise<boolean> {
        const { rows } = await this.pool.query<{
            ok: boolean
        }>(`SELECT ${call} AS ok`, values)

        return rows[0].ok
    }
}
