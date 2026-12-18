// DOM wiring for the optional screenshot upload on the uninstall page.
// If this file fails to load, the uploader stays hidden and the form works as before.

import {
  LIMITS,
  SCREENSHOT_REASONS,
  MULTIPLE_FILES_NOTICE,
  messageFor,
  validateInputFile,
  validateDecodedDimensions,
  encodeWithinLimit,
  pickFirstFile,
  formatBytes,
} from './screenshot-core.js';

class ScreenshotError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function init() {
  const $ = (id) => document.getElementById(id);
  const els = {
    wrapper: $('screenshot-wrapper'),
    dropzone: $('screenshot-dropzone'),
    input: $('screenshot-input'),
    preview: $('screenshot-preview'),
    thumb: $('screenshot-thumb'),
    info: $('screenshot-info'),
    remove: $('screenshot-remove'),
    error: $('screenshot-error'),
    errorText: $('screenshot-error-text'),
    dismiss: $('screenshot-error-dismiss'),
    notice: $('screenshot-notice'),
  };
  if (Object.values(els).some((el) => !el)) return;

  const state = {
    status: 'empty', // empty | processing | ready
    payload: null,
    objectUrl: null,
    token: 0, // bumped on every change so stale async work is ignored
    pending: Promise.resolve(),
    visible: false,
    enabled: false, // switched on by the server's /config (the remote kill switch)
    reason: null,
  };

  function setError(message) {
    els.errorText.textContent = message;
    els.error.hidden = false;
  }

  function clearError() {
    els.error.hidden = true;
    els.errorText.textContent = '';
  }

  function setNotice(message) {
    els.notice.textContent = message || '';
    els.notice.hidden = !message;
  }

  function resetImage() {
    state.token++;
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = null;
    state.payload = null;
    state.status = 'empty';
    els.input.value = '';
    els.thumb.removeAttribute('src');
    els.preview.hidden = true;
    setNotice('');
  }

  function removeImage() {
    resetImage();
    clearError();
    els.dropzone.focus();
  }

  function readAsDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new ScreenshotError('decode_failed'));
      reader.readAsDataURL(blob);
    });
  }

  async function processFile(file, token) {
    const headBytes = new Uint8Array(await file.slice(0, 32).arrayBuffer());
    const basics = validateInputFile({ size: file.size, headBytes });
    if (!basics.ok) throw new ScreenshotError(basics.code);

    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch (_) {
      throw new ScreenshotError('decode_failed');
    }

    try {
      const dimensionError = validateDecodedDimensions(bitmap.width, bitmap.height);
      if (dimensionError) throw new ScreenshotError(dimensionError);

      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      const toBlob = (type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));

      const encode = async (width, height, quality) => {
        canvas.width = width;
        canvas.height = height;
        ctx.clearRect(0, 0, width, height);
        ctx.drawImage(bitmap, 0, 0, width, height);
        const webp = await toBlob('image/webp', quality);
        if (webp && webp.type === 'image/webp') return webp;
        // Browsers without WebP encoding: fall back to JPEG on a white background.
        ctx.save();
        ctx.globalCompositeOperation = 'destroy-over';
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.restore();
        return toBlob('image/jpeg', quality);
      };

      const result = await encodeWithinLimit({
        width: bitmap.width,
        height: bitmap.height,
        maxBytes: LIMITS.MAX_OUTPUT_BYTES,
        encode,
      });
      if (!result.ok) throw new ScreenshotError(result.code);

      const dataUrl = await readAsDataUrl(result.blob);
      return {
        blob: result.blob,
        payload: {
          mime: result.blob.type,
          data_b64: dataUrl.slice(dataUrl.indexOf(',') + 1),
          width: result.width,
          height: result.height,
        },
      };
    } finally {
      if (bitmap.close) bitmap.close();
    }
  }

  function acceptFile(file, hadMultiple) {
    resetImage();
    clearError();
    const token = state.token;
    state.status = 'processing';
    els.info.textContent = 'Processing…';
    els.preview.hidden = false;
    setNotice(hadMultiple ? MULTIPLE_FILES_NOTICE : '');

    state.pending = (async () => {
      try {
        const { blob, payload } = await processFile(file, token);
        if (token !== state.token) return; // removed or replaced meanwhile
        state.payload = payload;
        state.status = 'ready';
        state.objectUrl = URL.createObjectURL(blob);
        els.thumb.src = state.objectUrl;
        els.info.textContent = `${file.name || 'Pasted image'} · ${formatBytes(blob.size)} · ${payload.width}×${payload.height}`;
      } catch (err) {
        if (token !== state.token) return;
        const hadNotice = hadMultiple;
        resetImage();
        setNotice(hadNotice ? MULTIPLE_FILES_NOTICE : '');
        setError(messageFor(err && err.code));
      }
    })();
  }

  function handleFiles(files) {
    const { file, hadMultiple } = pickFirstFile(files);
    if (file) acceptFile(file, hadMultiple);
  }

  function setVisible(visible) {
    state.visible = visible;
    els.wrapper.hidden = !visible;
    if (!visible) {
      resetImage();
      clearError();
    }
  }

  // Click / keyboard
  els.dropzone.addEventListener('click', () => els.input.click());
  els.dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      els.input.click();
    }
  });
  els.input.addEventListener('change', () => {
    handleFiles(els.input.files);
    els.input.value = '';
  });

  // Drag and drop
  const hasFiles = (e) => Array.from((e.dataTransfer && e.dataTransfer.types) || []).includes('Files');
  ['dragenter', 'dragover'].forEach((type) => {
    els.dropzone.addEventListener(type, (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      els.dropzone.classList.add('dragover');
    });
  });
  ['dragleave', 'dragend'].forEach((type) => {
    els.dropzone.addEventListener(type, () => els.dropzone.classList.remove('dragover'));
  });
  els.dropzone.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    els.dropzone.classList.remove('dragover');
    handleFiles(e.dataTransfer.files);
  });
  // A missed drop must not navigate away from the page while the uploader is showing.
  window.addEventListener('dragover', (e) => {
    if (state.visible && hasFiles(e)) e.preventDefault();
  });
  window.addEventListener('drop', (e) => {
    if (state.visible && hasFiles(e)) e.preventDefault();
  });

  // Paste (only while the uploader is showing, and only when the clipboard holds an image)
  document.addEventListener('paste', (e) => {
    if (!state.visible) return;
    const files = Array.from((e.clipboardData && e.clipboardData.files) || []).filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault();
    handleFiles(files);
  });

  els.remove.addEventListener('click', removeImage);
  els.dismiss.addEventListener('click', clearError);

  function refreshVisibility() {
    setVisible(state.enabled && SCREENSHOT_REASONS.includes(state.reason));
  }

  document.addEventListener('yck:reason', (e) => {
    state.reason = e.detail;
    refreshVisibility();
  });

  // Uploads are on only if the server says so. Any failure to ask means "off", so the form
  // behaves exactly as it did before screenshots existed.
  async function loadConfig() {
    const url = els.wrapper.dataset.configUrl;
    if (!url) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) return;
      const config = await response.json();
      state.enabled = !!config && config.screenshots === true;
      refreshVisibility();
    } catch (_) {
      // leave uploads disabled
    } finally {
      clearTimeout(timer);
    }
  }
  loadConfig();

  // Small surface used by the form's submit handler.
  window.__yckScreenshot = {
    ready: () => state.pending,
    getPayload: () => (state.status === 'ready' && state.payload ? { ...state.payload } : null),
    // Returns true when the server refused the screenshot itself (the form stays open).
    async handleRejection(response) {
      if (response.status !== 422 && response.status !== 413) return false;
      let code;
      let message;
      try {
        const json = await response.json();
        code = json && json.error && json.error.code;
        message = json && json.error && json.error.message;
      } catch (_) { }
      resetImage();
      setError(`${messageFor(code, message)} Press Submit to send your feedback without a screenshot, or choose another image.`);
      return true;
    },
  };
}

init();
