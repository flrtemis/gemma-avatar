// Shared upload classification and server-side encoded-size guards.
import assert from "node:assert/strict";
import {
  base64DecodedByteLength,
  classifyUpload,
  inspectUploadPayload,
  MAX_REALTIME_MESSAGE_BYTES,
  UPLOAD_LIMITS,
  validateRealtimeUploadEvent,
  validateRealtimeUploadMessage,
} from "../../src/upload-guards.js";

function base64OfByteLength(bytes) {
  const groups = Math.floor(bytes / 3);
  const remainder = bytes % 3;
  return "AAAA".repeat(groups) + (remainder === 1 ? "AA==" : remainder === 2 ? "AAA=" : "");
}

assert.equal(classifyUpload("notes.md", "application/octet-stream"), "text");
assert.equal(classifyUpload("photo.png", "image/png"), "image");
assert.equal(classifyUpload("clip.mp4", "video/mp4"), "video");
assert.equal(classifyUpload("archive.zip", "application/zip"), null);
assert.deepEqual(UPLOAD_LIMITS, { text: 1024 * 1024, image: 25 * 1024 * 1024, video: 64 * 1024 * 1024 });
assert.equal(MAX_REALTIME_MESSAGE_BYTES, 90 * 1024 * 1024);

assert.equal(base64DecodedByteLength("QUJD"), 3);
assert.equal(base64DecodedByteLength("QQ=="), 1);
assert.equal(base64DecodedByteLength("QUI="), 2);
assert.equal(base64DecodedByteLength("QUJ"), 2); // valid unpadded form
assert.equal(base64DecodedByteLength("A"), null);
assert.equal(base64DecodedByteLength("QUJ!"), null);
assert.equal(base64DecodedByteLength("data:text/plain,hello"), null);

const oneMiB = inspectUploadPayload({
  filename: "notes.txt", mime_type: "text/plain", file_data: base64OfByteLength(UPLOAD_LIMITS.text),
});
assert.deepEqual(oneMiB, { ok: true, kind: "text", bytes: UPLOAD_LIMITS.text, limit: UPLOAD_LIMITS.text });
const oversizedText = inspectUploadPayload({
  filename: "notes.txt", mime_type: "text/plain", file_data: base64OfByteLength(UPLOAD_LIMITS.text + 1),
});
assert.equal(oversizedText.ok, false);
assert.equal(oversizedText.status, 413);
assert.equal(oversizedText.error, "text_upload_too_large");

const oversizedImage = validateRealtimeUploadEvent({
  type: "conversation.item.create",
  item: { content: [{
    type: "input_file", filename: "photo.png", mime_type: "image/png",
    file_data: base64OfByteLength(UPLOAD_LIMITS.image + 1),
  }] },
});
assert.equal(oversizedImage.ok, false);
assert.equal(oversizedImage.status, 413);
assert.equal(oversizedImage.error, "image_upload_too_large");

const imageAtLimit = validateRealtimeUploadEvent({
  type: "conversation.item.create",
  item: { content: [{
    type: "input_image", image_url: `data:image/png;base64,${base64OfByteLength(UPLOAD_LIMITS.image)}`,
  }] },
});
assert.equal(imageAtLimit.ok, true);

const unsupported = inspectUploadPayload({
  filename: "archive.zip", mime_type: "application/zip", file_data: "eA==",
});
assert.equal(unsupported.ok, false);
assert.equal(unsupported.status, 415);

const invalid = inspectUploadPayload({ filename: "notes.txt", mime_type: "text/plain", file_data: "not base64!" });
assert.equal(invalid.ok, false);
assert.equal(invalid.status, 400);

assert.equal(validateRealtimeUploadMessage(JSON.stringify({ type: "session.update" })).ok, true);
assert.equal(validateRealtimeUploadMessage("not JSON").ok, true); // upstream protocol validator owns malformed non-file frames
assert.equal(validateRealtimeUploadEvent({
  type: "conversation.item.create",
  item: { content: [{ type: "input_file", filename: "notes.txt", mime_type: "text/plain", file_data: "eA==" }] },
}).ok, true);

console.log("Upload server guards: 26 assertions passed");
