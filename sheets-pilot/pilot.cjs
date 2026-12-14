const { createHmac, randomUUID, timingSafeEqual } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const express = require('express');
const { pilot } = require('../OVERLAY_FIELD_MAPPING.json');

const { buildTitleHtml } = require('../src/services/bsfBuilders');

const { validPortrait } = require('./sports-expansion.cjs');

const own = (object, key) => Object.hasOwn(object, key);

function problem(status, message) {
  return Object.assign(new Error(message), { status });
}

function singularProblem(detail) {
  return Object.assign(new Error('Comprobación de Singular'), { singularDetail: detail });
}

function reportSingularProblem(error) {
  const detail = error.singularDetail ? ' ' + error.singularDetail : '';
  return problem(502, 'No se pudo confirmar el contrato de la copia Singular.' + detail);
}

const driveImageBase = 'https://lh3.googleusercontent.com/d/';

function playerPhoto(value, playoffCrest) {
  if (validPortrait(value) || /^https:\/\/midfield\.mlbstatic\.com\/v1\/team\/[1-9]\d{0,9}\/spots\/256$/.test(value)) return value;
  if (playoffCrest && /^https:\/\/www\.mlbstatic\.com\/team-logos\/[1-9]\d{0,9}\.svg$/.test(value)) return value;
  const match = value.match(/^https:\/\/drive\.google\.com\/(?:file\/d\/([a-zA-Z0-9_-]{10,100})(?:\/(?:view|preview))?(?:\?[^\s#]*)?|(?:thumbnail|open|uc)\?[^\s#]+)$/);
  if (match) {
    const id = match[1] || new URL(value).searchParams.get('id');
    if (/^[a-zA-Z0-9_-]{10,100}$/.test(id || '')) return driveImageBase + id + '=w1920';
  }
  throw problem(400, 'Usa un enlace de imagen de Google Drive o el recurso oficial cargado en la hoja.');
}

async function checkDrivePhoto(url) {
  if (!url?.startsWith(driveImageBase)) return;
  let response;
  try {
    response = await fetch(url, { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(7000) });
  } catch {
    throw problem(400, 'No se pudo comprobar una imagen de Drive. Revisa el enlace y vuelve a validar.');
  }
  if (!response.ok || !/^image\/(jpeg|png|webp)(;|$)/i.test(response.headers.get('content-type') || '')) {
    throw problem(400, 'Una imagen de Drive no está disponible sin iniciar sesión o tiene un formato incompatible.');
  }
}

function preserveTextSpacing(value) {
  // Evita que Singular recorte sangrías o colapse renglones vacíos.
  const anchor = '\u200B';
  return value.split('\n').map(line => {
    if (!line.trim()) return anchor;
    return line.replace(/^ +| +$| {2,}/g, (spaces, offset) => {
      const before = offset === 0 ? anchor : '';
      const after = offset + spaces.length === line.length ? anchor : '';
      return before + '\u00A0'.repeat(spaces.length) + after;
    });
  }).join('\n');
}

function validate(values, template = pilot) {
  const fields = new Map(template.fields.map(field => [field.key, field]));
  if (!values || typeof values !== 'object' || Array.isArray(values) ||
      Object.keys(values).some(key => !fields.has(key))) {
    throw problem(400, 'La captura contiene campos que no están autorizados.');
  }

  const payload = {};
  for (const [key, { label, required, format, maxLength, playoffCrest }] of fields) {
    const raw = own(values, key) ? values[key] : '';
    if (template.overlayKey === 'overlay_1' && key === 'Line Inferior' && own(values, key) &&
        typeof raw === 'string' && !raw.trim()) {
      payload[key] = '';
      continue;
    }
    if (playoffCrest && own(values, key) && raw === '') {
      payload[key] = '';
      continue;
    }
    if (raw === '' && !required) continue;
    const validType = typeof raw === 'string' || (format === 'score' && typeof raw === 'number');
    if (!validType) throw problem(400, 'Tipo inválido en ' + label + '.');
    const normalized = String(raw).replace(/\r\n?/g, '\n');
    const isTitle = template.overlayKey === 'overlay_1' && key === 'Titulo';
    const isDecision = template.overlayKey === pilot.overlayKey && (key === 'PG-PD' || key === 'jugadores');
    const text = format !== 'score' && format !== 'portrait' && !isTitle;
    const value = text && !isDecision ? normalized : normalized.trim();
    if (!value.trim() && !required) continue;
    if (!value.trim() || [...value].length > maxLength || /[<>\u0000-\u0009\u000b-\u001f\u007f]/u.test(value) ||
        (format !== 'multiline' && value.includes('\n')) ||
        (format === 'score' && !/^(0|[1-9][0-9]{0,2})$/.test(value))) {
      throw problem(400, 'Valor inválido en ' + label + '. Máximo: ' + maxLength + ' caracteres.');
    }
    if (format === 'portrait') {
      payload[key] = playerPhoto(value, playoffCrest);
      continue;
    }
    if (isDecision) {
      const blank = '\u200B';
      const indent = key === 'jugadores' ? blank + '\u00A0'.repeat(3) : '';
      payload[key] = normalized.split('\n').map(line => {
        const text = line.trim();
        return text ? indent + text : blank;
      }).join('\n');
      continue;
    }
    if (isTitle) {
      const parts = value.split('|').map(part => part.trim().replace(/&/g, '&amp;'));
      if (parts.length !== 2 || parts.some(part => !part)) throw problem(400, 'Usa Jugador | Liga en C3.');
      payload[key] = buildTitleHtml(parts[0], parts[1]);
    } else if (template.overlayKey === 'overlay_1' && key === 'Line Inferior') {
      payload[key] = '<html><span style="font-size:40%">' + preserveTextSpacing(value).replace(/&/g, '&amp;') + '</span></html>';
    } else {
      payload[key] = text ? preserveTextSpacing(value) : value;
    }
  }
  return payload;
}

function createSingular({ apiBase, token, appId, subId, compositionId, fetchFn = fetch }) {
  const subUrl = apiBase + '/' + encodeURIComponent(token);
  async function request(path, options = {}) {
    const stage = { '': 'Metadatos', '/model': 'Modelo', '/control': 'Control' }[path];
    let response;
    try {
      response = await fetchFn(subUrl + path, {
        ...options, redirect: 'error', signal: AbortSignal.timeout(7000)
      });
    } catch {
      throw singularProblem(stage + ' sin respuesta.');
    }
    if (!response.ok) {
      throw Object.assign(singularProblem(stage + ' respondió HTTP ' + response.status + '.'), {
        rejected: response.status >= 400 && response.status < 500
      });
    }
    try { return await response.json(); } catch {
      throw singularProblem(stage + ' devolvió una respuesta que no es JSON.');
    }
  }
  function controlSnapshot(data, target) {
    if (!Array.isArray(data)) throw singularProblem('Respuesta de control sin lista de subcomposiciones.');
    const overlay = data.find(item => item?.subCompositionId === target && !item.mainComposition);
    if (!overlay?.payload || typeof overlay.state !== 'string' || Array.isArray(overlay.payload) ||
        typeof overlay.payload !== 'object') throw singularProblem('El control no devolvió estado y payload para el ID seleccionado.');
    return { state: overlay.state, payload: overlay.payload };
  }
  async function inspect() {
    const metadata = await request('');
    const reportedAppId = String(metadata?.id);
    if (reportedAppId !== appId) {
      const detail = /^\d{1,10}$/.test(reportedAppId)
        ? 'Singular devolvió la instancia ' + reportedAppId + ', se esperaba ' + appId + '.'
        : 'Los metadatos de Singular no devolvieron un ID de instancia válido.';
      throw singularProblem(detail);
    }
    if (!metadata.compositionId || (compositionId && String(metadata.compositionId) !== compositionId)) {
      throw singularProblem('La composición no coincide con la copia de QA.');
    }
    const [model, control] = await Promise.all([request('/model'), request('/control')]);
    if (!Array.isArray(model)) throw singularProblem('Respuesta de modelo sin lista de composiciones.');
    const queue = [...model];
    const compositions = [];
    while (queue.length) {
      const item = queue.shift();
      if (!item || typeof item !== 'object') continue;
      compositions.push(item);
      if (Array.isArray(item.subcompositions)) queue.push(...item.subcompositions);
    }
    return { compositions, control };
  }
  function contract(template, { compositions, control }, target) {
    const overlay = compositions.find(item => item.id === target);
    if (!overlay || !Array.isArray(control) || !control.some(item => item?.subCompositionId === target && !item.mainComposition)) {
      const controlIds = new Set(Array.isArray(control) ? control.filter(item => item && !item.mainComposition)
        .map(item => item.subCompositionId) : []);
      const candidates = compositions.filter(item => typeof item.id === 'string' &&
        /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(item.id) && controlIds.has(item.id) &&
        Array.isArray(item.model) && template.fields.filter(({ key }) => item.model.some(node => node?.id === key)).length >= 5)
        .slice(0, 8).map(item => item.id);
      throw singularProblem('El ID seleccionado no aparece en modelo y control.' +
        (candidates.length ? ' IDs candidatos de Resultados: ' + candidates.join(', ') + '.' : ''));
    }
    const snapshot = controlSnapshot(control, target);
    const supported = new Map();
    const mismatches = new Map();
    for (const { key, format, cells } of template.fields) {
      const node = Array.isArray(overlay.model) && overlay.model.find(candidate => candidate?.id === key);
      const type = String(node?.type ?? '').toLowerCase().replace(/[\s_-]/g, '');
      if (!node) mismatches.set(key, key + ' (ausente del modelo)');
      else if (format === 'portrait' ? type !== 'image' : type !== 'textarea' && !(type === 'text' &&
        (template.overlayKey !== pilot.overlayKey ? !(cells?.length > 1) : format !== 'multiline'))) {
        mismatches.set(key, key + ' (tipo ' + (type === 'text' ? 'text' : 'incompatible') + ')');
      } else if (typeof snapshot.payload[key] !== 'string') {
        mismatches.set(key, key + ' (valor ' + (own(snapshot.payload, key) ? typeof snapshot.payload[key] : 'ausente') + ')');
      } else {
        supported.set(key, type);
      }
    }
    return { snapshot, supported, mismatches };
  }
  async function patch(instructions) {
    const result = await request('/control', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(instructions)
    });
    if (result.success !== true) {
      throw Object.assign(new Error('Confirmación de Singular'), { rejected: result.success === false });
    }
  }
  function activeOverlays(control, managed, target) {
    const ids = new Set(managed.map(item => item.subId || subId));
    return control.filter(item => !item?.mainComposition && ids.has(item?.subCompositionId) &&
      item.subCompositionId !== target && item.state === 'In').map(item => item.subCompositionId).sort();
  }

  function forTemplate(template) {
    const target = template.subId || subId;
    return {
      async check(values = {}, managed) {
        const links = [...new Set(Object.values(values).filter(value => value.startsWith(driveImageBase)))];
        await Promise.all(links.map(checkDrivePhoto));
        const data = await inspect();
        const result = contract(template, data, target);
        const required = template.overlayKey === pilot.overlayKey
          ? [...new Set([...pilot.fields.map(field => field.key), ...Object.keys(values)])] : Object.keys(values);
        const incompatible = required.filter(key => result.mismatches.has(key)).map(key => result.mismatches.get(key));
        if (incompatible.length) throw singularProblem('Campos incompatibles: ' + incompatible.join(', ') + '.');
        for (const [key, value] of Object.entries(values)) {
          if (result.supported.get(key) === 'text' && value.includes('\n')) {
            throw problem(400, 'El campo ' + key + ' admite una sola línea en Singular.');
          }
        }
        if (!result.supported.size) throw singularProblem('La plantilla carece de campos de texto compatibles.');
        return managed ? { ...result.snapshot, active: activeOverlays(data.control, managed, target) } : result.snapshot;
      },
      async read(managed) {
        const control = await request('/control');
        const snapshot = controlSnapshot(control, target);
        return managed ? { ...snapshot, active: activeOverlays(control, managed, target) } : snapshot;
      },
      patch: values => patch([{ subCompositionId: target, payload: values }]),
      take: (active, enter) => patch([
        ...active.map(id => ({ subCompositionId: id, state: 'Out' })),
        ...(enter ? [{ subCompositionId: target, state: 'In' }] : [])
      ])
    };
  }
  async function catalogue(templates) {
    const data = await inspect();
    return templates.map(template => {
      try {
        const { supported } = contract(template, data, template.subId || subId);
        const fields = template.fields.filter(field => supported.has(field.key)).map(field =>
          supported.get(field.key) === 'text' && field.format === 'multiline'
            ? { ...field, format: 'line' } : field);
        return { ...template, fields, available: fields.length > 0,
          unavailableFields: template.fields.filter(field => !supported.has(field.key)).map(field => field.key) };
      } catch {
        return { ...template, fields: [], available: false };
      }
    });
  }
  return { ...forTemplate(pilot), forTemplate, catalogue };
}

function revision(snapshot, payload, actor, subId, requestId, previewKey) {
  const ordered = Object.entries(snapshot.payload).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return createHmac('sha256', previewKey)
    .update(JSON.stringify([actor, subId, requestId, snapshot.state, ordered, payload, snapshot.active])).digest('hex');
}

function createPilot({ db, identify, singular, documentId, subId, previewKey, writesEnabled = false, templates = [pilot],
  loadSports }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sheets_updates (
      id TEXT PRIMARY KEY, actor TEXT NOT NULL, revision TEXT NOT NULL,
      status TEXT NOT NULL, message TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE UNIQUE INDEX IF NOT EXISTS sheets_single_pending
      ON sheets_updates(status) WHERE status = 'pendiente';
  `);
  const find = db.prepare('SELECT id, actor, revision, status, message FROM sheets_updates WHERE id = ?');
  const add = db.prepare("INSERT INTO sheets_updates(id, actor, revision, status, message) VALUES (?, ?, ?, 'pendiente', '')");
  const complete = db.prepare('UPDATE sheets_updates SET status = ?, message = ? WHERE id = ?');
  const history = db.prepare('SELECT id, status, message, created_at FROM sheets_updates ORDER BY rowid DESC LIMIT 50');
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.use(async (req, res, next) => {
    req.actor = await identify(req.get('authorization'));
    if (!req.actor || req.get('x-bsf-document') !== documentId) throw problem(401, 'Acceso denegado.');
    next();
  });
  router.use(express.json({ limit: '12kb' }));
  function destination(req) {
    const key = req.body?.overlay ?? pilot.overlayKey;
    const take = req.body?.take;
    if (take !== undefined && typeof take !== 'boolean') throw problem(400, 'Revisa el modo de envío a QA.');
    const template = templates.find(item => item.overlayKey === key);
    if (!template) throw problem(400, 'La plantilla no está habilitada en QA.');
    return { template, target: template === pilot ? singular : singular.forTemplate(template),
      targetId: template.subId || subId, managed: take ? templates : undefined };
  }
  router.get('/plantillas', async (req, res) => {
    if (req.query.verificar !== '1' || !singular.catalogue) return res.json({ templates });
    try { res.json({ templates: await singular.catalogue(templates) }); }
    catch (error) { throw reportSingularProblem(error); }
  });
  router.get('/estado', async (req, res) => {
    try {
      await singular.check();
      res.json({ status: 'conectado', source: 'google_sheets', mode: 'manual', overlay: pilot.overlayKey, writesEnabled });
    } catch (error) {
      throw reportSingularProblem(error);
    }
  });
  router.get('/historial', (req, res) => res.json({ history: history.all() }));
  if (loadSports) router.post('/cargar-datos', async (req, res) => res.json(await loadSports(req.body)));
  router.post('/validar', async (req, res) => {
    const { template, target, targetId, managed } = destination(req);
    const payload = validate(req.body?.values, template);
    let before;
    try { before = await target.check(payload, managed); } catch (error) {
      if (error.status === 400) throw error;
      throw reportSingularProblem(error);
    }
    const requestId = randomUUID();
    const fields = new Map(template.fields.map(field => [field.key, field]));
    const changes = Object.entries(payload).filter(([key, value]) => value !== before.payload[key])
      .map(([key, after]) => {
        if (fields.get(key).format === 'portrait') {
          if (after.startsWith(driveImageBase)) {
            return { label: fields.get(key).label, before: 'Imagen actual', after: 'Foto propia de Drive · ' + after.slice(-12, -6) };
          }
          if (after === '') return { label: fields.get(key).label, before: 'Imagen actual', after: '(vacío)' };
          if (after.startsWith('https://www.mlbstatic.com/team-logos/')) {
            return { label: fields.get(key).label, before: 'Imagen actual',
              after: 'Logo oficial · ' + after.split('/').pop().replace('.svg', '') };
          }
          if (after.startsWith('https://midfield.mlbstatic.com/')) {
            return { label: fields.get(key).label, before: 'Imagen actual', after: 'Logo oficial · ' + after.split('/')[5] };
          }
          const photo = after.includes('/generic/') ? 'Silueta de MLB' : 'Retrato oficial · ' + after.split('/people/')[1].split('/')[0];
          return { label: fields.get(key).label, before: 'Imagen actual', after: photo };
        }
        return { label: fields.get(key).label, before: before.payload[key], after };
      });
    const transition = managed ? {
      enter: before.state !== 'In',
      exit: before.active.map(id => managed.find(item => (item.subId || subId) === id).sheetName)
    } : undefined;
    res.json({ requestId, revision: revision(before, payload, req.actor, targetId, requestId, previewKey),
      changes, transition, status: 'validado' });
  });
  router.post('/actualizar', async (req, res) => {
    if (!writesEnabled) throw problem(403, 'La copia de pruebas está en modo de solo lectura.');
    const { requestId, revision: expected, values } = req.body || {};
    if (Object.keys(req.body || {}).some(key => !['requestId', 'revision', 'values', 'overlay', 'take'].includes(key)) ||
        typeof requestId !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(requestId) ||
        typeof expected !== 'string' || !/^[\da-f]{64}$/.test(expected)) {
      throw problem(400, 'Falta una vista previa válida.');
    }
    const { template, target, targetId, managed } = destination(req);
    const payload = validate(values, template);
    const previous = find.get(requestId);
    if (previous) {
      if (previous.actor !== req.actor || previous.revision !== expected) throw problem(409, 'Solicitud en conflicto.');
      if (previous.status === 'pendiente') throw problem(409, 'Solicitud pendiente de conciliación.');
      return res.status(previous.status === 'error' ? 502 : 200)
        .json({ id: requestId, status: previous.status, message: previous.message });
    }
    try { add.run(requestId, req.actor, expected); } catch (error) {
      if (error.code?.startsWith('SQLITE_CONSTRAINT')) throw problem(409, 'Hay otro envío pendiente. Consulta el historial.');
      throw error;
    }

    function finish(status, message, httpStatus) {
      complete.run(status, message, requestId);
      res.status(httpStatus).json({ id: requestId, status, message });
    }
    let before;
    try { before = await target.check(payload, managed); } catch {
      return finish('error', 'No se pudo verificar la copia de Singular.', 502);
    }
    const current = revision(before, payload, req.actor, targetId, requestId, previewKey);
    if (!timingSafeEqual(Buffer.from(current, 'hex'), Buffer.from(expected, 'hex'))) {
      return finish('error', 'La captura o el overlay cambió. Genera otra vista previa.', 409);
    }
    const delta = Object.fromEntries(Object.entries(payload).filter(([key, value]) => before.payload[key] !== value));
    const hasChanges = Object.keys(delta).length > 0;
    const needsTake = managed && (before.state !== 'In' || before.active.length > 0);
    if (!hasChanges && !needsTake) return finish('validado', 'El overlay ya contiene los valores indicados.', 200);
    if (hasChanges) {
      try { await target.patch(delta); } catch (error) {
        if (error.rejected) return finish('error', 'Singular rechazó la actualización.', 502);
        // Una respuesta perdida puede ocultar un cambio aplicado. Se verifica con una lectura.
      }
    }
    const expectedPayload = { ...before.payload, ...delta };
    let after = before;
    if (hasChanges) {
      try { after = await target.read(managed); } catch { after = null; }
      if (!after || after.state !== before.state || !isDeepStrictEqual(after.payload, expectedPayload)) {
        return finish('error', 'Resultado sin verificar. Revisa la copia y genera otra vista previa antes de reintentar.', 502);
      }
    }
    if (!needsTake && (!managed || isDeepStrictEqual(after.active, before.active))) {
      return finish('enviado', 'Actualización verificada en Singular.', 200);
    }
    if (!isDeepStrictEqual(after.active, before.active)) {
      return finish('error', 'Cambió el overlay activo. Genera otra vista previa.', 409);
    }
    try { await target.take(before.active, before.state !== 'In'); } catch (error) {
      if (error.rejected) return finish('error', 'Singular rechazó la transición. Revisa el Output de QA.', 502);
    }
    try {
      const staged = await target.read(managed);
      if (staged.state === 'In' && !staged.active.length && isDeepStrictEqual(staged.payload, expectedPayload)) {
        return finish('enviado', 'Datos verificados y overlay al aire en QA.', 200);
      }
    } catch { /* Se informa el resultado incierto al operador. */ }
    return finish('error', 'Transición sin verificar. Revisa el Output de QA antes de reintentar.', 502);
  });
  router.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status || 500;
    res.status(status).json({
      status: 'error',
      message: [400, 401, 403, 409, 502].includes(status) && !error.type ? error.message : 'La solicitud no pudo procesarse.'
    });
  });
  return router;
}

module.exports = { createPilot, createSingular, validate };
