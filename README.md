# Docket

A background job queue that needs nothing but PostgreSQL. No Redis, no RabbitMQ, no extension.

You already run PostgreSQL, so Docket keeps your jobs there, next to your data:

- **One database, one transaction**: enqueue a job in the same transaction as your own writes, so it exists only if
  the transaction commits. No lost or phantom jobs between two systems.
- **Retries that make sense**: exponential backoff with jitter, dead jobs with the full error history and stack
  traces, `PermanentError` for failures that retrying will not fix.
- **Cron schedules** with time zones that create exactly one job per tick, however many workers run.
- **Safe under failure**: jobs of a crashed worker are rescued after their lease, a deploy (`SIGTERM`) lets running
  jobs finish or hands them back, and a late answer from a worker that lost its lease is ignored.
- **SQL protocol**: enqueueing, claiming, completing and failing jobs are plain SQL functions, so a producer or worker
  in PHP, Python or anything else can share the queue without a client library.
- **Dashboard included**: queues, jobs, failed attempts, schedules and workers; retry, cancel, run now and delete.

Jobs are claimed with `FOR UPDATE SKIP LOCKED`, and workers wake up immediately through `LISTEN/NOTIFY` with polling
as a fallback. The TypeScript library for Node 24 has typed task payloads.

## Quick start

```bash
git clone https://github.com/Tommasv/docket.git
cd docket
docker compose up --build
```

This starts PostgreSQL, runs the migrations, starts a demo worker and the dashboard at <http://localhost:4600>.

Enqueue some jobs with the command line in another terminal:

```bash
docker compose exec worker docket enqueue send-email '{"to":"jane@example.test","subject":"Hi"}' --queue emails
docker compose exec worker docket enqueue flaky '{"failTimes":2}'
docker compose exec worker docket enqueue send-email '{"to":"later@example.test","subject":"Later"}' --queue emails --delay 30s
docker compose exec worker docket enqueue send-email '{"to":"broken","subject":"Bad"}' --queue emails
```

Then watch them in the dashboard or in `docker compose logs -f worker`: the first job completes, `flaky` fails twice
and succeeds on the third attempt after a backoff, the delayed job waits 30 seconds, and the invalid address throws a
`PermanentError`, so the job goes straight to the dead jobs, where you can retry it. A cron schedule enqueues a digest
every five minutes.

The demo worker lives in [examples/demo/worker.ts](examples/demo/worker.ts). `docker compose down -v` removes
everything again.

## Features

| Area | What you get |
|---|---|
| Jobs | Typed payloads, named queues, priorities, delays or an exact run time, unique keys, per-job timeouts |
| Retries | Exponential backoff with ±25 % jitter up to `maxAttempts`, then the job is dead; `PermanentError` skips the retries |
| Schedules | Cron expressions (with seconds) in any time zone, one job per tick across all workers, enable and disable from the dashboard |
| Workers | Concurrency per process, only the tasks a worker has handlers for, `AbortSignal` on timeout, graceful shutdown |
| Reliability | Leases with rescue of stuck jobs, at-least-once delivery, enqueue inside your transaction, migrations under an advisory lock |
| Maintenance | Old completed and dead jobs deleted in batches, by one worker at a time |
| SQL protocol | `enqueue`, `claim`, `complete`, `fail`, `retry`, `cancel`, `run_now` and `rescue_expired` as SQL functions |
| Dashboard | Counts per queue and state, throughput of the last hour, a filterable job list, job details with every failed attempt and its stack trace, schedules and running workers; retry one or all matching jobs, cancel, run now, delete; read-only mode; light and dark mode on desktop, tablet and phone |
| Command line | `docket migrate`, `docket dashboard`, `docket enqueue`, `docket stats` |

### Using the library

Install the package from the release (it needs Node 24 and brings the library, the `docket` command and the
dashboard):

```bash
npm install https://github.com/Tommasv/docket/releases/download/v0.1.0/docket-0.1.0.tgz
```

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

#### Workers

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

### SQL protocol

Everything lives in one schema (`docket` by default; the `schema` option of the library or `DOCKET_SCHEMA` for the
command line and the dashboard change it). The
TypeScript library calls the same functions, so the SQL protocol is the real one, not an afterthought.

```sql
-- add a job; every argument after the task is optional
SELECT * FROM docket.enqueue('send-email', '{"to":"jane@example.test"}', queue => 'emails',
    delay => '10 minutes', priority => 5, max_attempts => 5, unique_key => 'welcome:42');

-- claim up to 5 jobs for worker "php-1", only the tasks it knows
SELECT * FROM docket.claim('php-1', ARRAY['emails'], 5, ARRAY['send-email']);

-- report the outcome of attempt N (the claimed row's "attempts" value)
SELECT docket.complete(123, 'php-1', 1, '{"messageId":"abc"}');
SELECT docket.fail(123, 'php-1', 1, 'SMTP timeout');
SELECT docket.fail(123, 'php-1', 1, 'Invalid address', permanent => true);

-- operations
SELECT docket.retry(123);
SELECT docket.cancel(123);
SELECT docket.run_now(123);
SELECT docket.rescue_expired();
```

`complete` and `fail` only touch a job that is still running under the same worker and attempt, so a late answer
from a worker whose lease already expired is ignored.

A minimal PHP worker with PDO (an example, not part of the test suite):

```php
$pdo = new PDO('pgsql:host=localhost;port=54329;dbname=docket', 'docket', 'docket');
$worker = 'php-' . gethostname() . '-' . getmypid();

while (true) {
    $claim = $pdo->prepare("SELECT id, task, payload, attempts FROM docket.claim(?, ARRAY['emails'], 1, ARRAY['send-email'])");
    $claim->execute([$worker]);
    $job = $claim->fetch(PDO::FETCH_ASSOC);

    if ($job === false) {
        sleep(1);

        continue;
    }

    try {
        $result = sendEmail(json_decode($job['payload'], true));
        $pdo->prepare('SELECT docket.complete(?, ?, ?, ?)')
            ->execute([$job['id'], $worker, $job['attempts'], json_encode($result)]);
    } catch (Throwable $e) {
        $pdo->prepare('SELECT docket.fail(?, ?, ?, ?)')
            ->execute([$job['id'], $worker, $job['attempts'], $e->getMessage()]);
    }
}
```

Run `docket.rescue_expired()` periodically if no Node worker runs maintenance for the schema.

### Dashboard

```bash
docket dashboard
```

or the `dashboard` service in [compose.yaml](compose.yaml). It shows job counts per queue and state, jobs finished in
the last hour, a filterable job list, job details with every failed attempt and its stack trace, cron schedules and
running workers. It can retry dead and cancelled jobs (one or all matching a filter), run a scheduled job now, cancel
a waiting job, delete a finished job and enable or disable a schedule.

The dashboard does not migrate the schema; it refuses to start when the schema version does not match. It can also be
mounted in your own Fastify setup with `createDashboard({ docket, auth, readOnly, allowedHosts })`; `allowedHosts`
then replaces the default list (`localhost`, `*.localhost`, `127.0.0.1`, `[::1]`).

### Command line

```text
docket migrate                    Create or upgrade the schema
docket dashboard                  Start the dashboard (--host, --port)
docket enqueue <task> [payload]   Add a job (--queue, --delay, --run-at, --priority, --max-attempts,
                                  --backoff-base, --backoff-max, --timeout, --unique-key)
docket stats                      Print job counts per queue
```

### How it works

- One `jobs` table with the states `available`, `running`, `completed`, `dead` and `cancelled`. A scheduled job or a
  job waiting for its retry is `available` with `run_at` in the future; the dashboard shows those as *scheduled* and
  *retrying*.
- A worker claims jobs with `UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED)`, sets a lease
  (`now() + timeout`) and increments the attempt counter.
- An insert or retry of a job that is ready fires `pg_notify('<schema>', '<queue>')`; workers listening on that
  queue claim immediately. Notifications are only a shortcut: polling still finds everything.
- Maintenance runs in one worker at a time (advisory lock): it moves jobs with expired leases back to the queue as a
  failed attempt and deletes old finished jobs in batches.
- Cron schedules are rows in `schedules`; the worker that locks a due row enqueues the job with a unique key derived
  from the tick and moves `next_run_at` forward in the same transaction. Missed ticks are not replayed; only one job
  is created when the schedule is late.
- Migrations are numbered SQL files applied under an advisory lock, so starting several workers at once is safe.

`NOTIFY` serializes commits under heavy write load. If that becomes a problem, call `docket.setNotifications(false)`
and rely on polling.

## Configuration

The library takes its settings as options (see [Using the library](#using-the-library)). The command line and the
dashboard read environment variables:

| Environment variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | – | PostgreSQL connection string (`postgres://user:password@host:5432/database`); without it the standard `PGHOST`, `PGUSER`, … variables apply |
| `DOCKET_SCHEMA` | `docket` | Schema with the Docket tables and functions |
| `DOCKET_LISTEN_HOST` | `0.0.0.0` in the image, `127.0.0.1` without Docker | Address the dashboard listens on |
| `DOCKET_PORT` | `4600` | Port the dashboard listens on |
| `DOCKET_ALLOWED_HOSTS` | – | Comma-separated host names (or `*.example.com` patterns) under which the dashboard may be opened, besides `localhost`, `*.localhost`, `127.0.0.1` and `[::1]` |
| `DOCKET_DASHBOARD_USER`, `DOCKET_DASHBOARD_PASSWORD` | – | Enable HTTP Basic auth; the password needs at least 12 characters |
| `DOCKET_DASHBOARD_READ_ONLY` | `0` | `1` or `true` disables all actions |
| `DOCKET_DASHBOARD_PORT` (compose) | `4600` | Dashboard port published on `127.0.0.1` by `compose.yaml` |
| `DOCKET_DB_PORT` (compose) | `54329` | PostgreSQL port published on `127.0.0.1` by `compose.yaml` |
| `DOCKET_POSTGRES` (compose) | `17` | PostgreSQL major version of the compose database |

A value that is not valid (a port that is not a number, a read-only flag other than `0`, `1`, `true` or `false`, a
user without a password, a host name with a scheme or a port) stops the command with an error that names the
variable instead of being ignored. `--host` and `--port` of `docket dashboard` override the variables.

## Running on a server

Run the dashboard next to your application with the published image (amd64 and arm64), with a password and the host
name it is reached under:

```bash
docker run --rm -e DATABASE_URL='postgres://app:…@db.internal:5432/app' ghcr.io/tommasv/docket:0.1 docket migrate

docker run -d --name docket --restart unless-stopped \
    -e DATABASE_URL='postgres://app:…@db.internal:5432/app' \
    -e DOCKET_DASHBOARD_USER=ops \
    -e DOCKET_DASHBOARD_PASSWORD='a-long-random-password' \
    -e DOCKET_ALLOWED_HOSTS=jobs.example.com \
    -p 127.0.0.1:4600:4600 \
    ghcr.io/tommasv/docket:0.1
```

- Put HTTPS in front of it (any reverse proxy that passes the `Host` header) and publish the port only on
  `127.0.0.1` or a private network, so the password never travels in clear text.
- Run the migrations once per deploy, with `docket migrate` as above or `await docket.migrate()` when your application
  starts. Migrations take an advisory lock, so several processes starting at once are safe. The dashboard only checks
  that the schema version matches.
- `DOCKET_DASHBOARD_READ_ONLY=1` gives people who should only look a dashboard without actions.
- The image runs as the unprivileged `node` user (uid 1000) and has a health check on `/api/health`. It stores
  nothing itself; everything lives in PostgreSQL.
- The dashboard needs to read and write the Docket schema, nothing else. Workers run in your application with the
  library, not in this image.

## Running without Docker

Install the package with Node 24 (see [Using the library](#using-the-library)) and use the `docket` command it
brings:

```bash
export DATABASE_URL=postgres://docket:docket@localhost:5432/docket
npx docket migrate
npx docket dashboard
```

Without Docker the dashboard listens on `127.0.0.1:4600` only. Set `DOCKET_LISTEN_HOST=0.0.0.0` to reach it from other
machines, and then only with a password and `DOCKET_ALLOWED_HOSTS` (see [Running on a server](#running-on-a-server)).

`docker build --target package --output type=local,dest=release .` builds the same `docket-0.1.0.tgz` from the
source into `release/`.

## Security

- The compose file publishes every port on `127.0.0.1` only, and without Docker the dashboard listens on `127.0.0.1`.
  Expose the dashboard to a network only with a password behind HTTPS.
- Requests with an unknown `Host` (protection against DNS rebinding) or a foreign `Origin` are rejected, except
  `/api/health`. Every action (`POST`, `DELETE`) needs the `X-Docket-Request: 1` header, which a page on another site
  cannot send without a CORS preflight that the dashboard never allows.
- The password is compared in constant time. There is no lockout after wrong passwords, so use a long random one or
  let the reverse proxy limit requests.
- Responses forbid framing (`X-Frame-Options: DENY`, `frame-ancestors 'none'`) and load scripts only from the
  dashboard itself.
- Everyone who can open the dashboard sees job payloads, results and error messages. Keep secrets out of payloads
  and pass an id instead.
- The schema name is checked against `[a-z_][a-z0-9_]*`, and every value goes to PostgreSQL as a query parameter.

## Supported versions

- PostgreSQL 15 or newer, tested with 15, 16, 17 and 18. No extension is needed.
- Node.js 24 for the library and the command line.
- The image runs on linux/amd64 and linux/arm64.

## Alternatives

Docket is a small project. Before you pick it, look at:

- [pg-boss](https://github.com/timgit/pg-boss): the mature PostgreSQL queue for Node, with many more features and an
  official dashboard.
- [Graphile Worker](https://github.com/graphile/worker): very fast, jobs can be added from SQL and triggers.
- [River](https://riverqueue.com) (Go), [Oban](https://github.com/oban-bg/oban) (Elixir) and
  [Solid Queue](https://github.com/rails/solid_queue) (Ruby) if you work in those languages.
- [pgmq](https://github.com/pgmq/pgmq): a message queue as a PostgreSQL extension.

Docket aims to be small enough to read in an afternoon and to treat the SQL protocol as a first-class API.

## Development

Everything runs in Docker:

```bash
docker compose --profile dev run --rm dev                    # lint, typecheck, all tests, build
docker compose --profile dev run --rm dev npm audit          # known vulnerabilities in dependencies
DOCKET_POSTGRES=15 docker compose -p docket-pg15 --profile dev run --rm dev   # the same against PostgreSQL 15
docker compose -p docket-pg15 down -v                        # remove that test database again
```

The tests run against a real PostgreSQL (17 unless `DOCKET_POSTGRES` says otherwise), including several worker
processes competing for the same jobs. Each test uses its own schema.

```bash
docker compose --profile dev run --rm --service-ports dev npm run dev:ui
```

starts the Vite dev server for the dashboard on port 5173; it proxies `/api` to the running `dashboard` service.

Stack: TypeScript, Node 24, pg, Fastify, cron-parser; Vue 3 and Vite for the dashboard.

## License

MIT
