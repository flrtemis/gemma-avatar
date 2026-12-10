import assert from 'node:assert/strict';
globalThis.AudioWorkletNode ??= class AudioWorkletNode {};
const { AvatarStage, AVATAR_EXPRESSIONS, AVATAR_GAZE_TARGETS, AVATAR_IDLE_STYLES, AVATAR_MOODS } =
  await import('../../src/avatar.js');

const calls = [];
const rect = { left: 100, top: 50, width: 400, height: 500 };
const head = {
  armature: {},
  animQueue: [],
  opt: {},
  nodeAvatar: { getBoundingClientRect: () => rect },
  lookAtCamera: (ms) => calls.push(['camera', ms]),
  lookAhead: (ms) => calls.push(['ahead', ms]),
  lookAt: (x, y, ms) => calls.push(['point', x, y, ms]),
  setMood: (mood) => calls.push(['mood', mood]),
  speakEmoji: (emoji) => calls.push(['expression', emoji]),
};
const stage = new AvatarStage({ getBoundingClientRect: () => rect });
stage.head = head;

assert.deepEqual(AVATAR_MOODS, ['neutral', 'happy', 'angry', 'sad', 'fear', 'disgust', 'love', 'sleep']);
assert.ok(AVATAR_EXPRESSIONS.includes('😊'));
assert.deepEqual(AVATAR_GAZE_TARGETS, ['camera', 'ahead', 'left', 'right', 'up', 'down']);

assert.equal(stage.runTool('set_mood', { mood: 'happy' }), 'Mood set to happy.');
assert.deepEqual(calls.at(-1), ['mood', 'happy']);
assert.match(stage.runTool('set_mood', { mood: 'invented' }), /Unknown mood/);

assert.equal(stage.runTool('make_facial_expression', { emoji: '😊' }), 'Expressing 😊.');
assert.deepEqual(calls.at(-1), ['expression', '😊']);
assert.match(stage.runTool('make_facial_expression', { emoji: '🚀' }), /Unknown expression/);

assert.equal(stage.runTool('look_at', { target: 'camera', duration: 1.5 }), 'Looking camera · 1.5s.');
assert.deepEqual(calls.at(-1), ['camera', 1500]);
assert.equal(stage.runTool('look_at', { target: 'ahead', duration: 1 }), 'Looking ahead · 1.0s.');
assert.deepEqual(calls.at(-1), ['ahead', 1000]);
assert.equal(stage.runTool('look_at', { target: 'left', duration: 2 }), 'Looking left · 2.0s.');
assert.deepEqual(calls.at(-1), ['point', 172, 275, 2000]);
assert.equal(stage.runTool('look_at', { target: 'right' }), 'Looking right · 1.5s.');
assert.deepEqual(calls.at(-1), ['point', 428, 275, 1500]);
assert.equal(stage.runTool('look_at', { target: 'up' }), 'Looking up · 1.5s.');
assert.deepEqual(calls.at(-1), ['point', 300, 150, 1500]);
assert.equal(stage.runTool('look_at', { target: 'down' }), 'Looking down · 1.5s.');
assert.deepEqual(calls.at(-1), ['point', 300, 450, 1500]);
assert.match(stage.runTool('look_at', { target: 'behind' }), /Unknown gaze target/);
for (const duration of [0, 6.1, NaN, Infinity, '2']) {
  assert.match(stage.runTool('look_at', { target: 'camera', duration }), /duration/);
}

assert.equal(stage.runTool('set_idle_style', { style: 'subtle' }), 'Idle motion set to subtle.');
assert.equal(head.opt.avatarIdleEyeContact, AVATAR_IDLE_STYLES.subtle.eyeContact);
assert.equal(head.opt.avatarIdleHeadMove, AVATAR_IDLE_STYLES.subtle.headMove);
assert.equal(stage.getBodyState().idleStyle, 'subtle');
assert.equal(stage.getBodyState().gaze.lastAcceptedRequest.target, 'down');
assert.match(stage.runTool('set_idle_style', { style: 'invented' }), /Unknown idle style/);

const body = JSON.parse(stage.runTool('get_avatar_state', {}));
assert.equal(body.rigReady, true);
assert.equal(body.idleStyle, 'subtle');
assert.equal(body.gaze.lastAcceptedRequest.target, 'down');
console.log('Avatar control tools: mood, face expression, gaze targets, idle presets and truthful state feedback passed');
