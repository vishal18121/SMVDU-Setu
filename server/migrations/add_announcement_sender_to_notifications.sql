ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS sender_professor_id VARCHAR(10)
  REFERENCES public.professor_login(professor_id);
