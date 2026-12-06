import { setTimeout as sleep } from 'node:timers/promises'
import { Docket, PermanentError } from '../../src/index.js'

type Tasks = {
    'send-email': {
        to: string
        subject: string
    }
    'flaky': {
        failTimes?: number
    }
    'slow': {
        seconds: number
    }
}

const docket = new Docket<Tasks>()

await docket.migrate()

const worker = docket.worker({
    queues: ['default', 'emails'],
    concurrency: 5,
    tasks: {
        'send-email': async (payload) => {
            if (! payload.to.includes('@')) {
                throw new PermanentError(`Invalid address "${payload.to}"`)
            }

            await sleep(200)

            return {
                delivered: payload.to,
            }
        },
        'flaky': async (payload, { job }) => {
            const failTimes = payload.failTimes ?? 2

            if (job.attempts <= failTimes) {
                throw new Error(`Simulated failure on attempt ${job.attempts} of ${failTimes + 1}`)
            }

            return {
                succeededOnAttempt: job.attempts,
            }
        },
        'slow': async (payload, { signal }) => {
            await sleep(payload.seconds * 1000, undefined, {
                signal,
            })

            return {
                sleptSeconds: payload.seconds,
            }
        },
    },
    schedules: [
        {
            name: 'digest-email',
            cron: '*/5 * * * *',
            timezone: 'Europe/London',
            task: 'send-email',
            queue: 'emails',
            payload: {
                to: 'team@example.test',
                subject: 'Five-minute digest',
            },
        },
    ],
})

worker.on('job:started', (job) => console.log(`[demo] #${job.id} ${job.task} started (attempt ${job.attempts})`))
worker.on('job:completed', (job, result) => {
    console.log(`[demo] #${job.id} ${job.task} completed`, JSON.stringify(result))
})
worker.on('job:failed', (job, error, state) => {
    console.log(`[demo] #${job.id} ${job.task} failed on attempt ${job.attempts}: ${error.message} -> ${state}`)
})
worker.on('job:released', (job) => console.log(`[demo] #${job.id} ${job.task} released on shutdown`))
worker.on('error', (error) => console.error('[demo] worker error', error))

const shutdown = async (signal: string): Promise<void> => {
    console.log(`[demo] ${signal} received, finishing running jobs`)
    await worker.stop()
    await docket.close()
    process.exit(0)
}

process.once('SIGTERM', () => void shutdown('SIGTERM'))
process.once('SIGINT', () => void shutdown('SIGINT'))

await worker.start()
console.log(`[demo] worker ${worker.id} listening on queues default, emails`)
