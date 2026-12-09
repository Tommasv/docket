# Changelog

## Unreleased

### Documentation

- README with screenshots of the dashboard in light and dark mode, an animation of a retried job, a comparison with
  pg-boss, Graphile Worker, BullMQ and River, and the project status.
- Reference sections moved from the README to `docs/`.

## 0.1.0 – 2026-12-06

First release.

### Queue

- Background jobs stored in PostgreSQL only: no Redis, no RabbitMQ, no extension.
- Retries with exponential backoff and jitter, dead jobs with the full error history, `PermanentError` for failures
  that should not be retried.
- Delayed jobs, priorities, named queues, unique jobs and timeouts that abort the handler through an `AbortSignal`.
- Cron schedules with time zones that create exactly one job per tick across any number of workers.
- Rescue of jobs from crashed workers, graceful shutdown that releases unfinished jobs, cleanup of old finished jobs.
- Jobs claimed with `FOR UPDATE SKIP LOCKED`, workers woken through `LISTEN/NOTIFY` with polling as a fallback.
- Enqueueing inside your own transaction.

### SQL protocol

- Enqueue, claim, complete, fail, retry, cancel and rescue are SQL functions, so producers and workers in any language
  can share a queue with the TypeScript library.

### Dashboard and command line

- Dashboard with queues, throughput, a filterable job list, job details with every failed attempt, schedules and
  running workers; retry, cancel, run now, delete and enable or disable schedules; read-only mode.
- Works on desktop, tablet and phone, in light and dark mode.
- `docket migrate`, `docket dashboard`, `docket enqueue` and `docket stats`.

### Running

- Docker image for amd64 and arm64 that runs as an unprivileged user and has a health check.
- Installable package (`docket-0.1.0.tgz`) for Node 24 with the library, the command line and the dashboard.
- Without Docker the dashboard listens on `127.0.0.1`. On a server: HTTP Basic auth, allowed host names, refused
  foreign origins, a required header on every action, and environment variables that stop the dashboard with an
  error when they are invalid.
- Tested with PostgreSQL 15, 16, 17 and 18.
