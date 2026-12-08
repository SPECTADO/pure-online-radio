import { create } from "zustand";
import { ListenerCountSchema, ListenersControlBroadcastSchema, NATS_SUBJECTS, type ListenerCountDTO } from "@spectado/shared-types";
import { apiClient } from "./apiClient";
import { natsClient } from "./natsClient";

/**
 * The TopBar listener count (v0.5.0 brief §2/§3, ADR-0020; v0.6.0 ADR-0030), from the active output's source:
 * distinct HLS clients that fetched a playlist in the last minute, or open Icecast connections. Loaded with
 * `GET /status/listeners` on start and after a NATS reconnect, then followed live on the api's
 * `radio.control.listeners` broadcast (every 10 s) -- the same pattern as presenceStore.
 */
interface ListenerState {
  count: ListenerCountDTO | null;
  /** Starts listening; returns the cleanup (AppShell unmount = logout). */
  init: () => () => void;
}

/** Keeps the newest reading (NATS and the GET can arrive out of order). */
export function applyListenerCount(count: ListenerCountDTO): void {
  const current = useListenerStore.getState().count;
  if (current && Date.parse(count.at) < Date.parse(current.at)) return;
  useListenerStore.setState({ count });
}

function loadCount(): void {
  void apiClient
    .get<unknown>("/status/listeners")
    .then((data) => {
      const parsed = ListenerCountSchema.safeParse(data);
      if (parsed.success) applyListenerCount(parsed.data);
    })
    .catch(() => {});
}

export const useListenerStore = create<ListenerState>(() => ({
  count: null,

  init: () => {
    loadCount();
    const unsubCount = natsClient.onMessage(NATS_SUBJECTS.control.listeners, (data) => {
      const parsed = ListenersControlBroadcastSchema.safeParse(data);
      if (parsed.success) applyListenerCount(parsed.data);
    });
    // Broadcasts may have been missed while NATS was down.
    const unsubStatus = natsClient.onStatusChange((status) => {
      if (status === "connected") loadCount();
    });
    return () => {
      unsubCount();
      unsubStatus();
      useListenerStore.setState({ count: null });
    };
  },
}));
