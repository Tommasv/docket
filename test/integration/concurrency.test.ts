import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Docket } from '../../src/index.js'
import {
    createTestDocket,
    destroyTestDocket,
    FAST,
    spawnWorker,
    waitFor,
    waitForLine,
    type WorkerProcess,
} from '../helpers.js'

type Tasks = {
    record: Record<string, never>
    hang: Record<string, never>
    slow: {
        ms: number
    }
}

let docket: Docket<Tasks>
let processes: WorkerProcess[]

beforeEach(async () => {
    docket = await createTestDocket<Tasks>()
    processes = []
    await docket.pool.query(`CREATE TABLE ${docket.schema}.processed (
        job_id bigint PRIMARY KEY,
        worker text NOT NULL,
        times integer NOT NULL DEFAULT 1
    )`)
})

afterEach(async () => {
    for (const worker of processes) {
        worker.child.kill('SIGKILL')
        await worker.exited
    }

    await destroyTestDocket(docket)
})

const spawn = async (env: Record<string, string> = {}): Promise<WorkerProcess> => {
    const worker = spawnWorker(docket.schemaName, env)
    processes.push(worker)
    await waitForLine(worker, 'ready')

    return worker
}

describe('several worker processes', () => {
    it('process 2000 jobs exactly once between 4 processes', async () => {
        const total = 2000
        await docket.pool.query(
            `SELECT ${docket.schema}.enqueue('record') FROM generate_series(1, $1)`,
            [total],
        )

        const workers = await Promise.all([0, 1, 2, 3].map(() => spawn()))
        const stats = await waitFor(async () => {
            const { rows } = await docket.pool.query<{
                completed: number
                processed: number
                duplicates: number
            }>(
                `SELECT
                    (SELECT count(*)::int FROM ${docket.schema}.jobs WHERE state = 'completed') AS completed,
                    (SELECT count(*)::int FROM ${docket.schema}.processed) AS processed,
                    (SELECT count(*)::int FROM ${docket.schema}.processed WHERE times > 1) AS duplicates`,
            )

            return rows[0].completed === total ? rows[0] : null
        }, 60_000, 100)
        const { rows: perWorker } = await docket.pool.query<{
            worker: string
            count: number
        }>(
            `SELECT worker, count(*)::int AS count FROM ${docket.schema}.processed GROUP BY worker`,
        )

        expect(stats).toEqual({
            completed: total,
            processed: total,
            duplicates: 0,
        })
        expect(perWorker).toHaveLength(workers.length)
    })

    it('rescues the job of a killed worker and lets another worker finish it', async () => {
        const victim = await spawn()
        const { id } = await docket.enqueue('hang', {}, {
            timeout: '1s',
            backoffBase: '10ms',
        })
        await waitForLine(victim, `started ${id}`)
        victim.child.kill('SIGKILL')
        await victim.exited

        const rescuer = docket.worker({
            ...FAST,
            tasks: {
                hang: () => 'rescued',
            },
        })
        await rescuer.start()

        const job = await waitFor(async () => {
            const current = await docket.getJob(id)

            return current?.state === 'completed' ? current : null
        })
        await rescuer.stop()

        expect(job.attempts).toBe(2)
        expect(job.result).toBe('rescued')
        expect(job.errors[0].message).toContain('Lease expired')
        expect(job.errors[0].worker).toBe(victim.output.find((line) => line.startsWith('ready'))?.slice(6))
    })

    it('finishes running jobs on SIGTERM before exiting', async () => {
        const worker = await spawn()
        const { id } = await docket.enqueue('slow', {
            ms: 800,
        })
        await waitForLine(worker, `started ${id}`)
        worker.child.kill('SIGTERM')

        expect(await worker.exited).toBe(0)
        expect((await docket.getJob(id))?.state).toBe('completed')
    })

    it('releases jobs on SIGTERM when they outlive the shutdown timeout', async () => {
        const worker = await spawn({
            SHUTDOWN_TIMEOUT: '200',
        })
        const { id } = await docket.enqueue('hang', {})
        await waitForLine(worker, `started ${id}`)
        worker.child.kill('SIGTERM')

        expect(await worker.exited).toBe(0)
        expect(await docket.getJob(id)).toMatchObject({
            state: 'available',
            attempts: 0,
        })
    })
})
