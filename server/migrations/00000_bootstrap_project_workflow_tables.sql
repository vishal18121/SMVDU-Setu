-- =============================================================================
-- Bootstrap: base project submission tables (PREPARED — NOT APPLIED)
--
-- Several existing migrations only ALTER these tables (ADD COLUMN IF NOT EXISTS)
-- or require them in preflight checks, but no migration creates them:
--   add_project_mentor_allocation.sql            ALTERs project_submission_form1
--   add_project_submission_form2_details.sql     ALTERs project_submission_form2
--   expand_project_submission_form2_mentoring_fields.sql  ALTERs project_submission_form2
--   20261124_001_f03_3_project_panel_team_assignments.sql requires project_submission_form1
--   20261125_001_f03_6_form2_team_workflow.sql   requires project_submission_form2
--   20261130_001_best_project_selections.sql     requires form1 description/session_year
--
-- Full dependency-valid order and conflict review:
--   docs/project-workflow-migration-order.md
--
-- Run this BEFORE any of those migrations on a database where the tables are
-- missing. On a database where they already exist, every statement is a no-op.
--
-- Columns here are only those the live code writes or reads that no later
-- migration adds. Everything else is added by the dependent migrations.
--
-- Form-I window_id stores public.submission.submission_id (a Project FORM1
-- window); see projectMentorAllocation.js. There is intentionally no
-- project_form1_windows table: current code never reads or writes one.
--
-- External prerequisite NOT created here: public.mentor_table (legacy faculty
-- domain catalogue, read by projectMentorAllocation.js and required by
-- 20261130_001_best_project_selections.sql). Its schema must come from the
-- existing database.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.project_submission_form1 (
  id                  SERIAL       PRIMARY KEY,
  window_id           INTEGER,
  entry_number        VARCHAR(20)  NOT NULL,
  name                VARCHAR(150) NOT NULL,
  project_title       VARCHAR(255) NOT NULL,
  description         TEXT,
  project_area        VARCHAR(150),
  session_year        INTEGER      NOT NULL,
  team_name           VARCHAR(150),
  member2_name        VARCHAR(150),
  member2_entry       VARCHAR(20),
  submitted_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- Existing databases created from the original index.js DDL lack description;
-- the Form-I insert and the best-project preflight both require it.
ALTER TABLE public.project_submission_form1
  ADD COLUMN IF NOT EXISTS description TEXT;

CREATE TABLE IF NOT EXISTS public.project_submission_form2 (
  id                  SERIAL       PRIMARY KEY,
  entry_numbers       JSONB        NOT NULL DEFAULT '[]'::jsonb,
  submitted_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

COMMIT;
