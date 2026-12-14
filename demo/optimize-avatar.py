#!/usr/bin/env python3
"""Reproducibly reduce the stored data in a glTF-binary (GLB) avatar.

The transformations preserve numeric accessor values and decoded texture
texels, but do not guarantee pixel-identical browser rendering (see
AVATAR_ASSETS.md). They are checked against the source before anything is
written:

1. Morph-target deltas are re-stored as *sparse* accessors. Vertices whose
   delta is numerically zero are omitted (the glTF spec defines them as zero).
   Float comparison is numeric, so -0.0 counts as zero; the reconstructed value
   is +0.0, which every morph sum treats identically. All other values are
   copied bit-for-bit.
2. OPT-IN (--webp): embedded PNG textures re-encoded as lossless WebP referenced
   through EXT_texture_webp, only when the WebP decodes to the exact source
   pixels and is smaller. The default build keeps the PNG textures unchanged.
   Measured: the WebP build decodes to identical texels, yet renders with a
   small, unexplained difference in the headless browser (see AVATAR_ASSETS.md),
   so it is not the default. Lossy WebP was also rejected (no meaningful extra
   saving, and it changes texels).

Everything else is copied unchanged: geometry, skin weights, inverse bind
matrices, node/mesh/material/texture indices, accessor indices and morph names.

The output is written only after the *written bytes* are parsed back and
checked against the source (every accessor's dense data and every texture's
decoded pixels).

Usage (the source lives in git history, so nothing is duplicated in the repo):

  git show 4132bbc:public/avatars/brunette.glb > /tmp/brunette-src.glb
  python3 demo/optimize-avatar.py /tmp/brunette-src.glb public/avatars/brunette.glb \
      --report /tmp/avatar-optimization-report.json
  # add --webp for the opt-in WebP texture variant (not the shipped default)

Requires Pillow built with WebP support: pip install pillow
"""
import argparse
import io
import json
import struct
import sys
from pathlib import Path

try:
    from PIL import Image
except ImportError:  # pragma: no cover - environment guard
    sys.exit("optimize-avatar: Pillow is required (pip install pillow)")

GLB_MAGIC = 0x46546C67  # "glTF"
CHUNK_JSON = 0x4E4F534A
CHUNK_BIN = 0x004E4942
FLOAT32 = 5126
UINT16 = 5123
UINT32 = 5125
COMPONENT_FORMAT = {5120: "b", 5121: "B", 5122: "h", 5123: "H", 5125: "I", 5126: "f"}
COMPONENT_SIZE = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
TYPE_COUNT = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT2": 4, "MAT3": 9, "MAT4": 16}


def read_glb_bytes(data, label="GLB"):
    magic, version, length = struct.unpack_from("<III", data, 0)
    if magic != GLB_MAGIC or version != 2 or length != len(data):
        raise ValueError(f"{label}: not a valid glTF 2.0 GLB container")
    offset, gltf, binary = 12, None, b""
    while offset < len(data):
        chunk_len, chunk_type = struct.unpack_from("<II", data, offset)
        body = data[offset + 8: offset + 8 + chunk_len]
        if chunk_type == CHUNK_JSON:
            gltf = json.loads(body.decode("utf-8"))
        elif chunk_type == CHUNK_BIN:
            binary = body
        offset += 8 + chunk_len
    if gltf is None:
        raise ValueError(f"{label}: missing JSON chunk")
    return gltf, binary


def write_glb(gltf, binary):
    js = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    js += b" " * (-len(js) % 4)
    binary = binary + b"\0" * (-len(binary) % 4)
    total = 12 + 8 + len(js) + 8 + len(binary)
    out = struct.pack("<III", GLB_MAGIC, 2, total)
    out += struct.pack("<II", len(js), CHUNK_JSON) + js
    out += struct.pack("<II", len(binary), CHUNK_BIN) + binary
    return out


def elem_size(acc):
    return TYPE_COUNT[acc["type"]] * COMPONENT_SIZE[acc["componentType"]]


def dense_elements(gltf, binary, idx):
    """Per-element byte strings for accessor idx with the sparse overlay applied, plus a struct format."""
    acc = gltf["accessors"][idx]
    size = elem_size(acc)
    fmt = "<" + COMPONENT_FORMAT[acc["componentType"]] * TYPE_COUNT[acc["type"]]
    count = acc["count"]
    zero = bytes(size)
    out = [zero] * count
    if "bufferView" in acc:
        view = gltf["bufferViews"][acc["bufferView"]]
        stride = view.get("byteStride", size)
        base = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
        out = [binary[base + i * stride: base + i * stride + size] for i in range(count)]
    sparse = acc.get("sparse")
    if sparse:
        ind, val = sparse["indices"], sparse["values"]
        iview = gltf["bufferViews"][ind["bufferView"]]
        vview = gltf["bufferViews"][val["bufferView"]]
        isz = COMPONENT_SIZE[ind["componentType"]]
        ifmt = {1: "B", 2: "H", 4: "I"}[isz]
        ibase = iview.get("byteOffset", 0) + ind.get("byteOffset", 0)
        vbase = vview.get("byteOffset", 0) + val.get("byteOffset", 0)
        for k in range(sparse["count"]):
            (target,) = struct.unpack_from("<" + ifmt, binary, ibase + k * isz)
            src = vbase + k * size
            out[target] = binary[src: src + size]
    return out, fmt


def morph_only_accessor_ids(gltf):
    morph, plain = set(), set()
    for mesh in gltf["meshes"]:
        for prim in mesh["primitives"]:
            for target in prim.get("targets", []):
                morph.update(target.values())
            plain.update(prim.get("attributes", {}).values())
            if "indices" in prim:
                plain.add(prim["indices"])
    return morph - plain  # an accessor shared with a regular attribute stays dense


def plan_sparse_conversion(gltf, binary):
    """(accessor, nonzero indices, dense elements, index component type) for profitable conversions."""
    plans = []
    for idx in sorted(morph_only_accessor_ids(gltf)):
        acc = gltf["accessors"][idx]
        if acc["componentType"] != FLOAT32 or "sparse" in acc or "bufferView" not in acc:
            continue
        dense, fmt = dense_elements(gltf, binary, idx)
        size = elem_size(acc)
        nz = [i for i, el in enumerate(dense) if not all(v == 0.0 for v in struct.unpack(fmt, el))]
        index_type = UINT16 if acc["count"] <= 0xFFFF else UINT32
        sparse_cost = len(nz) * (size + COMPONENT_SIZE[index_type])
        if nz and sparse_cost < acc["count"] * size:
            plans.append((idx, nz, dense, index_type))
    return plans


def encode_texture_source(png_bytes):
    """('webp', bytes) when lossless WebP reproduces the PNG exactly and is smaller; else ('png', bytes)."""
    src = Image.open(io.BytesIO(png_bytes))
    src.load()
    has_alpha = src.mode in ("RGBA", "LA", "PA") or "transparency" in src.info
    rgba = src.convert("RGBA")
    pil = rgba if has_alpha else rgba.convert("RGB")
    buf = io.BytesIO()
    pil.save(buf, format="WEBP", lossless=True, method=6)
    webp = buf.getvalue()
    if len(webp) >= len(png_bytes):
        return "png", png_bytes
    decoded = Image.open(io.BytesIO(webp))
    decoded.load()
    if decoded.convert("RGBA").tobytes() != rgba.tobytes():
        return "png", png_bytes
    return "webp", webp


def image_payload(gltf, binary, img_idx):
    view = gltf["bufferViews"][gltf["images"][img_idx]["bufferView"]]
    start = view.get("byteOffset", 0)
    return binary[start: start + view["byteLength"]]


def optimize(source, output, report_path=None, use_webp=False):
    src_bytes = Path(source).read_bytes()
    gltf, binary = read_glb_bytes(src_bytes, source)
    report = {"source_bytes": len(src_bytes), "morph": {}, "images": []}
    textured = sum(1 for t in gltf.get("textures", []) if "source" in t)

    # ---- 1. encoding decision for every embedded image ----------------
    users_of_image = {}
    for tex_idx, tex in enumerate(gltf.get("textures", [])):
        if "source" in tex:
            users_of_image.setdefault(tex["source"], []).append(tex_idx)
    decisions = {}  # image index -> (kind, payload)
    for img_idx, img in enumerate(gltf.get("images", [])):
        if "bufferView" not in img:
            raise ValueError(f"image {img_idx} is not embedded; only GLB-embedded images are supported")
        png = image_payload(gltf, binary, img_idx)
        kind, payload = encode_texture_source(png) if use_webp else ("png", png)
        decisions[img_idx] = (kind, payload)
        report["images"].append({"image": img_idx, "textures": users_of_image.get(img_idx, []),
                                 "decision": kind, "png_bytes": len(png), "stored_bytes": len(payload)})

    # ---- 2. sparse morph deltas (computed on the untouched source) ----
    plans = plan_sparse_conversion(gltf, binary)
    replaced = {p[0] for p in plans}
    report["morph"] = {
        "accessors_converted": len(plans),
        "dense_bytes": sum(gltf["accessors"][p[0]]["count"] * elem_size(gltf["accessors"][p[0]]) for p in plans),
        "sparse_bytes": sum(len(p[1]) * (elem_size(gltf["accessors"][p[0]]) + COMPONENT_SIZE[p[3]]) for p in plans),
    }

    # ---- 3. rebuild the binary with only still-referenced data ---------
    needed = set()
    for idx, acc in enumerate(gltf["accessors"]):
        if idx in replaced:
            continue
        if "bufferView" in acc:
            needed.add(acc["bufferView"])
        if "sparse" in acc:
            needed.add(acc["sparse"]["indices"]["bufferView"])
            needed.add(acc["sparse"]["values"]["bufferView"])
    for img_idx, (kind, _) in decisions.items():
        if kind == "png":
            needed.add(gltf["images"][img_idx]["bufferView"])

    new_views, new_bin = [], bytearray()

    def append(payload, extra=None):
        new_bin.extend(b"\0" * ((-len(new_bin)) % 4))
        view = {"buffer": 0, "byteOffset": len(new_bin), "byteLength": len(payload)}
        if extra:
            view.update(extra)
        new_bin.extend(payload)
        new_views.append(view)
        return len(new_views) - 1

    remap = {}
    for old_idx in sorted(needed):
        old = gltf["bufferViews"][old_idx]
        start = old.get("byteOffset", 0)
        payload = binary[start: start + old["byteLength"]]
        extra = {k: v for k, v in old.items() if k not in ("buffer", "byteOffset", "byteLength")}
        remap[old_idx] = append(payload, extra)

    for acc_idx, nz, dense, index_type in plans:
        acc = gltf["accessors"][acc_idx]
        ifmt = "H" if index_type == UINT16 else "I"
        iview = append(struct.pack("<" + ifmt * len(nz), *nz))
        vview = append(b"".join(dense[i] for i in nz))
        acc.pop("bufferView", None)
        acc.pop("byteOffset", None)
        acc["sparse"] = {"count": len(nz),
                         "indices": {"bufferView": iview, "componentType": index_type},
                         "values": {"bufferView": vview}}

    for acc_idx, acc in enumerate(gltf["accessors"]):
        if acc_idx in replaced:
            continue
        if "bufferView" in acc:
            acc["bufferView"] = remap[acc["bufferView"]]
        if "sparse" in acc:
            acc["sparse"]["indices"]["bufferView"] = remap[acc["sparse"]["indices"]["bufferView"]]
            acc["sparse"]["values"]["bufferView"] = remap[acc["sparse"]["values"]["bufferView"]]

    # ---- 4. images: lossless WebP via EXT_texture_webp, or the original PNG ----
    new_images, image_map, any_webp = [], {}, False
    for img_idx, (kind, payload) in sorted(decisions.items()):
        if kind == "webp":
            view = append(payload, {"name": f"avatar-image-{img_idx}"})
            image_map[img_idx] = len(new_images)
            new_images.append({"bufferView": view, "mimeType": "image/webp"})
            any_webp = True
        else:
            image_map[img_idx] = len(new_images)
            new_images.append({"bufferView": remap[gltf["images"][img_idx]["bufferView"]],
                               "mimeType": "image/png"})
    for tex in gltf.get("textures", []):
        if "source" not in tex:
            continue
        img_idx = tex.pop("source")
        if decisions[img_idx][0] == "webp":
            tex.setdefault("extensions", {})["EXT_texture_webp"] = {"source": image_map[img_idx]}
        else:
            tex["source"] = image_map[img_idx]
    gltf["images"] = new_images
    if any_webp:
        gltf["extensionsUsed"] = sorted(set(gltf.get("extensionsUsed", [])) | {"EXT_texture_webp"})
        gltf["extensionsRequired"] = sorted(set(gltf.get("extensionsRequired", [])) | {"EXT_texture_webp"})
    gltf["bufferViews"] = new_views
    gltf["buffers"] = [{"byteLength": len(new_bin)}]

    out_bytes = write_glb(gltf, bytes(new_bin))

    # ---- 5. verify the bytes that would ship ---------------------------
    failures = verify(src_bytes, out_bytes)
    report["output_bytes"] = len(out_bytes)
    report["reduction_percent"] = round(100 * (1 - len(out_bytes) / len(src_bytes)), 1)
    report["checks"] = {"failures": failures, "accessors_compared": len(gltf["accessors"]),
                        "textures_compared": textured}
    _emit(report, report_path)
    if failures:
        sys.exit("optimize-avatar: verification failed; no file written:\n  " + "\n  ".join(failures))
    Path(output).write_bytes(out_bytes)
    return report


def verify(src_bytes, out_bytes):
    """Exact comparison of the shipped bytes against the source: numeric for floats, bytes otherwise."""
    failures = []
    src_gltf, src_bin = read_glb_bytes(src_bytes, "source")
    out_gltf, out_bin = read_glb_bytes(out_bytes, "output")
    if len(src_gltf["accessors"]) != len(out_gltf["accessors"]):
        failures.append("accessor count changed")
    for idx in range(min(len(src_gltf["accessors"]), len(out_gltf["accessors"]))):
        a, fmt = dense_elements(src_gltf, src_bin, idx)
        b, _ = dense_elements(out_gltf, out_bin, idx)
        if fmt.endswith("f"):
            same = len(a) == len(b) and all(struct.unpack(fmt, x) == struct.unpack(fmt, y) for x, y in zip(a, b))
        else:
            same = a == b
        if not same:
            failures.append(f"accessor {idx}: dense data differs")

    if len(src_gltf.get("textures", [])) != len(out_gltf.get("textures", [])):
        failures.append("texture count changed")
    for tex_idx, tex in enumerate(src_gltf.get("textures", [])):
        if "source" not in tex:
            continue
        out_tex = out_gltf["textures"][tex_idx]
        ref_img = src_gltf["images"][tex["source"]]
        ref_view = src_gltf["bufferViews"][ref_img["bufferView"]]
        ref_start = ref_view.get("byteOffset", 0)
        ref_bytes = src_bin[ref_start: ref_start + ref_view["byteLength"]]
        if "EXT_texture_webp" in out_tex.get("extensions", {}):
            out_img = out_gltf["images"][out_tex["extensions"]["EXT_texture_webp"]["source"]]
        else:
            out_img = out_gltf["images"][out_tex["source"]]
        view = out_gltf["bufferViews"][out_img["bufferView"]]
        out_start = view.get("byteOffset", 0)
        out_payload = out_bin[out_start: out_start + view["byteLength"]]
        if out_img["mimeType"] == "image/png":
            if out_payload != ref_bytes:
                failures.append(f"texture {tex_idx}: PNG bytes changed")
            continue
        ref = Image.open(io.BytesIO(ref_bytes))
        ref.load()
        got = Image.open(io.BytesIO(out_payload))
        got.load()
        if got.size != ref.size or got.convert("RGBA").tobytes() != ref.convert("RGBA").tobytes():
            failures.append(f"texture {tex_idx}: lossless WebP does not reproduce source pixels")
    return failures


def _emit(report, report_path):
    text = json.dumps(report, indent=2)
    if report_path:
        Path(report_path).write_text(text + "\n", encoding="utf-8")
    print(text)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source")
    parser.add_argument("output")
    parser.add_argument("--report")
    parser.add_argument("--webp", action="store_true", help="opt-in lossless WebP textures (not the default)")
    args = parser.parse_args()
    optimize(args.source, args.output, args.report, use_webp=args.webp)


if __name__ == "__main__":
    main()
