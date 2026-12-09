# SQL protocol

[← README](../README.md)

Everything lives in one schema (`docket` by default; the `schema` option of the library or `DOCKET_SCHEMA` for the
command line and the dashboard change it). The TypeScript library calls the same functions, so the SQL protocol is the
real one, not an afterthought.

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

`enqueue` returns `job_id` and `created` (`false` when a waiting or running job with the same unique key was returned
instead). `complete` and `fail` only touch a job that is still running under the same worker and attempt, so a late
answer from a worker whose lease already expired is ignored.

## A worker in PHP

A minimal PHP worker with PDO (it needs the `pdo_pgsql` extension; `sendEmail()` stands for your own code). It
connects to the database of the [quick start](../README.md#quick-start):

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
