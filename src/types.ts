import type { QueryResult, QueryResultRow } from 'pg'
import type { Duration } from './duration.js'

export type TaskMap = Record<string, unknown>

export type JobState = 'available' | 'running' | 'completed' | 'dead' | 'cancelled'

export type JobError = {
    attempt: number
    at: string
    message: string
    stack: string | null
    worker: string | null
}

export type Job<P = unknown> = {
    id: number
    queue: string
    task: string
    payload: P
    state: JobState
    priority: number
    runAt: Date
    attempts: number
    maxAttempts: number
    backoffBaseMs: number
    backoffMaxMs: number
    timeoutMs: number
    uniqueKey: string | null
    lockedBy: string | null
    leaseUntil: Date | null
    errors: JobError[]
    result: unknown
    createdAt: Date
    startedAt: Date | null
    finishedAt: Date | null
}

export type JobRow = {
    id: string
    queue: string
    task: string
    payload: unknown
    state: JobState
    priority: number
    run_at: Date
    attempts: number
    max_attempts: number
    backoff_base_ms: number
    backoff_max_ms: number
    timeout_ms: number
    unique_key: string | null
    locked_by: string | null
    lease_until: Date | null
    errors: JobError[]
    result: unknown
    created_at: Date
    started_at: Date | null
    finished_at: Date | null
}

export const JOB_COLUMNS = `id, queue, task, payload, state, priority, run_at, attempts, max_attempts,
    (extract(epoch FROM backoff_base) * 1000)::float8 AS backoff_base_ms,
    (extract(epoch FROM backoff_max) * 1000)::float8 AS backoff_max_ms,
    (extract(epoch FROM timeout) * 1000)::float8 AS timeout_ms,
    unique_key, locked_by, lease_until, errors, result, created_at, started_at, finished_at`

export const toJob = <P = unknown>(row: JobRow): Job<P> => {
    return {
        id: Number(row.id),
        queue: row.queue,
        task: row.task,
        payload: row.payload as P,
        state: row.state,
        priority: row.priority,
        runAt: row.run_at,
        attempts: row.attempts,
        maxAttempts: row.max_attempts,
        backoffBaseMs: row.backoff_base_ms,
        backoffMaxMs: row.backoff_max_ms,
        timeoutMs: row.timeout_ms,
        uniqueKey: row.unique_key,
        lockedBy: row.locked_by,
        leaseUntil: row.lease_until,
        errors: row.errors,
        result: row.result,
        createdAt: row.created_at,
        startedAt: row.started_at,
        finishedAt: row.finished_at,
    }
}

export interface Queryable {
    query<R extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]): Promise<QueryResult<R>>
}

export type JobOptions = {
    priority?: number
    maxAttempts?: number
    backoffBase?: Duration
    backoffMax?: Duration
    timeout?: Duration
}

export type EnqueueOptions = JobOptions & {
    queue?: string
    runAt?: Date
    delay?: Duration
    uniqueKey?: string
    client?: Queryable
}

export type EnqueueResult = {
    id: number
    created: boolean
}

export type QueueStats = {
    queue: string
    available: number
    scheduled: number
    retrying: number
    running: number
    completed: number
    dead: number
    cancelled: number
    oldestAvailableAt: Date | null
}
