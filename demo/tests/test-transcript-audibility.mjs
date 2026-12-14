// Audio is considered audible only after the playback worklet emits a
// non-silent sample; network receipt alone is not proof that the user heard it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { S2sWsRealtimeClient } from "../../src/s2s/s2s-ws-client.js";

const workletSource = readFileSync(new URL("../../public/worklets/audio-playback.js", import.meta.url), "utf8");
const processors = {};
class TestPort {
  messages = [];
  onmessage = null;
  postMessage(data) { this.messages.push(data); }
}
class TestAudioWorkletProcessor {
  constructor() { this.port = new TestPort(); }
}
vm.runInNewContext(workletSource, {
  AudioWorkletProcessor: TestAudioWorkletProcessor,
  Float32Array,
  Math,
  Set,
  registerProcessor: (name, Processor) => { processors[name] = Processor; },
  sampleRate: 48000,
});
const AudioPlayback = processors["audio-playback"];

function playback() {
  const processor = new AudioPlayback();
  const send = (data) => processor.port.onmessage({ data });
  const render = (frames = 128) => processor.process([], [[new Float32Array(frames)]]);
  return { processor, send, render, messages: processor.port.messages };
}
function messagesOf(messages, kind) { return messages.filter((message) => message.kind === kind); }
function assertMessage(actual, expected) {
  assert.equal(JSON.stringify(actual), JSON.stringify(expected));
}
function audio(responseId) {
  return { kind: "audio", responseId, samples: new Float32Array(512).fill(0.5) };
}

// A response queued and cancelled before the worklet renders it is not audible.
{
  const p = playback();
  p.send(audio("never-played"));
  assert.equal(messagesOf(p.messages, "response-started").length, 0);
  p.send({ kind: "finish-response", responseId: "never-played", cancelled: true });
  assertMessage(messagesOf(p.messages, "response-audibility").at(-1), {
    kind: "response-audibility", responseId: "never-played", played: false,
  });
  assert.equal(p.processor._queue.length, 0, "cancellation drops the response's queued samples");
  p.render();
  assert.equal(messagesOf(p.messages, "response-started").length, 0);
}

// A response becomes audible only once a non-silent sample is rendered.
{
  const p = playback();
  p.send(audio("played"));
  assert.equal(messagesOf(p.messages, "response-started").length, 0, "received audio is not yet audible");
  p.render();
  assertMessage(messagesOf(p.messages, "response-started")[0], {
    kind: "response-started", responseId: "played",
  });
  p.send({ kind: "finish-response", responseId: "played", cancelled: true });
  assertMessage(messagesOf(p.messages, "response-audibility").at(-1), {
    kind: "response-audibility", responseId: "played", played: true,
  });
}

// A completed response whose audio is still queued waits for playback proof.
{
  const p = playback();
  p.send(audio("queued-complete"));
  p.send({ kind: "finish-response", responseId: "queued-complete", cancelled: false });
  assert.equal(messagesOf(p.messages, "response-audibility").length, 0, "pending audio is not reported early");
  p.render();
  assertMessage(messagesOf(p.messages, "response-audibility")[0], {
    kind: "response-audibility", responseId: "queued-complete", played: true,
  });
}

// A completed text-only / silent response reports that no audio played.
{
  const p = playback();
  p.send({ kind: "finish-response", responseId: "text-only", cancelled: false });
  assertMessage(messagesOf(p.messages, "response-audibility")[0], {
    kind: "response-audibility", responseId: "text-only", played: false,
  });
}

// The realtime client tags queued chunks and delays response-finished until the
// worklet's authoritative completion result arrives.
{
  const client = new S2sWsRealtimeClient({});
  const sent = [];
  const completed = [];
  client._playbackNode = { port: { postMessage: (message) => sent.push(message) } };
  client.addEventListener("response-finished", (event) => completed.push(event.detail));

  await client._onWsMessage(JSON.stringify({
    type: "response.output_audio.delta", response_id: "speculative", delta: "AQI=" /* one PCM16 sample */,
  }));
  assert.equal(sent[0].responseId, "speculative");
  assert.equal(client._audibleResponses.has("speculative"), false, "audio delta receipt does not imply playback");

  await client._onWsMessage(JSON.stringify({
    type: "response.done",
    response: { id: "speculative", status: "cancelled", output: [{ content: [{ type: "text", text: "unsounded words" }] }] },
  }));
  assert.equal(completed.length, 0, "cancelled transcript waits for playback-worklet confirmation");
  assert.deepEqual(sent.at(-1), {
    kind: "finish-response", responseId: "speculative", cancelled: true,
  });
  client._onPlaybackMessage({ kind: "response-audibility", responseId: "speculative", played: false });
  assert.deepEqual(completed[0], {
    responseId: "speculative", status: "cancelled", transcript: "unsounded words", audible: false,
  });

  await client.close();
}

// Exercise the actual app history listener: a cancelled response is omitted
// even after partial playback, because its transcript may run ahead of audio.
{
  const appSource = readFileSync(new URL("../../src/app.js", import.meta.url), "utf8");
  const listener = appSource.match(/c\.addEventListener\("response-finished", \(e\) => \{[\s\S]*?\n  \}\);/)?.[0];
  assert.ok(listener, "response-finished history listener exists in src/app.js");
  const registered = new Map();
  const entries = [];
  const c = { addEventListener: (type, handler) => registered.set(type, handler) };
  new Function("c", "transcriptHistory", "fadeSubtitles", listener)(
    c,
    { append: (role, text) => entries.push({ role, text }) },
    () => {},
  );
  registered.get("response-finished")({
    detail: { status: "cancelled", audible: true, transcript: "spoken start, unheard tail" },
  });
  assert.equal(entries.length, 0, "cancelled partial transcript is never committed as fully heard");
  registered.get("response-finished")({
    detail: { status: "completed", audible: false, transcript: "completed reply" },
  });
  assert.deepEqual(entries, [{ role: "assistant", text: "completed reply" }]);
}

console.log("Transcript audibility tests: 6 scenarios passed");
