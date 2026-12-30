# PaperTrail — Order Management and Customer Tracking

PaperTrail helps a document-processing operations team track official document orders (`POLICE_CERT`, `APOSTILLE`, `FINGERPRINT`) instead of relying on spreadsheets. It flags late and at-risk orders early, enforces valid workflow transitions with audit history, and provides a privacy-safe customer status lookup page.

## Screenshots

| Operations desk | Today's Focus | Customer tracking |
| --- | --- | --- |
| ![Operations dashboard](docs/screenshots/01-operations-dashboard.png) | ![Today's Focus queue](docs/screenshots/03-todays-focus.png) | ![Customer portal](docs/screenshots/04-customer-tracking.png) |

Additional views: [Order details drawer](docs/screenshots/02-order-details.png) and [Mobile customer view](docs/screenshots/05-mobile-experience.png).

## Quick Start (3 Commands)

**Prerequisites:** Node.js `>=22.14.0` (verified on `v26.13.1`, macOS arm64), npm, and internet access for installation. No Docker, paid API keys, or external database required.

```sh
npm ci
npm test
npm start
```

- **Operations desk:** `http://127.0.0.1:3000/`
- **Customer tracking:** `http://127.0.0.1:3001/track` (a preview is also available at `http://127.0.0.1:3000/track`)
- **Default business date:** `2027-01-11` (Monday), configurable via `APP_TODAY` (see [.env.example](.env.example))

`npm start` builds the frontend, applies committed Prisma migrations, and idempotently seeds `prisma/papertrail.db` from [orders.json](orders.json). Subsequent restarts preserve all changes. Tests always use disposable temporary SQLite files.

### Sample customer lookups

- `PT-1003` + `mei.tanaka@example.com` — tests case and whitespace normalization (`Order received`)
- `PT-1004` + `lucas.pereira@example.com` — shows `Temporarily paused` without revealing the internal passport note

## Key Features

- **Operations desk (`/`):** Six interactive summary cards, debounced search (reference/name only, never email), combinable stage/risk/service filters, sorting (`neededBy` nulls last), and pagination metadata.
- **Order lifecycle drawer:** Native modal `<dialog>` with 5-step progress indicator, mandatory actor name (saved per tab in `sessionStorage` after save), one-step advance, hold with mandatory reason, resume to exact saved `heldFrom`, delivery confirmation, unsaved-draft guard, conflict (`409`) recovery, and append-only audit history.
- **Today's Focus:** Global top-10 daily recommendation view independent of active table filters, showing deciding date, basis, factual tie-break note, warnings, and suggested next step.
- **Customer tracking (`/track`):** `POST /api/status` lookup with generic mismatch error (`404`), per-IP rate limiting (`429`), and strict 4-field response allowlist (`reference`, `service`, `status`, `message`).

## Technology Choices

- **TypeScript (`5.8.3`), React (`18.3.1`), Vite (`6.4.6`):** Fast strict-typed SPA with zero router or state-library bloat.
- **Express (`5.1.0`):** Lightweight dual HTTP listeners separating staff operations (`:3000`) from customer lookup (`:3001`).
- **Prisma (`6.19.0`) + SQLite:** Relational schema with committed migrations, `CHECK`/foreign-key/unique constraints, and zero external database setup.
- **Handwritten TypeScript validators** (`shared/rules.ts`, `server/validation.ts`, `server/seed.ts`): Zero extra schema-validation dependency (no Zod).
- **`node:test` + Playwright (`1.56.1`):** Built-in Node runner for core tests plus optional Chromium E2E checks.

## Business Rules and Ambiguous Data Decisions

- **Business date & timezones:** Configured centrally via `APP_TODAY` (default `DEFAULT_TODAY = "2027-01-11"` in [shared/rules.ts](shared/rules.ts)). ISO dates (`YYYY-MM-DD`) use UTC arithmetic to prevent local timezone shifts; `Change.at` records the real UTC timestamp separately from simulated `Change.workDate`.
- **Working days & deadlines:** Mon–Fri, public holidays ignored, receipt day excluded. `POLICE_CERT = 10`, `APOSTILLE = 7`, `FINGERPRINT = 3`. A Saturday receipt (`PT-1006`, `2027-01-02`) starts counting Monday (`due 2027-01-15`). Holds do not extend official service deadlines.
- **Risk classification:** `COMPLETED` (`DELIVERED`) → `LATE` (`due < today`) → `AT_RISK` (`today <= due <= today + 2 working days`, inclusive) → `ON_TRACK`. On `2027-01-11`, the 12 sample orders yield **4 Late, 4 At risk, 3 On track, 1 Delivered** (with **2 On hold** overlapping risk).
- **Email normalization (`PT-1003`):** Raw [orders.json](orders.json) stays untouched (`Mei.Tanaka@Example.com `); both import and lookup trim and lowercase email, and references normalize to uppercase.
- **Potential duplicates (`PT-1007`, `PT-1008`):** Distinct references with matching contact, service, and receipt date are both preserved (no unique constraint on `email`) and flagged as possible duplicates.
- **Legacy hold without reason (`PT-1009`):** Preserved with `holdReason: null` rather than inventing data. Staff see a warning and may resume to `DOCS_CHECKED`. Every new hold requires a non-blank reason (≤ 500 chars).
- **Customer privacy & attribution:** `POST /api/status` returns only `{ reference, service, status, message }` and gives one generic `404` for both wrong email and unknown reference. Typed staff names provide audit attribution only, not authentication.

## How Today's Focus works

Today's Focus recommends up to ten open orders. For each order, it considers the earlier of the service deadline and the customer's requested date. If two orders share the same deadline, the one waiting longer in its current stage comes first. The order reference breaks any remaining ties.

This approach protects service commitments while accounting for individual customer needs. For example, PT-1011 has an official deadline of 22 January, but the customer needs the document by 14 January. Considering both dates brings it forward in the queue.

On-hold orders remain eligible because some require an employee to investigate missing information or follow up with a customer.

One limitation is that an overdue order waiting for an external authority could repeatedly occupy a slot even when the team cannot progress it that day.

Before extending the feature, I would ask the operations lead how they distinguish actionable holds from external blockers and whether they record when each order should next be followed up.

## Architecture and Data Integrity

```mermaid
flowchart LR
  Ops["Ops Desk (:3000)"] --> StaffAPI["Express Staff API"]
  Cust["Customer Portal (:3001/track)"] --> CustAPI["Express Customer API"]
  StaffAPI --> Service["server/orders.ts"]
  CustAPI --> Lookup["findCustomerOrder (allowlist)"]
  Service --> Rules["shared/rules.ts"]
  Lookup --> Rules
  Service --> DB["Prisma 6 + SQLite"]
  Lookup --> DB
```

- **Atomicity & freshness:** `executeOrderAction()` ([server/orders.ts](server/orders.ts)) serializes in-process writes per `PrismaClient`, validates transitions server-side inside `db.$transaction()`, checks the expected `version` predicate (`409` on stale updates), and writes exactly one `Change` row alongside the stage update. A SQLite trigger test in `tests/db.test.ts` and `tests/api.test.ts` verifies rollback when history insertion fails.
- **No staff routes on `:3001`:** The customer listener mounts only `/api/health`, `/api/ready`, `POST /api/status`, and static SPA routes.

## Testing

Core checks run via `npm test` (30 unit, priority, config, DB, and HTTP API tests on isolated temp SQLite files). Optional extended checks:

```sh
npm run format:check
npm run lint
npm run build
npm run test:e2e      # requires Playwright Chromium (npx playwright install chromium)
```

Note: `30/30 passed` is the test pass rate, not a code coverage percentage. Measured backend/domain V8 coverage (excluding `src/` React UI) and detailed commands are documented in [docs/testing.md](docs/testing.md).

## Prisma Learning Focus

Prisma 6 was a **new tool** for me on this project. I used it across `prisma/schema.prisma`, committed SQLite migrations, and `executeOrderAction()` in `server/orders.ts` to model the one-to-many `Order` → `Change` relation, enforce database-level `CHECK` and unique constraints, and run atomic transactions with optimistic concurrency (`version`).

One nuance that stood out while working with Prisma + SQLite was transaction behavior: assuming Prisma automatically handles concurrent SQLite writes and missing DB files led to real issues (`migrate deploy` expecting an existing empty file on disk, and concurrent `DEFERRED` transactions deadlocking during write bursts until writes were serialized per `PrismaClient` inside `server/orders.ts`). Before the interview, I am reviewing the Prisma schema, migration SQL, and transaction flow directly so I can explain and modify them confidently.

## AI Usage, Verification, and Time Spent

- **Tools used:** Codex, Antigravity, and ChatGPT.
- **How AI assisted:** These tools assisted substantially across scaffolding, implementing features, writing automated tests, running local audits and browser checks, fixing confirmed edge cases, and drafting documentation.
- **Verification & ownership:** All code changes are backed by executable local tests (`npm test` `30/30` and `npm run test:e2e` `10` Chromium flows). I am continuing my personal code walkthrough and live-edit review before the interview, and I remain responsible for the submitted work.
- **Concrete mistakes caught during verification:**
  1. An attempted switch to SQLite `WAL` journal mode passed single-client checks but failed concurrent multi-client reads in `tests/db.test.ts` with `SQLITE_IOERR_SHORT_READ (522)` — it was reverted to default `DELETE` mode with per-client write serialization (`withSerializedWrite`) and `busy_timeout = 5000`.
  2. In `src/Details.tsx`, hitting a `409` conflict while in hold mode hid the textarea once the order became `ON_HOLD` or `DELIVERED`, yet closing still triggered a phantom "Discard your unsaved hold reason?" prompt (`F66-001`, fixed with E2E regression flow `7`).
- **Approximate time spent:** Approximately **3 hours so far** (still ongoing — personal walkthrough review, demo video recording, and final submission polish remain).
- **Demonstration video:** Not yet recorded (planned 3–5 min narrated walkthrough following [WALKTHROUGH.md](WALKTHROUGH.md)).

## Known Limitations and Next Steps

This repository is designed for local loopback evaluation (`127.0.0.1`) with fictional data. Before any public production deployment:

- Add real staff authentication and RBAC (typed actor names are not auth) and terminate TLS/HTTPS.
- Replace the in-memory single-process rate limiter with a shared store (e.g. Redis) and move from single-file SQLite to managed PostgreSQL with backups, SQL-side filtering/pagination, and monitoring.
- Plan a tested upgrade path off Prisma `6.19.0` (4 transitive high `npm audit` findings under `@prisma/config` → `deepmerge-ts` / `effect`; automated fix requires breaking major `prisma@8.0.1`).
- Note: Firefox and WebKit/Safari engines and manual screen-reader testing were not run locally; verification covered headless Chromium and `axe-core`.

## Walkthrough and Additional Documentation

- [WALKTHROUGH.md](WALKTHROUGH.md) — 3–5 minute demo outline (`npm run record` creates an automated silent reference capture on a disposable DB; record personal narration separately before submission)
- [docs/architecture.md](docs/architecture.md) — system flow, trust boundaries, schema, and concurrency design
- [docs/testing.md](docs/testing.md) — test suites, optional commands, and coverage instructions
