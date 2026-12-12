create or replace function public.portal_remove_video_file(target_file_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  removed_file public.portal_video_files%rowtype;
  next_file public.portal_video_files%rowtype;
begin
  if not public.portal_is_admin() then
    raise exception 'Se requieren permisos de administración.' using errcode = '42501';
  end if;

  select * into removed_file
  from public.portal_video_files
  where id = target_file_id
  for update;

  if not found then
    raise exception 'No se encontró el archivo adjunto.' using errcode = 'P0002';
  end if;

  delete from public.portal_video_files where id = target_file_id;

  select * into next_file
  from public.portal_video_files
  where video_id = removed_file.video_id
  order by created_at, id
  limit 1;

  update public.portal_videos
  set exercise_filename = next_file.file_name,
      has_exercise = next_file.id is not null,
      updated_at = now()
  where id = removed_file.video_id;

  update public.portal_video_secrets
  set exercise_path = next_file.file_path,
      updated_at = now()
  where video_id = removed_file.video_id;

  return removed_file.file_path;
end;
$$;

revoke all on function public.portal_remove_video_file(uuid) from public;
grant execute on function public.portal_remove_video_file(uuid) to authenticated;

create or replace function public.portal_remove_legacy_video_file(target_video_id text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  removed_path text;
begin
  if not public.portal_is_admin() then
    raise exception 'Se requieren permisos de administración.' using errcode = '42501';
  end if;

  if exists (
    select 1 from public.portal_video_files
    where video_id = target_video_id
  ) then
    raise exception 'El vídeo ya tiene archivos adjuntos registrados. Actualiza la lista e inténtalo de nuevo.'
      using errcode = '55000';
  end if;

  select secret.exercise_path into removed_path
  from public.portal_videos as video
  join public.portal_video_secrets as secret on secret.video_id = video.id
  where video.id = target_video_id
    and video.has_exercise
    and secret.exercise_path is not null
  for update of video, secret;

  if removed_path is null then
    raise exception 'No se encontró el archivo adjunto.' using errcode = 'P0002';
  end if;

  update public.portal_videos
  set exercise_filename = null,
      has_exercise = false,
      updated_at = now()
  where id = target_video_id;

  update public.portal_video_secrets
  set exercise_path = null,
      updated_at = now()
  where video_id = target_video_id;

  return removed_path;
end;
$$;

revoke all on function public.portal_remove_legacy_video_file(text) from public;
grant execute on function public.portal_remove_legacy_video_file(text) to authenticated;
