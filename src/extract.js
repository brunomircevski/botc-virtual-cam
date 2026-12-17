// Media processing for BotC Virtual Cam: images, animated GIF/WebP/APNG, and videos up to 60s.
// Uses only standard Web APIs (no extension APIs) so test pages can load it directly.

const CAMERA_SIZE = 480;
const IMAGE_MAX_SIDE = 1024;
const VIDEO_MAX_SECONDS = 60;
const MAX_ANIM_FRAMES = 600;
const VIDEO_SHORT_SIDE = 480;
const VIDEO_LONG_SIDE = 864;
const IMAGE_QUALITY = 0.92;
const MAX_DECODE_WORKERS = 4;

const VIDEO_EXT_RE = /\.(mp4|m4v|webm|mov|ogv|ogg|mkv)$/i;
const ANIM_IMAGE_TYPES = new Set(['image/gif', 'image/webp', 'image/png']);
const ALPHA_IMAGE_TYPES = new Set([
  'image/png',
  'image/webp',
  'image/gif',
  'image/svg+xml',
  'image/avif',
  'image/x-icon',
  'image/vnd.microsoft.icon',
]);

const EXT_TO_IMAGE_MIME = {
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.apng': 'image/png',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.bmp': 'image/bmp',
};

let cachedFrameMime = null;

function makeId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function inferImageMime(file) {
  if (file.type) return file.type.toLowerCase();
  const name = (file.name || '').toLowerCase();
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? EXT_TO_IMAGE_MIME[name.slice(dot)] || '' : '';
}

function normalizeTargetFps(targetFps) {
  return targetFps === 30 ? 30 : 15;
}

function pickFps(durationSec, requestedFps = 15) {
  const goal = normalizeTargetFps(requestedFps);
  const safeDur = Math.max(0.1, durationSec);
  if (goal === 30) {
    // Full 30 fps up to 20s (600 frames); step down smoothly for longer clips to stay <= 600 frames.
    if (safeDur <= 20) return 30;
    return Math.max(10, Math.min(30, Math.floor(MAX_ANIM_FRAMES / safeDur)));
  }
  if (safeDur <= 20) return 15;
  if (safeDur <= 40) return 12;
  return 10;
}

function pickFrameQuality(frameCount) {
  if (frameCount <= 250) return 0.72;
  if (frameCount <= 460) return 0.66;
  return 0.58;
}

function fitDimensions(srcW, srcH, shortCap, longCap) {
  const shortSide = Math.min(srcW, srcH);
  const longSide = Math.max(srcW, srcH);
  const scale = Math.min(1, shortCap / shortSide, longCap / longSide);
  return {
    width: Math.max(2, Math.round(srcW * scale)),
    height: Math.max(2, Math.round(srcH * scale)),
  };
}

function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('Failed to read encoded data'));
    reader.readAsDataURL(blob);
  });
}

async function detectFrameMime() {
  if (cachedFrameMime) return cachedFrameMime;
  try {
    const probe = new OffscreenCanvas(4, 4);
    probe.getContext('2d').fillRect(0, 0, 4, 4);
    const blob = await probe.convertToBlob({ type: 'image/webp', quality: 0.72 });
    cachedFrameMime = blob && blob.type === 'image/webp' ? 'image/webp' : 'image/jpeg';
  } catch {
    cachedFrameMime = 'image/jpeg';
  }
  return cachedFrameMime;
}

function checkAborted(signal) {
  if (signal && signal.aborted) {
    throw new DOMException('Cancelled', 'AbortError');
  }
}

function waitForEvent(el, event, ms = 8000, signal = null, errorMessage = null) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      el.removeEventListener(event, onDone);
      el.removeEventListener('error', onError);
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException('Cancelled', 'AbortError'));
    };
    const onDone = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error(errorMessage || `Media error while waiting for ${event}`));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for ${event}`));
    }, ms);

    el.addEventListener(event, onDone, { once: true });
    if (errorMessage) {
      el.addEventListener('error', onError, { once: true });
    }
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

async function seekVideo(video, timeSec, signal) {
  checkAborted(signal);
  if (Math.abs(video.currentTime - timeSec) < 1e-4 && video.readyState >= 2) return;
  const done = waitForEvent(video, 'seeked', 8000, signal);
  video.currentTime = timeSec;
  await done;
}

function resampleFrames(frames, oldFps, newFps) {
  if (newFps >= oldFps || !frames.length) return frames;
  const duration = frames.length / oldFps;
  const nextCount = Math.max(1, Math.round(duration * newFps));
  const out = [];
  for (let i = 0; i < nextCount; i++) {
    const srcIdx = Math.min(frames.length - 1, Math.floor((i * oldFps) / newFps));
    out.push(frames[srcIdx]);
  }
  return out;
}

async function extractAnimatedImage(file, onProgress = () => {}, signal = null, options = {}) {
  if (typeof ImageDecoder !== 'function') return null;
  const mime = inferImageMime(file);
  if (!ANIM_IMAGE_TYPES.has(mime)) return null;

  let supported = false;
  try {
    supported = await ImageDecoder.isTypeSupported(mime);
  } catch {
    return null;
  }
  if (!supported) return null;

  checkAborted(signal);
  const buffer = await file.arrayBuffer();
  const decoder = new ImageDecoder({ data: buffer, type: mime });
  try {
    await decoder.tracks.ready;
    await decoder.completed;
    const track = decoder.tracks.selectedTrack;
    if (!track || !track.animated || track.frameCount <= 1) {
      return null;
    }

    const requestedFps = normalizeTargetFps(options.targetFps);
    const totalSrcFrames = track.frameCount;
    let targetFps = requestedFps;
    const frameMime = await detectFrameMime();

    let canvas = null;
    let ctx = null;
    let sourceWidth = 0;
    let sourceHeight = 0;
    let outWidth = 0;
    let outHeight = 0;

    let frames = [];
    let elapsed = 0;
    let truncated = false;

    for (let i = 0; i < totalSrcFrames; i++) {
      checkAborted(signal);
      let result;
      try {
        result = await decoder.decode({ frameIndex: i });
      } catch (err) {
        if (err && err.name === 'RangeError' && frames.length > 0) break;
        throw err;
      }
      const vf = result.image;
      try {
        if (!canvas) {
          sourceWidth = vf.displayWidth || vf.codedWidth;
          sourceHeight = vf.displayHeight || vf.codedHeight;
          const dims = fitDimensions(sourceWidth, sourceHeight, VIDEO_SHORT_SIDE, VIDEO_LONG_SIDE);
          outWidth = dims.width;
          outHeight = dims.height;
          canvas = new OffscreenCanvas(outWidth, outHeight);
          ctx = canvas.getContext('2d');
        }

        // Legacy GIF spec quirk: 0 or <20ms frame delays default to 100ms.
        // Do not apply to WebP or APNG, where 60fps (~16.7ms) frames are valid.
        const rawSec = vf.duration ? vf.duration / 1e6 : 0.1;
        const durSec = mime === 'image/gif' && rawSec < 0.02 ? 0.1 : Math.max(0.01, rawSec);

        const nextElapsed = Math.min(elapsed + durSec, VIDEO_MAX_SECONDS);
        const desiredFps = Math.min(targetFps, pickFps(nextElapsed, requestedFps));
        if (desiredFps < targetFps) {
          frames = resampleFrames(frames, targetFps, desiredFps);
          targetFps = desiredFps;
        }

        const estFrames = Math.max(frames.length, Math.round(nextElapsed * targetFps));
        const frameQuality = pickFrameQuality(estFrames);
        let encodedUrl = null;
        const frameEnd = elapsed + durSec;

        while (
          frames.length / targetFps < frameEnd &&
          frames.length / targetFps < VIDEO_MAX_SECONDS &&
          frames.length < MAX_ANIM_FRAMES
        ) {
          if (!encodedUrl) {
            ctx.clearRect(0, 0, outWidth, outHeight);
            ctx.drawImage(vf, 0, 0, outWidth, outHeight);
            const blob = await canvas.convertToBlob({ type: frameMime, quality: frameQuality });
            encodedUrl = await blobToDataURL(blob);
          }
          frames.push(encodedUrl);
        }

        elapsed = frameEnd;
        onProgress(i + 1, totalSrcFrames);

        if (elapsed >= VIDEO_MAX_SECONDS) {
          if (i < totalSrcFrames - 1 || elapsed > VIDEO_MAX_SECONDS + 0.05) {
            truncated = true;
          }
          break;
        }
      } finally {
        vf.close();
      }
    }

    if (!frames.length) return null;

    return {
      kind: 'animation',
      id: makeId(),
      name: file.name,
      fps: targetFps,
      requestedFps,
      fpsCapped: targetFps < requestedFps,
      width: outWidth,
      height: outHeight,
      sourceWidth,
      sourceHeight,
      duration: Math.min(elapsed, VIDEO_MAX_SECONDS),
      sourceDuration: elapsed,
      truncated,
      frames,
    };
  } finally {
    decoder.close();
  }
}

function loadImageElementFromFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const el = new Image();
    el.onload = () => {
      URL.revokeObjectURL(url);
      resolve(el);
    };
    el.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Your browser cannot decode this image format.'));
    };
    el.src = url;
  });
}

async function extractStaticImage(file) {
  const mime = inferImageMime(file);
  const isSvg = mime === 'image/svg+xml';

  let drawSource = null;
  let closeSource = () => {};
  let sourceWidth = 0;
  let sourceHeight = 0;

  if (!isSvg) {
    try {
      const bmp = await createImageBitmap(file);
      drawSource = bmp;
      closeSource = () => bmp.close();
      sourceWidth = bmp.width;
      sourceHeight = bmp.height;
    } catch {
      // Fall back to HTMLImageElement below (handles SVG or edge-case formats).
    }
  }

  if (!drawSource) {
    const el = await loadImageElementFromFile(file);
    drawSource = el;
    sourceWidth = el.naturalWidth || CAMERA_SIZE;
    sourceHeight = el.naturalHeight || CAMERA_SIZE;
  }

  try {
    const scale = Math.min(1, IMAGE_MAX_SIDE / Math.max(sourceWidth, sourceHeight));
    const width = Math.max(2, Math.round(sourceWidth * scale));
    const height = Math.max(2, Math.round(sourceHeight * scale));

    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext('2d').drawImage(drawSource, 0, 0, width, height);

    const hasAlpha = ALPHA_IMAGE_TYPES.has(mime);
    const outType = hasAlpha ? 'image/png' : 'image/jpeg';
    const blob = await canvas.convertToBlob({ type: outType, quality: IMAGE_QUALITY });
    const dataUrl = await blobToDataURL(blob);

    return {
      kind: 'image',
      id: makeId(),
      name: file.name,
      dataUrl,
      width,
      height,
      sourceWidth,
      sourceHeight,
    };
  } finally {
    closeSource();
  }
}

function createVideoElement(url) {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;
  return video;
}

function disposeVideoElement(video) {
  try {
    video.removeAttribute('src');
    video.load();
  } catch {
    // Ignore cleanup errors
  }
}

async function extractVideoFrames(file, onProgress = () => {}, signal = null, options = {}) {
  checkAborted(signal);
  const requestedFps = normalizeTargetFps(options.targetFps);
  const url = URL.createObjectURL(file);
  const videos = [];

  try {
    const probe = createVideoElement(url);
    videos.push(probe);

    await waitForEvent(
      probe,
      'loadeddata',
      15000,
      signal,
      'Your browser cannot decode this video format (try MP4/H.264, WebM, MOV, or GIF).'
    );
    checkAborted(signal);

    if (!probe.videoWidth || !probe.videoHeight) {
      throw new Error('This file has no playable video track (try MP4/H.264, WebM, MOV, or GIF).');
    }

    let sourceDuration = probe.duration;
    let hadInfiniteDuration = false;
    if (!Number.isFinite(sourceDuration) || sourceDuration <= 0) {
      hadInfiniteDuration = true;
      // Some WebM recordings report Infinity until seeking past the end.
      try {
        await seekVideo(probe, 1e7, signal);
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
      }
      sourceDuration =
        Number.isFinite(probe.duration) && probe.duration > 0 ? probe.duration : VIDEO_MAX_SECONDS;
    }

    const usedDuration = Math.min(sourceDuration, VIDEO_MAX_SECONDS);
    const fps = pickFps(usedDuration, requestedFps);
    const frameCount = Math.min(MAX_ANIM_FRAMES, Math.max(1, Math.round(usedDuration * fps)));
    const { width, height } = fitDimensions(
      probe.videoWidth,
      probe.videoHeight,
      VIDEO_SHORT_SIDE,
      VIDEO_LONG_SIDE
    );

    const frameMime = await detectFrameMime();
    const frameQuality = pickFrameQuality(frameCount);
    const maxSeekTime = Math.max(0, sourceDuration - 0.01);

    // Parallelize seeking & WebP encoding across up to 4 independent video decoders.
    const hw = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 4;
    const workerCount =
      !hadInfiniteDuration && frameCount >= 24
        ? Math.min(MAX_DECODE_WORKERS, Math.max(2, hw))
        : 1;

    for (let w = 1; w < workerCount; w++) {
      videos.push(createVideoElement(url));
    }

    if (videos.length > 1) {
      await Promise.all(
        videos.slice(1).map((v) =>
          waitForEvent(
            v,
            'loadeddata',
            15000,
            signal,
            'Failed to initialize parallel video decoder.'
          )
        )
      );
      checkAborted(signal);
    }

    const frames = new Array(frameCount);
    const chunkSize = Math.ceil(frameCount / videos.length);
    let completed = 0;

    await Promise.all(
      videos.map(async (video, workerIdx) => {
        const start = workerIdx * chunkSize;
        const end = Math.min(frameCount, start + chunkSize);
        if (start >= end) return;

        const canvas = new OffscreenCanvas(width, height);
        const ctx = canvas.getContext('2d');

        for (let i = start; i < end; i++) {
          checkAborted(signal);
          await seekVideo(video, Math.min(i / fps, maxSeekTime), signal);
          ctx.drawImage(video, 0, 0, width, height);
          const blob = await canvas.convertToBlob({ type: frameMime, quality: frameQuality });
          frames[i] = await blobToDataURL(blob);
          completed++;
          onProgress(completed, frameCount);
        }
      })
    );

    return {
      kind: 'video',
      id: makeId(),
      name: file.name,
      fps,
      requestedFps,
      fpsCapped: fps < requestedFps,
      width,
      height,
      sourceWidth: probe.videoWidth,
      sourceHeight: probe.videoHeight,
      duration: usedDuration,
      sourceDuration,
      truncated: sourceDuration > VIDEO_MAX_SECONDS + 0.05,
      frames,
    };
  } finally {
    for (const v of videos) disposeVideoElement(v);
    URL.revokeObjectURL(url);
  }
}

async function processMediaFile(file, onProgress = () => {}, signal = null, options = {}) {
  if (!file) throw new Error('No file selected.');
  const isVideo =
    (file.type && file.type.startsWith('video/')) || VIDEO_EXT_RE.test(file.name || '');
  if (isVideo) {
    return extractVideoFrames(file, onProgress, signal, options);
  }

  // Try animated image decoding first (GIF, animated WebP, APNG).
  const animated = await extractAnimatedImage(file, onProgress, signal, options).catch((err) => {
    if (err && err.name === 'AbortError') throw err;
    return null;
  });
  if (animated) return animated;

  return extractStaticImage(file);
}
