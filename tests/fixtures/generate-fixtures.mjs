import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compressedFixtureDefinitions, createCompressedFixtures } from './compressed-fixtures.mjs'
import { cadFixtureDefinitions, createCadFixtures } from './cad-fixtures.mjs'
import { geometryFixtureDefinitions, createGeometryFixtures } from './stl-ply-fixtures.mjs'
import { pointCloudFixtureDefinitions, createPointCloudFixtures } from './point-cloud-fixtures.mjs'
import { lasFixtureDefinitions, createLasFixtures } from './las-fixtures.mjs'

const fixtureRoot = path.dirname(fileURLToPath(import.meta.url))
const checkerPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP4z8DwHwSgJMN/AGumC/U+xelUAAAAAElFTkSuQmCC',
  'base64',
)

const fixtureDefinitions = [
  ...compressedFixtureDefinitions,
  ...cadFixtureDefinitions,
  ...geometryFixtureDefinitions,
  ...pointCloudFixtureDefinitions,
  ...lasFixtureDefinitions,
  {
    path: 'generated/triangle.glb',
    semantic: 'Valid binary glTF 2.0 containing one textured triangle.',
  },
  {
    path: 'generated/gltf/model.gltf',
    semantic: 'Valid JSON glTF 2.0 scene with external mesh and texture dependencies.',
  },
  {
    path: 'generated/gltf/mesh.bin',
    semantic: 'Little-endian triangle positions and indices for the JSON glTF fixture.',
  },
  {
    path: 'generated/gltf/textures/checker.png',
    semantic: 'Fixed 2 by 2 RGBA checker texture used by the JSON glTF fixture.',
  },
  {
    path: 'generated/fbx/model.fbx',
    semantic:
      'ASCII FBX 7.4 scene with geometry, model, material, texture, video, and connections.',
  },
  {
    path: 'generated/fbx/textures/checker.png',
    semantic: 'Fixed 2 by 2 RGBA checker texture referenced by the FBX fixture.',
  },
  {
    path: 'generated/obj/model.obj',
    semantic: 'Wavefront OBJ textured triangle with an external material library.',
  },
  {
    path: 'generated/obj/materials/model.mtl',
    semantic: 'Wavefront material referencing the shared checker texture by relative path.',
  },
  {
    path: 'generated/obj/textures/checker.png',
    semantic: 'Fixed 2 by 2 RGBA checker texture referenced by the OBJ material.',
  },
  {
    path: 'generated/broken.glb',
    semantic: 'Intentionally truncated GLB header for invalid-file handling tests.',
  },
  {
    path: 'generated/missing-dependency/model.gltf',
    semantic: 'JSON glTF referencing a relative buffer that intentionally does not exist.',
  },
  {
    path: 'generated/ambiguous-dependency/model.gltf',
    semantic:
      'JSON glTF referencing mesh.bin without an exact match while two basename candidates exist.',
  },
  {
    path: 'generated/ambiguous-dependency/a/mesh.bin',
    semantic: 'First conflicting basename candidate for ambiguous dependency resolution.',
  },
  {
    path: 'generated/ambiguous-dependency/b/mesh.bin',
    semantic: 'Second conflicting basename candidate for ambiguous dependency resolution.',
  },
]

function jsonText(value) {
  return `${JSON.stringify(value, null, 2)}\n`
}

function textBytes(value) {
  return Buffer.from(value.replaceAll('\r\n', '\n'), 'utf8')
}

function createTriangleBuffer(xOffset = 0) {
  const buffer = Buffer.alloc(68)
  const positions = [
    -0.5 + xOffset,
    -0.5,
    0,
    0.5 + xOffset,
    -0.5,
    0,
    xOffset,
    0.5,
    0,
  ]
  const textureCoordinates = [0, 0, 1, 0, 0.5, 1]

  positions.forEach((value, index) => buffer.writeFloatLE(value, index * 4))
  textureCoordinates.forEach((value, index) => buffer.writeFloatLE(value, 36 + index * 4))
  ;[0, 1, 2].forEach((value, index) => buffer.writeUInt16LE(value, 60 + index * 2))

  return buffer
}

function createConflictingTriangleBuffer(marker) {
  const buffer = createTriangleBuffer()
  buffer.writeUInt8(marker, 66)
  return buffer
}

function createExternalGltf(bufferUri, includeTexture) {
  const gltf = {
    asset: {
      version: '2.0',
      generator: 'Model Metadata Workbench deterministic fixture generator',
    },
    scene: 0,
    scenes: [
      {
        nodes: [0],
      },
    ],
    nodes: [
      {
        name: 'Triangle',
        mesh: 0,
      },
    ],
    meshes: [
      {
        name: 'Triangle',
        primitives: [
          {
            attributes: {
              POSITION: 0,
              TEXCOORD_0: 1,
            },
            indices: 2,
            ...(includeTexture ? { material: 0 } : {}),
          },
        ],
      },
    ],
    buffers: [
      {
        uri: bufferUri,
        byteLength: 68,
      },
    ],
    bufferViews: [
      {
        buffer: 0,
        byteOffset: 0,
        byteLength: 36,
        target: 34962,
      },
      {
        buffer: 0,
        byteOffset: 36,
        byteLength: 24,
        target: 34962,
      },
      {
        buffer: 0,
        byteOffset: 60,
        byteLength: 6,
        target: 34963,
      },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: 'VEC3',
        min: [-0.5, -0.5, 0],
        max: [0.5, 0.5, 0],
      },
      {
        bufferView: 1,
        componentType: 5126,
        count: 3,
        type: 'VEC2',
        min: [0, 0],
        max: [1, 1],
      },
      {
        bufferView: 2,
        componentType: 5123,
        count: 3,
        type: 'SCALAR',
        min: [0],
        max: [2],
      },
    ],
  }

  if (includeTexture) {
    gltf.images = [
      {
        uri: 'textures/checker.png',
      },
    ]
    gltf.samplers = [
      {
        magFilter: 9728,
        minFilter: 9728,
        wrapS: 33071,
        wrapT: 33071,
      },
    ]
    gltf.textures = [
      {
        sampler: 0,
        source: 0,
      },
    ]
    gltf.materials = [
      {
        name: 'Checker',
        pbrMetallicRoughness: {
          baseColorTexture: {
            index: 0,
          },
          metallicFactor: 0,
          roughnessFactor: 1,
        },
      },
    ]
  }

  return gltf
}

function createBinaryGltf() {
  const meshBuffer = createTriangleBuffer()
  const binaryChunk = Buffer.concat([meshBuffer, checkerPng])
  const gltf = {
    asset: {
      version: '2.0',
      generator: 'Model Metadata Workbench deterministic fixture generator',
    },
    scene: 0,
    scenes: [
      {
        nodes: [0],
      },
    ],
    nodes: [
      {
        name: 'Triangle',
        mesh: 0,
      },
    ],
    meshes: [
      {
        name: 'Triangle',
        primitives: [
          {
            attributes: {
              POSITION: 0,
              TEXCOORD_0: 1,
            },
            indices: 2,
            material: 0,
          },
        ],
      },
    ],
    buffers: [
      {
        byteLength: binaryChunk.length,
      },
    ],
    bufferViews: [
      {
        buffer: 0,
        byteOffset: 0,
        byteLength: 36,
        target: 34962,
      },
      {
        buffer: 0,
        byteOffset: 36,
        byteLength: 24,
        target: 34962,
      },
      {
        buffer: 0,
        byteOffset: 60,
        byteLength: 6,
        target: 34963,
      },
      {
        buffer: 0,
        byteOffset: meshBuffer.length,
        byteLength: checkerPng.length,
      },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: 'VEC3',
        min: [-0.5, -0.5, 0],
        max: [0.5, 0.5, 0],
      },
      {
        bufferView: 1,
        componentType: 5126,
        count: 3,
        type: 'VEC2',
        min: [0, 0],
        max: [1, 1],
      },
      {
        bufferView: 2,
        componentType: 5123,
        count: 3,
        type: 'SCALAR',
        min: [0],
        max: [2],
      },
    ],
    images: [
      {
        bufferView: 3,
        mimeType: 'image/png',
      },
    ],
    samplers: [
      {
        magFilter: 9728,
        minFilter: 9728,
        wrapS: 33071,
        wrapT: 33071,
      },
    ],
    textures: [
      {
        sampler: 0,
        source: 0,
      },
    ],
    materials: [
      {
        name: 'Checker',
        pbrMetallicRoughness: {
          baseColorTexture: {
            index: 0,
          },
          metallicFactor: 0,
          roughnessFactor: 1,
        },
      },
    ],
  }

  const jsonChunk = padToFourBytes(Buffer.from(JSON.stringify(gltf), 'utf8'), 0x20)
  const paddedBinaryChunk = padToFourBytes(binaryChunk, 0)
  const glb = Buffer.alloc(12 + 8 + jsonChunk.length + 8 + paddedBinaryChunk.length)
  let offset = 0

  glb.writeUInt32LE(0x46546c67, offset)
  offset += 4
  glb.writeUInt32LE(2, offset)
  offset += 4
  glb.writeUInt32LE(glb.length, offset)
  offset += 4
  glb.writeUInt32LE(jsonChunk.length, offset)
  offset += 4
  glb.writeUInt32LE(0x4e4f534a, offset)
  offset += 4
  jsonChunk.copy(glb, offset)
  offset += jsonChunk.length
  glb.writeUInt32LE(paddedBinaryChunk.length, offset)
  offset += 4
  glb.writeUInt32LE(0x004e4942, offset)
  offset += 4
  paddedBinaryChunk.copy(glb, offset)

  return glb
}

function padToFourBytes(buffer, fill) {
  const paddingLength = (4 - (buffer.length % 4)) % 4
  return paddingLength === 0
    ? buffer
    : Buffer.concat([buffer, Buffer.alloc(paddingLength, fill)])
}

function useFbxTabIndentation(value) {
  return value.replace(/^(?: {4})+/gm, (indentation) => '\t'.repeat(indentation.length / 4))
}

function createFbx() {
  return textBytes(useFbxTabIndentation(`; FBX 7.4.0 project file
; Repository-authored deterministic test fixture
FBXHeaderExtension:  {
    FBXHeaderVersion: 1003
    FBXVersion: 7400
    Creator: "Model Metadata Workbench"
}
GlobalSettings:  {
    Version: 1000
    Properties70:  {
        P: "UpAxis", "int", "Integer", "",1
        P: "UpAxisSign", "int", "Integer", "",1
        P: "FrontAxis", "int", "Integer", "",2
        P: "FrontAxisSign", "int", "Integer", "",-1
        P: "CoordAxis", "int", "Integer", "",0
        P: "CoordAxisSign", "int", "Integer", "",1
        P: "UnitScaleFactor", "double", "Number", "",1
    }
}
Documents:  {
    Count: 1
    Document: 6000, "Scene", "Scene" {
        Properties70:  {
        }
        RootNode: 0
    }
}
References:  {
}
Definitions:  {
    Version: 100
    Count: 5
    ObjectType: "Geometry" {
        Count: 1
    }
    ObjectType: "Model" {
        Count: 1
    }
    ObjectType: "Material" {
        Count: 1
    }
    ObjectType: "Texture" {
        Count: 1
    }
    ObjectType: "Video" {
        Count: 1
    }
}
Objects:  {
    Geometry: 1000, "Geometry::Triangle", "Mesh" {
        GeometryVersion: 124
        Vertices: *9 {
            a: -0.5,-0.5,0,0.5,-0.5,0,0,0.5,0
        }
        PolygonVertexIndex: *3 {
            a: 0,1,-3
        }
        LayerElementNormal: 0 {
            Version: 101
            Name: ""
            MappingInformationType: "ByPolygonVertex"
            ReferenceInformationType: "Direct"
            Normals: *9 {
                a: 0,0,1,0,0,1,0,0,1
            }
        }
        LayerElementUV: 0 {
            Version: 101
            Name: "UVSet0"
            MappingInformationType: "ByPolygonVertex"
            ReferenceInformationType: "IndexToDirect"
            UV: *6 {
                a: 0,0,1,0,0.5,1
            }
            UVIndex: *3 {
                a: 0,1,2
            }
        }
        LayerElementMaterial: 0 {
            Version: 101
            Name: ""
            MappingInformationType: "AllSame"
            ReferenceInformationType: "IndexToDirect"
            Materials: *1 {
                a: 0
            }
        }
        Layer: 0 {
            Version: 100
            LayerElement:  {
                Type: "LayerElementNormal"
                TypedIndex: 0
            }
            LayerElement:  {
                Type: "LayerElementMaterial"
                TypedIndex: 0
            }
            LayerElement:  {
                Type: "LayerElementUV"
                TypedIndex: 0
            }
        }
    }
    Model: 2000, "Model::Triangle", "Mesh" {
        Version: 232
        Properties70:  {
            P: "Lcl Translation", "Lcl Translation", "", "A",0,0,0
            P: "Lcl Rotation", "Lcl Rotation", "", "A",0,0,0
            P: "Lcl Scaling", "Lcl Scaling", "", "A",1,1,1
        }
        Shading: T
        Culling: "CullingOff"
    }
    Material: 3000, "Material::Checker", "" {
        Version: 102
        ShadingModel: "phong"
        MultiLayer: 0
        Properties70:  {
            P: "DiffuseColor", "Color", "", "A",1,1,1
            P: "SpecularColor", "Color", "", "A",0,0,0
            P: "Shininess", "double", "Number", "",0
        }
    }
    Texture: 4000, "Texture::Checker", "" {
        Type: "TextureVideoClip"
        Version: 202
        TextureName: "Texture::Checker"
        Media: "Video::Checker"
        FileName: "textures/checker.png"
        RelativeFilename: "textures/checker.png"
        ModelUVTranslation: 0,0
        ModelUVScaling: 1,1
        Texture_Alpha_Source: "None"
        Cropping: 0,0,0,0
    }
    Video: 5000, "Video::Checker", "Clip" {
        Type: "Clip"
        Properties70:  {
        }
        UseMipMap: 0
        Filename: "textures/checker.png"
        RelativeFilename: "textures/checker.png"
    }
}
Connections:  {
    C: "OO",1000,2000
    C: "OO",2000,0
    C: "OO",3000,2000
    C: "OP",4000,3000,"DiffuseColor"
    C: "OO",5000,4000
}
`))
}

function createObj() {
  return textBytes(`# Repository-authored deterministic test fixture
mtllib materials/model.mtl
o Triangle
v -0.5 -0.5 0
v 0.5 -0.5 0
v 0 0.5 0
vt 0 0
vt 1 0
vt 0.5 1
vn 0 0 1
usemtl Checker
f 1/1/1 2/2/1 3/3/1
`)
}

function createMtl() {
  return textBytes(`# Repository-authored deterministic test fixture
newmtl Checker
Ka 0 0 0
Kd 1 1 1
Ks 0 0 0
Ns 0
d 1
illum 2
map_Kd ../textures/checker.png
`)
}

function buildArtifacts() {
  const externalGltf = textBytes(jsonText(createExternalGltf('mesh.bin', true)))
  const missingDependencyGltf = textBytes(
    jsonText(createExternalGltf('missing/mesh.bin', false)),
  )
  const ambiguousDependencyGltf = textBytes(jsonText(createExternalGltf('mesh.bin', false)))

  return new Map([
    ...createCompressedFixtures(),
    ...createCadFixtures(),
    ...createGeometryFixtures(),
    ...createPointCloudFixtures(),
    ...createLasFixtures(),
    ['generated/triangle.glb', createBinaryGltf()],
    ['generated/gltf/model.gltf', externalGltf],
    ['generated/gltf/mesh.bin', createTriangleBuffer()],
    ['generated/gltf/textures/checker.png', checkerPng],
    ['generated/fbx/model.fbx', createFbx()],
    ['generated/fbx/textures/checker.png', checkerPng],
    ['generated/obj/model.obj', createObj()],
    ['generated/obj/materials/model.mtl', createMtl()],
    ['generated/obj/textures/checker.png', checkerPng],
    ['generated/broken.glb', Buffer.from([0x67, 0x6c, 0x54, 0x46, 0x02, 0, 0, 0])],
    ['generated/missing-dependency/model.gltf', missingDependencyGltf],
    ['generated/ambiguous-dependency/model.gltf', ambiguousDependencyGltf],
    ['generated/ambiguous-dependency/a/mesh.bin', createConflictingTriangleBuffer(0x41)],
    ['generated/ambiguous-dependency/b/mesh.bin', createConflictingTriangleBuffer(0x42)],
  ])
}

function createManifest(artifacts) {
  return {
    schemaVersion: 1,
    generator: 'tests/fixtures/generate-fixtures.mjs',
    provenance:
      "Repository-authored with no third-party assets; intended for this project's internal test use.",
    fixtures: fixtureDefinitions.map((fixture) => {
      const contents = artifacts.get(fixture.path)
      if (contents === undefined) {
        throw new Error(`No generated contents defined for ${fixture.path}`)
      }

      return {
        path: fixture.path,
        sha256: createHash('sha256').update(contents).digest('hex'),
        size: contents.length,
        semantic: fixture.semantic,
      }
    }),
  }
}

async function writeGeneratedTree(root) {
  const artifacts = buildArtifacts()

  for (const [relativePath, contents] of artifacts) {
    const outputPath = path.join(root, relativePath)
    await mkdir(path.dirname(outputPath), { recursive: true })
    await writeFile(outputPath, contents)
  }

  await writeFile(path.join(root, 'manifest.json'), textBytes(jsonText(createManifest(artifacts))))
}

function comparePathNames(left, right) {
  return left < right ? -1 : left > right ? 1 : 0
}

async function listRelativeFiles(root, relativeDirectory = '') {
  const directory = path.join(root, relativeDirectory)
  let entries

  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT' && relativeDirectory === '') {
      return []
    }
    throw error
  }

  entries.sort((left, right) => comparePathNames(left.name, right.name))

  const files = []
  for (const entry of entries) {
    const relativePath = relativeDirectory
      ? `${relativeDirectory}/${entry.name}`
      : entry.name

    if (entry.isDirectory()) {
      files.push(...(await listRelativeFiles(root, relativePath)))
    } else {
      files.push(relativePath)
    }
  }

  return files
}

async function listGeneratedPaths(root) {
  const relativePaths = await listRelativeFiles(path.join(root, 'generated'))
  return relativePaths.map((relativePath) => `generated/${relativePath}`)
}

async function compareFileContents(expectedRoot, actualRoot, relativePath, mismatches) {
  const expected = await readFile(path.join(expectedRoot, relativePath))
  let actual

  try {
    actual = await readFile(path.join(actualRoot, relativePath))
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      throw error
    }
    mismatches.push(`${relativePath}: missing`)
    return
  }

  if (!actual.equals(expected)) {
    const actualHash = createHash('sha256').update(actual).digest('hex')
    const expectedHash = createHash('sha256').update(expected).digest('hex')
    mismatches.push(`${relativePath}: expected ${expectedHash}, received ${actualHash}`)
  }
}

async function compareGeneratedTree(actualRoot) {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'model-editor-fixtures-'))
  const resolvedTemporaryRoot = path.resolve(temporaryRoot)
  const resolvedSystemTemp = `${path.resolve(tmpdir())}${path.sep}`
  const mismatches = []

  if (!resolvedTemporaryRoot.startsWith(resolvedSystemTemp)) {
    throw new Error(`Refusing to use temporary path outside the system temp directory: ${temporaryRoot}`)
  }

  try {
    await writeGeneratedTree(temporaryRoot)

    const registeredPaths = fixtureDefinitions
      .map((fixture) => fixture.path)
      .sort(comparePathNames)
    const expectedPaths = await listGeneratedPaths(temporaryRoot)
    const actualPaths = await listGeneratedPaths(actualRoot)
    const registeredSet = new Set(registeredPaths)
    const expectedSet = new Set(expectedPaths)
    const actualSet = new Set(actualPaths)

    if (registeredSet.size !== registeredPaths.length) {
      mismatches.push('fixture manifest definitions contain duplicate paths')
    }

    for (const relativePath of registeredPaths) {
      if (!expectedSet.has(relativePath)) {
        mismatches.push(`${relativePath}: registered but not generated`)
      }
    }
    for (const relativePath of expectedPaths) {
      if (!registeredSet.has(relativePath)) {
        mismatches.push(`${relativePath}: generated but not registered`)
      }
      if (!actualSet.has(relativePath)) {
        mismatches.push(`${relativePath}: missing`)
      } else {
        await compareFileContents(temporaryRoot, actualRoot, relativePath, mismatches)
      }
    }
    for (const relativePath of actualPaths) {
      if (!expectedSet.has(relativePath)) {
        mismatches.push(`${relativePath}: unexpected`)
      }
    }

    await compareFileContents(temporaryRoot, actualRoot, 'manifest.json', mismatches)
  } finally {
    await rm(resolvedTemporaryRoot, { recursive: true, force: true })
  }

  return mismatches
}

function fail(message) {
  console.error(message)
  process.exitCode = 1
}

async function checkFixtures() {
  const mismatches = await compareGeneratedTree(fixtureRoot)

  if (mismatches.length > 0) {
    fail(
      [
        `Fixture check failed: ${mismatches.length} file(s) differ from deterministic regeneration.`,
        ...mismatches.map((mismatch) => `- ${mismatch}`),
        'Run "pnpm fixtures:generate" to refresh the committed fixtures.',
      ].join('\n'),
    )
    return
  }

  console.log(
    `Fixture check passed: manifest.json and ${fixtureDefinitions.length} generated files match deterministic regeneration.`,
  )
}

async function clearWorkspaceGeneratedDirectory() {
  const resolvedFixtureRoot = path.resolve(fixtureRoot)
  const resolvedGeneratedRoot = path.resolve(fixtureRoot, 'generated')
  const expectedGeneratedRoot = path.join(resolvedFixtureRoot, 'generated')

  if (
    resolvedGeneratedRoot !== expectedGeneratedRoot ||
    !resolvedGeneratedRoot.startsWith(`${resolvedFixtureRoot}${path.sep}`)
  ) {
    throw new Error(
      `Refusing to clear path outside the fixture root: ${resolvedGeneratedRoot}`,
    )
  }

  await rm(resolvedGeneratedRoot, { recursive: true, force: true })
}

async function generateFixtures() {
  await clearWorkspaceGeneratedDirectory()
  await writeGeneratedTree(fixtureRoot)
  console.log(
    `Generated ${fixtureDefinitions.length} deterministic fixture files and manifest.json.`,
  )
}

async function selfTestStaleFileDetection() {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'model-editor-fixtures-self-test-'))
  const resolvedTemporaryRoot = path.resolve(temporaryRoot)
  const resolvedSystemTemp = `${path.resolve(tmpdir())}${path.sep}`
  const stalePath = 'generated/stale.bin'

  if (!resolvedTemporaryRoot.startsWith(resolvedSystemTemp)) {
    throw new Error(`Refusing to use self-test path outside system temp: ${temporaryRoot}`)
  }

  try {
    await writeGeneratedTree(temporaryRoot)
    await writeFile(path.join(temporaryRoot, stalePath), Buffer.from('stale fixture\n', 'utf8'))

    const mismatches = await compareGeneratedTree(temporaryRoot)
    if (!mismatches.includes(`${stalePath}: unexpected`)) {
      throw new Error(
        `Fixture checker did not report the injected stale file. Mismatches: ${mismatches.join(', ')}`,
      )
    }
  } finally {
    await rm(resolvedTemporaryRoot, { recursive: true, force: true })
  }

  console.log(`Fixture self-test passed: ${stalePath} was rejected as unexpected.`)
}

const args = process.argv.slice(2)

if (args.length === 1 && args[0] === '--check') {
  await checkFixtures()
} else if (args.length === 1 && args[0] === '--self-test') {
  await selfTestStaleFileDetection()
} else if (args.length === 0) {
  await generateFixtures()
} else {
  fail(
    `Usage: node ${path.relative(process.cwd(), fileURLToPath(import.meta.url))} [--check|--self-test]`,
  )
}
