import { type FormEvent, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ScheduleRuleDTO } from "@spectado/shared-types";
import { apiClient, ApiError } from "../lib/apiClient";
import { showToast } from "../lib/toastStore";
import {
  DEFAULT_TRIGGER_FORM_STATE,
  triggerFormStateToPayload,
  triggerToFormState,
  type TriggerFormState,
} from "../lib/scheduleTrigger";
import { Modal } from "./Modal";
import { ScheduleTriggerFields } from "./ScheduleTriggerFields";
import { ScheduleItemPicker, type PickedScheduleItem } from "./ScheduleItemPicker";
import { newId } from "../lib/id";

const inputClass =
  "w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500";
const labelClass = "mb-1 block text-sm font-medium text-slate-700";

const SCHEDULE_KEY = ["schedule"];

/**
 * `rule` puts the modal in edit mode (PATCH an existing rule). For creating a new rule with
 * some fields pre-seeded -- e.g. the Voice Track page opening this with the recording already
 * added as an item and a ONE_TIME trigger ready for a datetime -- pass `initialName`/
 * `initialItems`/`initialTrigger` instead; they're only read on first render (ignored once
 * `rule` is set) and every existing caller (SchedulePage) is unaffected by their absence.
 */
export function ScheduleRuleModal({
  rule,
  initialName,
  initialItems,
  initialTrigger,
  onClose,
}: {
  rule?: ScheduleRuleDTO;
  initialName?: string;
  initialItems?: PickedScheduleItem[];
  initialTrigger?: TriggerFormState;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(rule?.name ?? initialName ?? "");
  const [isActive, setIsActive] = useState(rule?.isActive ?? true);
  const [trigger, setTrigger] = useState(
    rule ? triggerToFormState(rule) : (initialTrigger ?? DEFAULT_TRIGGER_FORM_STATE),
  );
  const [items, setItems] = useState<PickedScheduleItem[]>(
    rule?.items.map((item) => ({
      key: newId(),
      mediaKind: item.mediaKind,
      mediaId: item.mediaId,
      title: item.title,
      artist: item.artist,
      durationMs: item.durationMs,
      podcastEpisodeId: item.podcastEpisodeId,
      podcastSelection: item.podcastSelection,
      skipIfAlreadyPlayed: item.skipIfAlreadyPlayed,
      durationEstimated: item.durationEstimated,
    })) ??
      initialItems ??
      [],
  );
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: (payload: unknown) =>
      rule ? apiClient.patch(`/schedule/${rule.id}`, payload) : apiClient.post("/schedule", payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: SCHEDULE_KEY });
      showToast("success", rule ? `Saved changes to "${name.trim()}"` : `Created schedule rule "${name.trim()}"`);
      onClose();
    },
    onError: (err) => {
      const message = err instanceof ApiError ? err.message : "Request failed";
      setError(message);
      showToast("error", message);
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (items.length === 0) {
      setError("Add at least one song, jingle, ad, voice track, or podcast to this rule.");
      return;
    }

    mutation.mutate({
      name: name.trim(),
      isActive,
      ...triggerFormStateToPayload(trigger),
      items: items.map((item) => ({
        mediaKind: item.mediaKind,
        mediaId: item.mediaId,
        podcastEpisodeId: item.podcastEpisodeId ?? null,
        podcastSelection: item.podcastSelection ?? null,
        skipIfAlreadyPlayed: item.skipIfAlreadyPlayed ?? false,
      })),
    });
  }

  return (
    <Modal title={rule ? `Edit "${rule.name}"` : "New schedule rule"} onClose={onClose} wide>
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        <label>
          <span className={labelClass}>Name</span>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={inputClass}
            required
          />
        </label>

        <ScheduleTriggerFields value={trigger} onChange={setTrigger} />

        <div>
          <span className={labelClass}>Items (played in this order)</span>
          <ScheduleItemPicker items={items} onChange={setItems} />
        </div>

        <label className="flex items-center gap-2 text-sm text-slate-600">
          <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
          Active
        </label>

        {error && <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={mutation.isPending}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {mutation.isPending ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
