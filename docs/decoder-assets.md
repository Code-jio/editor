# Local decoder assets

The runtime uses the exact `three@0.185.1` package in `pnpm-lock.yaml`. Draco's glTF decoder, the Basis transcoder, KTX parser and Zstandard helper come from that package. Meshopt is its bundled decoder module, loaded on demand. Vite emits JS/WASM asset URLs with the configured deployment base; no model can select the decoder URL and no runtime CDN is used. CAD/BIM decoder versions and notices are documented in [cad-import.md](cad-import.md).

The glTF decoder asset manager is separate from the model's strict local-file resolver. KTX2 initializes its trusted transcoder first, then uses the model manager for texture URLs. Required extensions are checked before decoding. New loaders must preserve this boundary and register cleanup with the import attempt.

## Notices distributed with the build

`public/licenses/` is copied into the deployed application. The sources below identify the notice texts; they are not a claim that every bundled WASM binary was compiled from that repository revision. Decoder binaries are taken unchanged from the pinned Three.js package.

| Notice file | Source |
| --- | --- |
| `three-0.185.1.txt` | Installed `three/LICENSE` |
| `draco.txt` | [Draco license and included notices](https://github.com/google/draco/blob/554628821c3448319d7d4ae48db170b8c63e1aaf/LICENSE) |
| `basis-universal.txt`, `basis-NOTICE.txt` | [Basis Universal license](https://github.com/BinomialLLC/basis_universal/blob/1706f948a2f0992d7a6dc2a909f35690b508571c/LICENSE) and [NOTICE](https://github.com/BinomialLLC/basis_universal/blob/1706f948a2f0992d7a6dc2a909f35690b508571c/NOTICE) |
| `basis-MIT.txt`, `basis-BSD.txt`, `basis-zstd.txt` | Basis [bundled notices](https://github.com/BinomialLLC/basis_universal/tree/1706f948a2f0992d7a6dc2a909f35690b508571c/LICENSES) and [Zstandard license](https://github.com/BinomialLLC/basis_universal/blob/1706f948a2f0992d7a6dc2a909f35690b508571c/zstd/LICENSE) |
| `meshoptimizer.txt` | [Meshoptimizer 1.1 MIT license](https://github.com/zeux/meshoptimizer/blob/v1.1/LICENSE.md) |
| `ktx-parse.txt` | [KTX-Parse MIT license](https://github.com/donmccurdy/ktx-parse/blob/main/LICENSE) |
| `zstddec.txt` | [Zstddec and Zstandard notices](https://github.com/donmccurdy/zstddec/blob/ff24d680cc36af645d1e06d027f861e16ff79bf0/LICENSE) |

The model fixtures are original repository-authored geometry and pixels. Their encoder provenance is recorded separately in [compressed-fixtures.md](../tests/fixtures/compressed-fixtures.md). Runtime decoding does not depend on the encoder tools or sibling repositories.
