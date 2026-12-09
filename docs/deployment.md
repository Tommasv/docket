# Running on a server

[← README](../README.md)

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

Install the package with Node 24 (see [Using the library](library.md)) and use the `docket` command it brings:

```bash
export DATABASE_URL=postgres://docket:docket@localhost:5432/docket
npx docket migrate
npx docket dashboard
```

Without Docker the dashboard listens on `127.0.0.1:4600` only. Set `DOCKET_LISTEN_HOST=0.0.0.0` to reach it from other
machines, and then only with a password and `DOCKET_ALLOWED_HOSTS` (see above).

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
