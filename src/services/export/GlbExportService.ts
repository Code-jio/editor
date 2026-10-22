import * as THREE from 'three'
import { tagOptimizationClone } from '@/services/optimization/optimizationIdentity'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import type { GLTFExporterOptions } from 'three/addons/exporters/GLTFExporter.js'

import { ExportTextureReadback } from './ExportTextureReadback'
import { runCleanupActions } from '@/editor/cleanup'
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
  setTextureUtils?: GLTFExporter['setTextureUtils']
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

interface IterativeHierarchyClone {
  readonly root: THREE.Object3D
  readonly cloneBySource: ReadonlyMap<THREE.Object3D, THREE.Object3D>
}

function cloneHierarchyIteratively(
  root: THREE.Object3D,
): IterativeHierarchyClone {
  const rootClone = root.clone(false)
  const visited = new Set<THREE.Object3D>([root])
  const cloneBySource = new Map<THREE.Object3D, THREE.Object3D>([
    [root, rootClone],
  ])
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
      cloneBySource.set(sourceChild, childClone)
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

  return {
    root: rootClone,
    cloneBySource,
  }
}

function cloneSkeleton(
  sourceSkeleton: THREE.Skeleton,
  cloneBySource: ReadonlyMap<THREE.Object3D, THREE.Object3D>,
): THREE.Skeleton {
  if (
    sourceSkeleton.bones.length !== sourceSkeleton.boneInverses.length
  ) {
    throw new Error(
      'The source skeleton has inconsistent bone inverse mappings.',
    )
  }

  const clonedBones = sourceSkeleton.bones.map((sourceBone, index) => {
    if ((sourceBone as THREE.Bone | undefined)?.isBone !== true) {
      throw new Error(
        `The source skeleton bone at index ${index} is not a Bone.`,
      )
    }

    const clonedBone = cloneBySource.get(sourceBone)
    if (clonedBone === undefined) {
      throw new Error(
        `The source skeleton bone at index ${index} is outside the exported hierarchy.`,
      )
    }
    if ((clonedBone as THREE.Bone).isBone !== true) {
      throw new Error(
        `The cloned skeleton mapping at index ${index} is not a Bone.`,
      )
    }

    return clonedBone as THREE.Bone
  })
  const clonedBoneInverses = sourceSkeleton.boneInverses.map(
    (boneInverse, index) => {
      if (!(boneInverse instanceof THREE.Matrix4)) {
        throw new Error(
          `The source skeleton inverse at index ${index} is not a Matrix4.`,
        )
      }
      return boneInverse.clone()
    },
  )

  return new THREE.Skeleton(clonedBones, clonedBoneInverses)
}

function rebuildClonedSkeletons(
  cloneBySource: ReadonlyMap<THREE.Object3D, THREE.Object3D>,
): void {
  const clonedSkeletons = new Map<THREE.Skeleton, THREE.Skeleton>()

  for (const [sourceObject, clonedObject] of cloneBySource) {
    if ((sourceObject as THREE.SkinnedMesh).isSkinnedMesh !== true) {
      continue
    }
    if ((clonedObject as THREE.SkinnedMesh).isSkinnedMesh !== true) {
      throw new Error(
        'A cloned SkinnedMesh mapping is not a SkinnedMesh.',
      )
    }

    const sourceMesh = sourceObject as THREE.SkinnedMesh
    const clonedMesh = clonedObject as THREE.SkinnedMesh
    const sourceSkeleton = sourceMesh.skeleton
    if (sourceSkeleton === undefined) {
      throw new Error('A source SkinnedMesh has no skeleton.')
    }

    let clonedSkeleton = clonedSkeletons.get(sourceSkeleton)
    if (clonedSkeleton === undefined) {
      clonedSkeleton = cloneSkeleton(sourceSkeleton, cloneBySource)
      clonedSkeletons.set(sourceSkeleton, clonedSkeleton)
    }

    clonedMesh.bindMode = sourceMesh.bindMode
    clonedMesh.bind(clonedSkeleton, sourceMesh.bindMatrix)
  }
}

export function cloneModelRootForExport(
  root: THREE.Object3D,
): THREE.Object3D {
  const clone = cloneHierarchyIteratively(root)
  preserveCloneIdentityAndValidateMetadata(root, clone.root)
  rebuildClonedSkeletons(clone.cloneBySource)
  return clone.root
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
        const clone = cloneModelRootForExport(model.root)
        if (request.purpose === 'optimization') tagOptimizationClone(clone)
        temporaryScene.add(clone)
      }
    } catch (error: unknown) {
      throw new ExportGenerationError(error)
    }
    const animations = animationsForExport(models)
    const textureReadback = new ExportTextureReadback()
    let result: ArrayBuffer | { [key: string]: unknown } | undefined
    let exporter: GlbExporterPort | undefined
    let generationFailed = false
    let generationError: unknown
    try {
      exporter = this.exporterFactory()
      exporter.setTextureUtils?.(textureReadback)
      result = await exporter.parseAsync([...temporaryScene.children], {
        binary: true,
        onlyVisible: false,
        animations,
        includeCustomExtensions: false,
      })
    } catch (error: unknown) {
      generationFailed = true
      generationError = error
    }
    // Release textures on success and failure, preserving the generation error
    // if cleanup itself fails. Each cleanup action is attempted independently.
    try {
      runCleanupActions([
        () => textureReadback.dispose(),
        () => { exporter?.setTextureUtils?.(null) },
      ])
    } catch (cleanupError: unknown) {
      generationError = generationFailed
        ? new AggregateError([generationError, cleanupError], 'GLB generation and texture cleanup failed.')
        : cleanupError
      generationFailed = true
    }
    if (generationFailed) {
      throw new ExportGenerationError(generationError)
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
