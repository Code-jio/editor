# Model import units implementation plan

**Goal:** Normalize imported physical coordinates to metres, ask for unknown source units, and expose the conversion and current model dimensions in existing details.

**Execution:** Continue in the current checkout and preserve previous work. The user authorized implementation; native agents split the units core, dialog/details UI, and browser tests. No commit or publishing is included.

**Architecture:** Normalize once after parsing, before metadata sidecar merging and scene registration. Resolve units before merging business properties so sidecars cannot impersonate file unit declarations. Store unit information separately from business userData in ModelSource. Use a uniform parent transform for conversion so positions, point-cloud origins, skeletons and animations retain their relationships. glTF/GLB and already-converted CAD output are metre inputs. Unknown source units require an explicit UI selection; non-UI service consumers retain a documented metre fallback marked as assumed.

**Tech stack:** Vue / Pinia / Three.js, current local format adapters, Vitest and Chromium Playwright.

## Implementation and verification

- [x] Add typed unit resolution and normalization; reject invalid factors, preserve original metadata, handle root animation binding and aborts.
- [x] Integrate conversion into ModelImportService with resource cleanup on skip/cancel; carry copied units through engine/session/store summaries.
- [x] Add queued unit selection to the existing modal controller, with optional per-batch reuse and cancellation cleanup. Keep labels and dimensions in the existing inspector details.
- [x] Verify equivalent physical dimensions across GLB, FBX, STL and XYZ, including translated point-cloud origins, animation, skip/abort, and GLB export/reimport without double conversion.
- [x] Run regression/type/lint/build checks and inspect desktop/compact browser output, then document exact evidence and remaining coordinate-system limits.

## Delivery evidence

- Full Vitest run: 52 files, 812 tests passed; 43 focused integration/component tests passed again after final small import/UI adjustments.
- Full Chromium E2E: 50 passed, followed by 1 newly added converted-mesh transform/history case passing separately.
- Final `/editor/` production preview: all 6 unit-import E2E cases passed, including compact 800px layout, GLB round trip and transformed child history.
- ESLint and production build with TypeScript checks passed; the existing large-chunk build warning remains.
- Review fixes cover FBX loader-folded assembly roots, per-model measurement error isolation, and revision-based dimension caching during queue progress.
- No commit or deployment. Usage and limits: [model-units.md](../../model-units.md).

## Boundaries

Unit conversion is isotropic and does not infer scale from bounding-box size. LAS/LAZ source CRS is preserved; unit selection is not map reprojection or CRS alignment. CAD decoder output is already metres; source unit declarations may differ within an assembly, so details identify decoder conversion rather than pretending every CAD source was authored in metres. UI modal confirmation is part of importing files and is separate from task authorization.
