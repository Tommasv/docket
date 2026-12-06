import type { DocketHandle } from '../docket.js'
import { JOB_COLUMNS, toJob, type Job, type JobRow } from '../types.js'

export const DISPLAY_STATES = [
    'available',
    'scheduled',
    'retrying',
    'running',
    'completed',
    'dead',
    'cancelled',
] as const

export type DisplayState = typeof DISPLAY_STATES[number]

export type JobFilter = {
    queue?: string
    task?: string
    state?: DisplayState
    search?: string
    before?: number
    limit: number
}

export type DashboardJob = Job & {
    displayState: DisplayState
}

const DISPLAY_STATE_SQL = `CASE
    WHEN state = 'available' AND run_at > now() AND attempts > 0 THEN 'retrying'
    WHEN state = 'available' AND run_at > now() THEN 'scheduled'
    ELSE state::text
END`

const STATE_CONDITIONS: Record<DisplayState, string> = {
    available: "state = 'available' AND run_at <= now()",
    scheduled: "state = 'available' AND run_at > now() AND attempts = 0",
    retrying: "state = 'available' AND run_at > now() AND attempts > 0",
    running: "state = 'running'",
    completed: "state = 'completed'",
    dead: "state = 'dead'",
    cancelled: "state = 'cancelled'",
}

const toDashboardJob = (row: JobRow & {
    display_state: DisplayState
}): DashboardJob => {
    return {
        ...toJob(row),
        displayState: row.display_state,
    }
}

const buildWhere = (filter: Omit<JobFilter, 'limit'>): {
    where: string
    values: unknown[]
} => {
    const conditions: string[] = []
    const values: unknown[] = []

    if (filter.queue !== undefined) {
        values.push(filter.queue)
        conditions.push(`queue = $${values.length}`)
    }

    if (filter.task !== undefined) {
        values.push(filter.task)
        conditions.push(`task = $${values.length}`)
    }

    if (filter.state !== undefined) {
        conditions.push(STATE_CONDITIONS[filter.state])
    }

    if (filter.search !== undefined) {
        values.push(`%${filter.search.replace(/[\\%_]/g, '\\$&')}%`)
        conditions.push(`(unique_key ILIKE $${values.length} OR id::text = $${values.length + 1})`)
        values.push(filter.search)
    }

    if (filter.before !== undefined) {
        values.push(filter.before)
        conditions.push(`id < $${values.length}`)
    }

    return {
        where: conditions.length === 0 ? '' : `WHERE ${conditions.join(' AND ')}`,
        values,
    }
}

export const listJobs = async (
    docket: DocketHandle,
    filter: JobFilter,
): Promise<{
    jobs: DashboardJob[]
    nextCursor: number | null
}> => {
    const { where, values } = buildWhere(filter)
    const { rows } = await docket.pool.query<JobRow & {
        display_state: DisplayState
    }>(
        `SELECT ${JOB_COLUMNS}, ${DISPLAY_STATE_SQL} AS display_state
        FROM ${docket.schema}.jobs
        ${where}
        ORDER BY id DESC
        LIMIT ${filter.limit + 1}`,
        values,
    )
    const jobs = rows.slice(0, filter.limit).map(toDashboardJob)

    return {
        jobs,
        nextCursor: rows.length > filter.limit ? jobs[jobs.length - 1].id : null,
    }
}

export const getJob = async (docket: DocketHandle, id: number): Promise<DashboardJob | null> => {
    const { rows } = await docket.pool.query<JobRow & {
        display_state: DisplayState
    }>(
        `SELECT ${JOB_COLUMNS}, ${DISPLAY_STATE_SQL} AS display_state FROM ${docket.schema}.jobs WHERE id = $1`,
        [id],
    )

    return rows.length === 0 ? null : toDashboardJob(rows[0])
}

export const throughput = async (
    docket: DocketHandle,
): Promise<{
    minute: Date
    completed: number
    dead: number
}[]> => {
    const { rows } = await docket.pool.query<{
        minute: Date
        completed: number
        dead: number
    }>(
        `SELECT date_trunc('minute', finished_at) AS minute,
            count(*) FILTER (WHERE state = 'completed')::int AS completed,
            count(*) FILTER (WHERE state = 'dead')::int AS dead
        FROM ${docket.schema}.jobs
        WHERE state IN ('completed', 'dead') AND finished_at >= now() - interval '60 minutes'
        GROUP BY 1
        ORDER BY 1`,
    )

    return rows
}

export const retryMany = async (
    docket: DocketHandle,
    filter: Pick<JobFilter, 'queue' | 'task'>,
): Promise<{
    retried: number
    skipped: number
}> => {
    const { where, values } = buildWhere({
        ...filter,
        state: 'dead',
    })
    const { rows } = await docket.pool.query<{
        id: string
    }>(
        `SELECT id FROM ${docket.schema}.jobs ${where} ORDER BY id LIMIT 1000`,
        values,
    )
    let retried = 0
    let skipped = 0

    for (const row of rows) {
        const ok = await docket.retry(Number(row.id)).catch(() => false)

        if (ok) {
            retried++
        } else {
            skipped++
        }
    }

    return {
        retried,
        skipped,
    }
}

export type ScheduleView = {
    name: string
    cron: string
    timezone: string
    queue: string
    task: string
    payload: unknown
    enabled: boolean
    nextRunAt: Date
    lastRunAt: Date | null
}

export const listSchedules = async (docket: DocketHandle): Promise<ScheduleView[]> => {
    const { rows } = await docket.pool.query<ScheduleView>(
        `SELECT name, cron, timezone, queue, task, payload, enabled,
            next_run_at AS "nextRunAt", last_run_at AS "lastRunAt"
        FROM ${docket.schema}.schedules
        ORDER BY name`,
    )

    return rows
}

export const setScheduleEnabled = async (docket: DocketHandle, name: string, enabled: boolean): Promise<boolean> => {
    const { rowCount } = await docket.pool.query(
        `UPDATE ${docket.schema}.schedules SET enabled = $2 WHERE name = $1`,
        [
            name,
            enabled,
        ],
    )

    return rowCount === 1
}

export type WorkerView = {
    id: string
    hostname: string
    pid: number
    queues: string[]
    tasks: string[] | null
    concurrency: number
    startedAt: Date
    lastSeenAt: Date
    running: number
}

export const listWorkers = async (docket: DocketHandle): Promise<WorkerView[]> => {
    const { rows } = await docket.pool.query<WorkerView>(
        `SELECT w.id, w.hostname, w.pid, w.queues, w.tasks, w.concurrency,
            w.started_at AS "startedAt", w.last_seen_at AS "lastSeenAt",
            (SELECT count(*)::int FROM ${docket.schema}.jobs j WHERE j.state = 'running' AND j.locked_by = w.id)
                AS running
        FROM ${docket.schema}.workers w
        ORDER BY w.started_at`,
    )

    return rows
}

export const listNames = async (docket: DocketHandle): Promise<{
    queues: string[]
    tasks: string[]
}> => {
    const { rows } = await docket.pool.query<{
        queues: string[] | null
        tasks: string[] | null
    }>(
        `SELECT
            (SELECT array_agg(DISTINCT queue ORDER BY queue) FROM ${docket.schema}.jobs) AS queues,
            (SELECT array_agg(DISTINCT task ORDER BY task) FROM ${docket.schema}.jobs) AS tasks`,
    )

    return {
        queues: rows[0].queues ?? [],
        tasks: rows[0].tasks ?? [],
    }
}
