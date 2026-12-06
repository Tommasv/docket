import { onMounted, onUnmounted, ref } from 'vue'

export type DisplayState = 'available' | 'scheduled' | 'retrying' | 'running' | 'completed' | 'dead' | 'cancelled'

export const DISPLAY_STATES: DisplayState[] = [
    'available',
    'scheduled',
    'retrying',
    'running',
    'completed',
    'dead',
    'cancelled',
]

export type JobError = {
    attempt: number
    at: string
    message: string
    stack: string | null
    worker: string | null
}

export type Job = {
    id: number
    queue: string
    task: string
    payload: unknown
    state: string
    displayState: DisplayState
    priority: number
    runAt: string
    attempts: number
    maxAttempts: number
    backoffBaseMs: number
    backoffMaxMs: number
    timeoutMs: number
    uniqueKey: string | null
    lockedBy: string | null
    leaseUntil: string | null
    errors: JobError[]
    result: unknown
    createdAt: string
    startedAt: string | null
    finishedAt: string | null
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
    oldestAvailableAt: string | null
}

export type Overview = {
    queues: QueueStats[]
    throughput: {
        minute: string
        completed: number
        dead: number
    }[]
    names: {
        queues: string[]
        tasks: string[]
    }
}

export type JobPage = {
    jobs: Job[]
    nextCursor: number | null
}

export type Schedule = {
    name: string
    cron: string
    timezone: string
    queue: string
    task: string
    payload: unknown
    enabled: boolean
    nextRunAt: string
    lastRunAt: string | null
}

export type WorkerInfo = {
    id: string
    hostname: string
    pid: number
    queues: string[]
    tasks: string[] | null
    concurrency: number
    startedAt: string
    lastSeenAt: string
    running: number
}

export type Meta = {
    schema: string
    schemaVersion: number
    readOnly: boolean
}

const request = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    const response = await fetch(path, init)
    const body = await response.json()

    if (! response.ok) {
        throw new Error(body.error ?? `Request failed with status ${response.status}`)
    }

    return body as T
}

export const api = <T>(path: string): Promise<T> => request<T>(path)

export const send = <T>(path: string, method: 'POST' | 'DELETE', body?: unknown): Promise<T> => {
    return request<T>(path, {
        method,
        headers: body === undefined
            ? {
                'x-docket-request': '1',
            }
            : {
                'x-docket-request': '1',
                'content-type': 'application/json',
            },
        body: body === undefined ? undefined : JSON.stringify(body),
    })
}

export const meta = ref<Meta | null>(null)

export const loadMeta = async (): Promise<void> => {
    meta.value = await api<Meta>('/api/meta')
}

export const usePolling = (load: () => Promise<void>, intervalMs = 2000) => {
    const error = ref<string | null>(null)
    let timer: ReturnType<typeof setInterval> | undefined

    const refresh = async (): Promise<void> => {
        try {
            await load()
            error.value = null
        } catch (failure) {
            error.value = failure instanceof Error ? failure.message : String(failure)
        }
    }

    onMounted(() => {
        void refresh()
        timer = setInterval(() => void refresh(), intervalMs)
    })
    onUnmounted(() => clearInterval(timer))

    return {
        error,
        refresh,
    }
}
