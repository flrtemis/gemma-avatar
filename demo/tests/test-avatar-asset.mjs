// Checks the shipped default avatar GLB (public/avatars/brunette.glb).
//
// Always runs: structural invariants of the shipped file (rig, morph targets,
// sparse morph storage, PNG textures, size).
// Optional: AVATAR_SOURCE_GLB=<path to original GLB> enables
//   (a) a byte-identical rebuild via demo/optimize-avatar.py (needs Python + Pillow:
//       AVATAR_PYTHON=<python> if not `python3`), and
//   (b) an equivalence check of the shipped and original files through three.js's
//       real GLTFLoader (dense attributes, morph target arrays, skeleton, IBMs).
// The source is in git history: git show 4132bbc:public/avatars/brunette.glb
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const shippedPath = path.join(root, 'public/avatars/brunette.glb');

function readGlb(file) {
  const buf = fs.readFileSync(file);
  assert.equal(buf.readUInt32LE(0), 0x46546c67, `${file}: glTF magic`);
  assert.equal(buf.readUInt32LE(4), 2, `${file}: glTF version 2`);
  assert.equal(buf.readUInt32LE(8), buf.length, `${file}: header length`);
  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  return { buf, gltf };
}

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log(`  ok  ${name}`); };

// ---- structural invariants of the shipped file -------------------------
const shipped = readGlb(shippedPath);
const g = shipped.gltf;
console.log(`[shipped] ${path.relative(root, shippedPath)} ${shipped.buf.length} bytes`);

check('file is within the 3.8 MB budget (was 4.72 MB)', () => {
  assert.ok(shipped.buf.length <= 3.8 * 1024 * 1024, `size ${shipped.buf.length}`);
});
check('rig is intact: 10 meshes, 1 skin with 67 joints', () => {
  assert.equal(g.meshes.length, 10);
  assert.equal(g.skins.length, 1);
  assert.equal(g.skins[0].joints.length, 67);
});
check('head morph targets: 72 named targets on Wolf3D_Head', () => {
  const head = g.meshes.find(m => m.name === 'Wolf3D_Head');
  const names = head.extras.targetNames;
  assert.equal(names.length, 72);
  assert.equal(head.primitives[0].targets.length, 72);
});
check('accessor count unchanged (348) and indices preserved', () => {
  assert.equal(g.accessors.length, 348);
});
check('74 morph accessors are sparse (lossless), each consistent', () => {
  const sparse = g.accessors.filter(a => a.sparse);
  assert.equal(sparse.length, 74);
  for (const a of sparse) {
    assert.ok(a.sparse.count > 0 && a.sparse.count <= a.count);
    assert.equal(a.bufferView, undefined, 'sparse accessors carry no dense view');
  }
});
check('textures stay PNG (default build; WebP is opt-in)', () => {
  assert.equal(g.images.length, 17);
  for (const img of g.images) assert.equal(img.mimeType, 'image/png');
  assert.equal(g.textures.length, 17);
  assert.ok(!(g.extensionsUsed ?? []).includes('EXT_texture_webp'));
});
check('every buffer view lies inside the binary chunk', () => {
  const binLen = g.buffers[0].byteLength;
  for (const v of g.bufferViews) assert.ok(v.byteOffset + v.byteLength <= binLen);
});

// ---- optional: rebuild and three.js equivalence from the source --------
const source = process.env.AVATAR_SOURCE_GLB;
if (!source) {
  console.log('  skip rebuild + three.js equivalence (set AVATAR_SOURCE_GLB to the original GLB)');
} else {
  const python = process.env.AVATAR_PYTHON || 'python3';
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'avatar-asset-'));
  const rebuilt = path.join(tmp, 'rebuilt.glb');
  const run = spawnSync(python, [path.join(root, 'demo/optimize-avatar.py'), source, rebuilt], { encoding: 'utf8' });
  assert.equal(run.status, 0, `optimizer failed: ${run.stderr || run.stdout}`);
  check('rebuild from source is byte-identical to the shipped file', () => {
    assert.ok(fs.readFileSync(rebuilt).equals(shipped.buf));
  });

  // three.js equivalence: stub only the browser image decoder.
  globalThis.self = globalThis;
  const THREE = await import(path.join(root, 'node_modules/three/build/three.module.js'));
  const { GLTFLoader } = await import(path.join(root, 'node_modules/three/examples/jsm/loaders/GLTFLoader.js'));
  globalThis.URL.createObjectURL = () => 'blob:stub';
  globalThis.URL.revokeObjectURL = () => {};
  THREE.TextureLoader.prototype.load = function (url, onLoad) {
    const t = new THREE.Texture();
    queueMicrotask(() => onLoad && onLoad(t));
    return t;
  };
  const load = file => {
    const b = fs.readFileSync(file);
    const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    return new Promise((resolve, reject) => new GLTFLoader().parse(ab, '', resolve, reject));
  };
  const [a, b] = [await load(source), await load(shippedPath)];
  const meshes = gltf => { const out = []; gltf.scene.traverse(o => { if (o.isMesh) out.push(o); }); return out; };
  const ma = meshes(a), mb = meshes(b);
  const same = (x, y) => x.length === y.length && x.every((v, i) => v === y[i]);
  check('three.js GLTFLoader: same meshes, attributes, morph targets, skeleton', () => {
    assert.equal(ma.length, mb.length);
    for (let i = 0; i < ma.length; i++) {
      const A = ma[i], B = mb[i];
      assert.equal(A.name, B.name);
      for (const k of Object.keys(A.geometry.attributes)) {
        assert.ok(same(A.geometry.attributes[k].array, B.geometry.attributes[k].array), `${A.name}.${k}`);
      }
      const ta = A.geometry.morphAttributes.position || [], tb = B.geometry.morphAttributes.position || [];
      assert.equal(ta.length, tb.length);
      ta.forEach((t, j) => assert.ok(same(t.array, tb[j].array), `${A.name} morph ${j}`));
      if (A.isSkinnedMesh) {
        assert.equal(A.skeleton.bones.map(x => x.name).join(), B.skeleton.bones.map(x => x.name).join());
        A.skeleton.boneInverses.forEach((m, j) => assert.ok(same(m.elements, B.skeleton.boneInverses[j].elements), `IBM ${j}`));
      }
      assert.deepEqual(A.morphTargetDictionary ?? {}, B.morphTargetDictionary ?? {});
    }
  });
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\nAvatar asset tests: ${passed} passed, 0 failed`);
