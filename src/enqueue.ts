import { toInterval } from './duration.js'
import type { EnqueueOptions } from './types.js'

export const enqueueSql = (schema: string): string => {
    return `SELECT job_id, created FROM ${schema}.enqueue(
        task => $1,
        payload => $2::jsonb,
        queue => $3,
        run_at => $4,
        delay => $5::interval,
        priority => $6,
        max_attempts => $7,
        backoff_base => $8::interval,
        backoff_max => $9::interval,
        timeout => $10::interval,
        unique_key => $11
    )`
}

export const enqueueParams = (task: string, payload: unknown, options: EnqueueOptions): unknown[] => {
    return [
        task,
        payload === undefined ? null : JSON.stringify(payload),
        options.queue ?? null,
        options.runAt ?? null,
        toInterval(options.delay),
        options.priority ?? null,
        options.maxAttempts ?? null,
        toInterval(options.backoffBase),
        toInterval(options.backoffMax),
        toInterval(options.timeout),
        options.uniqueKey ?? null,
    ]
}
