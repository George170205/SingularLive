const express = require('express');
const Database = require('better-sqlite3');
const path = require('node:path');
const { templates, qaTarget } = require('./templates.cjs');
const { createPilot, createSingular } = require('./pilot.cjs');
const { googleIdentity } = require('./auth.cjs');
const { sportsSource } = require('./sports.cjs');

const required = [
  'BSF_SHEETS_TEST_TOKEN', 'BSF_SHEETS_TEST_APP_ID', 'BSF_SHEETS_TEST_OVERLAY_ID',
  'BSF_SHEETS_GOOGLE_AUDIENCE', 'BSF_SHEETS_GOOGLE_SUBJECTS', 'BSF_SHEETS_DOCUMENT_ID',
  'BSF_SHEETS_DATABASE'
];
const app = express();
app.disable('x-powered-by');
const ready = process.env.BSF_SHEETS_SOURCE === 'google_sheets' &&
  required.every(name => process.env[name]?.trim());
app.get('/healthz', (req, res) => res.json({ ok: true, ready }));
if (ready) {
  const testToken = process.env.BSF_SHEETS_TEST_TOKEN.trim();
  const appId = process.env.BSF_SHEETS_TEST_APP_ID.trim();
  const subId = process.env.BSF_SHEETS_TEST_OVERLAY_ID.trim();
  if (appId !== qaTarget.appInstanceId || subId !== qaTarget.subCompositionIdFromComposer) {
    throw new Error('Configura la instancia y el Overlay 8 autorizados de QA.');
  }
  const database = process.env.BSF_SHEETS_DATABASE.trim();
  const reusedDb = path.resolve(database).toLowerCase() ===
    path.resolve(process.env.DATABASE_FILE || 'database.sqlite').toLowerCase();
  if (reusedDb || database === ':memory:') throw new Error('Usa un archivo SQLite exclusivo para el piloto.');

  const db = new Database(database);
  db.pragma('journal_mode = WAL');
  app.use('/api/bsf/sheets', createPilot({
    db,
    identify: googleIdentity(process.env.BSF_SHEETS_GOOGLE_AUDIENCE.trim(),
      new Set(process.env.BSF_SHEETS_GOOGLE_SUBJECTS.split(',').map(value => value.trim()).filter(Boolean))),
    singular: createSingular({
      apiBase: 'https://app.singular.live/apiv2/controlapps', token: testToken, subId, appId,
      compositionId: qaTarget.compositionId
    }),
    subId, templates, documentId: process.env.BSF_SHEETS_DOCUMENT_ID.trim(), previewKey: testToken,
    loadSports: sportsSource(),
    writesEnabled: process.env.BSF_SHEETS_WRITES_ENABLED === 'true'
  }));
} else {
  app.use('/api/bsf/sheets', (req, res) => res.status(503)
    .json({ status: 'error', message: 'El backend de pruebas está pendiente de configuración.' }));
}
app.listen(Number(process.env.PORT || 3001), () => console.log('Piloto BSF Sheets listo.'));
