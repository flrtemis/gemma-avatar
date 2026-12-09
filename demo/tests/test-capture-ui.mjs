import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
const html = fs.readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const code = fs.readFileSync(new URL('../../src/app.js', import.meta.url), 'utf8');
const snippet = code.slice(code.indexOf('const captureStart ='), code.indexOf('const lipProfileStore ='));
for (const allowed of [true, false]) {
  const dom = new JSDOM(html, { url: 'https://preview.test/' });
  const { window } = dom;
  window.document.permissionsPolicy = { allowsFeature: () => allowed };
  let starts = 0, requested;
  const traces = [];
  class FakeCapture {
    constructor(options) { this.options = options; }
    async start(context, options) { starts++; requested = options; this.stream = {}; this.selectedTabMode = options.allowSelectedBrowserTab; }
    stop() { this.stream = null; }
  }
  new Function('document', 'window', 'navigator', 'stage', 'TabAudioExperiment', 'trace', snippet)(
    window.document, window, { mediaDevices: { getDisplayMedia() {} } }, { audioCtx: {} }, FakeCapture, (...args) => traces.push(args)
  );
  assert.equal(starts, 0, 'No auto-capture at initialization');
  assert.equal(window.document.querySelector('#capture-selected-tab').checked, false, 'Broad source consent never prechecked');
  window.document.querySelector('#capture-selected-tab').checked = true;
  window.document.querySelector('#capture-start').click();
  await new Promise(resolve => setImmediate(resolve));
  if (allowed) {
    assert.equal(starts, 1);
    assert.equal(requested.allowSelectedBrowserTab, true);
  } else {
    assert.equal(starts, 0);
    assert.match(window.document.querySelector('#capture-status').textContent, /embedding policy blocks/);
  }
  assert.equal(traces[0][0], 'capture-capability');
  assert.equal(traces[0][1].displayCapturePolicyAllowed, allowed);
}
console.log('Capture UI: no automatic capture, explicit source consent and host-policy diagnostics passed');
