import { setTimeout as sleep } from 'node:timers/promises'
import { Docket } from '../../src/index.js'

type Tasks = {
    record: Record<string, never>
    hang: Record<string, never>
    slow: {
        ms: number
    }
}

const docket = new Docket<Tasks>({
    connectionString: process.env.DATABASE_URL,
    schema: process.env.DOCKET_SCHEMA,
})

const worker = docket.worker({
    concurrency: Number(process.env.CONCURRENCY ?? 10),
    pollInterval: 50,
    scheduleInterval: 100,
    maintenanceInterval: 100,
    shutdownTimeout: Number(process.env.SHUTDOWN_TIMEOUT ?? 5000),
    tasks: {
        record: async (_payload, { job }) => {
            await sleep(Math.random() * 3)
            await docket.pool.query(
                `INSERT INTO ${docket.schema}.processed (job_id, worker) VALUES ($1, $2)
                ON CONFLICT (job_id) DO UPDATE SET times = processed.times + 1`,
                [
                    job.id,
                    worker.id,
                ],
            )
        },
        hang: async (_payload, { job }) => {
            console.log(`started ${job.id}`)
            await sleep(3_600_000)
        },
        slow: async (payload, { job }) => {
            console.log(`started ${job.id}`)
            await sleep(payload.ms)
        },
    },
})

process.once('SIGTERM', async () => {
    console.log('stopping')
    await worker.stop()
    await docket.close()
    console.log('stopped')
    process.exit(0)
})

await worker.start()
console.log(`ready ${worker.id}`)
