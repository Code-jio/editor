import * as THREE from 'three'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { describe, expect, it } from 'vitest'

import { disposeCollectedModelResources } from '@/editor/ResourceRegistry'
import { ModelImportService } from '@/services/import/ModelImportService'
import { ResourceBundleRegistry } from '@/services/import/ResourceBundleRegistry'
import { loadOptimizationResult } from '@/services/optimization/loadOptimizationResult'
import { OptimizationClient } from '@/services/optimization/OptimizationClient'
import { restoreOptimizationIdentity } from '@/services/optimization/optimizationIdentity'
import type { QueueItemId } from '@/types/editor'

function animatedAsset(named = false) {
  const data = new Float32Array([0, 1, 0, 0, 0, 2, 0, 0])
  const binary = btoa(String.fromCharCode(...new Uint8Array(data.buffer)))
  return {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [
      { children: [1], extras: { assetId: 'assembly-1' } },
      { children: [2], ...(named ? { name: 'animated_part' } : {}), extras: { partId: 'part-7' } },
      { extras: { childId: 'leaf-3' } },
    ],
    buffers: [{ byteLength: data.byteLength, uri: `data:application/octet-stream;base64,${binary}` }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 8 }, { buffer: 0, byteOffset: 8, byteLength: 24 }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1] },
      { bufferView: 1, componentType: 5126, count: 2, type: 'VEC3' },
    ],
    animations: [{
      name: 'move assembly', samplers: [{ input: 0, output: 1, interpolation: 'LINEAR' }],
      channels: [{ sampler: 0, target: { node: 1, path: 'translation' } }],
    }],
  }
}

const identity = {
  nodes: { 0: 'source-assembly', 1: 'source-animated-group', 2: 'source-leaf' },
  rootUuid: 'source-assembly',
}

function assertAnimation(root: THREE.Object3D, clip: THREE.AnimationClip) {
  const node = root.children[0]!
  const trackTarget = THREE.PropertyBinding.parseTrackName(clip.tracks[0]!.name).nodeName
  expect(THREE.PropertyBinding.findNode(root, trackTarget!)).toBe(node)
  const mixer = new THREE.AnimationMixer(root)
  try {
    mixer.clipAction(clip).play()
    mixer.setTime(0.5)
    expect(node.position.x).toBeCloseTo(1)
    expect(node.children[0]!.getWorldPosition(new THREE.Vector3()).x).toBeCloseTo(1)
  } finally {
    mixer.stopAllAction()
    mixer.uncacheRoot(root)
  }
}

describe('optimization identity animation round trip in Chromium', () => {
  it.each([false, true])('keeps an animated group bound after UUID restore and binary re-export (named=%s)', async (named) => {
    const source = animatedAsset(named)
    const loaded = await new GLTFLoader().parseAsync(JSON.stringify(source), '')
    const oldTrackName = loaded.animations[0]!.tracks[0]!.name
    const root = restoreOptimizationIdentity(loaded.scene, loaded.parser.associations, identity, source.nodes, loaded.animations)

    expect(root.uuid).toBe('source-assembly')
    expect(root.children[0]!.uuid).toBe('source-animated-group')
    expect(root.children[0]!.userData).toEqual({ partId: 'part-7' })
    expect(loaded.animations[0]!.tracks[0]!.name).toBe(named ? oldTrackName : 'source-animated-group.position')
    assertAnimation(root, loaded.animations[0]!)

    const result = await new GLTFExporter().parseAsync(root, { binary: true, animations: loaded.animations }) as ArrayBuffer
    const reloaded = await new GLTFLoader().parseAsync(result, '')
    expect(reloaded.animations).toHaveLength(1)
    expect(reloaded.animations[0]!.tracks).toHaveLength(1)
    expect(reloaded.parser.json.animations[0].channels).toHaveLength(1)
    const exportedTarget = reloaded.parser.json.animations[0].channels[0].target.node as number
    expect(reloaded.parser.json.nodes[exportedTarget].extras).toEqual({ partId: 'part-7' })
    assertAnimation(reloaded.scene.children[0]!, reloaded.animations[0]!)
  })

  it('passes animations through the actual optimization-result importer before restoring UUIDs', async () => {
    const source = animatedAsset()
    const loaded = await new GLTFLoader().parseAsync(JSON.stringify(source), '')
    const bytes = await new GLTFExporter().parseAsync(loaded.scene.children[0]!, {
      binary: true, animations: loaded.animations,
    }) as ArrayBuffer
    const manifest = await new GLTFLoader().parseAsync(bytes, '')
    // Exporters choose their own node ordering; derive the test manifest from
    // encoded identities rather than assuming traversal and glTF indexes match.
    const nodes: Record<string, string> = {}
    const expected = { assetId: 'source-assembly', partId: 'source-animated-group', childId: 'source-leaf' }
    manifest.parser.json.nodes.forEach((node: { extras?: Record<string, unknown> }, index: number) => {
      for (const [key, uuid] of Object.entries(expected)) if (node.extras?.[key]) nodes[String(index)] = uuid
    })
    const registry = new ResourceBundleRegistry()
    const imported = await loadOptimizationResult(bytes, { nodes, rootUuid: identity.rootUuid }, new AbortController().signal, registry, new ModelImportService())
    try {
      expect(imported.root.uuid).toBe(identity.rootUuid)
      expect(imported.animations).toHaveLength(1)
      assertAnimation(imported.root, imported.animations[0]!)
    } finally { disposeCollectedModelResources(imported.resources) }
  })

  it('calls native browser fetch with its valid receiver when no request adapter is injected', async () => {
    const response = { protocolVersion: 1, sessionToken: 'browser-session', ktx2Available: false }
    // A data URL keeps this receiver regression independent of a running service.
    // The client appends /capabilities inside the fragment, leaving JSON intact.
    const client = new OptimizationClient(undefined, `data:application/json,${encodeURIComponent(JSON.stringify(response))}#`)
    await expect(client.capabilities(AbortSignal.timeout(5000))).resolves.toEqual(response)
  })

  it.each([false, true])('standard import preserves exact business name semantics and optional extension data (business name=%s)', async (hasBusinessName) => {
    const source = animatedAsset(true)
    const extension = { businessId: 'extension-part-7', values: [1, 2, 3] }
    const nodes = source.nodes.map((node, index) => index === 1 ? {
      ...node,
      extras: { partId: 'part-7', ...(hasBusinessName ? { name: 'business name distinct from render label' } : {}) },
      extensions: { EXT_editor_business_test: extension },
    } : node)
    const file = new File([JSON.stringify({ ...source, nodes, extensionsUsed: ['EXT_editor_business_test'] })], 'business-name.gltf', { type: 'model/gltf+json' })
    const registry = new ResourceBundleRegistry()
    const creation = registry.create([file])
    if (!creation.ok) throw new Error(creation.error.userMessage)
    const mainFile = creation.bundle.listMainFiles()[0]!
    const attempt = creation.bundle.createAttempt(mainFile)
    try {
      const imported = await new ModelImportService().import({
        queueItemId: 'business-name-import' as QueueItemId,
        batchId: creation.batchId, bundleId: creation.bundleId, mainFile,
        format: 'gltf', stableOrder: 0, attempt: 0, status: 'loading', phase: 'parsing',
        progress: null, warnings: [], error: null,
      }, attempt, {
        workspaceGeneration: 0, operationId: 'business-name-standard-import',
        signal: new AbortController().signal,
        reportPhase: () => undefined, reportProgress: () => undefined,
      })
      try {
        const object = imported.root.getObjectByName('animated_part')!
        expect(object).toBeDefined()
        expect(object.name).toBe('animated_part')
        expect(Object.hasOwn(object.userData, 'name')).toBe(hasBusinessName)
        expect(object.userData).toEqual({
          partId: 'part-7',
          ...(hasBusinessName ? { name: 'business name distinct from render label' } : {}),
          gltfExtensions: { EXT_editor_business_test: extension },
        })
        expect(imported.warnings.some(warning => warning.code === 'UNSUPPORTED_OPTIONAL_GLTF_EXTENSION')).toBe(true)
      } finally { disposeCollectedModelResources(imported.resources) }
    } finally {
      attempt.dispose()
      registry.release(creation.bundleId)
    }
  })
})
