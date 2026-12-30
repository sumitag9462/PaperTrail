# Testing

## Core Reviewer Command

```sh
npm test
```

Runs split TypeScript typechecking (`server`, `web`, `root`) followed by five `node:test` suites executed through `tsx` against disposable temporary SQLite databases (never modifying `prisma/papertrail.db` or `orders.json`).

## Suite Breakdown

| File | Scope |
| --- | --- |
| `tests/rules.test.ts` | Fixture invariants, strict calendar dates, working-day math, risk precedence, full 6×3 state machine, `PT-1009`, `parseChange`, `customerView` |
| `tests/priority.test.ts` | `effectiveDeadline`, deterministic original ranking, weekend wording, synthetic 40-order invariants |
| `tests/config.test.ts` | Env defaults, overrides, invalid `APP_TODAY`, port collisions, production loopback guard, `.env.example` alignment |
| `tests/db.test.ts` | Prisma migrations, idempotent non-destructive seeding, SQLite `CHECK`/FK/UNIQUE constraints, multi-client OCC races, trigger rollback, full 8-step lifecycle, `db-reset.ts` guards |
| `tests/api.test.ts` | Health/readiness (`503` outage), security headers, narrow CORS, log redaction, filters/search/sort/pagination, static `/api/orders/priorities`, 25-writer same-order (`1×200, 24×409, 0×500`) & 6-writer distinct bursts, rollback, `415`/`400`/`413`/`429`, customer listener isolation |

## Optional Extended Checks

```sh
npm run format:check   # Prettier formatting check
npm run lint           # ESLint + shared/src import boundary check
npm run build          # Typecheck + Vite production build into dist/
npm run test:e2e       # Standalone Playwright Chromium E2E suite
```

If Chromium is not yet installed, run `npx playwright install chromium` once before `npm run test:e2e`.

## Coverage Command (Optional)

```sh
./node_modules/.bin/tsx --test --experimental-test-coverage tests/rules.test.ts tests/priority.test.ts tests/config.test.ts tests/db.test.ts tests/api.test.ts
```

Latest verified backend/domain V8 coverage (2026-12-30, Node `v26.13.1`, `30/30` pass): `96.44%` lines, `88.53%` branches, `96.41%` functions across `server/`, `shared/`, `orders.json`, and `scripts/db-reset.ts`. React components under `src/` are exercised via `npm run test:e2e` (10 flows) and are not part of that Node V8 coverage report.

## Database Reset (Development Only)

```sh
npm run db:reset -- --confirm-dev-reset
```

Refuses to run when `NODE_ENV=production`, without the confirmation flag, or for paths outside `prisma/`.
