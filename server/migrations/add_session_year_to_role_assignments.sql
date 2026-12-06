-- Migration: Add session_year column to professor_role_assignments
-- This allows tracking which session year each coordinator is assigned for

ALTER TABLE public.professor_role_assignments
ADD COLUMN IF NOT EXISTS session_year VARCHAR(4);

-- Create index for faster queries by session_year
CREATE INDEX IF NOT EXISTS idx_professor_role_assignments_session_year 
ON public.professor_role_assignments(session_year) 
WHERE is_active = TRUE;

-- Update existing records to set session_year based on effective_from year
-- This is a one-time migration for existing data
UPDATE public.professor_role_assignments
SET session_year = EXTRACT(YEAR FROM effective_from)::TEXT
WHERE session_year IS NULL;
