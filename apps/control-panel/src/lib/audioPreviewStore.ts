import { create } from "zustand";
import { showToast } from "./toastStore";

interface AudioPreviewState {
  /** id of the library item currently playing, or null if nothing is. Only
   * one preview plays at a time across the whole app -- a single shared
   * <audio> element backs every PreviewButton. */
  playingId: string | null;
  play: (id: string, url: string) => void;
  stop: () => void;
}

let audioEl: HTMLAudioElement | null = null;
// Bumped on every play()/stop(): a play() promise that rejects after a newer
// request (or a stop) superseded it is stale and must not touch the store.
let requestToken = 0;

export const useAudioPreviewStore = create<AudioPreviewState>((set) => {
  function ensureAudioEl(): HTMLAudioElement {
    if (!audioEl) {
      audioEl = new Audio();
      audioEl.addEventListener("ended", () => set({ playingId: null }));
      audioEl.addEventListener("error", () => {
        // Clearing src (or replacing it mid-load) also fires "error"; only a
        // real failure of the currently-set source should surface.
        if (!audioEl?.getAttribute("src")) return;
        set({ playingId: null });
        showToast("error", "Couldn't play preview");
      });
    }
    return audioEl;
  }

  return {
    playingId: null,

    play: (id, url) => {
      const el = ensureAudioEl();
      const token = ++requestToken;
      el.src = url;
      el.currentTime = 0;
      set({ playingId: id });
      el.play().catch((err: unknown) => {
        // Switching preview (or stop()) aborts the pending play() with an
        // AbortError: that is not a failure of the new request.
        if (token !== requestToken || (err instanceof Error && err.name === "AbortError")) return;
        set({ playingId: null });
        showToast("error", "Couldn't play preview");
      });
    },

    stop: () => {
      requestToken++;
      audioEl?.pause();
      set({ playingId: null });
    },
  };
});
