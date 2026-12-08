-- v0.6.0 Icecast output (docs/briefs/v0.6.0-icecast.md): the exclusive HLS/Icecast output switch on the stream
-- settings row (existing installs stay on HLS), and the counting source of each listener minute (null for the
-- rows written before 0.6, which are all HLS).

-- CreateEnum
CREATE TYPE "StreamOutputMode" AS ENUM ('HLS', 'ICECAST');

-- AlterTable
ALTER TABLE "StreamSettings" ADD COLUMN     "outputMode" "StreamOutputMode" NOT NULL DEFAULT 'HLS';

-- AlterTable
ALTER TABLE "ListenerSample" ADD COLUMN     "source" "StreamOutputMode";
