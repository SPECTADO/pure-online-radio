-- v0.4.0 permission foundation (ADR-0014): per-user permission keys, display name, session version,
-- and the generic AuditEvent log.

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "displayName" TEXT,
ADD COLUMN     "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "sessionVersion" INTEGER NOT NULL DEFAULT 0;

-- Backfill: every existing MANAGER keeps what it could do before 0.4.0, i.e. every key except the new
-- administration powers (users.manage, audit.view, settings.stream). ADMIN needs no backfill: the role
-- implicitly holds every key. Must equal MANAGER_BACKFILL_PERMISSIONS in
-- packages/shared-types/src/auth/permissions.ts (checked by a test there).
UPDATE "User" SET "permissions" = ARRAY[
  'library.music.upload',
  'library.music.edit',
  'library.music.delete',
  'library.jingles.upload',
  'library.jingles.edit',
  'library.jingles.delete',
  'library.ads.upload',
  'library.ads.edit',
  'library.ads.delete',
  'library.voicetracks.upload',
  'library.voicetracks.edit',
  'library.voicetracks.delete',
  'library.podcasts.subscribe',
  'library.podcasts.edit',
  'library.podcasts.delete',
  'library.categories.manage',
  'queue.manage',
  'playout.control',
  'scratchpad.play',
  'scratchpad.edit',
  'rules.manage',
  'relays.manage',
  'live.broadcast',
  'live.manageOthers',
  'settings.station',
  'system.view'
]::TEXT[]
WHERE "role" = 'MANAGER';

-- CreateTable
CREATE TABLE "AuditEvent" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "action" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT,
    "meta" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AuditEvent_createdAt_idx" ON "AuditEvent"("createdAt");

-- CreateIndex
CREATE INDEX "AuditEvent_userId_createdAt_idx" ON "AuditEvent"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditEvent_action_createdAt_idx" ON "AuditEvent"("action", "createdAt");

-- AddForeignKey
ALTER TABLE "AuditEvent" ADD CONSTRAINT "AuditEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
