# How it works

[← README](../README.md)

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
