// Debug logging must describe protocol activity without recording conversation
// text, request URLs, tunnel IDs, or remote close reasons.
import assert from "node:assert/strict";
import { S2sWsRealtimeClient } from "../../src/s2s/s2s-ws-client.js";

const originalDebug = console.debug;
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const debugLines = [];
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: (key) => key === "s2s.debug" ? "1" : null },
});
console.debug = (...args) => debugLines.push(args.join(" "));

try {
  const client = new S2sWsRealtimeClient({
    directUrl: "wss://private.example/token?secret=do-not-log",
    voice: "test",
    instructions: "private instruction",
  });
  await client._onWsMessage(JSON.stringify({
    type: "conversation.item.input_audio_transcription.delta",
    item_id: "private-user-item-id",
    delta: "PRIVATE USER TRANSCRIPT",
  }));
  await client._onWsMessage(JSON.stringify({
    type: "response.audio_transcript.delta",
    response_id: "private-response-id",
    delta: "PRIVATE ASSISTANT TRANSCRIPT",
  }));
  await client._onWsMessage(JSON.stringify({
    type: "response.done",
    response: { id: "private-response-id", status: "completed", output: [] },
  }));
  await client.close();

  const output = debugLines.join("\n");
  for (const secret of [
    "PRIVATE USER TRANSCRIPT",
    "PRIVATE ASSISTANT TRANSCRIPT",
    "private-user-item-id",
    "private-response-id",
    "private.example",
    "do-not-log",
    "private instruction",
  ]) {
    assert.equal(output.includes(secret), false, `debug log omits ${secret}`);
  }
  assert.match(output, /conversation\.item\.input_audio_transcription\.delta chars=23/);
  assert.match(output, /response\.audio_transcript\.delta status= textChars=28/);
  console.log("Realtime debug logs redact text, IDs, URLs, and instructions");
} finally {
  console.debug = originalDebug;
  if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
  else delete globalThis.localStorage;
}
