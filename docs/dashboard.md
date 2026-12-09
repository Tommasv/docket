# Dashboard and command line

[← README](../README.md)

## Dashboard

```bash
docket dashboard
```

or the `dashboard` service in [compose.yaml](../compose.yaml). It shows job counts per queue and state, jobs finished
in the last hour, a filterable job list, job details with every failed attempt and its stack trace, cron schedules and
running workers. It can retry dead and cancelled jobs (one or all matching a filter), run a scheduled job now, cancel
a waiting job, delete a finished job and enable or disable a schedule. It follows the light or dark mode of the
system and works on desktop, tablet and phone.

The dashboard does not migrate the schema; it refuses to start when the schema version does not match. It can also be
mounted in your own Fastify setup with `createDashboard({ docket, auth, readOnly, allowedHosts })`; `allowedHosts`
then replaces the default list (`localhost`, `*.localhost`, `127.0.0.1`, `[::1]`).

See [Configuration](configuration.md) for its environment variables and [Running on a server](deployment.md) for
passwords and host names.

## Command line

```text
docket migrate                    Create or upgrade the schema
docket dashboard                  Start the dashboard (--host, --port)
docket enqueue <task> [payload]   Add a job (--queue, --delay, --run-at, --priority, --max-attempts,
                                  --backoff-base, --backoff-max, --timeout, --unique-key)
docket stats                      Print job counts per queue
```
