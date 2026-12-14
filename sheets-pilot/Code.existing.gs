const BSF = {"pilot":{"overlayKey":"overlay_8","sheetName":"Resultados","fields":[{"key":"Equipo 1","cell":"B3"},{"key":"Marcador1","cell":"C3"},{"key":"Description izquierda","cell":"D3"},{"key":"Equipo 2","cell":"B4"},{"key":"Marcador2","cell":"C4"},{"key":"Descipcion derecha","cell":"D4"},{"key":"PG-PD","cell":"B7"},{"key":"jugadores","cell":"C7"},{"key":"estadio","cell":"B10"}]}};

function onOpen() {
  SpreadsheetApp.getUi().createMenu('TOROS SINGULAR')
    .addItem('Verificar conexión', 'verificarConexion')
    .addItem('Consultar plantillas', 'consultarPlantillas')
    .addItem('Preparar capturas QA', 'prepararCapturasBSF')
    .addItem('Preparar fotos y logos QA', 'prepararImagenesBSF')
    .addItem('Cargar datos deportivos', 'cargarDatosDeportivosBSF')
    .addItem('Validar datos', 'validarCaptura')
    .addItem('Actualizar Singular', 'actualizarSingular')
    .addItem('Consultar estado', 'consultarEstado')
    .addItem('Consultar historial', 'consultarHistorial')
    .addToUi();
}

function mostrarIdentidadBSF() {
  const token = ScriptApp.getIdentityToken();
  if (!token) throw new Error('Autoriza la identidad de Google para continuar.');
  const claims = token.split('.')[1];
  const decoded = Utilities.newBlob(Utilities.base64DecodeWebSafe(claims)).getDataAsString('UTF-8');
  const { aud, sub } = JSON.parse(decoded);
  SpreadsheetApp.getUi().alert('Datos de instalación', 'aud: ' + aud + '\nsub: ' + sub,
    SpreadsheetApp.getUi().ButtonSet.OK);
}

function requestBSF(path, body) {
  const origin = (PropertiesService.getScriptProperties().getProperty('BSF_PILOT_ORIGIN') || '').trim();
  if (!/^https:\/\/[a-z0-9.-]+$/i.test(origin)) throw new Error('Falta el origen HTTPS del piloto.');
  const token = ScriptApp.getIdentityToken();
  if (!token) throw new Error('Autoriza la identidad de Google para continuar.');
  const options = {
    method: body ? 'post' : 'get',
    headers: { Authorization: 'Bearer ' + token, 'X-BSF-Document': SpreadsheetApp.getActive().getId() },
    followRedirects: false, muteHttpExceptions: true
  };
  if (body) {
    options.contentType = 'application/json';
    options.payload = JSON.stringify(body);
  }
  let response;
  try {
    response = UrlFetchApp.fetch(origin + '/api/bsf/sheets/' + path, options);
  } catch {
    throw new Error('No se pudo contactar al piloto. Consulta el historial antes de reintentar.');
  }
  let data;
  try { data = JSON.parse(response.getContentText()); } catch {
    throw new Error('El piloto devolvió una respuesta inesperada.');
  }
  if (response.getResponseCode() !== 200) throw new Error(data.message || 'La solicitud fue rechazada.');
  return data;
}

function capturaBSF(sheet, template) {
  const grid = sheet.getRange('A1:L' + (template.sections
    ? Math.max(13, template.sections.reduce((last, section) => last + section.rowCount + 2, 2)) : 13));
  const values = grid.getValues();
  const formulas = grid.getFormulas();
  const result = Object.fromEntries(template.fields.map(field => {
    if (field.automatic && (values[1][9] !== 'Fotos y logos QA' ||
        values[Number(field.automatic.slice(1)) - 1][9] !== field.label)) return [field.key, ''];
    const cells = field.cells || [field.cell];
    const items = cells.map(cell => {
      const row = Number(cell.slice(1)) - 1;
      const column = cell.charCodeAt(0) - 65;
      if (field.playoffCrest) {
        const formula = formulas[row][column];
        if (!formula && values[row][column] === '') return '';
        const match = formula.match(/^=IMAGE\("([^"]+)",1\)$/i) ||
          formula.match(/^=HYPERLINK\("([^"]+)","Ver escudo"\)$/i);
        if (!match) throw new Error('Vuelve a cargar el escudo automático en ' + cell + '.');
        return match[1];
      }
      if (formulas[row][column]) throw new Error('Usa un valor literal en ' + cell + '.');
      if (field.format === 'portrait' && !String(values[row][column]).trim()) {
        const automatic = field.automatic || 'F8';
        const autoRow = Number(automatic.slice(1)) - 1;
        const autoColumn = automatic.charCodeAt(0) - 65;
        if (formulas[autoRow][autoColumn]) throw new Error('La foto automática debe ser un enlace.');
        return values[autoRow][autoColumn];
      }
      const value = values[row][column];
      if (typeof value !== 'string' && typeof value !== 'number') throw new Error('Revisa el dato en ' + cell + '.');
      if (cells.length > 1 && /[\r\n]/.test(String(value))) {
        throw new Error('En esta tabla usa una fila por registro. Deja una fila vacía para separar registros. Celda ' + cell + '.');
      }
      return value;
    });
    if (cells.length > 1) {
      while (items[items.length - 1] === '') items.pop();
    }
    return [field.key, cells.length > 1 ? items.join('\n') : items[0]];
  }));
  return { overlay: template.overlayKey, values: result };
}

function plantillaActivaBSF(sheet) {
  const route = sheet.getName() === 'Playoffs de ocho equipos' ? 'plantillas?verificar=1' : 'plantillas';
  const template = requestBSF(route).templates.find(item => item.sheetName === sheet.getName());
  if (!template) throw new Error('Abre una pestaña de captura QA.');
  return template;
}

function textoResumenBSF(value) {
  if (value === '') return '(vacío)';
  return String(value).replace(/<[^>]*>/g, '').replace(/&amp;/g, '&');
}

function resumenBSF(preview) {
  return preview.changes.length ? preview.changes.map(change =>
    change.label + '\nAntes: ' + textoResumenBSF(change.before) + '\nDespués: ' + textoResumenBSF(change.after)).join('\n\n') : 'Sin cambios.';
}

function estadoBSF(status, message) {
  const sheet = SpreadsheetApp.getActive().getSheetByName('Estado');
  if (!sheet) return;
  const now = new Date();
  sheet.getRange('A3:C3').setValues([[status, message, now]]);
  if (status === 'enviado') sheet.getRange('D3').setValue(now);
}

function onEdit(event) {
  const sheet = event.range.getSheet();
  if (sheet.getName() !== BSF.pilot.sheetName && !sheet.getDeveloperMetadata().some(item => item.getKey() === 'BSF_QA_OVERLAY')) return;
  estadoBSF('borrador', 'Captura editada.');
}

function accionBSF(action) {
  const ui = SpreadsheetApp.getUi();
  try { action(ui); } catch (error) {
    estadoBSF('error', error.message);
    ui.alert(error.message);
  }
}

function verificarConexion() {
  accionBSF(ui => {
    const data = requestBSF('estado');
    ui.alert('Copia de prueba verificada · ' + data.overlay);
  });
}

function consultarPlantillas() {
  accionBSF(ui => ui.alert(requestBSF('plantillas?verificar=1').templates.map(t =>
    t.sheetName + (t.available === false ? ' · pendiente' : ' · ' + t.fields.length + ' campos')).join('\n')));
}

function prepararImagenesBSF() {
  accionBSF(ui => {
    const templates = requestBSF('plantillas?verificar=1').templates;
    const book = SpreadsheetApp.getActive();
    const ready = [];
    const skipped = [];
    for (const template of templates) {
      const sheet = book.getSheetByName(template.sheetName);
      const photos = template.fields.filter(field => field.format === 'portrait' && field.automatic);
      if (!sheet || !photos.length) continue;
      const panel = sheet.getRange('J2:M13');
      if (panel.getDisplayValues().flat().some(Boolean)) {
        if (sheet.getRange('J2').getValue() !== 'Fotos y logos QA') skipped.push(template.sheetName);
        else ready.push(template.sheetName + ' · ' + photos.length);
        continue;
      }
      sheet.setColumnWidth(10, 175).setColumnWidth(11, 175).setColumnWidth(12, 250).setColumnWidth(13, 145);
      sheet.getRange('J2:M2').setValues([['Fotos y logos QA', 'Desde la API', 'Enlace de Drive', 'Vista previa']])
        .setBackground('#1e3a50').setFontColor('#ffffff').setFontWeight('bold');
      for (const photo of photos) {
        const row = Number(photo.automatic.slice(1));
        sheet.getRange('J' + row).setValue(photo.label).setBackground('#eef1f4');
        sheet.getRange('K' + row + ':L' + row).setNumberFormat('@').setWrapStrategy(SpreadsheetApp.WrapStrategy.CLIP);
        sheet.getRange('L' + row).setBackground('#dceefc')
          .setNote('Pega un enlace de Drive accesible sin iniciar sesión. Deja la celda vacía para usar la API.');
        const link = 'TRIM(IF(L' + row + '="",K' + row + ',L' + row + '))';
        const official = '^https://(img[.]mlbstatic[.]com/mlb-photos/image/upload/w_426,q_auto:best/v1/people/([0-9]+|generic)/headshot/(milb|67)/current[.]png|midfield[.]mlbstatic[.]com/v1/team/[1-9][0-9]{0,9}/spots/256)$';
        const drive = '^https://drive[.]google[.]com/(file/d/|thumbnail[?]|open[?]|uc[?])';
        const direct = '"https://lh3.googleusercontent.com/d/"&REGEXEXTRACT(link,"(?:/file/d/|[?&]id=)([a-zA-Z0-9_-]{10,100})")&"=w1920"';
        sheet.getRange('M' + row).setFormula('=IFERROR(LET(link,' + link +
          ',IF(link="","",IF(REGEXMATCH(link,"' + official + '"),IMAGE(link,1),IF(REGEXMATCH(link,"' +
          drive + '"),IMAGE(' + direct + ',1),"Revisa el enlace")))),"Revisa la imagen")');
      }
      ready.push(template.sheetName + ' · ' + photos.length);
    }
    ui.alert('Fotos y logos QA', ready.join('\n') + (skipped.length ? '\nEspacio ocupado: ' + skipped.join(', ') : ''),
      ui.ButtonSet.OK);
  });
}

function cargarDatosDeportivosBSF() {
  accionBSF(ui => {
    const sheet = SpreadsheetApp.getActiveSheet();
    const template = plantillaActivaBSF(sheet);
    const sizes = { overlay_1: [[3, 1, 1], [6, 10, 2]], overlay_2: [[3, 10, 6]],
      overlay_3: [[3, 10, 2], [15, 10, 2]], overlay_4: [[3, 4, 2]], overlay_5: [[3, 4, 2]],
      overlay_6: [[3, 8, 5]], overlay_7: [[3, 4, 5]], overlay_8: [[3, 2, 3, 2], [7, 1, 2, 2], [10, 1, 1, 2]],
      overlay_9: [[3, 1, 1], [6, 5, 2]], overlay_10: [[3, 3, 2]], overlay_11: [[3, 10, 2]], overlay_12: [[6, 10, 2]],
      overlay_13: [[3, 10, 3]], overlay_14: [[3, 10, 4]], overlay_15: [[3, 10, 3]],
      overlay_16: [[3, 10, 2], [3, 10, 1, 4]] };
    const overlay = template.overlayKey;
    const expected = sizes[overlay];
    if (!expected) {
      ui.alert('Esta captura es manual. Escribe los textos directamente en la pestaña.');
      return;
    }
    const panelColumn = [0, 6, 9, 5, 5, 5, 8, 8, 7, 5, 5, 5, 5, 6, 7, 6, 7][Number(overlay.slice(8))];
    const panel = sheet.getRange(3, panelColumn, 5, 1);
    const readFilters = () => panel.getValues().flat().map(value => value instanceof Date
      ? Utilities.formatDate(value, SpreadsheetApp.getActive().getSpreadsheetTimeZone(), 'yyyy-MM-dd')
      : String(value).trim());
    const filters = readFilters();
    const [league, period, option, player, selection] = filters;
    const isPlayer = overlay === 'overlay_1';
    const isGame = overlay === 'overlay_8';
    const isDaily = ['overlay_7', 'overlay_8', 'overlay_9'].includes(overlay);
    const today = Utilities.formatDate(new Date(), 'America/Tijuana', 'yyyy-MM-dd');
    const yesterday = new Date(today + 'T12:00:00Z');
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    const defaultDate = overlay === 'overlay_9' ? today : yesterday.toISOString().slice(0, 10);
    const query = { overlay, league, period: period || (isDaily ? defaultDate : today.slice(0, 4)) };
    if (!league) throw new Error('Selecciona la liga en el panel de la derecha.');
    if (isPlayer || overlay === 'overlay_4') {
      query.group = { Bateo: 'hitting', Pitcheo: 'pitching' }[option];
      if (!query.group) throw new Error('Elige Bateo o Pitcheo.');
    }
    if (isPlayer) {
      if (!player) throw new Error('Escribe el nombre del jugador en F6 y vuelve a cargar.');
      query.player = player;
    }
    if (overlay === 'overlay_3') query.otherLeague = option;
    if (['overlay_10', 'overlay_14'].includes(overlay)) query.award = option.split(' ')[0];
    if (['overlay_11', 'overlay_12'].includes(overlay)) query.category = option.split(' ')[0];
    const checkFilters = () => {
      if (JSON.stringify(filters) !== JSON.stringify(readFilters())) {
        throw new Error('Los filtros cambiaron. Vuelve a cargar la consulta.');
      }
    };
    let result = requestBSF('cargar-datos', query);
    const origin = result.source + ' · ' + result.league + ' · ' + result.period;
    let playerTitle;
    if (isGame || isPlayer) {
      const matches = (isPlayer ? result.players : result.games) || [];
      const picker = panel.getCell(5, 1);
      checkFilters();
      if (!matches.length) {
        picker.clearContent().clearDataValidations();
        ui.alert((isPlayer ? 'Sin jugadores' : 'Sin partidos') + ' para ' + origin + '. La captura se conserva.');
        return;
      }
      const labels = matches.map(item => {
        if (isPlayer) return item.name + (item.position ? ' · ' + item.position : '') + ' · ' + item.id;
        const score = item.score.every(v => v != null) ? ' ' + item.score.join('–') : '';
        return item.away + ' vs ' + item.home + score + ' · ' + (item.time || item.status || '') + ' · ' + item.gamePk;
      });
      const index = matches.length === 1 ? 0 : labels.indexOf(selection);
      if (index < 0) {
        picker.clearContent().setDataValidation(SpreadsheetApp.newDataValidation()
          .requireValueInList(labels, true).setAllowInvalid(false).build());
        sheet.setActiveRange(picker);
        ui.alert('Elige ' + (isPlayer ? 'un jugador' : 'un partido') + ' en ' + picker.getA1Notation() +
          ' y vuelve a pulsar Cargar datos deportivos.');
        return;
      }
      const selected = matches[index];
      if (isPlayer) {
        query.personId = selected.id;
        const leagues = { LMP: 'LIGA MEXICANA DEL PACÍFICO', LMB: 'LIGA MEXICANA DE BEISBOL',
          LIDOM: 'LIGA DOMINICANA', LVBP: 'LIGA VENEZOLANA DE BEISBOL PROFESIONAL',
          LBPRC: 'LIGA DE BÉISBOL PROFESIONAL ROBERTO CLEMENTE', MLB: 'MAJOR LEAGUE BASEBALL' };
        playerTitle = selected.name + ' | ' + leagues[league];
      } else {
        query.gamePk = selected.gamePk;
      }
      result = requestBSF('cargar-datos', query);
      checkFilters();
      picker.clearDataValidations().setValue(labels[index]).setDataValidation(SpreadsheetApp.newDataValidation()
        .requireValueInList(labels, true).setAllowInvalid(false).build());
      filters[4] = labels[index];
    }
    if (!result.loaded) {
      ui.alert((result.reason || 'Sin datos para ' + origin + '.') + ' La captura se conserva.');
      return;
    }
    if (result.overlay !== template.overlayKey || !Array.isArray(result.blocks) || result.blocks.length !== expected.length) {
      throw new Error('La API devolvió un formato de captura inesperado.');
    }
    const changes = result.blocks.map((block, i) => {
      const [row, height, width, column = 1] = expected[i];
      if (block.row !== row || (block.column || 1) !== column ||
          !Array.isArray(block.rows) || block.rows.length !== height ||
          block.rows.some(record => !Array.isArray(record) || record.length !== width ||
            record.some(value => typeof value === 'string' ? value.startsWith('=') : !Number.isInteger(value)))) {
        throw new Error('La API devolvió valores fuera del rango de captura.');
      }
      const range = sheet.getRange(row, column, height, width);
      return { range, current: range.getValues(), formulas: range.getFormulas(), proposed: block.rows };
    });
    if (isPlayer) {
      if (!template.fields.some(field => field.key === 'Titulo')) throw new Error('Falta el título en el catálogo QA.');
      if (!result.photo?.url || !result.photo.url.startsWith('https://img.mlbstatic.com/mlb-photos/')) {
        throw new Error('Falta el retrato de la ficha. Reintenta la carga.');
      }
      const photo = sheet.getRange('F8');
      changes.push({ range: photo, current: photo.getValues(), formulas: photo.getFormulas(), proposed: [[result.photo.url]] });
      const range = sheet.getRange('C3');
      changes.push({ range, current: range.getValues(), formulas: range.getFormulas(), proposed: [[playerTitle]] });
    }
    let importedImages = 0;
    if (sheet.getRange('J2').getValue() === 'Fotos y logos QA') {
      for (const field of template.fields.filter(item => item.automatic)) {
        if (!Object.prototype.hasOwnProperty.call(result.images || {}, field.key)) continue;
        const row = Number(field.automatic.slice(1));
        if (sheet.getRange(row, 10).getValue() !== field.label) continue;
        const value = result.images[field.key];
        if (value !== '' && !/^https:\/\/(img|midfield)[.]mlbstatic[.]com\//.test(value)) continue;
        const range = sheet.getRange(field.automatic);
        changes.push({ range, current: range.getValues(), formulas: range.getFormulas(), proposed: [[value]] });
        if (value) importedImages++;
      }
    }
    if (overlay === 'overlay_5') {
      const logoPattern = /^https:\/\/midfield\.mlbstatic\.com\/v1\/team\/[1-9]\d{0,9}\/spots\/256$/;
      const svgPattern = /^https:\/\/www[.]mlbstatic[.]com\/team-logos\/[1-9]\d{0,9}[.]svg$/;
      const logos = result.teamLogos;
      if (!Array.isArray(logos) || logos.length !== 4 ||
          logos.some(url => url !== '' && (typeof url !== 'string' || !(logoPattern.test(url) || svgPattern.test(url))))) {
        throw new Error('La API devolvió escudos fuera del formato esperado.');
      }
      const range = sheet.getRange('C3:C6');
      if (sheet.getRange('C2').getValue() === 'Escudo · API') {
        const previews = logos.map(url => {
          if (!url) return [''];
          return svgPattern.test(url) ? ['=HYPERLINK("' + url + '","Ver escudo")'] : ['=IMAGE("' + url + '",1)'];
        });
        changes.push({ range, current: range.getValues(), formulas: range.getFormulas(), proposed: previews });
        importedImages += logos.filter(Boolean).length;
      }
    }
    const count = result.game
      ? result.game.away + ' ' + result.game.score.join('–') + ' ' + result.game.home
      : result.loaded + ' de ' + result.total + ' filas';
    const details = origin + '\n' + count + (result.summary ? '\n' + result.summary : '') +
      (isPlayer ? '\n' + result.photo.label : '') +
      (importedImages ? '\nImágenes oficiales cargadas: ' + importedImages : '') +
      (isPlayer && sheet.getRange('F9').getDisplayValue().trim()
        ? '\nSe usará la foto de F9. Vacía F9 para usar la foto automática del jugador.' : '') +
      (result.missingPoints ? '\nLa API no reportó puntos para todas las filas.' : '') +
      (result.missing?.length ? '\nSin datos de esta API: ' + result.missing.join(', ') + '.' : '') +
      (template.overlayKey === 'overlay_6' ? '\nLos logos del Standing permanecen fijos en Singular.' : '');
    if (changes.some(change => change.current.some(row => row.some(value => value !== '')) ||
        change.formulas.some(row => row.some(Boolean)))) {
      const confirm = ui.alert('Reemplazar captura · ' + template.sheetName,
        details + '\nSe reemplazarán las filas de esta captura. Puedes revisar los datos antes de enviarlos a Singular.',
        ui.ButtonSet.YES_NO);
      if (confirm !== ui.Button.YES) return;
    }
    const lock = LockService.getDocumentLock();
    lock.waitLock(5000);
    try {
      checkFilters();
      if (changes.some(change => JSON.stringify(change.current) !== JSON.stringify(change.range.getValues()) ||
          JSON.stringify(change.formulas) !== JSON.stringify(change.range.getFormulas()))) {
        throw new Error('La captura cambió mientras se cargaban los datos. Vuelve a iniciar la carga.');
      }
      for (const change of changes) change.range.setValues(change.proposed);
      estadoBSF('borrador', origin + ' · ' + count + ' cargados para revisión.');
      SpreadsheetApp.flush();
    } finally {
      lock.releaseLock();
    }
    ui.alert('Datos cargados · ' + template.sheetName,
      details + '\nRevisa la captura. Para publicar en QA usa Actualizar Singular.', ui.ButtonSet.OK);
  });
}

function prepararCapturasBSF() {
  accionBSF(ui => {
    const templates = requestBSF('plantillas?verificar=1').templates.filter(t => t.available && t.sections);
    if (!templates.length) throw new Error('El backend de QA todavía no ofrece capturas adicionales.');
    const book = SpreadsheetApp.getActive();
    const created = [];
    for (const template of templates) {
      let sheet = book.getSheetByName(template.sheetName);
      if (sheet) {
        const metadata = sheet.getDeveloperMetadata();
        if (!metadata.some(item => item.getKey() === 'BSF_QA_OVERLAY' && item.getValue() === template.overlayKey) ||
            metadata.some(item => item.getKey() === 'BSF_QA_READY')) continue;
      } else {
        sheet = book.insertSheet(template.sheetName);
        sheet.addDeveloperMetadata('BSF_QA_OVERLAY', template.overlayKey);
      }
      sheet.setFrozenRows(2);
      sheet.setHiddenGridlines(true);
      const width = Math.max(...template.sections.map(s => s.headers.length));
      sheet.setColumnWidths(1, width, 161);
      const height = 2 + template.sections.reduce((sum, s) => sum + s.rowCount + 2, 0);
      const grid = sheet.getRange(1, 1, height, width);
      grid.setWrap(true).setVerticalAlignment('middle');
      sheet.getRange(1, 1, 1, width).merge().setValue(template.sheetName + ' · QA')
        .setFontSize(15).setFontWeight('bold').setFontColor('#172e43');
      sheet.setRowHeight(1, 34);
      let row = 2;
      for (const section of template.sections) {
        sheet.getRange(row, 1, 1, section.headers.length).setValues([section.headers])
          .setBackground('#1e3a50').setFontColor('#ffffff').setFontWeight('bold');
        sheet.getRange(row + 1, 1, section.rowCount, section.headers.length).setNumberFormat('@').setBackground('#eef1f4');
        row += section.rowCount + 2;
      }
      const textCells = template.fields.filter(f => f.format !== 'score').flatMap(f => f.cells);
      const scores = template.fields.filter(f => f.format === 'score').flatMap(f => f.cells);
      if (textCells.length) sheet.getRangeList(textCells).setBackground('#dceefc');
      if (scores.length) sheet.getRangeList(scores).setBackground('#dceefc').setNumberFormat('0');
      sheet.getRange(height, 1, 1, width).merge()
        .setValue(template.overlayKey === 'overlay_1' ? 'Una nota vacía en B3 borra la nota en el próximo envío manual.' :
          'Edita las celdas azules. Un campo vacío conserva su valor en QA. Ctrl + Enter inserta un salto en campos multilínea.')
        .setFontColor('#435a6b');
      sheet.setRowHeight(height, 42);
      sheet.addDeveloperMetadata('BSF_QA_READY', '1');
      created.push(template.sheetName);
    }
    ui.alert('Capturas QA listas · ' + created.length + ' nuevas de ' + templates.length + ' verificadas.');
  });
}

function validarCaptura() {
  accionBSF(ui => {
    const sheet = SpreadsheetApp.getActiveSheet();
    const template = plantillaActivaBSF(sheet);
    const preview = requestBSF('validar', capturaBSF(sheet, template));
    estadoBSF('validado', preview.changes.length + ' campos con cambios.');
    ui.alert('Vista previa · ' + template.sheetName, resumenBSF(preview), ui.ButtonSet.OK);
  });
}

function actualizarSingular() {
  accionBSF(ui => {
    const sheet = SpreadsheetApp.getActiveSheet();
    const template = plantillaActivaBSF(sheet);
    const preview = requestBSF('validar', { ...capturaBSF(sheet, template), take: true });
    estadoBSF('validado', preview.changes.length + ' campos con cambios.');
    const transition = preview.transition;
    if (!preview.changes.length && !transition?.enter && !transition?.exit.length) {
      ui.alert('El overlay ya contiene los valores indicados.');
      return;
    }
    const details = [resumenBSF(preview)];
    if (transition?.exit.length) details.push('Salen de QA · ' + transition.exit.join(', '));
    if (transition?.enter) details.push('Entra en QA · ' + template.sheetName);
    const answer = ui.alert('Confirmar envío a QA · ' + template.sheetName, details.join('\n\n'), ui.ButtonSet.YES_NO);
    if (answer !== ui.Button.YES) return;
    const result = requestBSF('actualizar', {
      requestId: preview.requestId, revision: preview.revision, ...capturaBSF(sheet, template), take: true
    });
    estadoBSF(result.status, result.message);
    ui.alert(result.message);
  });
}

function consultarEstado() {
  accionBSF(ui => {
    const [status, message, activity, lastSent] = SpreadsheetApp.getActive()
      .getSheetByName('Estado').getRange('A3:D3').getDisplayValues()[0];
    ui.alert('Estado de la hoja', [
      'Captura: ' + status, message, 'Última actividad: ' + (activity || 'Sin registro'),
      'Último envío verificado: ' + (lastSent || 'Sin registro')
    ].join('\n'), ui.ButtonSet.OK);
  });
}

function consultarHistorial() {
  accionBSF(ui => {
    const rows = requestBSF('historial').history.map(record =>
      [record.id, record.status, record.message, record.created_at]);
    const sheet = SpreadsheetApp.getActive().getSheetByName('Historial');
    const end = sheet.getLastRow();
    const existing = end > 2 ? sheet.getRange(3, 1, end - 2, 4).getValues() : [];
    const records = new Map(existing.filter(row => row[0]).map(row => [row[0], row]));
    for (const row of rows) records.set(row[0], row);
    const combined = [...records.values()].sort((a, b) => new Date(b[3]) - new Date(a[3]));
    if (sheet.getMaxRows() < 2 + combined.length) sheet.insertRowsAfter(sheet.getMaxRows(), combined.length);
    if (combined.length) sheet.getRange(3, 1, combined.length, 4).setValues(combined);
    SpreadsheetApp.getActive().setActiveSheet(sheet);
    ui.alert(combined.length + ' registros de sincronización.');
  });
}
