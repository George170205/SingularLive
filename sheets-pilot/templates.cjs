const { overlays, pilot, qaTarget } = require('../OVERLAY_FIELD_MAPPING.json');

const field = (key, label, format = 'line') => ({ key, label, format });
const fields = (...entries) => entries.map(entry => field(...entry));
const indexed = (count, makeRow) => Array.from({ length: count }, (_, i) => makeRow(i + 1));
const table = (count, columns) => ({
  headers: columns.map(([, label]) => label),
  rows: indexed(count, () => columns.map(([key, label]) => field(key, label, 'multiline')))
});
const records = (headers, rows) => ({ headers, rows });
const stats = [['G', 'Ganados'], ['P', 'Perdidos'], ['PCT', 'Porcentaje'], ['JV', 'Juegos de ventaja']];
const veterans = table(10, [['Jugadores 1', 'Jugador'], ['Equipos', 'Equipo'], ['Edad', 'Edad']]);
const twoColumns = table(10, [['Nombres', 'Nombre'], ['Valores', 'Valor']]);

const layouts = {
  overlay_1: [
    records(['Equipo', 'Nota inferior', 'Jugador | Liga'], [fields(['Equipo', 'Equipo'], ['Line Inferior', 'Nota inferior'],
      ['Titulo', 'Jugador y liga'])]),
    table(10, [['Information_Right_Multiline', 'Estadística'], ['Valores_Multilinea', 'Valor']])
  ],
  overlay_2: [table(10, [['Information_Right_Multiline', 'Equipo'], ...stats, ['PTS', 'Puntos']])],
  overlay_3: [
    table(10, [['Jugadores 1', 'Jugador izquierdo'], ['Hits 1', 'Hits izquierdo']]),
    table(10, [['Jugadores 2', 'Jugador derecho'], ['Hits 2', 'Hits derecho']])
  ],
  overlay_4: [records(['Jugador', 'Información'], indexed(4, i =>
    fields(['Jugador ' + i, 'Jugador ' + i], ['Informacion ' + i, 'Información ' + i, 'multiline'])))],
  overlay_5: [records(['Equipo', 'Estadísticas'], indexed(4, i =>
    fields(['Equipo ' + i, 'Equipo ' + i, 'multiline'], ['stats ' + i, 'Estadísticas ' + i, 'multiline'])))],
  overlay_6: [table(8, [['Equipos', 'Equipo'], ...stats])],
  overlay_7: [records(['Visitante', 'Carreras visitante', 'Local', 'Carreras local', 'Separador'],
    indexed(4, i => fields(['E' + (2 * i - 1), 'Visitante ' + i], ['M' + (2 * i - 1), 'Carreras visitante ' + i, 'score'],
      ['E' + 2 * i, 'Local ' + i], ['M' + 2 * i, 'Carreras local ' + i, 'score'],
      [i === 1 ? 'VS1' : 'VS ' + i, 'Separador ' + i])))],
  overlay_9: [
    records(['Fecha'], [fields(['Fecha', 'Fecha'])]),
    records(['Enfrentamiento', 'Hora'], indexed(5, i => fields(
      ['Enfrentamiento' + i, 'Enfrentamiento ' + i, 'multiline'], ['Hora' + i, 'Hora ' + i, 'multiline'])))
  ],
  overlay_10: [records(['Nombre', 'Descripción'], indexed(3, i =>
    fields(['Nombre ' + i, 'Nombre ' + i], [(i === 3 ? 'Description ' : 'Descripcion ') + i, 'Descripción ' + i, 'multiline'])))],
  overlay_11: [twoColumns],
  overlay_12: [records(['Encabezado de nombres', 'Encabezado de valores'], [
    fields(['Nombre', 'Encabezado de nombres'], ['Año', 'Encabezado de valores'])
  ]), twoColumns],
  overlay_13: [veterans],
  overlay_14: [table(10, [['Año', 'Año'], ['Jugadores 1', 'Jugador'], ['Posiciones', 'Posición'], ['Equipo', 'Equipo']])],
  overlay_15: [veterans],
  overlay_16: [table(10, [['DATOS 1', 'Dato 1'], ['DATOS 2', 'Dato 2'], ['Equipos', 'Equipo'], ['Edad', 'Edad']])],
  lower_third: [records(['Línea 1', 'Línea 2'], [fields(['1_LINE', 'Línea 1'], ['2_LINE', 'Línea 2'])])],
  lower_third_medio: [records(['Nombre izquierdo', 'Cargo izquierdo', 'Nombre derecho', 'Cargo derecho'], [
    fields(['NAME IZQ', 'Nombre izquierdo'], ['CARGO IZQ', 'Cargo izquierdo'],
      ['NAME DER', 'Nombre derecho'], ['CARGO DER', 'Cargo derecho'])
  ])]
};

function makeTemplate(entry) {
  const layout = layouts[entry.key];
  const knownFields = new Map(entry.fields.filter(node => node.kind === 'text' ||
    (entry.key === 'overlay_1' && node.key === 'Titulo' && node.kind === 'styledText')).map(node => [node.key, node]));
  const mapped = new Map();
  let row = 3;
  for (const section of layout) {
    for (const cells of section.rows) {
      for (const [column, spec] of cells.entries()) {
        if (!knownFields.has(spec.key)) throw new Error('Campo ajeno al catálogo: ' + entry.key + ' / ' + spec.key);
        const address = String.fromCharCode(65 + column) + row;
        const format = spec.format === 'line' && !['Titulo', 'Line Inferior'].includes(spec.key) ? 'multiline' : spec.format;
        const value = mapped.get(spec.key) || { ...spec, format, maxLength: spec.format === 'score' ? 3 : 240, cells: [] };
        value.cells.push(address);
        mapped.set(spec.key, value);
      }
      row++;
    }
    row += 2;
  }
  if (entry.key === 'overlay_1' && entry.fields.some(f => f.key === 'Img_Roel_Ramirez' && f.kind === 'image')) {
    mapped.set('Img_Roel_Ramirez', { key: 'Img_Roel_Ramirez', label: 'Foto del jugador',
      format: 'portrait', maxLength: 512, cells: ['F9'] });
  }
  return { overlayKey: entry.key, sheetName: entry.name, subId: entry.referenceSubCompositionId,
    sections: layout.map(({ headers, rows }) => ({ headers, rowCount: rows.length })), fields: [...mapped.values()] };
}

const imageSlots = {
  overlay_2: [['Img_Roel_Ramirez', 'Imagen principal']],
  overlay_3: [['Img_Roel_Ramirez', 'Foto del líder izquierdo']],
  overlay_4: [['Img_Roel_Ramirez', 'Imagen principal']],
  overlay_5: [['IMG VS', 'Zona Norte'], ['IMG VS2', 'Zona Sur'], ['central', 'Imagen central']],
  overlay_6: [['Img_Central', 'Imagen central'], ...indexed(8, i => [i === 1 ? 'Img 1' : 'img ' + i, 'Logo fila ' + i])],
  overlay_7: [['Img_Central', 'Imagen central'], ...indexed(8, i => ['img' + i, 'Juego ' + Math.ceil(i / 2) + (i % 2 ? ' · visitante' : ' · local')])],
  overlay_8: [['ImgEquipo 1', 'Logo visitante'], ['ImgEquipo 2', 'Logo local'], ['Img_Central', 'Imagen central']],
  overlay_9: [['Img_Roel_Ramirez', 'Imagen principal'], ...indexed(10, i => ['img' + i, 'Juego ' + Math.ceil(i / 2) + (i % 2 ? ' · visitante' : ' · local')])],
  overlay_10: [['Image 1', 'Foto 1'], ['Imagen2', 'Foto 2'], ['Imagen 3', 'Foto 3']],
  overlay_11: [['Img', 'Foto del líder']],
  overlay_12: [['Img_Roel_Ramirez', 'Foto del líder']],
  overlay_13: [['Img_Roel_Ramirez', 'Imagen principal']],
  overlay_14: [['Img_Roel_Ramirez', 'Foto del premiado más reciente']],
  overlay_15: [['Img_Roel_Ramirez', 'Foto del primer veterano']],
  overlay_16: [['Img_Roel_Ramirez', 'Foto del primer jugador']]
};

function withImages(template) {
  const keys = new Set(overlays.find(entry => entry.key === template.overlayKey)?.fields
    .filter(field => field.kind === 'image').map(field => field.key));
  const images = (imageSlots[template.overlayKey] || []).map(([key, label], index) => {
    if (!keys.has(key)) throw new Error('Imagen ajena al catálogo: ' + key);
    return { key, label, format: 'portrait', maxLength: 512,
      cells: ['L' + (3 + index)], automatic: 'K' + (3 + index) };
  });
  // Estos nodos pertenecen exclusivamente a la composición de pruebas.
  const crests = template.overlayKey === 'overlay_5' ? indexed(4, i => ({
    key: 'Escudo_Equipo_' + i, label: 'Escudo equipo ' + i, format: 'portrait',
    maxLength: 512, cells: ['C' + (i + 2)], playoffCrest: true
  })) : [];
  return images.length ? { ...template, fields: [...template.fields, ...images, ...crests] } : template;
}

const templates = [pilot, ...overlays.filter(entry => layouts[entry.key]).map(makeTemplate)].map(withImages);
module.exports = { templates, qaTarget };
