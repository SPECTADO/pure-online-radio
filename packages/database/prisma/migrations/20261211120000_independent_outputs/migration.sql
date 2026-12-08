-- v0.7.0 (docs/briefs/v0.7.0-hls-and-icecast-together.md): HLS and Icecast become two independent outputs, each with
-- its own Enabled flag; Icecast gets its own codec and bitrates. The 0.6 exclusive switch (`outputMode`) is turned
-- into the two flags so nothing changes on air after an upgrade: HLS -> HLS on / Icecast off, ICECAST -> the
-- opposite. The Icecast codec and bitrates start as a copy of the shared 0.6 ones (which stay HLS's).
-- The StreamOutputMode enum stays: ListenerSample.source still uses it.

-- AlterTable
ALTER TABLE "StreamSettings" ADD COLUMN     "hlsEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "icecastEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "icecastCodec" "StreamCodec" NOT NULL DEFAULT 'MP3',
ADD COLUMN     "icecastLowBitrateKbps" INTEGER NOT NULL DEFAULT 64,
ADD COLUMN     "icecastHighBitrateKbps" INTEGER NOT NULL DEFAULT 128;

-- Data migration from the 0.6 switch.
UPDATE "StreamSettings" SET
  "hlsEnabled" = ("outputMode" = 'HLS'),
  "icecastEnabled" = ("outputMode" = 'ICECAST'),
  "icecastCodec" = "codec",
  "icecastLowBitrateKbps" = "lowBitrateKbps",
  "icecastHighBitrateKbps" = "highBitrateKbps";

-- AlterTable
ALTER TABLE "StreamSettings" DROP COLUMN "outputMode";
