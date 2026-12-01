alter table public.student_submissions
  add column if not exists archived_at timestamptz;

drop policy if exists "Students can view their own submissions"
  on public.student_submissions;
create policy "Students can view their own submissions"
  on public.student_submissions for select to authenticated
  using (
    student_id = public.portal_student_id()
    and archived_at is null
  );

create or replace function public.portal_set_submission_archived(
  target_submission_id uuid,
  should_archive boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_student_id text;
  target_video_id text;
begin
  if not public.portal_is_admin() then
    raise exception 'Se requieren permisos de administración.' using errcode = '42501';
  end if;

  select student_id, video_id
    into target_student_id, target_video_id
    from public.student_submissions
    where id = target_submission_id
    for update;

  if not found then
    raise exception 'No se encontró la entrega.' using errcode = 'P0002';
  end if;

  if should_archive then
    update public.student_submissions
      set archived_at = coalesce(archived_at, now())
      where id = target_submission_id;

    if not exists (
      select 1
      from public.student_submissions
      where student_id = target_student_id
        and video_id = target_video_id
        and archived_at is null
    ) then
      delete from public.portal_submission_slots
        where student_id = target_student_id
          and video_id = target_video_id;
    end if;
  else
    insert into public.portal_submission_slots (student_id, video_id)
      values (target_student_id, target_video_id)
      on conflict (student_id, video_id) do nothing;

    if not found then
      raise exception 'Ya existe otra entrega activa para este alumno y vídeo.'
        using errcode = '23505';
    end if;

    update public.student_submissions
      set archived_at = null
      where id = target_submission_id;
  end if;
end;
$$;

revoke all on function public.portal_set_submission_archived(uuid, boolean) from public;
grant execute on function public.portal_set_submission_archived(uuid, boolean) to authenticated;

create or replace function public.portal_release_submission_slot_after_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1
    from public.student_submissions
    where student_id = old.student_id
      and video_id = old.video_id
      and archived_at is null
  ) then
    delete from public.portal_submission_slots
      where student_id = old.student_id
        and video_id = old.video_id;
  end if;

  return old;
end;
$$;

revoke all on function public.portal_release_submission_slot_after_delete() from public;

drop trigger if exists portal_release_submission_slot_after_delete
  on public.student_submissions;
create trigger portal_release_submission_slot_after_delete
  after delete on public.student_submissions
  for each row
  execute function public.portal_release_submission_slot_after_delete();
