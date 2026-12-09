# Docket

A background job queue for Node that needs nothing but the PostgreSQL you already run: no Redis, no RabbitMQ, no
extension, with a dashboard and a SQL protocol for other languages.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/overview-dark.png">
  <img alt="The Docket dashboard: job counts per queue and state for an example shop, and the jobs finished in the last hour" src="docs/images/overview-light.png">
</picture>

Enqueue a job in the same transaction as your own write, so it exists only if the order does, and process it in a
worker:

```ts
import { Docket } from 'docket'

type Tasks = {
    'send-order-confirmation': {
        orderId: number
    }
}

const docket = new Docket<Tasks>({
    connectionString: process.env.DATABASE_URL,
})

await docket.migrate()

await docket.transaction(async (client) => {
    const { rows } = await client.query<{ id: number }>(
        'INSERT INTO orders (email, total) VALUES ($1, $2) RETURNING id',
        ['jane@example.test', 42],
    )

    await docket.enqueue('send-order-confirmation', {
        orderId: rows[0].id,
    }, {
        client,
        queue: 'emails',
    })
})

const worker = docket.worker({
    queues: ['emails'],
    tasks: {
        'send-order-confirmation': async ({ orderId }, { signal }) => {
            await mailer.sendOrderConfirmation(orderId, {
                signal,
            })
        },
    },
})

await worker.start()
```

Try it with the dashboard, a demo worker and PostgreSQL in Docker:

```bash
git clone https://github.com/Tommasv/docket.git && cd docket && docker compose up --build
```

## Contents

- [Quick start](#quick-start)
- [Features](#features)
- [Compared with other queues](#compared-with-other-queues)
- [Project status](#project-status)
- [Documentation](#documentation)
- [Development](#development)
- [Related tools](#related-tools)

## Quick start

```bash
git clone https://github.com/Tommasv/docket.git
cd docket
docker compose up --build
```

This starts PostgreSQL, runs the migrations, starts a demo worker and the dashboard at <http://localhost:4600>.
It needs Docker with Compose and the free ports 4600 and 54329 on `127.0.0.1`
([both can be changed](docs/configuration.md)).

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

A job that fails, waits for its backoff and succeeds on the second attempt:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/demo-dark.gif">
  <img alt="A new generate-invoice job appears in the job list, runs, fails with a timeout, is retried after a two-second backoff and completes; its detail shows the failed attempt and stack trace" src="docs/images/demo-light.gif">
</picture>

## Features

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

### Failed jobs keep their history

Every failed attempt is stored with its message, the worker that ran it and the stack trace. Retry a dead job, or all
dead jobs that match a filter, from the dashboard.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/failed-job-dark.png">
  <img alt="Detail of a dead generate-invoice job: four failed attempts, each with the error message and an expandable stack trace" src="docs/images/failed-job-light.png">
</picture>

### Job list

Filter by queue, task, state, job id or unique key.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/jobs-dark.png">
  <img alt="The job list filtered to the invoices queue, with scheduled, dead and completed jobs and the last error of each" src="docs/images/jobs-light.png">
</picture>

### Cron schedules

Schedules are registered by the worker that knows them and create one job per tick, whichever worker gets there
first. Disable and enable them from the dashboard.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/schedules-dark.png">
  <img alt="Three cron schedules with their cron expression, task, queue, payload and next run" src="docs/images/schedules-light.png">
</picture>

### Workers

Each running worker reports its queues, tasks and how many jobs it runs right now.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/workers-dark.png">
  <img alt="Three workers for emails, invoices and inventory with their queues, tasks and running jobs" src="docs/images/workers-light.png">
</picture>

### A worker in any language

The TypeScript library calls the same SQL functions that any other language can call:

```sql
SELECT * FROM docket.enqueue('send-email', '{"to":"jane@example.test"}', queue => 'emails');
SELECT * FROM docket.claim('php-1', ARRAY['emails'], 5, ARRAY['send-email']);
SELECT docket.complete(123, 'php-1', 1, '{"messageId":"abc"}');
SELECT docket.fail(123, 'php-1', 1, 'SMTP timeout');
```

See [the SQL protocol](docs/sql-protocol.md) for every function and a worker in PHP.

## Compared with other queues

Docket is a young personal project. The other queues below are older and far more widely used; this table is meant
to help you decide, not to sell Docket. Facts about the other projects come from their own
documentation as of December 2026 (sources below the table); corrections are welcome.

| | Docket | [pg-boss](https://github.com/timgit/pg-boss) | [Graphile Worker](https://github.com/graphile/worker) | [BullMQ](https://github.com/taskforcesh/bullmq) | [River](https://github.com/riverqueue/river) |
|---|---|---|---|---|---|
| Storage | PostgreSQL 15+ | PostgreSQL 13+ | PostgreSQL 12+ | Redis 6.2+ (or Valkey, Dragonfly); PostgreSQL 13+ as an optional backend | PostgreSQL (SQLite experimental) |
| PostgreSQL extension needed | No | No | No | Not mentioned | Not mentioned |
| Library | Node 24 (TypeScript) | Node 22.12+ or Bun | Node 22.18+ | Node; SDKs for Python, Elixir, .NET, Go, Rust and PHP (producer only) | Go; also Java, JS/TS, Ruby, Rust, and Python (insert only) |
| Enqueue in your own transaction | Yes | Yes (`db` option) | Yes (`add_job()` in your transaction) | Not documented | Yes (`InsertTx`) |
| Enqueue from plain SQL | Yes, `docket.enqueue()` | Yes, `INSERT` into its job table | Yes, `graphile_worker.add_job()`, also from triggers | No | Yes, `INSERT` into `river_job` |
| Process jobs from another language | Yes, documented SQL functions (`claim`, `complete`, `fail`) | HTTP proxy (`@pg-boss/proxy`); no documented SQL for fetching | No, tasks run in Node | Native SDKs | Official clients in several languages; no documented SQL for working jobs |
| Cron schedules | Yes | Yes (cron and RRULE, catch-up of missed runs) | Yes (crontab, optional backfill) | Yes (cron or fixed interval) | Yes |
| Retries | Exponential backoff with jitter | Exponential backoff with jitter (opt-in) | Exponential backoff | Fixed, exponential or custom backoff | Polynomial backoff with jitter |
| After the last attempt | Dead job with every error and stack trace, retry from the dashboard | Dead-letter queues | Permanently failed job | Failed set | Discarded job (dead-letter queue in River Pro) |
| Dashboard | Included (MIT) | Official `@pg-boss/dashboard` (MIT) | None official | Taskforce.sh (commercial) | River UI (MPL-2.0) |
| Paid edition | No | Announced ("coming soon") | Worker Pro | BullMQ Pro | River Pro |
| License | MIT | MIT | MIT | MIT | MPL-2.0 |
| Latest release (checked 2026-12-09) | 0.1.0 | 12.41.0 | 0.18.1 | 6.7.13 | 0.51.2 |

What Docket does not have, and the others offer in some form:

- No rate limiting, job dependencies or workflows, batching, pub/sub, debouncing or throttling.
- No job progress reports, metrics export or OpenTelemetry.
- Missed cron ticks are not replayed (pg-boss and Graphile Worker can catch up).
- The library is only for Node; other languages use the SQL protocol directly, without a client library.
- Not on the npm registry: you install it from the GitHub release.
- No track record: one maintainer, version 0.x, few users.

Pick Docket if you want a small queue in your existing PostgreSQL that you can read in an afternoon, with a dashboard
in the box and the same queue open to workers in PHP or other languages through plain SQL. Otherwise, pg-boss and
Graphile Worker are the established choices for Node on PostgreSQL, BullMQ if you run Redis anyway, and River if you
work in Go. In other ecosystems look at [Oban](https://github.com/oban-bg/oban) (Elixir),
[Solid Queue](https://github.com/rails/solid_queue) (Ruby) or [pgmq](https://github.com/pgmq/pgmq) (a message queue as
a PostgreSQL extension).

<details>
<summary>Sources</summary>

- pg-boss: [README](https://github.com/timgit/pg-boss#readme), [jobs API](https://pgboss.io/api/jobs),
  [job table](https://pgboss.io/sql/job-table), [proxy](https://pgboss.io/proxy),
  [scheduling](https://pgboss.io/api/scheduling), [queues](https://pgboss.io/api/queues),
  [dashboard](https://pgboss.io/dashboard), [Pro](https://pgboss.io/pro/)
- Graphile Worker: [requirements](https://worker.graphile.org/docs/requirements),
  [add_job in SQL](https://worker.graphile.org/docs/sql-add-job), [docs](https://worker.graphile.org/docs),
  [cron](https://worker.graphile.org/docs/cron), [admin functions](https://worker.graphile.org/docs/admin-functions),
  [Pro](https://worker.graphile.org/docs/pro)
- BullMQ: [docs](https://docs.bullmq.io/), [PostgreSQL backend](https://docs.bullmq.io/guide/postgresql),
  [retrying failing jobs](https://docs.bullmq.io/guide/retrying-failing-jobs),
  [BullMQ Pro](https://docs.bullmq.io/bullmq-pro/introduction)
- River: [README](https://github.com/riverqueue/river#readme), [docs](https://riverqueue.com/docs),
  [inserting from SQL](https://riverqueue.com/docs/sql), [job retries](https://riverqueue.com/docs/job-retries),
  [River UI](https://github.com/riverqueue/riverui), [Pro](https://riverqueue.com/pro)
- Release versions from each project's GitHub releases.

</details>

## Project status

Docket is a personal project. I fix mainly what I use myself, but bug reports and questions in
[issues](https://github.com/Tommasv/docket/issues) are welcome. Until 1.0, a new 0.x version may change the API, the
SQL protocol or the schema; the [changelog](CHANGELOG.md) lists what changed.

Docket is written with the help of AI and covered by tests that run against a real PostgreSQL, including several
worker processes competing for the same jobs.

## Documentation

- [Using the library](docs/library.md): enqueueing, transactions, workers, all options
- [SQL protocol](docs/sql-protocol.md): every function, and a worker in PHP
- [Dashboard and command line](docs/dashboard.md)
- [Configuration](docs/configuration.md): environment variables
- [Running on a server](docs/deployment.md): the Docker image, running without Docker, security, supported versions
- [How it works](docs/how-it-works.md): claiming, notifications, leases, schedules, migrations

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

## Related tools

Other small tools for local development by the same author:

- [Hayloft](https://github.com/Tommasv/hayloft): S3-compatible object storage for local development and tests, with a
  file browser and a live request log.
- [Postroom](https://github.com/Tommasv/postroom): a local inbox for development: catches email, SMS and push, and
  checks how each email renders in Outlook, Gmail and Apple Mail. A MailHog alternative.
- [Strata](https://github.com/Tommasv/strata): a local database studio with one-click database states and a rule-based
  query advisor.
- [Source Cascade](https://github.com/Tommasv/source-cascade): query several unreliable sources in order, fall back on
  outages and keep the provenance of every answer.

## License

[MIT](LICENSE)
