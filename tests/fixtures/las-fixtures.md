# LAS/LAZ owned fixtures

All coordinates, colors and point fields are synthetic and authored for this repository. There is no third-party scan data.

`createLasFixture()` in `las-fixtures.mjs` generates LAS 1.4 record format 7. `createLasFixture(3, 2)` generates LAS 1.2 record format 3. Each contains four colored points at source origin `(600000, 5000000, 100)`, with a 1 mm local separation, intensity, classification, LAS user-data bytes 200–203 and exact double-precision GPS timestamps.

The two frozen LAZ encodings were generated using Python with `laspy==2.6.1` and `lazrs==0.8.0`:

```python
import laspy
laspy.read('owned.las').write('owned.laz')
laspy.read('legacy.las').write('legacy.laz')
```

These packages are only fixture authoring tools. The application and normal fixture checks need no Python, network access or encoder dependency. `createLasFixtures()` returns the deterministic decoded base64 bytes.

| Fixture | Bytes | SHA-256 |
| --- | ---: | --- |
| georeferenced.laz | 645 | `1396cab47aa54c1ae178d8c1d04668909bf60c0e0936c2fbd82b9be89cba9223` |
| legacy.laz | 431 | `233774687be320f501183e30be1c99d36354a93ca826ae383d646fd40da874a5` |

Browser tests exercise real laz-perf WASM decoding for both compression layouts and GLB export/re-import of editable object metadata, geographic placement and per-point data. LAS record formats 0–10 are also generated directly for parser tests. The LAZ decoder supports formats 0–3 and 6–8; compressed waveform formats 4, 5, 9 and 10 are rejected explicitly.
