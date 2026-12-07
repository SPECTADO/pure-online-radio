/**
 * IANA time zone validation for StationSettings.timeZone (v0.5.0: the airplay report's month
 * boundaries are computed in it). Uses the runtime's own ICU data: a name is valid when
 * `Intl.DateTimeFormat` accepts it. "UTC" is always valid. Shared by the api (PATCH validation)
 * and the control panel (form validation), so both agree on what is accepted.
 */
export function isValidTimeZone(value: string): boolean {
  if (typeof value !== "string" || value.trim() === "" || value !== value.trim()) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** The browser's / host's own zone, or "UTC" when the runtime can't tell. */
export function detectLocalTimeZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zone && isValidTimeZone(zone) ? zone : "UTC";
  } catch {
    return "UTC";
  }
}
