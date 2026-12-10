/** App-authored choreography using the installed engine's rig/animation API. */
export const AUTHORED_GESTURES = [
  { id: 'wave', label: 'Wave hello', description: 'Raised open hand with alternating wrist rotations.', kind: 'authored', action: 'app_wave', mirrored: true },
  { id: 'appreciate', label: 'Appreciative bow', description: 'A small head-and-upper-body bow, then return to rest.', kind: 'authored', action: 'app_appreciate', mirrored: false },
  { id: 'presentbeats', label: 'Present · two beats', description: 'Two restrained open-hand emphasis beats, then release.', kind: 'authored', action: 'app_presentbeats', mirrored: true },
  { id: 'curious', label: 'Curious tilt', description: 'A gentle mirrored head-and-shoulder tilt with a brief upward eye glance, then settle.', kind: 'authored', action: 'app_curious', mirrored: true },
];
function stablePose(pose) {
  return Object.fromEntries(Object.entries(pose).map(([bone, axes]) => [bone,
    Object.fromEntries(Object.entries(axes).map(([axis, value]) => [axis,
      Array.isArray(value) ? (value[0] + value[1]) / 2 : value]))]));
}
export function installAuthoredGesture(head, id, mirror = false, duration = 2.5) {
  const entry = AUTHORED_GESTURES.find(g => g.id === id);
  if (!entry) throw new Error('Unknown authored gesture');
  if (!head.gestureTemplates || !head.animEmojis) throw new Error('Avatar animation engine is not ready');
  const release = () => head.stopGesture(250);
  // animFactory evaluates function-valued template entries once at compile
  // time; return the task rather than executing cleanup during compilation.
  const releaseTask = () => release;
  if (id === 'wave' || id === 'presentbeats') {
    const seed = head.gestureTemplates[id === 'wave' ? 'handup' : 'side'];
    if (!seed?.['LeftHand.rotation'] || !seed?.['LeftForeArm.rotation']) throw new Error('Required hand rig template is unavailable');
    const base = stablePose(seed);
    const offsets = id === 'wave' ? [0, -0.30, 0.30, -0.30, 0.30, 0] : [0, 0.12, 0, 0.12, 0];
    const names = offsets.map((offset, index) => {
      const name = `${entry.action}_pose${index}`;
      const pose = structuredClone(base);
      if (id === 'wave') pose['LeftHand.rotation'].z += offset;
      else pose['LeftForeArm.rotation'].z += offset;
      head.gestureTemplates[name] = pose;
      return name;
    });
    const dt = id === 'wave' ? [350, 230, 230, 230, 230, 230, 350] : [350, 250, 250, 250, 250, 350];
    head.animEmojis[entry.action] = {
      dt,
      // null duration avoids free-running timers: the parent animation owns
      // the lifecycle. Stop/replacement removes it, including its final task.
      vs: {
        gesture: [...names.map(name => [name, null, mirror, 160]), null],
        function: [...names.map(() => null), releaseTask],
      },
    };
  } else if (id === 'curious') {
    const direction = mirror ? -1 : 1;
    head.animEmojis[entry.action] = {
      dt: [320, 480, 1050, 480, 320],
      vs: {
        headMove: [0, 0, 0, 0, 0],
        headRotateZ: [0, 0.12 * direction, 0.18 * direction, 0.08 * direction, 0],
        headRotateX: [0, 0.02, 0.02, 0, 0],
        bodyRotateZ: [0, 0.01 * direction, 0.025 * direction, 0.01 * direction, 0],
        eyesLookUp: [0, 0.08, 0.16, 0.08, 0],
        function: [null, null, null, null, releaseTask],
      },
    };
  } else {
    head.animEmojis[entry.action] = {
      dt: [350, 450, 450, 350],
      vs: { headMove: [0, 0, 0, 0], headRotateX: [0.05, 0.16, 0.08, 0],
        bodyRotateX: [0.015, 0.055, 0.025, 0], function: [null, null, null, releaseTask] },
    };
  }
  // Pre-scale keyframes; avoid the engine's longer-duration redistribution
  // changing the intended beat spacing or total length.
  const animation = head.animEmojis[entry.action];
  const total = animation.dt.reduce((sum, ms) => sum + ms, 0);
  animation.dt = animation.dt.map(ms => ms * duration * 1000 / total);
  animation.dt[animation.dt.length - 1] = duration * 1000 - animation.dt.slice(0, -1).reduce((sum, ms) => sum + ms, 0);
  return entry.action;
}
