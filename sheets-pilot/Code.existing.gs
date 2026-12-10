const BSF = {"pilot":{"overlayKey":"overlay_8","sheetName":"Resultados","fields":[{"key":"Equipo 1","cell":"B3"},{"key":"Marcador1","cell":"C3"},{"key":"Description izquierda","cell":"D3"},{"key":"Equipo 2","cell":"B4"},{"key":"Marcador2","cell":"C4"},{"key":"Descipcion derecha","cell":"D4"},{"key":"PG-PD","cell":"B7"},{"key":"jugadores","cell":"C7"},{"key":"estadio","cell":"B10"}]}};

function onOpen() {
  SpreadsheetApp.getUi().createMenu('TOROS SINGULAR')
    .addItem('Verificar conexión', 'verificarConexion')
    .addItem('Consultar plantillas', 'consultarPlantillas')
    .addItem('Preparar capturas QA', 'prepararCapturasBSF')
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
  const grid = sheet.getRange('A1:F' + (template.sections
    ? template.sections.reduce((last, section) => last + section.rowCount + 2, 2) : 10));
  const values = grid.getValues();
  const formulas = grid.getFormulas();
  const result = Object.fromEntries(template.fields.map(field => {
    const cells = field.cells || [field.cell];
    const items = cells.map(cell => {
      const row = Number(cell.slice(1)) - 1;
      const column = cell.charCodeAt(0) - 65;
      if (formulas[row][column]) throw new Error('Usa un valor literal en ' + cell + '.');
      const value = values[row][column];
      if (typeof value !== 'string' && typeof value !== 'number') throw new Error('Revisa el dato en ' + cell + '.');
      if (cells.length > 1 && /[\r\n]/.test(String(value))) throw new Error('Captura una sola línea por fila en ' + cell + '.');
      return value;
    });
    return [field.key, cells.length > 1 ? items.join('\n').trimEnd() : items[0]];
  }));
  return template === BSF.pilot ? { values: result } : { overlay: template.overlayKey, values: result };
}

function plantillaActivaBSF(sheet) {
  if (sheet.getName() === BSF.pilot.sheetName) return BSF.pilot;
  const template = requestBSF('plantillas').templates.find(item => item.sheetName === sheet.getName());
  if (!template) throw new Error('Abre una pestaña de captura QA.');
  return template;
}

function resumenBSF(preview) {
  return preview.changes.length ? preview.changes.map(change =>
    change.label + '\nAntes: ' + change.before + '\nDespués: ' + change.after).join('\n\n') : 'Sin cambios.';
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
    const localToday = Utilities.formatDate(new Date(), 'America/Tijuana', 'yyyy-MM-dd');
    const previousDay = new Date(localToday + 'T12:00:00Z');
    previousDay.setUTCDate(previousDay.getUTCDate() - 1);
    const isGame = overlay === 'overlay_8';
    const isPlayer = overlay === 'overlay_1';
    const isDaily = ['overlay_7', 'overlay_8', 'overlay_9'].includes(overlay);
    const season = localToday.slice(0, 4);
    const examples = {
      overlay_1: ['LMP ' + season + ' B River Town', 'Liga, temporada, B (bateo) o P (pitcheo), y nombre del jugador.'],
      overlay_3: ['LMP LIDOM ' + season, 'Liga izquierda, liga derecha y temporada. Se cargan líderes de hits.'],
      overlay_4: ['LMP ' + season + ' B', 'Liga, temporada y modalidad: B por OPS o P por ponches.'],
      overlay_5: ['LMB ' + season, 'Liga LMB y temporada. Se toman los lugares 7 y 8 de cada zona.'],
      overlay_10: ['MLB ' + season + ' ALMOY', 'MLB, temporada y código de premio. Se cargan premiados oficiales.'],
      overlay_11: ['LMP ' + season + ' HR', 'Liga, temporada y métrica: H, HR, CP, K o SV.'],
      overlay_12: ['LMP ' + season + ' HR', 'Liga, temporada y métrica: H, HR, CP, K o SV.'],
      overlay_14: ['MLB ' + season + ' NLGG', 'MLB, temporada y código de premio.']
    };
    const date = overlay === 'overlay_9' ? localToday : previousDay.toISOString().slice(0, 10);
    const [example, guidance] = examples[overlay] || (isDaily
      ? ['LMP ' + date, 'Liga y fecha AAAA-MM-DD.'] : ['LMP ' + season, 'Liga y temporada.']);
    const answer = ui.prompt('Cargar datos deportivos · ' + template.sheetName,
      guidance + ' Ejemplo: ' + example +
      '\nLigas disponibles: LMP, LIDOM, LVBP, LBPRC, LMB y MLB.' +
      (isPlayer ? '' : '\nDeja el cuadro vacío para usar el ejemplo.'), ui.ButtonSet.OK_CANCEL);
    if (answer.getSelectedButton() !== ui.Button.OK) return;
    const input = answer.getResponseText().trim();
    if (isPlayer && !input) throw new Error('Escribe el nombre de un jugador.');
    const [first, second, third, ...rest] = (input || example).split(/\s+/);
    const query = { overlay, league: first.toUpperCase(), period: second || (isDaily ? date : season) };
    const group = third?.toUpperCase() === 'B' ? 'hitting' : third?.toUpperCase() === 'P' ? 'pitching' : '';
    if (isPlayer) Object.assign(query, { group, player: rest.join(' ') });
    else if (rest.length) throw new Error('Revisa los datos indicados en el cuadro de carga.');
    else if (overlay === 'overlay_3') Object.assign(query, { otherLeague: second?.toUpperCase(), period: third || season });
    else if (overlay === 'overlay_4') query.group = group;
    else if (overlay === 'overlay_10' || overlay === 'overlay_14') query.award = third?.toUpperCase();
    else if (overlay === 'overlay_11' || overlay === 'overlay_12') query.category = third?.toUpperCase();
    else if (third) throw new Error('Introduce sólo liga y fecha o temporada.');
    let result = requestBSF('cargar-datos', query);
    const origin = result.source + ' · ' + result.league + ' · ' + result.period;
    if (isGame) {
      if (!result.games?.length) {
        ui.alert('Sin partidos para ' + origin + '. La captura se conserva.');
        return;
      }
      const choices = result.games.map((game, i) => {
        const [away, home] = game.score;
        const score = away == null || home == null ? '' : ' · ' + away + '–' + home;
        return (i + 1) + '. ' + game.away + ' vs ' + game.home + score + ' · ' + (game.status || game.time + ' TIJ');
      });
      const selected = ui.prompt('Elegir partido · ' + result.league + ' · ' + result.period,
        choices.join('\n') + '\n\nEscribe el número del partido.', ui.ButtonSet.OK_CANCEL);
      if (selected.getSelectedButton() !== ui.Button.OK) return;
      const number = selected.getResponseText().trim();
      const game = /^\d+$/.test(number) && result.games[Number(number) - 1];
      if (!game) throw new Error('Escribe uno de los números de la lista.');
      result = requestBSF('cargar-datos', { ...query, gamePk: game.gamePk });
    }
    if (isPlayer) {
      if (!result.players?.length) {
        ui.alert('No se encontraron jugadores. La captura se conserva.');
        return;
      }
      const choices = result.players.map((p, i) => (i + 1) + '. ' + p.name + (p.position ? ' · ' + p.position : ''));
      const selected = ui.prompt('Elegir jugador', choices.join('\n') + '\n\nEscribe el número del jugador.',
        ui.ButtonSet.OK_CANCEL);
      if (selected.getSelectedButton() !== ui.Button.OK) return;
      const number = selected.getResponseText().trim();
      const person = /^\d+$/.test(number) && result.players[Number(number) - 1];
      if (!person) throw new Error('Escribe uno de los números de la lista.');
      result = requestBSF('cargar-datos', { ...query, personId: person.id });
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
    const count = result.game
      ? result.game.away + ' ' + result.game.score.join('–') + ' ' + result.game.home
      : result.loaded + ' de ' + result.total + ' filas';
    const details = origin + '\n' + count + (result.summary ? '\n' + result.summary : '') +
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
        .setValue('Edita las celdas azules. Un campo vacío conserva su valor en QA. Ctrl + Enter inserta un salto en campos multilínea.')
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
    const preview = requestBSF('validar', capturaBSF(sheet, template));
    estadoBSF('validado', preview.changes.length + ' campos con cambios.');
    if (!preview.changes.length) {
      ui.alert('El overlay ya contiene los valores indicados.');
      return;
    }
    const answer = ui.alert('Confirmar envío a QA · ' + template.sheetName, resumenBSF(preview), ui.ButtonSet.YES_NO);
    if (answer !== ui.Button.YES) return;
    const result = requestBSF('actualizar', {
      requestId: preview.requestId, revision: preview.revision, ...capturaBSF(sheet, template)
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
