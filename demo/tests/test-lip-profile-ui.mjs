import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { LipProfileStore } from '../../src/lip-profile-store.js';
const dom = new JSDOM(fs.readFileSync(new URL('../../index.html', import.meta.url), 'utf8'), { url: 'https://preview.test/' });
const { window } = dom;
const script = fs.readFileSync(new URL('../../src/app.js', import.meta.url), 'utf8');
const snippet = script.slice(script.indexOf('const lipProfileStore ='), script.indexOf('const demoVoiceSelect ='));
const voice = { voiceURI: 'ava' };
let candidate = { word: 'baby', rate: 1.03, samples: [1.1, 1.2] };
const fakeLips = { _voiceKey: 'ava', candidateProfiles: () => structuredClone([candidate]), _wordRates: new Map(), _wordSamples: new Map() };
const ui = new Function('LipProfileStore', 'localStorage', 'document', 'window', 'Option', 'chooseDemoVoice', 'preferredDemoVoice', 'tabAudioExperiment', snippet + '\nreturn { setLips(lips) { learningLips = lips; }, reviewLipLearning, store: lipProfileStore };')(
  LipProfileStore, window.localStorage, window.document, window, window.Option, () => voice, 'ava', { attached: false }
);
ui.setLips(fakeLips);
ui.reviewLipLearning();
const words = window.document.querySelector('#lip-words');
assert.equal(words.options.length, 1);
words.options[0].selected = true;
words.dispatchEvent(new window.Event('change'));
assert.match(window.document.querySelector('#lip-evidence').textContent, /baby/);
window.document.querySelector('#lip-approve').click();
assert.match(window.document.querySelector('#lip-save-status').textContent, /Not saved/);
assert.equal(window.localStorage.length, 0);
window.document.querySelector('#lip-reason').value = 'The B closure is closer.';
candidate = { word: 'baby', rate: 1.08, samples: [1.2, 1.3] }; // Live changes after review.
window.document.querySelector('#lip-approve').click();
assert.equal(ui.store.list('ava')[0].rate, 1.03, 'Save only the snapshot actually reviewed');
assert.match(window.document.querySelector('#lip-save-status').textContent, /Saved your approved/);
words.options[0].selected = true;
window.document.querySelector('#lip-forget').click();
assert.deepEqual(ui.store.list('ava'), []);
voice.voiceURI = 'sonia';
ui.reviewLipLearning();
assert.equal(words.options.length, 0, 'Never show another voice’s candidates as approvable');
console.log('Actual settings UI: explicit approval, reason required, snapshot-safe save, forgetting and voice isolation passed');
