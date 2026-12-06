import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { Docket, type DocketHandle, type TaskMap } from '../src/index.js'

export const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://docket:docket@localhost:5432/docket'

export const FAST = {
    pollInterval: 50,
    scheduleInterval: 100,
    maintenanceInterval: 100,
    heartbeatInterval: 1000,
} as const

export const createTestDocket = async <T extends TaskMap = TaskMap>(): Promise<Docket<T>> => {
    const docket = new Docket<T>({
        connectionString: DATABASE_URL,
        schema: `docket_test_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    })
    await docket.migrate()

    return docket
}

export const destroyTestDocket = async (docket: DocketHandle): Promise<void> => {
    await docket.pool.query(`DROP SCHEMA IF EXISTS ${docket.schema} CASCADE`)
    await docket.close()
}

export const waitFor = async <R>(
    check: () => Promise<R | null | undefined | false>,
    timeoutMs = 10_000,
    intervalMs = 25,
): Promise<R> => {
    const deadline = Date.now() + timeoutMs

    while (Date.now() < deadline) {
        const result = await check()

        if (result !== null && result !== undefined && result !== false) {
            return result
        }

        await sleep(intervalMs)
    }

    throw new Error(`Condition not met within ${timeoutMs} ms`)
}

const fixture = fileURLToPath(new URL('./fixtures/worker-process.ts', import.meta.url))

export type WorkerProcess = {
    child: ChildProcess
    output: string[]
    exited: Promise<number | null>
}

export const spawnWorker = (schema: string, env: Record<string, string> = {}): WorkerProcess => {
    const child = spawn(process.execPath, ['--import', 'tsx', fixture], {
        env: {
            ...process.env,
            ...env,
            DATABASE_URL,
            DOCKET_SCHEMA: schema,
        },
        stdio: ['ignore', 'pipe', 'inherit'],
    })
    const output: string[] = []
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => output.push(...chunk.split('\n').filter((line) => line !== '')))
    const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))

    return {
        child,
        output,
        exited,
    }
}

export const waitForLine = async (worker: WorkerProcess, prefix: string, timeoutMs = 15_000): Promise<string> => {
    return waitFor(async () => worker.output.find((line) => line.startsWith(prefix)), timeoutMs)
}
