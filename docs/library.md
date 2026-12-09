# Using the library

[← README](../README.md)

Install the package from the release (it needs Node 24 and brings the library, the `docket` command and the
dashboard):

```bash
npm install https://github.com/Tommasv/docket/releases/download/v0.1.0/docket-0.1.0.tgz
```

Docket is not published on the npm registry; the release tarball is the package.

```ts
import { Docket, PermanentError } from 'docket'

type Tasks = {
    'send-email': {
        to: string
        subject: string
    }
    'sync-stock': {
        productId: number
    }
}

const docket = new Docket<Tasks>({
    connectionString: process.env.DATABASE_URL,
})

await docket.migrate()

await docket.enqueue('send-email', {
    to: 'jane@example.test',
    subject: 'Welcome',
}, {
    queue: 'emails',
    delay: '10m',
    priority: 5,
    maxAttempts: 5,
    uniqueKey: 'welcome:42',
})
```

Enqueue in the same transaction as your own writes, so the job exists only if the transaction commits:

```ts
await docket.transaction(async (client) => {
    await client.query('UPDATE products SET stock = stock - 1 WHERE id = $1', [7])
    await docket.enqueue('sync-stock', {
        productId: 7,
    }, {
        client,
    })
})
```

`client` accepts anything with a `query(text, values)` method that returns `{ rows }`, such as a `pg` client.

## Workers

```ts
const worker = docket.worker({
    queues: ['default', 'emails'],
    concurrency: 10,
    tasks: {
        'send-email': async (payload, { job, signal }) => {
            if (! payload.to.includes('@')) {
                throw new PermanentError('Invalid address')
            }

            await mailer.send(payload, {
                signal,
            })
        },
        'sync-stock': async (payload) => {
            await stock.sync(payload.productId)
        },
    },
    schedules: [
        {
            name: 'nightly-stock',
            cron: '0 3 * * *',
            timezone: 'Europe/London',
            task: 'sync-stock',
            payload: {
                productId: 0,
            },
        },
    ],
})

worker.on('job:failed', (job, error, state) => console.warn(job.id, error.message, state))

process.once('SIGTERM', async () => {
    await worker.stop()
    await docket.close()
})

await worker.start()
```

- A handler that returns stores its return value as the job result.
- A handler that throws fails the attempt. The job is retried after
  `min(backoffMax, backoffBase * 2^(attempt - 1))` ±25 % jitter, until `maxAttempts` is reached; then it is **dead**.
- `PermanentError` makes the job dead immediately.
- When a job runs longer than its `timeout`, `signal` is aborted and the attempt fails. Pass `signal` to anything
  that supports cancellation.
- A worker claims only the tasks it has handlers for, so workers in different languages can share a queue.

Delivery is **at least once**: when a worker dies in the middle of a job, the job runs again after its lease (its
timeout) expires. Make handlers idempotent.

| Worker option | Default | Meaning |
|---|---|---|
| `tasks` | – | Handlers by task name |
| `queues` | `['default']` | Queues to take jobs from |
| `concurrency` | `10` | Jobs running at the same time in this process |
| `pollInterval` | `2s` | Fallback polling; `LISTEN/NOTIFY` wakes the worker sooner |
| `listen` | `true` | Use `LISTEN/NOTIFY` |
| `shutdownTimeout` | `30s` | How long `stop()` waits for running jobs before it releases them back to the queue |
| `schedules` | `[]` | Cron schedules registered on start |
| `scheduleInterval` | `5s` | How often due schedules are checked |
| `maintenanceInterval` | `15s` | How often stuck jobs are rescued and old jobs deleted |
| `retention` | `{ completed: '1d', failed: '14d' }` | Age of completed and dead/cancelled jobs to delete; `0` keeps them |

Node runs handlers on one thread. For CPU-heavy jobs, run several worker processes rather than raising `concurrency`.

## Enqueue options

| Enqueue option | Default | Meaning |
|---|---|---|
| `queue` | `default` | Queue name |
| `delay` / `runAt` | now | Run later |
| `priority` | `0` | Higher runs first |
| `maxAttempts` | `10` | Attempts before the job is dead |
| `backoffBase` / `backoffMax` | `5s` / `1h` | Retry backoff |
| `timeout` | `5m` | Abort the attempt after this long |
| `uniqueKey` | – | While a job with this key is waiting or running in the queue, enqueueing returns it instead of adding another |
| `client` | pool | Run the insert on this client, e.g. inside your transaction |

Durations are milliseconds or strings such as `500ms`, `30s`, `10m`, `2h`, `1d`.

Other methods: `getJob(id)`, `retry(id, { resetAttempts })`, `cancel(id)`, `runNow(id)`, `deleteJob(id)`, `stats()`,
`setNotifications(enabled)`.

The library takes its settings as options; the command line and the dashboard read environment variables (see
[Configuration](configuration.md)).
