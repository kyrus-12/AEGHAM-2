'use strict';
/* =====================================================================
   Force, Motion and Energy - class server (no packages needed)
   - serves the lessons (public/ folder)
   - keeps PIN requests and given PINs for today
   - keeps the teacher password and PIN secret PRIVATE (they never reach students)
   ===================================================================== */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const CONFIG = require('./class-config.js');

const PORT = process.env.PORT || 3000;
const TEACHER_PASSWORD = process.env.TEACHER_PASSWORD || '';
const SECRET = process.env.PIN_SECRET || (TEACHER_PASSWORD ? 'derived|' + TEACHER_PASSWORD : crypto.randomBytes(32).toString('hex'));
const TZ = CONFIG.TIMEZONE || 'Asia/Manila';
const PUBLIC = path.join(__dirname, 'public');
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'state.json');

if (!TEACHER_PASSWORD) console.warn('WARNING: TEACHER_PASSWORD is not set. Teacher login is disabled until you set it in Render > Environment.');
if (!process.env.PIN_SECRET) console.warn('NOTE: PIN_SECRET is not set. Please add it in Render > Environment so PINs stay the same all day even if the server restarts.');

// ---------- helpers ----------
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const keyOf = st => (norm(st.section) + '__' + norm(st.name)).replace(/[.$#\[\]\/\s]+/g, '_');
function today() {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
  catch (e) { return new Date().toISOString().slice(0, 10); }
}
const STUDENTS = (CONFIG.STUDENTS || []).map(s => ({
  name: s.name, section: s.section || '', key: keyOf(s),
  blockedLessons: (s.blockedLessons || []).map(Number),
  blockedTopics: (s.blockedTopics || []).map(String)
}));
const BY_KEY = new Map();
STUDENTS.forEach(s => { if (BY_KEY.has(s.key)) console.warn('WARNING: duplicate student (same name and section): ' + s.name); BY_KEY.set(s.key, s); });

function extrasFor(st) {
  return (CONFIG.EXTRA_QUESTIONS || []).filter(e =>
    (e.students || []).map(norm).indexOf(norm(st.name)) >= 0 || (e.sections || []).map(norm).indexOf(norm(st.section)) >= 0
  ).map(e => ({ topic: e.topic, type: e.type || 'mc', q: e.q, right: e.right, wrongs: e.wrongs, a: e.a, why: e.why }));
}
const extraCount = st => extrasFor(st).length;
const userView = st => ({ name: st.name, section: st.section, blockedLessons: st.blockedLessons, blockedTopics: st.blockedTopics, extras: extrasFor(st) });

// ---------- today's state (requests, given PINs, take-backs) ----------
let state = { date: '', requests: {}, released: {}, versions: {} };
try { const s = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); if (s && s.date) state = s; } catch (e) {}
function rollover() { const d = today(); if (state.date !== d) state = { date: d, requests: {}, released: {}, versions: {} }; }
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true }); fs.writeFileSync(DATA_FILE + '.tmp', JSON.stringify(state)); fs.renameSync(DATA_FILE + '.tmp', DATA_FILE); } catch (e) {}
  }, 300);
}

// ---------- PINs and tokens ----------
// The PIN is worked out from a private secret + today's date + the student, so it is the same all day
// (even if the server restarts) and different every day. Taking a PIN back changes it.
const hmac = msg => crypto.createHmac('sha256', SECRET).update(msg).digest();
function pinFor(key) {
  const v = state.versions[key] || 0;
  return String(1000 + (hmac('pin|' + state.date + '|' + key + '|' + v).readUInt32BE(0) % 9000));
}
function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return body + '.' + crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
}
function verifyToken(tok) {
  if (!tok || tok.indexOf('.') < 0) return null;
  const [body, sig] = tok.split('.');
  const exp = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  const a = Buffer.from(String(sig)), b = Buffer.from(exp);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try { return JSON.parse(Buffer.from(body, 'base64url').toString()); } catch (e) { return null; }
}
const bearer = req => { const h = req.headers.authorization || ''; return h.startsWith('Bearer ') ? h.slice(7) : ''; };
function authStudent(req) {
  const p = verifyToken(bearer(req)); if (!p || p.r !== 's' || p.d !== state.date) return null;
  const st = BY_KEY.get(p.k); if (!st || (state.versions[p.k] || 0) !== p.v) return null;
  return st;
}
function authTeacher(req) { const p = verifyToken(bearer(req)); return !!(p && p.r === 't' && p.e > Date.now()); }
const safeEq = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};

// ---------- brute-force protection ----------
const LIM = new Map();
const lockedFor = k => { const l = LIM.get(k); return l && l.until > Date.now() ? Math.ceil((l.until - Date.now()) / 1000) : 0; };
function failed(k) { const l = LIM.get(k) || { fails: 0, until: 0 }; if (++l.fails >= 5) { l.until = Date.now() + 60000; l.fails = 0; } LIM.set(k, l); }

// ---------- web helpers ----------
function send(res, code, obj) {
  const b = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(b);
}
const fail = (res, code, msg, c) => send(res, code, { error: msg, code: c || 'error' });
function readBody(req) {
  return new Promise((resolve, reject) => {
    let d = ''; req.on('data', c => { d += c; if (d.length > 50000) { reject(new Error('too big')); req.destroy(); } });
    req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch (e) { resolve({}); } });
    req.on('error', reject);
  });
}

// ---------- API ----------
async function api(req, res, u) {
  rollover();
  const p = u.pathname, m = req.method;

  if (p === '/api/health') return send(res, 200, { ok: true, date: state.date });

  if (p === '/api/search' && m === 'GET') {
    const toks = norm(u.searchParams.get('q')).split(' ').filter(Boolean);
    if (toks.join('').length < 2) return send(res, 200, { matches: [] });
    const matches = STUDENTS.filter(s => toks.every(t => norm(s.name).indexOf(t) >= 0)).slice(0, 15)
      .map(s => ({ id: s.key, name: s.name, section: s.section }));
    return send(res, 200, { matches });
  }

  if (p === '/api/request' && m === 'POST') {
    const b = await readBody(req), st = BY_KEY.get(String(b.id || ''));
    const nonce = String(b.nonce || '');
    if (!st) return fail(res, 404, 'Student not found.', 'no_student');
    if (nonce.length < 8 || nonce.length > 80) return fail(res, 400, 'Bad request.', 'bad');
    const r = state.requests[st.key] || (state.requests[st.key] = { t: Date.now(), nonces: [] });
    if (r.nonces.indexOf(nonce) < 0) { r.nonces.push(nonce); if (r.nonces.length > 5) r.nonces.shift(); }
    save();
    return send(res, 200, { ok: true, state: state.released[st.key] ? 'given' : 'requested' });
  }

  if (p === '/api/pin-status' && m === 'GET') {
    const st = BY_KEY.get(String(u.searchParams.get('id') || '')), nonce = String(u.searchParams.get('nonce') || '');
    const r = st && state.requests[st.key];
    if (!st || !r || r.nonces.indexOf(nonce) < 0) return fail(res, 404, 'Please request the PIN again.', 'no_request');
    return state.released[st.key] ? send(res, 200, { state: 'given', pin: pinFor(st.key) }) : send(res, 200, { state: 'requested' });
  }

  if (p === '/api/login' && m === 'POST') {
    const b = await readBody(req), st = BY_KEY.get(String(b.id || ''));
    if (!st) return fail(res, 404, 'Student not found.', 'no_student');
    const wait = lockedFor('s|' + st.key);
    if (wait) return fail(res, 429, 'Too many wrong tries. Please wait ' + wait + ' seconds.', 'locked');
    if (!state.released[st.key]) return fail(res, 403, 'Your teacher has not given you a PIN yet (or took it back). Please request it again.', 'not_given');
    if (!safeEq(String(b.pin || '').trim(), pinFor(st.key))) { failed('s|' + st.key); return fail(res, 401, 'Wrong PIN. Please type the PIN shown above.', 'wrong_pin'); }
    LIM.delete('s|' + st.key);
    return send(res, 200, { token: sign({ r: 's', k: st.key, d: state.date, v: state.versions[st.key] || 0 }), date: state.date, user: userView(st) });
  }

  if (p === '/api/me' && m === 'GET') {
    const st = authStudent(req);
    if (!st) return fail(res, 401, 'Please request today\'s PIN again.', 'expired');
    return send(res, 200, { date: state.date, user: userView(st) });
  }

  if (p === '/api/teacher/login' && m === 'POST') {
    const b = await readBody(req);
    if (!TEACHER_PASSWORD) return fail(res, 503, 'No teacher password is set yet. In Render, open your service > Environment, add TEACHER_PASSWORD, and save.', 'not_configured');
    const wait = lockedFor('teacher');
    if (wait) return fail(res, 429, 'Too many wrong tries. Please wait ' + wait + ' seconds.', 'locked');
    if (!safeEq(b.password || '', TEACHER_PASSWORD)) { failed('teacher'); return fail(res, 401, 'Wrong password.', 'wrong_password'); }
    LIM.delete('teacher');
    return send(res, 200, { token: sign({ r: 't', e: Date.now() + 12 * 3600 * 1000 }) });
  }

  if (p.startsWith('/api/teacher/')) {
    if (!authTeacher(req)) return fail(res, 401, 'Teacher session ended. Please log in again.', 'expired');

    if (p === '/api/teacher/overview' && m === 'GET') {
      return send(res, 200, {
        date: state.date,
        students: STUDENTS.map(s => {
          const rel = !!state.released[s.key], rq = state.requests[s.key];
          return { id: s.key, name: s.name, section: s.section, state: rel ? 'given' : (rq ? 'requested' : 'none'),
                   pin: rel ? pinFor(s.key) : null, requestedAt: rq ? rq.t : null,
                   blockedLessons: s.blockedLessons, blockedTopics: s.blockedTopics, extraCount: extraCount(s) };
        })
      });
    }
    if (p === '/api/teacher/give' && m === 'POST') {
      const b = await readBody(req), st = BY_KEY.get(String(b.id || ''));
      if (!st) return fail(res, 404, 'Student not found.', 'no_student');
      if (!state.released[st.key]) state.released[st.key] = { t: Date.now() };   // already given today? keep it: same PIN
      save();
      return send(res, 200, { pin: pinFor(st.key) });
    }
    if (p === '/api/teacher/give-many' && m === 'POST') {
      const b = await readBody(req), section = String(b.section || '');
      if (!section) return fail(res, 400, 'Choose one section first. This keeps the other sections closed.', 'need_section');
      const list = STUDENTS.filter(s => (s.section || '(no section)') === section && !state.released[s.key] && (b.mode === 'all' || state.requests[s.key]));
      list.forEach(s => { state.released[s.key] = { t: Date.now() }; });
      save();
      return send(res, 200, { given: list.length });
    }
    if (p === '/api/teacher/take' && m === 'POST') {
      const b = await readBody(req), st = BY_KEY.get(String(b.id || ''));
      if (!st) return fail(res, 404, 'Student not found.', 'no_student');
      delete state.released[st.key];
      state.versions[st.key] = (state.versions[st.key] || 0) + 1;   // old login and old PIN stop working
      save();
      return send(res, 200, { ok: true });
    }
  }
  return fail(res, 404, 'Not found.', 'not_found');
}

// ---------- static files ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
function serveStatic(req, res, u) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  let rel = decodeURIComponent(u.pathname); if (rel === '/') rel = '/index.html';
  let file = path.join(PUBLIC, path.normalize(rel));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      if (path.extname(rel)) { res.writeHead(404); return res.end('Not found'); }
      file = path.join(PUBLIC, 'index.html');
    }
    const ext = path.extname(file).toLowerCase(), base = path.basename(file);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff',
      'Cache-Control': (base === 'index.html' || base === 'sw.js') ? 'no-cache' : 'public, max-age=3600' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://localhost');
    if (u.pathname.startsWith('/api/')) return await api(req, res, u);
    return serveStatic(req, res, u);
  } catch (e) { console.error(e); try { fail(res, 500, 'Server error.', 'server'); } catch (x) {} }
}).listen(PORT, '0.0.0.0', () => console.log('Class server running on port ' + PORT + ' (date ' + today() + ', ' + STUDENTS.length + ' students)'));
