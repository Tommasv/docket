import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PermanentError, type Docket, type Job, type Worker } from '../../src/index.js'
import { createTestDocket, destroyTestDocket, FAST, waitFor } from '../helpers.js'

type Tasks = {
    echo: {
        value: string
    }
    flaky: {
        failTimes: number
    }
    invalid: Record<string, never>
    wait: Record<string, never>
    other: Record<string, never>
}

let docket: Docket<Tasks>
let workers: Worker<Tasks>[]

const finished = async (id: number): Promise<Job> => {
    return waitFor(async () => {
        const job = await docket.getJob(id)

        return job !== null && ['completed', 'dead', 'cancelled'].includes(job.state) ? job : null
    })
}

const start = async (options: Partial<Parameters<Docket<Tasks>['worker']>[0]> = {}): Promise<Worker<Tasks>> => {
    const worker = docket.worker({
        ...FAST,
        tasks: {
            echo: (payload) => ({
                echoed: payload.value,
            }),
            flaky: (payload, { job }) => {
                if (job.attempts <= payload.failTimes) {
                    throw new Error(`fail ${job.attempts}`)
                }

                return 'ok'
            },
            invalid: () => {
                throw new PermanentError('never retry')
            },
            wait: (_payload, { signal }) => new Promise((_resolve, reject) => {
                signal.addEventListener('abort', () => reject(signal.reason), {
                    once: true,
                })
            }),
        },
        ...options,
    })
    workers.push(worker)
    await worker.start()

    return worker
}

beforeEach(async () => {
    docket = await createTestDocket<Tasks>()
    workers = []
})

afterEach(async () => {
    await Promise.all(workers.map((worker) => worker.stop()))
    await destroyTestDocket(docket)
})

describe('worker', () => {
    it('processes a job and stores the result', async () => {
        await start()
        const { id, created } = await docket.enqueue('echo', {
            value: 'hi',
        })
        const job = await finished(id)

        expect(created).toBe(true)
        expect(job).toMatchObject({
            state: 'completed',
            attempts: 1,
            result: {
                echoed: 'hi',
            },
        })
    })

    it('retries failed jobs with backoff until they succeed', async () => {
        await start()
        const { id } = await docket.enqueue('flaky', {
            failTimes: 2,
        }, {
            backoffBase: '100ms',
        })
        const job = await finished(id)

        expect(job.state).toBe('completed')
        expect(job.attempts).toBe(3)
        expect(job.errors.map((error) => error.message)).toEqual(['fail 1', 'fail 2'])
        expect(new Date(job.errors[1].at).getTime() - new Date(job.errors[0].at).getTime()).toBeGreaterThanOrEqual(75)
    })

    it('marks jobs dead after max attempts or a PermanentError', async () => {
        const failed: string[] = []
        const worker = await start()
        worker.on('job:failed', (job, _error, state) => failed.push(`${job.task}:${state}`))
        const flaky = await docket.enqueue('flaky', {
            failTimes: 5,
        }, {
            maxAttempts: 2,
            backoffBase: '10ms',
        })
        const invalid = await docket.enqueue('invalid', {})

        expect((await finished(flaky.id)).state).toBe('dead')
        expect((await finished(invalid.id))).toMatchObject({
            state: 'dead',
            attempts: 1,
        })
        expect(failed.sort()).toEqual(['flaky:available', 'flaky:dead', 'invalid:dead'])
    })

    it('aborts jobs that exceed their timeout', async () => {
        await start()
        const { id } = await docket.enqueue('wait', {}, {
            timeout: '200ms',
            maxAttempts: 1,
        })
        const job = await finished(id)

        expect(job.state).toBe('dead')
        expect(job.errors[0].message).toBe('Job timed out after 200 ms')
    })

    it('does not run scheduled jobs early', async () => {
        await start()
        const enqueuedAt = Date.now()
        const { id } = await docket.enqueue('echo', {
            value: 'later',
        }, {
            delay: '700ms',
        })
        await sleep(300)

        expect((await docket.getJob(id))?.state).toBe('available')

        const job = await finished(id)

        expect(job.startedAt !.getTime() - enqueuedAt).toBeGreaterThanOrEqual(650)
    })

    it('processes higher priority first', async () => {
        const order: string[] = []
        const low = await docket.enqueue('echo', {
            value: 'low',
        })
        const high = await docket.enqueue('echo', {
            value: 'high',
        }, {
            priority: 10,
        })
        const worker = await start({
            concurrency: 1,
        })
        worker.on('job:completed', (job) => order.push((job.payload as {
            value: string
        }).value))
        await finished(low.id)
        await finished(high.id)

        expect(order).toEqual(['high', 'low'])
    })

    it('wakes up on LISTEN/NOTIFY long before the next poll', async () => {
        await start({
            pollInterval: '30s',
        })
        await sleep(200)
        const startedAt = Date.now()
        const { id } = await docket.enqueue('echo', {
            value: 'fast',
        })
        await finished(id)

        expect(Date.now() - startedAt).toBeLessThan(2000)
    })

    it('only claims tasks it has handlers for', async () => {
        await start()
        const other = await docket.enqueue('other', {})
        const echo = await docket.enqueue('echo', {
            value: 'x',
        })
        await finished(echo.id)

        expect((await docket.getJob(other.id))?.state).toBe('available')
    })

    it('lets running jobs finish on stop', async () => {
        const worker = docket.worker({
            ...FAST,
            tasks: {
                echo: async (payload) => {
                    await sleep(300)

                    return payload.value
                },
            },
        })
        await worker.start()
        const { id } = await docket.enqueue('echo', {
            value: 'done',
        })
        await waitFor(async () => worker.activeJobs === 1)
        await worker.stop()

        expect(await docket.getJob(id)).toMatchObject({
            state: 'completed',
            result: 'done',
        })
    })

    it('releases unfinished jobs without counting the attempt when the shutdown timeout passes', async () => {
        const released: number[] = []
        const worker = await start({
            shutdownTimeout: '100ms',
        })
        worker.on('job:released', (job) => released.push(job.id))
        const { id } = await docket.enqueue('wait', {})
        await waitFor(async () => worker.activeJobs === 1)
        await worker.stop()

        expect(released).toEqual([id])
        expect(await docket.getJob(id)).toMatchObject({
            state: 'available',
            attempts: 0,
            errors: [],
        })
    })

    it('registers itself and removes the registration on stop', async () => {
        const worker = await start()
        const count = async () => (await docket.pool.query(`SELECT id FROM ${docket.schema}.workers`)).rows

        expect(await count()).toEqual([
            {
                id: worker.id,
            },
        ])

        await worker.stop()

        expect(await count()).toEqual([])
    })

    it('enqueues inside a transaction only on commit', async () => {
        await expect(docket.transaction(async (client) => {
            await docket.enqueue('echo', {
                value: 'rolled back',
            }, {
                client,
            })

            throw new Error('rollback')
        })).rejects.toThrow('rollback')

        const { id } = await docket.transaction(async (client) => docket.enqueue('echo', {
            value: 'committed',
        }, {
            client,
        }))
        const stats = await docket.stats()

        expect(stats).toMatchObject([
            {
                queue: 'default',
                available: 1,
            },
        ])
        expect((await docket.getJob(id))?.payload).toEqual({
            value: 'committed',
        })
    })
})

describe('schedules', () => {
    it('creates exactly one job per tick across several workers', async () => {
        const schedule = {
            name: 'every-second',
            cron: '* * * * * *',
            task: 'echo' as const,
            payload: {
                value: 'tick',
            },
        }
        await Promise.all([0, 1, 2].map(() => start({
            schedules: [schedule],
            scheduleInterval: 20,
        })))
        await sleep(3500)
        await Promise.all(workers.map((worker) => worker.stop()))

        const { rows } = await docket.pool.query<{
            total: number
            distinct: number
        }>(
            `SELECT count(*)::int AS total, count(DISTINCT unique_key)::int AS distinct FROM ${docket.schema}.jobs`,
        )

        expect(rows[0].total).toBeGreaterThanOrEqual(2)
        expect(rows[0].total).toBeLessThanOrEqual(4)
        expect(rows[0].distinct).toBe(rows[0].total)
    })

    it('keeps next_run_at when the definition is unchanged and resets it when cron changes', async () => {
        const definition = {
            name: 'nightly',
            cron: '0 3 * * *',
            timezone: 'Europe/London',
            task: 'echo' as const,
            payload: {
                value: 'night',
            },
        }
        const nextRunAt = async () => (await docket.pool.query<{
            next_run_at: Date
        }>(
            `SELECT next_run_at FROM ${docket.schema}.schedules WHERE name = 'nightly'`,
        )).rows[0].next_run_at

        await (await start({
            schedules: [definition],
        })).stop()
        await docket.pool.query(`UPDATE ${docket.schema}.schedules SET next_run_at = next_run_at + interval '1 day'`)
        const moved = await nextRunAt()

        await (await start({
            schedules: [definition],
        })).stop()

        expect(await nextRunAt()).toEqual(moved)

        await (await start({
            schedules: [
                {
                    ...definition,
                    cron: '0 4 * * *',
                },
            ],
        })).stop()

        expect(await nextRunAt()).not.toEqual(moved)
    })
})

describe('maintenance', () => {
    it('deletes old finished jobs according to retention', async () => {
        const old = await docket.enqueue('echo', {
            value: 'old',
        })
        const recent = await docket.enqueue('echo', {
            value: 'recent',
        })
        await docket.pool.query(`UPDATE ${docket.schema}.jobs SET state = 'completed', finished_at = now() - interval
            '2 hours' WHERE id = $1`, [old.id])
        await docket.pool.query(`UPDATE ${docket.schema}.jobs SET state = 'completed', finished_at = now()
            WHERE id = $1`, [recent.id])
        await start({
            retention: {
                completed: '1h',
            },
        })

        await waitFor(async () => (await docket.getJob(old.id)) === null)

        expect(await docket.getJob(recent.id)).not.toBeNull()
    })
})
