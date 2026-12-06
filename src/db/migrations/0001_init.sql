CREATE TYPE job_state AS ENUM ('available', 'running', 'completed', 'dead', 'cancelled');

CREATE TABLE jobs (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    queue        text        NOT NULL DEFAULT 'default',
    task         text        NOT NULL,
    payload      jsonb       NOT NULL DEFAULT '{}',
    state        job_state   NOT NULL DEFAULT 'available',
    priority     smallint    NOT NULL DEFAULT 0,
    run_at       timestamptz NOT NULL DEFAULT now(),
    attempts     integer     NOT NULL DEFAULT 0,
    max_attempts integer     NOT NULL DEFAULT 10 CHECK (max_attempts > 0),
    backoff_base interval    NOT NULL DEFAULT '5 seconds',
    backoff_max  interval    NOT NULL DEFAULT '1 hour',
    timeout      interval    NOT NULL DEFAULT '5 minutes',
    unique_key   text,
    locked_by    text,
    lease_until  timestamptz,
    errors       jsonb       NOT NULL DEFAULT '[]',
    result       jsonb,
    created_at   timestamptz NOT NULL DEFAULT now(),
    started_at   timestamptz,
    finished_at  timestamptz
);

CREATE INDEX jobs_fetch ON jobs (queue, priority DESC, run_at, id) WHERE state = 'available';
CREATE INDEX jobs_lease ON jobs (lease_until) WHERE state = 'running';
CREATE INDEX jobs_finished ON jobs (state, finished_at) WHERE state IN ('completed', 'dead', 'cancelled');
CREATE UNIQUE INDEX jobs_unique ON jobs (queue, unique_key)
    WHERE unique_key IS NOT NULL AND state IN ('available', 'running');

CREATE TABLE schedules (
    name        text PRIMARY KEY,
    cron        text        NOT NULL,
    timezone    text        NOT NULL DEFAULT 'UTC',
    queue       text        NOT NULL DEFAULT 'default',
    task        text        NOT NULL,
    payload     jsonb       NOT NULL DEFAULT '{}',
    options     jsonb       NOT NULL DEFAULT '{}',
    enabled     boolean     NOT NULL DEFAULT true,
    next_run_at timestamptz NOT NULL,
    last_run_at timestamptz
);

CREATE TABLE workers (
    id           text PRIMARY KEY,
    hostname     text        NOT NULL,
    pid          integer     NOT NULL,
    queues       text[]      NOT NULL,
    tasks        text[],
    concurrency  integer     NOT NULL,
    started_at   timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION notify_job() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path FROM CURRENT
AS $$
BEGIN
    IF NEW.state = 'available' AND NEW.run_at <= now() THEN
        PERFORM pg_notify(current_schema(), NEW.queue);
    END IF;

    RETURN NULL;
END
$$;

CREATE TRIGGER jobs_notify
    AFTER INSERT OR UPDATE OF state, run_at ON jobs
    FOR EACH ROW EXECUTE FUNCTION notify_job();

CREATE FUNCTION backoff_delay(attempt integer, base interval, max interval) RETURNS interval
    LANGUAGE sql
    VOLATILE
    SET search_path FROM CURRENT
AS $$
    SELECT least(backoff_delay.max, backoff_delay.base * power(2, least(greatest(backoff_delay.attempt - 1, 0), 30)))
        * (0.75 + random() * 0.5)
$$;

CREATE FUNCTION append_error(errors jsonb, entry jsonb) RETURNS jsonb
    LANGUAGE sql
    IMMUTABLE
    SET search_path FROM CURRENT
AS $$
    SELECT coalesce(jsonb_agg(e ORDER BY i), '[]'::jsonb)
    FROM jsonb_array_elements(append_error.errors || jsonb_build_array(append_error.entry)) WITH ORDINALITY AS t(e, i)
    WHERE i > jsonb_array_length(append_error.errors) + 1 - 20
$$;

CREATE FUNCTION enqueue(
    task text,
    payload jsonb DEFAULT NULL,
    queue text DEFAULT NULL,
    run_at timestamptz DEFAULT NULL,
    delay interval DEFAULT NULL,
    priority integer DEFAULT NULL,
    max_attempts integer DEFAULT NULL,
    backoff_base interval DEFAULT NULL,
    backoff_max interval DEFAULT NULL,
    timeout interval DEFAULT NULL,
    unique_key text DEFAULT NULL
) RETURNS TABLE (job_id bigint, created boolean)
    LANGUAGE plpgsql
    SET search_path FROM CURRENT
AS $$
#variable_conflict use_column
DECLARE
    target_queue text := coalesce(enqueue.queue, 'default');
BEGIN
    LOOP
        INSERT INTO jobs (queue, task, payload, priority, run_at, max_attempts, backoff_base, backoff_max, timeout,
            unique_key)
        VALUES (
            target_queue,
            enqueue.task,
            coalesce(enqueue.payload, '{}'),
            coalesce(enqueue.priority, 0),
            coalesce(enqueue.run_at, now() + coalesce(enqueue.delay, '0 seconds')),
            coalesce(enqueue.max_attempts, 10),
            coalesce(enqueue.backoff_base, '5 seconds'),
            coalesce(enqueue.backoff_max, '1 hour'),
            coalesce(enqueue.timeout, '5 minutes'),
            enqueue.unique_key
        )
        ON CONFLICT (queue, unique_key) WHERE unique_key IS NOT NULL AND state IN ('available', 'running')
            DO NOTHING
        RETURNING jobs.id INTO job_id;

        IF job_id IS NOT NULL THEN
            created := true;
            RETURN NEXT;

            RETURN;
        END IF;

        SELECT jobs.id INTO job_id
        FROM jobs
        WHERE queue = target_queue AND unique_key = enqueue.unique_key AND state IN ('available', 'running');

        IF job_id IS NOT NULL THEN
            created := false;
            RETURN NEXT;

            RETURN;
        END IF;
    END LOOP;
END
$$;

CREATE FUNCTION claim(worker text, queues text[], max_jobs integer DEFAULT 1, tasks text[] DEFAULT NULL)
    RETURNS SETOF jobs
    LANGUAGE sql
    SET search_path FROM CURRENT
AS $$
    WITH next AS (
        SELECT id
        FROM jobs
        WHERE state = 'available'
            AND queue = ANY (claim.queues)
            AND run_at <= now()
            AND (claim.tasks IS NULL OR task = ANY (claim.tasks))
        ORDER BY priority DESC, run_at, id
        LIMIT claim.max_jobs
        FOR UPDATE SKIP LOCKED
    )
    UPDATE jobs j
    SET state = 'running',
        attempts = j.attempts + 1,
        locked_by = claim.worker,
        started_at = now(),
        finished_at = NULL,
        lease_until = now() + j.timeout
    FROM next
    WHERE j.id = next.id
    RETURNING j.*
$$;

CREATE FUNCTION complete(job_id bigint, worker text, attempt integer, result jsonb DEFAULT NULL) RETURNS boolean
    LANGUAGE sql
    SET search_path FROM CURRENT
AS $$
    WITH updated AS (
        UPDATE jobs
        SET state = 'completed',
            result = complete.result,
            finished_at = now(),
            lease_until = NULL
        WHERE id = complete.job_id
            AND state = 'running'
            AND locked_by = complete.worker
            AND attempts = complete.attempt
        RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM updated)
$$;

CREATE FUNCTION fail(
    job_id bigint,
    worker text,
    attempt integer,
    error text,
    permanent boolean DEFAULT false,
    stack text DEFAULT NULL
) RETURNS job_state
    LANGUAGE sql
    SET search_path FROM CURRENT
AS $$
    UPDATE jobs
    SET errors = append_error(errors, jsonb_build_object(
            'attempt', attempts,
            'at', now(),
            'message', fail.error,
            'stack', fail.stack,
            'worker', fail.worker
        )),
        state = CASE WHEN fail.permanent OR attempts >= max_attempts THEN 'dead' ELSE 'available' END::job_state,
        run_at = CASE
            WHEN fail.permanent OR attempts >= max_attempts THEN run_at
            ELSE now() + backoff_delay(attempts, backoff_base, backoff_max)
        END,
        finished_at = CASE WHEN fail.permanent OR attempts >= max_attempts THEN now() END,
        lease_until = NULL
    WHERE id = fail.job_id
        AND state = 'running'
        AND locked_by = fail.worker
        AND attempts = fail.attempt
    RETURNING state
$$;

CREATE FUNCTION release(job_id bigint, worker text, attempt integer) RETURNS boolean
    LANGUAGE sql
    SET search_path FROM CURRENT
AS $$
    WITH updated AS (
        UPDATE jobs
        SET state = 'available',
            attempts = attempts - 1,
            run_at = now(),
            started_at = NULL,
            lease_until = NULL
        WHERE id = release.job_id
            AND state = 'running'
            AND locked_by = release.worker
            AND attempts = release.attempt
        RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM updated)
$$;

CREATE FUNCTION rescue_expired() RETURNS integer
    LANGUAGE sql
    SET search_path FROM CURRENT
AS $$
    WITH updated AS (
        UPDATE jobs
        SET errors = append_error(errors, jsonb_build_object(
                'attempt', attempts,
                'at', now(),
                'message', 'Lease expired: the worker was lost or the job exceeded its timeout',
                'stack', NULL,
                'worker', locked_by
            )),
            state = CASE WHEN attempts >= max_attempts THEN 'dead' ELSE 'available' END::job_state,
            run_at = CASE
                WHEN attempts >= max_attempts THEN run_at
                ELSE now() + backoff_delay(attempts, backoff_base, backoff_max)
            END,
            finished_at = CASE WHEN attempts >= max_attempts THEN now() END,
            lease_until = NULL
        WHERE state = 'running' AND lease_until < now()
        RETURNING 1
    )
    SELECT count(*)::integer FROM updated
$$;

CREATE FUNCTION retry(job_id bigint, reset_attempts boolean DEFAULT false) RETURNS boolean
    LANGUAGE plpgsql
    SET search_path FROM CURRENT
AS $$
#variable_conflict use_column
BEGIN
    UPDATE jobs
    SET state = 'available',
        run_at = now(),
        finished_at = NULL,
        lease_until = NULL,
        attempts = CASE WHEN retry.reset_attempts THEN 0 ELSE attempts END,
        max_attempts = CASE WHEN retry.reset_attempts THEN max_attempts ELSE greatest(max_attempts, attempts + 1) END
    WHERE id = retry.job_id AND state IN ('dead', 'cancelled');

    RETURN FOUND;
EXCEPTION
    WHEN unique_violation THEN
        RAISE EXCEPTION 'Job % cannot be retried: another pending job has the same unique key', retry.job_id
            USING ERRCODE = 'unique_violation';
END
$$;

CREATE FUNCTION cancel(job_id bigint) RETURNS boolean
    LANGUAGE sql
    SET search_path FROM CURRENT
AS $$
    WITH updated AS (
        UPDATE jobs
        SET state = 'cancelled',
            finished_at = now()
        WHERE id = cancel.job_id AND state = 'available'
        RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM updated)
$$;

CREATE FUNCTION run_now(job_id bigint) RETURNS boolean
    LANGUAGE sql
    SET search_path FROM CURRENT
AS $$
    WITH updated AS (
        UPDATE jobs
        SET run_at = now()
        WHERE id = run_now.job_id AND state = 'available' AND run_at > now()
        RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM updated)
$$;

CREATE FUNCTION cleanup(completed_before timestamptz, failed_before timestamptz, batch_size integer DEFAULT 1000)
    RETURNS integer
    LANGUAGE sql
    SET search_path FROM CURRENT
AS $$
    WITH doomed AS (
        (
            SELECT id FROM jobs
            WHERE state = 'completed' AND finished_at < cleanup.completed_before
            LIMIT cleanup.batch_size
        )
        UNION ALL
        (
            SELECT id FROM jobs
            WHERE state IN ('dead', 'cancelled') AND finished_at < cleanup.failed_before
            LIMIT cleanup.batch_size
        )
    ),
    deleted AS (
        DELETE FROM jobs WHERE id IN (SELECT id FROM doomed) RETURNING 1
    )
    SELECT count(*)::integer FROM deleted
$$;
