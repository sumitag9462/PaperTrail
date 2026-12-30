# Testing

## Core Reviewer Command

```sh
npm test
```

Runs split TypeScript typechecking (`server`, `web`, `root`) followed by seven `node:test` suites executed through `tsx` against disposable temporary SQLite databases (never modifying `prisma/papertrail.db` or `orders.json`, and requiring no Redis).

## Suite Breakdown

| File | Scope |
| --- | --- |
| `tests/rules.test.ts` | Fixture invariants, strict calendar dates, working-day math, risk precedence, full 6×3 state machine, `PT-1009`, `parseChange`, `customerView` |
| `tests/priority.test.ts` | `effectiveDeadline`, deterministic original ranking, weekend wording, synthetic 40-order invariants |
| `tests/config.test.ts` | Env defaults, overrides, invalid `APP_TODAY`, port collisions, production loopback guard, `.env.example` alignment |
| `tests/rate-limit.test.ts` | In-memory fixed-window limiter, independent clients, expiry, fractional round-up, non-extending `Retry-After` |
| `tests/redis-rate-limit.test.ts` | Redis config validation and secret-free errors, key hashing, pure-memory selection, optional fallback/recovery, required fail-closed (disconnect, malformed reply, timeout no-replay, reconnect recovery), shared limiter across `:3000` & `:3001`, zero DB lookups after `429`, `503` on `/api/status` & `/api/ready` |
| `tests/db.test.ts` | Prisma migrations (incl. forward migration `20261230120000_date_format_checks` upgrade & bad-date rollback), idempotent non-destructive seeding, SQLite `CHECK`/FK/UNIQUE/date constraints, multi-client OCC races, trigger rollback, full 8-step lifecycle, `db-reset.ts` guards |
| `tests/api.test.ts` | Health/readiness (`503` outage), security headers, narrow CORS, log redaction, filters/search (incl. length `0/1/79/80/81`, Unicode, punctuation, control-char `400`), all 7 shared `ORDER_SORT_FIELDS` (`asc`/`desc`), pagination, static `/api/orders/priorities`, 25-writer same-order & 6-writer distinct bursts, rollback, `415`/`400`/`413`/`429`, customer listener isolation |

## Optional Extended Checks

```sh
npm run format:check   # Prettier formatting check
npm run lint           # ESLint + shared/src import boundary check
npm run build          # Typecheck + Vite production build into dist/
npm run test:redis     # Optional real Redis integration (12 scenarios, isolated prefix)
npm run test:e2e       # Standalone Playwright Chromium E2E suite
```

If Chromium is not yet installed, run `npx playwright install chromium` once before `npm run test:e2e`. `npm run test:redis` connects to `REDIS_TEST_URL` or spawns an ephemeral local `redis-server`, cleaning only its UUID prefix (never `FLUSHALL`/`FLUSHDB`).

## Coverage Command (Optional)

```sh
./node_modules/.bin/tsx --test --experimental-test-coverage tests/rules.test.ts tests/priority.test.ts tests/config.test.ts tests/rate-limit.test.ts tests/redis-rate-limit.test.ts tests/db.test.ts tests/api.test.ts
```

Latest verified backend/domain V8 coverage (2026-12-30, Node `v26.13.1`, `39/39` pass): `93.95%` lines, `89.79%` branches, `97.42%` functions across `server/`, `shared/`, `orders.json`, and `scripts/db-reset.ts`. React components under `src/` are exercised via `npm run test:e2e` (11 flows, incl. deferred-promise refresh coordination, 80-char search cap, single clear control, and `200 OK` non-JSON guard) and are not part of that Node V8 coverage report.

## Database Reset (Development Only)

```sh
npm run db:reset -- --confirm-dev-reset
```

Refuses to run when `NODE_ENV=production`, without the confirmation flag, or for paths outside `prisma/`.
