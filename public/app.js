const form = document.getElementById('extract-form');
const urlInput = document.getElementById('video-url');
const urlHelp = document.getElementById('url-help');
const language = document.getElementById('language');
const languageHelp = document.getElementById('language-help');
const extractBtn = document.getElementById('extract-btn');
const downloadBtn = document.getElementById('download-btn');
const retryBtn = document.getElementById('retry');
const errorText = document.getElementById('error-text');
const thumb = document.createElement('img');
thumb.alt = '';
thumb.width = 1280;
thumb.height = 720;
thumb.fetchPriority = 'high';
document.querySelector('.preview').prepend(thumb);
const videoIdEl = document.getElementById('video-id');
const durationEl = document.getElementById('duration');
const captionLangEl = document.getElementById('caption-lang');
const titleEl = document.getElementById('video-title');
const descEl = document.getElementById('video-desc');
const transcriptList = document.getElementById('transcript-lines');
const noTranscript = document.getElementById('no-transcript');
const extractionNotice = document.getElementById('extraction-notice');
const manifest = document.getElementById('manifest');
const qa = document.getElementById('qa');
const qaList = document.getElementById('qa-list');
const qaNotice = document.getElementById('qa-notice');

const ID_RE = /^[A-Za-z0-9_-]{11}$/;
const state = { data: null, qa: null, thumbBlob: null, thumbUrl: null, busy: false };

function videoIdFrom(value) {
  const raw = String(value || '').trim();
  if (ID_RE.test(raw)) return raw;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    try {
      parsed = new URL(`https://${raw}`);
    } catch {
      return null;
    }
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  let id = null;
  if (host === 'youtu.be') id = parsed.pathname.split('/').filter(Boolean)[0];
  else if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
    id = parsed.searchParams.get('v');
    if (!id) id = parsed.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/]+)/)?.[1] || null;
  }
  return id && ID_RE.test(id) ? id : null;
}

function setPhase(phase) {
  document.querySelectorAll('[data-state]').forEach((el) => {
    el.hidden = el.dataset.state !== phase;
    el.setAttribute('aria-hidden', String(el.hidden));
  });
}

function setPrimary(which) {
  extractBtn.classList.toggle('btn--primary', which === 'extract');
  extractBtn.classList.toggle('btn--quiet', which !== 'extract');
  downloadBtn.classList.toggle('btn--primary', which === 'download');
  downloadBtn.classList.toggle('btn--quiet', which !== 'download');
}

function setUrlError(message) {
  urlHelp.textContent = message || '';
  urlHelp.dataset.tone = message ? 'error' : '';
  urlInput.toggleAttribute('aria-invalid', Boolean(message));
  if (message) urlInput.setAttribute('aria-describedby', 'url-help');
}

function clockStamp(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function srtStamp(ms) {
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const millis = Math.floor(ms % 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

function durationLabel(seconds) {
  if (!seconds) return 'length unknown';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return h ? `${h}h ${m}m ${s}s` : `${m}m ${String(s).padStart(2, '0')}s`;
}

function transcriptText(data) {
  if (!data.transcript.length) return `${data.title}\n\nNo captions were available for this video.\n`;
  return `${data.title}\n${data.captionLanguage || ''}\n\n${data.transcript.map((line) => `[${clockStamp(line.startMs)}] ${line.text}`).join('\n')}\n`;
}

function srtText(data) {
  return data.transcript.map((line, index) => `${index + 1}\n${srtStamp(line.startMs)} --> ${srtStamp(line.startMs + line.durMs)}\n${line.text}\n`).join('\n');
}

async function readJson(response) {
  const text = await response.text();
  if (!text.trim()) throw new Error('The server returned an empty response. Try again in a minute.');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('The response could not be read. Try again in a minute.');
  }
}

function qaText(qa) {
  if (!qa || !qa.pairs.length) return 'No comments answered by the video publisher were found.\n';
  return qa.pairs.map((pair) => {
    const lines = [`Q: ${pair.question}`];
    for (const reply of pair.replies) {
      lines.push(`${reply.isOwner ? 'A (channel owner): ' : 'A: '}${reply.text}`);
    }
    return lines.join('\n');
  }).join('\n\n') + '\n';
}

async function loadComments(data) {
  if (state.qa?.id === data.id) return;
  state.qa = { id: data.id, pairs: [], notice: null };
  try {
    const params = new URLSearchParams({ url: data.id, channel: data.channelId || '' });
    const response = await fetch(`/api/comments?${params}`);
    const result = await readJson(response);
    if (!response.ok) throw new Error(result.error || 'Comments unavailable.');
    state.qa = result;
  } catch {
    state.qa = { id: data.id, pairs: [], notice: 'Comments could not be loaded for this video. Everything else is still ready.' };
  }
}

function renderQa() {
  qaList.replaceChildren();
  const pairs = state.qa?.pairs || [];
  for (const pair of pairs) {
    const item = document.createElement('li');
    const question = document.createElement('span');
    question.className = 'qa-q';
    question.textContent = `Q: ${pair.question}`;
    item.append(question);
    for (const reply of pair.replies) {
      const answer = document.createElement('span');
      answer.className = 'qa-a';
      answer.dataset.owner = String(Boolean(reply.isOwner));
      answer.textContent = `${reply.isOwner ? 'A (channel owner): ' : 'A: '}${reply.text}`;
      item.append(answer);
    }
    qaList.append(item);
  }
  qa.hidden = pairs.length === 0;
  qaNotice.hidden = !state.qa?.notice;
  qaNotice.textContent = state.qa?.notice || '';
}

function chosenParts() {
  return new Set([...form.querySelectorAll('input[name="part"]:checked')].map((input) => input.value));
}

function fileSizes(data) {
  const encode = (value) => new TextEncoder().encode(value).length;
  return {
    'thumbnail.jpg': state.thumbBlob ? state.thumbBlob.size : null,
    'title.txt': encode(`${data.title}\n`),
    'description.txt': encode(`${data.description}\n`),
    'transcript.txt': encode(transcriptText(data)),
    'transcript.srt': encode(srtText(data)),
    'qa.txt': encode(qaText(state.qa)),
  };
}

const MANIFEST_FILES = [
  ['thumbnail.jpg', 'thumbnail'],
  ['title.txt', 'title'],
  ['description.txt', 'description'],
  ['transcript.txt', 'transcript'],
  ['transcript.srt', 'srt'],
  ['qa.txt', 'qa'],
];

function renderManifest(data) {
  const sizes = fileSizes(data);
  const parts = chosenParts();
  manifest.replaceChildren();
  for (const [name, part] of MANIFEST_FILES) {
    if (!parts.has(part)) continue;
    const item = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = name;
    const size = document.createElement('span');
    size.className = 'size';
    size.textContent = sizes[name] == null ? 'unavailable' : `${(sizes[name] / 1024).toFixed(1)} kB`;
    item.append(label, size);
    manifest.append(item);
  }
}

function renderTranscript(data) {
  transcriptList.replaceChildren();
  for (const line of data.transcript) {
    const item = document.createElement('li');
    const stamp = document.createElement('time');
    stamp.textContent = clockStamp(line.startMs);
    const text = document.createElement('span');
    text.textContent = line.text;
    item.append(stamp, text);
    transcriptList.append(item);
  }
  noTranscript.hidden = data.transcript.length > 0 || Boolean(data.notice);
  extractionNotice.hidden = !data.notice;
  extractionNotice.textContent = data.notice || '';
}

function populateLanguages(data) {
  const previous = language.value;
  language.replaceChildren();
  const first = document.createElement('option');
  first.value = '';
  first.textContent = 'First available';
  language.append(first);

  const seen = new Set();
  for (const track of data.tracks) {
    if (seen.has(track.code)) continue;
    seen.add(track.code);
    const option = document.createElement('option');
    option.value = track.code;
    option.textContent = `${track.label}${track.generated ? ', auto generated' : ''}`;
    language.append(option);
  }
  language.disabled = data.tracks.length === 0;
  language.value = [...language.options].some((option) => option.value === previous) ? previous : (data.captionLanguage || '');
  languageHelp.textContent = data.tracks.length ? 'Choose a track to read its transcript.' : 'This video offers no caption tracks.';
}

async function loadThumbnail(data) {
  const previous = state.thumbUrl;
  state.thumbBlob = null;
  state.thumbUrl = null;

  const sources = [
    `https://i.ytimg.com/vi/${data.id}/maxresdefault.jpg`,
    `https://i.ytimg.com/vi/${data.id}/hqdefault.jpg`,
    `/api/thumb?id=${encodeURIComponent(data.id)}`,
  ];
  for (const source of sources) {
    try {
      const response = await fetch(source, { mode: 'cors' });
      if (!response.ok) continue;
      const blob = await response.blob();
      if (blob.size < 1000) continue;
      state.thumbBlob = blob;
      state.thumbUrl = URL.createObjectURL(blob);
      thumb.src = state.thumbUrl;
      break;
    } catch {
      // Try the next source.
    }
  }
  if (!state.thumbBlob) thumb.src = sources[1];
  if (previous) URL.revokeObjectURL(previous);
}

function render(data) {
  videoIdEl.textContent = data.id;
  durationEl.textContent = durationLabel(data.lengthSeconds);
  captionLangEl.textContent = data.captionLanguage || 'no captions';
  titleEl.textContent = data.title;
  descEl.textContent = data.description || 'No description was provided for this video.';
  renderTranscript(data);
  renderQa();
  renderManifest(data);
}

async function extract() {
  if (state.busy) return;
  const id = videoIdFrom(urlInput.value);
  if (!id) {
    setUrlError('Paste a full YouTube URL, a youtu.be link, or an 11-character video ID.');
    urlInput.focus();
    return;
  }
  setUrlError('');
  state.busy = true;
  extractBtn.disabled = true;
  extractBtn.setAttribute('aria-busy', 'true');
  extractBtn.textContent = 'Reading…';
  retryBtn.disabled = true;
  downloadBtn.disabled = true;
  setPhase('loading');

  try {
    const params = new URLSearchParams({ url: urlInput.value.trim(), lang: language.value });
    const response = await fetch(`${form.dataset.endpoint}?${params}`);
    const data = await readJson(response);
    if (!response.ok) throw new Error(data.error || 'Extraction failed. Try again in a minute.');
    state.data = data;
    populateLanguages(data);
    render(data);
    await Promise.all([loadThumbnail(data), loadComments(data)]);
    renderQa();
    renderManifest(data);
    setPrimary('download');
    downloadBtn.disabled = false;
    setPhase('full');
  } catch (error) {
    errorText.textContent = error.message || 'Extraction failed. Try again in a minute.';
    state.data = null;
    setPrimary('extract');
    downloadBtn.disabled = true;
    setPhase('error');
  } finally {
    state.busy = false;
    extractBtn.disabled = false;
    extractBtn.removeAttribute('aria-busy');
    extractBtn.textContent = 'Extract';
    retryBtn.disabled = false;
  }
}

async function download() {
  if (!state.data || state.busy) return;
  state.busy = true;
  downloadBtn.disabled = true;
  downloadBtn.setAttribute('aria-busy', 'true');
  downloadBtn.textContent = 'Building archive…';

  try {
    const files = {};
    const parts = chosenParts();
    const { strToU8, zipSync } = window.fflate;
    if (parts.has('title')) files['title.txt'] = strToU8(`${state.data.title}\n`);
    if (parts.has('description')) files['description.txt'] = strToU8(`${state.data.description}\n`);
    if (parts.has('transcript')) files['transcript.txt'] = strToU8(transcriptText(state.data));
    if (parts.has('srt')) files['transcript.srt'] = strToU8(srtText(state.data));
    if (parts.has('qa')) files['qa.txt'] = strToU8(qaText(state.qa));
    if (parts.has('thumbnail') && state.thumbBlob) {
      files['thumbnail.jpg'] = new Uint8Array(await state.thumbBlob.arrayBuffer());
    }

    const archive = zipSync(files, { level: 6 });
    const link = document.createElement('a');
    const archiveUrl = URL.createObjectURL(new Blob([archive], { type: 'application/zip' }));
    const slug = state.data.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
    link.href = archiveUrl;
    link.download = `${slug || 'video'}-${state.data.id}.zip`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(archiveUrl), 10000);
  } catch {
    errorText.textContent = 'The archive could not be built. Try the extraction again.';
    setPhase('error');
  } finally {
    state.busy = false;
    downloadBtn.disabled = false;
    downloadBtn.removeAttribute('aria-busy');
    downloadBtn.textContent = 'Download .zip';
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  extract();
});

form.querySelectorAll('input[name="part"]').forEach((input) => {
  input.addEventListener('change', () => {
    if (state.data) renderManifest(state.data);
  });
});

urlInput.addEventListener('input', () => {
  if (urlInput.getAttribute('aria-invalid') === 'true') setUrlError('');
});

language.addEventListener('change', () => {
  if (state.data && !state.busy) extract();
});

retryBtn.addEventListener('click', extract);
downloadBtn.addEventListener('click', download);
