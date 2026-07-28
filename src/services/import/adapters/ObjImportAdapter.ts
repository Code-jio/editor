import { MTLLoader } from 'three/addons/loaders/MTLLoader.js'
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js'

import type {
  AdapterInput,
  AdapterResult,
  ModelImportAdapter,
} from '@/services/import/adapters/ModelImportAdapter'
import { MainFileReadError } from '@/services/import/importErrors'
import { ResourceResolutionError } from '@/services/import/ResourceBundle'
import type { EditorWarning } from '@/types/editor'

function materialLibraryNames(source: string): string[] {
  const names: string[] = []
  for (const line of source.split(/\r?\n/u)) {
    const match = /^\s*mtllib\s+(.+?)\s*$/iu.exec(line)
    if (match?.[1] !== undefined) {
      names.push(match[1])
    }
  }
  return names
}

function missingMaterialWarning(
  resourcePath?: string,
): EditorWarning {
  return {
    code: 'MISSING_MATERIAL_LIBRARY',
    message:
      'The OBJ material library is unavailable; default materials were used.',
    ...(resourcePath === undefined ? {} : { resourcePath }),
  }
}

export class ObjImportAdapter implements ModelImportAdapter {
  readonly formats = ['obj'] as const

  async parse(input: AdapterInput): Promise<AdapterResult> {
    let source: string
    try {
      source = await input.attempt.readMainAsText()
    } catch (error: unknown) {
      throw new MainFileReadError(error)
    }

    const warnings: EditorWarning[] = []
    const loader = new OBJLoader(input.manager)
    const libraries = materialLibraryNames(source)
    const library = libraries[0]

    if (library === undefined) {
      warnings.push(missingMaterialWarning())
    } else {
      try {
        const materials = await new MTLLoader(input.manager).loadAsync(
          library,
        )
        materials.preload()
        loader.setMaterials(materials)
      } catch (error: unknown) {
        if (
          error instanceof ResourceResolutionError &&
          error.code === 'MISSING_DEPENDENCY'
        ) {
          warnings.push(missingMaterialWarning(error.resourcePath))
        } else {
          throw error
        }
      }
    }

    return {
      root: loader.parse(source),
      animations: [],
      warnings,
    }
  }
}
