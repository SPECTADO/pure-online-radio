import {
  streamSettingsIssues,
  type HlsOutputSettings,
  type IcecastOutputSettings,
  type StreamSettingsIssue,
  type UpdateStreamSettingsRequestDTO,
} from "@spectado/shared-types";

/** The Stream Settings form: both outputs in full, as saved (a disabled output keeps its settings). */
export interface StreamForm {
  hls: HlsOutputSettings;
  icecast: IcecastOutputSettings;
}

/** The form's starting values: a copy of the saved settings. */
export function formFromSettings(settings: StreamForm): StreamForm {
  return { hls: { ...settings.hls }, icecast: { ...settings.icecast } };
}

/** The PATCH body: both groups in full, so what is saved is exactly what the page shows. */
export function formToRequest(form: StreamForm): UpdateStreamSettingsRequestDTO {
  return { hls: { ...form.hls }, icecast: { ...form.icecast } };
}

/** Whether the form differs from the saved settings (Apply and Restart applies the SAVED ones, not these edits). */
export function isFormDirty(form: StreamForm, saved: StreamForm): boolean {
  const differs = (a: object, b: object) => (Object.keys(a) as (keyof typeof a)[]).some((key) => a[key] !== b[key]);
  return differs(form.hls, saved.hls) || differs(form.icecast, saved.icecast);
}

/** The api's cross-field rules on the form, so a bad combination is shown before Save instead of as a 400. */
export function formIssues(form: StreamForm): StreamSettingsIssue[] {
  return streamSettingsIssues(form);
}
