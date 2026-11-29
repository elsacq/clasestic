alter table public.student_submissions
  add column if not exists weekly_tutoring_requested boolean not null default false;
