BEGIN;

SET LOCAL lock_timeout = '5s';

LOCK TABLE "ServiceRequest", "ServiceOffer" IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "ServiceRequest" r
    LEFT JOIN (
      SELECT "requestId", count(*) AS accepted_count
      FROM "ServiceOffer"
      WHERE "status" = 'ACCEPTED'
      GROUP BY "requestId"
    ) history ON history."requestId" = r."id"
    WHERE (r."acceptedAt" IS NULL AND coalesce(history.accepted_count, 0) <> 0)
       OR (r."acceptedAt" IS NOT NULL AND coalesce(history.accepted_count, 0) <> 1)
       OR ((r."acceptedAt" IS NULL) <> (r."technicianId" IS NULL))
       OR (r."status" = 'PENDING' AND r."acceptedAt" IS NOT NULL)
       OR (r."status" IN ('ACCEPTED', 'IN_PROGRESS', 'COMPLETED') AND r."acceptedAt" IS NULL)
       OR r."acceptedAt" < r."createdAt"
       OR r."completedAt" < r."acceptedAt"
       OR r."cancelledAt" < r."acceptedAt"
  ) OR EXISTS (
    SELECT 1
    FROM "ServiceOffer" o
    JOIN "ServiceRequest" r ON r."id" = o."requestId"
    WHERE o."status" = 'ACCEPTED'
      AND (r."technicianId" IS DISTINCT FROM o."technicianId"
        OR r."acceptedAt" IS NULL
        OR r."acceptedAt" < o."createdAt"
        OR r."acceptedAt" >= o."expiresAt")
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      MESSAGE = 'Acceptance history backfill requires unambiguous, compatible request and offer records';
  END IF;
END;
$$;

ALTER TABLE "ServiceOffer"
  ADD COLUMN "acceptedAt" TIMESTAMPTZ(3),
  ADD COLUMN "unassignedAt" TIMESTAMPTZ(3);

UPDATE "ServiceOffer" o
SET "acceptedAt" = r."acceptedAt"
FROM "ServiceRequest" r
WHERE r."id" = o."requestId" AND o."status" = 'ACCEPTED';

ALTER TABLE "ServiceOffer"
  ADD CONSTRAINT "ServiceOffer_acceptance_status_check"
    CHECK (("status" = 'ACCEPTED') = ("acceptedAt" IS NOT NULL)),
  ADD CONSTRAINT "ServiceOffer_acceptance_window_check"
    CHECK ("acceptedAt" IS NULL OR ("acceptedAt" >= "createdAt" AND "acceptedAt" < "expiresAt")),
  ADD CONSTRAINT "ServiceOffer_unassignment_check"
    CHECK ("unassignedAt" IS NULL OR ("acceptedAt" IS NOT NULL AND "status" = 'ACCEPTED' AND "unassignedAt" >= "acceptedAt"));

DROP INDEX "ServiceOffer_one_accepted_per_request";

CREATE UNIQUE INDEX "ServiceOffer_one_accepted_per_request"
ON "ServiceOffer" ("requestId")
WHERE "status" = 'ACCEPTED' AND "unassignedAt" IS NULL;

COMMIT;
