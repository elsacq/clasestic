create table if not exists public.portal_video_files (
  id uuid primary key default gen_random_uuid(),
  video_id text not null references public.portal_videos (id) on delete cascade,
  file_path text not null unique,
  file_name text not null,
  file_kind text not null check (file_kind in ('excel', 'pdf')),
  created_at timestamptz not null default now()
);

create index if not exists portal_video_files_video_created_idx
  on public.portal_video_files (video_id, created_at, id);

insert into public.portal_video_files (video_id, file_path, file_name, file_kind, created_at)
select
  video.id,
  secret.exercise_path,
  video.exercise_filename,
  case
    when lower(video.exercise_filename) like '%.pdf' then 'pdf'
    else 'excel'
  end,
  video.created_at
from public.portal_videos as video
join public.portal_video_secrets as secret on secret.video_id = video.id
where video.has_exercise
  and secret.exercise_path is not null
  and video.exercise_filename is not null
on conflict (file_path) do nothing;

alter table public.portal_video_files enable row level security;

drop policy if exists "Admins can manage video files" on public.portal_video_files;
create policy "Admins can manage video files"
  on public.portal_video_files for all to authenticated
  using (public.portal_is_admin())
  with check (public.portal_is_admin());

drop policy if exists "Students can view files for their visible videos" on public.portal_video_files;
create policy "Students can view files for their visible videos"
  on public.portal_video_files for select to authenticated
  using (
    exists (
      select 1
      from public.portal_videos as video
      join public.portal_video_groups as video_group on video_group.video_id = video.id
      where video.id = public.portal_video_files.video_id
        and video.visible
        and public.portal_can_access_group(video_group.group_id)
    )
  );

grant select, insert, update, delete on public.portal_video_files to authenticated;
grant all on public.portal_video_files to service_role;
