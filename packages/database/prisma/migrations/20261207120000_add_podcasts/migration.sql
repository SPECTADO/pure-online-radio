-- CreateEnum
CREATE TYPE "PodcastEpisodeSelection" AS ENUM ('LATEST', 'SECOND_LATEST', 'RANDOM');

-- AlterEnum
ALTER TYPE "MediaKind" ADD VALUE 'PODCAST';

-- AlterEnum
ALTER TYPE "PlaybackMediaKind" ADD VALUE 'PODCAST';

-- AlterTable
ALTER TABLE "ClockWheelStep" ADD COLUMN     "podcastId" TEXT,
ADD COLUMN     "podcastSelection" "PodcastEpisodeSelection",
ADD COLUMN     "skipIfAlreadyPlayed" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "PlaybackHistoryEntry" ADD COLUMN     "podcastEpisodeId" TEXT;

-- AlterTable
ALTER TABLE "ScheduleRuleItem" ADD COLUMN     "podcastEpisodeId" TEXT,
ADD COLUMN     "podcastId" TEXT,
ADD COLUMN     "podcastSelection" "PodcastEpisodeSelection",
ADD COLUMN     "skipIfAlreadyPlayed" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "ScheduledItem" ADD COLUMN     "podcastEpisodeId" TEXT,
ADD COLUMN     "podcastSelection" "PodcastEpisodeSelection",
ADD COLUMN     "skipIfAlreadyPlayed" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "Podcast" (
    "id" TEXT NOT NULL,
    "feedUrl" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "author" TEXT,
    "siteUrl" TEXT,
    "imageUrl" TEXT,
    "imageKey" TEXT,
    "imageMimeType" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "deletedAt" TIMESTAMP(3),
    "refreshIntervalMinutes" INTEGER NOT NULL DEFAULT 30,
    "lastFetchAttemptAt" TIMESTAMP(3),
    "lastFetchedAt" TIMESTAMP(3),
    "lastFetchError" TEXT,
    "httpEtag" TEXT,
    "httpLastModified" TEXT,
    "stationId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Podcast_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PodcastEpisode" (
    "id" TEXT NOT NULL,
    "podcastId" TEXT NOT NULL,
    "guid" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "enclosureUrl" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "enclosureLength" INTEGER,
    "durationMs" INTEGER NOT NULL,
    "durationEstimated" BOOLEAN NOT NULL DEFAULT false,
    "isAvailable" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PodcastEpisode_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Podcast_feedUrl_key" ON "Podcast"("feedUrl");

-- CreateIndex
CREATE INDEX "Podcast_isActive_deletedAt_idx" ON "Podcast"("isActive", "deletedAt");

-- CreateIndex
CREATE INDEX "PodcastEpisode_podcastId_isAvailable_publishedAt_idx" ON "PodcastEpisode"("podcastId", "isAvailable", "publishedAt");

-- CreateIndex
CREATE UNIQUE INDEX "PodcastEpisode_podcastId_guid_key" ON "PodcastEpisode"("podcastId", "guid");

-- CreateIndex
CREATE INDEX "PlaybackHistoryEntry_podcastEpisodeId_idx" ON "PlaybackHistoryEntry"("podcastEpisodeId");

-- AddForeignKey
ALTER TABLE "Podcast" ADD CONSTRAINT "Podcast_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PodcastEpisode" ADD CONSTRAINT "PodcastEpisode_podcastId_fkey" FOREIGN KEY ("podcastId") REFERENCES "Podcast"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduledItem" ADD CONSTRAINT "ScheduledItem_podcastEpisodeId_fkey" FOREIGN KEY ("podcastEpisodeId") REFERENCES "PodcastEpisode"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClockWheelStep" ADD CONSTRAINT "ClockWheelStep_podcastId_fkey" FOREIGN KEY ("podcastId") REFERENCES "Podcast"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduleRuleItem" ADD CONSTRAINT "ScheduleRuleItem_podcastId_fkey" FOREIGN KEY ("podcastId") REFERENCES "Podcast"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduleRuleItem" ADD CONSTRAINT "ScheduleRuleItem_podcastEpisodeId_fkey" FOREIGN KEY ("podcastEpisodeId") REFERENCES "PodcastEpisode"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlaybackHistoryEntry" ADD CONSTRAINT "PlaybackHistoryEntry_podcastEpisodeId_fkey" FOREIGN KEY ("podcastEpisodeId") REFERENCES "PodcastEpisode"("id") ON DELETE SET NULL ON UPDATE CASCADE;

