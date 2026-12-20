// ═══════════════════════════════════════════════════════════
// PrintoForms Pro — Cloudflare Worker (API)
// Frontend lives in /public (Cloudflare Pages); this Worker is the API.
//
// Binding (wrangler.toml):
//   D1 database  -> env.DB   (binding name must be "DB")
// Secrets / variables (Cloudflare dashboard -> Worker -> Settings -> Variables):
//   ADMIN_PASSWORD   first-time admin password (username "admin"). Once the admin saves new
//                    credentials in Account settings they live in D1 (hashed) and this is ignored.
//                    Locked out? Run in D1 console:  DELETE FROM app_kv WHERE k = 'admin_creds';
//   GAS_UPLOAD_URL   Apps Script /exec URL that stores uploaded photos in Drive
// Optional / legacy (only if you use direct Drive service-account uploads):
//   GOOGLE_SA_EMAIL, GOOGLE_SA_PRIVATE_KEY, DRIVE_ROOT_FOLDER_ID
// ═══════════════════════════════════════════════════════════

const ALLOW_PUBLIC_EDIT = true;

// ── CORS ────────────────────────────────────────────────────
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function jsonOut(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  });
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });

    let req = {};
    try {
      if (request.method === 'GET') {
        const url = new URL(request.url);
        const raw = url.searchParams.get('data');
        if (raw) req = JSON.parse(raw);
      } else {
        const raw = await request.text();
        if (raw) req = JSON.parse(raw);
      }
    } catch (e) {
      return jsonOut({ success: false, error: 'Bad request payload' });
    }

    const action = req.action || '';
    let result;
    try {
      const secret = credentialOf(action, req);
      if (secret) {
        if (request.method !== 'POST') return jsonOut({ success: false, error: 'Password requests must use POST' });
        const denied = await guardPassword(request, env, req.slug, secret);
        if (denied) return jsonOut({ success: false, error: denied });
      }
      switch (action) {
        case 'verifyAdmin':          result = await verifyAdmin(req, env); break;
        case 'adminLogin':           result = await adminLogin(request, env, req); break;
        case 'adminLogout':          result = await adminLogout(env, req.password); break;
        case 'getAdminProfile':      result = await getAdminProfile(env, req.password); break;
        case 'changeAdminCredentials': result = await changeAdminCredentials(request, env, req); break;
        case 'getForms':             result = await getForms(env, req.password); break;
        case 'getForm':              result = await getForm(env, req.slug, req.password); break;
        case 'createForm':           result = await createForm(env, req); break;
        case 'updateForm':           result = await updateForm(env, req); break;
        case 'deleteForm':           result = await deleteForm(env, req.slug, req.password); break;
        case 'clearSubmissions':     result = await clearSubmissions(env, req.slug, req.password); break;
        case 'toggleLock':           result = await toggleLock(env, req.slug, req.locked, req.password); break;
        case 'getFormStats':         result = await getFormStats(env, req.slug); break;
        case 'getSubmissions':       result = await getSubmissions(env, req.slug, req.deviceId, req.offset, req.limit); break;
        case 'getManagerSubmissions':result = await getManagerSubmissions(env, req.slug, req.managerPassword, req.offset, req.limit, req.deviceId); break;
        case 'getRecordsByRows':     result = await getRecordsByRows(env, req.slug, req.managerPassword, req.rows, req.deviceId); break;
        case 'searchSubmissions':    result = await searchSubmissions(env, req.slug, req.query, req.deviceId, req.password); break;
        case 'submitRecord':         result = await submitRecord(env, req.slug, req.values, req.deviceId); break;
        case 'updateRecord':         result = await updateRecord(env, req.slug, req.row, req.values, req.password, req.deviceId); break;
        case 'deleteRecord':         result = await deleteRecord(env, req.slug, req.row, req.password, req.deviceId); break;
        case 'uploadFile':           result = await proxyUploadFile(env, req); break;
        case 'getSheetUrl':          result = { success: true, url: '' }; break; // no spreadsheet anymore
        case 'exportCsv':            return await exportCsv(env, req.slug, req.password); // returns Response directly
        case 'getPublicDuplicates':  result = await getPublicDuplicates(env, req.slug, req.deviceId); break;
        case 'getDupCount':          result = await getDupCount(env, req.slug); break;
        case 'allotIds':             result = await allotIds(env, req); break;
        case 'getFieldCounts':       result = await getFieldCounts(env, req.slug); break;
        case 'checkSubmitDuplicate': result = await checkSubmitDuplicate(env, req.slug, req.values); break;
        case 'getPresets':           result = await getPresets(env); break;
        case 'savePresets':          result = await savePresetsAction(env, req.password, req.presets); break;
        default: result = { success: false, error: 'Unknown action: ' + action };
      }
    } catch (err) {
      result = { success: false, error: String(err && err.message || err) };
    }
    return jsonOut(result);
  },
};

// ─────────────────────────────────────────────────────────
// AUTH
// ─────────────────────────────────────────────────────────
// createForm/updateForm carry a NEW managerPassword as data, not as a login.
function credentialOf(action, req) {
  if (action === 'adminLogin') return '';   // has its own username+password check and rate limit
  const managerLogin = action === 'getManagerSubmissions' || action === 'getRecordsByRows';
  return String((managerLogin ? req.managerPassword : req.password) || '');
}

const MAX_FAILS = 10;
const BLOCK_MS = 15 * 60 * 1000;

// Returns '' when the password is right, otherwise the error to send.
// The attempt is recorded BEFORE checking, so parallel guesses also count.
let _failTableReady = false;
async function guardPassword(request, env, slug, secret) {
  // Admin session tokens are 64 random hex chars: unguessable, so no rate limit needed.
  if (/^[0-9a-f]{64}$/.test(secret)) return (await isAdminSecret(env, secret)) ? '' : 'SESSION_EXPIRED';
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const now = Date.now();
  if (!_failTableReady) {
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS auth_fails (id INTEGER PRIMARY KEY AUTOINCREMENT, ip TEXT NOT NULL, at INTEGER NOT NULL)').run();
    _failTableReady = true;
  }
  // 1) Is this IP already blocked?  (a read only — no writes)
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM auth_fails WHERE ip = ? AND at > ?').bind(ip, now - BLOCK_MS).first();
  if (n >= MAX_FAILS) return 'Too many wrong passwords. Try again after 15 minutes.';
  // 2) Right password → done, nothing is written.
  const ok = !!slug && secret === await getManagerPassword(env, slug);
  if (ok) return '';
  // 3) Wrong password → remember the failure (and tidy up old ones).
  await env.DB.batch([
    env.DB.prepare('DELETE FROM auth_fails WHERE at < ?').bind(now - BLOCK_MS),
    env.DB.prepare('INSERT INTO auth_fails (ip, at) VALUES (?, ?)').bind(ip, now)
  ]);
  return 'WRONG_PASSWORD';
}

async function verifyAdmin(req, env) {
  return { success: await isAdminSecret(env, req.password) };
}

// ─────────────────────────────────────────────────────────
// ADMIN LOGIN  (username + password → session token)
// The token is what the browser sends as `password` on every admin request.
// ─────────────────────────────────────────────────────────
const LOGIN_MAX_FAILS = 3;                 // wrong tries ...
const LOGIN_BLOCK_MS  = 60 * 1000;         // ... then blocked for 1 minute
const LOGIN_STALE_MS  = 10 * 60 * 1000;    // old wrong tries are forgotten after 10 min
const SESSION_MS      = 12 * 60 * 60 * 1000;   // sliding: every use extends it
const CREDS_KEY       = 'admin_creds';
let _authReady = false;

const _enc = new TextEncoder();
const _hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const _b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const _unb64 = str => Uint8Array.from(atob(str), c => c.charCodeAt(0));
async function sha256Hex(str) { return _hex(await crypto.subtle.digest('SHA-256', _enc.encode(str))); }
function safeEq(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', _enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
}
async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iter = 100000;   // Workers' maximum
  return iter + '$' + _b64(salt) + '$' + _b64(await pbkdf2(password, salt, iter));
}

async function ensureAuthTables(env) {
  if (_authReady) return;
  await env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS admin_sessions (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS login_guard (ip TEXT PRIMARY KEY, fails INTEGER NOT NULL, last_at INTEGER NOT NULL, blocked_until INTEGER NOT NULL DEFAULT 0)'),
  ]);
  _authReady = true;
}

async function getCreds(env) {
  const row = await env.DB.prepare('SELECT v FROM app_kv WHERE k = ?').bind(CREDS_KEY).first();
  if (!row) return null;
  try { const c = JSON.parse(row.v); return (c && c.user && c.hash) ? c : null; } catch (e) { return null; }
}

// True when username + password are right. Before the admin ever saves new credentials the
// login is username "admin" + the ADMIN_PASSWORD variable.
async function checkAdminCreds(env, username, password) {
  username = String(username || '').trim().toLowerCase();
  password = String(password || '');
  const creds = await getCreds(env);
  if (!creds) {
    const u = username === 'admin';
    const p = !!env.ADMIN_PASSWORD && safeEq(await sha256Hex(password), await sha256Hex(String(env.ADMIN_PASSWORD)));
    return u && p;
  }
  const [iter, salt, hash] = creds.hash.split('$');
  const got = _b64(await pbkdf2(password, _unb64(salt), +iter));
  const p = safeEq(got, hash);
  const u = safeEq(await sha256Hex(username), await sha256Hex(creds.user));
  return u && p;
}

// Is this string a live admin session token?
async function isAdminSecret(env, secret) {
  if (typeof secret !== 'string' || !/^[0-9a-f]{64}$/.test(secret)) return false;
  await ensureAuthTables(env);
  const h = await sha256Hex(secret);
  const now = Date.now();
  const row = await env.DB.prepare('SELECT expires_at FROM admin_sessions WHERE token_hash = ?').bind(h).first();
  if (!row || row.expires_at < now) return false;
  if (row.expires_at - now < SESSION_MS / 2) {
    await env.DB.prepare('UPDATE admin_sessions SET expires_at = ? WHERE token_hash = ?').bind(now + SESSION_MS, h).run();
  }
  return true;
}

// ── wrong-attempt limiter (per IP): 3 wrong tries → blocked for 1 minute ──
async function loginBlockedFor(env, ip) {
  const row = await env.DB.prepare('SELECT blocked_until FROM login_guard WHERE ip = ?').bind(ip).first();
  const now = Date.now();
  return (row && row.blocked_until > now) ? Math.ceil((row.blocked_until - now) / 1000) : 0;
}
// Records a wrong try. Returns { blockedFor (seconds, 0 = not blocked), left (tries remaining) }.
async function loginFailed(env, ip) {
  const now = Date.now();
  const row = await env.DB.prepare('SELECT fails, last_at FROM login_guard WHERE ip = ?').bind(ip).first();
  let fails = (row && now - row.last_at < LOGIN_STALE_MS) ? row.fails + 1 : 1;
  let blockedUntil = 0;
  if (fails >= LOGIN_MAX_FAILS) { blockedUntil = now + LOGIN_BLOCK_MS; fails = 0; }
  await env.DB.prepare(
    'INSERT INTO login_guard (ip, fails, last_at, blocked_until) VALUES (?,?,?,?) ' +
    'ON CONFLICT(ip) DO UPDATE SET fails=excluded.fails, last_at=excluded.last_at, blocked_until=excluded.blocked_until'
  ).bind(ip, fails, now, blockedUntil).run();
  return { blockedFor: blockedUntil ? Math.ceil(LOGIN_BLOCK_MS / 1000) : 0, left: LOGIN_MAX_FAILS - fails };
}
async function loginSucceeded(env, ip) {
  await env.DB.prepare('DELETE FROM login_guard WHERE ip = ?').bind(ip).run();
  await env.DB.prepare('DELETE FROM login_guard WHERE last_at < ?').bind(Date.now() - LOGIN_STALE_MS).run();
}

async function adminLogin(request, env, req) {
  if (request.method !== 'POST') return { success: false, error: 'Login must use POST' };
  await ensureAuthTables(env);
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const wait = await loginBlockedFor(env, ip);
  if (wait) return { success: false, error: 'TOO_MANY_ATTEMPTS', retryAfter: wait };

  if (!(await checkAdminCreds(env, req.username, req.password))) {
    const f = await loginFailed(env, ip);
    return f.blockedFor
      ? { success: false, error: 'TOO_MANY_ATTEMPTS', retryAfter: f.blockedFor }
      : { success: false, error: 'WRONG_LOGIN', attemptsLeft: f.left };
  }
  await loginSucceeded(env, ip);

  const token = _hex(crypto.getRandomValues(new Uint8Array(32)));
  const now = Date.now();
  await env.DB.prepare('DELETE FROM admin_sessions WHERE expires_at < ?').bind(now).run();
  await env.DB.prepare('INSERT INTO admin_sessions (token_hash, expires_at) VALUES (?, ?)').bind(await sha256Hex(token), now + SESSION_MS).run();
  const creds = await getCreds(env);
  return { success: true, token, username: creds ? creds.user : 'admin' };
}

async function adminLogout(env, token) {
  if (typeof token === 'string' && /^[0-9a-f]{64}$/.test(token)) {
    await ensureAuthTables(env);
    await env.DB.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
  }
  return { success: true };
}

async function getAdminProfile(env, token) {
  if (!(await isAdminSecret(env, token))) return { success: false, error: 'SESSION_EXPIRED' };
  const creds = await getCreds(env);
  return { success: true, username: creds ? creds.user : 'admin' };
}

// Change username and/or password. Needs the logged-in session AND the current password.
async function changeAdminCredentials(request, env, req) {
  if (request.method !== 'POST') return { success: false, error: 'Must use POST' };
  if (!(await isAdminSecret(env, req.password))) return { success: false, error: 'SESSION_EXPIRED' };
  await ensureAuthTables(env);
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const wait = await loginBlockedFor(env, ip);
  if (wait) return { success: false, error: 'TOO_MANY_ATTEMPTS', retryAfter: wait };

  const cur = await getCreds(env);
  const curUser = cur ? cur.user : 'admin';
  if (!(await checkAdminCreds(env, curUser, req.currentPassword))) {
    const f = await loginFailed(env, ip);
    return f.blockedFor
      ? { success: false, error: 'TOO_MANY_ATTEMPTS', retryAfter: f.blockedFor }
      : { success: false, error: 'WRONG_CURRENT_PASSWORD', attemptsLeft: f.left };
  }
  await loginSucceeded(env, ip);

  const newUser = String(req.newUsername || curUser).trim().toLowerCase();
  if (!/^[a-z0-9._@-]{3,32}$/.test(newUser)) return { success: false, error: 'Username must be 3–32 characters: letters, numbers . _ - @' };
  const newPass = String(req.newPassword || '');
  if (newPass && newPass.length < 8) return { success: false, error: 'New password must be at least 8 characters' };

  const hash = await hashPassword(newPass || String(req.currentPassword));
  await env.DB.prepare(
    'INSERT INTO app_kv (k, v, updated_at) VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, updated_at=excluded.updated_at'
  ).bind(CREDS_KEY, JSON.stringify({ user: newUser, hash }), new Date().toISOString()).run();
  // every other logged-in browser must sign in again with the new details
  await env.DB.prepare('DELETE FROM admin_sessions WHERE token_hash != ?').bind(await sha256Hex(req.password)).run();
  return { success: true, username: newUser };
}

async function getManagerPassword(env, slug) {
  const row = await env.DB.prepare('SELECT manager_password FROM forms WHERE slug = ?').bind(slug).first();
  return row ? row.manager_password : null;
}

// ─────────────────────────────────────────────────────────
// FIELD PRESETS — one shared row for the whole account, so presets sync
// across every admin device instead of living in one browser's localStorage.
// Stored in a tiny generic key/value table (app_kv) rather than its own
// dedicated table, since it's a single JSON blob with no relational shape.
// Run once against your D1 database before using this:
//   CREATE TABLE IF NOT EXISTS app_kv (
//     k TEXT PRIMARY KEY, v TEXT NOT NULL, updated_at TEXT NOT NULL
//   );
// ─────────────────────────────────────────────────────────
const PRESETS_KV_KEY = 'field_presets';

async function getPresets(env) {
  const row = await env.DB.prepare('SELECT v, updated_at FROM app_kv WHERE k=?').bind(PRESETS_KV_KEY).first();
  if (!row) return { success: true, presets: [], updatedAt: null };
  let presets = [];
  try { presets = JSON.parse(row.v || '[]'); } catch (e) {}
  return { success: true, presets, updatedAt: row.updated_at };
}

async function savePresetsAction(env, password, presets) {
  if (!(await isAdminSecret(env, password))) return { success: false, error: 'Invalid password' };
  const json = JSON.stringify(Array.isArray(presets) ? presets : []);
  const now = new Date().toISOString();
  await env.DB.prepare(
    'INSERT INTO app_kv (k, v, updated_at) VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, updated_at=excluded.updated_at'
  ).bind(PRESETS_KV_KEY, json, now).run();
  return { success: true, updatedAt: now };
}

// ─────────────────────────────────────────────────────────
// FORMS
// ─────────────────────────────────────────────────────────
function rowToForm(row) {
  let fields = [];
  try { fields = JSON.parse(row.fields_json || '[]'); } catch (e) {}
  return {
    slug: row.slug, title: row.title,
    def: {
      description: row.description, fields,
      renameFieldId: row.rename_field_id, logoText: row.logo_text,
      accentColor: row.accent_color, hideBranding: !!row.hide_branding,
      publicMode: false,   // Public Mode was removed — every form is private
    },
    locked: !!row.locked, count: row.submission_count, createdAt: row.created_at,
  };
}

// One-time, automatic upgrade of the database (safe to run more than once, nothing to do by hand):
//  • forms.last_entry_at  — remembered at submit time, so the dashboard no longer scans every submission
//  • drops idx_sub_slug   — redundant (idx_sub_slug_id already covers "all rows of a form"); one fewer write per submit
let _schemaReady = false;
async function ensureSchema(env) {
  if (_schemaReady) return;
  const info = await env.DB.prepare('PRAGMA table_info(forms)').all();
  if (!(info.results || []).some(c => c.name === 'last_entry_at')) {
    try {
      await env.DB.prepare("ALTER TABLE forms ADD COLUMN last_entry_at TEXT NOT NULL DEFAULT ''").run();
      await env.DB.prepare("UPDATE forms SET last_entry_at = COALESCE((SELECT MAX(created_at) FROM submissions s WHERE s.slug = forms.slug), '')").run();
    } catch (e) { /* another request added it first */ }
    try { await env.DB.prepare('DROP INDEX IF EXISTS idx_sub_slug').run(); } catch (e) {}
  }
  _schemaReady = true;
}

async function getForms(env, password) {
  if (!password || !(await isAdminSecret(env, password))) return { success: false, error: 'Invalid password' };
  await ensureSchema(env);
  const { results } = await env.DB.prepare('SELECT * FROM forms ORDER BY created_at DESC').all();
  const forms = (results || []).map(r => ({ ...rowToForm(r), lastEntryAt: r.last_entry_at || '' }));
  return { success: true, forms };
}

async function getForm(env, slug, adminToken) {
  if (!slug) return { success: false, error: 'No slug provided' };
  const row = await env.DB.prepare('SELECT * FROM forms WHERE slug = ?').bind(slug).first();
  if (!row) return { success: false, error: 'Form not found: ' + slug };
  const f = rowToForm(row);
  const out = {
    success: true, slug: f.slug, title: f.title, def: f.def, locked: f.locked,
    hasManagerPassword: !!(row.manager_password && row.manager_password.length > 0),
  };
  // Only a logged-in admin gets the manager password back (so the edit form can show it).
  if (adminToken && await isAdminSecret(env, adminToken)) out.managerPassword = row.manager_password || '';
  return out;
}

async function createForm(env, req) {
  if (!(await isAdminSecret(env, req.password))) return { success: false, error: 'Invalid password' };
  const slug = (req.slug || '').toLowerCase().trim();
  if (!slug || !/^[a-z0-9-]+$/.test(slug))
    return { success: false, error: 'Invalid slug — use only lowercase letters, numbers, hyphens' };
  const exists = await env.DB.prepare('SELECT 1 FROM forms WHERE slug = ?').bind(slug).first();
  if (exists) return { success: false, error: 'A form with this URL slug already exists' };

  await env.DB.prepare(`
    INSERT INTO forms (slug, title, description, fields_json, rename_field_id, logo_text,
      accent_color, hide_branding, public_mode, manager_password, locked, submission_count, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,0,0,?)
  `).bind(
    slug, req.title || slug, req.description || '', JSON.stringify(req.fields || []),
    req.renameFieldId || '', req.logoText || '', req.accentColor || '#2563eb',
    req.hideBranding ? 1 : 0, 0, req.managerPassword || '', new Date().toISOString()
  ).run();

  return { success: true, slug };
}

async function updateForm(env, req) {
  if (!(await isAdminSecret(env, req.password))) return { success: false, error: 'Invalid password' };
  const row = await env.DB.prepare('SELECT * FROM forms WHERE slug = ?').bind(req.slug).first();
  if (!row) return { success: false, error: 'Form not found' };

  const next = {
    title: req.title !== undefined ? req.title : row.title,
    description: req.description !== undefined ? req.description : row.description,
    fields_json: req.fields !== undefined ? JSON.stringify(req.fields) : row.fields_json,
    rename_field_id: req.renameFieldId !== undefined ? req.renameFieldId : row.rename_field_id,
    logo_text: req.logoText !== undefined ? req.logoText : row.logo_text,
    accent_color: req.accentColor !== undefined ? req.accentColor : row.accent_color,
    hide_branding: req.hideBranding !== undefined ? (req.hideBranding ? 1 : 0) : row.hide_branding,
    public_mode: 0,
    manager_password: req.managerPassword !== undefined ? String(req.managerPassword || '') : row.manager_password,
  };

  await env.DB.prepare(`
    UPDATE forms SET title=?, description=?, fields_json=?, rename_field_id=?, logo_text=?,
      accent_color=?, hide_branding=?, public_mode=?, manager_password=? WHERE slug=?
  `).bind(next.title, next.description, next.fields_json, next.rename_field_id, next.logo_text,
    next.accent_color, next.hide_branding, next.public_mode, next.manager_password, req.slug).run();

  // The stored dup_key on each submission is a snapshot computed from the
  // field list that existed at submission time. If the fields changed here
  // (added/removed/reordered), the "first 4 non-list fields" that make up
  // the dup key may now be different fields entirely — leaving every old
  // submission's dup_key stale and no longer comparable to freshly-computed
  // keys. That mismatch is what let genuine duplicates silently go
  // undetected (0 duplicates reported) while still looking identical to a
  // human reading the answers. Recompute and persist dup_key for every
  // existing submission whenever the field definitions change.
  if (req.fields !== undefined) {
    await recomputeDupKeysForSlug(env, req.slug, req.fields);
  }

  return { success: true };
}

async function recomputeDupKeysForSlug(env, slug, fields) {
  const { results } = await env.DB.prepare('SELECT id, values_json, dup_key FROM submissions WHERE slug=?').bind(slug).all();
  if (!results || !results.length) return;
  const stmts = [];
  for (const r of results) {
    let values = {};
    try { values = JSON.parse(r.values_json || '{}'); } catch (e) {}
    const dupKey = computeDupKey(fields, values);
    // Skip rows whose key did not change: saves database writes (quota).
    if ((r.dup_key || '') !== dupKey) stmts.push(env.DB.prepare('UPDATE submissions SET dup_key=? WHERE id=?').bind(dupKey, r.id));
  }
  if (!stmts.length) return;
  const CHUNK = 50;
  for (let i = 0; i < stmts.length; i += CHUNK) {
    await env.DB.batch(stmts.slice(i, i + CHUNK));
  }
}

// Deletes every entry of ONE form but keeps the form itself (fields, settings, link, passwords),
// so the same form can be reused for the next year / batch. Admin password required.
// (Photos already stored in Google Drive are not touched.)
async function clearSubmissions(env, slug, password) {
  if (!(await isAdminSecret(env, password))) return { success: false, error: 'Invalid password' };
  const form = await env.DB.prepare('SELECT slug FROM forms WHERE slug = ?').bind(slug).first();
  if (!form) return { success: false, error: 'Form not found' };
  const del = await env.DB.prepare('DELETE FROM submissions WHERE slug = ?').bind(slug).run();
  await env.DB.prepare('UPDATE forms SET submission_count = 0 WHERE slug = ?').bind(slug).run();
  return { success: true, deleted: (del.meta && del.meta.changes) || 0 };
}

async function deleteForm(env, slug, password) {
  if (!(await isAdminSecret(env, password))) return { success: false, error: 'Invalid password' };
  const row = await env.DB.prepare('SELECT slug FROM forms WHERE slug = ?').bind(slug).first();
  if (!row) return { success: false, error: 'Form not found' };
  // Item 9: deleting a form deletes all its submissions too.
  await env.DB.prepare('DELETE FROM submissions WHERE slug = ?').bind(slug).run();
  await env.DB.prepare('DELETE FROM forms WHERE slug = ?').bind(slug).run();
  return { success: true };
}

async function toggleLock(env, slug, locked, password) {
  if (!(await isAdminSecret(env, password))) return { success: false, error: 'Invalid password' };
  const res = await env.DB.prepare('UPDATE forms SET locked = ? WHERE slug = ?')
    .bind(locked === true || locked === 'true' ? 1 : 0, slug).run();
  if (!res.meta.changes) return { success: false, error: 'Form not found' };
  return { success: true };
}

async function getFormStats(env, slug) {
  if (!slug) return { success: false, error: 'No slug' };
  const row = await env.DB.prepare('SELECT submission_count FROM forms WHERE slug = ?').bind(slug).first();
  return { success: true, total: row ? row.submission_count : 0 };
}

// ─────────────────────────────────────────────────────────
// SUBMISSIONS
// ─────────────────────────────────────────────────────────
// Duplicate check fields. If the admin ticked any fields (f.dupKey) exactly those
// are compared together; otherwise the original rule applies (first 4 plain fields).
// Photo and Unique ID fields are never part of the key.
function isIdField(f) { return (f.type || '').includes('UNIQUE_ID'); }
function dupKeyFieldsOf(defFields) {
  const usable = defFields.filter(f => !isIdField(f) && !(f.type || '').includes('FILE_UPLOAD'));
  const chosen = usable.filter(f => f.dupKey === true);
  if (chosen.length) return chosen;
  return usable
    .filter(f => !['LIST', 'MULTIPLE_CHOICE', 'CHECKBOX'].some(t => (f.type || '').includes(t)))
    .slice(0, 4);
}
function dupNorm(val, fieldType) {
  if (!val) return '';
  const v = String(val).trim().replace(/\s+/g, ' ').toLowerCase();
  if (fieldType && fieldType.includes('DATE') && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const [y, m, d] = v.split('-'); return d + '/' + m + '/' + y;
  }
  return v;
}
function computeDupKey(defFields, valuesObj) {
  const keyFields = dupKeyFieldsOf(defFields);
  if (!keyFields.length) return '';
  const key = keyFields.map(f => dupNorm(valuesObj ? valuesObj[f.id] : '', f.type)).join('|');
  return key.replace(/\|/g, '').trim() ? key : '';
}

// Client-side NUMBER inputs filter what can be typed/pasted — but that's
// only true for the specific input the browser renders, and only if the
// person goes through that input at all. It was quietly NOT true for one
// of the edit paths before (a plain text input with no filter at all), so
// a pasted "+91 99463 73639" went straight into the database untouched
// there, while the same paste on the submit form got stripped down to bare
// digits — two different stored shapes for the same number depending only
// on which screen was used. A client fix for that one input closes today's
// gap, but the only way this can't silently reopen (a different screen, a
// future bulk-import feature, a direct API call) is to normalize here too,
// right before anything is written. By request, the preserved format is
// "whatever was pasted" — digits, a leading "+", spaces and hyphens are all
// kept as-is; only characters that couldn't be part of a phone/ID number
// (letters, stray punctuation) are stripped.
function sanitizeValuesByType(defFields, valuesObj) {
  if (!valuesObj || typeof valuesObj !== 'object') return valuesObj;
  const out = { ...valuesObj };
  for (const f of (defFields || [])) {
    if ((f.type || '').includes('NUMBER') && out[f.id] != null) {
      out[f.id] = String(out[f.id]).replace(/[^0-9+\-\s]/g, '');
    }
  }
  return out;
}

function recordFromRow(row, defFields, isOwn) {
  let values = {};
  try { values = JSON.parse(row.values_json || '{}'); } catch (e) {}
  const answers = defFields.map(f => (values[f.id] !== undefined && values[f.id] !== null) ? String(values[f.id]) : '');
  return { row: row.id, timestamp: new Date(row.created_at).getTime() || 0, answers, isOwn };
}

async function getFormFields(env, slug) {
  const row = await env.DB.prepare('SELECT fields_json, public_mode FROM forms WHERE slug = ?').bind(slug).first();
  if (!row) return { fields: [], publicMode: false };
  let fields = [];
  try { fields = JSON.parse(row.fields_json || '[]'); } catch (e) {}
  return { fields, publicMode: false };
}

async function getSubmissions(env, slug, deviceId, offset, limit) {
  offset = Math.max(0, parseInt(offset, 10) || 0);
  limit = Math.min(1000, Math.max(1, parseInt(limit, 10) || 50));

  const formRow = await env.DB.prepare('SELECT submission_count, fields_json, public_mode FROM forms WHERE slug = ?').bind(slug).first();
  if (!formRow) return { success: true, records: [], headers: [], total: 0, ownCount: 0, hasMore: false };

  let fields = [];
  try { fields = JSON.parse(formRow.fields_json || '[]'); } catch (e) {}
  const headers = fields.map(f => f.title);
  const total = formRow.submission_count;

  if (false) {   // Public Mode removed — private behaviour only
    const { results } = await env.DB.prepare(
      'SELECT * FROM submissions WHERE slug = ? ORDER BY id DESC LIMIT ? OFFSET ?'
    ).bind(slug, limit + 1, offset).all();
    const hasMore = results.length > limit;
    const page = results.slice(0, limit);
    const records = page.map(r => recordFromRow(r, fields, !!(deviceId && r.device_id === deviceId)));
    let ownCount = 0;
    if (deviceId) {
      const c = await env.DB.prepare('SELECT COUNT(*) as n FROM submissions WHERE slug=? AND device_id=?').bind(slug, deviceId).first();
      ownCount = c ? c.n : 0;
    }
    return { success: true, records, headers, total, ownCount, hasMore };
  }

  // Private mode: caller only ever sees their own rows
  if (!deviceId) return { success: true, records: [], headers, total, ownCount: 0, hasMore: false };
  const { results } = await env.DB.prepare(
    'SELECT * FROM submissions WHERE slug = ? AND device_id = ? ORDER BY id DESC LIMIT ? OFFSET ?'
  ).bind(slug, deviceId, limit + 1, offset).all();
  const hasMore = results.length > limit;
  const page = results.slice(0, limit);
  const ownCountRow = await env.DB.prepare('SELECT COUNT(*) as n FROM submissions WHERE slug=? AND device_id=?').bind(slug, deviceId).first();
  const records = page.map(r => recordFromRow(r, fields, true));
  return { success: true, records, headers, total, ownCount: ownCountRow ? ownCountRow.n : 0, hasMore };
}

async function getManagerSubmissions(env, slug, managerPassword, offset, limit, deviceId) {
  if (!slug) return { success: false, error: 'No slug' };
  if (!managerPassword) return { success: false, error: 'WRONG_PASSWORD' };

  const isAdmin = await isAdminSecret(env, managerPassword);
  if (!isAdmin) {
    const stored = await getManagerPassword(env, slug);
    if (stored === null) return { success: false, error: 'Form not found' };
    if (!stored || stored !== managerPassword) return { success: false, error: 'WRONG_PASSWORD' };
  }

  offset = Math.max(0, parseInt(offset, 10) || 0);
  limit = Math.min(1000, Math.max(1, parseInt(limit, 10) || 50));

  const formRow = await env.DB.prepare('SELECT submission_count, fields_json FROM forms WHERE slug = ?').bind(slug).first();
  if (!formRow) return { success: true, records: [], headers: [], total: 0, hasMore: false, isManagerMode: true };
  let fields = [];
  try { fields = JSON.parse(formRow.fields_json || '[]'); } catch (e) {}
  const headers = fields.map(f => f.title);
  const total = formRow.submission_count;

  const { results } = await env.DB.prepare(
    'SELECT * FROM submissions WHERE slug = ? ORDER BY id DESC LIMIT ? OFFSET ?'
  ).bind(slug, limit + 1, offset).all();
  const hasMore = results.length > limit;
  const page = results.slice(0, limit);
  // isOwn is the REAL ownership (this device submitted it). isManagerEntry only says "full data, not blurred".
  const records = page.map(r => ({ ...recordFromRow(r, fields, !!(deviceId && r.device_id === deviceId)), isManagerEntry: true }));
  return { success: true, records, headers, total, hasMore, isManagerMode: true };
}

// Fetches ONLY the given row ids (primary-key lookups, so D1 reads just those
// rows). Used by the admin "Duplicate Entries" popup: the page only has the
// newest ~50 entries loaded, while duplicate groups can contain older rows —
// those used to show up as blank cards because their data was never fetched.
async function getRecordsByRows(env, slug, managerPassword, rows, deviceId) {
  if (!slug) return { success: false, error: 'No slug' };
  if (!managerPassword) return { success: false, error: 'WRONG_PASSWORD' };

  const isAdmin = await isAdminSecret(env, managerPassword);
  if (!isAdmin) {
    const stored = await getManagerPassword(env, slug);
    if (stored === null) return { success: false, error: 'Form not found' };
    if (!stored || stored !== managerPassword) return { success: false, error: 'WRONG_PASSWORD' };
  }

  const ids = [...new Set((Array.isArray(rows) ? rows : []).map(n => parseInt(n, 10)).filter(n => Number.isInteger(n)))].slice(0, 200);
  if (!ids.length) return { success: true, records: [] };

  const { fields } = await getFormFields(env, slug);
  const ph = ids.map(() => '?').join(',');
  const { results } = await env.DB.prepare(
    `SELECT * FROM submissions WHERE slug = ? AND id IN (${ph})`
  ).bind(slug, ...ids).all();
  const records = (results || []).map(r => ({ ...recordFromRow(r, fields, !!(deviceId && r.device_id === deviceId)), isManagerEntry: true }));
  return { success: true, records };
}


async function searchSubmissions(env, slug, query, deviceId, password) {
  if (!slug || !query) return { success: true, records: [], headers: [] };
  const { fields, publicMode } = await getFormFields(env, slug);
  const headers = fields.map(f => f.title);
  const q = String(query).toLowerCase().trim();

  // Public forms let anyone search every entry, not just their own device's —
  // otherwise this fallback (used when a match sits beyond the currently
  // loaded page) silently stayed scoped to "mine only" even with public
  // mode on, which is the same visibility bug as the main entries list.
  let stmt, results;
  // Private form: only the admin / form manager may search every entry.
  let canSeeAll = publicMode;
  if (!canSeeAll && password) {
    canSeeAll = (await isAdminSecret(env, password)) || password === (await getManagerPassword(env, slug));
  }
  if (!canSeeAll) {
    if (!deviceId) return { success: true, records: [], headers };
    ({ results } = await env.DB.prepare('SELECT * FROM submissions WHERE slug=? AND device_id=? ORDER BY id DESC').bind(slug, deviceId).all());
  } else {
    ({ results } = await env.DB.prepare('SELECT * FROM submissions WHERE slug=? ORDER BY id DESC').bind(slug).all());
  }

  const records = [];
  for (const row of (results || [])) {
    const rec = recordFromRow(row, fields, !!(deviceId && row.device_id === deviceId));
    if (rec.answers.some(a => a.toLowerCase().includes(q))) records.push(rec);
  }
  return { success: true, records, headers };
}

async function submitRecord(env, slug, valuesObj, deviceId) {
  const formRow = await env.DB.prepare('SELECT locked, fields_json FROM forms WHERE slug=?').bind(slug).first();
  if (!formRow) return { success: false, error: 'Form not found' };
  if (formRow.locked) return { success: false, error: 'This form is currently closed for submissions.' };

  let fields = [];
  try { fields = JSON.parse(formRow.fields_json || '[]'); } catch (e) {}
  const cleanValues = sanitizeValuesByType(fields, valuesObj);
  // Unique IDs are only ever written by the admin "Allot IDs" action.
  for (const f of fields) if (isIdField(f)) delete cleanValues[f.id];
  const dupKey = computeDupKey(fields, cleanValues);
  const now = new Date().toISOString();

  await ensureSchema(env);
  // One round trip: add the entry, bump the counter + last-entry time, and read the new total back.
  const [ins, upd] = await env.DB.batch([
    env.DB.prepare('INSERT INTO submissions (slug, device_id, values_json, dup_key, created_at) VALUES (?,?,?,?,?)')
      .bind(slug, deviceId || '', JSON.stringify(cleanValues || {}), dupKey, now),
    env.DB.prepare('UPDATE forms SET submission_count = submission_count + 1, last_entry_at = ? WHERE slug = ? RETURNING submission_count')
      .bind(now, slug)
  ]);
  const newId = ins.meta.last_row_id;
  const updRow = (upd.results || [])[0];

  return { success: true, row: newId, total: updRow ? updRow.submission_count : 0 };
}

async function updateRecord(env, slug, row, valuesObj, password, deviceId) {
  const isAdmin = await isAdminSecret(env, password);
  let isManager = false;
  if (!isAdmin && password) {
    const stored = await getManagerPassword(env, slug);
    isManager = !!(stored && stored === password);
  }

  if (!isAdmin && !isManager) {
    const formRow = await env.DB.prepare('SELECT locked FROM forms WHERE slug=?').bind(slug).first();
    const isPublicMode = false;
    if (!isPublicMode && ALLOW_PUBLIC_EDIT) {
      const sub = await env.DB.prepare('SELECT device_id FROM submissions WHERE id=? AND slug=?').bind(row, slug).first();
      if (!sub || !deviceId || sub.device_id !== deviceId) return { success: false, error: 'You can only edit your own entries.' };
    } else if (!isPublicMode && !ALLOW_PUBLIC_EDIT) {
      return { success: false, error: 'Invalid password' };
    }
    if (formRow && formRow.locked) return { success: false, error: 'Editing is currently disabled for this form.' };
  }

  const sub = await env.DB.prepare('SELECT values_json FROM submissions WHERE id=? AND slug=?').bind(row, slug).first();
  if (!sub) return { success: false, error: 'Record not found' };
  let values = {};
  try { values = JSON.parse(sub.values_json || '{}'); } catch (e) {}
  const { fields: defFields } = await getFormFields(env, slug);
  const idIds = new Set(defFields.filter(isIdField).map(f => f.id));
  if (valuesObj && typeof valuesObj === 'object') {
    for (const [k, v] of Object.entries(valuesObj)) { if (!idIds.has(k)) values[k] = v || ''; }
  }

  // dup_key must be recomputed here too — otherwise editing a submission's
  // answers (e.g. to match another entry) leaves the old dup_key in place,
  // so server-side duplicate checks silently miss the now-identical data
  // even though it displays as a duplicate on the client (which recomputes
  // the key fresh from the current answers instead of trusting the DB).
  const { fields } = await getFormFields(env, slug);
  values = sanitizeValuesByType(fields, values);
  const dupKey = computeDupKey(fields, values);

  await env.DB.prepare('UPDATE submissions SET values_json=?, dup_key=? WHERE id=? AND slug=?')
    .bind(JSON.stringify(values), dupKey, row, slug).run();

  return { success: true };
}

async function deleteRecord(env, slug, row, password, deviceId) {
  const isAdmin = await isAdminSecret(env, password);
  let isManager = false;
  if (!isAdmin && password) {
    const stored = await getManagerPassword(env, slug);
    isManager = !!(stored && stored === password);
  }

  if (!isAdmin && !isManager) {
    const isPublicMode = false;
    if (!isPublicMode && ALLOW_PUBLIC_EDIT) {
      const sub = await env.DB.prepare('SELECT device_id FROM submissions WHERE id=? AND slug=?').bind(row, slug).first();
      if (!sub || !deviceId || sub.device_id !== deviceId) return { success: false, error: 'You can only delete your own entries.' };
    } else if (!isPublicMode && !ALLOW_PUBLIC_EDIT) {
      return { success: false, error: 'Invalid password' };
    }
  }

  const res = await env.DB.prepare('DELETE FROM submissions WHERE id=? AND slug=?').bind(row, slug).run();
  if (!res.meta.changes) return { success: false, error: 'Record not found' };

  await env.DB.prepare('UPDATE forms SET submission_count = MAX(0, submission_count - 1) WHERE slug = ?').bind(slug).run();
  const totalRow = await env.DB.prepare('SELECT submission_count FROM forms WHERE slug=?').bind(slug).first();
  return { success: true, total: totalRow ? totalRow.submission_count : 0 };
}

// ─────────────────────────────────────────────────────────
// DUPLICATES / FIELD COUNTS
// ─────────────────────────────────────────────────────────
async function getPublicDuplicates(env, slug, deviceId) {
  const { results } = await env.DB.prepare(
    `SELECT dup_key, id, device_id FROM submissions WHERE slug=? AND dup_key != '' ORDER BY dup_key`
  ).bind(slug).all();
  const byKey = {};
  for (const r of results || []) (byKey[r.dup_key] ||= []).push(r);
  const groups = [];
  let totalDups = 0;
  for (const k in byKey) {
    if (byKey[k].length > 1) {
      groups.push(byKey[k].map(item => ({ row: item.id, isOwn: !!(deviceId && item.device_id === deviceId) })));
      totalDups += byKey[k].length;
    }
  }
  return { success: true, groups, totalDups };
}

// ════════════════════════════════════════════════════════
// UNIQUE ID ALLOTMENT (admin only)
// ════════════════════════════════════════════════════════
function escRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// Pure planning step (no database access) so it can be tested on its own.
function planIdAllotment(rows, cfg) {
  const { fieldId, prefix, suffix, startNum, width, step, mode, orderBy, restartBy } = cfg;
  const head = g => prefix + (restartBy && g ? g + '-' : '');
  const fmt = (g, n) => head(g) + String(n).padStart(width, '0') + suffix;
  const items = rows.map((r, idx) => {
    const v = r.values || {};
    return { id: r.id, idx, cur: String(v[fieldId] == null ? '' : v[fieldId]).trim(),
             group: restartBy ? String(v[restartBy] == null ? '' : v[restartBy]).trim() : '',
             key: orderBy ? String(v[orderBy] == null ? '' : v[orderBy]).trim() : '' };
  });
  if (orderBy) {
    items.sort((a, b) => {
      if (!a.key !== !b.key) return a.key ? -1 : 1;                 // empty values last
      const c = a.key.localeCompare(b.key, undefined, { numeric: true, sensitivity: 'base' });
      return c || a.idx - b.idx;
    });
  }
  const groups = new Map();
  for (const it of items) { if (!groups.has(it.group)) groups.set(it.group, []); groups.get(it.group).push(it); }

  const changes = [];
  let kept = 0, otherFormat = 0;
  const taken = new Set(items.filter(i => i.cur).map(i => i.cur));
  for (const [g, list] of groups) {
    if (mode === 'all') {
      let n = startNum;
      for (const it of list) { const val = fmt(g, n); n += step; if (it.cur !== val) changes.push({ id: it.id, value: val }); }
    } else {
      const re = new RegExp('^' + escRe(head(g)) + '(\\d+)' + escRe(suffix) + '$');
      let max = null;
      for (const it of list) {
        if (!it.cur) continue;
        kept++;
        const m = re.exec(it.cur);
        if (m) { const num = parseInt(m[1], 10); if (max === null || num > max) max = num; } else otherFormat++;
      }
      let n = max === null ? startNum : max + step;
      for (const it of list) {
        if (it.cur) continue;
        const val = fmt(g, n); n += step;
        if (taken.has(val)) return { error: 'ID ' + val + ' is already used by another entry. Use Reallot all.' };
        taken.add(val);
        changes.push({ id: it.id, value: val });
      }
    }
  }
  if (mode === 'all') {
    const seen = new Set();
    for (const c of changes) { if (seen.has(c.value)) return { error: 'Duplicate ID generated: ' + c.value }; seen.add(c.value); }
  }
  return { changes, kept, otherFormat, total: items.length, withId: items.filter(i => i.cur).length };
}

async function allotIds(env, req) {
  if (!(await isAdminSecret(env, req.password))) return { success: false, error: 'WRONG_PASSWORD' };
  const slug = req.slug;
  const { fields } = await getFormFields(env, slug);
  const idField = fields.find(f => f.id === req.fieldId && isIdField(f));
  if (!idField) return { success: false, error: 'Unique ID field not found' };

  const startStr = String(req.start == null ? '1' : req.start).trim();
  if (!/^\d{1,9}$/.test(startStr)) return { success: false, error: 'Start number must be digits only, e.g. 0001' };
  const step = Math.floor(Number(req.step || 1));
  if (!(step >= 1 && step <= 1000)) return { success: false, error: 'Step must be between 1 and 1000' };
  const okField = id => !id || fields.some(f => f.id === id && !(f.type || '').includes('FILE_UPLOAD') && !isIdField(f));
  if (!okField(req.orderBy) || !okField(req.restartBy)) return { success: false, error: 'Invalid order/restart field' };
  const cfg = {
    fieldId: idField.id,
    prefix: String(req.prefix || '').slice(0, 30), suffix: String(req.suffix || '').slice(0, 30),
    startNum: parseInt(startStr, 10), width: startStr.length, step,
    mode: req.mode === 'all' ? 'all' : 'new',
    orderBy: req.orderBy || '', restartBy: req.restartBy || '',
  };

  const { results } = await env.DB.prepare('SELECT id, values_json FROM submissions WHERE slug=? ORDER BY created_at, id').bind(slug).all();
  const rows = (results || []).map(r => {
    let values = {};
    try { values = JSON.parse(r.values_json || '{}'); } catch (e) {}
    return { id: r.id, values };
  });
  const plan = planIdAllotment(rows, cfg);
  if (plan.error) return { success: false, error: plan.error };

  const dup = await getDupCount(env, slug);
  const info = {
    total: plan.total, toAssign: plan.changes.length, withId: plan.withId, kept: plan.kept, otherFormat: plan.otherFormat,
    first: plan.changes.length ? plan.changes[0].value : '', last: plan.changes.length ? plan.changes[plan.changes.length - 1].value : '',
    dupGroups: dup.groupCount || 0,
  };
  if (req.dryRun) return { success: true, dryRun: true, ...info };

  const safeId = /^[A-Za-z0-9_-]+$/.test(cfg.fieldId);
  const stmts = plan.changes.map(c => {
    if (safeId) {
      return env.DB.prepare('UPDATE submissions SET values_json=json_set(values_json, ?, ?) WHERE id=? AND slug=?')
        .bind('$."' + cfg.fieldId + '"', c.value, c.id, slug);
    }
    const row = rows.find(r => r.id === c.id);
    return env.DB.prepare('UPDATE submissions SET values_json=? WHERE id=? AND slug=?')
      .bind(JSON.stringify({ ...row.values, [cfg.fieldId]: c.value }), c.id, slug);
  });
  const CHUNK = 50;
  for (let i = 0; i < stmts.length; i += CHUNK) await env.DB.batch(stmts.slice(i, i + CHUNK));
  return { success: true, dryRun: false, ...info };
}

async function getDupCount(env, slug) {
  const { results } = await env.DB.prepare(
    `SELECT dup_key, COUNT(*) as n FROM submissions WHERE slug=? AND dup_key != '' GROUP BY dup_key HAVING n > 1`
  ).bind(slug).all();
  let groupCount = 0, totalDups = 0;
  for (const r of results || []) { groupCount++; totalDups += r.n; }
  return { success: true, groupCount, totalDups };
}

async function checkSubmitDuplicate(env, slug, valuesObj) {
  const { fields } = await getFormFields(env, slug);
  const dupKey = computeDupKey(fields, valuesObj);
  if (!dupKey) return { success: true, matches: [] };
  const { results } = await env.DB.prepare('SELECT * FROM submissions WHERE slug=? AND dup_key=?').bind(slug, dupKey).all();
  const matches = (results || []).map(r => recordFromRow(r, fields, false));
  return { success: true, matches };
}

async function getFieldCounts(env, slug) {
  if (!slug) return { success: false, error: 'No slug' };
  const { fields } = await getFormFields(env, slug);
  const choiceFields = fields.filter(f => {
    const t = (f.type || '').toUpperCase();
    return t.includes('LIST') || t.includes('MULTIPLE_CHOICE') || t.includes('CHECKBOX');
  });
  if (!choiceFields.length) return { success: true, counts: {} };

  const { results } = await env.DB.prepare('SELECT values_json FROM submissions WHERE slug=?').bind(slug).all();
  const counts = {};
  choiceFields.forEach(f => counts[f.id] = {});
  for (const row of (results || [])) {
    let values = {};
    try { values = JSON.parse(row.values_json || '{}'); } catch (e) { continue; }
    choiceFields.forEach(f => {
      const val = values[f.id];
      if (val === undefined || val === null || val === '') return;
      const v = String(val).trim();
      if (!v) return;
      const vals = v.includes(',') ? v.split(',').map(s => s.trim()).filter(Boolean) : [v];
      vals.forEach(sv => { counts[f.id][sv] = (counts[f.id][sv] || 0) + 1; });
    });
  }
  return { success: true, counts };
}

// ─────────────────────────────────────────────────────────
// CSV EXPORT (replaces "open the spreadsheet")
// GET only, returns a raw CSV Response, requires admin password
// ?data={"action":"exportCsv","slug":"...","password":"..."}
// ─────────────────────────────────────────────────────────
async function exportCsv(env, slug, password) {
  if (!(await isAdminSecret(env, password))) return jsonOut({ success: false, error: 'Invalid password' });
  const { fields } = await getFormFields(env, slug);
  const { results } = await env.DB.prepare('SELECT * FROM submissions WHERE slug=? ORDER BY id ASC').bind(slug).all();
  const esc = s => `"${String(s ?? '').replace(/"/g, '""')}"`;
  const header = ['Timestamp', ...fields.map(f => f.title)].map(esc).join(',');
  const lines = (results || []).map(row => {
    let values = {};
    try { values = JSON.parse(row.values_json || '{}'); } catch (e) {}
    return [row.created_at, ...fields.map(f => values[f.id] ?? '')].map(esc).join(',');
  });
  const csv = [header, ...lines].join('\r\n');
  return new Response(csv, {
    headers: { 'Content-Type': 'text/csv', 'Content-Disposition': `attachment; filename="${slug}.csv"`, ...CORS },
  });
}

// ─────────────────────────────────────────────────────────
// UPLOAD PROXY — forwards to the original Apps Script deployment,
// which runs as your real Google account (has real Drive quota).
// Set env.GAS_UPLOAD_URL to that deployment's /exec URL.
// ─────────────────────────────────────────────────────────
async function proxyUploadFile(env, req) {
  if (!env.GAS_UPLOAD_URL) return { success: false, error: 'GAS_UPLOAD_URL secret not set' };
  try {
    const res = await fetch(env.GAS_UPLOAD_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });
    return await res.json();
  } catch (e) {
    return { success: false, error: 'Upload proxy failed: ' + String(e && e.message || e) };
  }
}

// ─────────────────────────────────────────────────────────
// GOOGLE DRIVE — service-account auth + upload (kept for future
// use if you switch to OAuth-based direct upload later; not
// called while proxyUploadFile is active above)
// ─────────────────────────────────────────────────────────
let _tokenCache = { token: null, exp: 0 };

function base64url(bytes) {
  let bin = '';
  const arr = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes;
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function pemToBinary(pem) {
  const b64 = pem.replace(/-----BEGIN PRIVATE KEY-----/, '').replace(/-----END PRIVATE KEY-----/, '').replace(/\s/g, '');
  const bin = atob(b64);
  const buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return buf.buffer;
}

async function getDriveAccessToken(env) {
  const now = Math.floor(Date.now() / 1000);
  if (_tokenCache.token && _tokenCache.exp - 60 > now) return _tokenCache.token;

  const header = { alg: 'RS256', typ: 'JWT' };
  const claim = {
    iss: env.GOOGLE_SA_EMAIL,
    scope: 'https://www.googleapis.com/auth/drive',
    aud: 'https://oauth2.googleapis.com/token',
    exp: now + 3600,
    iat: now,
  };
  const enc = new TextEncoder();
  const signingInput = base64url(enc.encode(JSON.stringify(header))) + '.' + base64url(enc.encode(JSON.stringify(claim)));

  const privateKeyPem = env.GOOGLE_SA_PRIVATE_KEY.replace(/\\n/g, '\n');
  const key = await crypto.subtle.importKey(
    'pkcs8', pemToBinary(privateKeyPem), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']
  );
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(signingInput));
  const jwt = signingInput + '.' + base64url(sig);

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
  });
  const data = await res.json();
  if (!data.access_token) throw new Error('Drive auth failed: ' + JSON.stringify(data));
  _tokenCache = { token: data.access_token, exp: now + (data.expires_in || 3600) };
  return data.access_token;
}

async function ensureDriveFolder(env, slug) {
  const row = await env.DB.prepare('SELECT drive_folder_id FROM forms WHERE slug=?').bind(slug).first();
  if (row && row.drive_folder_id) return row.drive_folder_id;

  const token = await getDriveAccessToken(env);
  const q = encodeURIComponent(`'${env.DRIVE_ROOT_FOLDER_ID}' in parents and name='${slug}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
  const searchRes = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const searchData = await searchRes.json();
  let folderId = searchData.files && searchData.files[0] && searchData.files[0].id;

  if (!folderId) {
    const createRes = await fetch('https://www.googleapis.com/drive/v3/files', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: slug, mimeType: 'application/vnd.google-apps.folder', parents: [env.DRIVE_ROOT_FOLDER_ID] }),
    });
    const createData = await createRes.json();
    folderId = createData.id;
  }

  if (row) {
    await env.DB.prepare('UPDATE forms SET drive_folder_id=? WHERE slug=?').bind(folderId, slug).run();
  }
  return folderId;
}

async function uploadFile(env, data) {
  const { dataUrl, filename, slug, renameValue } = data;
  if (!dataUrl) return { success: false, error: 'No file data provided' };
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return { success: false, error: 'Invalid base64 data URL' };

  const mime = match[1];
  const b64 = match[2];
  const origName = filename || 'upload';
  const ext = origName.includes('.') ? origName.split('.').pop().toLowerCase() : 'bin';

  let finalName = origName;
  if (renameValue && String(renameValue).trim()) {
    const safe = String(renameValue).trim().replace(/[\/\\:*?"<>|]/g, '').replace(/\s+/g, '_').substring(0, 80);
    finalName = safe + '.' + ext;
  }

  const token = await getDriveAccessToken(env);
  const folderId = await ensureDriveFolder(env, slug || 'misc');

  // Multipart upload: metadata + raw base64 bytes decoded to binary
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

  const boundary = 'printoforms_' + Date.now();
  const metadata = JSON.stringify({ name: finalName, parents: [folderId] });
  const enc = new TextEncoder();
  const parts = [
    enc.encode(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`),
    enc.encode(`--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`),
    bytes,
    enc.encode(`\r\n--${boundary}--`),
  ];
  const bodyLen = parts.reduce((n, p) => n + p.length, 0);
  const body = new Uint8Array(bodyLen);
  let off = 0;
  for (const p of parts) { body.set(p, off); off += p.length; }

  const uploadRes = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
  const uploadData = await uploadRes.json();
  if (!uploadData.id) return { success: false, error: 'Drive upload failed: ' + JSON.stringify(uploadData) };
  const fileId = uploadData.id;

  await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}/permissions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ role: 'reader', type: 'anyone' }),
  });

  return {
    success: true,
    url: 'https://drive.google.com/uc?export=view&id=' + fileId,
    viewUrl: 'https://drive.google.com/file/d/' + fileId + '/view',
    filename: finalName,
    fileId,
  };
}
