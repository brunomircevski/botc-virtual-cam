// MAIN-world script: runs in the page's JavaScript context at document_start.
// Registers a virtual "videoinput" device and serves getUserMedia() requests
// for it using a 480x480 canvas stream rendering the chosen image, GIF, or video.
(() => {
  if (window.__botcVirtualCamInstalled) return;
  window.__botcVirtualCamInstalled = true;

  const TAG = '__botcVirtualCam';
  const DEVICE_ID = 'botc-virtual-cam-0001'; // Stable ID so web apps remember the selected camera
  const GROUP_ID = 'botc-virtual-cam-group';
  const LABEL = 'BotC Virtual Cam';
  const SIZE = 480; // Standard square avatar video output (480x480)
  const DEFAULT_FPS = 15;
  const MAX_OUTPUT_FPS = 30;
  const PREDECODE_AHEAD = 6;
  const CACHE_BEHIND = 2;

  const md = navigator.mediaDevices;
  if (!md || typeof md.getUserMedia !== 'function' || typeof md.enumerateDevices !== 'function') {
    return;
  }

  const origGUM = md.getUserMedia.bind(md);
  const origEnum = md.enumerateDevices.bind(md);
  const origQuery =
    navigator.permissions && typeof navigator.permissions.query === 'function'
      ? navigator.permissions.query.bind(navigator.permissions)
      : null;

  let cfg = {
    enabled: true,
    fit: 'cover',
    bg: '#000000',
    preferVirtual: false,
    source: 'image',
  };

  let img = null;       // HTMLImageElement for static image
  let imgId = null;
  let anim = null;      // { id, urls: string[], fps, start, cache: Map, lastReady }
  let pendingAnim = null;

  let initialized = false;
  let expectingInitialMedia = null; // null | 'image' | 'video'
  let readyResolve;
  const ready = new Promise((resolve) => {
    readyResolve = resolve;
  });
  // Safety timeout so getUserMedia is never blocked if storage or bridge is slow.
  setTimeout(() => readyResolve(), 2500);

  const log = (...args) => console.debug('[BotC Virtual Cam]', ...args);

  function maybeResolveReady(loadedKind) {
    if (expectingInitialMedia === loadedKind) {
      expectingInitialMedia = null;
      readyResolve();
    }
  }

  function loadImage(imageObj) {
    if (!imageObj || !imageObj.dataUrl) {
      img = null;
      imgId = null;
      maybeResolveReady('image');
      return;
    }
    const nextId = imageObj.id || `${imageObj.dataUrl.length}:${imageObj.dataUrl.slice(-48)}`;
    if (nextId === imgId && img) {
      maybeResolveReady('image');
      return;
    }
    imgId = nextId;
    const el = new Image();
    el.onload = () => {
      if (imgId === nextId) img = el;
      maybeResolveReady('image');
    };
    el.onerror = () => {
      log('Failed to decode stored image');
      maybeResolveReady('image');
    };
    el.src = imageObj.dataUrl;
  }

  // Sliding-window decoder: keeps only a tiny lookahead of decoded <img> elements
  // in memory instead of decoding all 450-600 frames at once.
  function createAnimPlayer(id, urls, fps, onFirstReady) {
    const player = {
      id,
      urls,
      fps: Math.max(1, Math.min(MAX_OUTPUT_FPS, fps || DEFAULT_FPS)),
      start: performance.now(),
      cache: new Map(),
      lastReady: null,
    };

    const ensure = (idx, notifyFirst = false) => {
      if (player.cache.has(idx)) return player.cache.get(idx);
      const el = new Image();
      el.onload = () => {
        if (!player.lastReady) player.lastReady = el;
        if (notifyFirst && onFirstReady) onFirstReady();
      };
      el.onerror = () => {
        if (notifyFirst && onFirstReady) onFirstReady();
      };
      el.src = urls[idx];
      player.cache.set(idx, el);
      return el;
    };

    // Prime frame 0 and a small lookahead window immediately.
    const preloadCount = Math.min(urls.length, PREDECODE_AHEAD + 1);
    for (let i = 0; i < preloadCount; i++) {
      ensure(i, i === 0);
    }

    player.getFrame = () => {
      const len = urls.length;
      if (!len) return null;
      const idx = Math.floor(((performance.now() - player.start) * player.fps) / 1000) % len;

      // Pre-decode upcoming frames in a circular window.
      const keep = new Set();
      for (let off = -CACHE_BEHIND; off <= PREDECODE_AHEAD; off++) {
        const k = (idx + off + len) % len;
        keep.add(k);
        if (off >= 0) ensure(k, false);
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

  function handleVideoStart(meta) {
    if (!meta || !meta.frameCount) {
      anim = null;
      pendingAnim = null;
      syncTickerRate();
      maybeResolveReady('video');
      return;
    }
    if (anim && anim.id === meta.id) {
      maybeResolveReady('video');
      return;
    }
    pendingAnim = {
      id: meta.id,
      fps: meta.fps || DEFAULT_FPS,
      frameCount: meta.frameCount,
      urls: new Array(meta.frameCount),
    };
  }

  function handleVideoChunk(chunk) {
    if (!pendingAnim || !chunk || chunk.id !== pendingAnim.id || !Array.isArray(chunk.frames)) {
      return;
    }
    for (let i = 0; i < chunk.frames.length; i++) {
      const idx = chunk.offset + i;
      if (idx >= 0 && idx < pendingAnim.frameCount) {
        pendingAnim.urls[idx] = chunk.frames[i];
      }
    }
  }

  function handleVideoEnd(info) {
    if (!pendingAnim || !info || info.id !== pendingAnim.id) return;
    const finished = pendingAnim;
    pendingAnim = null;
    const validUrls = finished.urls.filter(Boolean);
    if (!validUrls.length) {
      anim = null;
      syncTickerRate();
      maybeResolveReady('video');
      return;
    }
    anim = createAnimPlayer(finished.id, validUrls, finished.fps, () => maybeResolveReady('video'));
    syncTickerRate();
    log('Loaded animation:', validUrls.length, 'frames @', anim.fps, 'fps');
    const first = anim.cache.get(0);
    if (first && first.complete) {
      maybeResolveReady('video');
    }
  }

  // ---------- Bridge listener ----------
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== location.origin || !e.data || typeof e.data !== 'object') return;
    const type = e.data[TAG];
    if (!type || type === 'hello') return;

    let payload = null;
    if (typeof e.data.json === 'string') {
      try {
        payload = JSON.parse(e.data.json);
      } catch {
        return;
      }
    }

    if (type === 'settings' && payload) {
      const enabledChanged = initialized && payload.enabled !== cfg.enabled;
      cfg = {
        enabled: Boolean(payload.enabled),
        fit: payload.fit === 'contain' ? 'contain' : 'cover',
        bg: payload.bg || '#000000',
        preferVirtual: Boolean(payload.preferVirtual),
        source: payload.source === 'video' ? 'video' : 'image',
      };
      syncTickerRate();
      if (!initialized) {
        initialized = true;
        if (cfg.source === 'video' && payload.hasVideo) {
          expectingInitialMedia = 'video';
        } else if (cfg.source === 'image' && payload.hasImage) {
          expectingInitialMedia = 'image';
        } else {
          readyResolve();
        }
      } else if (enabledChanged) {
        fireDeviceChange();
      }
    } else if (type === 'image') {
      loadImage(payload);
    } else if (type === 'videoStart') {
      handleVideoStart(payload);
    } else if (type === 'videoChunk') {
      handleVideoChunk(payload);
    } else if (type === 'videoEnd') {
      handleVideoEnd(payload);
    }
  });

  window.postMessage({ [TAG]: 'hello' }, location.origin);

  // ---------- Frame rendering & background-safe ticker ----------
  function desiredFps() {
    if (cfg.source === 'video' && anim) {
      return Math.max(DEFAULT_FPS, Math.min(MAX_OUTPUT_FPS, anim.fps));
    }
    return DEFAULT_FPS;
  }

  function currentSource() {
    if (cfg.source === 'video') {
      return anim ? anim.getFrame() : null;
    }
    return img && img.complete && img.naturalWidth ? img : null;
  }

  function fireDeviceChange() {
    try {
      md.dispatchEvent(new Event('devicechange'));
    } catch {
      // Ignore if mediaDevices doesn't allow synthetic dispatch
    }
  }

  const tickers = new Set();
  let workerTimer = null;
  let workerTimerFps = 0;

  function stopTicker() {
    if (workerTimer) {
      workerTimer.terminate();
      workerTimer = null;
      workerTimerFps = 0;
    }
  }

  function startIntervalFallback(fps) {
    const id = setInterval(tickAll, Math.round(1000 / fps));
    workerTimer = { terminate: () => clearInterval(id) };
    workerTimerFps = fps;
  }

  function startTicker() {
    const fps = desiredFps();
    if (workerTimer && workerTimerFps === fps) return;
    stopTicker();
    const intervalMs = Math.round(1000 / fps);
    try {
      const code = `setInterval(() => postMessage(0), ${intervalMs});`;
      const blobUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      const worker = new Worker(blobUrl);
      URL.revokeObjectURL(blobUrl);
      worker.onmessage = tickAll;
      worker.onerror = () => {
        if (workerTimer === worker) {
          stopTicker();
          if (tickers.size) startIntervalFallback(fps);
        }
      };
      workerTimer = worker;
      workerTimerFps = fps;
    } catch {
      startIntervalFallback(fps);
    }
  }

  function syncTickerRate() {
    if (tickers.size && workerTimerFps !== desiredFps()) {
      startTicker();
    }
  }

  function tickAll() {
    for (const tick of tickers) tick();
    if (!tickers.size) stopTicker();
  }

  let frameCounter = 0;

  function draw(ctx, w, h) {
    ctx.fillStyle = cfg.bg || '#000000';
    ctx.fillRect(0, 0, w, h);

    const src = currentSource();
    if (src && src.naturalWidth) {
      const iw = src.naturalWidth;
      const ih = src.naturalHeight;
      const scale = cfg.fit === 'contain' ? Math.min(w / iw, h / ih) : Math.max(w / iw, h / ih);
      const dw = iw * scale;
      const dh = ih * scale;
      ctx.drawImage(src, (w - dw) / 2, (h - dh) / 2, dw, dh);
    } else {
      ctx.fillStyle = '#8a8f98';
      ctx.font = '600 24px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(cfg.source === 'video' ? 'No video selected' : 'No image selected', w / 2, h / 2);
    }

    // Subtle 1px toggle every tick so captureStream marks the canvas dirty and WebRTC keeps encoding.
    frameCounter = (frameCounter + 1) & 1;
    ctx.fillStyle = frameCounter ? 'rgba(0,0,0,0.01)' : 'rgba(255,255,255,0.01)';
    ctx.fillRect(w - 1, h - 1, 1, 1);
  }

  function makeVirtualTrack() {
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    const ctx = canvas.getContext('2d');
    draw(ctx, SIZE, SIZE);

    // Cap at 30 fps so switching live between 15 fps and 30 fps media works without restarting tracks.
    const track = canvas.captureStream(MAX_OUTPUT_FPS).getVideoTracks()[0];

    const tick = () => {
      if (track.readyState === 'ended') {
        tickers.delete(tick);
        return;
      }
      draw(ctx, SIZE, SIZE);
    };
    tickers.add(tick);
    startTicker();

    try {
      Object.defineProperty(track, 'label', { value: LABEL, configurable: true });
    } catch {
      // Ignore if browser forbids overriding label
    }

    const origSettings = typeof track.getSettings === 'function' ? track.getSettings.bind(track) : () => ({});
    track.getSettings = () => ({
      ...origSettings(),
      deviceId: DEVICE_ID,
      groupId: GROUP_ID,
      width: SIZE,
      height: SIZE,
      aspectRatio: 1,
      frameRate: desiredFps(),
    });

    const origStop = track.stop.bind(track);
    track.stop = () => {
      tickers.delete(tick);
      if (!tickers.size) stopTicker();
      origStop();
    };

    track.applyConstraints = async () => {};
    return track;
  }

  // ---------- Device selection logic ----------
  function parseRequestedDeviceIds(video) {
    if (!video || video === true || typeof video !== 'object') return { exact: [], ideal: [] };
    const d = video.deviceId;
    if (!d) return { exact: [], ideal: [] };
    const list = (v) => (Array.isArray(v) ? v : v ? [v] : []);
    if (typeof d === 'string' || Array.isArray(d)) return { exact: [], ideal: list(d) };
    return { exact: list(d.exact), ideal: list(d.ideal) };
  }

  async function hasRealCamera() {
    try {
      return (await origEnum()).some((d) => d.kind === 'videoinput');
    } catch {
      return false;
    }
  }

  async function shouldUseVirtual(video) {
    if (!video || !cfg.enabled) return false;
    const { exact, ideal } = parseRequestedDeviceIds(video);
    if (exact.includes(DEVICE_ID) || ideal.includes(DEVICE_ID)) return true;
    if (exact.length) return false; // Caller explicitly required a specific different camera
    if (ideal.length) return !(await hasRealCamera()); // Fall back to virtual cam if no real camera exists
    return cfg.preferVirtual || !(await hasRealCamera());
  }

  // ---------- Web API patches ----------
  md.getUserMedia = async function getUserMedia(constraints = {}) {
    if (!constraints || typeof constraints !== 'object') {
      return origGUM(constraints);
    }
    await ready;
    if (!(await shouldUseVirtual(constraints.video))) {
      return origGUM(constraints);
    }
    const stream = constraints.audio
      ? await origGUM({ audio: constraints.audio, video: false })
      : new MediaStream();
    stream.addTrack(makeVirtualTrack());
    log('Served virtual camera');
    return stream;
  };

  md.enumerateDevices = async function enumerateDevices() {
    const list = await origEnum();
    await ready;
    if (!cfg.enabled) return list;

    const props = {
      deviceId: DEVICE_ID,
      groupId: GROUP_ID,
      kind: 'videoinput',
      label: LABEL,
    };
    const fake =
      typeof MediaDeviceInfo !== 'undefined' && MediaDeviceInfo.prototype
        ? Object.create(MediaDeviceInfo.prototype)
        : {};
    for (const [k, v] of Object.entries(props)) {
      Object.defineProperty(fake, k, { value: v, enumerable: true });
    }
    Object.defineProperty(fake, 'toJSON', { value: () => ({ ...props }) });

    // Place first so it becomes the default video device when none is chosen yet.
    return [fake, ...list];
  };

  if (origQuery) {
    navigator.permissions.query = async function query(desc) {
      if (desc && desc.name === 'camera') {
        await ready;
        if (cfg.enabled) {
          const status = typeof EventTarget === 'function' ? new EventTarget() : {};
          Object.defineProperties(status, {
            state: { value: 'granted', enumerable: true },
            name: { value: 'camera', enumerable: true },
            onchange: { value: null, writable: true },
          });
          return status;
        }
      }
      return origQuery(desc);
    };
  }
})();
