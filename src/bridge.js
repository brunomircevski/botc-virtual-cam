// ISOLATED-world bridge: reads settings & media from extension storage
// and passes them to inject.js (MAIN world), which cannot access extension APIs.
(() => {
  const ext = globalThis.browser ?? globalThis.chrome;
  const TAG = '__botcVirtualCam';
  const CHUNK_SIZE = 30;
  const SETTINGS_DEFAULTS = {
    enabled: true,
    fit: 'cover',
    bg: '#000000',
    preferVirtual: false,
    source: 'image',
  };

  let syncSeq = 0;
  let pendingImage = false;
  let pendingVideo = false;

  function post(type, payload) {
    window.postMessage(
      { [TAG]: type, json: JSON.stringify(payload) },
      location.origin
    );
  }

  function yieldTurn() {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  async function sync(includeImage, includeVideo) {
    // Accumulate pending media flags so a rapid settings update never drops an in-flight media sync.
    pendingImage = pendingImage || Boolean(includeImage);
    pendingVideo = pendingVideo || Boolean(includeVideo);
    const seq = ++syncSeq;

    const keys = { ...SETTINGS_DEFAULTS, image: null, videoMeta: null };
    const stored = await ext.storage.local.get(keys);
    if (seq !== syncSeq) return;

    const settings = {
      enabled: Boolean(stored.enabled),
      fit: stored.fit === 'contain' ? 'contain' : 'cover',
      bg: typeof stored.bg === 'string' ? stored.bg : '#000000',
      preferVirtual: Boolean(stored.preferVirtual),
      source: stored.source === 'video' ? 'video' : 'image',
      hasImage: Boolean(stored.image && stored.image.dataUrl),
      hasVideo: Boolean(stored.videoMeta && stored.videoMeta.frameCount > 0),
    };
    post('settings', settings);

    if (pendingImage) {
      pendingImage = false;
      post('image', stored.image || null);
    }

    if (pendingVideo) {
      const meta = stored.videoMeta || null;
      if (!meta || !meta.frameCount) {
        pendingVideo = false;
        post('videoStart', null);
        return;
      }

      const { videoFrames } = await ext.storage.local.get({ videoFrames: null });
      if (seq !== syncSeq) return;

      if (!Array.isArray(videoFrames) || !videoFrames.length) {
        pendingVideo = false;
        post('videoStart', null);
        return;
      }

      post('videoStart', {
        id: meta.id,
        fps: meta.fps,
        frameCount: videoFrames.length,
      });

      for (let offset = 0; offset < videoFrames.length; offset += CHUNK_SIZE) {
        if (seq !== syncSeq) return;
        post('videoChunk', {
          id: meta.id,
          offset,
          frames: videoFrames.slice(offset, offset + CHUNK_SIZE),
        });
        if (offset + CHUNK_SIZE < videoFrames.length) {
          await yieldTurn();
        }
      }

      if (seq === syncSeq) {
        pendingVideo = false;
        post('videoEnd', { id: meta.id });
      }
    }
  }

  window.addEventListener('message', (e) => {
    if (e.source === window && e.origin === location.origin && e.data && e.data[TAG] === 'hello') {
      sync(true, true);
    }
  });

  ext.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const imageChanged = 'image' in changes;
    const videoChanged = 'videoMeta' in changes || 'videoFrames' in changes;
    sync(imageChanged, videoChanged);
  });

  sync(true, true);
})();
