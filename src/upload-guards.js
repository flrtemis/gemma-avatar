/** Shared, server-enforced upload classification and size checks. */

/** @typedef {{ ok: false, status: number, error: string }} UploadGuardFailure */
/** @typedef {{ ok: true, kind?: string, bytes?: number, limit?: number, skipped?: boolean }} UploadGuardSuccess */
/** @typedef {UploadGuardFailure | UploadGuardSuccess} UploadGuardResult */

export const UPLOAD_LIMITS = Object.freeze({
  text: 1 * 1024 * 1024,
  image: 25 * 1024 * 1024,
  video: 64 * 1024 * 1024,
});

// Base64 expands the largest supported file (64 MiB video) to about 85.4 MiB.
// Leave headroom for JSON metadata while keeping a hard ceiling for every path.
export const MAX_REALTIME_MESSAGE_BYTES = 90 * 1024 * 1024;

const TEXT_UPLOAD_EXTS = new Set([
  ".txt", ".md", ".py", ".js", ".ts", ".tsx", ".jsx",
  ".json", ".yaml", ".yml", ".csv", ".html", ".css", ".sh",
]);

/** Classify the same image/video/text formats the browser accepts. */
export function classifyUpload(filename, mimeType) {
  const mime = typeof mimeType === "string" ? mimeType.toLowerCase() : "";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  const name = typeof filename === "string" ? filename : "";
  const dot = name.lastIndexOf(".");
  const ext = dot >= 0 ? name.slice(dot).toLowerCase() : "";
  if (mime.startsWith("text/") || TEXT_UPLOAD_EXTS.has(ext)) return "text";
  return null;
}

/** Count decoded bytes without allocating a decoded copy of the file. */
export function base64DecodedByteLength(value) {
  if (typeof value !== "string" || value.length === 0) return null;
  let encoded = value;
  if (encoded.startsWith("data:")) {
    const comma = encoded.indexOf(",");
    if (comma < 0 || !/^data:[^,]*;base64$/i.test(encoded.slice(0, comma))) return null;
    encoded = encoded.slice(comma + 1);
  }
  if (!encoded || encoded.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) return null;
  const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
  if (padding && encoded.length % 4 !== 0) return null;
  return Math.floor((encoded.length * 3) / 4) - padding;
}

/** @returns {UploadGuardFailure} */
function reject(status, error) {
  return { ok: false, status, error };
}

/**
 * Validate a file-shaped payload before any base64 decoding or forwarding.
 * @returns {UploadGuardResult}
 */
export function inspectUploadPayload(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return reject(400, "invalid_upload");
  }
  const part = /** @type {Record<string, unknown>} */ (value);
  const filename = typeof part.filename === "string" ? part.filename : "upload";
  const mimeType = typeof part.mime_type === "string" ? part.mime_type : "application/octet-stream";
  if (filename.length > 512 || mimeType.length > 256) return reject(400, "invalid_upload_metadata");
  const kind = classifyUpload(filename, mimeType);
  if (!kind) return reject(415, "unsupported_upload_type");
  const bytes = base64DecodedByteLength(part.file_data);
  if (bytes == null) return reject(400, "invalid_upload_data");
  const limit = UPLOAD_LIMITS[kind];
  if (bytes > limit) return reject(413, `${kind}_upload_too_large`);
  return { ok: true, kind, bytes, limit };
}

function inspectImageDataUrl(value) {
  if (typeof value !== "string" || !value.startsWith("data:")) return { ok: true };
  const comma = value.indexOf(",");
  if (comma < 0) return reject(400, "invalid_image_data");
  const header = value.slice(0, comma);
  const match = /^data:([^;,]+)(?:;[^,]*)?;base64$/i.exec(header);
  if (!match) return reject(400, "invalid_image_data");
  const result = inspectUploadPayload({
    filename: "image",
    mime_type: match[1],
    file_data: value,
  });
  if (result.ok && result.kind !== "image") return reject(415, "unsupported_upload_type");
  return result;
}

/**
 * Inspect an OpenAI-realtime client message. Non-JSON protocol messages are
 * left to the upstream validator; file/image parts are size-checked here.
 * @returns {UploadGuardResult}
 */
export function validateRealtimeUploadEvent(event) {
  if (event?.type !== "conversation.item.create" || !Array.isArray(event.item?.content)) {
    return { ok: true };
  }
  for (const part of event.item.content) {
    let result = null;
    if (part?.type === "input_file") {
      result = inspectUploadPayload(part);
    } else if (part?.type === "input_image") {
      result = inspectImageDataUrl(part.image_url);
    }
    if (result && !result.ok) return result;
  }
  return { ok: true };
}

/** @returns {UploadGuardResult} */
export function validateRealtimeUploadMessage(message) {
  if (typeof message !== "string") return reject(400, "invalid_realtime_message");
  let event;
  try {
    event = JSON.parse(message);
  } catch {
    return { ok: true, skipped: true };
  }
  return validateRealtimeUploadEvent(event);
}
