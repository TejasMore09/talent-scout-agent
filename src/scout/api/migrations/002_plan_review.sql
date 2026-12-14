-- The opt-in plan review pause (Phase 8). Safe to run on every startup.

ALTER TABLE runs ADD COLUMN IF NOT EXISTS review_plan  BOOLEAN NOT NULL DEFAULT FALSE;  -- pause after planning
ALTER TABLE runs ADD COLUMN IF NOT EXISTS pending_plan JSONB;                           -- plan awaiting review
