import { z } from "zod";
import type { Role } from "../dto/common.js";

/**
 * Permission keys (v0.4.0, ADR-0014). Every write route in apps/api is guarded by one or more of
 * these (see apps/api/src/routePermissions.ts); reads are open to every logged-in user except the
 * few listed under "System"/"Settings". `Role.ADMIN` is a superuser that implicitly holds every key
 * -- including keys added later -- so it never needs a stored set; `Role.MANAGER` uses the
 * per-user `User.permissions` column (a plain `String[]`, validated by this enum; unknown stale
 * keys are ignored, see `effectivePermissions`).
 *
 * Adding a key: append it here, put it in a PERMISSION_GROUPS entry and decide which templates get
 * it. Existing MANAGERs do NOT receive it automatically (only ADMINs do).
 */
export const PERMISSION_KEYS = [
  "library.music.upload",
  "library.music.edit",
  "library.music.delete",
  "library.jingles.upload",
  "library.jingles.edit",
  "library.jingles.delete",
  "library.ads.upload",
  "library.ads.edit",
  "library.ads.delete",
  "library.voicetracks.upload",
  "library.voicetracks.edit",
  "library.voicetracks.delete",
  "library.podcasts.subscribe",
  "library.podcasts.edit",
  "library.podcasts.delete",
  "library.categories.manage",
  "queue.manage",
  "playout.control",
  "scratchpad.play",
  "scratchpad.edit",
  "rules.manage",
  "relays.manage",
  "live.broadcast",
  "live.manageOthers",
  "settings.station",
  "settings.stream",
  "system.view",
  "users.manage",
  "audit.view",
  "reports.view",
] as const;

export const PermissionSchema = z.enum(PERMISSION_KEYS);
export type Permission = z.infer<typeof PermissionSchema>;

export const ALL_PERMISSIONS: readonly Permission[] = PERMISSION_KEYS;

const PERMISSION_SET: ReadonlySet<string> = new Set(PERMISSION_KEYS);

export function isPermission(value: unknown): value is Permission {
  return typeof value === "string" && PERMISSION_SET.has(value);
}

export interface PermissionInfo {
  key: Permission;
  label: string;
  description?: string;
}

export interface PermissionGroup {
  id: string;
  label: string;
  permissions: PermissionInfo[];
}

/** UI structure for the user dialog (grouped checkboxes). Every key appears exactly once. */
export const PERMISSION_GROUPS: readonly PermissionGroup[] = [
  {
    id: "music",
    label: "Music",
    permissions: [
      { key: "library.music.upload", label: "Upload", description: "Add songs and replace their audio file" },
      {
        key: "library.music.edit",
        label: "Edit",
        description: "Metadata, categories, mix points, activate/deactivate",
      },
      { key: "library.music.delete", label: "Delete" },
    ],
  },
  {
    id: "jingles",
    label: "Jingles",
    permissions: [
      { key: "library.jingles.upload", label: "Upload" },
      { key: "library.jingles.edit", label: "Edit" },
      { key: "library.jingles.delete", label: "Delete" },
    ],
  },
  {
    id: "ads",
    label: "Ads",
    permissions: [
      { key: "library.ads.upload", label: "Upload" },
      { key: "library.ads.edit", label: "Edit" },
      { key: "library.ads.delete", label: "Delete" },
    ],
  },
  {
    id: "voicetracks",
    label: "Voice tracks",
    permissions: [
      { key: "library.voicetracks.upload", label: "Upload / record" },
      { key: "library.voicetracks.edit", label: "Edit" },
      { key: "library.voicetracks.delete", label: "Delete" },
    ],
  },
  {
    id: "podcasts",
    label: "Podcasts",
    permissions: [
      { key: "library.podcasts.subscribe", label: "Subscribe", description: "Add a podcast feed" },
      { key: "library.podcasts.edit", label: "Edit", description: "Edit and refresh feeds" },
      { key: "library.podcasts.delete", label: "Delete" },
    ],
  },
  {
    id: "categories",
    label: "Categories",
    permissions: [
      {
        key: "library.categories.manage",
        label: "Manage categories",
        description: "Create, rename and delete categories (shared by every media kind)",
      },
    ],
  },
  {
    id: "onair",
    label: "On air",
    permissions: [
      {
        key: "queue.manage",
        label: "Queue",
        description: "Add, play next, remove, reorder, clear rotation; fire any jingle",
      },
      { key: "playout.control", label: "Playout", description: "Skip, start, AUTO/MANUAL/OFF mode" },
      { key: "scratchpad.play", label: "Scratch pad: play", description: "Fire / stop the scratch pad's jingles" },
      { key: "scratchpad.edit", label: "Scratch pad: edit" },
      { key: "relays.manage", label: "Relays", description: "Schedule, edit and stop external stream relays" },
    ],
  },
  {
    id: "live",
    label: "Live mic",
    permissions: [
      { key: "live.broadcast", label: "Go on air", description: "Own live mic session and the live music level" },
      { key: "live.manageOthers", label: "Manage others", description: "Stop or take over someone else's session" },
    ],
  },
  {
    id: "rules",
    label: "Programming",
    permissions: [
      {
        key: "rules.manage",
        label: "Rules",
        description: "Schedule rules, clock wheels, separation rules, planning horizon and default mixes",
      },
    ],
  },
  {
    id: "settings",
    label: "Settings",
    permissions: [
      { key: "settings.station", label: "Station", description: "Name, description, links, logo, time format" },
      { key: "settings.stream", label: "Stream", description: "Encoder settings; affects the whole broadcast" },
    ],
  },
  {
    id: "system",
    label: "System",
    permissions: [
      { key: "system.view", label: "System status" },
      { key: "users.manage", label: "Users", description: "Create and edit users and their permissions" },
      { key: "audit.view", label: "Audit log" },
      { key: "reports.view", label: "Reports", description: "Monthly airplay report and listener statistics" },
    ],
  },
];

/** Keys withheld from the MANAGER backfill (and the "Station manager" template): the administration
 * powers introduced with v0.4.0. Everything else matches what a MANAGER could do before. */
export const ADMINISTRATION_PERMISSIONS: readonly Permission[] = ["users.manage", "audit.view", "settings.stream"];

/** Keys added after 0.4.0. They are not part of the 0.4.0 MANAGER backfill (that migration is frozen);
 * each one's own migration decides who gets it -- e.g. 0.5.0 gives `reports.view` to MANAGERs holding
 * `audit.view` (20261209120000_reporting_metadata_listeners). */
export const PERMISSIONS_ADDED_AFTER_0_4_0: readonly Permission[] = ["reports.view"];

/** What the 0.4.0 migration gave every existing MANAGER (kept in sync with the migration SQL by a test). */
export const MANAGER_BACKFILL_PERMISSIONS: readonly Permission[] = PERMISSION_KEYS.filter(
  (key) => !ADMINISTRATION_PERMISSIONS.includes(key) && !PERMISSIONS_ADDED_AFTER_0_4_0.includes(key),
);

/** The "Station manager" template: the 0.4.0 MANAGER set plus the reports (0.5.0). Canonical order. */
const STATION_MANAGER_PERMISSIONS: readonly Permission[] = PERMISSION_KEYS.filter(
  (key) => MANAGER_BACKFILL_PERMISSIONS.includes(key) || key === "reports.view",
);

export interface PermissionTemplate {
  id: string;
  label: string;
  description: string;
  role: Role;
  /** Ignored for role ADMIN (implicitly everything). */
  permissions: readonly Permission[];
}

const LIBRARY_ALL: Permission[] = PERMISSION_KEYS.filter((key) => key.startsWith("library."));

/** Code-only presets that pre-fill the user dialog. Not stored: changing a template never changes
 * existing users. */
export const PERMISSION_TEMPLATES: readonly PermissionTemplate[] = [
  {
    id: "admin",
    label: "Admin",
    description: "Superuser: every permission, including ones added later.",
    role: "ADMIN",
    permissions: PERMISSION_KEYS,
  },
  {
    id: "station-manager",
    label: "Station manager",
    description:
      "Everything except users, the audit log and stream settings (what a MANAGER had before 0.4.0), plus reports.",
    role: "MANAGER",
    permissions: STATION_MANAGER_PERMISSIONS,
  },
  {
    id: "program-director",
    label: "Program director",
    description: "Library, programming, queue, playout and live (including other presenters).",
    role: "MANAGER",
    permissions: [
      ...LIBRARY_ALL,
      "queue.manage",
      "playout.control",
      "scratchpad.play",
      "scratchpad.edit",
      "rules.manage",
      "relays.manage",
      "live.broadcast",
      "live.manageOthers",
      "system.view",
    ],
  },
  {
    id: "presenter",
    label: "Presenter",
    description: "Live mic, scratch pad, queue and playout; records own voice tracks.",
    role: "MANAGER",
    permissions: [
      "queue.manage",
      "playout.control",
      "scratchpad.play",
      "live.broadcast",
      "library.voicetracks.upload",
      "library.voicetracks.edit",
    ],
  },
  {
    id: "music-editor",
    label: "Music editor",
    description: "Uploads and edits the music library.",
    role: "MANAGER",
    permissions: ["library.music.upload", "library.music.edit", "library.music.delete", "library.categories.manage"],
  },
  {
    id: "read-only",
    label: "Read-only",
    description: "Can see everything that is open to every user, change nothing.",
    role: "MANAGER",
    permissions: [],
  },
];

/**
 * The permissions a user effectively holds. ADMIN = every key. MANAGER = the stored set, filtered to
 * known keys (stale keys from a newer/older version are ignored) and deduplicated, in canonical order.
 */
export function effectivePermissions(role: Role, stored: readonly string[] | null | undefined): Permission[] {
  if (role === "ADMIN") return [...PERMISSION_KEYS];
  const held = new Set((stored ?? []).filter(isPermission));
  return PERMISSION_KEYS.filter((key) => held.has(key));
}

/** Normalizes a submitted permission list for storage: known keys only, deduplicated, canonical order. */
export function normalizePermissions(keys: readonly string[]): Permission[] {
  return effectivePermissions("MANAGER", keys);
}

/**
 * Anti-escalation (brief amendment 1): which keys `actor` may GRANT to another user. An ADMIN may
 * grant anything. Anyone else (a MANAGER holding `users.manage`) only keys it holds itself, and never
 * `users.manage`. Removing a key is not granting. The api enforces this; the panel uses it to disable
 * the checkboxes the actor cannot tick.
 */
export function canGrantPermission(actor: { role: Role; permissions: readonly string[] }, key: Permission): boolean {
  if (actor.role === "ADMIN") return true;
  if (key === "users.manage") return false;
  return actor.permissions.includes(key);
}
