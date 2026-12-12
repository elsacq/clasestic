window.App = window.App || {};

const PORTAL_BUCKET = 'portal-files';
const MAX_EXERCISE_SIZE = 25 * 1024 * 1024;
let portalClient = null;
let portalAdminUser = null;
let portalVideos = [];
let videoSubmissions = [];
let portalAdminGroups = [];

window.App.isPortalAdmin = false;

function getPortalClient() {
  if (portalClient) return portalClient;
  const config = window.PORTAL_CONFIG || {};
  if (!config.supabaseUrl || !config.supabaseAnonKey || !window.supabase?.createClient) return null;
  portalClient = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: { detectSessionInUrl: false },
  });
  return portalClient;
}

function showVideoMessage(elementId, message, isError = false) {
  const element = document.getElementById(elementId);
  if (!element) return;
  element.textContent = message;
  element.classList.toggle('portal-error', isError);
  element.classList.toggle('hidden', !message);
}

function setVideoAdminState(isAdmin) {
  window.App.isPortalAdmin = isAdmin;
  document.getElementById('videos-config-warning').classList.add('hidden');
  document.getElementById('videos-admin-login').classList.toggle('hidden', isAdmin);
  document.getElementById('videos-admin-panel').classList.toggle('hidden', !isAdmin);
  if (document.getElementById('tab-students').classList.contains('active')) {
    window.App.renderStudents();
  }
}

function portalErrorMessage(error) {
  return error?.message || 'No se pudo completar la operación. Revisa la conexión y vuelve a intentarlo.';
}

function clearAdminOAuthCallbackParams(url) {
  ['code', 'error', 'error_code', 'error_description', 'state'].forEach(param => {
    url.searchParams.delete(param);
  });
  const hashParams = new URLSearchParams(url.hash.slice(1));
  ['access_token', 'refresh_token', 'expires_in', 'expires_at', 'token_type', 'error', 'error_description', 'error_code', 'state']
    .forEach(param => hashParams.delete(param));
  url.hash = hashParams.toString();
  window.history.replaceState(null, document.title, `${url.pathname}${url.search}${url.hash}`);
}

async function completeAdminOAuthCallback(client) {
  const url = new URL(window.location.href);
  const hashParams = new URLSearchParams(url.hash.slice(1));
  const oauthError = url.searchParams.get('error_description')
    || url.searchParams.get('error')
    || hashParams.get('error_description')
    || hashParams.get('error');
  if (oauthError) {
    clearAdminOAuthCallbackParams(url);
    throw new Error(`Google no pudo completar el acceso: ${oauthError}`);
  }

  const code = url.searchParams.get('code');
  if (code) {
    const { error } = await client.auth.exchangeCodeForSession(code);
    clearAdminOAuthCallbackParams(url);
    if (error) {
      throw new Error(`Supabase no pudo validar el retorno de Google: ${error.message}`);
    }
    return;
  }

  const accessToken = hashParams.get('access_token');
  const refreshToken = hashParams.get('refresh_token');
  if (accessToken && refreshToken) {
    const { error } = await client.auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken,
    });
    clearAdminOAuthCallbackParams(url);
    if (error) {
      throw new Error(`Supabase no pudo guardar la sesión de Google: ${error.message}`);
    }
  }
}

async function portalFunctionErrorMessage(error) {
  const response = error?.context;
  if (!(response instanceof Response)) return portalErrorMessage(error);

  try {
    const body = await response.clone().json();
    if (typeof body?.error === 'string') return body.error;
    if (typeof body?.message === 'string') return body.message;
  } catch {
    // The function may return a non-JSON error response.
  }
  return `${portalErrorMessage(error)} (HTTP ${response.status})`;
}

async function loadAdminVideos() {
  const client = getPortalClient();
  const [groupsResult, videosResult, videoGroupsResult, secretsResult, videoFilesResult, submissionsResult, activityResult] = await Promise.all([
    client.from('portal_groups').select('id,name,enabled').order('name'),
    client.from('portal_videos').select('*').order('class_date', { ascending: false }),
    client.from('portal_video_groups').select('video_id,group_id'),
    client.from('portal_video_secrets').select('*'),
    client.from('portal_video_files').select('*').order('created_at').order('id'),
    client.from('student_submissions').select('*').order('uploaded_at', { ascending: false }),
    client.from('portal_access_logs').select('*').order('created_at', { ascending: false }).limit(100),
  ]);
  const error = groupsResult.error || videosResult.error || videoGroupsResult.error || secretsResult.error
    || videoFilesResult.error || submissionsResult.error || activityResult.error;
  if (error) throw error;
  videoSubmissions = submissionsResult.data || [];

  const groups = groupsResult.data || [];
  portalAdminGroups = groups;
  const previewGroupSelect = document.getElementById('portal-preview-group');
  const selectedPreviewGroup = previewGroupSelect.value;
  const activeGroups = groups.filter(group => group.enabled);
  previewGroupSelect.innerHTML = activeGroups.length
    ? activeGroups.map(group => `<option value="${window.App.escHtml(group.id)}">${window.App.escHtml(group.name)}</option>`).join('')
    : '<option value="">No hay grupos activos</option>';
  if (activeGroups.some(group => group.id === selectedPreviewGroup)) {
    previewGroupSelect.value = selectedPreviewGroup;
  }
  document.getElementById('btn-open-portal-preview').disabled = activeGroups.length === 0;
  const secretsByVideo = new Map((secretsResult.data || []).map(secret => [secret.video_id, secret]));
  const groupIdsByVideo = new Map();
  const filesByVideo = new Map();
  (videoGroupsResult.data || []).forEach(({ video_id: videoId, group_id: groupId }) => {
    if (!groupIdsByVideo.has(videoId)) groupIdsByVideo.set(videoId, []);
    groupIdsByVideo.get(videoId).push(groupId);
  });
  (videoFilesResult.data || []).forEach(file => {
    if (!filesByVideo.has(file.video_id)) filesByVideo.set(file.video_id, []);
    filesByVideo.get(file.video_id).push(file);
  });
  portalVideos = (videosResult.data || []).map(video => {
    const secret = secretsByVideo.get(video.id);
    const files = filesByVideo.get(video.id) || [];
    if (!files.length && video.has_exercise && secret?.exercise_path && video.exercise_filename) {
      files.push({
        id: null,
        video_id: video.id,
        file_path: secret.exercise_path,
        file_name: video.exercise_filename,
        file_kind: getVideoFileKind(video.exercise_filename),
      });
    }
    return {
      ...video,
      ...secret,
      files,
      group_ids: groupIdsByVideo.get(video.id) || [video.group_id],
      updated_at: video.updated_at,
      secret_updated_at: secret?.updated_at,
    };
  });
  const groupSelect = document.getElementById('video-groups');
  const selectedGroups = new Set(Array.from(groupSelect.selectedOptions, option => option.value));
  const editingVideo = portalVideos.find(video => video.id === document.getElementById('video-id').value);
  const availableGroups = groups.filter(group => group.enabled || editingVideo?.group_ids.includes(group.id));
  groupSelect.innerHTML = availableGroups.length
    ? availableGroups.map(group => `<option value="${window.App.escHtml(group.id)}" ${selectedGroups.has(group.id) || (!selectedGroups.size && editingVideo?.group_ids.includes(group.id)) ? 'selected' : ''} ${group.enabled ? '' : 'disabled'}>${window.App.escHtml(group.name)}${group.enabled ? '' : ' (inactivo)'}</option>`).join('')
    : '<option value="">Sin grupos sincronizados</option>';

  renderAdminVideos(portalVideos, groups);
  renderVideoSubmissions(videoSubmissions, groups);
  renderWeeklyTutoringRequests(videoSubmissions, groups);
  renderPortalActivity(activityResult.data || [], groups);
}

function renderPortalActivity(events, groups) {
  const list = document.getElementById('portal-access-logs');
  if (!events.length) {
    list.innerHTML = '<p class="form-hint">Todavía no hay clics ni descargas registrados.</p>';
    return;
  }
  const students = new Map(window.App.state.students.map(student => [student.id, student]));
  const videos = new Map(portalVideos.map(video => [video.id, video]));
  const groupNames = new Map(groups.map(group => [group.id, group.name]));
  const labels = {
    video_clicked: 'Clic en vídeo',
    exercise_downloaded: 'Descarga de material',
    submission_downloaded: 'Descarga de entrega',
  };
  list.innerHTML = `<div class="portal-activity-list">${events.map(event => {
    const video = videos.get(event.video_id);
    const videoGroups = (video?.group_ids || []).map(id => groupNames.get(id)).filter(Boolean).join(', ');
    return `<div class="portal-activity-row">
      <strong>${window.App.escHtml(students.get(event.student_id)?.name || 'Alumno no encontrado')}</strong>
      <span>${window.App.escHtml(labels[event.event_type] || event.event_type)} · ${window.App.escHtml(video?.title || 'Vídeo eliminado')} · ${window.App.escHtml(videoGroups)}</span>
      <time datetime="${window.App.escHtml(event.created_at)}">${new Date(event.created_at).toLocaleString('es-ES')}</time>
    </div>`;
  }).join('')}</div>`;
}

function renderAdminVideos(videos, groups) {
  const groupNames = new Map(groups.map(group => [group.id, group.name]));
  const list = document.getElementById('videos-admin-list');
  if (videos.length === 0) {
    list.innerHTML = '<div class="empty-state"><p>Aún no hay vídeos. Sincroniza los grupos y añade el primero.</p></div>';
    return;
  }
  list.innerHTML = videos.map(video => `
    <article class="card video-admin-card">
      <div>
        <h3>${window.App.escHtml(video.title)}</h3>
        <p class="form-hint">${window.App.escHtml(video.group_ids.map(id => groupNames.get(id) || 'Grupo eliminado').join(', '))} · ${window.App.fmtDate(video.class_date)} · ${video.visible ? 'Visible' : 'Oculto'}</p>
        ${renderCurrentVideoFiles(video)}
      </div>
      <div class="video-admin-actions">
        <button class="btn btn-sm btn-secondary" type="button" data-edit-video="${window.App.escHtml(video.id)}">Editar</button>
        <button class="btn btn-sm btn-danger" type="button" data-delete-video="${window.App.escHtml(video.id)}">Eliminar</button>
      </div>
    </article>`).join('');
}

function renderCurrentVideoFiles(video) {
  if (!video.files.length) return '<p class="form-hint">Sin archivos adjuntos</p>';
  return `<ul class="video-admin-file-list">${video.files.map(file => `
    <li>
      <span>${window.App.escHtml(file.file_name)}${file.file_kind === 'pdf' ? ' · PDF' : file.file_kind === 'zip' ? ' · ZIP' : ' · Excel'}</span>
      <button class="btn btn-sm btn-danger" type="button"
        data-remove-video-file="${window.App.escHtml(file.id || 'legacy')}"
        data-remove-video-id="${window.App.escHtml(video.id)}">Quitar</button>
    </li>`).join('')}</ul>`;
}

function renderVideoSubmissions(submissions, groups) {
  const list = document.getElementById('video-submissions-list');
  const filter = document.getElementById('video-submissions-filter').value;
  if (submissions.length === 0) {
    list.innerHTML = '<p class="form-hint">Todavía no se han entregado ejercicios.</p>';
    return;
  }
  const visibleSubmissions = submissions.filter(submission => {
    const archived = Boolean(submission.archived_at);
    if (filter === 'archived') return archived;
    if (archived) return false;
    if (filter === 'pending') return submission.grade === null;
    if (filter === 'graded') return submission.grade !== null;
    return true;
  });
  if (!visibleSubmissions.length) {
    const emptyMessages = {
      all: 'No hay entregas activas.',
      pending: 'No hay entregas pendientes de calificar.',
      graded: 'No hay entregas calificadas.',
      archived: 'No hay entregas archivadas.',
    };
    list.innerHTML = `<p class="form-hint">${emptyMessages[filter] || emptyMessages.all}</p>`;
    return;
  }
  const students = new Map(window.App.state.students.map(student => [student.id, student]));
  const videos = new Map(portalVideos.map(video => [video.id, video]));
  const groupNames = new Map(groups.map(group => [group.id, group.name]));
  list.innerHTML = visibleSubmissions.map(submission => {
    const student = students.get(submission.student_id);
    const video = videos.get(submission.video_id);
    const isArchived = Boolean(submission.archived_at);
    return `
      <form class="card video-submission-card" data-grade-submission="${window.App.escHtml(submission.id)}">
        <div class="video-submission-heading">
          <strong>${window.App.escHtml(student?.name || 'Alumno no encontrado')}</strong>
          <span>${window.App.escHtml(video?.title || 'Vídeo eliminado')} · ${window.App.escHtml((video?.group_ids || []).map(id => groupNames.get(id) || 'Grupo eliminado').join(', '))}</span>
          <small>${window.App.fmtDate(submission.uploaded_at?.slice(0, 10) || '')} · ${window.App.escHtml(submission.file_name)}</small>
          ${isArchived ? '<strong class="submission-archived-badge">Archivada</strong>' : ''}
          ${submission.weekly_tutoring_requested ? '<strong class="tutoring-request-badge">Solicita plaza en la tutoría semanal</strong>' : ''}
        </div>
        <div class="video-admin-actions">
          <button type="button" class="btn btn-sm btn-secondary" data-download-submission="${window.App.escHtml(submission.id)}">Descargar ejercicio</button>
          ${isArchived
            ? `<button type="button" class="btn btn-sm btn-secondary" data-restore-submission="${window.App.escHtml(submission.id)}">Restaurar</button>`
            : `<button type="button" class="btn btn-sm btn-secondary" data-archive-submission="${window.App.escHtml(submission.id)}">Archivar</button>`}
          <button type="button" class="btn btn-sm btn-danger" data-delete-submission="${window.App.escHtml(submission.id)}">Eliminar</button>
          ${isArchived ? '' : `<label class="grade-field">Nota
            <input name="grade" type="number" min="0" max="10" step="0.1" value="${submission.grade ?? ''}" placeholder="0-10" />
          </label>`}
        </div>
        ${isArchived ? '' : `<label class="form-group">Correcciones / comentarios
          <textarea name="feedback" rows="2" maxlength="4000">${window.App.escHtml(submission.feedback || '')}</textarea>
        </label>
        <button class="btn btn-sm btn-primary" type="submit">Guardar calificación</button>`}
      </form>`;
  }).join('');
}

function renderWeeklyTutoringRequests(submissions, groups) {
  const list = document.getElementById('weekly-tutoring-requests-list');
  const requests = submissions.filter(submission => submission.weekly_tutoring_requested && !submission.archived_at);
  if (!requests.length) {
    list.innerHTML = '<p class="form-hint">Todavía no hay solicitudes de tutoría.</p>';
    return;
  }
  const students = new Map(window.App.state.students.map(student => [student.id, student]));
  const videos = new Map(portalVideos.map(video => [video.id, video]));
  const groupNames = new Map(groups.map(group => [group.id, group.name]));
  const activeGroups = window.App.state.groups.filter(group => group.active !== false);
  list.innerHTML = `<div class="tutoring-request-list">${requests.map(submission => {
    const student = students.get(submission.student_id);
    const video = videos.get(submission.video_id);
    const videoGroupIds = new Set(video?.group_ids || []);
    const studentGroupNames = activeGroups
      .filter(group => videoGroupIds.has(group.id) && (group.studentIds || []).includes(submission.student_id))
      .map(group => groupNames.get(group.id) || group.name);
    const groupsLabel = studentGroupNames.length
      ? studentGroupNames.join(', ')
      : 'Grupo no identificado; revisa la asignación del alumno y el vídeo';
    return `<article class="tutoring-request-row">
      <strong>${window.App.escHtml(student?.name || 'Alumno no encontrado')}</strong>
      <span>${window.App.escHtml(groupsLabel)}</span>
      <span>${window.App.escHtml(video?.title || 'Vídeo eliminado')} · ${window.App.escHtml(submission.file_name)}</span>
      <small>${window.App.fmtDate(submission.uploaded_at?.slice(0, 10) || '')}</small>
    </article>`;
  }).join('')}</div>`;
}

function setVideosAdminView(view) {
  const isSubmissionsView = view === 'submissions';
  const managementPanel = document.getElementById('videos-management-view');
  const submissionsPanel = document.getElementById('videos-submissions-view');
  managementPanel.classList.toggle('hidden', isSubmissionsView);
  submissionsPanel.classList.toggle('hidden', !isSubmissionsView);
  managementPanel.setAttribute('aria-hidden', String(isSubmissionsView));
  submissionsPanel.setAttribute('aria-hidden', String(!isSubmissionsView));
  document.querySelectorAll('[data-videos-admin-view]').forEach(button => {
    const isActive = button.dataset.videosAdminView === view;
    button.classList.toggle('active', isActive);
    button.setAttribute('aria-selected', String(isActive));
  });
}

function getPortalEligibleStudents() {
  const groupedStudentIds = new Set(window.App.state.groups
    .filter(group => group.active !== false)
    .flatMap(group => group.studentIds || []));
  return window.App.state.students.filter(student =>
    student.active !== false && groupedStudentIds.has(student.id)
  );
}

function renderPortalAccounts() {
  const list = document.getElementById('portal-accounts-list');
  const groupsByStudent = new Map();
  window.App.state.groups.filter(group => group.active !== false).forEach(group => {
    (group.studentIds || []).forEach(studentId => {
      if (!groupsByStudent.has(studentId)) groupsByStudent.set(studentId, []);
      groupsByStudent.get(studentId).push(group.name);
    });
  });
  const students = getPortalEligibleStudents().sort((a, b) => a.name.localeCompare(b.name, 'es'));
  if (students.length === 0) {
    list.innerHTML = '<p class="form-hint">No hay alumnos activos asignados a grupos activos.</p>';
    return;
  }
  list.innerHTML = `<div class="portal-account-list">${students.map(student => {
    const email = student.email || '';
    return `<div class="portal-account-row">
      <div>
        <strong>${window.App.escHtml(student.name)}</strong>
        <span>${window.App.escHtml(email || 'Falta correo Google')} · ${window.App.escHtml((groupsByStudent.get(student.id) || []).join(', ') || 'Sin grupo')}</span>
      </div>
    </div>`;
  }).join('')}</div>`;
}

function resetVideoForm() {
  document.getElementById('video-form').reset();
  document.getElementById('video-id').value = '';
  document.getElementById('video-date').value = window.App.todayStr();
  document.getElementById('video-visible').checked = true;
  document.getElementById('video-form-title').textContent = 'Añadir vídeo';
  document.getElementById('video-current-file').textContent = '';
  document.getElementById('btn-video-cancel-edit').classList.add('hidden');
}

function editVideo(videoId) {
  const video = portalVideos.find(item => item.id === videoId);
  if (!video) return;
  setVideosAdminView('management');
  document.getElementById('video-id').value = video.id;
  Array.from(document.getElementById('video-groups').options).forEach(option => {
    option.selected = video.group_ids.includes(option.value);
  });
  document.getElementById('video-date').value = video.class_date;
  document.getElementById('video-title').value = video.title;
  document.getElementById('video-url').value = video.video_url;
  document.getElementById('video-password').value = video.video_password || '';
  document.getElementById('video-visible').checked = video.visible;
  document.getElementById('video-exercise-file').value = '';
  renderEditVideoFiles(video);
  document.getElementById('video-form-title').textContent = 'Editar vídeo';
  document.getElementById('btn-video-cancel-edit').classList.remove('hidden');
  document.getElementById('video-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderEditVideoFiles(video) {
  const container = document.getElementById('video-current-file');
  container.innerHTML = video.files.length
    ? `<span>Archivos actuales. Puedes quitar los que no necesites; los archivos nuevos se añadirán a los que queden.</span>${renderCurrentVideoFiles(video)}`
    : 'No hay archivos adjuntos.';
}

async function removeVideoAttachment(videoId, fileId) {
  const video = portalVideos.find(item => item.id === videoId);
  const file = video?.files.find(item => String(item.id || 'legacy') === fileId);
  if (!video || !file) {
    window.App.showToast('No se encontró el archivo adjunto. Actualiza la lista e inténtalo de nuevo.', 'error');
    return;
  }
  if (!window.confirm(`¿Quitar "${file.file_name}" del vídeo "${video.title}"? Los alumnos dejarán de poder descargarlo.`)) return;

  const client = getPortalClient();
  let filePath;
  if (file.id) {
    const metadataRemoval = await client.rpc('portal_remove_video_file', {
      target_file_id: file.id,
    });
    if (metadataRemoval.error) {
      window.App.showToast(`No se pudo quitar el adjunto: ${portalErrorMessage(metadataRemoval.error)}`, 'error');
      return;
    }
    filePath = metadataRemoval.data;
  } else {
    const legacyRemoval = await client.rpc('portal_remove_legacy_video_file', {
      target_video_id: videoId,
    });
    if (legacyRemoval.error) {
      window.App.showToast(`No se pudo quitar el adjunto: ${portalErrorMessage(legacyRemoval.error)}`, 'error');
      return;
    }
    filePath = legacyRemoval.data;
  }
  if (!filePath) {
    window.App.showToast('El adjunto se quitó de la lista, pero no se pudo determinar su ruta de almacenamiento.', 'error');
    return;
  }
  const storageRemoval = await client.storage.from(PORTAL_BUCKET).remove([filePath]);
  if (storageRemoval.error) {
    window.App.showToast(`El adjunto se quitó de la lista, pero no se pudo borrar del almacenamiento: ${portalErrorMessage(storageRemoval.error)}`, 'error');
  } else {
    window.App.showToast('Archivo adjunto eliminado', 'success');
  }

  try {
    await loadAdminVideos();
    const updatedVideo = portalVideos.find(item => item.id === videoId);
    if (updatedVideo && document.getElementById('video-id').value === videoId) {
      renderEditVideoFiles(updatedVideo);
    }
  } catch (error) {
    window.App.showToast(`El adjunto se quitó, pero no se pudo actualizar la lista: ${portalErrorMessage(error)}`, 'error');
  }
}

function validateVideoUrl(value) {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

async function restoreVideoSave(client, videoId, previous) {
  if (!previous) {
    const result = await client.from('portal_videos').delete().eq('id', videoId);
    return result.error ? [result.error] : [];
  }
  const results = await Promise.all([
    client.from('portal_videos').upsert({
      id: previous.id,
      group_id: previous.group_id,
      title: previous.title,
      class_date: previous.class_date,
      exercise_filename: previous.exercise_filename,
      has_exercise: previous.has_exercise,
      visible: previous.visible,
      created_at: previous.created_at,
      updated_at: previous.updated_at,
    }),
    previous.video_url
      ? client.from('portal_video_secrets').upsert({
        video_id: previous.id,
        video_url: previous.video_url,
        video_password: previous.video_password,
        exercise_path: previous.exercise_path,
        updated_at: previous.secret_updated_at || previous.updated_at,
      })
      : client.from('portal_video_secrets').delete().eq('video_id', previous.id),
    client.rpc('portal_set_video_groups', {
      target_video_id: previous.id,
      target_group_ids: previous.group_ids,
    }),
  ]);
  return results.filter(result => result.error).map(result => result.error);
}

function getSafeFileName(fileName) {
  return fileName.normalize('NFKD').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-120) || 'ejercicios.xlsx';
}

function getVideoFileKind(fileName) {
  if (/\.pdf$/i.test(fileName)) return 'pdf';
  if (/\.zip$/i.test(fileName)) return 'zip';
  return 'excel';
}

async function removeUploadedFiles(client, files) {
  if (!files.length) return '';
  const { error } = await client.storage.from(PORTAL_BUCKET).remove(files.map(file => file.file_path));
  return error ? ` No se pudieron limpiar los archivos subidos: ${portalErrorMessage(error)}` : '';
}

function rollbackErrorMessage(errors) {
  return errors.length
    ? ` No se pudo restaurar el vídeo anterior: ${errors.map(portalErrorMessage).join('; ')}`
    : '';
}

async function saveVideo(event) {
  event.preventDefault();
  const client = getPortalClient();
  const videoId = document.getElementById('video-id').value || crypto.randomUUID();
  const url = document.getElementById('video-url').value.trim();
  const files = Array.from(document.getElementById('video-exercise-file').files);
  if (!validateVideoUrl(url)) {
    window.App.showToast('El enlace del vídeo debe ser una URL segura HTTPS', 'error');
    return;
  }
  const invalidFile = files.find(file =>
    !/\.(xlsx|xls|pdf|zip)$/i.test(file.name) || file.size > MAX_EXERCISE_SIZE
  );
  if (invalidFile) {
    window.App.showToast(`"${invalidFile.name}" no es un Excel, PDF o ZIP válido de hasta 25 MB`, 'error');
    return;
  }
  const groupIds = Array.from(document.getElementById('video-groups').selectedOptions, option => option.value);
  if (!groupIds.length) {
    window.App.showToast('Selecciona al menos un grupo para el vídeo', 'error');
    return;
  }
  const current = portalVideos.find(item => item.id === videoId);
  const uploadedFiles = [];
  for (const file of files) {
    const filePath = `exercises/${videoId}/${crypto.randomUUID()}-${getSafeFileName(file.name)}`;
    const uploadResult = await client.storage.from(PORTAL_BUCKET).upload(filePath, file, {
      cacheControl: '3600',
      contentType: file.type || 'application/octet-stream',
      upsert: false,
    });
    if (uploadResult.error) {
      const cleanupMessage = await removeUploadedFiles(client, uploadedFiles);
      window.App.showToast(`No se pudo subir "${file.name}": ${portalErrorMessage(uploadResult.error)}${cleanupMessage}`, 'error');
      return;
    }
    uploadedFiles.push({
      id: crypto.randomUUID(),
      video_id: videoId,
      file_path: filePath,
      file_name: file.name,
      file_kind: getVideoFileKind(file.name),
    });
  }

  const allFiles = [...(current?.files || []), ...uploadedFiles];
  const primaryFile = allFiles[0] || null;
  const record = {
    id: videoId,
    group_id: groupIds[0],
    title: document.getElementById('video-title').value.trim(),
    class_date: document.getElementById('video-date').value,
    exercise_filename: primaryFile?.file_name || null,
    has_exercise: Boolean(primaryFile),
    visible: current ? document.getElementById('video-visible').checked : false,
    updated_at: new Date().toISOString(),
  };
  const secret = {
    video_id: videoId,
    video_url: url,
    video_password: document.getElementById('video-password').value.trim() || null,
    exercise_path: primaryFile?.file_path || null,
    updated_at: new Date().toISOString(),
  };
  const recordResult = await client.from('portal_videos').upsert(record);
  if (recordResult.error) {
    const cleanupMessage = await removeUploadedFiles(client, uploadedFiles);
    window.App.showToast(`No se pudo guardar el vídeo: ${portalErrorMessage(recordResult.error)}${cleanupMessage}`, 'error');
    return;
  }
  const secretResult = await client.from('portal_video_secrets').upsert(secret);
  if (secretResult.error) {
    const cleanupMessage = await removeUploadedFiles(client, uploadedFiles);
    const rollbackErrors = await restoreVideoSave(client, videoId, current);
    window.App.showToast(`No se pudo guardar el enlace seguro del vídeo: ${portalErrorMessage(secretResult.error)}${rollbackErrorMessage(rollbackErrors)}${cleanupMessage}`, 'error');
    return;
  }
  const groupResult = await client.rpc('portal_set_video_groups', {
    target_video_id: videoId,
    target_group_ids: groupIds,
  });
  if (groupResult.error) {
    const cleanupMessage = await removeUploadedFiles(client, uploadedFiles);
    const rollbackErrors = await restoreVideoSave(client, videoId, current);
    window.App.showToast(`No se pudieron asignar los grupos: ${portalErrorMessage(groupResult.error)}${rollbackErrorMessage(rollbackErrors)}${cleanupMessage}`, 'error');
    return;
  }
  if (uploadedFiles.length) {
    const filesResult = await client.from('portal_video_files').insert(uploadedFiles);
    if (filesResult.error) {
      const cleanupMessage = await removeUploadedFiles(client, uploadedFiles);
      const rollbackErrors = await restoreVideoSave(client, videoId, current);
      window.App.showToast(`No se pudieron guardar los adjuntos: ${portalErrorMessage(filesResult.error)}${rollbackErrorMessage(rollbackErrors)}${cleanupMessage}`, 'error');
      return;
    }
  }
  const visible = document.getElementById('video-visible').checked;
  const visibilityResult = await client.from('portal_videos')
    .update({ visible, updated_at: new Date().toISOString() }).eq('id', videoId);
  if (visibilityResult.error) {
    const metadataCleanup = uploadedFiles.length
      ? await client.from('portal_video_files').delete().in('id', uploadedFiles.map(file => file.id))
      : { error: null };
    const cleanupMessage = await removeUploadedFiles(client, uploadedFiles);
    const rollbackErrors = await restoreVideoSave(client, videoId, current);
    const metadataMessage = metadataCleanup.error
      ? ` No se pudieron retirar los metadatos de los nuevos adjuntos: ${portalErrorMessage(metadataCleanup.error)}`
      : '';
    window.App.showToast(`No se pudo publicar el vídeo: ${portalErrorMessage(visibilityResult.error)}${rollbackErrorMessage(rollbackErrors)}${metadataMessage}${cleanupMessage}`, 'error');
    return;
  }

  resetVideoForm();
  await loadAdminVideos();
  window.App.showToast('Vídeo guardado', 'success');
}

async function deleteVideo(videoId) {
  const video = portalVideos.find(item => item.id === videoId);
  if (!video || !window.confirm(`¿Eliminar "${video.title}"? No se podrá eliminar si ya tiene ejercicios entregados.`)) return;
  const client = getPortalClient();
  const filePaths = [...new Set((video.files || []).map(file => file.file_path).filter(Boolean))];
  const result = await client.from('portal_videos').delete().eq('id', videoId);
  if (result.error) {
    window.App.showToast(`No se pudo eliminar: ${portalErrorMessage(result.error)}`, 'error');
    return;
  }
  if (filePaths.length) {
    const removal = await client.storage.from(PORTAL_BUCKET).remove(filePaths);
    if (removal.error) window.App.showToast(`Vídeo eliminado, pero no se pudieron retirar todos los archivos: ${portalErrorMessage(removal.error)}`, 'error');
  }
  await loadAdminVideos();
  window.App.showToast('Vídeo eliminado', 'success');
}

async function syncPortalStudents() {
  const client = getPortalClient();
  const status = document.getElementById('portal-sync-status');
  status.textContent = 'Sincronizando correos y grupos...';
  try {
    const students = getPortalEligibleStudents();
    const studentIds = new Set(students.map(student => student.id));
    const { data, error } = await client.functions.invoke('manage-students', {
      body: {
        action: 'sync',
        students: students.map(student => ({
          id: student.id,
          name: student.name,
          email: student.email || '',
          active: student.active !== false,
        })),
        groups: window.App.state.groups.map(group => ({
          id: group.id,
          name: group.name,
          active: group.active !== false,
          studentIds: group.active !== false
            ? (group.studentIds || []).filter(studentId => studentIds.has(studentId))
            : [],
        })),
      },
    });
    if (error) throw error;
    const updated = data.results.filter(item => item.status === 'synced').length;
    const failures = data.results.filter(item => item.status === 'error');
    status.classList.toggle('portal-error', failures.length > 0);
    status.textContent = `${updated} alumnos activos con grupo sincronizados${failures.length ? `, ${failures.length} con error: ${failures.map(item => `${item.name}: ${item.message}`).join('; ')}` : ''}. Los alumnos entran con su cuenta de Google.`;
    renderPortalAccounts();
    await loadAdminVideos();
  } catch (error) {
    status.textContent = `Error al sincronizar: ${await portalFunctionErrorMessage(error)}`;
    status.classList.add('portal-error');
  }
}

async function downloadSubmission(submissionId) {
  const client = getPortalClient();
  const submission = document.querySelector(`[data-grade-submission="${CSS.escape(submissionId)}"]`);
  if (!submission) return;
  const { data, error } = await client.from('student_submissions').select('file_path,file_name').eq('id', submissionId).single();
  if (error) {
    window.App.showToast(`No se pudo abrir la entrega: ${portalErrorMessage(error)}`, 'error');
    return;
  }
  const signed = await client.storage.from(PORTAL_BUCKET).createSignedUrl(data.file_path, 300, { download: data.file_name });
  if (signed.error) {
    window.App.showToast(`No se pudo descargar la entrega: ${portalErrorMessage(signed.error)}`, 'error');
    return;
  }
  window.open(signed.data.signedUrl, '_blank', 'noopener,noreferrer');
}

async function setSubmissionArchived(submissionId, shouldArchive) {
  const { error } = await getPortalClient().rpc('portal_set_submission_archived', {
    target_submission_id: submissionId,
    should_archive: shouldArchive,
  });
  if (error) {
    window.App.showToast(`No se pudo ${shouldArchive ? 'archivar' : 'restaurar'} la entrega: ${portalErrorMessage(error)}`, 'error');
    return;
  }
  try {
    await loadAdminVideos();
    window.App.showToast(shouldArchive ? 'Entrega archivada' : 'Entrega restaurada', 'success');
  } catch (error) {
    window.App.showToast(`La entrega se actualizó, pero no se pudo refrescar el listado: ${portalErrorMessage(error)}`, 'error');
  }
}

async function deleteSubmission(submissionId) {
  const submission = videoSubmissions.find(item => item.id === submissionId);
  if (!submission) return;
  const student = window.App.state.students.find(item => item.id === submission.student_id);
  const video = portalVideos.find(item => item.id === submission.video_id);
  const label = `${student?.name || 'este alumno'} · ${video?.title || 'este vídeo'} · ${submission.file_name}`;
  if (!window.confirm(`¿Eliminar permanentemente la entrega de ${label}? Esta acción no se puede deshacer.`)) return;

  const client = getPortalClient();
  const result = await client.from('student_submissions')
    .delete().eq('id', submissionId).select('file_path').single();
  if (result.error) {
    window.App.showToast(`No se pudo eliminar la entrega: ${portalErrorMessage(result.error)}`, 'error');
    return;
  }
  const removal = await client.storage.from(PORTAL_BUCKET).remove([result.data.file_path]);
  try {
    await loadAdminVideos();
  } catch (error) {
    window.App.showToast(`La entrega se eliminó, pero no se pudo refrescar el listado: ${portalErrorMessage(error)}`, 'error');
    return;
  }
  if (removal.error) {
    window.App.showToast(`La entrega se eliminó, pero no se pudo borrar su archivo de Storage: ${portalErrorMessage(removal.error)}`, 'error');
    return;
  }
  window.App.showToast('Entrega y archivo eliminados', 'success');
}

async function saveSubmissionGrade(event) {
  event.preventDefault();
  const form = event.target;
  const gradeValue = form.elements.grade.value.trim();
  const grade = gradeValue === '' ? null : Number(gradeValue);
  if (grade !== null && (!Number.isFinite(grade) || grade < 0 || grade > 10)) {
    window.App.showToast('La nota debe estar entre 0 y 10', 'error');
    return;
  }
  const result = await getPortalClient().from('student_submissions').update({
    grade,
    feedback: form.elements.feedback.value.trim() || null,
    graded_at: grade !== null || form.elements.feedback.value.trim() ? new Date().toISOString() : null,
  }).eq('id', form.dataset.gradeSubmission);
  if (result.error) {
    window.App.showToast(`No se pudo guardar la corrección: ${portalErrorMessage(result.error)}`, 'error');
    return;
  }
  try {
    await loadAdminVideos();
    window.App.showToast('Calificación guardada', 'success');
  } catch (error) {
    window.App.showToast(`Calificación guardada, pero no se pudo actualizar el listado: ${portalErrorMessage(error)}`, 'error');
  }
}

async function signInVideoAdmin(event) {
  event.preventDefault();
  const client = getPortalClient();
  showVideoMessage('videos-admin-login-error', '');
  sessionStorage.setItem('clasestic-oauth-return-tab', 'videos');
  try {
    const { error } = await client.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.href,
        queryParams: { prompt: 'select_account' },
      },
    });
    if (error) {
      sessionStorage.removeItem('clasestic-oauth-return-tab');
      showVideoMessage('videos-admin-login-error', portalErrorMessage(error), true);
    }
  } catch (error) {
    sessionStorage.removeItem('clasestic-oauth-return-tab');
    showVideoMessage('videos-admin-login-error', portalErrorMessage(error), true);
    return;
  }
}

async function restoreVideoAdminSession() {
  const client = getPortalClient();
  if (!client) return;
  await completeAdminOAuthCallback(client);
  const { data, error } = await client.auth.getSession();
  if (error) throw error;
  if (!data.session) {
    if (sessionStorage.getItem('clasestic-oauth-return-tab') === 'videos') {
      const callbackParams = new URLSearchParams(window.location.search);
      const hashParams = new URLSearchParams(window.location.hash.slice(1));
      const oauthError = callbackParams.get('error_description')
        || callbackParams.get('error')
        || hashParams.get('error_description')
        || hashParams.get('error');
      showVideoMessage(
        'videos-admin-login-error',
        oauthError
          ? `Google no pudo completar el acceso: ${oauthError}`
          : 'El retorno de Google no incluye un código ni una sesión. Revisa en Supabase → Authentication → URL Configuration que la URL de GitHub Pages esté en Redirect URLs y en la configuración de Google que la callback sea la de este proyecto.',
        true,
      );
      sessionStorage.removeItem('clasestic-oauth-return-tab');
    }
    return;
  }
  sessionStorage.removeItem('clasestic-oauth-return-tab');
  const admin = await client.from('portal_admins').select('user_id').eq('user_id', data.session.user.id).maybeSingle();
  if (admin.error) throw admin.error;
  if (!admin.data) {
    await client.auth.signOut();
    showVideoMessage('videos-admin-login-error', 'La cuenta de Google no tiene permisos de administración. Añádela a portal_admins en Supabase.', true);
    return;
  }
  portalAdminUser = data.session.user;
  setVideoAdminState(true);
  renderPortalAccounts();
  const portalBaseUrl = new URL('portal/index.html', window.location.href).href;
  document.getElementById('videos-portal-url').innerHTML = `Portal: <a href="${window.App.escHtml(portalBaseUrl)}" target="_blank" rel="noopener noreferrer">${window.App.escHtml(portalBaseUrl)}</a>`;
  await loadAdminVideos();
}

window.App.renderVideos = async function() {
  const client = getPortalClient();
  if (!client) {
    document.getElementById('videos-config-warning').classList.remove('hidden');
    document.getElementById('videos-admin-login').classList.add('hidden');
    document.getElementById('videos-admin-panel').classList.add('hidden');
    return;
  }
  if (!portalAdminUser) {
    document.getElementById('videos-admin-login').classList.remove('hidden');
    document.getElementById('videos-admin-panel').classList.add('hidden');
    try {
      await restoreVideoAdminSession();
    } catch (error) {
      sessionStorage.removeItem('clasestic-oauth-return-tab');
      showVideoMessage('videos-admin-login-error', portalErrorMessage(error), true);
    }
    return;
  }
  try {
    await loadAdminVideos();
  } catch (error) {
    window.App.showToast(`No se pudo cargar el catálogo: ${portalErrorMessage(error)}`, 'error');
  }
};

window.App.initVideoEvents = function() {
  setVideosAdminView('management');
  const client = getPortalClient();
  if (!client) {
    document.getElementById('videos-config-warning').classList.remove('hidden');
    return;
  }
  document.querySelectorAll('[data-videos-admin-view]').forEach(button => {
    button.addEventListener('click', () => setVideosAdminView(button.dataset.videosAdminView));
    button.addEventListener('keydown', event => {
      const buttons = Array.from(document.querySelectorAll('[data-videos-admin-view]'));
      const index = buttons.indexOf(button);
      let nextIndex = index;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (index + 1) % buttons.length;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = (index - 1 + buttons.length) % buttons.length;
      if (event.key === 'Home') nextIndex = 0;
      if (event.key === 'End') nextIndex = buttons.length - 1;
      if (nextIndex !== index) {
        event.preventDefault();
        buttons[nextIndex].focus();
        setVideosAdminView(buttons[nextIndex].dataset.videosAdminView);
      }
    });
  });
  document.getElementById('videos-admin-login-form').addEventListener('submit', signInVideoAdmin);
  document.getElementById('video-form').addEventListener('submit', saveVideo);
  document.getElementById('videos-admin-list').addEventListener('click', event => {
    const button = event.target.closest('[data-remove-video-file]');
    if (!button) return;
    button.disabled = true;
    removeVideoAttachment(button.dataset.removeVideoId, button.dataset.removeVideoFile)
      .catch(error => window.App.showToast(`No se pudo quitar el adjunto: ${portalErrorMessage(error)}`, 'error'))
      .finally(() => {
        if (button.isConnected) button.disabled = false;
      });
  });
  document.getElementById('video-current-file').addEventListener('click', event => {
    const button = event.target.closest('[data-remove-video-file]');
    if (!button) return;
    button.disabled = true;
    removeVideoAttachment(button.dataset.removeVideoId, button.dataset.removeVideoFile)
      .catch(error => window.App.showToast(`No se pudo quitar el adjunto: ${portalErrorMessage(error)}`, 'error'))
      .finally(() => {
        if (button.isConnected) button.disabled = false;
      });
  });
  document.getElementById('video-exercise-file').addEventListener('change', event => {
    const videoId = document.getElementById('video-id').value;
    const existingFiles = portalVideos.find(video => video.id === videoId)?.files || [];
    const selectedFiles = Array.from(event.currentTarget.files);
    const messages = [];
    if (existingFiles.length) {
      messages.push(`Archivos actuales: ${existingFiles.map(file => file.file_name).join(', ')}.`);
    }
    if (selectedFiles.length) {
      messages.push(`Se añadirán: ${selectedFiles.map(file => file.name).join(', ')}.`);
    }
    document.getElementById('video-current-file').textContent = messages.join(' ') || 'No hay archivos adjuntos.';
  });
  document.getElementById('btn-video-cancel-edit').addEventListener('click', resetVideoForm);
  document.getElementById('btn-sync-portal-students').addEventListener('click', syncPortalStudents);
  document.getElementById('btn-refresh-portal-activity').addEventListener('click', async () => {
    try {
      await loadAdminVideos();
    } catch (error) {
      window.App.showToast(`No se pudo actualizar la actividad: ${portalErrorMessage(error)}`, 'error');
    }
  });
  document.getElementById('btn-test-submission-email').addEventListener('click', async event => {
    const button = event.currentTarget;
    const status = document.getElementById('submission-email-test-status');
    button.disabled = true;
    status.textContent = 'Enviando email de prueba…';
    try {
      const { error } = await client.functions.invoke('notify-submission', { body: { action: 'test' } });
      if (error) throw new Error(await portalFunctionErrorMessage(error));
      status.textContent = 'Email de prueba enviado. Comprueba la bandeja de entrada y la carpeta de spam.';
    } catch (error) {
      status.textContent = `No se pudo enviar el email de prueba: ${portalErrorMessage(error)}`;
      window.App.showToast(status.textContent, 'error');
    } finally {
      button.disabled = false;
    }
  });
  document.getElementById('btn-open-portal-preview').addEventListener('click', () => {
    const groupId = document.getElementById('portal-preview-group').value;
    if (!groupId) {
      window.App.showToast('Selecciona un grupo para abrir la vista previa', 'error');
      return;
    }
    const previewUrl = new URL('portal/index.html', window.location.href);
    previewUrl.searchParams.set('preview_group', groupId);
    previewUrl.searchParams.set('preview_ui', '20261208-2');
    window.open(previewUrl.href, '_blank', 'noopener');
  });
  document.getElementById('btn-videos-admin-logout').addEventListener('click', async () => {
    const { error } = await client.auth.signOut();
    if (error) {
      window.App.showToast(`No se pudo cerrar sesión: ${portalErrorMessage(error)}`, 'error');
      return;
    }
    portalAdminUser = null;
    setVideoAdminState(false);
    portalVideos = [];
  });
  document.getElementById('videos-admin-list').addEventListener('click', async event => {
    const editButton = event.target.closest('[data-edit-video]');
    const deleteButton = event.target.closest('[data-delete-video]');
    if (editButton) editVideo(editButton.dataset.editVideo);
    if (deleteButton) await deleteVideo(deleteButton.dataset.deleteVideo);
  });
  document.getElementById('video-submissions-list').addEventListener('click', event => {
    const downloadButton = event.target.closest('[data-download-submission]');
    if (downloadButton) downloadSubmission(downloadButton.dataset.downloadSubmission);
    const archiveButton = event.target.closest('[data-archive-submission]');
    if (archiveButton) setSubmissionArchived(archiveButton.dataset.archiveSubmission, true);
    const restoreButton = event.target.closest('[data-restore-submission]');
    if (restoreButton) setSubmissionArchived(restoreButton.dataset.restoreSubmission, false);
    const deleteButton = event.target.closest('[data-delete-submission]');
    if (deleteButton) deleteSubmission(deleteButton.dataset.deleteSubmission);
  });
  document.getElementById('video-submissions-filter').addEventListener('change', () => {
    renderVideoSubmissions(videoSubmissions, portalAdminGroups);
  });
  document.getElementById('video-submissions-list').addEventListener('submit', saveSubmissionGrade);
};
