const { createHmac, randomUUID, timingSafeEqual } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const express = require('express');
const { pilot } = require('../OVERLAY_FIELD_MAPPING.json');

const fields = new Map(pilot.fields.map(field => [field.key, field]));
const fieldEntries = [...fields.entries()];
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

function validate(values) {
  if (!values || typeof values !== 'object' || Array.isArray(values) ||
      Object.keys(values).some(key => !fields.has(key))) {
    throw problem(400, 'La captura contiene campos que no están autorizados.');
  }

  const payload = {};
  for (const [key, { label, required, format, maxLength }] of fieldEntries) {
    const raw = own(values, key) ? values[key] : '';
    if (raw === '' && !required) continue;
    const validType = typeof raw === 'string' || (format === 'score' && typeof raw === 'number');
    if (!validType) throw problem(400, 'Tipo inválido en ' + label + '.');
    const value = String(raw).replace(/\r\n?/g, '\n').trim();
    if (!value && !required) continue;
    if (!value || [...value].length > maxLength || /[<>\u0000-\u0009\u000b-\u001f\u007f]/u.test(value) ||
        (format !== 'multiline' && value.includes('\n')) ||
        (format === 'score' && !/^(0|[1-9][0-9]{0,2})$/.test(value))) {
      throw problem(400, 'Valor inválido en ' + label + '. Máximo: ' + maxLength + ' caracteres.');
    }
    payload[key] = value;
  }
  return payload;
}

function createSingular({ apiBase, token, appId, subId, fetchFn = fetch }) {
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
  function controlSnapshot(data) {
    if (!Array.isArray(data)) throw singularProblem('Respuesta de control sin lista de subcomposiciones.');
    const overlay = data.find(item => item?.subCompositionId === subId && !item.mainComposition);
    if (!overlay?.payload || typeof overlay.state !== 'string' || Array.isArray(overlay.payload) ||
        typeof overlay.payload !== 'object') throw singularProblem('El control no devolvió estado y payload para el ID seleccionado.');
    return { state: overlay.state, payload: overlay.payload };
  }
  async function read() {
    return controlSnapshot(await request('/control'));
  }
  async function check() {
    const metadata = await request('');
    const reportedAppId = String(metadata?.id);
    if (reportedAppId !== appId) {
      const detail = /^\d{1,10}$/.test(reportedAppId)
        ? 'Singular devolvió la instancia ' + reportedAppId + ', se esperaba ' + appId + '.'
        : 'Los metadatos de Singular no devolvieron un ID de instancia válido.';
      throw singularProblem(detail);
    }
    if (!metadata.compositionId) throw singularProblem('La instancia no devolvió un ID de composición.');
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
    const overlay = compositions.find(item => item.id === subId);
    if (!overlay || !Array.isArray(control) || !control.some(item => item?.subCompositionId === subId && !item.mainComposition)) {
      const controlIds = new Set(Array.isArray(control) ? control.filter(item => item && !item.mainComposition)
        .map(item => item.subCompositionId) : []);
      const candidates = compositions.filter(item => typeof item.id === 'string' &&
        /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(item.id) && controlIds.has(item.id) &&
        Array.isArray(item.model) && fieldEntries.filter(([key]) => item.model.some(node => node?.id === key)).length >= 5)
        .slice(0, 8).map(item => item.id);
      throw singularProblem('El ID seleccionado no aparece en modelo y control.' +
        (candidates.length ? ' IDs candidatos de Resultados: ' + candidates.join(', ') + '.' : ''));
    }
    const snapshot = controlSnapshot(control);
    const mismatches = [];
    for (const [key, field] of fieldEntries) {
      const node = Array.isArray(overlay.model) && overlay.model.find(candidate => candidate?.id === key);
      const type = String(node?.type ?? '').toLowerCase().replace(/[\s_-]/g, '');
      if (!node) mismatches.push(key + ' (ausente del modelo)');
      else if (type !== 'textarea' && !(type === 'text' && field.format !== 'multiline')) {
        mismatches.push(key + ' (tipo ' + (type === 'text' ? 'text' : 'incompatible') + ')');
      } else if (typeof snapshot.payload[key] !== 'string') {
        mismatches.push(key + ' (valor ' + (own(snapshot.payload, key) ? typeof snapshot.payload[key] : 'ausente') + ')');
      }
    }
    if (mismatches.length) throw singularProblem('Campos incompatibles: ' + mismatches.join(', ') + '.');
    return snapshot;
  }
  async function patch(payload) {
    const result = await request('/control', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([{ subCompositionId: subId, payload }])
    });
    if (result.success !== true) {
      throw Object.assign(new Error('Confirmación de Singular'), { rejected: result.success === false });
    }
  }
  return { check, read, patch };
}

function revision(snapshot, payload, actor, subId, requestId, previewKey) {
  const ordered = Object.entries(snapshot.payload).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return createHmac('sha256', previewKey)
    .update(JSON.stringify([actor, subId, requestId, snapshot.state, ordered, payload])).digest('hex');
}

function createPilot({ db, identify, singular, documentId, subId, previewKey, writesEnabled = false }) {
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
  router.get('/plantillas', (req, res) => res.json({ templates: [pilot] }));
  router.get('/estado', async (req, res) => {
    try {
      await singular.check();
      res.json({ status: 'conectado', source: 'google_sheets', mode: 'manual', overlay: pilot.overlayKey, writesEnabled });
    } catch (error) {
      throw reportSingularProblem(error);
    }
  });
  router.get('/historial', (req, res) => res.json({ history: history.all() }));
  router.post('/validar', async (req, res) => {
    const payload = validate(req.body?.values);
    let before;
    try { before = await singular.check(); } catch (error) {
      throw reportSingularProblem(error);
    }
    const requestId = randomUUID();
    const changes = Object.entries(payload).filter(([key, value]) => value !== before.payload[key])
      .map(([key, after]) => ({ label: fields.get(key).label, before: before.payload[key], after }));
    res.json({ requestId, revision: revision(before, payload, req.actor, subId, requestId, previewKey), changes, status: 'validado' });
  });
  router.post('/actualizar', async (req, res) => {
    if (!writesEnabled) throw problem(403, 'La copia de pruebas está en modo de solo lectura.');
    const { requestId, revision: expected, values } = req.body || {};
    if (Object.keys(req.body || {}).some(key => !['requestId', 'revision', 'values'].includes(key)) ||
        typeof requestId !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(requestId) ||
        typeof expected !== 'string' || !/^[\da-f]{64}$/.test(expected)) {
      throw problem(400, 'Falta una vista previa válida.');
    }
    const payload = validate(values);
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
    try { before = await singular.check(); } catch {
      return finish('error', 'No se pudo verificar la copia de Singular.', 502);
    }
    const current = revision(before, payload, req.actor, subId, requestId, previewKey);
    if (!timingSafeEqual(Buffer.from(current, 'hex'), Buffer.from(expected, 'hex'))) {
      return finish('error', 'La captura o el overlay cambió. Genera otra vista previa.', 409);
    }
    const delta = Object.fromEntries(Object.entries(payload).filter(([key, value]) => before.payload[key] !== value));
    if (!Object.keys(delta).length) return finish('validado', 'El overlay ya contiene los valores indicados.', 200);
    try { await singular.patch(delta); } catch (error) {
      if (error.rejected) return finish('error', 'Singular rechazó la actualización.', 502);
      // Una respuesta perdida puede ocultar un cambio aplicado. Se verifica con una lectura.
    }
    try {
      const after = await singular.read();
      if (after.state === before.state &&
          isDeepStrictEqual(after.payload, { ...before.payload, ...delta })) {
        return finish('enviado', 'Actualización verificada en Singular.', 200);
      }
    } catch {
      // El resultado queda registrado como incierto para inspección manual.
    }
    return finish('error', 'Resultado sin verificar. Revisa la copia y genera otra vista previa antes de reintentar.', 502);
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
