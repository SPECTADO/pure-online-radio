---
spoor_id: bd1ffb03-b039-447e-8480-66ab95ac93e5
adr: 34
title: Queue planning horizon capped at 24h (1440 min) and clock-wheel fill stops at 1000 pending items
status: proposed
date: 2026-12-09
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m107]
tags: [security, scheduler]
anchors: [apps/api/src/scheduler/clockWheelEngine.ts, packages/shared-types/src/dto/station.ts]
---
# Queue planning horizon capped at 24h (1440 min) and clock-wheel fill stops at 1000 pending items

## Context
A security finding (CWE-400) showed that an unbounded `queuePlanningHorizonMinutes` let a single `rules.manage` PATCH make the scheduler create items on every tick and re-read a growing pending queue. The per-tick cap of 200 resets on each tick, so it does not limit total growth. The PATCH route also re-validates the stored value when the field is omitted, so out-of-range values already in the database would stay in effect.

## Decision
We will cap `queuePlanningHorizonMinutes` at 1440 minutes (24 hours) and stop clock-wheel fill once 1000 pending items exist across ticks (`MAX_PENDING_CLOCK_WHEEL_ITEMS=1000`). The horizon cap is enforced in `UpdateStationSettingsRequestSchema`, in the control-panel input, and again in `evaluateClockWheelFill` against the stored value, and migration `20261213120000` lowers stored values above 1440.

## Consequences
- Trade-off: Stations can no longer plan more than 24 hours ahead through settings, and any stored value above 1440 is lowered when the migration runs.
- Scheduler work per tick is bounded, because the pending queue cannot grow past 1000 items across ticks.
- The same limit is checked in three places (the shared schema, the panel, and the scheduler in `apps/api/src/scheduler/clockWheelEngine.ts`), so future changes to the cap must update all three.
- Trade-off: Stations that relied on a longer horizon will see different behavior after deployment and may need to be told about the change.
