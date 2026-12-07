import { prisma } from "@spectado/database";
import type { MediaKind } from "@spectado/shared-types";

/** Looks up (without any isActive filter -- callers check it) a Song/Jingle/Ad/VoiceTrack by id, dispatching on mediaKind -- shared by any route
 * that accepts a (mediaKind, mediaId) pair (manual queue, schedule-rule items). PODCAST is not library
 * media (its mediaId is a podcast id plus an episode reference) -- callers branch on it first. */
export function findMedia(mediaKind: Exclude<MediaKind, "PODCAST">, mediaId: string) {
  if (mediaKind === "SONG") return prisma.song.findUnique({ where: { id: mediaId } });
  if (mediaKind === "JINGLE") return prisma.jingle.findUnique({ where: { id: mediaId } });
  if (mediaKind === "VOICE_TRACK") return prisma.voiceTrack.findUnique({ where: { id: mediaId } });
  return prisma.ad.findUnique({ where: { id: mediaId } });
}
