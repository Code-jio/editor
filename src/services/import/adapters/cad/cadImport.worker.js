/* global self, importScripts, occtimportjs, WebIFC */

// This file is imported as raw text into a classic, per-import Blob worker.
// The decoder scripts and WASM URLs are application assets, never model URLs.
const DEFAULT_COLOR = [0.7, 0.75, 0.8, 1]

function node(name, userData = {}) {
  return { name, meshes: [], children: [], userData }
}

function progress(value) {
  self.postMessage({ type: 'progress', value })
}

function rgba(color) {
  return color ? [color[0], color[1], color[2], color[3] ?? 1] : [...DEFAULT_COLOR]
}

function transferBuffers(scene) {
  const buffers = new Set()
  for (const geometry of scene.geometries) {
    buffers.add(geometry.positions.buffer)
    buffers.add(geometry.indices.buffer)
    if (geometry.normals) buffers.add(geometry.normals.buffer)
  }
  return [...buffers]
}

async function decodeOcct(request) {
  importScripts(request.scriptUrl)
  const occt = await occtimportjs({ locateFile: () => request.wasmUrl })
  progress(0.1)
  const options = {
    linearUnit: 'meter',
    linearDeflectionType: 'bounding_box_ratio',
    linearDeflection: 0.001,
    angularDeflection: 0.5,
  }
  const bytes = new Uint8Array(request.bytes)
  const result = request.format === 'step' || request.format === 'stp'
    ? occt.ReadStepFile(bytes, options)
    : occt.ReadIgesFile(bytes, options)
  if (!result.success || !result.meshes?.length) throw new Error('No renderable CAD surfaces were decoded. The file may be invalid or contain only curves.')
  const geometries = []
  const meshes = result.meshes.map((mesh, meshIndex) => {
    geometries.push({
      positions: Float32Array.from(mesh.attributes.position.array),
      normals: mesh.attributes.normal ? Float32Array.from(mesh.attributes.normal.array) : undefined,
      indices: Uint32Array.from(mesh.index.array),
    })
    const colors = [rgba(mesh.color)]
    const groups = []
    let nextTriangle = 0
    const faces = mesh.brep_faces ?? []
    for (const face of faces) {
      // OCCT ranges are inclusive triangle numbers, Three groups are index counts.
      if (face.first > nextTriangle) groups.push({ start: nextTriangle * 3, count: (face.first - nextTriangle) * 3, materialIndex: 0 })
      let materialIndex = 0
      if (face.color) {
        const color = rgba(face.color)
        materialIndex = colors.findIndex((candidate) => candidate.every((component, index) => component === color[index]))
        if (materialIndex < 0) {
          materialIndex = colors.length
          colors.push(color)
        }
      }
      if (face.last >= face.first) groups.push({ start: face.first * 3, count: (face.last - face.first + 1) * 3, materialIndex })
      nextTriangle = Math.max(nextTriangle, face.last + 1)
    }
    if (nextTriangle * 3 < mesh.index.array.length) groups.push({ start: nextTriangle * 3, count: mesh.index.array.length - nextTriangle * 3, materialIndex: 0 })
    return {
      name: mesh.name || `Surface ${meshIndex + 1}`,
      geometry: meshIndex,
      colors,
      groups,
      userData: { cad: { format: request.format, unit: 'meter', brepFaces: faces.map((face) => ({ first: face.first, last: face.last, color: face.color ?? null })) } },
    }
  })
  const copyNode = (source, depth = 0) => {
    if (depth > 256) throw new Error('CAD hierarchy exceeds the supported nesting depth.')
    const target = node(source.name || '')
    target.meshes = [...(source.meshes ?? [])]
    target.children = (source.children ?? []).map((child) => copyNode(child, depth + 1))
    return target
  }
  const root = copyNode(result.root)
  root.name ||= request.fileName
  root.userData.cad = { format: request.format, representation: 'tessellated', unit: 'meter', decoder: 'occt-import-js@0.0.23', transforms: 'baked into vertices', triangulation: options }
  return { root, meshes, geometries, warnings: [{ code: 'TESSELLATED_CAD_IMPORT', message: 'CAD surfaces were tessellated to metres. GLB export preserves the mesh, not editable CAD solids, PMI, or exact assembly placements.' }] }
}

/** Copy IFC wrapper values explicitly: numeric .value is a prototype getter. */
function jsonIfc(value, depth = 0, ancestors = new Set()) {
  if (depth > 200) throw new Error('IFC property nesting exceeds the supported depth.')
  if (value === null || value === undefined) return null
  if (typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('IFC property contains a non-finite number.')
    return value
  }
  if (typeof value !== 'object') throw new Error('IFC property contains an unsupported value.')
  if (ancestors.has(value)) throw new Error('IFC property contains a cyclic value.')
  ancestors.add(value)
  try {
    if (Array.isArray(value)) return value.map((entry) => jsonIfc(entry, depth + 1, ancestors))
    const result = {}
    // Typed scalar/ref wrappers have no expressID. Keep value, type and IFC type name.
    if ('value' in value && !('expressID' in value)) {
      result.value = jsonIfc(value.value, depth + 1, ancestors)
      if (typeof value.type === 'number') result.type = value.type
      if (typeof value.name === 'string') result.name = value.name
      return result
    }
    for (const [key, entry] of Object.entries(value)) {
      if (key === '__proto__' || key === 'prototype' || key === 'constructor') throw new Error('IFC property contains an unsafe key.')
      if (typeof entry !== 'function') result[key] = jsonIfc(entry, depth + 1, ancestors)
    }
    return result
  } finally {
    ancestors.delete(value)
  }
}

async function decodeIfc(request) {
  importScripts(request.scriptUrl)
  const api = new WebIFC.IfcAPI()
  let modelId = -1
  try {
    // A single-thread WASM module inside this worker needs no COOP/COEP or SAB.
    await api.Init(() => request.wasmUrl, true)
    progress(0.1)
    modelId = api.OpenModel(new Uint8Array(request.bytes), { COORDINATE_TO_ORIGIN: false, ALLOW_INCOMPATIBLE_SCHEMA_ALIASES: false })
    if (modelId < 0) throw new Error('The IFC file or its schema could not be opened.')
    const geometries = []
    const meshes = []
    const geometryIndices = new Map()
    const elements = new Map()
    const warnings = [{ code: 'IFC_PROPERTY_SNAPSHOT', message: 'IFC geometry and property snapshots were imported in metres. GLB export does not recreate an IFC document or update BIM relationships.' }]
    api.StreamAllMeshes(modelId, (flatMesh, index, total) => {
      let element = elements.get(flatMesh.expressID)
      if (!element) {
        element = node(`IFC #${flatMesh.expressID}`, { ifc: { expressID: flatMesh.expressID } })
        elements.set(flatMesh.expressID, element)
      }
      for (let placedIndex = 0; placedIndex < flatMesh.geometries.size(); placedIndex++) {
        const placed = flatMesh.geometries.get(placedIndex)
        let geometryIndex = geometryIndices.get(placed.geometryExpressID)
        if (geometryIndex === undefined) {
          const geometry = api.GetGeometry(modelId, placed.geometryExpressID)
          try {
            const vertexData = api.GetVertexArray(geometry.GetVertexData(), geometry.GetVertexDataSize())
            const indices = api.GetIndexArray(geometry.GetIndexData(), geometry.GetIndexDataSize())
            if (vertexData.length === 0 || indices.length === 0) continue
            if (vertexData.length % 6 !== 0) throw new Error('Invalid IFC vertex layout.')
            const positions = new Float32Array(vertexData.length / 2)
            const normals = new Float32Array(vertexData.length / 2)
            for (let source = 0, target = 0; source < vertexData.length; source += 6, target += 3) {
              positions.set(vertexData.subarray(source, source + 3), target)
              normals.set(vertexData.subarray(source + 3, source + 6), target)
            }
            geometryIndex = geometries.length
            geometries.push({ positions, normals, indices })
            geometryIndices.set(placed.geometryExpressID, geometryIndex)
          } finally {
            geometry.delete()
          }
        }
        const meshIndex = meshes.length
        meshes.push({
          name: `Geometry ${placed.geometryExpressID}`,
          geometry: geometryIndex,
          colors: [[placed.color.x, placed.color.y, placed.color.z, placed.color.w]],
          // Includes unit scaling and web-ifc's Z-up -> Y-up conversion.
          matrix: [...placed.flatTransformation],
          userData: { ifc: { expressID: flatMesh.expressID, geometryExpressID: placed.geometryExpressID } },
        })
        element.meshes.push(meshIndex)
      }
      if (index % 25 === 0 || index + 1 === total) progress(0.1 + 0.6 * (index + 1) / Math.max(total, 1))
    })
    if (meshes.length === 0) throw new Error('No renderable IFC surfaces were found.')

    const populated = new Set()
    const populateElement = async (expressID) => {
      let element = elements.get(expressID)
      if (!element) {
        element = node(`IFC #${expressID}`)
        elements.set(expressID, element)
      }
      if (populated.has(expressID)) return element
      const attributes = api.GetLine(modelId, expressID, false)
      element.name = attributes.Name?.value || `${api.GetNameFromTypeCode(attributes.type)} #${expressID}`
      const propertySets = await api.properties.getPropertySets(modelId, expressID, true)
      const typeObjects = await api.properties.getTypeProperties(modelId, expressID, false)
      const typePropertySets = []
      for (const typeObject of typeObjects) {
        // HasPropertySets is optional on IfcTypeObject. The upstream convenience
        // helper assumes an array, so handle types without Psets explicitly.
        for (const reference of typeObject.HasPropertySets ?? []) typePropertySets.push(api.GetLine(modelId, reference.value, true))
      }
      element.userData.ifc = {
        expressID,
        globalId: attributes.GlobalId?.value ?? null,
        type: api.GetNameFromTypeCode(attributes.type),
        attributes: jsonIfc(attributes),
        propertySets: jsonIfc(propertySets),
        typeObjects: jsonIfc(typeObjects),
        typePropertySets: jsonIfc(typePropertySets),
      }
      populated.add(expressID)
      return element
    }
    const root = node(request.fileName)
    const units = []
    const unitAssignments = api.GetLineIDsWithType(modelId, WebIFC.IFCUNITASSIGNMENT)
    try {
      for (let i = 0; i < unitAssignments.size(); i++) units.push(jsonIfc(api.GetLine(modelId, unitAssignments.get(i), true)))
    } finally {
      unitAssignments.delete?.()
    }
    root.userData.ifc = {
      schema: api.GetModelSchema(modelId),
      representation: 'tessellated',
      unit: 'meter',
      sourceUnits: units,
      decoder: 'web-ifc@0.0.78',
      axes: 'Y-up; source IFC Z-up is mapped to (x, z, -y)',
      coordinationMatrix: [...api.GetCoordinationMatrix(modelId)],
      metadataScope: 'Element attributes, instance/type property sets and spatial containment; not the complete IFC document.',
    }
    const placedElements = new Set()
    const buildSpatial = async (source, depth = 0) => {
      if (depth > 200) throw new Error('IFC spatial hierarchy exceeds the supported depth.')
      if (placedElements.has(source.expressID)) return null
      placedElements.add(source.expressID)
      const target = await populateElement(source.expressID)
      for (const child of source.children ?? []) {
        const childNode = await buildSpatial(child, depth + 1)
        if (childNode) target.children.push(childNode)
      }
      return target
    }
    // Files without a project can still contain usable geometry.
    const projectIds = api.GetLineIDsWithType(modelId, WebIFC.IFCPROJECT)
    try {
      if (projectIds.size() > 0) {
        const spatial = await api.properties.getSpatialStructure(modelId)
        const spatialRoot = await buildSpatial(spatial)
        if (spatialRoot) root.children.push(spatialRoot)
        if (projectIds.size() > 1) warnings.push({ code: 'IFC_MULTIPLE_PROJECTS', message: 'Spatial containment was reconstructed for the first IFC project; remaining geometry is retained at the model root.' })
      }
    } finally {
      projectIds.delete?.()
    }
    let completed = 0
    for (const [expressID] of elements) {
      if (!placedElements.has(expressID)) root.children.push(await populateElement(expressID))
      if (++completed % 25 === 0) progress(0.7 + 0.25 * completed / elements.size)
    }
    return { root, meshes, geometries, warnings }
  } finally {
    if (modelId >= 0) api.CloseModel(modelId)
    if (api.wasmModule) api.Dispose()
  }
}

self.onmessage = async ({ data: request }) => {
  try {
    const scene = request.format === 'ifc' ? await decodeIfc(request) : await decodeOcct(request)
    progress(1)
    self.postMessage({ type: 'result', result: scene }, transferBuffers(scene))
  } catch (error) {
    self.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}
