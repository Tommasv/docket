import { EventEmitter } from 'node:events'
import { hostname } from 'node:os'
import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import type { Docket } from './docket.js'
import { toMilliseconds, type Duration } from './duration.js'
import { JobTimeoutError, PermanentError, WorkerShutdownError } from './errors.js'
import { runMaintenance } from './maintenance.js'
import { runDueSchedules, syncSchedules, type ScheduleDefinition } from './scheduler.js'
import { JOB_COLUMNS, toJob, type Job, type JobRow, type JobState, type TaskMap } from './types.js'

export type JobContext<P = unknown> = {
    job: Job<P>
    signal: AbortSignal
    worker: string
}

export type TaskHandler<P = unknown> = (payload: P, context: JobContext<P>) => unknown

export type TaskHandlers<T extends TaskMap> = {
    [K in keyof T]?: TaskHandler<T[K]>
}

export type WorkerOptions<T extends TaskMap = TaskMap> = {
    tasks: TaskHandlers<T>
    queues?: string[]
    concurrency?: number
    pollInterval?: Duration
    listen?: boolean
    shutdownTimeout?: Duration
    schedules?: ScheduleDefinition<T>[]
    scheduleInterval?: Duration
    maintenanceInterval?: Duration
    heartbeatInterval?: Duration
    retention?: {
        completed?: Duration
        failed?: Duration
    }
}

export type WorkerEvents = {
    'job:started': [job: Job]
    'job:completed': [job: Job, result: unknown]
    'job:failed': [job: Job, error: Error, state: JobState]
    'job:released': [job: Job]
    error: [error: Error]
}

type Status = 'idle' | 'starting' | 'running' | 'stopping' | 'stopped'

const toError = (value: unknown): Error => {
    return value instanceof Error ? value : new Error(String(value))
}

const raceAbort = <R>(promise: Promise<R>, signal: AbortSignal): Promise<R> => {
    return new Promise((resolve, reject) => {
        const onAbort = (): void => reject(signal.reason)

        signal.addEventListener('abort', onAbort, {
            once: true,
        })
        promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
    })
}

export class Worker<T extends TaskMap = TaskMap> extends EventEmitter<WorkerEvents> {
    readonly id = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`
    private readonly queues: string[]
    private readonly taskNames: string[]
    private readonly concurrency: number
    private readonly pollMs: number
    private readonly shutdownMs: number
    private readonly scheduleMs: number
    private readonly maintenanceMs: number
    private readonly heartbeatMs: number
    private readonly retention: {
        completedMs: number
        failedMs: number
    }

    private readonly running = new Map<number, Promise<void>>()
    private readonly controllers = new Map<number, AbortController>()
    private readonly timers: NodeJS.Timeout[] = []
    private status: Status = 'idle'
    private listener: PoolClient | null = null
    private fetching: Promise<void> | null = null
    private fetchAgain = false

    constructor(private readonly docket: Docket<T>, private readonly options: WorkerOptions<T>) {
        super()
        this.queues = options.queues ?? ['default']
        this.taskNames = Object.keys(options.tasks)
        this.concurrency = options.concurrency ?? 10
        this.pollMs = toMilliseconds(options.pollInterval ?? '2s')
        this.shutdownMs = toMilliseconds(options.shutdownTimeout ?? '30s')
        this.scheduleMs = toMilliseconds(options.scheduleInterval ?? '5s')
        this.maintenanceMs = toMilliseconds(options.maintenanceInterval ?? '15s')
        this.heartbeatMs = toMilliseconds(options.heartbeatInterval ?? '10s')
        this.retention = {
            completedMs: toMilliseconds(options.retention?.completed ?? '1d'),
            failedMs: toMilliseconds(options.retention?.failed ?? '14d'),
        }
    }

    get activeJobs(): number {
        return this.running.size
    }

    async start(): Promise<void> {
        if (this.status !== 'idle') {
            throw new Error(`Worker cannot be started from status "${this.status}"`)
        }

        this.status = 'starting'
        await this.docket.assertSchema()
        await this.register()

        if (this.options.schedules !== undefined && this.options.schedules.length > 0) {
            await syncSchedules(this.docket.pool, this.docket.schema, this.options.schedules)
        }

        if (this.options.listen ?? true) {
            await this.connectListener()
        }

        this.status = 'running'
        this.every(this.pollMs, () => this.fetch())
        this.every(this.heartbeatMs, () => this.heartbeat())
        this.every(this.scheduleMs, () => this.tickSchedules())
        this.every(this.maintenanceMs, () => this.maintain())
        this.guard(this.tickSchedules())
        this.guard(this.maintain())
        this.guard(this.fetch())
    }

    async stop(): Promise<void> {
        if (this.status !== 'running') {
            return
        }

        this.status = 'stopping'

        for (const timer of this.timers) {
            clearInterval(timer)
        }

        this.disconnectListener()
        await this.fetching

        const pending = Promise.allSettled([...this.running.values()])
        let timer: NodeJS.Timeout | undefined
        const drained = await Promise.race([
            pending.then(() => true),
            new Promise<boolean>((resolve) => {
                timer = setTimeout(() => resolve(false), this.shutdownMs)
            }),
        ])
        clearTimeout(timer)

        if (! drained) {
            for (const controller of this.controllers.values()) {
                controller.abort(new WorkerShutdownError())
            }

            await Promise.allSettled([...this.running.values()])
        }

        await this.docket.pool.query(`DELETE FROM ${this.docket.schema}.workers WHERE id = $1`, [this.id])
            .catch((error: unknown) => this.report(error))
        this.status = 'stopped'
    }

    private every(ms: number, task: () => Promise<unknown>): void {
        this.timers.push(setInterval(() => this.guard(task()), ms))
    }

    private guard(promise: Promise<unknown>): void {
        promise.catch((error: unknown) => this.report(error))
    }

    private report(error: unknown): void {
        if (this.listenerCount('error') > 0) {
            this.emit('error', toError(error))

            return
        }

        console.error('[docket]', error)
    }

    private async register(): Promise<void> {
        await this.docket.pool.query(
            `INSERT INTO ${this.docket.schema}.workers (id, hostname, pid, queues, tasks, concurrency)
            VALUES ($1, $2, $3, $4, $5, $6)
            ON CONFLICT (id) DO UPDATE SET last_seen_at = now()`,
            [
                this.id,
                hostname(),
                process.pid,
                this.queues,
                this.taskNames,
                this.concurrency,
            ],
        )
    }

    private async heartbeat(): Promise<void> {
        const { rowCount } = await this.docket.pool.query(
            `UPDATE ${this.docket.schema}.workers SET last_seen_at = now() WHERE id = $1`,
            [this.id],
        )

        if (rowCount === 0) {
            await this.register()
        }
    }

    private async tickSchedules(): Promise<void> {
        if (this.status === 'running' || this.status === 'starting') {
            await runDueSchedules(this.docket.pool, this.docket.schema)
        }
    }

    private async maintain(): Promise<void> {
        if (this.status === 'running' || this.status === 'starting') {
            await runMaintenance(this.docket.pool, this.docket.schemaName, this.docket.schema, this.retention)
        }
    }

    private async connectListener(): Promise<void> {
        const client = await this.docket.pool.connect()

        client.on('notification', (message) => {
            if (message.payload !== undefined && this.queues.includes(message.payload)) {
                this.guard(this.fetch())
            }
        })
        client.on('error', (error) => {
            this.report(error)

            if (this.listener === client) {
                this.listener = null
                client.release(error)
            }

            setTimeout(() => {
                if (this.status === 'running' && this.listener === null) {
                    this.guard(this.connectListener())
                }
            }, 1000)
        })
        await client.query(`LISTEN ${this.docket.schema}`)
        this.listener = client
    }

    private disconnectListener(): void {
        if (this.listener !== null) {
            this.listener.release(true)
            this.listener = null
        }
    }

    private async fetch(): Promise<void> {
        if (this.status !== 'running') {
            return
        }

        if (this.fetching !== null) {
            this.fetchAgain = true

            return
        }

        this.fetching = this.fetchLoop().finally(() => {
            this.fetching = null
        })
        await this.fetching
    }

    private async fetchLoop(): Promise<void> {
        do {
            this.fetchAgain = false
            const capacity = this.concurrency - this.running.size

            if (capacity <= 0) {
                return
            }

            const { rows } = await this.docket.pool.query<JobRow>(
                `SELECT ${JOB_COLUMNS} FROM ${this.docket.schema}.claim($1, $2, $3, $4)`,
                [
                    this.id,
                    this.queues,
                    capacity,
                    this.taskNames,
                ],
            )

            for (const row of rows) {
                this.execute(toJob(row))
            }

            if (rows.length === capacity) {
                this.fetchAgain = true
            }
        } while (this.fetchAgain && this.status === 'running')
    }

    private execute(job: Job): void {
        const controller = new AbortController()
        this.controllers.set(job.id, controller)
        this.running.set(job.id, this.process(job, controller)
            .catch((error: unknown) => this.report(error))
            .finally(() => {
                this.running.delete(job.id)
                this.controllers.delete(job.id)
                this.guard(this.fetch())
            }))
    }

    private async process(job: Job, controller: AbortController): Promise<void> {
        const handler = this.options.tasks[job.task] as TaskHandler
        const timer = setTimeout(() => controller.abort(new JobTimeoutError(job.timeoutMs)), job.timeoutMs)
        this.emit('job:started', job)

        let result: unknown
        let failure: Error | null = null

        try {
            result = await raceAbort(Promise.resolve().then(() => handler(job.payload, {
                job,
                signal: controller.signal,
                worker: this.id,
            })), controller.signal)
        } catch (error) {
            failure = toError(error)
        } finally {
            clearTimeout(timer)
        }

        if (failure === null) {
            await this.complete(job, result)

            return
        }

        if (failure instanceof WorkerShutdownError) {
            await this.release(job)

            return
        }

        await this.fail(job, failure)
    }

    private async complete(job: Job, result: unknown): Promise<void> {
        const { rows: [{ ok }] } = await this.docket.pool.query<{
            ok: boolean
        }>(
            `SELECT ${this.docket.schema}.complete($1, $2, $3, $4::jsonb) AS ok`,
            [
                job.id,
                this.id,
                job.attempts,
                result === undefined ? null : JSON.stringify(result),
            ],
        )

        if (ok) {
            this.emit('job:completed', job, result)
        }
    }

    private async fail(job: Job, error: Error): Promise<void> {
        const { rows: [{ state }] } = await this.docket.pool.query<{
            state: JobState | null
        }>(
            `SELECT ${this.docket.schema}.fail($1, $2, $3, $4, $5, $6) AS state`,
            [
                job.id,
                this.id,
                job.attempts,
                error.message,
                error instanceof PermanentError,
                error.stack ?? null,
            ],
        )

        if (state !== null) {
            this.emit('job:failed', job, error, state)
        }
    }

    private async release(job: Job): Promise<void> {
        const { rows: [{ ok }] } = await this.docket.pool.query<{
            ok: boolean
        }>(
            `SELECT ${this.docket.schema}.release($1, $2, $3) AS ok`,
            [
                job.id,
                this.id,
                job.attempts,
            ],
        )

        if (ok) {
            this.emit('job:released', job)
        }
    }
}
