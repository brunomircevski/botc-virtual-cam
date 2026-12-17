const ext = globalThis.browser ?? globalThis.chrome;

const DEFAULTS = {
  enabled: true,
  fit: 'cover',
  bg: '#000000',
  preferVirtual: false,
  source: 'image',
  targetFps: 15,
  image: null,
  videoMeta: null,
};

const PREVIEW_AHEAD = 6;
const PREVIEW_BEHIND = 2;

const $ = (id) => document.getElementById(id);
const ctx = $('preview').getContext('2d');

let state = { ...DEFAULTS };
let previewImg = null;
let imageLoadSeq = 0;
let previewAnim = null; // { urls: string[], fps, start, cache: Map, lastReady }
let animRafId = null;
let activeAbort = null;
let bgDebounceTimer = null;

function setStatus(msg) {
  $('status').textContent = msg;
}

function setProgress(current, total) {
  const row = $('progressRow');
  const bar = $('progress');
  if (total > 0) {
    row.classList.add('active');
    bar.max = total;
    bar.value = current;
  } else {
    row.classList.remove('active');
    bar.value = 0;
  }
}

function setBusy(isBusy) {
  $('pickFile').disabled = isBusy;
  $('clearBtn').disabled = isBusy;
  $('srcImageBtn').disabled = isBusy;
  $('srcVideoBtn').disabled = isBusy;
  $('fps15Btn').disabled = isBusy;
  $('fps30Btn').disabled = isBusy;
}

function createPreviewPlayer(urls, fps) {
  const player = {
    urls,
    fps: fps || 15,
    start: performance.now(),
    cache: new Map(),
    lastReady: null,
  };

  const ensure = (idx) => {
    if (player.cache.has(idx)) return player.cache.get(idx);
    const el = new Image();
    el.onload = () => {
      if (!player.lastReady) player.lastReady = el;
    };
    el.src = urls[idx];
    player.cache.set(idx, el);
    return el;
  };

  const preload = Math.min(urls.length, PREVIEW_AHEAD + 1);
  for (let i = 0; i < preload; i++) ensure(i);

  player.getFrame = () => {
    const len = urls.length;
    if (!len) return null;
    const idx = Math.floor(((performance.now() - player.start) * player.fps) / 1000) % len;

    const keep = new Set();
    for (let off = -PREVIEW_BEHIND; off <= PREVIEW_AHEAD; off++) {
      const k = (idx + off + len) % len;
      keep.add(k);
      if (off >= 0) ensure(k);
    }
    if (player.cache.size > keep.size + 4) {
      for (const k of player.cache.keys()) {
        if (!keep.has(k)) player.cache.delete(k);
      }
    }

    const candidate = player.cache.get(idx);
    if (candidate && candidate.complete && candidate.naturalWidth) {
      player.lastReady = candidate;
      return candidate;
    }
    return player.lastReady;
  };

  return player;
}

function currentSource() {
  if (state.source === 'video') {
    return previewAnim ? previewAnim.getFrame() : null;
  }
  return previewImg && previewImg.complete && previewImg.naturalWidth ? previewImg : null;
}

function drawPreview() {
  const w = 480;
  const h = 480;
  ctx.fillStyle = state.bg || '#000000';
  ctx.fillRect(0, 0, w, h);

  const src = currentSource();
  if (src && src.naturalWidth) {
    const scale =
      state.fit === 'contain'
        ? Math.min(w / src.naturalWidth, h / src.naturalHeight)
        : Math.max(w / src.naturalWidth, h / src.naturalHeight);
    const dw = src.naturalWidth * scale;
    const dh = src.naturalHeight * scale;
    ctx.drawImage(src, (w - dw) / 2, (h - dh) / 2, dw, dh);
  } else {
    ctx.fillStyle = '#8a8f98';
    ctx.font = '600 24px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(state.source === 'video' ? 'No video selected' : 'No image selected', w / 2, h / 2);
  }
}

function syncPreviewLoop() {
  const shouldAnimate = state.source === 'video' && Boolean(previewAnim && previewAnim.urls.length);
  if (shouldAnimate && animRafId === null) {
    const step = () => {
      if (state.source !== 'video' || !previewAnim || !previewAnim.urls.length) {
        animRafId = null;
        drawPreview();
        return;
      }
      drawPreview();
      animRafId = requestAnimationFrame(step);
    };
    animRafId = requestAnimationFrame(step);
  } else if (!shouldAnimate) {
    if (animRafId !== null) {
      cancelAnimationFrame(animRafId);
      animRafId = null;
    }
    drawPreview();
  }
}

function loadImagePreview(imageObj) {
  const seq = ++imageLoadSeq;
  previewImg = null;
  if (!imageObj || !imageObj.dataUrl) {
    syncPreviewLoop();
    return;
  }
  const el = new Image();
  el.onload = () => {
    if (seq !== imageLoadSeq) return;
    previewImg = el;
    syncPreviewLoop();
  };
  el.onerror = () => {
    if (seq !== imageLoadSeq) return;
    previewImg = null;
    syncPreviewLoop();
  };
  el.src = imageObj.dataUrl;
}

function loadVideoPreview(meta, frames) {
  previewAnim = null;
  if (!meta || !Array.isArray(frames) || !frames.length) {
    syncPreviewLoop();
    return;
  }
  previewAnim = createPreviewPlayer(frames, meta.fps || 15);
  syncPreviewLoop();
}

function formatSummary() {
  if (state.source === 'video' && state.videoMeta) {
    const m = state.videoMeta;
    const parts = [
      `${m.name}`,
      `${m.sourceWidth}×${m.sourceHeight}`,
      `${m.duration.toFixed(1)}s`,
      `${m.fps} fps`,
    ];
    if (m.truncated) parts.push('trimmed to 60s');
    return parts.join(' · ');
  }
  if (state.source === 'image' && state.image) {
    const im = state.image;
    return `${im.name} · ${im.sourceWidth}×${im.sourceHeight}`;
  }
  return 'Drop an image, GIF, or video onto the preview, or click Choose file.';
}

function refreshUI() {
  const badge = $('badge');
  badge.textContent = state.enabled ? 'Active' : 'Off';
  badge.classList.toggle('off', !state.enabled);

  $('enabled').checked = state.enabled;
  $('preferVirtual').checked = state.preferVirtual;
  $('bg').value = state.bg;
  $('bgHex').textContent = state.bg.toUpperCase();

  const imgBtn = $('srcImageBtn');
  const vidBtn = $('srcVideoBtn');
  imgBtn.classList.toggle('active', state.source === 'image');
  vidBtn.classList.toggle('active', state.source === 'video');
  imgBtn.classList.toggle('empty', !state.image);
  vidBtn.classList.toggle('empty', !state.videoMeta);

  $('fitCoverBtn').classList.toggle('active', state.fit === 'cover');
  $('fitContainBtn').classList.toggle('active', state.fit === 'contain');

  $('fps15Btn').classList.toggle('active', state.targetFps !== 30);
  $('fps30Btn').classList.toggle('active', state.targetFps === 30);

  const hasCurrent = state.source === 'video' ? Boolean(state.videoMeta) : Boolean(state.image);
  $('clearBtn').disabled = !hasCurrent || Boolean(activeAbort);
  syncPreviewLoop();
}

async function savePatch(patch) {
  await ext.storage.local.set(patch);
  state = { ...state, ...patch };
  refreshUI();
}

async function handleFile(file) {
  if (!file) return;
  if (activeAbort) activeAbort.abort();
  const controller = new AbortController();
  activeAbort = controller;

  setBusy(true);
  setStatus(`Processing "${file.name}"…`);
  setProgress(0, 0);

  try {
    const result = await processMediaFile(
      file,
      (done, total) => {
        if (activeAbort !== controller) return;
        setProgress(done, total);
        setStatus(`Extracting frames (${done}/${total})…`);
      },
      controller.signal,
      { targetFps: state.targetFps }
    );

    if (controller.signal.aborted || activeAbort !== controller) return;

    if (result.kind === 'image') {
      const imageObj = {
        id: result.id,
        name: result.name,
        dataUrl: result.dataUrl,
        width: result.width,
        height: result.height,
        sourceWidth: result.sourceWidth,
        sourceHeight: result.sourceHeight,
      };
      await ext.storage.local.set({ image: imageObj, source: 'image' });
      if (controller.signal.aborted || activeAbort !== controller) return;
      state = { ...state, image: imageObj, source: 'image' };
      loadImagePreview(imageObj);
      refreshUI();

      const note =
        result.sourceWidth !== result.sourceHeight
          ? ` (${state.fit === 'contain' ? 'letterboxed' : 'cropped to square'})`
          : '';
      setStatus(`Saved "${result.name}" · ${result.sourceWidth}×${result.sourceHeight}${note}`);
    } else {
      const videoMeta = {
        id: result.id,
        kind: result.kind,
        name: result.name,
        fps: result.fps,
        width: result.width,
        height: result.height,
        sourceWidth: result.sourceWidth,
        sourceHeight: result.sourceHeight,
        duration: result.duration,
        sourceDuration: result.sourceDuration,
        truncated: result.truncated,
        frameCount: result.frames.length,
      };
      await ext.storage.local.set({
        videoMeta,
        videoFrames: result.frames,
        source: 'video',
      });
      if (controller.signal.aborted || activeAbort !== controller) return;
      state = { ...state, videoMeta, source: 'video' };
      loadVideoPreview(videoMeta, result.frames);
      refreshUI();

      const notes = [];
      if (result.sourceWidth !== result.sourceHeight) {
        notes.push(state.fit === 'contain' ? 'fitted with bars' : 'cropped to square');
      }
      if (result.truncated) {
        notes.push(`trimmed to ${VIDEO_MAX_SECONDS}s`);
      }
      if (result.fpsCapped) {
        notes.push(`capped from ${result.requestedFps} fps for length`);
      }
      const suffix = notes.length ? ` (${notes.join(', ')})` : '';
      setStatus(
        `Saved "${result.name}" · ${result.duration.toFixed(1)}s @ ${result.fps} fps${suffix}`
      );
    }
  } catch (err) {
    if (activeAbort !== controller) return;
    if (err && err.name === 'AbortError') {
      setStatus('Import cancelled.');
    } else {
      setStatus(`Could not load file: ${err && err.message ? err.message : err}`);
    }
  } finally {
    if (activeAbort === controller) {
      activeAbort = null;
      setProgress(0, 0);
      setBusy(false);
      refreshUI();
    }
  }
}

// ---------- Event wiring ----------
$('pickFile').addEventListener('click', () => $('fileInput').click());
$('fileInput').addEventListener('change', () => {
  const file = $('fileInput').files[0];
  $('fileInput').value = '';
  if (file) handleFile(file);
});

$('cancelBtn').addEventListener('click', () => {
  if (activeAbort) activeAbort.abort();
});

$('clearBtn').addEventListener('click', async () => {
  if (state.source === 'video') {
    const nextSource = state.image ? 'image' : 'video';
    await ext.storage.local.set({ videoMeta: null, videoFrames: null, source: nextSource });
    state = { ...state, videoMeta: null, source: nextSource };
    loadVideoPreview(null, null);
    refreshUI();
    setStatus('Video / GIF removed.');
  } else {
    const nextSource = state.videoMeta ? 'video' : 'image';
    await ext.storage.local.set({ image: null, source: nextSource });
    state = { ...state, image: null, source: nextSource };
    loadImagePreview(null);
    refreshUI();
    setStatus('Image removed.');
  }
});

$('srcImageBtn').addEventListener('click', async () => {
  await savePatch({ source: 'image' });
  setStatus(formatSummary());
});

$('srcVideoBtn').addEventListener('click', async () => {
  await savePatch({ source: 'video' });
  setStatus(formatSummary());
});

$('fitCoverBtn').addEventListener('click', () => savePatch({ fit: 'cover' }));
$('fitContainBtn').addEventListener('click', () => savePatch({ fit: 'contain' }));

async function selectTargetFps(fps) {
  await savePatch({ targetFps: fps });
  if (state.videoMeta && state.videoMeta.fps !== fps) {
    setStatus(`${fps} fps selected — re-import your video or GIF to apply.`);
  } else {
    setStatus(formatSummary());
  }
}

$('fps15Btn').addEventListener('click', () => selectTargetFps(15));
$('fps30Btn').addEventListener('click', () => selectTargetFps(30));

$('enabled').addEventListener('change', (e) => savePatch({ enabled: e.target.checked }));
$('preferVirtual').addEventListener('change', (e) => savePatch({ preferVirtual: e.target.checked }));

// Update preview immediately while dragging the color picker; debounce storage writes.
$('bg').addEventListener('input', (e) => {
  const color = e.target.value;
  state = { ...state, bg: color };
  $('bgHex').textContent = color.toUpperCase();
  drawPreview();
  clearTimeout(bgDebounceTimer);
  bgDebounceTimer = setTimeout(() => {
    ext.storage.local.set({ bg: color });
  }, 120);
});

// Drag-and-drop support across the preview box (and prevent accidental browser file navigation)
const dropzone = $('dropzone');
let dragDepth = 0;

window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

dropzone.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  dropzone.classList.add('dragging');
});

dropzone.addEventListener('dragleave', (e) => {
  e.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dropzone.classList.remove('dragging');
});

dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  dropzone.classList.remove('dragging');
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) handleFile(file);
});

// ---------- Initial load ----------
(async () => {
  const stored = await ext.storage.local.get({ ...DEFAULTS, videoFrames: null });
  state = {
    enabled: Boolean(stored.enabled),
    fit: stored.fit === 'contain' ? 'contain' : 'cover',
    bg: stored.bg || '#000000',
    preferVirtual: Boolean(stored.preferVirtual),
    source: stored.source === 'video' ? 'video' : 'image',
    targetFps: stored.targetFps === 30 ? 30 : 15,
    image: stored.image || null,
    videoMeta: stored.videoMeta || null,
  };
  loadImagePreview(state.image);
  loadVideoPreview(state.videoMeta, stored.videoFrames);
  refreshUI();
  setStatus(formatSummary());
})();
