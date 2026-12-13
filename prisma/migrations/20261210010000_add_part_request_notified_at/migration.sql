-- AlterTable
ALTER TABLE "PartRequest" ADD COLUMN     "notifiedAt" TIMESTAMP(3);

-- Backfill: before this column existed, an order was emailed automatically
-- once every item in it was decided. Treat decided items in fully-decided
-- orders as notified at their last update. Manual sends on partly-decided
-- orders weren't recorded, so those items stay NULL ("not notified").
-- Failed automatic sends were only logged, never recorded, so an order
-- whose email failed is also marked notified here: a best guess.
UPDATE "PartRequest" pr
SET "notifiedAt" = pr."updatedAt"
WHERE pr."status" <> 'PENDING'
  AND NOT EXISTS (
    SELECT 1 FROM "PartRequest" other
    WHERE other."orderId" = pr."orderId" AND other."status" = 'PENDING'
  );
