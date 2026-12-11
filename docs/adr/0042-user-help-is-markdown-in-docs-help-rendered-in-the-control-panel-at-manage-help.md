---
spoor_id: b3d4ceb0-11c9-408f-bae2-07b6144ee069
adr: 42
title: User help is Markdown in docs/help, rendered by the control panel at /manage/help with its own small renderer
status: proposed
date: 2026-12-11
deciders: [Claude (on the owner's request; awaiting the owner's acceptance)]
tags: [docs, control-panel, help]
anchors: [docs/help/README.md, apps/control-panel/src/help/manifest.ts, apps/control-panel/src/help/markdown.ts, apps/control-panel/src/components/TopBar.tsx]
---
# User help is Markdown in docs/help, rendered by the control panel at /manage/help with its own small renderer

## Context
The owner asked for user documentation for the first admin of a running install (library, categories, clock wheels
vs schedule, podcasts, relays, ...), as a web help reachable from a visible link in the panel header, English only,
and also readable as Markdown on GitHub, linked from the README.

## Decision
- One source: Markdown pages in `docs/help/<slug>.md`, `docs/help/README.md` is the contents page. Pages link each
  other with relative `x.md` links so they work on GitHub; panel places are named in bold, not linked.
- The control panel renders the same files at `/manage/help` and `/manage/help/<slug>` (Vite `import.meta.glob` of
  the raw files, a lazily loaded chunk), outside `ProtectedRoute`: help holds no secrets and helps on the sign-in page.
- A small, dependency-free parser for a fixed Markdown subset, output as React elements (no `innerHTML`); only
  relative `.md`, `#anchor` and http(s) links become links.
- Page metadata (section, order, panel routes for the contextual top-bar **Help** link) lives in
  `help/manifest.ts`, not in front matter (GitHub would show front matter as a table).
- `helpContent.test.ts` lints the real pages: manifest and README in step, links and anchors resolve, only the
  supported subset is used.
- No Caddy change: `/manage/*` already falls back to the panel's `index.html`. `.dockerignore` lets `docs/help` in.

## Consequences
- The help ships with the panel's version; GitHub shows `main`, which may be ahead of an installed release.
- The `HelpView` chunk is about 70 kB gzipped (pages included), loaded only when help is opened.
- Every change of panel behaviour needs its help page updated (rule in CLAUDE.md); the lint catches broken structure,
  not stale content.

## Alternatives considered
- Separate static docs site at `/help` (new Caddy handle, build step, `webRouting.ts` change): more moving parts for
  the same content.
- A Markdown library (`react-markdown` etc.): a new dependency tree for a small, fixed subset.
- Content as TSX pages: not readable on GitHub.
