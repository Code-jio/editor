# Vue 3 Three.js Model Metadata Editor Implementation Plan

> **Execution note:** Default to local execution with `executing-plans`. The user
> explicitly requested parallel Agent development, so this plan is executed with
> `subagent-driven-development`. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and verify a browser-only Vue 3 model editor that loads multiple
local GLB, glTF, FBX, and OBJ models through a serial queue, edits
`Object3D.userData`, and exports selected-model or all-model GLB files with
metadata preserved.

**Architecture:** A single `EditorEngine` owns all Three.js objects. A Pinia
store contains serializable DTOs only, and `EditorSession` coordinates queue,
engine, draft protection, confirmation, and export transactions. Import format
differences are isolated behind adapters; export uses glTF `extras` with
round-trip verification.

**Tech Stack:** Vue 3.5.40, Vite 8.1.5, TypeScript 5.9.3, Three.js 0.185.1,
Element Plus 2.14.3, Pinia 4.0.2, Vitest 4.1.10, Vue Test Utils 2.4.11,
Playwright 1.62.0, pnpm 11.9.0, Node 24.

---

## Scope and execution topology

Authoritative inputs:

- `docs/superpowers/specs/2026-07-28-model-editor-design.md`
- `docs/superpowers/designs/2026-07-28-model-editor-software-design.md`

Parallel work uses project-local ignored worktrees. Each implementer owns only
the files named in its task, follows RED → GREEN, commits both checkpoints, and
reports exact commands and output. The integration branch cherry-picks reviewed
commits in dependency order.

```text
I01 scaffold
├─ P1: I02 contracts/codec ─┬─> I04 resources ─┬─> I05 queue ─┐
│                          │                  └─> I06 adapters ┤
│                          ├─> I07 engine ──────────────────────┤
│                          └─> I09 store/tree ──────────────────┤
├─ P1: I03 fixtures ─────────────────────────> I06 adapters ───┤
│                                                            ├─> I08 export gate
│                                                            └─> I10 session
├─ P4 after I09/I10: I11 shell + I12 tree/viewport + I13 inspector
├─ I14 app/E2E after I03, I06, I08, and I10-I13
└─ I15 full verification and browser audit after I14
```

## Fixed dependency versions

Runtime:

```text
vue 3.5.40
pinia 4.0.2
three 0.185.1
element-plus 2.14.3
@fontsource/ibm-plex-sans 5.3.0
@fontsource/ibm-plex-mono 5.3.0
```

Development:

```text
vite 8.1.5
@vitejs/plugin-vue 6.0.8
typescript 5.9.3
vue-tsc 3.3.8
@vue/tsconfig 0.9.1
@types/node 24.13.3
@types/three 0.185.1
eslint 10.8.0
@eslint/js 10.0.1
eslint-plugin-vue 10.10.0
typescript-eslint 8.65.0
globals 17.8.0
vitest 4.1.10
@vitest/coverage-v8 4.1.10
@vitest/browser-playwright 4.1.10
@vue/test-utils 2.4.11
jsdom 30.0.0
@playwright/test 1.62.0
```

## Verification commands

All commands run from the project root:

```powershell
pnpm run fixtures:check
pnpm run lint
pnpm run typecheck
pnpm run test
pnpm run test:coverage
pnpm run test:e2e
pnpm run build
```

Install the bundled Chromium once before browser-mode or Playwright tests:

```powershell
pnpm exec playwright install chromium
```

Coverage thresholds are 80% for lines, functions, branches, and statements over
testable application logic. Renderer glue and generated fixtures may be
explicitly excluded; domain services, codecs, queues, stores, and session logic
may not.

### Task I01: Initialize the reproducible Vue/Vite toolchain

**Files:**

- Create: `.gitignore`
- Create: `.gitattributes`
- Create: `package.json`
- Create: `pnpm-lock.yaml`
- Create: `index.html`
- Create: `vite.config.ts`
- Create: `vitest.config.ts`
- Create: `vitest.unit.config.ts`
- Create: `vitest.component.config.ts`
- Create: `vitest.integration.config.ts`
- Create: `playwright.config.ts`
- Create: `eslint.config.js`
- Create: `tsconfig.json`
- Create: `tsconfig.app.json`
- Create: `tsconfig.node.json`
- Create: `tests/setup.ts`
- Create: `tests/unit/scaffold.test.ts`
- Create: `src/env.d.ts`
- Create: `src/appMeta.ts`
- Create: `src/main.ts`
- Create: `src/App.vue`

- [ ] **Step 1: Create the package manifest and exact dependency set**

Use `"packageManager": "pnpm@11.9.0"` and `"engines": {"node":
">=20.19.0"}`. Add these scripts:

```json
{
  "dev": "vite",
  "build": "vue-tsc -b && vite build",
  "preview": "vite preview",
  "lint": "eslint . --max-warnings=0",
  "typecheck": "vue-tsc -b",
  "test": "vitest run",
  "test:unit": "vitest run --project unit",
  "test:component": "vitest run --project component",
  "test:integration": "vitest run --project integration",
  "test:coverage": "vitest run --coverage",
  "test:e2e": "playwright test --project=chromium",
  "test:e2e:channels": "playwright test --project=chrome --project=msedge",
  "fixtures:generate": "node tests/fixtures/generate-fixtures.mjs",
  "fixtures:check": "node tests/fixtures/generate-fixtures.mjs --check",
  "quality": "pnpm fixtures:check && pnpm lint && pnpm typecheck && pnpm test && pnpm test:coverage && pnpm test:e2e && pnpm build"
}
```

- [ ] **Step 2: Install dependencies and commit `pnpm-lock.yaml`**

Run:

```powershell
pnpm install
```

Expected: exit 0, exact versions remain in `package.json`, and the lockfile is
reproducible.

- [ ] **Step 3: Configure unit, component, integration, and E2E projects**

Use Vitest `projects`:

- `unit`: Node environment, `tests/unit/**/*.test.ts`
- `component`: jsdom, `tests/components/**/*.test.ts`
- `integration`: browser provider, `tests/integration/**/*.test.ts`

Playwright starts `pnpm dev --host 127.0.0.1 --port 4173 --strictPort`. Define bundled
Chromium plus installed `chrome` and `msedge` channel projects.

- [ ] **Step 4: Add and prove the minimal RED smoke contract**

Create `tests/unit/scaffold.test.ts` asserting the test environment executes and
the application title constant is `"Model Metadata Workbench"`.

This scaffold task uses one explicit RED checkpoint: run the test before
creating `src/appMeta.ts`, confirm the missing-module failure, and commit that
contract before adding the constant and application entry files.

```text
test: initialize model editor scaffold and red smoke contract
```

- [ ] **Step 5: Implement the title constant and minimal Vue entry**

Create `src/appMeta.ts`, `src/main.ts`, and `src/App.vue`.

- [ ] **Step 6: Run the scaffold gates**

Run:

```powershell
pnpm test:unit
pnpm typecheck
pnpm lint
pnpm build
```

Expected: all exit 0.

- [ ] **Step 7: Commit GREEN**

```text
chore: initialize model editor toolchain
```

### Task I02: Freeze contracts and implement `UserDataCodec`

**Files:**

- Create: `src/types/json.ts`
- Create: `src/types/errors.ts`
- Create: `src/types/editor.ts`
- Create: `src/types/ports.ts`
- Create: `src/config/performance.ts`
- Create: `src/utils/userDataCodec.ts`
- Create: `tests/unit/userDataCodec.test.ts`
- Create: `tests/unit/performance.test.ts`

- [ ] **Step 1: Write failing codec tests**

Cases:

- accepts nested strings, finite numbers, booleans, null, arrays, and objects;
- root must be a plain object;
- rejects `undefined`, function, Symbol, BigInt, Date, Map, Set, DOM values,
  Three.js values, sparse arrays, non-finite numbers, cycles, and `__proto__`;
- rejects arrays whose prototype is not the current realm `Array.prototype`
  without reading inherited `constructor`, `toJSON`, or getters;
- returns a blocking `UNSUPPORTED_TYPE` issue above the explicit
  `MAX_USER_DATA_DEPTH = 256` boundary before JSON serialization;
- warns but does not reject `gltfExtensions`;
- `clone()` returns an independent normalized object;
- `equals()` ignores object key order and preserves array order;
- error paths use JSONPath-like values such as `$.alarm.threshold`.

Construct DOM values under JSDOM. Construct the `__proto__` case with
`JSON.parse()` or `Object.defineProperty()` so the test contains an own key
rather than changing the test object's prototype.

Also freeze and test `ConfirmationGateway`, `DownloadPort`, `DraftResolution`,
`OperationToken`, and the warning thresholds: 100 MB per batch, 2,000 nodes,
500,000 triangles, 4,096 texture dimension, and 3,000 tree nodes.

Run:

```powershell
pnpm vitest run --project unit tests/unit/userDataCodec.test.ts tests/unit/performance.test.ts
```

Expected RED: module not found.

- [ ] **Step 2: Commit the RED checkpoint**

```text
test: add userData codec contract
```

- [ ] **Step 3: Implement the minimum complete codec and shared types**

Required API:

```ts
export interface UserDataCodec {
  validate(input: unknown): UserDataValidationIssue[]
  normalize(input: unknown): JsonObject
  clone(input: unknown): JsonObject
  equals(left: JsonObject, right: JsonObject): boolean
}
```

Use an iterative or guarded recursive traversal with `WeakSet`. Do not rely only
on `JSON.stringify`, because it silently converts or drops several forbidden
values. Guard every recursive object/array/value path with
`MAX_USER_DATA_DEPTH = 256`; over-limit input must return a blocking validation
issue rather than throwing `RangeError`.

- [ ] **Step 4: Run GREEN and typecheck**

```powershell
pnpm vitest run --project unit tests/unit/userDataCodec.test.ts tests/unit/performance.test.ts
pnpm typecheck
```

Expected: all codec tests pass and typecheck exits 0.

- [ ] **Step 5: Commit GREEN**

```text
feat: add validated userData codec and domain contracts
```

### Task I03: Generate deterministic multi-format fixtures

**Files:**

- Modify: `.gitattributes`
- Create: `tests/fixtures/README.md`
- Create: `tests/fixtures/generate-fixtures.mjs`
- Create: `tests/fixtures/manifest.json`
- Generate: `tests/fixtures/generated/triangle.glb`
- Generate: `tests/fixtures/generated/gltf/model.gltf`
- Generate: `tests/fixtures/generated/gltf/mesh.bin`
- Generate: `tests/fixtures/generated/gltf/textures/checker.png`
- Generate: `tests/fixtures/generated/fbx/model.fbx`
- Generate: `tests/fixtures/generated/fbx/textures/checker.png`
- Generate: `tests/fixtures/generated/obj/model.obj`
- Generate: `tests/fixtures/generated/obj/materials/model.mtl`
- Generate: `tests/fixtures/generated/obj/textures/checker.png`
- Generate: `tests/fixtures/generated/broken.glb`
- Generate: `tests/fixtures/generated/missing-dependency/model.gltf`
- Generate: `tests/fixtures/generated/ambiguous-dependency/model.gltf`
- Generate: `tests/fixtures/generated/ambiguous-dependency/a/mesh.bin`
- Generate: `tests/fixtures/generated/ambiguous-dependency/b/mesh.bin`

- [ ] **Step 1: Write a fixture manifest check that fails before generation**

`--check` generates into a temporary directory and compares SHA-256, size, and
relative path with the committed manifest.

Run:

```powershell
pnpm fixtures:check
```

Expected RED: generated files or manifest are absent.

- [ ] **Step 2: Commit the RED checkpoint**

```text
test: define deterministic model fixture manifest
```

- [ ] **Step 3: Implement deterministic generators**

Generate all geometry from original numeric arrays. Use fixed JSON key order,
little-endian buffers, 4-byte GLB padding, LF text, and a fixed 2×2 PNG byte
sequence. The ASCII FBX is version 7.4 and contains Geometry, Model, Material,
Texture, Video, and Connections records.

The missing-dependency fixture references an absent relative resource. The
ambiguous-dependency fixture intentionally provides two basename candidates
without an exact path match. Both arrangements are listed in the manifest.

- [ ] **Step 4: Document provenance**

`README.md` states that every fixture is generated by repository code, contains
no third-party asset, and is released under the repository license.

- [ ] **Step 5: Run GREEN twice**

```powershell
pnpm fixtures:generate
pnpm fixtures:check
pnpm fixtures:check
```

Expected: both checks exit 0 with byte-identical artifacts.

- [ ] **Step 6: Commit GREEN**

```text
test: add deterministic multi-format model fixtures
```

### Task I04: Implement local resource resolution and Blob URL ownership

**Files:**

- Create: `src/utils/filePaths.ts`
- Create: `src/services/import/ResourceBundle.ts`
- Create: `src/services/import/ResourceBundleRegistry.ts`
- Create: `tests/unit/ResourceBundle.test.ts`
- Modify: `src/types/editor.ts`
- Modify: `tests/unit/userDataCodec.test.ts`

- [ ] **Step 1: Write failing resource tests**

Cover:

- backslash normalization, percent decoding, query/fragment stripping;
- `.` and `..` resolution without escaping the virtual root;
- case-sensitive relative path match;
- unique case-insensitive path match with warning;
- unique basename fallback;
- ambiguous matches block;
- HTTP/HTTPS scheme-relative, encoded-scheme, protocol-relative, and Windows
  UNC URLs block before basename fallback;
- valid data URI passes unchanged and clearly invalid `data:` input blocks;
- externally supplied `blob:` URLs block, while URLs created by the current
  `ResourceAttempt` are accepted;
- a drop containing only dependency/unsupported files returns
  `NO_SUPPORTED_MAIN_FILE` without queueing an item;
- 100 MB is the inclusive batch-size warning boundary and never blocks import;
- each attempt revokes every created URL exactly once;
- `listMainFiles()` exposes stable `resourceFileId` DTOs without `File`;
- released bundles cannot use an old DTO to recover or read a `File`;
- registry releases a batch only after its final retryable item ends.

- [ ] **Step 2: Run RED and commit**

```powershell
pnpm vitest run --project unit tests/unit/ResourceBundle.test.ts
```

Expected RED: import modules missing.

Commit:

```text
test: add local resource bundle contract
```

- [ ] **Step 3: Implement `ResourceBundle` and registry**

`ResourceAttempt.resolve()` is the only function allowed to create dependency
Blob URLs. `dispose()` is idempotent. Real `File` descriptors remain private to
`ResourceBundle`; queue-facing APIs exchange `FileDescriptorDto` and resolve it
through the bundle's stable `resourceFileId` index.

- [ ] **Step 4: Run GREEN and commit**

```powershell
pnpm vitest run --project unit tests/unit/ResourceBundle.test.ts
pnpm typecheck
```

Commit:

```text
feat: resolve local model dependencies safely
```

### Task I05: Implement the strict serial load queue

**Files:**

- Create: `src/services/import/ModelLoadQueue.ts`
- Create: `tests/unit/ModelLoadQueue.test.ts`

- [ ] **Step 1: Write failing queue tests**

Use deferred Promises, not timeouts. Prove:

- queue items and queue history retain only `FileDescriptorDto`, never `File`;
- execution calls `bundle.createAttempt(item.mainFile)` so only the bundle can
  recover the private `File` for the current attempt;
- maximum executor concurrency is one;
- stable input and append order;
- failure proceeds to next item;
- retry increments attempt and goes to queue tail;
- only queued, failed, and cancelled items can be removed;
- repeated pump requests do not create a second loop;
- `clearForWorkspaceReset()` cancels queued history;
- active stale result becomes cancelled and never emits a parse failure.

- [ ] **Step 2: Run RED and commit**

```powershell
pnpm vitest run --project unit tests/unit/ModelLoadQueue.test.ts
```

Commit:

```text
test: define serial model queue behavior
```

- [ ] **Step 3: Implement the queue pump**

Inject `LoadQueueExecutor`. Use `queueItemId + attempt` as `operationId`.
Classify `OperationCancelled` separately from `EditorError`.

- [ ] **Step 4: Run GREEN and commit**

```powershell
pnpm vitest run --project unit tests/unit/ModelLoadQueue.test.ts
pnpm typecheck
```

Commit:

```text
feat: add resilient serial model load queue
```

### Task I06: Implement GLB/glTF/FBX/OBJ adapters

**Files:**

- Create: `src/services/import/importErrors.ts`
- Create: `src/services/import/ModelImportService.ts`
- Create: `src/services/import/adapters/ModelImportAdapter.ts`
- Create: `src/services/import/adapters/GltfImportAdapter.ts`
- Create: `src/services/import/adapters/FbxImportAdapter.ts`
- Create: `src/services/import/adapters/ObjImportAdapter.ts`
- Create: `src/utils/modelStatistics.ts`
- Create: `tests/unit/modelStatistics.test.ts`
- Create: `tests/integration/modelImport.test.ts`

- [ ] **Step 1: Write failing statistics and browser import tests**

Browser tests load every generated fixture through production adapters, assert
root names, node/mesh/material/texture counts, external dependency resolution,
OBJ without MTL warning, corrupted file failure, and zero outbound HTTP/HTTPS
requests.

Statistics tests own the configured 2,000-node, 500,000-triangle, and
4,096-texture warning thresholds. I04 batch construction owns and tests the
100 MB warning. All remain non-blocking.

- [ ] **Step 2: Run RED and commit**

```powershell
pnpm vitest run --project unit tests/unit/modelStatistics.test.ts
pnpm vitest run --project integration tests/integration/modelImport.test.ts
```

Commit:

```text
test: add multi-format import contracts
```

- [ ] **Step 3: Implement adapters and unified service**

Use:

```text
three/addons/loaders/GLTFLoader.js
three/addons/loaders/FBXLoader.js
three/addons/loaders/OBJLoader.js
three/addons/loaders/MTLLoader.js
```

Create a fresh `LoadingManager` per attempt and connect its URL modifier to the
attempt resolver. Return `CollectedModelResources`; do not acquire Engine leases.

- [ ] **Step 4: Run GREEN and commit**

```powershell
pnpm vitest run --project unit tests/unit/modelStatistics.test.ts
pnpm vitest run --project integration tests/integration/modelImport.test.ts
pnpm typecheck
```

Commit:

```text
feat: import local gltf fbx and obj models
```

### Task I07: Implement Engine, selection, and resource lifecycle

**Files:**

- Create: `src/editor/events.ts`
- Create: `src/editor/ResourceRegistry.ts`
- Create: `src/editor/SelectionController.ts`
- Create: `src/editor/EditorEngine.ts`
- Create: `tests/unit/ResourceRegistry.test.ts`
- Create: `tests/integration/editorEngine.test.ts`

- [ ] **Step 1: Write failing resource and engine tests**

Prove:

- shared geometry, material, texture, and skeleton dispose only after final lease;
- model registration builds UUID and owning-model indexes;
- instance ordinals are assigned by Engine;
- `updateUserData()` changes revision only for structural changes;
- `markExported()` ignores stale revision snapshots;
- remove and clear delete all indexes;
- picking returns supported geometry objects;
- selection helper never becomes part of a model root;
- resize ignores zero dimensions and dispose is idempotent.
- `disposeCollectedModelResources()` releases every uncommitted resource once
  and remains idempotent when stale/failed cleanup paths converge.

- [ ] **Step 2: Run RED and commit**

```powershell
pnpm vitest run --project unit tests/unit/ResourceRegistry.test.ts
pnpm vitest run --project integration tests/integration/editorEngine.test.ts
```

Commit:

```text
test: define editor engine ownership and selection
```

- [ ] **Step 3: Implement Engine collaborators**

Use a model root layer and an editor-helper layer inside the workspace Scene.
Set renderer pixel ratio to `min(devicePixelRatio, 2)` and render on demand.

- [ ] **Step 4: Run GREEN and commit**

```powershell
pnpm vitest run --project unit tests/unit/ResourceRegistry.test.ts
pnpm vitest run --project integration tests/integration/editorEngine.test.ts
pnpm typecheck
```

Commit:

```text
feat: add threejs editor engine and resource ownership
```

### Task I08: Prove GLB export and `userData` round-trip

**Files:**

- Create: `src/services/export/exportPreflight.ts`
- Create: `src/services/export/GlbExportService.ts`
- Create: `src/services/export/downloadArtifact.ts`
- Create: `tests/unit/exportPreflight.test.ts`
- Create: `tests/unit/downloadArtifact.test.ts`
- Create: `tests/integration/glbUserDataRoundTrip.test.ts`

- [ ] **Step 1: Write failing preflight and round-trip tests**

Required cases:

- model and all scopes select the right roots;
- invalid `userData` blocks with model/object scope;
- ShaderMaterial, format conversion, `gltfExtensions`, duplicate animation
  names, and ambiguous animation track targets warn;
- root and child metadata survive GLTFExporter → GLTFLoader;
- `includeCustomExtensions: false` keeps `gltfExtensions` in extras and does not
  add node extensions;
- hidden nodes export because `onlyVisible: false`;
- editor helpers are absent;
- SkeletonUtils clone preserves skinned relationships;
- download URL revokes after the click task and also on failure.

- [ ] **Step 2: Run RED and commit**

```powershell
pnpm vitest run --project unit tests/unit/exportPreflight.test.ts tests/unit/downloadArtifact.test.ts
pnpm vitest run --project integration tests/integration/glbUserDataRoundTrip.test.ts
```

Commit:

```text
test: add glb metadata roundtrip gate
```

- [ ] **Step 3: Implement export services**

Inject `ExportModelSource`. The Session obtains the export lock and creates one
`OperationToken` before synchronous preflight; pass that token through the
asynchronous export, download, and revision-commit boundaries. Export options:

```ts
{
  binary: true,
  onlyVisible: false,
  animations,
  includeCustomExtensions: false,
}
```

- [ ] **Step 4: Run GREEN and commit**

```powershell
pnpm vitest run --project unit tests/unit/exportPreflight.test.ts tests/unit/downloadArtifact.test.ts
pnpm vitest run --project integration tests/integration/glbUserDataRoundTrip.test.ts
pnpm typecheck
```

Commit:

```text
feat: export metadata preserving glb artifacts
```

### Task I09: Implement Pinia DTO state and scene-tree projection

**Files:**

- Create: `src/utils/sceneTree.ts`
- Create: `src/stores/editorStore.ts`
- Create: `tests/unit/sceneTree.test.ts`
- Create: `tests/unit/editorStore.test.ts`

- [ ] **Step 1: Write failing tree and store tests**

Cover virtual root, unnamed objects, same-name model suffix, userData key count,
dirty badges, ancestor search sets, aggregate statistics, current selection,
draft dirty state, and every operation-availability matrix row. Recursively
test the 3,000-node boundary: 2,999 uses Tree and 3,000 uses TreeV2.
assert Store state contains no `Object3D`, Material, Geometry, or Texture.

- [ ] **Step 2: Run RED and commit**

```powershell
pnpm vitest run --project unit tests/unit/sceneTree.test.ts tests/unit/editorStore.test.ts
```

Commit:

```text
test: define editor dto and scene tree state
```

- [ ] **Step 3: Implement DTO projection and Store**

Store actions update DTOs only. Services and Engine stay outside Pinia.

- [ ] **Step 4: Run GREEN and commit**

```powershell
pnpm vitest run --project unit tests/unit/sceneTree.test.ts tests/unit/editorStore.test.ts
pnpm typecheck
```

Commit:

```text
feat: add lightweight editor store and tree projection
```

### Task I10: Integrate the single `EditorSession`

**Files:**

- Create: `src/editor/createEditorSession.ts`
- Create: `src/composables/useEditorSession.ts`
- Create: `tests/integration/editorSession.test.ts`

- [ ] **Step 1: Write failing session transaction tests**

Use fake confirmation and download ports. Cover:

- append batch → serial import → transactional Engine registration;
- first model selects and frames, later models do not steal camera/selection;
- tree and viewport selection both enter the same draft guard;
- apply, discard, and cancel selection branches;
- invalid JSON blocks mode and node changes;
- single export lock and operation token;
- selected model, explicit model ID, and all export scopes;
- remove dirty model confirmation;
- clear during active load increments generation and disposes stale result;
- `beforeunload` only while draft or model dirty;
- repeated dispose has no duplicate cleanup.

- [ ] **Step 2: Run RED and commit**

```powershell
pnpm vitest run --project integration tests/integration/editorSession.test.ts
```

Commit:

```text
test: define editor session transactions
```

- [ ] **Step 3: Implement session and injection composable**

Expose `resizeViewport()`, `requestViewportSelection()`, `requestSelection()`,
`exportModel()`, `exportSelectedModel()`, and `exportAll()`. `useEditorSession`
must inject the one instance provided by `EditorShell`; it must not construct a
second session.

- [ ] **Step 4: Run GREEN and commit**

```powershell
pnpm vitest run --project integration tests/integration/editorSession.test.ts
pnpm typecheck
```

Commit:

```text
feat: coordinate model editor session transactions
```

### Task I11: Build the shell, toolbar, queue tray, and status bar

**Files:**

- Create: `src/components/editor/EditorShell.vue`
- Create: `src/components/editor/EditorToolbar.vue`
- Create: `src/components/editor/ModelDropOverlay.vue`
- Create: `src/components/editor/ModelLoadQueuePanel.vue`
- Create: `src/components/editor/ModelStatusBar.vue`
- Create: `src/components/editor/EditorDialogHost.vue`
- Create: `src/styles/editor.css`
- Create: `tests/components/EditorToolbar.test.ts`
- Create: `tests/components/EditorShell.test.ts`
- Create: `tests/components/ModelLoadQueuePanel.test.ts`
- Create: `tests/components/EditorDialogHost.test.ts`

- [ ] **Step 1: Write failing component tests**

`EditorShell.test.ts` mounts the shell and owns layout/resizer assertions.
Test the operation matrix, multi-file input, full-workspace drop handling,
indeterminate progress, retry/remove visibility, queue tray toggle, safe dialog
focus/close behavior, user-visible errors, the one-sidebar-at-a-time layout
below 1024px, and the enlarge-window prompt below 800px.

- [ ] **Step 2: Run RED and commit**

```powershell
pnpm vitest run --project component tests/components/EditorShell.test.ts tests/components/EditorToolbar.test.ts tests/components/ModelLoadQueuePanel.test.ts tests/components/EditorDialogHost.test.ts
```

Commit:

```text
test: define workbench shell interactions
```

- [ ] **Step 3: Implement the industrial dark workbench**

Use local IBM Plex fonts. Build 44px toolbar, 28px status bar, two accessible
resizers, central viewport slot, and bottom queue tray. Every visual component
accepts DTO props and emits intentions only.

- [ ] **Step 4: Run GREEN and commit**

```powershell
pnpm vitest run --project component tests/components/EditorShell.test.ts tests/components/EditorToolbar.test.ts tests/components/ModelLoadQueuePanel.test.ts tests/components/EditorDialogHost.test.ts
pnpm typecheck
```

Commit:

```text
feat: build accessible model editor workbench shell
```

### Task I12: Build scene tree and Three.js viewport components

**Files:**

- Create: `src/components/editor/SceneTreePanel.vue`
- Create: `src/components/editor/ModelViewport.vue`
- Create: `tests/components/SceneTreePanel.test.ts`
- Create: `tests/components/ModelViewport.test.ts`

- [ ] **Step 1: Write failing component tests**

Cover standard/virtual threshold, custom node metadata, ancestor-preserving
search, selection request rollback, expanded keys, model-root export event,
mount/unmount, ResizeObserver forwarding, pointer coordinate forwarding, drop,
empty state, and WebGL error state.

- [ ] **Step 2: Run RED and commit**

```powershell
pnpm vitest run --project component tests/components/SceneTreePanel.test.ts tests/components/ModelViewport.test.ts
```

Commit:

```text
test: define scene tree and viewport behavior
```

- [ ] **Step 3: Implement components**

The Tree adapter is behavioral, not direct API forwarding. Standard Tree uses
reactive data and DOM reveal; TreeV2 uses its explicit set/scroll methods.

- [ ] **Step 4: Run GREEN and commit**

```powershell
pnpm vitest run --project component tests/components/SceneTreePanel.test.ts tests/components/ModelViewport.test.ts
pnpm typecheck
```

Commit:

```text
feat: add scalable scene tree and model viewport
```

### Task I13: Build dual-mode `userData` editing

**Files:**

- Create: `src/components/editor/UserDataInspector.vue`
- Create: `src/components/editor/UserDataFormEditor.vue`
- Create: `src/components/editor/UserDataJsonEditor.vue`
- Create: `tests/components/UserDataInspector.test.ts`

- [ ] **Step 1: Write failing inspector tests**

Cover scalar controls, local JSON for arrays/objects, stable field IDs, add,
rename, duplicate-name error, delete, JSON text preservation, illegal JSON mode
switch block, apply, cancel, and virtual-root read-only state.

- [ ] **Step 2: Run RED and commit**

```powershell
pnpm vitest run --project component tests/components/UserDataInspector.test.ts
```

Commit:

```text
test: define dual mode userData editing
```

- [ ] **Step 3: Implement editors**

Element Plus form validation is immediate feedback only. `UserDataCodec`
remains authoritative. JSON text has `spellcheck="false"` and retains invalid
input until repaired or discarded.

- [ ] **Step 4: Run GREEN and commit**

```powershell
pnpm vitest run --project component tests/components/UserDataInspector.test.ts
pnpm typecheck
```

Commit:

```text
feat: add form and json metadata editing
```

### Task I14: Assemble the app and complete critical E2E journeys

**Files:**

- Modify: `src/App.vue`
- Modify: `src/main.ts`
- Modify: `src/components/editor/EditorShell.vue`
- Create: `tests/e2e/modelEditor.spec.ts`
- Create: `tests/components/EditorAppAssembly.test.ts`

- [ ] **Step 1: Write E2E tests for the fourteen accepted flows**

The file must cover:

1. four formats and dependencies in one drop;
2. visible serial ordering and independent model roots;
3. one corrupted item while later items succeed;
4. retry at queue tail and remove failed item;
5. later batch append without data loss;
6. tree hierarchy, type, ownership, and metadata marker;
7. tree/viewport selection synchronization;
8. form and JSON editing on roots and children;
9. selected-model download, reload, scope, and metadata;
10. all-model download, reload, ordered child roots, and metadata;
11. remove/clear dirty protection;
12. clear active queue prevents stale resurrection;
13. missing/ambiguous dependency and invalid JSON isolation;
14. desktop layout and keyboard-critical interactions.

Use `Locator.drop()` for flat drops and a custom `DataTransfer` only for
`webkitRelativePath` cases. Capture downloads with `page.waitForEvent`.

- [ ] **Step 2: Run RED and commit**

```powershell
pnpm vitest run --project component tests/components/EditorAppAssembly.test.ts
pnpm test:e2e
```

Expected RED: full app is not assembled.

Commit:

```text
test: add complete model editor browser journeys
```

- [ ] **Step 3: Assemble Pinia, Element Plus, fonts, and EditorShell**

Wire `ModelDropOverlay` as the direct child overlay of `ModelViewport` inside
`EditorShell`; I14 explicitly owns this final assembly edit. Add a component
assembly test proving drop events reach the Session and the overlay remains
positioned within the viewport. Do not add router, backend, persistence, or
unrelated sample controls.

- [ ] **Step 4: Run GREEN and commit**

```powershell
pnpm vitest run --project component tests/components/EditorAppAssembly.test.ts
pnpm test:e2e
pnpm typecheck
```

Commit:

```text
feat: assemble complete browser model editor
```

### Task I15: Run release quality and real-browser verification

**Files:**

- No planned production ownership. When a gate exposes a defect, route the fix
  back to the task/branch that owns the affected file, review it there, and then
  integrate it. Do not use I15 as an unrestricted cleanup task.

- [ ] **Step 1: Run deterministic fixture and static gates**

```powershell
pnpm fixtures:check
pnpm lint
pnpm typecheck
```

Expected: all exit 0.

- [ ] **Step 2: Run all automated tests and coverage**

```powershell
pnpm test
pnpm test:coverage
pnpm test:e2e
```

Expected: no failed, skipped, fixme, or only tests; coverage meets thresholds.

- [ ] **Step 3: Run production build**

```powershell
pnpm build
```

Expected: exit 0 and `dist/` contains the application.

- [ ] **Step 4: Verify installed browser channels**

```powershell
pnpm exec playwright install chromium
pnpm test:e2e:channels
```

If an installed channel is absent, report that channel as unverified and use
bundled Chromium for functional evidence; do not claim Chrome/Edge coverage.

- [ ] **Step 5: Perform visual browser audit**

Inspect 1280×800, 1024×768, and 799×768:

- three-panel hierarchy and accessible resizers;
- long names and error stacking;
- drop overlay and queue tray;
- tree selection, Inspector, and export dialog;
- 200% zoom and reduced-motion behavior;
- no console errors, network model uploads, or debug residue.

- [ ] **Step 6: Run final requirement audit**

For every MVP acceptance item, record the exact unit, integration, E2E, build,
or browser evidence. Missing evidence means the project is not complete.

- [ ] **Step 7: Final review and branch handoff**

Run a fresh spec-compliance review and code-quality review. Resolve every
Critical and Important item, rerun affected gates, then use the
finishing-a-development-branch workflow.
