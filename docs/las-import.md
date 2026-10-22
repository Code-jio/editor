# LAS / LAZ import and userData

The LAS adapter supports versions 1.0–1.4 and point record formats 0–10. The pinned `laz-perf@0.0.7` WASM decoder supports compressed formats 0–3 and 6–8. Compressed waveform formats 4, 5, 9 and 10 are rejected with a conversion suggestion. Uncompressed waveform formats import their normal point attributes and explicitly warn that waveform descriptors/samples are not retained.

Imports are limited to 2,000,000 points and 256 MiB per file. There is no automatic sampling. Each import uses a dedicated worker with transferred input/output buffers, cancellation, a 120-second deadline, and termination on every completion/error path. Vite packages the decoder and WASM as local application assets, including deployment base paths; files cannot supply alternate decoder URLs.

## Coordinates and display

The first point defines `userData.pointCloud.origin`. Local XYZ positions subtract that source point in integer space before scaling into float32 geometry. The original Points object's translation holds the source world origin. After parsing, the editor asks for the source length unit and uniformly converts the complete object, including this origin, to metres. Source metadata such as origin, scale and offset remains unchanged. LAS scale/offset decoding does not identify the coordinate system's length unit. Source axes remain unchanged; CRS metadata is stored, never applied as an automatic reprojection. Selecting a length unit cannot convert geographic longitude/latitude to projected metres. Local float32 coordinates may still round very large local extents; original integer coordinate bytes are not retained. See [workspace units](model-units.md).

Points render at a fixed three-pixel size. The output is ordinary glTF POINTS when exported as GLB, not a LAS/LAZ file.

## Object metadata versus per-point user data

`root.userData` remains ordinary editable JSON, including nested application fields supplied by a metadata sidecar or entered in the inspector. `userData.pointCloud` contains the LAS header summary, origin, scale, offset, source bounds, file source ID, global encoding, classification field descriptions, CRS records and VLR/EVLR record summaries. Supported CRS payloads are WKT (2111/2112) and GeoTIFF records (34735/34736/34737), capped at 1 MiB. No CRS validity or authority matching is inferred from these bytes.

LAS also has an unrelated **per-point unsigned `User Data` byte**. It is preserved as `_user_data` geometry data, not copied over the editable JSON object. Other supported attributes are:

| Three.js attribute | Storage | Interpretation |
| --- | --- | --- |
| `position` | float32 VEC3 | Local XYZ |
| `color` | float32 VEC3 | Source 16-bit RGB divided by 65535 |
| `_intensity` | uint16 SCALAR | Original intensity |
| `_classification` | uint8 SCALAR | Classification code |
| `_user_data` | uint8 SCALAR | Original LAS user byte |
| `_return_number`, `_number_of_returns` | uint8 SCALAR | Return information |
| `_point_source_id` | uint16 SCALAR | Point source ID |
| `_classification_flags` | uint8 SCALAR | Synthetic/key-point/withheld/overlap bits |
| `_scan_flags` | uint8 SCALAR | Scan direction and edge-of-flight-line bits |
| `_scanner_channel` | uint8 SCALAR | Scanner channel in formats 6–10 |
| `_scan_angle` | float32 SCALAR | Degrees; modern signed short multiplied by 0.006 |
| `_gps_time` | uint16 VEC4 | Original IEEE754 float64 bytes as four little-endian words, low word first |
| `_near_infrared` | uint16 SCALAR | Near-infrared value in formats 8/10 |

GPS timestamps retain every original bit, rather than losing precision through a float32 conversion. Interpret their time convention using `globalEncoding` bit 0. glTF custom semantics use upper-case names (for example `_USER_DATA`); Three.js restores lower-case attribute names on import. Scalar storage may be interleaved/aligned after GLB import; read accessor components, not raw backing-array length.

## Explicit limits

Custom VLR/EVLR payloads, Extra Bytes fields, and waveform data are not retained in the editable/exported object. Imports report warnings when these payloads are present. Record identifiers and descriptions are retained to aid source inspection. This is an editing/visualization import, not a lossless LAS archive or a per-point classification editor.

## Verification and sources

Synthetic repository-owned LAS/LAZ fixtures exercise real browser WASM decoding and GLB round trips of placement, per-point attributes, exact GPS words, and nested Chinese business metadata. Fixture provenance is documented in [las-fixtures.md](../tests/fixtures/las-fixtures.md).

Parser layout follows [ASPRS LAS 1.4 R15](https://www.asprs.org/wp-content/uploads/2019/07/LAS_1_4_r15.pdf). Decoder APIs and supported format dispatch follow [laz-perf](https://github.com/hobuinc/laz-perf) and its [decompressor implementation](https://github.com/hobuinc/laz-perf/blob/master/cpp/lazperf/lazperf.cpp). The shipped Apache-2.0 notice is `public/licenses/laz-perf-0.0.7.txt`, sourced from the project's [3.4.0 COPYING](https://github.com/hobuinc/laz-perf/blob/3.4.0/COPYING). The actual decoder bytes are taken unchanged from the pinned npm package; the license source is not a claim that the binary was built from that tag.
