import assert from 'node:assert/strict';
import fs from 'node:fs';
import { TabAudioExperiment } from '../../src/tab-audio-experiment.js';
const originalInterval = globalThis.setInterval, originalClear = globalThis.clearInterval;
const originalStream = globalThis.MediaStream;
let tick, captures = 0, sources = 0, attached = 0, detached = 0;
globalThis.setInterval = fn => { tick = fn; return 1; };
globalThis.clearInterval = () => {};
globalThis.MediaStream = class { constructor(tracks) { this.tracks = tracks; } };
let identity, surface, audioCount, video, audio, requested;
const track = () => ({ readyState: 'live', listeners: {}, stops: 0,
  stop() { this.stops++; this.readyState = 'ended'; },
  addEventListener(event, fn) { this.listeners[event] = fn; } });
let stream;
const devices = {
  setCaptureHandleConfig(config) { if (config.handle) identity = { origin: 'https://preview.test', handle: config.handle }; },
  async getDisplayMedia(options) { captures++; requested = options; return stream; },
};
let level = 0;
const context = { async resume() {}, createMediaStreamSource(s) {
  sources++; assert.equal(s.tracks.length, 1); assert.equal(s.tracks[0], audio);
  return { connect() {}, disconnect() {} };
}, createAnalyser() { return { fftSize: 0, getFloatTimeDomainData(samples) { samples.fill(level); }, disconnect() {} }; } };
function setup(overrides = {}) {
  surface = 'browser'; audioCount = 1; level = 0;
  video = track(); audio = track();
  video.getSettings = () => ({ displaySurface: surface });
  video.getCaptureHandle = () => identity;
  stream = { getTracks: () => [video, audio], getVideoTracks: () => [video], getAudioTracks: () => audioCount ? [audio] : [] };
  return new TabAudioExperiment({ mediaDevices: devices, origin: 'https://preview.test', topLevel: true,
    attachAudio: () => { attached++; }, detachAudio: () => { detached++; }, ...overrides });
}
try {
  let experiment = setup({ topLevel: false });
  await assert.rejects(() => experiment.start(context), /explicitly allow/);
  assert.equal(captures, 0);
  experiment = setup({ mediaDevices: {} });
  await assert.rejects(() => experiment.start(context), /does not expose/);
  assert.equal(captures, 0);
  experiment = setup(); surface = 'monitor';
  await assert.rejects(() => experiment.start(context), /exact preview/);
  assert.equal(video.stops, 1); assert.equal(audio.stops, 1); assert.equal(sources, 0);
  experiment = setup(); video.getCaptureHandle = () => ({ origin: 'https://elsewhere.test', handle: 'other' });
  await assert.rejects(() => experiment.start(context), /exact preview/);
  assert.equal(sources, 0);
  experiment = setup(); audioCount = 0;
  await assert.rejects(() => experiment.start(context), /tab audio/);
  assert.equal(sources, 0);
  experiment = setup();
  await experiment.start(context);
  assert.equal(requested.systemAudio, 'exclude');
  assert.equal(requested.surfaceSwitching, 'exclude');
  assert.equal(requested.selfBrowserSurface, 'include');
  assert.equal(requested.audio.suppressLocalAudioPlayback, false);
  assert.throws(() => experiment.useAudio(), /signal/);
  level = 0.02; tick();
  assert.equal(experiment.signalSeen, true);
  experiment.useAudio(); experiment.useAudio();
  assert.equal(attached, 1);
  identity = { origin: 'https://preview.test', handle: 'different-tab' };
  video.listeners.capturehandlechange();
  assert.equal(experiment.stream, null);
  assert.equal(detached, 1);
  assert.equal(video.stops, 1); assert.equal(audio.stops, 1);
  experiment = setup();
  await experiment.start(context);
  experiment.startedAt = performance.now() - 46000;
  tick();
  assert.equal(experiment.stream, null, 'Silent capture auto-stops');
  experiment = setup();
  await experiment.start(context);
  video.listeners.ended();
  assert.equal(experiment.stream, null, 'Browser Stop sharing cleans up');
  // Cancellation while the native picker is pending stops returned tracks.
  let resolvePicker;
  experiment = setup({ mediaDevices: { ...devices, getDisplayMedia: () => new Promise(resolve => { resolvePicker = resolve; }) } });
  const pending = experiment.start(context);
  experiment.stop(); resolvePicker(stream); await pending;
  assert.equal(video.stops, 1); assert.equal(audio.stops, 1);
  // Explicit expanded consent supports an embedded caller without Capture Handle.
  experiment = setup({ topLevel: false });
  video.getCaptureHandle = undefined;
  await experiment.start(context, { allowSelectedBrowserTab: true });
  assert.equal(experiment.selectedTabMode, true);
  assert.ok(experiment.stream);
  experiment.stop();
  // The broader mode still refuses windows/screens and absent tab audio.
  experiment = setup({ topLevel: false }); surface = 'window';
  await assert.rejects(() => experiment.start(context, { allowSelectedBrowserTab: true }), /browser tab/);
  assert.equal(video.stops, 1); assert.equal(audio.stops, 1);
  experiment = setup({ topLevel: false }); audioCount = 0;
  await assert.rejects(() => experiment.start(context, { allowSelectedBrowserTab: true }), /tab audio/);
  const code = fs.readFileSync(new URL('../../src/tab-audio-experiment.js', import.meta.url), 'utf8');
  assert.doesNotMatch(code, /getUserMedia\s*\(|new MediaRecorder|fetch\s*\(|XMLHttpRequest|new WebSocket/);
  console.log('Tab identity, source refusal, no-mic/no-upload path, signal gating, silent timeout, cancellation and stop tests passed');
} finally {
  globalThis.setInterval = originalInterval; globalThis.clearInterval = originalClear;
  if (originalStream) globalThis.MediaStream = originalStream; else delete globalThis.MediaStream;
}
