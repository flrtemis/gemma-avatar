import assert from 'node:assert/strict';
import { chooseDemoVoice, setDemoVoice, rankDemoVoices, speakDemoText } from '../../src/demo-voice.js';
const voices = [
  { name: 'Generic', voiceURI: 'generic', lang: 'en-US' },
  { name: 'Jenny Natural', voiceURI: 'natural', lang: 'en-US' },
  { name: 'Other Premium', voiceURI: 'other', lang: 'fr-FR' },
];
assert.equal(rankDemoVoices(voices)[0].voiceURI, 'natural');
assert.equal(voices[0].voiceURI, 'generic');
assert.equal(chooseDemoVoice(voices, 'generic').voiceURI, 'generic');
assert.equal(chooseDemoVoice(voices, 'missing').voiceURI, 'natural');
assert.equal(chooseDemoVoice([]), null);
let spoken;
globalThis.window = { speechSynthesis: { getVoices: () => voices, speak: u => { spoken = u; } }, SpeechSynthesisUtterance: true };
globalThis.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
setDemoVoice('generic');
speakDemoText('Handler supplied words.');
assert.equal(spoken.voice.voiceURI, 'generic');
assert.equal(spoken.text, 'Handler supplied words.');
setDemoVoice('');
speakDemoText('Another handler reply.');
assert.equal(spoken.voice.voiceURI, 'natural');
assert.equal(spoken.lang, 'en-US');
delete globalThis.window;
delete globalThis.SpeechSynthesisUtterance;
console.log('Demo voice selection tests passed');
