# Owned compression fixtures

`compressed-fixtures.mjs` contains frozen, deterministic bytes generated from
geometry and pixels authored for this repository. It does not contain any
downloaded model or texture. Normal fixture generation needs only Node.js;
encoders and sibling repositories are not runtime or test dependencies.

Integration exports:

- `compressedFixtureDefinitions`: `{ path, semantic }[]` for the main manifest.
- `compressedFixtureChecksums`: `{ path, byteLength, sha256 }[]` for integrity checks.
- `createCompressedFixtures()`: fresh `Map<string, Buffer>` on every call.

All keys are relative to `tests/fixtures`, starting with `generated/compressed/`.
The main fixture generator can append the definitions and map entries without
running an encoder. This module does not write files when imported.

## Fixture contents and assertions

| File | Bytes | Required extension |
| --- | ---: | --- |
| `draco.glb` | 1640 | `KHR_draco_mesh_compression` |
| `meshopt.glb` | 2348 | `EXT_meshopt_compression` |
| `meshopt-khr.glb` | 2352 | `KHR_meshopt_compression` |
| `ktx2.glb` | 1892 | `KHR_texture_basisu` |
| `checker.ktx2` | 272 | Standalone copy of the GLB's UASTC texture |

Each GLB contains one triangle, three vertices, normals `[0, 0, 1]`, UVs
`[0, 0, 1, 0, 0.5, 1]`, and a double-sided metallic-roughness material.
Position bounds are `[-0.5, -0.5, 0]` through `[0.5, 0.5, 0]`; allow `0.0001`
position tolerance for Draco quantization. The mesh and node are named
`CompressedTriangle`. Node extras contain `fixture: "owned-compressed-triangle"`,
`editable: true`, and `codec: "draco" | "meshopt" | "meshopt-khr" | "ktx2"`.
Primitive extras contain `fixtureGeometry: "owned-triangle"`.

The 8 by 8 image has four 4 by 4 quadrants. Pixels where `(x < 4) === (y < 4)`
are opaque red `[255, 0, 0, 255]`; other pixels are opaque green
`[0, 255, 0, 255]`. Draco/Meshopt files embed an owned PNG of these pixels.
The KTX2 file embeds UASTC in the sRGB color space, one mip level, no Zstandard
supercompression. Libktx's RGBA32 transcode reproduces **every** original pixel
exactly. GPU-specific compressed texture transcodes may introduce rounding, so
browser screenshot comparisons should allow appropriate color tolerance.

`meshopt-khr.glb` uses the same compressed streams as the EXT fixture, with all
extension keys/declarations renamed and its codec extra updated. This exercises
the newer loader registration with the shared stream format; it does not cover
all features added by KHR_meshopt_compression.

## Encoder provenance and regeneration

Maintainer-only script: `sources/generate-compressed-payloads.mjs`.
Its explicit `--codec-root` may point to any prepared `node_modules` containing:

- `@gltf-transform/core` and `@gltf-transform/extensions` **3.10.1**.
- `draco3dgltf` **1.5.7**, sequential mode, encode/decode speed 5,
  16-bit position/normal/UV quantization.
- `meshoptimizer` **0.20.0**, EXT extension's QUANTIZE encoder method, no
  geometry simplification, no application of a quantization transform.

The first generation read those installed packages from the adjacent sharpGLTF
checkout without modifying it. Package versions are checked before regeneration.
The renderer/runtime still uses this repository's pinned Three.js decoders.

KTX2 compression uses official
[KTX-Software 4.4.2 Web libktx](https://github.com/KhronosGroup/KTX-Software/releases/tag/v4.4.2).
The archive URL is:

`https://github.com/KhronosGroup/KTX-Software/releases/download/v4.4.2/KTX-Software-4.4.2-Web-libktx.zip`

SHA-256 values:

| Asset | SHA-256 |
| --- | --- |
| ZIP | `1d4598a290ccb654d6a33c074c4ca96f0c5ccef99e042323eaa4d1230d4de63d` |
| `libktx.js` | `96422b4d0d0de173b9796711379b1525585aa03f8f662ad7794f2dd088da32c7` |
| `libktx.wasm` | `839d8f70377b03e41a73f18ffc3839f87418079792cef4d82aae824a8241c7f0` |

The script verifies JS and WASM hashes before executing the encoder. The official
wrapper forces one thread and disables SSE. The requested parameters also set
`uastc: true`, `qualityLevel: 255`, one thread, and the default ETC1S compression
level (not used for UASTC). No encoder binary, JS bundle, or WASM is committed;
the local extraction belongs in ignored `test-results/tools/`.

Example from the repository root after preparing the exact tools:

```powershell
node tests/fixtures/sources/generate-compressed-payloads.mjs --codec-root ../sharpGLTF/node_modules --ktx-dir test-results/tools/ktx-4.4.2 --output tests/fixtures/compressed-fixtures.mjs
```

Regeneration verifies Draco and Meshopt decoding, vertex/index counts, positions,
editable extras, and the exact KTX2 RGBA32 pixels before writing the frozen module.
Two independent invocations produced byte-identical modules (SHA-256
`6eab67f2a51e818a02d95fefe7802766411dc68559a501e86dc7290a1dee4cca`).
Frozen file hashes are also exported by the module.

These checks establish fixture validity and reproducibility. Application import,
renderer capability detection, worker cleanup, base-path asset loading, and GLB
export texture conversion still require the application's browser tests.
