alter table public.portal_video_files
  drop constraint if exists portal_video_files_file_kind_check;

alter table public.portal_video_files
  add constraint portal_video_files_file_kind_check
  check (file_kind in ('excel', 'pdf', 'zip'));
