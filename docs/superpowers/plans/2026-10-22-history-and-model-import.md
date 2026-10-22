# Editor history and model import implementation plan

> **Execution note:** Continue the user-authorized local work with native subagents and independent scope/quality review. Preserve existing uncommitted dependency-recovery fixes on `codex/reliability-pass`. Do not commit, push, or deploy.

**Goal:** Deliver recoverable model editing first, then extend offline import to common mesh formats, compressed glTF, and CAD/BIM files. GIS/3D Tiles is reserved for a later iteration, as the user requested.

**Architecture:** Store bounded, data-only edit history in the engine and serialize user actions through the existing session draft guard. Extend the existing import adapters with a single capability catalog and trusted, application-bundled decoders. Isolate synchronous CAD/BIM WASM conversion in cancellable workers; pass mesh arrays and explicitly scoped metadata back to the existing resource-owned model pipeline.

**Tech Stack:** Existing Vue 3, Pinia, TypeScript, Three.js 0.185.1, Vite, Vitest and Playwright. CAD/BIM dependencies are pinned after checking their published packages and official APIs.

## Stage 1 — Undo and redo

**Files:** `src/editor/EditorEngine.ts`, `src/editor/TransformController.ts`, a new history module under `src/editor/`, `src/editor/createEditorSession.ts`, `src/stores/editorStore.ts`, `src/types/editor.ts`, `src/App.vue`, `src/components/editor/EditorToolbar.vue`, and focused tests under `tests/unit/`, `tests/components/`, `tests/integration/`, `tests/e2e/`.

- [x] Record applied JSON-compatible `userData` and completed translation/rotation/scale/reset operations. Each completed gizmo drag is one operation. No-op and failed writes create no history. Keep at most 100 entries; snapshots retain IDs and plain values rather than model/resource references.
- [x] Expose session `undo(): Promise<boolean>` and `redo(): Promise<boolean>`, plus `operationAvailability.canUndo/canRedo`. Reuse draft apply/discard/cancel handling and transaction serialization. Revalidate workspace generation and current draft after prompts; block during export, clear, and active dragging.
- [x] Restore exact before/after content tokens and allocate fresh tokens on a new branch. Returning to the exported state becomes clean; branching cannot accidentally reuse an exported revision. Removing a model purges its entries; clearing and disposal clear history.
- [x] Add accessible toolbar buttons and Ctrl/Cmd+Z, Ctrl+Y, Ctrl/Cmd+Shift+Z. Leave native input/textarea/contenteditable undo untouched.
- [x] Verify two metadata applications, undo twice, redo twice, branch invalidation, history bounds, partial-model removal, clear/dispose, failed apply compensation, active drag, stale async prompts and export-state changes. In a real browser, edit metadata and transform a model, undo/redo, export GLB, import again, and compare the values.

Undo scope is applied metadata and transforms. Model import/deletion and persistence are not history operations in this iteration.

## Stage 2 — Common models and glTF extensions

**Files:** `src/services/import/adapters/`, `src/services/import/ModelImportService.ts`, `src/services/import/ModelLoadQueue.ts`, `src/services/import/ResourceBundle.ts`, `src/types/editor.ts`, `src/types/errors.ts`, a shared import-capability catalog, import UI, export integration and deterministic fixtures/tests.

- [x] Keep existing GLB/glTF, OBJ/MTL and FBX behavior. Add STL and PLY with mesh/point-cloud handling, finite geometry checks, source names and real GLB export tests. Evaluate 3MF/Collada only against actual local dependency/texture handling before marking them supported.
- [x] Add offline Draco and Meshopt decoding using pinned Three.js bundled assets and decoder modules. Use Vite asset imports so development, production and `/editor/` base paths resolve consistently. Decoder resources are trusted application assets; model resource URLs retain the existing restrictions.
- [x] Add KTX2/Basis texture decoding with an actual renderer capability probe, deterministic owned fixture, and cleanup of workers/Blob URLs. Ensure GLB export either decompresses the texture correctly or rejects with an explicit explanation; never silently omit the texture.
- [x] Centralize format extensions, labels and import capabilities. Expose required-extension failures with extension names. Distinguish built-in glTF material/texture extensions, external decoders and unsupported extensions; do not claim full preservation of arbitrary custom extensions.
- [x] Test missing/corrupt decoder assets, missing model resources, cancellation, failed parse cleanup, and metadata/export round trips. Verify offline behavior with no external requests and a production subpath build.

## Stage 3 — CAD and BIM import

**Files:** New CAD/BIM adapters and worker modules under `src/services/import/`, package/lock files, the shared capability catalog, source metadata documentation and owned test fixtures.

- [x] Add STEP/STP and IGES/IGS conversion with a pinned OpenCascade WASM package. Preserve its returned assembly names/transforms and record source format, tessellation policy and unit conversion. Treat the result as a tessellated display model; GLB output does not preserve an editable B-rep or provide CAD export.
- [x] Add IFC through a pinned Web-IFC WASM package. Apply placed-geometry transforms, retain express IDs and available stable identifiers, and attach a documented subset of semantic properties. Document supported schema/geometry limits rather than advertising every IFC entity as supported.
- [x] Run synchronous conversion inside a dedicated worker per import, with structured errors and transferable mesh buffers. Abort/reset terminates the worker and prevents late model registration. Close model handles and release WASM resources in all completed/error paths.
- [x] Verify self-created STEP, IGES and IFC fixtures in a real browser: visible geometry, expected bounds/units, material/transforms, metadata and GLB round trip. Verify malformed inputs and cancellation. List any source information that cannot survive the display-mesh conversion.

## Review and release checks

- [x] Scope review followed by quality review for history, then for import changes. Resolve findings before final validation.
- [x] Run `pnpm fixtures:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test:coverage`, `pnpm test:e2e`, and `pnpm build`. Use the already installed Chromium via `PLAYWRIGHT_BROWSERS_PATH=D:/mine/editor/node_modules/.cache/ms-playwright`.
- [x] Inspect actual browser screenshots and export/reimport evidence. Keep expected corrupt-fixture warnings separate from unexpected page errors. Verify `git diff --check` and preserve the original branch/HEAD.
- [x] Update README with shortcuts, history boundaries, a verified format/extension matrix, CAD/BIM fidelity limits and GLB export behavior. Record fresh counts and remaining limitations; do not reuse earlier test counts as current proof.

## Completion evidence

2026-10-22: 28 fixture files checked; lint/typecheck passed; 514 tests passed with all coverage thresholds above 80%; 26 Chromium E2E and 15 production /editor/ E2E passed; production build and diff check passed. Independent history/import reviews passed after two decoder lifecycle findings were fixed. 3MF/Collada/USD and GIS remain explicitly unsupported. No commit, push or deployment. Evidence: D:/mine/github-optimization/editor-2026-10-22/report.md.
