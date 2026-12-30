# Deployment, Hosting Comparison, and Operational Recovery

PaperTrail is designed first as a **local trusted evaluation app** (`127.0.0.1:3000` staff desk, `127.0.0.1:3001/track` customer portal). Public hosting is **optional** for the Globeia assessment.

> **Security gate:** Do **not** expose the unauthenticated staff listener (`PORT=3000`) to the public internet. Before hosting publicly, add real staff authentication/RBAC (or place the staff listener behind a private VPN/access proxy), terminate TLS/HTTPS, and enable the optional Redis rate limiter (`REDIS_URL` and `REDIS_REQUIRED=true`) when running multiple replicas.

## Hosting Options Verified (2026)

| Provider | Persistent Storage for SQLite | Free / Low-Cost Notes | Fit for PaperTrail |
| --- | --- | --- | --- |
| **Render** | Paid Persistent Disk only (`$0.25/GB/mo` + Starter compute `~$7/mo`); **no persistent disk on free tier** | Free web services spin down after 15 min idle and reset ephemeral filesystem on restart. Free Postgres (1 GB) expires 30 days after creation. | Good paid single-instance option (`~$7.25/mo`) with mounted disk at `/var/data/papertrail.db`. |
| **Fly.io** | Persistent Volumes (`$0.15/GB/mo`; snapshots `$0.08/GB/mo`, first 10 GB free) | Free plan includes `$5/mo` usage credit once a credit card is added; volumes capped (typically up to 5 GB on free plan). | Strong low-cost single-machine option if attaching a volume and adding auth. |
| **Railway** | Persistent Volumes (`$0.15/GB/mo`) | Free plan includes `$5/mo` credit and up to `0.5 GB` volume storage (1 project, up to 3 services); Hobby `$5/mo` includes `$5` credit (up to `5 GB` volume). | Simplest low-cost trial for a single-instance SQLite container. |

*Note: Provider plans and pricing change frequently — re-check official pricing pages before provisioning.*

**Why SQLite requires a single instance with a persistent disk:** Serverless platforms and ephemeral containers lose local `.db` files on redeploy/sleep, and running two independent replicas against separate SQLite files causes split-brain data. Beyond low-thousands of orders or single-instance scale, migrate to **managed PostgreSQL** with SQL-side filtering/pagination and Redis-backed rate limiting.

## Environment Variables (`server/config.ts`)

See [.env.example](../.env.example). All variables are optional for local loopback evaluation:

| Variable | Default | Purpose / Production Note |
| --- | --- | --- |
| `NODE_ENV` | `development` | `development`, `test`, or `production`. Production mode refuses non-loopback `HOST` without explicit override. |
| `HOST` | `127.0.0.1` | Bind interface. Keep loopback locally; use reverse proxy/private network in prod. |
| `PORT` | `3000` | Staff operations listener (never expose unauthenticated publicly). |
| `CUSTOMER_PORT` | `3001` | Customer-only tracking listener (`POST /api/status` only; no staff APIs). |
| `APP_TODAY` | `2027-01-11` | Central simulated ISO business date (`YYYY-MM-DD`). |
| `DATABASE_URL` | `file:./prisma/papertrail.db` | SQLite `file:` URL resolved relative to repo root (`server/config.ts`). Point to mounted persistent volume in prod (e.g. `file:/var/data/papertrail.db`). |
| `LOG_LEVEL` | `info` (`silent` in `test`) | `debug \| info \| warn \| error \| silent`. Logs omit emails, queries, bodies, and hold reasons. |
| `WEB_ORIGIN` | *(unset)* | Optional explicit CORS origin (wildcard `*` rejected). |
| `CUSTOMER_RATE_LIMIT` | `30` | Max `POST /api/status` requests per IP per window (shared across `:3000` and `:3001`). |
| `CUSTOMER_RATE_WINDOW_MS` | `60000` | Rate-limit window in milliseconds (`1000–3600000`). |
| `REDIS_URL` | *(unset)* | Optional `redis://` or `rediss://` URL for shared distributed customer rate limiting. |
| `REDIS_KEY_PREFIX` | `papertrail:local` | Key namespace prefix isolating environments (`1–64` safe chars). |
| `REDIS_REQUIRED` | `false` | `false` falls back to in-memory limits during outages; `true` fails startup if unreachable and returns `503` on outages. |
| `REDIS_CONNECT_TIMEOUT_MS` | `2000` | Bounded Redis initial connect and close timeout (`100–30000`). |
| `REDIS_COMMAND_TIMEOUT_MS` | `500` | Bounded Redis `EVAL` timeout (`50–10000`). |
| `ALLOW_UNAUTHENTICATED_STAFF` | *(false)* | Explicit escape hatch for non-loopback `NODE_ENV=production` **only** behind an external auth proxy/VPN. |

## Production Build & Startup (Local / Single VM)

```sh
npm ci
npm run build
NODE_ENV=production HOST=127.0.0.1 PORT=3000 CUSTOMER_PORT=3001 tsx server/main.ts
```

Health checks: `GET /api/health` (liveness, `200`) and `GET /api/ready` (DB ping, plus required Redis health when `REDIS_REQUIRED=true`, returning `200` / `503`). Neither exposes DB paths, Redis credentials, or stack traces.

## SQLite Backup & Restore Procedure

1. **Consistent backup** (works while SQLite is running without copying a half-written journal):
   ```sh
   sqlite3 prisma/papertrail.db "VACUUM INTO '/safe/backup/dir/papertrail-$(date +%F).db';"
   ```
   *(Or via Prisma: `await db.$executeRawUnsafe("VACUUM INTO '/path/backup.db'")` — verified locally against an isolated DB with `12` orders, mutated `PT-1002` + history, and `PT-1003` lookup.)*
2. **Restore into an isolated file first** (never overwrite the live DB directly):
   ```sh
   DATABASE_URL="file:/safe/backup/dir/restore-check.db" npm run db:setup
   ```
   Verify `GET /api/dashboard/summary` counts (`12` orders), a mutated order's `/history`, and `POST /api/status` for `PT-1003` + `mei.tanaka@example.com`.
3. **Cutover & recovery from failed migration:** Stop the server (`SIGTERM`), archive the previous DB file + sidecars (`-wal`, `-shm`, `-journal`), swap in the verified backup, confirm `prisma migrate status`, and restart.

## Operational Recovery Runbook

| Scenario | Action |
| --- | --- |
| Startup fails with `ConfigError` | Fix the named env var (invalid port, collision, bad `APP_TODAY`, wildcard `WEB_ORIGIN`, or non-loopback prod `HOST`). |
| `/api/ready` returns `503` | Check disk mount permissions, disk space, and `DATABASE_URL` file path; confirm no zombie process holds SQLite locks. |
| Migration fails on boot | Do not run `db:reset` in prod. Restore last `VACUUM INTO` backup to a new path, inspect `prisma/migrations/`, and roll back to the previous release commit. |
| Accidental demo data edits (dev only) | Run `npm run db:reset -- --confirm-dev-reset` (guarded against `NODE_ENV=production` and paths outside `prisma/`). |
| Roll back application release | Deploy previous Git commit/tag, run `npm ci && npm run build`, restart. |

## Notes on Public Hosting

- Optional public hosting provisioning requires a provider account, billing approval (for persistent SQLite disk or managed PostgreSQL), staff auth/RBAC, and TLS/HTTPS termination first.
