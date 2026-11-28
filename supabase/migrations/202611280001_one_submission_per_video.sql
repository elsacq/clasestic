create table if not exists public.portal_submission_slots (
  student_id text not null references public.portal_students (id) on delete cascade,
  video_id text not null references public.portal_videos (id) on delete cascade,
  primary key (student_id, video_id)
);

insert into public.portal_submission_slots (student_id, video_id)
select distinct student_id, video_id
from public.student_submissions
on conflict (student_id, video_id) do nothing;

alter table public.portal_submission_slots enable row level security;
revoke all on public.portal_submission_slots from public, anon, authenticated, service_role;

create or replace function public.portal_prevent_duplicate_submission()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.portal_submission_slots (student_id, video_id)
  values (new.student_id, new.video_id)
  on conflict (student_id, video_id) do nothing;

  if not found then
    raise exception 'Ya has enviado un ejercicio para esta clase.'
      using errcode = '23505';
  end if;

  return new;
end;
$$;

revoke all on function public.portal_prevent_duplicate_submission() from public;

drop trigger if exists portal_prevent_duplicate_submission
  on public.student_submissions;

create trigger portal_prevent_duplicate_submission
  before insert on public.student_submissions
  for each row
  execute function public.portal_prevent_duplicate_submission();
