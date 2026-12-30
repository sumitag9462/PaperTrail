# Architecture

PaperTrail is a single-package TypeScript modular monolith using React 18 + Vite 6 on the frontend, Express 5 on the backend, a pure shared business-rules engine (`shared/rules.ts`), and Prisma 6 + SQLite for persistence.

## Request & Trust Boundaries

```mermaid
flowchart LR
  OpsUser["Operations User (127.0.0.1:3000)"] --> UI["React SPA (src/)"]
  CustUser["Customer (127.0.0.1:3001/track)"] --> CustUI["Customer View (src/Customer.tsx)"]

  UI --> StaffAPI["Express Staff Listener (:3000)"]
  CustUI --> CustAPI["Express Customer Listener (:3001)"]

  StaffAPI --> Orders["server/orders.ts (queries + serialized OCC tx)"]
  CustAPI --> Limiter["RateLimiter (memory or optional Redis)"]
  StaffAPI -.-> Limiter
  CustAPI --> Lookup["findCustomerOrder (explicit 3-col select)"]

  Limiter -.-> Redis["Redis (optional, ephemeral counters)"]
  Orders --> Rules["shared/rules.ts (pure domain engine)"]
  Lookup --> Rules

  Orders --> Prisma["Prisma 6 Client"]
  Lookup --> Prisma
  Prisma --> DB["SQLite (Order + Change)"]
```

- **Staff listener (`PORT=3000`):** Local trusted evaluation surface (`HOST=127.0.0.1`). Typed staff names are audit attribution only, not authentication. `loadConfig()` fails closed if `NODE_ENV=production` attempts to bind off-loopback without explicit override.
- **Customer listener (`CUSTOMER_PORT=3001`):** Mounts only `/api/health`, `/api/ready`, `POST /api/status` (rate-limited, JSON `<= 8kb`), and static SPA assets. Zero `/api/orders*` or `/api/dashboard/*` routes exist on this listener.
- **Pure domain boundary:** ESLint (`no-restricted-imports`) and split TypeScript configs (`tsconfig.server.json`, `tsconfig.web.json`) prevent `shared/rules.ts` from importing Node/Prisma/DOM and prevent `src/` from importing `server/` or `@prisma/client`.
- **Rate-limiting boundary:** `server/main.ts` constructs one `RateLimiter` (`server/rate-limit.ts` / `server/redis-rate-limit.ts`) and shares it across both listeners. When `REDIS_URL` is unset, zero Redis code connects and requests use the in-memory fixed-window limiter. When configured, `FIXED_WINDOW_LUA` enforces atomic per-window increments under hashed keys (`${prefix}:customer-lookup:v1:<sha256_32hex>`), with `redis_client` never logging URLs or credentials. Optional mode degrades once to an in-memory fallback and recovers automatically on reconnect; `REDIS_REQUIRED=true` fails startup when unreachable, returns `503` on `/api/status` and `/api/ready` during outages, and clears disconnect outages automatically on Redis `ready`.

## Data Model (`prisma/schema.prisma`)

- **`Order`:** Keyed by `reference`. Stores `customerName`, normalized `email` (intentionally not unique so `PT-1007` and `PT-1008` remain distinct), `service`, ISO business dates (`receivedOn`, `stageSince`, optional `neededBy`), `stage` (indexed), `heldFrom`, nullable `holdReason` (preserving legacy `PT-1009`), and `version` (`@default(0)`).
- **`Change`:** Append-only audit table with FK `ON DELETE RESTRICT`, `action`, `before`, `after`, optional `reason`, `actor`, `orderVersion`, real UTC `at`, and simulated ISO `workDate`. Enforces `@@unique([reference, orderVersion])`.
- Committed migration (`prisma/migrations/20261229183445_init/migration.sql`) includes SQLite `CHECK` constraints for non-blank strings, valid enums, hold-state consistency, and version bounds.

## Concurrency & Error Handling

1. `executeOrderAction()` (`server/orders.ts`) serializes in-process writes per `PrismaClient` via a `WeakMap` promise queue so concurrent requests do not trigger SQLite `DEFERRED` lock-upgrade deadlocks.
2. Inside `db.$transaction()`, it loads the current order, checks `order.version === change.version`, computes the next state via `transition()` (`shared/rules.ts`), performs a conditional `updateMany({ where: { reference, version } })`, and inserts one `Change` row atomically.
3. A failed audit insert rolls back the stage and version update. Stale versions return HTTP `409 VERSION_CONFLICT`. Cross-process SQLite lock/timeout contention (`P2034`, `P1008`, or contention-specific `P2028` messages) maps to `503 DATABASE_BUSY`.
4. **Limitation:** The in-process mutex protects one Node process only; multi-instance hosting requires PostgreSQL, distributed rate limiting, and staff auth/RBAC.
