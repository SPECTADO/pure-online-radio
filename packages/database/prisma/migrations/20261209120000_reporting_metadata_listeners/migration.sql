-- v0.5.0 airplay reporting and listener counting (docs/briefs/v0.5.0-reporting.md, ADR-0019/0020):
-- rights metadata on Song, rights + listener snapshots on PlaybackHistoryEntry, per-minute ListenerSample,
-- the station time zone, and the reports.view permission backfill.

-- AlterTable
ALTER TABLE "Song" ADD COLUMN     "composer" TEXT,
ADD COLUMN     "isrc" TEXT,
ADD COLUMN     "lyricist" TEXT,
ADD COLUMN     "metadataScannedAt" TIMESTAMP(3),
ADD COLUMN     "publisher" TEXT,
ADD COLUMN     "year" INTEGER;

-- AlterTable
ALTER TABLE "PlaybackHistoryEntry" ADD COLUMN     "albumSnapshot" TEXT,
ADD COLUMN     "composerSnapshot" TEXT,
ADD COLUMN     "isrcSnapshot" TEXT,
ADD COLUMN     "listenersAtStart" INTEGER,
ADD COLUMN     "lyricistSnapshot" TEXT,
ADD COLUMN     "publisherSnapshot" TEXT;

-- AlterTable
ALTER TABLE "StationSettings" ADD COLUMN     "timeZone" TEXT NOT NULL DEFAULT 'UTC';

-- CreateTable
CREATE TABLE "ListenerSample" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "listeners" INTEGER NOT NULL,
    "peak" INTEGER NOT NULL,

    CONSTRAINT "ListenerSample_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ListenerSample_at_key" ON "ListenerSample"("at");

-- Backfill: MANAGER users who could already read the audit log get the new reports.view key (ADMIN holds
-- every key implicitly). Idempotent: skips users that already have it.
UPDATE "User" SET "permissions" = array_append("permissions", 'reports.view')
WHERE "role" = 'MANAGER'
  AND 'audit.view' = ANY("permissions")
  AND NOT ('reports.view' = ANY("permissions"));
