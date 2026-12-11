import { createElement, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DEFAULT_PLAYER_THEME,
  PLAYER_COLOR_PATTERN,
  type PlayerColorsDTO,
  type PlayerThemeDTO,
  type StationSettingsDTO,
} from "@spectado/shared-types";
import { apiClient, ApiError } from "../lib/apiClient";
import { showToast } from "../lib/toastStore";
import { rowActionButton } from "../lib/buttonStyles";
import { gateProps, ReadOnlyNotice, useCan } from "../lib/permissions";
import { embedSnippet, popupSnippet, POPUP_SIZES, type EmbedLayout, type PopupShape } from "../lib/playerSnippets";

const cardClass = "rounded-lg border border-slate-200 bg-white p-6";
const headingClass = "mb-4 text-sm font-semibold uppercase tracking-wide text-slate-400";
const labelClass = "mb-1 block text-sm font-medium text-slate-700";
const fieldClass =
  "rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500";

type Scheme = keyof PlayerThemeDTO;

const SCHEMES: { key: Scheme; title: string; hint: string; layout: EmbedLayout }[] = [
  { key: "window", title: "Window", hint: "The player page, the popup window and an embed in the window layout.", layout: "window" },
  { key: "embed", title: "Embed bar", hint: "The bar embedded in other websites.", layout: "bar" },
];

const COLORS: { key: keyof PlayerColorsDTO; label: string; hint: string }[] = [
  { key: "surface", label: "Surface", hint: "The player's background" },
  { key: "text", label: "Text", hint: "Main text and icons" },
  { key: "accent", label: "Accent", hint: "Play button, Live dot, equalizer" },
  { key: "onAccent", label: "On accent", hint: "The icon inside the Play button" },
];

const themeValid = (theme: PlayerThemeDTO) =>
  SCHEMES.every((s) => COLORS.every((c) => PLAYER_COLOR_PATTERN.test(theme[s.key][c.key])));

/**
 * Settings -> Web Player (v0.9.0): the public player's colours (two schemes of four colours; everything else is
 * derived from them in the player) and the generator of the embed code and the popup link. The colours are part of
 * the station settings (`PATCH /settings/station`, key `settings.station`); the snippets are built from the address
 * this panel is open on, which is the station's own.
 */
export function WebPlayerSettingsPage() {
  const queryClient = useQueryClient();
  const canEdit = useCan("settings.station");
  const query = useQuery({
    queryKey: ["settings", "station"],
    queryFn: () => apiClient.get<StationSettingsDTO>("/settings/station"),
  });
  const [theme, setTheme] = useState<PlayerThemeDTO>(DEFAULT_PLAYER_THEME);
  useEffect(() => {
    if (query.data) setTheme(query.data.playerTheme);
  }, [query.data]);

  const saveMutation = useMutation({
    mutationFn: (next: PlayerThemeDTO) => {
      // Only this field: the route keeps every field that is not sent.
      const form = new FormData();
      form.append("playerTheme", JSON.stringify(next));
      return apiClient.patch<StationSettingsDTO>("/settings/station", form);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["settings", "station"] });
      showToast("success", "Player colours saved");
    },
    onError: (err) => {
      showToast("error", `Couldn't save the player colours: ${err instanceof ApiError ? err.message : "update failed"}`);
    },
  });

  const valid = themeValid(theme);
  const dirty = !!query.data && JSON.stringify(theme) !== JSON.stringify(query.data.playerTheme);
  const isDefault = JSON.stringify(theme) === JSON.stringify(DEFAULT_PLAYER_THEME);
  const playerReady = usePlayerScript();

  function setColor(scheme: Scheme, key: keyof PlayerColorsDTO, value: string) {
    setTheme((current) => ({ ...current, [scheme]: { ...current[scheme], [key]: value } }));
  }

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold text-slate-900">Web Player</h1>
      <ReadOnlyNotice perm="settings.station" />
      {query.isLoading && <p className="text-sm text-slate-500">Loading…</p>}
      {query.isError && (
        <div className="rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">Couldn't load the station settings.</div>
      )}

      {query.data && (
        <>
          <form
            className="flex flex-col gap-6"
            onSubmit={(event) => {
              event.preventDefault();
              if (valid) saveMutation.mutate(theme);
            }}
          >
            <fieldset disabled={!canEdit} className="grid min-w-0 grid-cols-1 gap-6 xl:grid-cols-2">
              {SCHEMES.map((scheme) => (
                <section key={scheme.key} className={cardClass}>
                  <h2 className={headingClass}>{scheme.title} colours</h2>
                  <p className="mb-4 text-sm text-slate-500">{scheme.hint}</p>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    {COLORS.map((color) => (
                      <ColorField
                        key={color.key}
                        label={color.label}
                        hint={color.hint}
                        value={theme[scheme.key][color.key]}
                        onChange={(value) => setColor(scheme.key, color.key, value)}
                      />
                    ))}
                  </div>
                  <div className="mt-5">
                    <span className={labelClass}>Preview</span>
                    <div className="rounded-lg bg-slate-100 p-4">
                      {playerReady === true ? (
                        <PlayerPreview layout={scheme.layout} theme={valid ? theme : null} />
                      ) : (
                        <p className="text-sm text-slate-500">
                          {playerReady === null ? "Loading the player…" : "The preview needs the player served from this address (it is not, in a panel dev server)."}
                        </p>
                      )}
                    </div>
                  </div>
                </section>
              ))}
            </fieldset>

            <div className="flex items-center justify-end gap-3">
              {!valid && <span className="text-sm text-red-600">A colour is written as #rrggbb.</span>}
              <button
                type="button"
                className={rowActionButton}
                {...gateProps(canEdit, "settings.station", { disabled: isDefault })}
                onClick={() => setTheme(DEFAULT_PLAYER_THEME)}
              >
                Reset to defaults
              </button>
              <button
                type="submit"
                {...gateProps(canEdit, "settings.station", { disabled: !valid || !dirty || saveMutation.isPending })}
                className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {saveMutation.isPending ? "Saving…" : "Save colours"}
              </button>
            </div>
          </form>

          <SnippetGenerator />
        </>
      )}
    </div>
  );
}

function ColorField({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const valid = PLAYER_COLOR_PATTERN.test(value);
  return (
    <label className="block">
      <span className={labelClass}>{label}</span>
      <span className="flex items-center gap-2">
        <input
          type="color"
          aria-label={`${label} colour picker`}
          value={valid ? value.toLowerCase() : "#000000"}
          onChange={(e) => onChange(e.target.value)}
          className="h-9 w-11 shrink-0 cursor-pointer rounded border border-slate-300 bg-white p-0.5"
        />
        <input
          type="text"
          value={value}
          maxLength={7}
          spellCheck={false}
          onChange={(e) => onChange(e.target.value.trim())}
          aria-invalid={!valid}
          className={`w-28 font-mono ${fieldClass} ${valid ? "" : "border-red-400"}`}
        />
      </span>
      <span className="mt-1 block text-xs text-slate-500">{hint}</span>
    </label>
  );
}

/**
 * Loads the real player script from this origin, so the preview is the player itself, not a drawing of it.
 * null = loading, false = not available here (a panel dev server does not serve /embed/player.js).
 */
function usePlayerScript(): boolean | null {
  const [ready, setReady] = useState<boolean | null>(() => (customElements.get("spectado-player") ? true : null));
  useEffect(() => {
    if (ready !== null) return;
    let cancelled = false;
    import(/* @vite-ignore */ `${window.location.origin}/embed/player.js`).then(
      () => !cancelled && setReady(!!customElements.get("spectado-player")),
      () => !cancelled && setReady(false),
    );
    return () => {
      cancelled = true;
    };
  }, [ready]);
  return ready;
}

/** The player element drawn with the colours in the form (its `theme` property), saved or not. */
function PlayerPreview({ layout, theme }: { layout: EmbedLayout; theme: PlayerThemeDTO | null }) {
  const ref = useRef<HTMLElement & { theme?: unknown }>(null);
  // The layout is set as an attribute by hand: React assigns a property instead whenever the element has one of
  // that name, and the player reads the attribute.
  useEffect(() => {
    ref.current?.setAttribute("layout", layout);
  }, [layout]);
  useEffect(() => {
    if (ref.current && theme) ref.current.theme = theme;
  }, [theme]);
  return createElement("spectado-player", { ref, style: { display: "block", maxWidth: layout === "window" ? 340 : undefined, margin: "0 auto" } });
}

function SnippetGenerator() {
  const [layout, setLayout] = useState<EmbedLayout>("bar");
  const [shape, setShape] = useState<PopupShape>("tall");
  const [text, setText] = useState("Listen live");
  // The panel is served by the station itself, so its origin is the address listeners use.
  const origin = window.location.origin;

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
      <section className={cardClass}>
        <h2 className={headingClass}>Embed code</h2>
        <p className="mb-4 text-sm text-slate-500">
          Paste it into a page of another website. The tag can be placed anywhere, more than once; the script is needed
          once. The player takes the width of its container.
        </p>
        <span className={labelClass}>Layout</span>
        <Choice
          value={layout}
          onChange={setLayout}
          options={[
            // Same order as the two colour cards above (Window, Embed bar); Bar stays the default.
            { value: "window", label: "Window" },
            { value: "bar", label: "Bar" },
          ]}
        />
        <Snippet code={embedSnippet(origin, layout)} />
      </section>

      <section className={cardClass}>
        <h2 className={headingClass}>Popup link</h2>
        <p className="mb-4 text-sm text-slate-500">
          A link that opens the player in a small window of its own, so listening continues while the visitor moves
          around the website. The size is only where the window starts; the player adapts when it is resized.
        </p>
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <span className={labelClass}>Window</span>
            <Choice
              value={shape}
              onChange={setShape}
              options={(["tall", "wide"] as const).map((value) => ({
                value,
                label: `${value === "tall" ? "Tall" : "Wide"} (${POPUP_SIZES[value].width} × ${POPUP_SIZES[value].height})`,
              }))}
            />
          </div>
          <label className="min-w-40 flex-1">
            <span className={labelClass}>Link text</span>
            <input type="text" value={text} onChange={(e) => setText(e.target.value)} className={`w-full ${fieldClass}`} />
          </label>
        </div>
        <Snippet code={popupSnippet(origin, shape, text)} />
      </section>
    </div>
  );
}

function Choice<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string }[];
}) {
  return (
    <div className="inline-flex rounded-md border border-slate-300 bg-white p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={`rounded px-3 py-1.5 text-sm font-medium ${
            option.value === value ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-50"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function Snippet({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      showToast("error", "Couldn't copy: select the code and copy it by hand");
    }
  }
  return (
    <div className="mt-4">
      <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-md bg-slate-900 p-3 font-mono text-xs leading-relaxed text-slate-100">
        {code}
      </pre>
      <div className="mt-2 flex justify-end">
        <button type="button" className={rowActionButton} onClick={() => void copy()}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}
