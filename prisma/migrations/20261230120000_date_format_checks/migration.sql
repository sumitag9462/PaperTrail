-- Forward migration: enforce canonical YYYY-MM-DD format and basic month/day range
-- constraints on business-date TEXT columns (Order.receivedOn, Order.stageSince,
-- Order.neededBy, Change.workDate) while preserving all existing rows, constraints,
-- foreign keys, indexes, UTC DATETIME columns, and legacy PT-1009 NULL holdReason.
--
-- Exact calendar/leap-year validity (e.g. rejecting 2027-02-29 or 2027-04-31) remains
-- enforced in shared/rules.ts:isValidBusinessDate().
--
-- Back up any persistent SQLite database (e.g. VACUUM INTO) before running migrate deploy.

PRAGMA defer_foreign_keys = ON;

CREATE TABLE "new_Order" (
    "reference" TEXT NOT NULL PRIMARY KEY,
    "customerName" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "receivedOn" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "stageSince" TEXT NOT NULL,
    "neededBy" TEXT,
    "heldFrom" TEXT,
    "holdReason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Order_reference_nonblank" CHECK (length(trim("reference")) > 0),
    CONSTRAINT "Order_customerName_nonblank" CHECK (length(trim("customerName")) > 0),
    CONSTRAINT "Order_email_nonblank" CHECK (length(trim("email")) > 0),
    CONSTRAINT "Order_service_valid" CHECK ("service" IN ('POLICE_CERT', 'APOSTILLE', 'FINGERPRINT')),
    CONSTRAINT "Order_stage_valid" CHECK ("stage" IN ('RECEIVED', 'DOCS_CHECKED', 'SUBMITTED', 'ISSUED', 'DELIVERED', 'ON_HOLD')),
    CONSTRAINT "Order_heldFrom_valid" CHECK ("heldFrom" IS NULL OR "heldFrom" IN ('RECEIVED', 'DOCS_CHECKED', 'SUBMITTED', 'ISSUED')),
    CONSTRAINT "Order_hold_state_consistent" CHECK (
        ("stage" = 'ON_HOLD' AND "heldFrom" IS NOT NULL) OR
        ("stage" <> 'ON_HOLD' AND "heldFrom" IS NULL AND "holdReason" IS NULL)
    ),
    CONSTRAINT "Order_version_nonnegative" CHECK ("version" >= 0),
    CONSTRAINT "Order_receivedOn_iso_date" CHECK (
        "receivedOn" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND
        CAST(substr("receivedOn", 6, 2) AS INTEGER) BETWEEN 1 AND 12 AND
        CAST(substr("receivedOn", 9, 2) AS INTEGER) BETWEEN 1 AND 31
    ),
    CONSTRAINT "Order_stageSince_iso_date" CHECK (
        "stageSince" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND
        CAST(substr("stageSince", 6, 2) AS INTEGER) BETWEEN 1 AND 12 AND
        CAST(substr("stageSince", 9, 2) AS INTEGER) BETWEEN 1 AND 31
    ),
    CONSTRAINT "Order_neededBy_iso_date" CHECK (
        "neededBy" IS NULL OR (
            "neededBy" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND
            CAST(substr("neededBy", 6, 2) AS INTEGER) BETWEEN 1 AND 12 AND
            CAST(substr("neededBy", 9, 2) AS INTEGER) BETWEEN 1 AND 31
        )
    )
);

CREATE TABLE "new_Change" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "reference" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "before" TEXT NOT NULL,
    "after" TEXT NOT NULL,
    "reason" TEXT,
    "actor" TEXT NOT NULL,
    "orderVersion" INTEGER NOT NULL,
    "at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "workDate" TEXT NOT NULL,
    CONSTRAINT "Change_reference_fkey" FOREIGN KEY ("reference") REFERENCES "new_Order" ("reference") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Change_action_valid" CHECK ("action" IN ('advance', 'hold', 'resume')),
    CONSTRAINT "Change_before_valid" CHECK ("before" IN ('RECEIVED', 'DOCS_CHECKED', 'SUBMITTED', 'ISSUED', 'DELIVERED', 'ON_HOLD')),
    CONSTRAINT "Change_after_valid" CHECK ("after" IN ('RECEIVED', 'DOCS_CHECKED', 'SUBMITTED', 'ISSUED', 'DELIVERED', 'ON_HOLD')),
    CONSTRAINT "Change_actor_nonblank" CHECK (length(trim("actor")) > 0),
    CONSTRAINT "Change_orderVersion_positive" CHECK ("orderVersion" >= 1),
    CONSTRAINT "Change_workDate_iso_date" CHECK (
        "workDate" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND
        CAST(substr("workDate", 6, 2) AS INTEGER) BETWEEN 1 AND 12 AND
        CAST(substr("workDate", 9, 2) AS INTEGER) BETWEEN 1 AND 31
    )
);

INSERT INTO "new_Order" (
    "reference", "customerName", "email", "service", "receivedOn", "stage",
    "stageSince", "neededBy", "heldFrom", "holdReason", "version", "createdAt", "updatedAt"
)
SELECT
    "reference", "customerName", "email", "service", "receivedOn", "stage",
    "stageSince", "neededBy", "heldFrom", "holdReason", "version", "createdAt", "updatedAt"
FROM "Order";

INSERT INTO "new_Change" (
    "id", "reference", "action", "before", "after", "reason", "actor", "orderVersion", "at", "workDate"
)
SELECT
    "id", "reference", "action", "before", "after", "reason", "actor", "orderVersion", "at", "workDate"
FROM "Change";

DROP TABLE "Change";
DROP TABLE "Order";

ALTER TABLE "new_Order" RENAME TO "Order";
ALTER TABLE "new_Change" RENAME TO "Change";

CREATE INDEX "Order_stage_idx" ON "Order"("stage");
CREATE INDEX "Change_reference_id_idx" ON "Change"("reference", "id");
CREATE UNIQUE INDEX "Change_reference_orderVersion_key" ON "Change"("reference", "orderVersion");

PRAGMA defer_foreign_keys = OFF;
