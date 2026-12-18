// Pure logic for the optional screenshot upload on the uninstall page.
// No DOM access here, so it can be unit tested. screenshot-ui.js does the DOM wiring.

export const LIMITS = Object.freeze({
  MAX_INPUT_BYTES: 20 * 1024 * 1024, // 20 MB picked/pasted file
  MAX_OUTPUT_BYTES: 1024 * 1024, // 1 MB after compression (matches the server cap)
  MAX_LONG_EDGE: 2560,
  MIN_DIMENSION: 16,
  MAX_PIXELS: 50_000_000, // guards against decompression bombs
});

// Reasons where a screenshot is useful. Must match SCREENSHOT_REASONS on the server.
export const SCREENSHOT_REASONS = Object.freeze(['didnt_work', 'bugs', 'performance', 'hard_to_use']);

// Same codes as the server, so server errors map to the same messages.
export const MESSAGES = Object.freeze({
  unsupported_type: "That file isn't a supported image.",
  empty_file: 'That file is empty.',
  input_too_large: 'That image is too large. Try cropping it.',
  decode_failed: "We couldn't read that image. Try another one.",
  invalid_image: "We couldn't read that image. Try another one.",
  dimensions_too_large: 'That image is too large to process. Try a smaller one.',
  dimensions_too_small: 'That image is too small to be a useful screenshot.',
  output_too_large: 'This image is too large to upload. Try cropping it to the relevant area.',
  payload_too_large: 'This image is too large to upload. Try cropping it to the relevant area.',
  mime_mismatch: "We couldn't read that image. Try another one.",
  invalid_base64: "We couldn't read that image. Try another one.",
  screenshot_malformed: "We couldn't read that image. Try another one.",
  screenshot_not_allowed_for_reason: "A screenshot can't be attached for this reason.",
  rate_limited: 'Too many uploads right now. Please try again in a minute.',
});

export const MULTIPLE_FILES_NOTICE = 'Only one screenshot can be attached. Using the first one.';

export function messageFor(code, fallback) {
  return MESSAGES[code] || fallback || "We couldn't use that screenshot. Try another one.";
}

/** Detects PNG/JPEG/WebP from the first bytes of a file. Returns the mime type or null. */
export function sniffImageType(bytes) {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

/** Checks size and real type of the picked file. Returns { ok: true, mime } or { ok: false, code }. */
export function validateInputFile({ size, headBytes }) {
  if (!size) return { ok: false, code: 'empty_file' };
  if (size > LIMITS.MAX_INPUT_BYTES) return { ok: false, code: 'input_too_large' };
  const mime = sniffImageType(headBytes);
  if (!mime) return { ok: false, code: 'unsupported_type' };
  return { ok: true, mime };
}

/** Checks decoded dimensions. Returns an error code or null when fine. */
export function validateDecodedDimensions(width, height) {
  if (width < LIMITS.MIN_DIMENSION || height < LIMITS.MIN_DIMENSION) return 'dimensions_too_small';
  if (width * height > LIMITS.MAX_PIXELS) return 'dimensions_too_large';
  return null;
}

/**
 * Encode attempts, best quality first: keep the original size up to MAX_LONG_EDGE at 0.85,
 * then 0.6, and only then shrink to 1920 and 1280 px.
 */
export function planEncodeAttempts(width, height) {
  const longEdge = Math.max(width, height);
  const edges = [Math.min(longEdge, LIMITS.MAX_LONG_EDGE), 1920, 1280].filter(
    (edge, index, all) => edge <= all[0] && all.indexOf(edge) === index
  );
  const attempts = [];
  for (const edge of edges) {
    const scale = edge / longEdge;
    for (const quality of [0.85, 0.6]) {
      attempts.push({
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale)),
        quality,
      });
    }
  }
  return attempts;
}

/**
 * Runs the encode attempts until one fits maxBytes.
 * `encode(width, height, quality)` resolves to a blob-like { size } (or null on failure).
 */
export async function encodeWithinLimit({ width, height, maxBytes, encode }) {
  for (const attempt of planEncodeAttempts(width, height)) {
    const blob = await encode(attempt.width, attempt.height, attempt.quality);
    if (blob && blob.size > 0 && blob.size <= maxBytes) {
      return { ok: true, blob, width: attempt.width, height: attempt.height };
    }
  }
  return { ok: false, code: 'output_too_large' };
}

/** Picks the first file and reports whether more than one was provided. */
export function pickFirstFile(files) {
  const list = Array.from(files || []);
  return { file: list[0] || null, hadMultiple: list.length > 1 };
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
