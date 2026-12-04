/**
 * Sea Cadet NFC Muster: Google Apps Script backend.
 *
 * Setup (once):
 *   1. Create a Google Sheet. Extensions > Apps Script. Paste this file as Code.gs.
 *   2. Project Settings > set the time zone to America/New_York.
 *   3. Run setup() from the editor and approve the permissions prompt.
 *      View > Logs (or Execution log) shows the access token.
 *   4. Deploy > New deployment > type "Web app".
 *        Execute as: Me
 *        Who has access: Anyone
 *      Copy the /exec URL into the phone app's Setup panel along with the token.
 *
 * Sheets:
 *   Roster: CadetID | Name | Rank | Notes      (you fill this in; Notes is shown to the MAA at check-in)
 *   Log:    one row per check-in / check-out   (the app fills this in)
 *   Tags:   one row per programmed + verified NFC tag (the app fills this in)
 *   Today:  who is aboard right now            (Muster menu > Refresh Today sheet)
 */

// Bump when the app depends on new behavior here; the app warns when the deployed script is older.
// 1 = check-in log, 2 = Tags sheet, 3 = check-in messages from Roster Notes.
const SCRIPT_VERSION = 3;

const SHEET_ROSTER = 'Roster';
const SHEET_LOG = 'Log';
const SHEET_TODAY = 'Today';
const SHEET_TAGS = 'Tags';
const PROP_TOKEN = 'MUSTER_TOKEN';
const DUPLICATE_WINDOW_SECONDS = 20; // a repeat tap inside this window does not toggle
const LOG_SCAN_ROWS = 3000;          // how far back to look for recent activity

const LOG_HEADERS = ['ReceivedAt', 'ScannedAt', 'DrillDate', 'CadetID', 'Name', 'Action',
                     'Mode', 'Source', 'TagUID', 'Device', 'EventID'];
const TAG_HEADERS = ['ProgrammedAt', 'ReceivedAt', 'CadetID', 'Name', 'TagUID', 'Value', 'Verified',
                     'Locked', 'ReplacedID', 'Device', 'EventID'];
const C = LOG_HEADERS.reduce((m, h, i) => { m[h] = i; return m; }, {});

/* ------------------------------------------------------------------ setup */

function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  const roster = ss.getSheetByName(SHEET_ROSTER) || ss.insertSheet(SHEET_ROSTER);
  if (roster.getLastRow() === 0) {
    roster.getRange('A:A').setNumberFormat('@'); // keep IDs as text (leading zeros)
    roster.appendRow(['CadetID', 'Name', 'Rank', 'Notes']);
    roster.setFrozenRows(1);
    roster.getRange(1, 1, 1, 4).setFontWeight('bold');
  }

  const log = ss.getSheetByName(SHEET_LOG) || ss.insertSheet(SHEET_LOG);
  if (log.getLastRow() === 0) {
    log.getRange('C:D').setNumberFormat('@');
    log.getRange('I:K').setNumberFormat('@');
    log.appendRow(LOG_HEADERS);
    log.setFrozenRows(1);
    log.getRange(1, 1, 1, LOG_HEADERS.length).setFontWeight('bold');
    log.getRange('A:B').setNumberFormat('yyyy-mm-dd hh:mm:ss');
  }

  tagsSheet_(ss);

  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty(PROP_TOKEN)) {
    props.setProperty(PROP_TOKEN, Utilities.getUuid().replace(/-/g, '').slice(0, 16));
  }
  Logger.log('Access token: ' + props.getProperty(PROP_TOKEN));
}

/** Run this to see the token again. */
function showToken() {
  Logger.log('Access token: ' + PropertiesService.getScriptProperties().getProperty(PROP_TOKEN));
}

/** Run this to issue a new token (every phone must then be updated). */
function rotateToken() {
  PropertiesService.getScriptProperties().deleteProperty(PROP_TOKEN);
  setup();
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Muster')
    .addItem('Refresh Today sheet', 'refreshTodaySheet')
    .addToUi();
}

/* ------------------------------------------------------------------ web endpoints */

/** GET is a token-free health check so the app can confirm the URL is right. */
function doGet() {
  return json_({ ok: true, service: 'nscc-muster', version: SCRIPT_VERSION, time: new Date().toISOString() });
}

/**
 * POST body (sent as text/plain JSON to avoid a CORS preflight):
 *   { token, action: 'roster' }
 *   { token, events: [ { eventId, cadetId, mode: 'auto'|'in'|'out', source, uid, device, scannedAt } ] }
 *   Tag-programming events ride in the same array with kind: 'tag':
 *     { eventId, kind: 'tag', cadetId, uid, value, verified, locked, replaced, device, scannedAt }
 */
function doPost(e) {
  let body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, error: 'bad request body' });
  }
  if (!checkToken_(body.token)) return json_({ ok: false, error: 'unauthorized' });

  if (body.action === 'roster') return json_(snapshot_());

  const events = Array.isArray(body.events) ? body.events : [];
  if (!events.length) return json_({ ok: false, error: 'no events' });

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ctx = loadContext_();
    const results = events.map(ev => processEvent_(ev, ctx));
    if (ctx.newRows.length) {
      ctx.log.getRange(ctx.log.getLastRow() + 1, 1, ctx.newRows.length, LOG_HEADERS.length)
        .setValues(ctx.newRows);
    }
    if (ctx.newTagRows.length) {
      ctx.tags.getRange(ctx.tags.getLastRow() + 1, 1, ctx.newTagRows.length, TAG_HEADERS.length)
        .setValues(ctx.newTagRows);
    }
    return json_({ ok: true, drillDate: ctx.today, results: results });
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------------ core logic */

function processEvent_(ev, ctx) {
  if (ev.kind === 'tag') return processTag_(ev, ctx);
  const eventId = String(ev.eventId || '');
  const id = normId_(ev.cadetId);
  if (!id) return { eventId: eventId, ok: false, error: 'missing cadetId' };

  // Replayed event (phone retried after a dropped response): return the original outcome.
  if (eventId && ctx.byEvent[eventId]) {
    return Object.assign({ eventId: eventId, ok: true, replay: true }, ctx.byEvent[eventId]);
  }

  const now = new Date();
  let scanned = ev.scannedAt ? new Date(ev.scannedAt) : now;
  if (isNaN(scanned.getTime()) || scanned.getTime() - now.getTime() > 5 * 60 * 1000) scanned = now;

  const date = dayKey_(scanned, ctx.tz);
  const key = date + '|' + id;
  const last = ctx.last[key];
  const mode = ['in', 'out', 'auto'].indexOf(ev.mode) >= 0 ? ev.mode : 'auto';
  const person = ctx.roster[id];
  const name = person ? person.name : '';

  if (mode === 'auto' && last &&
      Math.abs(scanned.getTime() - last.time.getTime()) < DUPLICATE_WINDOW_SECONDS * 1000) {
    return { eventId: eventId, ok: true, duplicate: true, cadetId: id, name: name,
             known: !!person, action: last.action, time: last.time.toISOString(),
             note: person && last.action === 'IN' ? person.note : '' };
  }

  const action = mode === 'in' ? 'IN' : mode === 'out' ? 'OUT'
               : (last && last.action === 'IN' ? 'OUT' : 'IN');

  ctx.newRows.push([now, scanned, date, id, name, action, mode,
                    String(ev.source || ''), String(ev.uid || ''), String(ev.device || ''), eventId]);
  ctx.last[key] = { action: action, time: scanned };

  // The Roster's Notes column is relayed to the MAA when the cadet checks in.
  const outcome = { cadetId: id, name: name, known: !!person, action: action, time: scanned.toISOString(),
                    note: person && action === 'IN' ? person.note : '' };
  if (eventId) ctx.byEvent[eventId] = outcome;
  return Object.assign({ eventId: eventId, ok: true }, outcome);
}

function loadContext_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const tz = ss.getSpreadsheetTimeZone() || Session.getScriptTimeZone();
  const log = ss.getSheetByName(SHEET_LOG);
  if (!log) throw new Error('Log sheet missing: run setup()');

  const ctx = { ss: ss, tz: tz, log: log, today: dayKey_(new Date(), tz),
                roster: readRoster_(ss), last: {}, byEvent: {}, newRows: [],
                tags: null, tagEvents: null, newTagRows: [] };

  readRecent_(log).forEach(r => {
    const id = normId_(r[C.CadetID]);
    if (!id) return;
    const time = r[C.ScannedAt] instanceof Date ? r[C.ScannedAt] : new Date(r[C.ScannedAt]);
    const date = r[C.DrillDate] instanceof Date ? dayKey_(r[C.DrillDate], tz) : String(r[C.DrillDate]);
    const action = String(r[C.Action]);
    ctx.last[date + '|' + id] = { action: action, time: time };
    const evId = String(r[C.EventID] || '');
    if (evId) ctx.byEvent[evId] = { cadetId: id, name: String(r[C.Name] || ''),
                                    known: !!ctx.roster[id], action: action, time: time.toISOString() };
  });
  return ctx;
}

/** Records a programmed (and verified) NFC tag in the Tags sheet. */
function processTag_(ev, ctx) {
  const eventId = String(ev.eventId || '');
  const id = normId_(ev.cadetId);
  if (!id) return { eventId: eventId, ok: false, error: 'missing cadetId' };
  if (!ctx.tags) {
    ctx.tags = tagsSheet_(ctx.ss);
    const n = ctx.tags.getLastRow();
    ctx.tagEvents = new Set(n > 1 ? ctx.tags.getRange(2, TAG_HEADERS.length, n - 1, 1).getValues()
                                      .map(r => String(r[0])) : []);
  }
  const person = ctx.roster[id];
  const out = { eventId: eventId, ok: true, kind: 'tag', cadetId: id,
                name: person ? person.name : '', known: !!person };
  if (eventId && ctx.tagEvents.has(eventId)) return Object.assign(out, { replay: true });

  let at = ev.scannedAt ? new Date(ev.scannedAt) : new Date();
  if (isNaN(at.getTime())) at = new Date();
  ctx.newTagRows.push([at, new Date(), id, out.name, String(ev.uid || ''), String(ev.value || ''),
                       ev.verified ? 'YES' : 'NO', ev.locked ? 'YES' : 'NO', normId_(ev.replaced),
                       String(ev.device || ''), eventId]);
  if (eventId) ctx.tagEvents.add(eventId);
  return out;
}

function snapshot_() {
  const ctx = loadContext_();
  const status = {};
  Object.keys(ctx.last).forEach(k => {
    const parts = k.split('|');
    if (parts[0] === ctx.today) {
      status[parts[1]] = { action: ctx.last[k].action, time: ctx.last[k].time.toISOString() };
    }
  });
  const roster = Object.keys(ctx.roster).map(id =>
    ({ id: id, name: ctx.roster[id].name, rank: ctx.roster[id].rank, note: ctx.roster[id].note }));
  return { ok: true, scriptVersion: SCRIPT_VERSION, drillDate: ctx.today, roster: roster, status: status };
}

/** Writes a "Today" sheet: everyone who has scanned today, aboard first. */
function refreshTodaySheet() {
  const snap = snapshot_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SHEET_TODAY) || ss.insertSheet(SHEET_TODAY);
  sh.clear();
  const names = {};
  snap.roster.forEach(c => { names[c.id] = c; });
  const rows = Object.keys(snap.status).map(id => {
    const c = names[id] || { name: '(not on roster)', rank: '' };
    return [snap.status[id].action === 'IN' ? 'ABOARD' : 'ASHORE', id, c.rank, c.name,
            new Date(snap.status[id].time)];
  }).sort((a, b) => (a[0] === b[0] ? String(a[3]).localeCompare(String(b[3])) : a[0] === 'ABOARD' ? -1 : 1));
  sh.getRange(1, 1, 1, 5).setValues([['Status', 'CadetID', 'Rank', 'Name', 'Last scan']]).setFontWeight('bold');
  if (rows.length) {
    sh.getRange(2, 2, rows.length, 1).setNumberFormat('@');
    sh.getRange(2, 1, rows.length, 5).setValues(rows);
    sh.getRange(2, 5, rows.length, 1).setNumberFormat('hh:mm');
  }
  const aboard = rows.filter(r => r[0] === 'ABOARD').length;
  sh.getRange(1, 7).setValue('Drill ' + snap.drillDate + ': ' + aboard + ' aboard');
  sh.setFrozenRows(1);
}

/* ------------------------------------------------------------------ helpers */

function tagsSheet_(ss) {
  let sh = ss.getSheetByName(SHEET_TAGS);
  if (!sh) {
    sh = ss.insertSheet(SHEET_TAGS);
    sh.getRange('C:C').setNumberFormat('@');
    sh.getRange('E:F').setNumberFormat('@');
    sh.getRange('I:K').setNumberFormat('@');
    sh.appendRow(TAG_HEADERS);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, TAG_HEADERS.length).setFontWeight('bold');
    sh.getRange('A:B').setNumberFormat('yyyy-mm-dd hh:mm:ss');
  }
  return sh;
}

function readRoster_(ss) {
  const sh = ss.getSheetByName(SHEET_ROSTER);
  const out = {};
  if (!sh || sh.getLastRow() < 2) return out;
  sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues().forEach(r => {
    const id = normId_(r[0]);
    if (id) out[id] = { name: String(r[1] || '').trim(), rank: String(r[2] || '').trim(),
                        note: String(r[3] || '').trim() };
  });
  return out;
}

function readRecent_(log) {
  const last = log.getLastRow();
  if (last < 2) return [];
  const start = Math.max(2, last - LOG_SCAN_ROWS + 1);
  return log.getRange(start, 1, last - start + 1, LOG_HEADERS.length).getValues();
}

// Card format: https://seacadets.org/?<ID>, ID = letters and digits. Keep in sync with index.html.
const CARD_RE = /^https?:\/\/(?:www\.)?seacadets\.org\/?\?([A-Za-z0-9]+)$/i;

/** Accepts a bare ID or a full card URL; returns the upper-cased ID. */
function normId_(v) {
  let s = String(v == null ? '' : v).trim();
  const m = s.match(CARD_RE);
  if (m) s = m[1];
  return s.toUpperCase();
}

function dayKey_(d, tz) {
  return Utilities.formatDate(d, tz, 'yyyy-MM-dd');
}

function checkToken_(token) {
  const expected = PropertiesService.getScriptProperties().getProperty(PROP_TOKEN);
  return !!expected && token === expected;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
