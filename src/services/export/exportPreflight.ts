import * as THREE from 'three'

import type {
  EditorWarning,
  ExportModelSource,
  ExportPreflightResult,
  ExportScope,
  ModelId,
  ModelView,
  ObjectUuid,
} from '@/types/editor'
import type { EditorError, UserDataValidationIssue } from '@/types/errors'
import { userDataCodec } from '@/utils/userDataCodec'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function preflightFailure(
  scope: EditorError['scope'],
  userMessage: string,
  technicalMessage?: string,
): EditorError {
  return {
    code: 'EXPORT_PREFLIGHT_FAILED',
    severity: 'blocking',
    scope,
    userMessage,
    technicalMessage,
    recoverable: true,
  }
}

function invalidUserDataError(
  model: ModelView,
  object: THREE.Object3D,
  issues: readonly UserDataValidationIssue[],
): EditorError {
  const scope: EditorError['scope'] =
    object === model.root
      ? { kind: 'model', modelId: model.modelId }
      : {
          kind: 'object',
          modelId: model.modelId,
          uuid: object.uuid as ObjectUuid,
        }
  const technicalMessage = issues
    .filter((issue) => issue.severity === 'error')
    .map((issue) => `${issue.path}: ${issue.message}`)
    .join('\n')

  return {
    code: 'INVALID_USER_DATA',
    severity: 'blocking',
    scope,
    userMessage: 'Model metadata contains values that cannot be exported.',
    technicalMessage,
    recoverable: true,
  }
}

function warningFromValidationIssue(
  modelId: ModelId,
  object: THREE.Object3D,
  issue: UserDataValidationIssue,
): EditorWarning {
  return {
    code: issue.code,
    message: `${issue.path}: ${issue.message}`,
    modelId,
    objectUuid: object.uuid as ObjectUuid,
  }
}

function materialList(object: THREE.Object3D): readonly THREE.Material[] {
  if (!('material' in object)) {
    return []
  }

  const material = (object as THREE.Mesh).material
  return Array.isArray(material) ? material : [material]
}

interface ModelScan {
  readonly errors: EditorError[]
  readonly warnings: EditorWarning[]
  readonly objectNameCounts: Map<string, number>
}

export interface ExportModelSnapshot {
  readonly models: readonly ModelView[]
  readonly preflight: ExportPreflightResult
}

function scanModel(model: ModelView): ModelScan {
  const errors: EditorError[] = []
  const warnings: EditorWarning[] = []
  const objectNameCounts = new Map<string, number>()
  const pending = [model.root]
  const visited = new Set<THREE.Object3D>()

  try {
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

      if (object.name !== '') {
        objectNameCounts.set(
          object.name,
          (objectNameCounts.get(object.name) ?? 0) + 1,
        )
      }

      const userDataIssues = userDataCodec.validate(object.userData)
      const blockingIssues = userDataIssues.filter(
        (issue) => issue.severity === 'error',
      )
      if (blockingIssues.length > 0) {
        errors.push(invalidUserDataError(model, object, blockingIssues))
      }
      for (const issue of userDataIssues) {
        if (issue.severity === 'warning') {
          warnings.push(
            warningFromValidationIssue(model.modelId, object, issue),
          )
        }
      }

      for (const material of materialList(object)) {
        if ((material as THREE.ShaderMaterial).isShaderMaterial === true) {
          warnings.push({
            code: 'SHADER_MATERIAL_UNSUPPORTED',
            message:
              'ShaderMaterial may not preserve its appearance in a GLB export.',
            modelId: model.modelId,
            objectUuid: object.uuid as ObjectUuid,
          })
        }
      }

      const children = [...object.children]
      for (let index = children.length - 1; index >= 0; index -= 1) {
        const child = children[index]
        if (child !== undefined) {
          pending.push(child)
        }
      }
    }
  } catch (error: unknown) {
    errors.push(
      preflightFailure(
        { kind: 'model', modelId: model.modelId },
        'The model hierarchy could not be inspected safely.',
        errorMessage(error),
      ),
    )
  }

  if (model.source.format === 'fbx' || model.source.format === 'obj') {
    warnings.push({
      code: 'FORMAT_CONVERSION',
      message: `${model.source.format.toUpperCase()} content may change when converted to GLB.`,
      modelId: model.modelId,
      resourcePath: model.source.virtualPath,
    })
  }

  return { errors, warnings, objectNameCounts }
}

function addAnimationWarnings(
  models: readonly ModelView[],
  scans: ReadonlyMap<ModelId, ModelScan>,
  warnings: EditorWarning[],
): void {
  const clipModels = new Map<string, Set<ModelId>>()
  const globalNameCounts = new Map<string, number>()

  for (const model of models) {
    const scan = scans.get(model.modelId)
    if (scan !== undefined) {
      for (const [name, count] of scan.objectNameCounts) {
        globalNameCounts.set(name, (globalNameCounts.get(name) ?? 0) + count)
      }
    }

    for (const clip of model.animations) {
      const owners = clipModels.get(clip.name) ?? new Set<ModelId>()
      owners.add(model.modelId)
      clipModels.set(clip.name, owners)
    }
  }

  for (const [name, owners] of clipModels) {
    if (name !== '' && owners.size > 1) {
      warnings.push({
        code: 'DUPLICATE_ANIMATION_NAME',
        message: `Animation name "${name}" is shared by multiple exported models.`,
      })
    }
  }

  for (const model of models) {
    for (const clip of model.animations) {
      for (const track of clip.tracks) {
        try {
          const targetName =
            THREE.PropertyBinding.parseTrackName(track.name).nodeName
          if (
            targetName !== undefined &&
            targetName !== '' &&
            (globalNameCounts.get(targetName) ?? 0) > 1
          ) {
            warnings.push({
              code: 'AMBIGUOUS_ANIMATION_TRACK_TARGET',
              message:
                `Animation "${clip.name}" track "${track.name}" may target ` +
                `more than one object named "${targetName}".`,
              modelId: model.modelId,
            })
          }
        } catch (error: unknown) {
          warnings.push({
            code: 'AMBIGUOUS_ANIMATION_TRACK_TARGET',
            message:
              `Animation "${clip.name}" track "${track.name}" could not be ` +
              `resolved safely: ${errorMessage(error)}`,
            modelId: model.modelId,
          })
        }
      }
    }
  }
}

export function resolveExportModels(
  source: ExportModelSource,
  scope: ExportScope,
): ModelView[] {
  if (scope.kind === 'all') {
    return [...source.listModels()]
  }

  const model = source.getModel(scope.modelId)
  return model === undefined ? [] : [model]
}

export function runExportPreflightForModels(
  models: readonly ModelView[],
  scope: ExportScope,
): ExportPreflightResult {
  if (models.length === 0) {
    const missingScope: EditorError['scope'] =
      scope.kind === 'model'
        ? { kind: 'model', modelId: scope.modelId }
        : { kind: 'workspace' }
    return {
      scope,
      modelIds: [],
      errors: [
        preflightFailure(
          missingScope,
          scope.kind === 'model'
            ? 'The requested model is no longer available.'
            : 'There are no models to export.',
        ),
      ],
      warnings: [],
      canExport: false,
    }
  }

  const errors: EditorError[] = []
  const warnings: EditorWarning[] = []
  const scans = new Map<ModelId, ModelScan>()

  for (const model of models) {
    const scan = scanModel(model)
    scans.set(model.modelId, scan)
    errors.push(...scan.errors)
    warnings.push(...scan.warnings)
  }
  addAnimationWarnings(models, scans, warnings)

  return {
    scope,
    modelIds: models.map((model) => model.modelId),
    errors,
    warnings,
    canExport: errors.length === 0,
  }
}

export function createExportModelSnapshot(
  source: ExportModelSource,
  scope: ExportScope,
): ExportModelSnapshot {
  let models: readonly ModelView[]
  try {
    models = resolveExportModels(source, scope)
  } catch (error: unknown) {
    return {
      models: [],
      preflight: {
        scope,
        modelIds: [],
        errors: [
          preflightFailure(
            { kind: 'workspace' },
            'The export scope could not be read.',
            errorMessage(error),
          ),
        ],
        warnings: [],
        canExport: false,
      },
    }
  }

  return {
    models,
    preflight: runExportPreflightForModels(models, scope),
  }
}

export function runExportPreflight(
  source: ExportModelSource,
  scope: ExportScope,
): ExportPreflightResult {
  return createExportModelSnapshot(source, scope).preflight
}
