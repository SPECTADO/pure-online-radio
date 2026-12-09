-- 0.8.2 (security review, CWE-400): the queue planning horizon is at most 24 hours (MAX_QUEUE_PLANNING_HORIZON_MINUTES
-- in packages/shared-types/src/dto/station.ts). A larger stored value is lowered to it; otherwise every later
-- PATCH /settings/station would be refused, since the route validates the stored value when the field is not sent.
UPDATE "StationSettings" SET "queuePlanningHorizonMinutes" = 1440 WHERE "queuePlanningHorizonMinutes" > 1440;
