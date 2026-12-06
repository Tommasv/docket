#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { createDashboard } from '../dashboard/server.js'
import { Docket } from '../docket.js'
import type { Duration } from '../duration.js'
import { parseInteger, readDashboardConfig, validateDatabaseUrl } from './config.js'

const usage = `Usage: docket <command> [options]

Commands:
  migrate                       Create or upgrade the Docket schema
  dashboard                     Start the dashboard (default port 4600)
  enqueue <task> [payload]      Add a job; payload is JSON
  stats                         Print job counts per queue

Environment:
  DATABASE_URL                  PostgreSQL connection string
  DOCKET_SCHEMA                 Schema name (default: docket)
  DOCKET_LISTEN_HOST            Dashboard address (default: 127.0.0.1)
  DOCKET_PORT                   Dashboard port (default: 4600)
  DOCKET_ALLOWED_HOSTS          Extra host names the dashboard may be opened under, comma-separated
  DOCKET_DASHBOARD_USER         Enables HTTP Basic auth together with DOCKET_DASHBOARD_PASSWORD
  DOCKET_DASHBOARD_PASSWORD     At least 12 characters
  DOCKET_DASHBOARD_READ_ONLY    Set to 1 to disable all actions in the dashboard

Enqueue options:
  --queue <name> --delay <10m> --run-at <ISO date> --priority <n> --max-attempts <n>
  --backoff-base <5s> --backoff-max <1h> --timeout <5m> --unique-key <key>

Dashboard options:
  --host <host> (overrides DOCKET_LISTEN_HOST) --port <port> (overrides DOCKET_PORT)
`

const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
        'queue': {
            type: 'string',
        },
        'delay': {
            type: 'string',
        },
        'run-at': {
            type: 'string',
        },
        'priority': {
            type: 'string',
        },
        'max-attempts': {
            type: 'string',
        },
        'backoff-base': {
            type: 'string',
        },
        'backoff-max': {
            type: 'string',
        },
        'timeout': {
            type: 'string',
        },
        'unique-key': {
            type: 'string',
        },
        'host': {
            type: 'string',
        },
        'port': {
            type: 'string',
        },
        'help': {
            type: 'boolean',
            short: 'h',
        },
    },
})

const [command, ...args] = positionals
const optionalInteger = (value: string | undefined, name: string): number | undefined => {
    return value === undefined ? undefined : parseInteger(value, name, -2147483648, 2147483647)
}

const parsePayload = (payload: string | undefined): unknown => {
    if (payload === undefined) {
        return {}
    }

    try {
        return JSON.parse(payload)
    } catch {
        throw new Error(`The payload is not valid JSON: ${payload}`)
    }
}

const parseRunAt = (value: string | undefined): Date | undefined => {
    if (value === undefined) {
        return undefined
    }

    const date = new Date(value)

    if (Number.isNaN(date.getTime())) {
        throw new Error(`--run-at must be an ISO date such as 2030-01-31T08:00:00Z, got "${value}"`)
    }

    return date
}

if (command === undefined || values.help === true) {
    process.stdout.write(usage)
    process.exit(command === undefined && values.help !== true ? 1 : 0)
}

let docket: Docket | undefined

const run = async (): Promise<void> => {
    validateDatabaseUrl(process.env)
    docket = new Docket({
        schema: process.env.DOCKET_SCHEMA === '' ? undefined : process.env.DOCKET_SCHEMA,
    })

    switch (command) {
        case 'migrate': {
            const applied = await docket.migrate()
            console.log(applied.length === 0
                ? `Schema "${docket.schemaName}" is up to date`
                : `Applied migrations ${applied.join(', ')} to schema "${docket.schemaName}"`)
            await docket.close()

            return
        }

        case 'enqueue': {
            const [task, payload] = args

            if (task === undefined) {
                throw new Error('Missing task name. Usage: docket enqueue <task> [payload-json]')
            }

            const result = await docket.enqueue(task, parsePayload(payload), {
                queue: values.queue,
                delay: values.delay as Duration | undefined,
                runAt: parseRunAt(values['run-at']),
                priority: optionalInteger(values.priority, '--priority'),
                maxAttempts: optionalInteger(values['max-attempts'], '--max-attempts'),
                backoffBase: values['backoff-base'] as Duration | undefined,
                backoffMax: values['backoff-max'] as Duration | undefined,
                timeout: values.timeout as Duration | undefined,
                uniqueKey: values['unique-key'],
            })
            console.log(JSON.stringify(result))
            await docket.close()

            return
        }

        case 'stats': {
            console.table(await docket.stats())
            await docket.close()

            return
        }

        case 'dashboard': {
            const config = readDashboardConfig(process.env, {
                host: values.host,
                port: values.port,
            })
            await docket.assertSchema()
            const app = await createDashboard({
                docket,
                auth: config.auth,
                readOnly: config.readOnly,
                allowedHosts: config.allowedHosts,
                logger: true,
            })
            const shutdown = async (): Promise<void> => {
                await app.close()
                await docket?.close()
            }

            process.once('SIGTERM', () => void shutdown())
            process.once('SIGINT', () => void shutdown())
            await app.listen({
                host: config.host,
                port: config.port,
            })

            return
        }

        default:
            throw new Error(`Unknown command "${command}"\n\n${usage}`)
    }
}

run().catch(async (error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    await docket?.close()
    process.exit(1)
})
