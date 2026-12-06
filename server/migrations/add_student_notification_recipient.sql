ALTER TABLE public.notifications
  ALTER COLUMN recipient_professor_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS recipient_student_entry_number VARCHAR(50);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'fk_notification_student_recipient'
       AND conrelid = 'public.notifications'::regclass
  ) THEN
    ALTER TABLE public.notifications
      ADD CONSTRAINT fk_notification_student_recipient
      FOREIGN KEY (recipient_student_entry_number)
      REFERENCES public.student_login(entry_number);
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_notifications_student_recipient
  ON public.notifications (recipient_student_entry_number, created_at DESC)
  WHERE recipient_student_entry_number IS NOT NULL;
