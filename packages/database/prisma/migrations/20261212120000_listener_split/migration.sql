-- v0.7.0 (docs/briefs/v0.7.0-hls-and-icecast-together.md, section 4): a ListenerSample minute is the sum of the
-- outputs that were running, with the split stored next to the total. Old rows are filled from `source`: a row counted
-- from Icecast is all Icecast, every other row (HLS, and the pre-0.6 rows with no source) is all HLS, so
-- listeners = hlsListeners + icecastListeners holds for them too. `source` and its enum are then dropped (the enum
-- was used only by this column once StreamSettings.outputMode went away in 20261211120000_independent_outputs).

-- AlterTable
ALTER TABLE "ListenerSample" ADD COLUMN     "hlsListeners" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "icecastListeners" INTEGER NOT NULL DEFAULT 0;

-- Data migration from `source`.
UPDATE "ListenerSample" SET
  "hlsListeners" = CASE WHEN "source" = 'ICECAST' THEN 0 ELSE "listeners" END,
  "icecastListeners" = CASE WHEN "source" = 'ICECAST' THEN "listeners" ELSE 0 END;

-- AlterTable
ALTER TABLE "ListenerSample" DROP COLUMN "source";

-- DropEnum
DROP TYPE "StreamOutputMode";
