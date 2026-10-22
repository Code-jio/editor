# GLB/glTF optimization baseline implementation plan

> **Execution note:** Execute with `executing-plans`. Parallel agents own service, engine versions, and panel independently; root owns integration and acceptance. No commits or pushes in this implementation.

**Goal:** Edit a GLB/glTF asset, optimize an immutable current-state baseline, inspect the actual encoded result, apply with undo/redo, and download those exact bytes.

**Architecture:** The editor exports a tagged temporary clone. A loopback Node service processes it in a cancellable worker, strips internal markers into a hash-bound identity manifest, and returns the actual encoded GLB. The editor restores stable node identity during loading; independent preview and version leases protect the original and history.

**Tech Stack:** Vue, Pinia, Three.js, Vite; Node HTTP/child processes, glTF Transform, Draco, sharp and KTX Tools.

## Implementation

- [x] Service: `sharpGLTF/server/` API, parameter validation, limits, cancellation, real GLB/statistics/identity, static editor hosting. HTTP integration and existing Node tests passed.
- [x] Engine: `EditorEngine.ts`, `EditorHistory.ts`, version resources and display helpers. Verified atomic replace, history across versions, stale revision rejection, and cleanup.
- [x] UI: `OptimizationPanel.vue`, compact controls, stages, before/after counts, preview controls, apply and exact download. Verified component interaction, disabled states, and browser layout including 800px.
- [x] Integration: `types/optimization.ts`, export/import identity, optimization client/controller, session and App tabs, Vite proxy. Unsupported extensions and stale results are blocked. Anonymous animation UUID tracks and exact authored userData round-trip are covered.
- [x] Acceptance: lint/typecheck/tests/build passed. Production Chromium covered GLB and external-resource glTF, real Draco/UASTC/ETC1S, edit/preview/apply/undo/redo/download/reimport, hashes, dimensions and pagehide cleanup.
- [x] Documented startup commands and verified boundaries. Inspected diff for debug residue; retained prior changes without commit/push. Evidence: editor 860 tests, production Chromium 60 tests, sharpGLTF 133 tests; all passed.

## Boundaries

Only complete GLB/glTF assets in this baseline. Points and lines in glTF are retained and counted; dedicated point decimation, arbitrary subtree optimization, and other input formats are out of scope. Baselines pass through Three.js export, so unsupported extensions block optimization; compressed source textures may be decoded before re-encoding and must be identified. Pending edits resolve before freeze/apply; newer model revisions or parameters invalidate older results.
