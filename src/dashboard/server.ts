import { createHash, timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import fastifyStatic from '@fastify/static'
import Fastify, { LogController, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify'
import type { DocketHandle } from '../docket.js'
import { currentVersion } from '../migrator.js'
import { DEFAULT_ALLOWED_HOSTS, isAllowedHost, isAllowedOrigin } from './hosts.js'
import {
    DISPLAY_STATES,
    getJob,
    listJobs,
    listNames,
    listSchedules,
    listWorkers,
    retryMany,
    setScheduleEnabled,
    throughput,
    type DisplayState,
} from './queries.js'

export type DashboardOptions = {
    docket: DocketHandle
    auth?: {
        username: string
        password: string
    }
    readOnly?: boolean
    allowedHosts?: string[]
    uiDir?: string | false
    logger?: boolean
}

type JobsQuery = {
    queue?: string
    task?: string
    state?: string
    search?: string
    before?: string
    limit?: string
}

const defaultUiDir = fileURLToPath(new URL('../../ui/', import.meta.url))

const contentSecurityPolicy = [
    "default-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
].join('; ')

const digest = (value: string): Buffer => createHash('sha256').update(value).digest()

const safeEqual = (left: string, right: string): boolean => timingSafeEqual(digest(left), digest(right))

const nonEmpty = (value: string | undefined): string | undefined => {
    return value === undefined || value === '' ? undefined : value
}

const parseId = (value: string): number => {
    const id = Number(value)

    if (! Number.isSafeInteger(id) || id <= 0) {
        throw Object.assign(new Error('Invalid job id'), {
            statusCode: 400,
        })
    }

    return id
}

export const createDashboard = async (options: DashboardOptions): Promise<FastifyInstance> => {
    const { docket } = options
    const app = Fastify({
        logger: options.logger ?? false,
        logController: new LogController({
            disableRequestLogging: true,
        }),
    })

    const allowedHosts = options.allowedHosts ?? DEFAULT_ALLOWED_HOSTS

    app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
        reply.headers({
            'x-frame-options': 'DENY',
            'x-content-type-options': 'nosniff',
            'referrer-policy': 'no-referrer',
            'content-security-policy': contentSecurityPolicy,
        })

        if (request.url === '/api/health') {
            return
        }

        if (! isAllowedHost(allowedHosts, request.headers.host)) {
            return reply.code(403).send({
                error: 'Host not allowed, add it to DOCKET_ALLOWED_HOSTS',
            })
        }

        if (! isAllowedOrigin(allowedHosts, request.headers.origin)) {
            return reply.code(403).send({
                error: 'Cross-origin requests are not allowed',
            })
        }

        if (options.auth !== undefined) {
            const header = request.headers.authorization ?? ''
            const decoded = header.startsWith('Basic ')
                ? Buffer.from(header.slice(6), 'base64').toString('utf8')
                : ''
            const separator = decoded.indexOf(':')
            const valid = separator > 0
                && safeEqual(decoded.slice(0, separator), options.auth.username)
                && safeEqual(decoded.slice(separator + 1), options.auth.password)

            if (! valid) {
                return reply.code(401).header('www-authenticate', 'Basic realm="Docket"').send({
                    error: 'Authentication required',
                })
            }
        }

        if (request.method !== 'GET' && request.method !== 'HEAD') {
            if (options.readOnly === true) {
                return reply.code(403).send({
                    error: 'The dashboard is read-only',
                })
            }

            if (request.headers['x-docket-request'] !== '1') {
                return reply.code(403).send({
                    error: 'Missing X-Docket-Request header',
                })
            }
        }
    })

    app.setErrorHandler((error: Error & {
        statusCode?: number
        code?: string
    }, _request, reply) => {
        if (error.code === '23505') {
            return reply.code(409).send({
                error: error.message,
            })
        }

        const status = error.statusCode ?? 500

        if (status >= 500) {
            app.log.error(error)
        }

        return reply.code(status).send({
            error: status >= 500 ? 'Internal server error' : error.message,
        })
    })

    app.get('/api/health', async () => ({
        ok: true,
    }))

    app.get('/api/meta', async () => ({
        schema: docket.schemaName,
        schemaVersion: await currentVersion(docket.pool, docket.schemaName),
        readOnly: options.readOnly === true,
    }))

    app.get('/api/overview', async () => ({
        queues: await docket.stats(),
        throughput: await throughput(docket),
        names: await listNames(docket),
    }))

    app.get<{
        Querystring: JobsQuery
    }>('/api/jobs', async (request) => {
        const query = request.query
        const state = nonEmpty(query.state)

        if (state !== undefined && ! DISPLAY_STATES.includes(state as DisplayState)) {
            throw Object.assign(new Error(`Unknown state "${state}"`), {
                statusCode: 400,
            })
        }

        return listJobs(docket, {
            queue: nonEmpty(query.queue),
            task: nonEmpty(query.task),
            state: state as DisplayState | undefined,
            search: nonEmpty(query.search),
            before: query.before === undefined ? undefined : parseId(query.before),
            limit: Math.min(Math.max(Number(query.limit ?? 50) || 50, 1), 200),
        })
    })

    app.post<{
        Body: {
            queue?: string
            task?: string
        } | undefined
    }>('/api/jobs/retry', async (request) => {
        return retryMany(docket, {
            queue: nonEmpty(request.body?.queue),
            task: nonEmpty(request.body?.task),
        })
    })

    app.get<{
        Params: {
            id: string
        }
    }>('/api/jobs/:id', async (request, reply) => {
        const job = await getJob(docket, parseId(request.params.id))

        return job ?? reply.code(404).send({
            error: 'Job not found',
        })
    })

    const action = (path: string, run: (id: number) => Promise<boolean>, conflict: string): void => {
        app.post<{
            Params: {
                id: string
            }
        }>(`/api/jobs/:id/${path}`, async (request, reply) => {
            const ok = await run(parseId(request.params.id))

            return ok
                ? {
                    ok,
                }
                : reply.code(409).send({
                    error: conflict,
                })
        })
    }

    action('retry', (id) => docket.retry(id), 'Only dead or cancelled jobs can be retried')
    action('cancel', (id) => docket.cancel(id), 'Only waiting jobs can be cancelled')
    action('run-now', (id) => docket.runNow(id), 'Only scheduled jobs can be run now')

    app.delete<{
        Params: {
            id: string
        }
    }>('/api/jobs/:id', async (request, reply) => {
        const ok = await docket.deleteJob(parseId(request.params.id))

        return ok
            ? {
                ok,
            }
            : reply.code(409).send({
                error: 'Only finished jobs can be deleted',
            })
    })

    app.get('/api/schedules', async () => listSchedules(docket))

    app.post<{
        Params: {
            name: string
        }
        Body: {
            enabled: boolean
        }
    }>(
        '/api/schedules/:name',
        async (request, reply) => {
            const ok = await setScheduleEnabled(docket, request.params.name, request.body.enabled === true)

            return ok
                ? {
                    ok,
                }
                : reply.code(404).send({
                    error: 'Schedule not found',
                })
        },
    )

    app.get('/api/workers', async () => listWorkers(docket))

    const uiDir = options.uiDir ?? defaultUiDir

    if (uiDir !== false && existsSync(join(uiDir, 'assets'))) {
        await app.register(fastifyStatic, {
            root: uiDir,
            wildcard: false,
        })
        app.setNotFoundHandler((request, reply) => {
            if (request.method === 'GET' && ! request.url.startsWith('/api/')) {
                return reply.sendFile('index.html')
            }

            return reply.code(404).send({
                error: 'Not found',
            })
        })
    }

    return app
}
