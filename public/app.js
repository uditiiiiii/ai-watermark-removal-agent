import { cloudImageUrl, cloudJobApi, downloadCloud } from './cloud-jobs.js';

const $ = selector => document.querySelector(selector);
let cloudMode = false;
let mode = 'images', selected = [], jobId = null, timer = null, uploading = false;
const picker = $('#picker'), start = $('#start'), drop = $('#dropZone');

function configurePicker() {
  picker.value = ''; selected = []; start.disabled = true; $('#selection').textContent = 'Nothing selected';
  picker.removeAttribute('webkitdirectory'); picker.removeAttribute('directory'); picker.multiple = mode !== 'zip';
  if (mode === 'folder') { picker.setAttribute('webkitdirectory', ''); picker.setAttribute('directory', ''); picker.accept = ''; $('#dropTitle').textContent = 'Choose a folder'; $('#dropHint').textContent = 'Nested folders and filenames are preserved'; }
  else if (mode === 'zip') { picker.accept = '.zip,application/zip'; $('#dropTitle').textContent = 'Choose a ZIP archive'; $('#dropHint').textContent = 'The archive is extracted locally with path-safety checks'; }
  else { picker.accept = 'image/*,.tif,.tiff,.bmp,.avif,.heic,.heif'; $('#dropTitle').textContent = 'Choose images'; $('#dropHint').textContent = 'JPG, PNG, WEBP, BMP, TIFF, AVIF or HEIC'; }
}
document.querySelectorAll('.tab').forEach(tab => tab.onclick = () => { document.querySelectorAll('.tab').forEach(t => t.classList.remove('active')); tab.classList.add('active'); mode = tab.dataset.mode; configurePicker(); });
picker.onchange = () => setFiles([...picker.files]);
function setFiles(files) { selected = mode === 'zip' ? files.slice(0, 1) : files; const bytes = selected.reduce((n, f) => n + f.size, 0); $('#selection').textContent = selected.length ? `${selected.length.toLocaleString()} file${selected.length === 1 ? '' : 's'} · ${(bytes / 1048576).toFixed(1)} MB` : 'Nothing selected'; start.disabled = uploading || !selected.length; }
for (const event of ['dragenter','dragover']) drop.addEventListener(event, e => { e.preventDefault(); drop.classList.add('drag'); });
for (const event of ['dragleave','drop']) drop.addEventListener(event, e => { e.preventDefault(); drop.classList.remove('drag'); });
drop.addEventListener('drop', e => setFiles([...e.dataTransfer.files]));

async function api(url, options) {
  if (cloudMode && url.startsWith('/api/jobs')) return cloudJobApi(url, options);
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
}
start.onclick = async () => {
  if (uploading || !selected.length) return;
  uploading = true;
  start.disabled = true; start.textContent = 'Uploading…';
  try {
    const form = new FormData(); form.append('mode', mode); form.append('name', selected[0].webkitRelativePath?.split('/')[0] || selected[0].name);
    form.append('paths', JSON.stringify(selected.map(f => f.webkitRelativePath || f.name)));
    selected.forEach(file => form.append('files', file, file.name));
    const job = await api('/api/jobs', { method: 'POST', body: form });
    await api(`/api/jobs/${job.id}/start`, { method: 'POST' });
    configurePicker();
    selectJob(job.id);
    await refreshHistory();
  } catch (error) { $('#selection').textContent = error.message; }
  finally {
    uploading = false;
    start.disabled = !selected.length;
    start.textContent = 'Start Processing';
  }
};
const phaseLabels = {
  ready: 'Ready', inventory: 'Scanning files', processing: 'Restoring images',
  paused: 'Paused', completed: 'Complete', failed: 'Failed'
};
const stageLabels = {
  uploading: 'Sending photos to Vercel',
  scanning: 'Scanning for the watermark',
  model_loading: 'Loading the LaMa model',
  restoring: 'Restoring the photo',
  checking: 'Checking for watermark traces',
  receiving: 'Receiving the restored photo'
};

async function refreshHistory() {
  const jobs = await api('/api/jobs');
  if (!jobs.length) return;
  const rows = jobs.map(job => {
    const button = document.createElement('button');
    button.className = 'secondary history-row';
    button.setAttribute('aria-pressed', String(job.id === jobId));
    const name = document.createElement('strong');
    const status = document.createElement('span');
    name.textContent = job.name;
    status.textContent = phaseLabels[job.phase] || job.phase;
    button.append(name, status);
    button.onclick = () => {
      selectJob(job.id);
      $('#progressPanel').scrollIntoView({ block: 'nearest' });
    };
    return button;
  });
  $('#historyList').replaceChildren(...rows);
}

function selectJob(id) {
  jobId = id;
  $('#progressPanel').classList.remove('hidden');
  $('#results').classList.add('hidden');
  $('#phase').textContent = 'Loading batch';
  updateMetrics();
  poll();
}

async function changePhase(action) {
  try {
    await api(`/api/jobs/${jobId}/${action}`, { method: 'POST' });
    poll();
  } catch (error) {
    $('#current').textContent = error.message;
  }
}

$('#pause').onclick = () => changePhase('pause');
$('#resume').onclick = () => changePhase('resume');

async function poll() {
  clearTimeout(timer);
  const id = jobId;
  if (!id) return;
  try {
    const job = await api(`/api/jobs/${id}`);
    if (id !== jobId) return;
    renderProgress(job);
    if (job.phase === 'completed') renderResults(job.report);
    if (['inventory', 'processing', 'paused'].includes(job.phase)) timer = setTimeout(poll, 1000);
    await refreshHistory();
  } catch (error) {
    if (id === jobId) $('#current').textContent = error.message;
  }
}

function updateMetrics(job = {}) {
  const report = job.report;
  $('#metricImages').textContent = report?.totalImagesFound ?? job.total ?? '—';
  $('#metricRestored').textContent = report?.successfullyProcessedImages ?? '—';
  $('#metricReview').textContent = report?.imagesRequiringManualReview ?? '—';
  $('#metricFailed').textContent = report?.failedImages ?? '—';
}

function renderProgress(job) {
  const total = job.total || 0;
  const done = job.completed || 0;
  const stage = job.phase === 'processing' && stageLabels[job.stage];
  $('#phase').textContent = stage || (phaseLabels[job.phase] || job.phase);
  $('#progressBar').style.width = `${total ? done / total * 100 : job.phase === 'completed' ? 100 : 0}%`;
  $('#count').textContent = `${done} / ${total}`;
  const elapsed = stage && job.stageStarted ? Math.max(0, Math.floor((Date.now() - job.stageStarted) / 1000)) : null;
  const detail = stage ? `Photo ${Math.min(done + 1, total)} of ${total} · ${job.current}${elapsed === null ? '' : ` · ${elapsed}s`}` : null;
  $('#current').textContent = job.error || detail || job.current || job.name;
  $('#pause').classList.toggle('hidden', !['inventory', 'processing'].includes(job.phase));
  $('#resume').classList.toggle('hidden', job.phase !== 'paused');
  updateMetrics(job);
}
function esc(value){return String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function fileUrl(side, relative){
  return cloudMode ? cloudImageUrl(jobId, side, relative) : `/api/jobs/${jobId}/file?side=${side}&path=${encodeURIComponent(relative)}`;
}
const inspector = $('#imageInspector');
const inspectorViewport = $('#inspectorViewport');
const inspectedImage = $('#inspectedImage');
let inspectedFile;

function showImageSide(side) {
  $('#showBefore').setAttribute('aria-pressed', String(side === 'input'));
  $('#showAfter').setAttribute('aria-pressed', String(side === 'output'));
  inspectedImage.src = fileUrl(side, inspectedFile);
  inspectedImage.alt = `${side === 'input' ? 'Before' : 'After'} restoration: ${inspectedFile}`;
}

$('#showBefore').onclick = () => showImageSide('input');
$('#showAfter').onclick = () => showImageSide('output');
$('#toggleZoom').onclick = () => {
  const zoomed = inspectorViewport.classList.toggle('actual-size');
  $('#toggleZoom').setAttribute('aria-pressed', String(zoomed));
  $('#toggleZoom').textContent = zoomed ? 'Fit to window' : '100% zoom';
  if (zoomed) {
    inspectorViewport.scrollTo(
      (inspectorViewport.scrollWidth - inspectorViewport.clientWidth) / 2,
      (inspectorViewport.scrollHeight - inspectorViewport.clientHeight) / 2
    );
  }
};
inspector.addEventListener('close', () => inspectedImage.removeAttribute('src'));

function openInspector(file) {
  inspectedFile = file;
  $('#inspectorTitle').textContent = file;
  inspectorViewport.classList.remove('actual-size');
  $('#toggleZoom').setAttribute('aria-pressed', 'false');
  $('#toggleZoom').textContent = '100% zoom';
  showImageSide('output');
  inspector.showModal();
  inspectorViewport.scrollTo(0, 0);
}

function renderResults(report) {
  $('#results').classList.remove('hidden'); $('#phase').textContent = 'Complete'; $('#pause').classList.add('hidden');
  $('#downloadZip').href = `/api/jobs/${jobId}/download`; $('#downloadAll').href = `/api/jobs/${jobId}/download`; $('#downloadReport').href = `/api/jobs/${jobId}/report`;
  if (cloudMode) {
    for (const [selector, kind] of [['#downloadZip', 'zip'], ['#downloadAll', 'zip'], ['#downloadReport', 'report']]) {
      const anchor = $(selector);
      anchor.href = '#results';
      anchor.onclick = event => {
        event.preventDefault();
        downloadCloud(jobId, kind).catch(error => { $('#current').textContent = error.message; });
      };
    }
  }
  const metrics = [['Images',report.totalImagesFound],['Watermarks',report.totalWatermarksDetected],['Processed',report.successfullyProcessedImages],['Manual review',report.imagesRequiringManualReview],['No watermark detected',report.imagesWithoutWatermarks],['Failed',report.failedImages],['Folders',report.totalFoldersScanned],['Seconds',report.totalProcessingTimeSeconds]];
  $('#stats').innerHTML = metrics.map(([label,value])=>`<div class="stat"><strong>${esc(value)}</strong><span>${esc(label)}</span></div>`).join('');
  const review = report.files.filter(f=>f.status==='manual_review'||f.status==='failed');
  $('#reviews').innerHTML = review.length ? `<details class="notice"><summary>${review.length} item(s) need attention</summary><ul>${review.map(f => `<li><strong>${esc(f.relativePath)}</strong> — ${esc(f.reason || f.error || 'Review this image.')}</li>`).join('')}</ul></details>` : '';
  const restored = report.files.filter(file => file.status === 'processed').slice(0, 12);
  $('#previews').innerHTML = restored.map((file, index) => {
    const name = esc(file.relativePath);
    return `<article class="preview">
      <div class="preview-head"><span title="${name}">${name}</span><span class="badge">${esc(file.method || 'Restored')}</span></div>
      <div class="compare">
        <figure><img loading="lazy" alt="" src="${fileUrl('input', file.relativePath)}"><figcaption>Before</figcaption></figure>
        <figure><img loading="lazy" alt="" src="${fileUrl('output', file.relativePath)}"><figcaption>After</figcaption></figure>
      </div>
      <button class="secondary inspect-button" data-index="${index}" aria-label="Inspect ${name} at full size">Inspect full size</button>
    </article>`;
  }).join('') || '<p class="selection">No automatically restored previews. Copies are included in the ZIP when the scan finds no confident match.</p>';
  $('#previews').querySelectorAll('.inspect-button').forEach(button => {
    button.onclick = () => openInspector(restored[Number(button.dataset.index)].relativePath);
  });
}

api('/api/restoration').then(({ advanced, cloud }) => {
  cloudMode = Boolean(cloud);
  if (cloudMode) {
    $('#pause').textContent = 'Pause after group';
    $('#restorationMethod').textContent = advanced
      ? 'LaMa enabled · Up to 4 MiB per image · Download results before closing this tab.'
      : 'LaMa is unavailable on this deployment.';
  } else {
    $('#restorationMethod').textContent = advanced ? 'Local LaMa inpainting enabled' : 'Basic restoration enabled. Local LaMa is unavailable.';
  }
  return refreshHistory();
}).catch(() => { $('#restorationMethod').textContent = 'Could not check the restoration engine.'; });
