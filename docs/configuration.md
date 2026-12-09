# Configuration

[← README](../README.md)

The library takes its settings as options (see [Using the library](library.md)). The command line and the dashboard
read environment variables:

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
