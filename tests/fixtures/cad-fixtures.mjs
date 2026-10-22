import { Buffer } from 'node:buffer'

// Original synthetic models authored for this repository. No third-party model
// data or CAD runtime is required to reproduce these fixed byte sequences.
export const cadFixtureDefinitions = [
  {
    path: 'generated/cad/assembly.step',
    semantic:
      'Original AP203 assembly containing a named 2000 by 1000 by 500 mm faceted block translated by (1000, 2000, 3000) mm.',
  },
  {
    path: 'generated/cad/surface.iges',
    semantic:
      'Original IGES 5.3 polynomial B-spline surface spanning 2000 by 1000 mm in the XY plane.',
  },
  {
    path: 'generated/cad/wall.ifc',
    semantic:
      'Original IFC4 wall #42 with millimetre units, translated placement, fixed GUIDs, and Chinese string, length and boolean property values.',
  },
]

export const cadFixtureExpectations = {
  step: {
    boundsMetres: { min: [1, 2, 3], max: [3, 3, 3.5] },
    names: ['Fixture assembly', 'Metric block'],
  },
  iges: {
    boundsMetres: { min: [0, 0, 0], max: [2, 1, 0] },
  },
  ifc: {
    expressID: 42,
    globalId: '0AAAAAAAAAAAAAAAAAAAA1',
    name: '样本墙',
    sourceBoundsMetres: { min: [1, 2, 3], max: [3, 2.2, 4] },
    // web-ifc's placement matrix includes Z-up -> Y-up: (x, y, z) -> (x, z, -y).
    boundsMetres: { min: [1, 3, -2.2], max: [3, 4, -2] },
    propertySetName: 'Pset_Fixture',
    properties: { Label: '样本墙属性', Height: 1000, LoadBearing: true },
  },
}

function textBytes(value) {
  return Buffer.from(`${value.trim()}\n`, 'utf8')
}

function createStep() {
  const entities = []
  let nextId = 1
  const entity = (value) => {
    const id = nextId++
    entities.push(`#${id}=${value};`)
    return `#${id}`
  }
  const application = entity("APPLICATION_CONTEXT('configuration controlled 3d designs of mechanical parts and assemblies')")
  entity(`APPLICATION_PROTOCOL_DEFINITION('international standard','config_control_design',1994,${application})`)
  const productContext = entity(`PRODUCT_CONTEXT('',${application},'mechanical')`)
  const definitionContext = entity(`PRODUCT_DEFINITION_CONTEXT('part definition',${application},'design')`)
  const makeProduct = (name) => {
    const product = entity(`PRODUCT('${name}','${name}','',(${productContext}))`)
    const formation = entity(`PRODUCT_DEFINITION_FORMATION('','',${product})`)
    const definition = entity(`PRODUCT_DEFINITION('design','',${formation},${definitionContext})`)
    const shape = entity(`PRODUCT_DEFINITION_SHAPE('','',${definition})`)
    return { definition, shape }
  }
  const assembly = makeProduct('Fixture assembly')
  const part = makeProduct('Metric block')
  const lengthUnit = entity('(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.))')
  const angleUnit = entity('(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.))')
  const solidAngleUnit = entity('(NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT())')
  const uncertainty = entity(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-7),${lengthUnit},'distance_accuracy_value','fixture tolerance')`)
  const context = entity(`(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${uncertainty})) GLOBAL_UNIT_ASSIGNED_CONTEXT((${lengthUnit},${angleUnit},${solidAngleUnit})) REPRESENTATION_CONTEXT('',''))`)
  const point = (coordinates) => entity(`CARTESIAN_POINT('',(${coordinates.map((value) => `${value}.`).join(',')}))`)
  const direction = (coordinates) => entity(`DIRECTION('',(${coordinates.map((value) => `${value}.`).join(',')}))`)
  const origin = point([0, 0, 0])
  const z = direction([0, 0, 1])
  const x = direction([1, 0, 0])
  const originAxis = entity(`AXIS2_PLACEMENT_3D('',${origin},${z},${x})`)
  const translated = point([1000, 2000, 3000])
  const translatedAxis = entity(`AXIS2_PLACEMENT_3D('',${translated},${z},${x})`)
  const vertices = [
    [0, 0, 0], [2000, 0, 0], [2000, 1000, 0], [0, 1000, 0],
    [0, 0, 500], [2000, 0, 500], [2000, 1000, 500], [0, 1000, 500],
  ].map(point)
  const faceDefinitions = [
    { corners: [0, 3, 2, 1], normal: [0, 0, -1], tangent: [1, 0, 0] },
    { corners: [4, 5, 6, 7], normal: [0, 0, 1], tangent: [1, 0, 0] },
    { corners: [0, 1, 5, 4], normal: [0, -1, 0], tangent: [1, 0, 0] },
    { corners: [3, 7, 6, 2], normal: [0, 1, 0], tangent: [1, 0, 0] },
    { corners: [0, 4, 7, 3], normal: [-1, 0, 0], tangent: [0, 1, 0] },
    { corners: [1, 2, 6, 5], normal: [1, 0, 0], tangent: [0, 1, 0] },
  ]
  const faces = faceDefinitions.map(({ corners, normal, tangent }) => {
    const axis = entity(`AXIS2_PLACEMENT_3D('',${vertices[corners[0]]},${direction(normal)},${direction(tangent)})`)
    const plane = entity(`PLANE('',${axis})`)
    const loop = entity(`POLY_LOOP('',(${corners.map((index) => vertices[index]).join(',')}))`)
    const bound = entity(`FACE_OUTER_BOUND('',${loop},.T.)`)
    return entity(`FACE_SURFACE('',(${bound}),${plane},.T.)`)
  })
  const shell = entity(`CLOSED_SHELL('',(${faces.join(',')}))`)
  const brep = entity(`FACETED_BREP('Metric block solid',${shell})`)
  const partRepresentation = entity(`FACETED_BREP_SHAPE_REPRESENTATION('Metric block',(${brep},${originAxis}),${context})`)
  entity(`SHAPE_DEFINITION_REPRESENTATION(${part.shape},${partRepresentation})`)
  const assemblyRepresentation = entity(`SHAPE_REPRESENTATION('Fixture assembly',(${originAxis}),${context})`)
  entity(`SHAPE_DEFINITION_REPRESENTATION(${assembly.shape},${assemblyRepresentation})`)
  const occurrence = entity(`NEXT_ASSEMBLY_USAGE_OCCURRENCE('1','Translated block','',${assembly.definition},${part.definition},'block-1')`)
  const occurrenceShape = entity(`PRODUCT_DEFINITION_SHAPE('Placement','',${occurrence})`)
  const transform = entity(`ITEM_DEFINED_TRANSFORMATION('Translation','',${originAxis},${translatedAxis})`)
  const relationship = entity(`(REPRESENTATION_RELATIONSHIP('','',${partRepresentation},${assemblyRepresentation}) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(${transform}) SHAPE_REPRESENTATION_RELATIONSHIP())`)
  entity(`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(${relationship},${occurrenceShape})`)
  return textBytes(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Original deterministic editor fixture'),'2;1');
FILE_NAME('assembly.step','2026-10-22T00:00:00',('Editor fixtures'),('Editor fixtures'),'fixture-generator','fixture-generator','');
FILE_SCHEMA(('CONFIG_CONTROL_DESIGN'));
ENDSEC;
DATA;
${entities.join('\n')}
ENDSEC;
END-ISO-10303-21;`)
}

function createIges() {
  const lines = []
  const record = (data, section, sequence) => `${data.padEnd(72)}${section}${String(sequence).padStart(7)}`
  const sections = (text, section, width = 72) => {
    let count = 0
    for (let offset = 0; offset < text.length; offset += width) {
      const data = text.slice(offset, offset + width).padEnd(width)
      lines.push(record(section === 'P' ? `${data}${'1'.padStart(8)}` : data, section, ++count))
    }
    return count
  }
  sections('Original deterministic editor fixture: a polynomial rectangular surface.', 'S')
  const hollerith = (value) => `${value.length}H${value}`
  const global = [
    '1H,', '1H;', hollerith('Editor fixtures'), hollerith('surface.iges'),
    hollerith('Editor'), hollerith('Fixture generator'), '32', '38', '6', '308', '15',
    hollerith('Editor fixtures'), '1.0', '2', '2HMM', '1', '0.1',
    '15H20261022.000000', '1.0E-6', '2000.0', hollerith('Editor fixtures'),
    hollerith('Editor fixtures'), '11', '0', '15H20261022.000000',
  ].join(',') + ';'
  const globalCount = sections(global, 'G')
  const parameters = [
    128, 1, 1, 1, 1, 0, 0, 1, 0, 0,
    0, 0, 1, 1, 0, 0, 1, 1,
    1, 1, 1, 1,
    0, 0, 0, 2000, 0, 0, 0, 1000, 0, 2000, 1000, 0,
    0, 1, 0, 1,
  ].join(',') + ';'
  // Keep numeric tokens intact. A split numeric token can be accepted by OCCT
  // as two different values even though the enclosing IGES file still opens.
  const parameterLines = []
  let parameterLine = ''
  for (const token of parameters.match(/[^,;]+[,;]/gu) ?? []) {
    if (parameterLine.length + token.length > 64) {
      parameterLines.push(parameterLine)
      parameterLine = ''
    }
    parameterLine += token
  }
  if (parameterLine) parameterLines.push(parameterLine)
  const parameterCount = parameterLines.length
  const fields = (values) => values.map((value) => String(value).padStart(8)).join('')
  lines.push(record(fields([128, 1, 0, 0, 0, 0, 0, 0, '00000000']), 'D', 1))
  lines.push(record(fields([128, 0, 3, parameterCount, 0, 0, 0, 'SURFACE', 0]), 'D', 2))
  parameterLines.forEach((line, index) => lines.push(record(`${line.padEnd(64)}${'1'.padStart(8)}`, 'P', index + 1)))
  lines.push(record(`S${'1'.padStart(7)}G${String(globalCount).padStart(7)}D${'2'.padStart(7)}P${String(parameterCount).padStart(7)}`, 'T', 1))
  return Buffer.from(`${lines.join('\n')}\n`, 'ascii')
}

function stepString(value) {
  return `'${[...value].map((character) => {
    if (character.charCodeAt(0) < 128) return character.replaceAll("'", "''")
    return `\\X2\\${character.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase()}\\X0\\`
  }).join('')}'`
}

function createIfc() {
  return textBytes(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView_V1.2]'),'2;1');
FILE_NAME('wall.ifc','2026-10-22T00:00:00',('Editor fixtures'),('Editor fixtures'),'fixture-generator','fixture-generator','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPERSON($,$,'Fixture author',$,$,$,$,$);
#2=IFCORGANIZATION($,'Editor fixtures',$,$,$);
#3=IFCPERSONANDORGANIZATION(#1,#2,$);
#4=IFCAPPLICATION(#2,'1.0','Editor fixtures','EDITOR');
#5=IFCOWNERHISTORY(#3,#4,$,.ADDED.,$,$,$,0);
#6=IFCCARTESIANPOINT((0.,0.,0.));
#7=IFCDIRECTION((0.,0.,1.));
#8=IFCDIRECTION((1.,0.,0.));
#9=IFCAXIS2PLACEMENT3D(#6,#7,#8);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-6,#9,$);
#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#12=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#13=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#14=IFCUNITASSIGNMENT((#11,#12,#13));
#15=IFCPROJECT('0AAAAAAAAAAAAAAAAAAAA2',#5,'Fixture project',$,$,$,$,(#10),#14);
#16=IFCSITE('0AAAAAAAAAAAAAAAAAAAA3',#5,'Fixture site',$,$,#19,$,$,.ELEMENT.,$,$,$,$,$);
#17=IFCBUILDING('0AAAAAAAAAAAAAAAAAAAA4',#5,'Fixture building',$,$,#19,$,$,.ELEMENT.,$,$,$);
#18=IFCBUILDINGSTOREY('0AAAAAAAAAAAAAAAAAAAA5',#5,'Fixture storey',$,$,#19,$,$,.ELEMENT.,0.);
#19=IFCLOCALPLACEMENT($,#9);
#20=IFCCARTESIANPOINT((1000.,2000.,3000.));
#21=IFCAXIS2PLACEMENT3D(#20,#7,#8);
#22=IFCLOCALPLACEMENT(#19,#21);
#23=IFCRELAGGREGATES('0AAAAAAAAAAAAAAAAAAAA6',#5,$,$,#15,(#16));
#24=IFCRELAGGREGATES('0AAAAAAAAAAAAAAAAAAAA7',#5,$,$,#16,(#17));
#25=IFCRELAGGREGATES('0AAAAAAAAAAAAAAAAAAAA8',#5,$,$,#17,(#18));
#30=IFCCARTESIANPOINT((1000.,100.));
#31=IFCAXIS2PLACEMENT2D(#30,$);
#32=IFCRECTANGLEPROFILEDEF(.AREA.,'Wall section',#31,2000.,200.);
#33=IFCEXTRUDEDAREASOLID(#32,#9,#7,1000.);
#34=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#33));
#35=IFCPRODUCTDEFINITIONSHAPE($,$,(#34));
#42=IFCWALL('0AAAAAAAAAAAAAAAAAAAA1',#5,${stepString('样本墙')},'Original deterministic wall',$,#22,#35,'W-001',.NOTDEFINED.);
#43=IFCRELCONTAINEDINSPATIALSTRUCTURE('0AAAAAAAAAAAAAAAAAAAA9',#5,$,$,(#42),#18);
#50=IFCPROPERTYSINGLEVALUE('Label',$,IFCLABEL(${stepString('样本墙属性')}),$);
#51=IFCPROPERTYSINGLEVALUE('Height',$,IFCLENGTHMEASURE(1000.),#11);
#52=IFCPROPERTYSINGLEVALUE('LoadBearing',$,IFCBOOLEAN(.T.),$);
#53=IFCPROPERTYSET('0AAAAAAAAAAAAAAAAAAAAB',#5,'Pset_Fixture',$,(#50,#51,#52));
#54=IFCRELDEFINESBYPROPERTIES('0AAAAAAAAAAAAAAAAAAAAC',#5,$,$,(#42),#53);
ENDSEC;
END-ISO-10303-21;`)
}

export function createCadFixtures() {
  return new Map([
    ['generated/cad/assembly.step', createStep()],
    ['generated/cad/surface.iges', createIges()],
    ['generated/cad/wall.ifc', createIfc()],
  ])
}
