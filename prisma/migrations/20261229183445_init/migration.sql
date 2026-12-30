-- CreateTable
CREATE TABLE "Order" (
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
    -- Legacy hold PT-1009 has stage='ON_HOLD', heldFrom='DOCS_CHECKED', holdReason=NULL.
    -- Database enforces valid heldFrom pairing while domain logic requires a reason for new holds.
    CONSTRAINT "Order_hold_state_consistent" CHECK (
        ("stage" = 'ON_HOLD' AND "heldFrom" IS NOT NULL) OR
        ("stage" <> 'ON_HOLD' AND "heldFrom" IS NULL AND "holdReason" IS NULL)
    ),
    CONSTRAINT "Order_version_nonnegative" CHECK ("version" >= 0)
);

-- CreateTable
CREATE TABLE "Change" (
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
    CONSTRAINT "Change_reference_fkey" FOREIGN KEY ("reference") REFERENCES "Order" ("reference") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Change_action_valid" CHECK ("action" IN ('advance', 'hold', 'resume')),
    CONSTRAINT "Change_before_valid" CHECK ("before" IN ('RECEIVED', 'DOCS_CHECKED', 'SUBMITTED', 'ISSUED', 'DELIVERED', 'ON_HOLD')),
    CONSTRAINT "Change_after_valid" CHECK ("after" IN ('RECEIVED', 'DOCS_CHECKED', 'SUBMITTED', 'ISSUED', 'DELIVERED', 'ON_HOLD')),
    CONSTRAINT "Change_actor_nonblank" CHECK (length(trim("actor")) > 0),
    CONSTRAINT "Change_orderVersion_positive" CHECK ("orderVersion" >= 1)
);

-- CreateIndex
CREATE INDEX "Order_stage_idx" ON "Order"("stage");

-- CreateIndex
CREATE INDEX "Change_reference_id_idx" ON "Change"("reference", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Change_reference_orderVersion_key" ON "Change"("reference", "orderVersion");
