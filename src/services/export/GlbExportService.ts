import * as THREE from 'three'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import type { GLTFExporterOptions } from 'three/addons/exporters/GLTFExporter.js'
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js'

import {
  createExportModelSnapshot,
  runExportPreflight,
} from './exportPreflight'
import type {
  ExportArtifact,
  ExportModelSource,
  ExportPreflightResult,
  ExportRequest,
  ExportScope,
  GlbExportService as GlbExportServiceContract,
  ModelView,
  OperationToken,
} from '@/types/editor'
import { userDataCodec } from '@/utils/userDataCodec'

interface GlbExporterPort {
  parseAsync(
    input: THREE.Object3D | THREE.Object3D[],
    options?: GLTFExporterOptions,
  ): Promise<ArrayBuffer | { [key: string]: unknown }>
}

export interface GlbExportServiceOptions {
  exporterFactory?: () => GlbExporterPort
  assertTokenCurrent?: (token: OperationToken) => void
}

export class ExportPreflightError extends Error {
  readonly result: ExportPreflightResult

  constructor(result: ExportPreflightResult) {
    super('GLB export is blocked by preflight errors.')
    this.name = 'ExportPreflightError'
    this.result = result
  }
}

export class ExportGenerationError extends Error {
  readonly code = 'EXPORT_GENERATION_FAILED' as const
  override readonly cause: unknown

  constructor(cause: unknown) {
    super('GLB generation failed.', { cause })
    this.name = 'ExportGenerationError'
    this.cause = cause
  }
}

function preserveCloneIdentityAndValidateMetadata(
  source: THREE.Object3D,
  clone: THREE.Object3D,
): void {
  const pending: Array<readonly [THREE.Object3D, THREE.Object3D]> = [
    [source, clone],
  ]
  const visitedSource = new Set<THREE.Object3D>()
  const visitedClone = new Set<THREE.Object3D>()
  const sourceUuids = new Set<string>()

  while (pending.length > 0) {
    const pair = pending.pop()
    if (pair === undefined) {
      break
    }
    const [sourceObject, cloneObject] = pair
    if (
      visitedSource.has(sourceObject) ||
      visitedClone.has(cloneObject) ||
      sourceObject.children.length !== cloneObject.children.length ||
      !userDataCodec.equals(
        userDataCodec.normalize(sourceObject.userData),
        userDataCodec.normalize(cloneObject.userData),
      )
    ) {
      throw new Error(
        'The export clone did not preserve a one-to-one model hierarchy.',
      )
    }
    if (sourceUuids.has(sourceObject.uuid)) {
      throw new Error(
        'The source model contains duplicate object UUIDs.',
      )
    }
    visitedSource.add(sourceObject)
    visitedClone.add(cloneObject)
    sourceUuids.add(sourceObject.uuid)
    cloneObject.uuid = sourceObject.uuid

    for (
      let index = sourceObject.children.length - 1;
      index >= 0;
      index -= 1
    ) {
      const sourceChild = sourceObject.children[index]
      const cloneChild = cloneObject.children[index]
      if (sourceChild === undefined || cloneChild === undefined) {
        throw new Error(
          'The export clone did not preserve model child order.',
        )
      }
      pending.push([sourceChild, cloneChild])
    }
  }
}

function containsSkinnedMesh(root: THREE.Object3D): boolean {
  const pending = [root]
  const visited = new Set<THREE.Object3D>()

  while (pending.length > 0) {
    const object = pending.pop()
    if (object === undefined) {
      break
    }
    if (visited.has(object)) {
      throw new Error(
        'Model graph contains a cycle or repeated object identity.',
      )
    }
    visited.add(object)
    if ((object as THREE.SkinnedMesh).isSkinnedMesh === true) {
      return true
    }

    for (let index = object.children.length - 1; index >= 0; index -= 1) {
      const child = object.children[index]
      if (child !== undefined) {
        pending.push(child)
      }
    }
  }

  return false
}

function cloneHierarchyIteratively(root: THREE.Object3D): THREE.Object3D {
  const rootClone = root.clone(false)
  const visited = new Set<THREE.Object3D>([root])
  const pending: Array<readonly [THREE.Object3D, THREE.Object3D]> = [
    [root, rootClone],
  ]

  while (pending.length > 0) {
    const pair = pending.pop()
    if (pair === undefined) {
      break
    }
    const [sourceParent, cloneParent] = pair
    const childPairs: Array<
      readonly [THREE.Object3D, THREE.Object3D]
    > = []

    for (const sourceChild of sourceParent.children) {
      if (visited.has(sourceChild)) {
        throw new Error(
          'Model graph contains a cycle or repeated object identity.',
        )
      }
      visited.add(sourceChild)
      const childClone = sourceChild.clone(false)
      cloneParent.children.push(childClone)
      childClone.parent = cloneParent
      childPairs.push([sourceChild, childClone])
    }

    for (let index = childPairs.length - 1; index >= 0; index -= 1) {
      const childPair = childPairs[index]
      if (childPair !== undefined) {
        pending.push(childPair)
      }
    }
  }

  return rootClone
}

export function cloneModelRootForExport(
  root: THREE.Object3D,
): THREE.Object3D {
  const clone = containsSkinnedMesh(root)
    ? SkeletonUtils.clone(root)
    : cloneHierarchyIteratively(root)
  preserveCloneIdentityAndValidateMetadata(root, clone)
  return clone
}

function exportedFileName(models: readonly ModelView[], scope: ExportScope): string {
  if (scope.kind === 'all') {
    return 'models-edited.glb'
  }

  const sourceName = models[0]?.source.fileName ?? 'model'
  const baseName = sourceName.replace(/\.[^.]*$/u, '') || 'model'
  return `${baseName}-edited.glb`
}

function animationsForExport(
  models: readonly ModelView[],
): NonNullable<GLTFExporterOptions['animations']> {
  return models.length === 1
    ? [...models[0]!.animations]
    : models.map((model) => [...model.animations])
}

export class GlbExportService implements GlbExportServiceContract {
  private readonly source: ExportModelSource
  private readonly exporterFactory: () => GlbExporterPort
  private readonly assertTokenCurrent: (token: OperationToken) => void

  constructor(
    source: ExportModelSource,
    options: GlbExportServiceOptions = {},
  ) {
    this.source = source
    this.exporterFactory =
      options.exporterFactory ?? (() => new GLTFExporter())
    this.assertTokenCurrent =
      options.assertTokenCurrent ?? (() => undefined)
  }

  preflight(scope: ExportScope): ExportPreflightResult {
    return runExportPreflight(this.source, scope)
  }

  async export(request: ExportRequest): Promise<ExportArtifact> {
    this.assertTokenCurrent(request.token)
    const snapshot = createExportModelSnapshot(
      this.source,
      request.scope,
    )
    const { models, preflight } = snapshot
    if (!preflight.canExport) {
      throw new ExportPreflightError(preflight)
    }

    const exportedRevisions = new Map(
      models.map((model) => [
        model.modelId,
        model.contentRevision,
      ] as const),
    )
    let temporaryScene: THREE.Scene
    try {
      temporaryScene = new THREE.Scene()
      for (const model of models) {
        temporaryScene.add(cloneModelRootForExport(model.root))
      }
    } catch (error: unknown) {
      throw new ExportGenerationError(error)
    }
    const animations = animationsForExport(models)
    const exporter = this.exporterFactory()
    let result: ArrayBuffer | { [key: string]: unknown }
    try {
      result = await exporter.parseAsync([...temporaryScene.children], {
        binary: true,
        onlyVisible: false,
        animations,
        includeCustomExtensions: false,
      })
    } catch (error: unknown) {
      throw new ExportGenerationError(error)
    }
    this.assertTokenCurrent(request.token)

    if (!(result instanceof ArrayBuffer)) {
      throw new ExportGenerationError(
        new TypeError('GLTFExporter did not return a binary ArrayBuffer.'),
      )
    }

    return {
      fileName: exportedFileName(models, request.scope),
      data: result,
      mimeType: 'model/gltf-binary',
      exportedRevisions,
      warnings: [...preflight.warnings],
    }
  }
}
