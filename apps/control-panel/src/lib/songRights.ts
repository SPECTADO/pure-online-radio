/**
 * Rights & credits fields of the song edit form (v0.5.0). The form holds them as strings; only the fields the
 * user actually changed are sent, so a value the metadata backfill filled meanwhile is not wiped by a stale form,
 * and on an audio replace the new file's tags can still fill the fields the user left untouched (the server fills
 * only fields that are empty and not part of the request).
 */
export interface RightsFormValues {
  composer: string;
  lyricist: string;
  publisher: string;
  isrc: string;
  year: string;
}

/** Form values for a song as loaded (null -> ""). */
export function rightsFormValues(song: {
  composer: string | null;
  lyricist: string | null;
  publisher: string | null;
  isrc: string | null;
  year: number | null;
}): RightsFormValues {
  return {
    composer: song.composer ?? "",
    lyricist: song.lyricist ?? "",
    publisher: song.publisher ?? "",
    isrc: song.isrc ?? "",
    year: song.year === null ? "" : String(song.year),
  };
}

function normalize(values: RightsFormValues): RightsFormValues {
  return {
    composer: values.composer.trim(),
    lyricist: values.lyricist.trim(),
    publisher: values.publisher.trim(),
    isrc: values.isrc.trim().toUpperCase(),
    year: values.year.trim(),
  };
}

/**
 * The multipart fields to send: only those whose normalized value differs from the initial one. "" clears a text
 * field; the literal "null" clears the year (multipart has no real null).
 */
export function changedRightsFields(initial: RightsFormValues, current: RightsFormValues): [string, string][] {
  const before = normalize(initial);
  const after = normalize(current);
  const out: [string, string][] = [];
  for (const field of ["composer", "lyricist", "publisher", "isrc", "year"] as const) {
    if (after[field] === before[field]) continue;
    out.push([field, field === "year" && after.year === "" ? "null" : after[field]]);
  }
  return out;
}
