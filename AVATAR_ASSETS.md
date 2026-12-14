# Default avatar asset: sparse storage with measured render comparison

`public/avatars/brunette.glb` is the avatar every page load downloads first, so
its size is the dominant startup payload. This document records how the shipped
file was produced, what was verified, and what was rejected. The morph data is
sparsely stored and structural comparisons match, but the rendered output is
not pixel-identical; see the comparison below.

## Result

| | Source (commit `4132bbc`) | Shipped |
| --- | ---: | ---: |
| File size | 4,721,528 B | 3,669,884 B (**−22.3%**) |
| Morph-target storage | 1,771,104 B dense | 713,160 B sparse (74 accessors) |
| Textures | 17 PNG | 17 PNG (unchanged) |

The reduction comes entirely from sparse storage of morph-target deltas. Only
29.5% of morph-vertex deltas are non-zero, so the zeros are stored implicitly,
as the glTF spec defines. The sparse accessors reconstruct to the same numeric
values (including `-0.0` normalized to `+0.0`), but the headless render
comparison found a small measurable pixel difference; do not describe this
asset as visually lossless or pixel-identical.

## How it is produced

```bash
git show 4132bbc:public/avatars/brunette.glb > /tmp/brunette-src.glb
pip install pillow
python3 demo/optimize-avatar.py /tmp/brunette-src.glb public/avatars/brunette.glb \
    --report /tmp/avatar-optimization-report.json
```

The script rebuilds the binary chunk, keeps every accessor index, and writes the
output only after parsing the **written bytes** back and comparing them with the
source. Accessor data is compared numerically for floats and byte-for-byte for
integers. A failed check exits non-zero and writes nothing.

## Verification

- `node demo/tests/test-avatar-asset.mjs`: structural invariants (rig, 67 joints,
  72 head morph targets, 348 accessors, 74 sparse accessors, 17 PNG textures,
  size budget). With `AVATAR_SOURCE_GLB` set, it also checks that a rebuild is
  byte-identical to the shipped file and that three.js's `GLTFLoader` produces
  identical meshes, attributes, morph arrays, skeleton and inverse bind matrices
  for both files (1,008 comparisons, 0 differences). A negative control confirmed
  that a single perturbed morph value is detected.
- Khronos `gltf-validator` (run once during development, not a repo dependency):
  0 errors and the same 15 warnings as the source.
- Headless Chromium render of the real preview page, same camera and a frozen
  clock/RNG: the source-vs-shipped difference (mean 0.040 levels, 0.062% of pixels
  above 8 levels) is close to the source-vs-source noise floor (0.011 / 0.013%).
  It is **not pixel-identical**. The cause is not isolated; candidates include the
  −0.0 → +0.0 normalisation of zero deltas and renderer nondeterminism.

## Rejected: WebP textures (available as `--webp`, not the default)

Lossless WebP reproduces the PNG texels exactly, and the script can emit it
through `EXT_texture_webp`. Shipping it would save another 0.6 MB (to 3.31 MB, −30%),
but in the headless render it produced a larger, edge-following difference across
face, hair and outfit (mean 0.84 levels, 2.1% of pixels above 8). The texel data
is identical, so the cause lies in the browser's texture path, and it is not yet
explained. Until it is, the PNG build is the default.

Lossy WebP was also rejected. At quality 90 it saved only about 15 KB more than
the lossless path while changing texels.

## Licence

`brunette.glb` is CC BY-NC 4.0 (Ready Player Me asset, see README). The shipped
file is a derivative with the same rig and textures, so the same non-commercial
terms and attribution apply.

## Limits and next steps

- Geometry (about 0.34 MB base plus 0.18 MB skin) and sparse morph values are
  still float32. Quantising them (KHR_mesh_quantization) would be lossy and needs
  a visual gate.
- Draco or meshopt would require TalkingHead to enable a decoder. It currently
  calls a plain `GLTFLoader` (Draco only when `dracoEnabled`), so this is a change
  to the render path, not only to the asset.
- The 4 MB `cmudict.json` is loaded only by the browser-voice demo. Serving it
  with cache headers would help that path, but it is not on the default startup path.
