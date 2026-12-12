import { useEffect, useState } from "react";

/** A comparable snapshot of form values: a picked File counts by name, size and date (JSON would make every File `{}`). */
export function formSnapshot(values: unknown): string {
  return JSON.stringify(values, (_key, value: unknown) =>
    typeof File !== "undefined" && value instanceof File
      ? { file: value.name, size: value.size, lastModified: value.lastModified }
      : value,
  );
}

/**
 * Whether a modal form differs from what it opened with (for `<Modal dirty>`). `values` is every field the user can
 * change, built fresh on each render. `markClean()` makes the values of the next render the new baseline, e.g. after
 * a part of the form was saved on its own (SongEditModal's "apply metadata").
 */
export function useFormDirty(values: unknown): { dirty: boolean; markClean: () => void } {
  const current = formSnapshot(values);
  const [baseline, setBaseline] = useState(current);
  const [resetRequested, setResetRequested] = useState(false);
  useEffect(() => {
    if (!resetRequested) return;
    setBaseline(current);
    setResetRequested(false);
  }, [resetRequested, current]);
  return { dirty: !resetRequested && current !== baseline, markClean: () => setResetRequested(true) };
}
