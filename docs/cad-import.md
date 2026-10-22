# CAD and BIM imports

The native IFC schema families are IFC2X3, IFC4 and IFC4X3. This does not guarantee support for every entity or geometric representation. Incompatible schema aliases are rejected; the deterministic regression model exercises IFC4.

STEP (`.step`, `.stp`), IGES (`.iges`, `.igs`) and IFC (`.ifc`) are decoded locally in a dedicated Web Worker. Model bytes are not uploaded. Each import gets its own worker, which is terminated when it finishes, fails, times out, or is cancelled. Only transferable typed geometry buffers and JSON metadata cross to the UI thread. The initial editor load does not fetch these decoders.

STEP and IGES use **occt-import-js 0.0.23**. Output coordinates are metres; OCCT bakes shape placements into vertices and normals. The viewer retains the hierarchy and names returned by the decoder, mesh/face colors and source B-Rep face triangle ranges. It does not retain editable B-Rep solids, complete assembly instance semantics, PMI, parametric features, or every CAD attribute. Curve-only files without triangulated surfaces produce a clear import error.

IFC uses **web-ifc 0.0.78**. Its placement matrices already include linear unit conversion and conversion from IFC Z-up to viewer Y-up. No additional rotation or scale is applied. The import keeps `expressID`, `GlobalId`, direct element attributes, instance and type property sets, source unit records and the spatial hierarchy. Typed property values retain their IFC type and units, including numeric values exposed through getters. Geometry not contained in the spatial hierarchy remains at the model root. Property snapshots are not the complete IFC document; changing them in this editor does not change IFC relationships. Multiple-project files retain all decoded geometry but reconstruct containment for the first project with a warning.

The decoder runs single-thread WASM inside a worker. It does not require cross-origin isolation or SharedArrayBuffer. Vite emits the pinned JS/WASM as versioned build assets using `?url`; absolute URLs are resolved before creating the Blob worker, so a non-root deployment base works. The web-ifc IIFE is imported from its installed package file because 0.0.78's package exports do not expose that entry. Deployments with a custom CSP must allow the application's same-origin decoder assets and `worker-src blob:`.

Large imports still require memory for the source, the WASM heap, typed geometry and property snapshots. Decoding has a 120-second deadline and can be cancelled. Hierarchy or property graphs exceeding the supported depth fail explicitly; properties are not silently truncated. These imports produce meshes and GLB exports, not STEP, IGES or IFC round trips.

## Third-party distribution

Unmodified decoder assets come from exact lockfile dependencies, not a runtime CDN. Copies of their upstream notices are shipped in `public/licenses/`:

- `occt-import-js-0.0.23.txt`: [occt-import-js LGPL-2.1 notice and source](https://github.com/kovacsv/occt-import-js/tree/0.0.23).
- `opencascade-occt-import-js-0.0.23.txt`: [OCCT notice distributed with that decoder](https://github.com/kovacsv/occt-import-js/blob/0.0.23/dist/license.occt.txt). The release identifies OCCT 7.6.1 and includes the wrapper's source and build scripts; [OCCT source](https://github.com/Open-Cascade-SAS/OCCT/tree/V7_6_1) is available separately.
- `web-ifc-0.0.78.txt`: [web-ifc MPL-2.0 notice, source and build scripts](https://github.com/ThatOpen/engine_web-ifc/tree/0.78).

Retain these notices and the corresponding source/version information when redistributing the decoder assets. Library modifications must be tracked separately with the applicable upstream obligations. The app's own code and generated CAD fixtures are separate from these library sources.

## Validation fixtures

`tests/fixtures/cad-fixtures.mjs` generates original deterministic models without a CAD dependency: a translated AP203 assembly, an IGES B-spline rectangle, and an IFC4 wall with a spatial hierarchy and string/length/boolean property values. `tests/integration/cadImport.test.ts` exercises the real WASM decoders in Chromium; `tests/unit/CadImport.test.ts` covers termination, Blob URL release and partial Three allocation cleanup. Browser fixture success establishes this tested import subset, not support for every industrial geometry or IFC representation.
