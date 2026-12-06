import type { FastifyInstance } from 'fastify'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDashboard, type Docket } from '../../src/index.js'
import { createTestDocket, destroyTestDocket } from '../helpers.js'

let docket: Docket
let app: FastifyInstance

const mutate = {
    'x-docket-request': '1',
}

const kill = async (id: number): Promise<void> => {
    await docket.pool.query(
        `UPDATE ${docket.schema}.jobs SET state = 'dead', attempts = 1, finished_at = now() WHERE id = $1`,
        [id],
    )
}

beforeEach(async () => {
    docket = await createTestDocket()
    app = await createDashboard({
        docket,
        uiDir: false,
    })
})

afterEach(async () => {
    await app.close()
    await destroyTestDocket(docket)
})

describe('dashboard API', () => {
    it('reports meta, overview and names', async () => {
        await docket.enqueue('a', {}, {
            queue: 'emails',
        })
        await docket.enqueue('b', {}, {
            delay: '1h',
        })

        const meta = await app.inject('/api/meta')
        const overview = await app.inject('/api/overview')

        expect(meta.json()).toEqual({
            schema: docket.schemaName,
            schemaVersion: 1,
            readOnly: false,
        })
        expect(overview.json()).toMatchObject({
            queues: [
                {
                    queue: 'default',
                    available: 0,
                    scheduled: 1,
                },
                {
                    queue: 'emails',
                    available: 1,
                },
            ],
            throughput: [],
            names: {
                queues: ['default', 'emails'],
                tasks: ['a', 'b'],
            },
        })
    })

    it('filters and pages jobs', async () => {
        for (let index = 0; index < 5; index++) {
            await docket.enqueue('a', {
                index,
            })
        }

        const dead = await docket.enqueue('b', {}, {
            uniqueKey: 'order:42',
        })
        await kill(dead.id)

        const first = (await app.inject('/api/jobs?task=a&limit=3')).json()
        const second = (await app.inject(`/api/jobs?task=a&limit=3&before=${first.nextCursor}`)).json()
        const byState = (await app.inject('/api/jobs?state=dead')).json()
        const bySearch = (await app.inject('/api/jobs?search=order')).json()

        expect(first.jobs).toHaveLength(3)
        expect(second.jobs).toHaveLength(2)
        expect(second.nextCursor).toBeNull()
        expect(byState.jobs.map((job: {
            id: number
        }) => job.id)).toEqual([dead.id])
        expect(byState.jobs[0].displayState).toBe('dead')
        expect(bySearch.jobs.map((job: {
            id: number
        }) => job.id)).toEqual([dead.id])
        expect((await app.inject('/api/jobs?state=bogus')).statusCode).toBe(400)
    })

    it('retries, cancels, runs now and deletes jobs', async () => {
        const dead = await docket.enqueue('a', {})
        await kill(dead.id)
        const scheduled = await docket.enqueue('b', {}, {
            delay: '1h',
        })

        const retry = await app.inject({
            method: 'POST',
            url: `/api/jobs/${dead.id}/retry`,
            headers: mutate,
        })
        const retryAgain = await app.inject({
            method: 'POST',
            url: `/api/jobs/${dead.id}/retry`,
            headers: mutate,
        })
        const runNow = await app.inject({
            method: 'POST',
            url: `/api/jobs/${scheduled.id}/run-now`,
            headers: mutate,
        })
        const cancel = await app.inject({
            method: 'POST',
            url: `/api/jobs/${scheduled.id}/cancel`,
            headers: mutate,
        })
        const remove = await app.inject({
            method: 'DELETE',
            url: `/api/jobs/${scheduled.id}`,
            headers: mutate,
        })

        expect([retry.statusCode, retryAgain.statusCode, runNow.statusCode, cancel.statusCode, remove.statusCode])
            .toEqual([200, 409, 200, 200, 200])
        expect((await docket.getJob(dead.id))?.state).toBe('available')
        expect(await docket.getJob(scheduled.id)).toBeNull()
        expect((await app.inject('/api/jobs/999999')).statusCode).toBe(404)
    })

    it('retries all dead jobs matching a filter', async () => {
        const ids = []

        for (const queue of ['a', 'a', 'b']) {
            const { id } = await docket.enqueue('x', {}, {
                queue,
            })
            await kill(id)
            ids.push(id)
        }

        const response = await app.inject({
            method: 'POST',
            url: '/api/jobs/retry',
            headers: mutate,
            payload: {
                queue: 'a',
            },
        })

        expect(response.json()).toEqual({
            retried: 2,
            skipped: 0,
        })
        expect((await docket.getJob(ids[2]))?.state).toBe('dead')
    })

    it('lists and toggles schedules and lists workers', async () => {
        const worker = docket.worker({
            tasks: {
                x: () => null,
            },
            schedules: [
                {
                    name: 'nightly',
                    cron: '0 3 * * *',
                    task: 'x',
                },
            ],
        })
        await worker.start()

        const workers = (await app.inject('/api/workers')).json()
        const toggle = await app.inject({
            method: 'POST',
            url: '/api/schedules/nightly',
            headers: mutate,
            payload: {
                enabled: false,
            },
        })
        const schedules = (await app.inject('/api/schedules')).json()
        await worker.stop()

        expect(workers).toMatchObject([
            {
                id: worker.id,
                queues: ['default'],
                tasks: ['x'],
                running: 0,
            },
        ])
        expect(toggle.statusCode).toBe(200)
        expect(schedules).toMatchObject([
            {
                name: 'nightly',
                enabled: false,
            },
        ])
    })

    it('requires the request header for actions', async () => {
        const { id } = await docket.enqueue('a', {})
        const response = await app.inject({
            method: 'POST',
            url: `/api/jobs/${id}/cancel`,
        })

        expect(response.statusCode).toBe(403)
        expect((await docket.getJob(id))?.state).toBe('available')
    })
})

describe('dashboard protection', () => {
    it('blocks actions in read-only mode', async () => {
        const readOnly = await createDashboard({
            docket,
            uiDir: false,
            readOnly: true,
        })
        const { id } = await docket.enqueue('a', {})
        const response = await readOnly.inject({
            method: 'POST',
            url: `/api/jobs/${id}/cancel`,
            headers: mutate,
        })
        await readOnly.close()

        expect(response.statusCode).toBe(403)
        expect(response.json().error).toContain('read-only')
    })

    it('requires basic auth when configured, except for health', async () => {
        const secured = await createDashboard({
            docket,
            uiDir: false,
            auth: {
                username: 'admin',
                password: 'secret',
            },
        })
        const token = (value: string) => `Basic ${Buffer.from(value).toString('base64')}`
        const anonymous = await secured.inject('/api/overview')
        const wrong = await secured.inject({
            url: '/api/overview',
            headers: {
                authorization: token('admin:nope'),
            },
        })
        const right = await secured.inject({
            url: '/api/overview',
            headers: {
                authorization: token('admin:secret'),
            },
        })
        const health = await secured.inject('/api/health')
        await secured.close()

        expect(anonymous.statusCode).toBe(401)
        expect(anonymous.headers['www-authenticate']).toBe('Basic realm="Docket"')
        expect(wrong.statusCode).toBe(401)
        expect(right.statusCode).toBe(200)
        expect(health.statusCode).toBe(200)
    })

    it('refuses unknown hosts and foreign origins, except for health', async () => {
        const { id } = await docket.enqueue('a', {})
        const rebound = await app.inject({
            url: '/api/overview',
            headers: {
                host: 'attacker.example:4600',
            },
        })
        const crossOrigin = await app.inject({
            method: 'POST',
            url: `/api/jobs/${id}/cancel`,
            headers: {
                ...mutate,
                origin: 'https://attacker.example',
            },
        })
        const sameOrigin = await app.inject({
            method: 'POST',
            url: `/api/jobs/${id}/cancel`,
            headers: {
                ...mutate,
                host: 'localhost:4600',
                origin: 'http://localhost:4600',
            },
        })
        const health = await app.inject({
            url: '/api/health',
            headers: {
                host: '10.1.2.3:4600',
            },
        })

        expect(rebound.statusCode).toBe(403)
        expect(rebound.json().error).toContain('DOCKET_ALLOWED_HOSTS')
        expect(crossOrigin.statusCode).toBe(403)
        expect(crossOrigin.json().error).toBe('Cross-origin requests are not allowed')
        expect(sameOrigin.statusCode).toBe(200)
        expect(health.statusCode).toBe(200)
    })

    it('accepts extra allowed hosts', async () => {
        const proxied = await createDashboard({
            docket,
            uiDir: false,
            allowedHosts: ['jobs.example.com'],
        })
        const allowed = await proxied.inject({
            url: '/api/overview',
            headers: {
                host: 'jobs.example.com',
            },
        })
        const local = await proxied.inject('/api/overview')
        await proxied.close()

        expect(allowed.statusCode).toBe(200)
        expect(local.statusCode).toBe(403)
    })

    it('sends headers that forbid framing and sniffing', async () => {
        const response = await app.inject('/api/meta')

        expect(response.headers['x-frame-options']).toBe('DENY')
        expect(response.headers['x-content-type-options']).toBe('nosniff')
        expect(response.headers['content-security-policy']).toContain("frame-ancestors 'none'")
    })
})
