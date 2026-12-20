// Modals/popups must not close when a text-selection drag starts inside them and the
// mouse is released on the backdrop (browsers then fire `click` on the backdrop).
(function () {
  let downTarget = null;
  document.addEventListener('mousedown', e => { downTarget = e.target; }, true);
  document.addEventListener('click', e => {
    const d = downTarget; downTarget = null;
    if (d && d !== e.target && e.target.contains && e.target.contains(d) &&
        !(e.target.closest && e.target.closest('button,a,label,select,summary,[role="button"]'))) {
      e.stopImmediatePropagation();
    }
  }, true);
})();

// ════════════════════════════════════════════════════════
// ██████  CONFIG — Edit this before deploying
// ════════════════════════════════════════════════════════
const GAS_URL  = 'https://printoforms-api.mubumubashir925.workers.dev/';
const WORKER_URL = 'https://script.google.com/macros/s/AKfycbxsTXenAJOYzxv_r1c_6Tt5dceZ4WbWTVO2p7Z-_bpt9gK0QNx8ApBrRqOLy-X_FW6UZA/exec';
const APP_NAME = 'PrintoForms';

// ── Device ID — persists in localStorage, identifies this browser/device ──
function getDeviceId() {
  let did = localStorage.getItem('fbp_did');
  if (!did) {
    did = 'did-' + Date.now().toString(36) + '-' + Math.random().toString(36).substr(2,9);
    localStorage.setItem('fbp_did', did);
  }
  return did;
}
const ACCENT_PRESETS = ['#2563eb','#7c3aed','#059669','#e11d48','#ea580c','#0891b2','#374151','#9333ea'];

// ════════════════════════════════════════════════════════
// STATE
// ════════════════════════════════════════════════════════
const S = {
  session: sessionStorage.getItem('fbp_auth') === '1',
  password: sessionStorage.getItem('fbp_pw') || '',
  forms: [],
  currentForm: null,
  submissions: [],
  editFields: [],       // working copy in form builder
  editRfi: -1,          // rename field index for current edit session
  currentSort: 'newest',
  searchQ: '',
  editingRecord: null,
  editingRecordRow: null,
};

// ════════════════════════════════════════════════════════
// ROUTER
// ════════════════════════════════════════════════════════
function route() {
  const hash  = location.hash.slice(1) || '/admin';
  const parts = hash.replace(/^\//, '').split('/').filter(Boolean);
  const root  = document.getElementById('root');
  root.innerHTML = '';

  if (parts[0] === 'form' && parts[1]) {
    renderPublicForm(parts[1]);
    return;
  }
  // All admin routes
  if (!S.session) { renderLogin(); return; }
  // Fire-and-forget: only actually hits the server the very first time this
  // device has no presets cache at all — every call after that is a no-op.
  // See syncPresetsIfNeeded.
  syncPresetsIfNeeded();
  if (!parts[0] || parts[0] === 'admin') {
    renderDashboard();
  } else if (parts[0] === 'new') {
    renderFormBuilder(null);
  } else if (parts[0] === 'clone' && parts[1]) {
    renderFormBuilder(null, parts[1]);
  } else if (parts[0] === 'edit' && parts[1]) {
    renderFormBuilder(parts[1]);
  } else if (parts[0] === 'responses' && parts[1]) {
    renderResponses(parts[1]);
  } else if (parts[0] === 'presets') {
    renderPresets();
  } else if (parts[0] === 'cleanup') {
    renderCleanup();
  } else {
    renderDashboard();
  }
}
window.addEventListener('hashchange', route);
// (no 'load' listener: route() already runs once at the end of this file; a second run on 'load' made every page open fetch the form twice)
function go(hash) { location.hash = hash; }

// ════════════════════════════════════════════════════════
// API
// ════════════════════════════════════════════════════════
async function api(payload) {
  // Passwords must never travel in the URL (logs, history).
  if (payload.password || payload.managerPassword) return apiPost(payload);
  const url = GAS_URL + '?data=' + encodeURIComponent(JSON.stringify(payload));
  const res  = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const text = await res.text();
  let j;
  try { j = JSON.parse(text); }
  catch (e) { throw new Error('Invalid JSON: ' + text.slice(0, 120)); }
  if (j && j.error === 'SESSION_EXPIRED') sessionExpired();
  return j;
}

// POST API — for large payloads (file uploads, etc.)
// GAS requires Content-Type: text/plain to avoid CORS preflight
async function apiPost(payload) {
  const res = await fetch(GAS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
    redirect: 'follow'
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const text = await res.text();
  let j;
  try { j = JSON.parse(text); }
  catch (e) { throw new Error('Invalid JSON: ' + text.slice(0, 120)); }
  if (j && j.error === 'SESSION_EXPIRED') sessionExpired();
  return j;
}

// Admin login timed out (or credentials were changed from another browser): back to the login page
let _expiredShown = false;
function sessionExpired() {
  if (!S.session || _expiredShown) return;
  _expiredShown = true;
  S.session = false; S.password = '';
  sessionStorage.removeItem('fbp_auth');
  sessionStorage.removeItem('fbp_pw');
  toast('Session expired — please sign in again', 'error');
  setTimeout(() => { _expiredShown = false; }, 3000);
  if (location.hash === '#/admin') route(); else go('#/admin');
}

// ════════════════════════════════════════════════════════
// GLOBAL PROGRESS OVERLAY
// ════════════════════════════════════════════════════════
const _gp = {
  overlay: null, bar: null, title: null,
  sub: null, pct: null, spinner: null, icon: null,
  _init() {
    if (this.overlay) return;
    this.overlay  = document.getElementById('gp-overlay');
    this.bar      = document.getElementById('gp-bar');
    this.title    = document.getElementById('gp-title');
    this.sub      = document.getElementById('gp-sub');
    this.pct      = document.getElementById('gp-pct');
    this.spinner  = document.getElementById('gp-spinner');
    this.icon     = document.getElementById('gp-icon');
  }
};

function showProgress(title, sub = '', icon = null) {
  _gp._init();
  _gp.title.textContent = title;
  _gp.sub.textContent   = sub;
  if (icon) {
    _gp.icon.textContent    = icon;
    _gp.icon.style.display  = 'block';
    _gp.spinner.style.display = 'none';
  } else {
    _gp.icon.style.display  = 'none';
    _gp.spinner.style.display = 'block';
  }
  _gp.bar.style.width      = '0%';
  _gp.pct.style.display    = 'none';
  _gp.overlay.classList.add('active');
  _gp.overlay.querySelector('.gp-bar-track').classList.add('gp-bar-indeterminate');
}

function updateProgress(pct, sub = '') {
  _gp._init();
  _gp.overlay.querySelector('.gp-bar-track').classList.remove('gp-bar-indeterminate');
  _gp.bar.style.width  = pct + '%';
  if (sub) _gp.sub.textContent = sub;
  _gp.pct.textContent   = pct + '%';
  _gp.pct.style.display = 'block';
}

function hideProgress() {
  _gp._init();
  // brief 100% flash before hiding
  _gp.overlay.querySelector('.gp-bar-track').classList.remove('gp-bar-indeterminate');
  _gp.bar.style.width = '100%';
  setTimeout(() => { _gp.overlay.classList.remove('active'); _gp.bar.style.width = '0%'; }, 260);
}

// Smoothly tick progress from `from` to `to` over time, updating every ~80ms
// Simulates a natural "loading counter" feel
let _tickerTimer = null;
function startProgressTicker(from, to, stepInterval = 80) {
  if (_tickerTimer) { clearInterval(_tickerTimer); _tickerTimer = null; }
  let cur = from;
  updateProgress(cur);
  _tickerTimer = setInterval(() => {
    const remaining = to - cur;
    if (remaining <= 0) { clearInterval(_tickerTimer); _tickerTimer = null; return; }
    // Decelerate as we approach target (easing)
    const step = Math.max(0.3, remaining * 0.07);
    cur = Math.min(to, cur + step);
    updateProgress(Math.round(cur));
  }, stepInterval);
}
function stopProgressTicker() {
  if (_tickerTimer) { clearInterval(_tickerTimer); _tickerTimer = null; }
}

// ════════════════════════════════════════════════════════
// UTILS
// ════════════════════════════════════════════════════════
function toast(msg, type = 'info') {
  const c  = document.getElementById('toast-container');
  const icons = {
    success: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
    error:   `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
    info:    `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`
  };
  const el = document.createElement('div');
  el.className = 'toast toast-' + type;
  el.innerHTML = `<div class="toast-icon">${icons[type] || icons.info}</div><span>${msg}</span>`;
  // Dismiss on click
  el.style.cursor = 'pointer';
  el.onclick = () => dismissToast(el);
  c.appendChild(el);
  setTimeout(() => dismissToast(el), 2800);
}

function dismissToast(el) {
  if (el._dismissed) return;
  el._dismissed = true;
  el.style.opacity = '0';
  el.style.transform = 'translateY(6px)';
  el.style.transition = 'opacity .25s ease, transform .25s ease';
  setTimeout(() => el.remove(), 260);
}

function confirm(title, msg, onYes, danger = true, yesLabel, noLabel) {
  const bd = document.createElement('div');
  bd.className = 'modal-backdrop';
  bd.innerHTML = `
    <div class="modal-box dlg-modal-confirm">
      <div class="dlg-modal-icon">${danger ? '[!]' : '?'}</div>
      <div class="dlg-modal-title">${title}</div>
      <div class="dlg-modal-text">${msg}</div>
      <div class="modal-actions dlg-modal-actions-center">
        <button class="btn-a ${danger ? 'btn-danger-a' : 'btn-primary-a'}" id="cd-yes">${yesLabel || (danger ? 'Delete' : 'Confirm')}</button>
        <button class="btn-a btn-ghost-a" id="cd-no">${noLabel || 'Cancel'}</button>
      </div>
    </div>`;
  document.body.appendChild(bd);
  bd.querySelector('#cd-yes').onclick = () => { bd.remove(); onYes(); };
  bd.querySelector('#cd-no').onclick  = () => bd.remove();
  bd.onclick = e => { if (e.target === bd) bd.remove(); };
}

function slugify(str) {
  return str.toLowerCase().trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 50);
}

function formatTime(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString(undefined, { day:'2-digit', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit' });
}

function pad2(n) { return String(n).padStart(2,'0'); }
function normalizeDate(val) {
  if (!val) return '';
  // Real Date object
  if (Object.prototype.toString.call(val) === '[object Date]') {
    if (isNaN(val)) return '';
    return pad2(val.getDate()) + '/' + pad2(val.getMonth()+1) + '/' + val.getFullYear();
  }
  if (typeof val !== 'string') return String(val);
  val = val.trim();
  // Already DD/MM/YYYY
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(val)) return val;
  // ISO: 2024-06-20
  if (/^\d{4}-\d{2}-\d{2}$/.test(val)) {
    const [y,m,d] = val.split('-'); return `${d}/${m}/${y}`;
  }
  // Date.toString() style: "Sun Jun 20 1999 00:00:00 GMT+0530 (India Standard Time)"
  if (val.includes('GMT') || val.includes('UTC') || /^[A-Za-z]{3}\s+[A-Za-z]{3}\s+\d/.test(val)) {
    const cleaned = val.replace(/\(.*?\)/g,'').trim();
    const dt = new Date(cleaned);
    if (!isNaN(dt)) return pad2(dt.getDate()) + '/' + pad2(dt.getMonth()+1) + '/' + dt.getFullYear();
  }
  // Timestamp number as string
  if (/^\d{10,}$/.test(val)) {
    const dt = new Date(Number(val));
    if (!isNaN(dt)) return pad2(dt.getDate()) + '/' + pad2(dt.getMonth()+1) + '/' + dt.getFullYear();
  }
  return val;
}

// The stored/display format everywhere in this app is DD/MM/YYYY, but a
// native <input type="date"> always speaks ISO (YYYY-MM-DD) — that's just
// how the element works, regardless of locale. This converts a DD/MM/YYYY
// string into that ISO form, purely so it can be handed to the `value`
// attribute of a date input when opening it pre-filled; normalizeDate()
// does the reverse conversion when reading the value back out.
function ddmmyyyyToISO(v) {
  if (!v) return '';
  const m = String(v).trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return '';
  return `${m[3]}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}`;
}

function getDriveThumb(url) {
  if (!url) return '';
  let id = '';
  const m1 = url.match(/\/d\/([a-zA-Z0-9_-]+)/);
  const m2 = url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (m1) id = m1[1];
  else if (m2) id = m2[1];
  return id ? `https://drive.google.com/thumbnail?id=${id}&sz=w110-h140` : url;
}

function adminShell(inner, activeNav = '') {
  const savedTheme = (typeof localStorage !== 'undefined' && localStorage.getItem('fbp_admin_theme')) || 'dark';
  return `
  <div class="admin-wrap" data-theme="${savedTheme}">
    <!-- Mobile topbar -->
    <div class="mobile-topbar">
      <button class="mobile-menu-btn" onclick="toggleMobileSidebar()" title="Menu"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;flex-shrink:0" ><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg></button>
      <div style="font-family:'Inter',sans-serif;font-weight:800;font-size:.95em;color:inherit" class="topbar-title">PrintoForms</div>
      <button class="theme-toggle-btn" onclick="toggleAdminTheme()" style="padding:6px 10px;font-size:.75em">
        <span id="admin-theme-icon">${savedTheme === 'light' ? 'Dark Mode' : 'Light Mode'}</span>
      </button>
    </div>
    <!-- Sidebar overlay (mobile) -->
    <div class="sidebar-overlay" id="sidebar-overlay" onclick="toggleMobileSidebar()"></div>
    <div class="a-shell">
      <aside class="a-sidebar" id="a-sidebar">
        <div class="a-brand">
          <div class="a-brand-logo" style="display:flex;align-items:center;gap:7px;letter-spacing:1px"><svg width="18" height="18" viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg"><rect x="2" y="2" width="32" height="32" rx="8" fill="var(--acc)" fill-opacity=".15" stroke="var(--acc)" stroke-width="1.5"/><rect x="8" y="10" width="12" height="2.5" rx="1.25" fill="var(--acc)"/><rect x="8" y="16.75" width="20" height="2.5" rx="1.25" fill="var(--acc)" fill-opacity=".6"/><rect x="8" y="23.5" width="16" height="2.5" rx="1.25" fill="var(--acc)" fill-opacity=".35"/><circle cx="27" cy="11.25" r="3.75" fill="var(--acc)"/></svg>PrintoForms</div>
          <div class="a-brand-name">${APP_NAME}</div>
        </div>
        <nav class="a-nav">
          <div class="a-nav-item ${activeNav==='dash'?'active':''}" onclick="go('#/admin');closeMobileSidebar()">
            <span class="icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;flex-shrink:0" ><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg></span> Dashboard
          </div>
          <div class="a-nav-item" onclick="go('#/new');closeMobileSidebar()">
            <span class="icon">+</span> New Form
          </div>
          <div class="a-nav-item ${activeNav==='presets'?'active':''}" onclick="go('#/presets');closeMobileSidebar()">
            <span class="icon">⚡</span> Presets
          </div>
          <div class="a-nav-item ${activeNav==='cleanup'?'active':''}" onclick="go('#/cleanup');closeMobileSidebar()">
            <span class="icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5"/></svg></span> Cleanup
          </div>
        </nav>
        <div class="a-nav a-nav-bottom">
          <div class="a-nav-item" onclick="openAccountSettings();closeMobileSidebar()">
            <span class="icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/></svg></span> Account
          </div>
        </div>
        <div class="a-sidebar-foot">
          v1.0 · PrintoForms<br>
          <span style="color:#3d4560">© Printo Cards &amp; Technologies</span><br>
          <button class="theme-toggle-btn" onclick="toggleAdminTheme()" style="margin:8px 0;width:100%">
            <span id="admin-theme-icon-side">${savedTheme === 'light' ? '&#9790;' : '&#9788;'}</span> <span id="admin-theme-label">${savedTheme === 'light' ? 'Dark Mode' : 'Light Mode'}</span>
          </button>
          <span style="cursor:pointer;color:#5a6177;display:inline-flex;align-items:center;gap:5px" onclick="logout()"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;flex-shrink:0" ><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg> Log out</span>
        </div>
      </aside>
      <main class="a-main" id="a-main">${inner}</main>
    </div>
  </div>`;
}

function logout() {
  if (S.password) apiPost({ action: 'adminLogout', password: S.password }).catch(() => {});
  S.session = false; S.password = '';
  sessionStorage.removeItem('fbp_auth');
  sessionStorage.removeItem('fbp_pw');
  // If we are already on #/admin, setting the hash again fires no hashchange,
  // so the login screen would never render. Render it directly in that case.
  if (location.hash === '#/admin' || location.hash === '' || location.hash === '#') route();
  else go('#/admin');
}

// ════════════════════════════════════════════════════════
// VIEW: LOGIN
// ════════════════════════════════════════════════════════
function renderLogin() {
  document.getElementById('root').innerHTML = `
  <div class="admin-wrap login-page">
    <div class="login-split">
      <div class="login-right">
        <div class="login-box">
          <div class="login-logo"><svg width="26" height="26" viewBox="0 0 36 36" fill="none"><rect x="2" y="2" width="32" height="32" rx="8" fill="var(--acc)" fill-opacity=".18" stroke="var(--acc)" stroke-width="1.5"/><rect x="8" y="10" width="12" height="2.5" rx="1.25" fill="var(--acc)"/><rect x="8" y="16.75" width="20" height="2.5" rx="1.25" fill="var(--acc)" fill-opacity=".7"/><rect x="8" y="23.5" width="16" height="2.5" rx="1.25" fill="var(--acc)" fill-opacity=".4"/><circle cx="27" cy="11.25" r="3.75" fill="var(--acc)"/></svg></div>
          <div class="login-title">Welcome back</div>
          <div class="login-sub">Admin access required</div>
          <div id="login-err" style="display:none" class="login-error"></div>
          <div class="a-input-wrap" style="margin-bottom:14px">
            <label class="a-label" style="font-size:.8em;margin-bottom:6px;display:block">Username</label>
            <input class="a-input" type="text" id="l-user" placeholder="Enter username…" autocomplete="username" autocapitalize="off" spellcheck="false">
          </div>
          <div class="a-input-wrap" style="margin-bottom:16px">
            <label class="a-label" style="font-size:.8em;margin-bottom:6px;display:block">Password</label>
            <div style="position:relative">
              <input class="a-input" type="password" id="l-pw" placeholder="Enter password…" autocomplete="current-password" style="padding-right:40px">
              <button type="button" onclick="const i=document.getElementById('l-pw');i.type=i.type==='password'?'text':'password'" style="position:absolute;right:10px;top:50%;transform:translateY(-50%);background:none;border:none;cursor:pointer;color:#5a6177;display:flex;align-items:center;padding:4px"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;flex-shrink:0" ><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg></button>
            </div>
          </div>
          <button class="btn-a btn-primary-a" style="width:100%;justify-content:center;padding:13px;font-size:.92em" id="l-btn" onclick="doLogin()">
            Sign in to Admin Panel
          </button>
          <div id="login-progress-bar" style="display:none;margin-top:14px;height:3px;border-radius:999px;background:rgba(255,255,255,.06);overflow:hidden">
            <div class="lpb-fill" style="height:100%;width:0%;border-radius:999px;background:var(--acc);transition:width .5s ease,background .3s ease"></div>
          </div>
        </div>
      </div>
      <div class="login-left">
        <div class="login-left-logo">
          <svg width="44" height="44" viewBox="0 0 36 36" fill="none"><rect x="2" y="2" width="32" height="32" rx="8" fill="var(--acc)" fill-opacity=".18" stroke="var(--acc)" stroke-width="1.5"/><rect x="8" y="10" width="12" height="2.5" rx="1.25" fill="var(--acc)"/><rect x="8" y="16.75" width="20" height="2.5" rx="1.25" fill="var(--acc)" fill-opacity=".7"/><rect x="8" y="23.5" width="16" height="2.5" rx="1.25" fill="var(--acc)" fill-opacity=".4"/><circle cx="27" cy="11.25" r="3.75" fill="var(--acc)"/></svg>
        </div>
        <div class="login-left-title">${APP_NAME}</div>
        <div class="login-left-sub">Smart form builder &amp; data collector for schools</div>
        <div class="login-features">
          <div class="login-feat"><span class="login-feat-dot"></span>Device-based privacy protection</div>
          <div class="login-feat"><span class="login-feat-dot"></span>Server-side search &amp; filtering</div>
          <div class="login-feat"><span class="login-feat-dot"></span>Live submission count (60s sync)</div>
          <div class="login-feat"><span class="login-feat-dot"></span>Edit and delete after submission</div>
        </div>
        <div class="login-left-footer">© Printo Cards &amp; Technologies</div>
      </div>
    </div>
  </div>`;
  document.getElementById('l-pw').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });
  document.getElementById('l-user').addEventListener('keydown', e => { if (e.key === 'Enter') document.getElementById('l-pw').focus(); });
  const _savedLock = getSavedLoginLockSecs();
  if (_savedLock) lockLogin(_savedLock, false);
  else setTimeout(() => document.getElementById('l-user')?.focus(), 50);
}

let _loginLockTimer = null;
const LOGIN_LOCK_KEY = 'fbp_login_lock_until';   // absolute timestamp (ms), survives closing the tab/window
function getSavedLoginLockSecs() {
  try {
    const until = Number(localStorage.getItem(LOGIN_LOCK_KEY) || 0);
    const left = Math.ceil((until - Date.now()) / 1000);
    if (left > 0) return left;
    localStorage.removeItem(LOGIN_LOCK_KEY);
  } catch (e) {}
  return 0;
}
// Too many wrong tries: lock the form and count down the seconds.
// `fresh` = true when the server just blocked us (store a new deadline);
// false when restoring an existing deadline after a reload.
function lockLogin(secs, fresh = true) {
  const btn = document.getElementById('l-btn'), err = document.getElementById('login-err');
  const u = document.getElementById('l-user'), p = document.getElementById('l-pw');
  if (!btn || !err) return;
  clearInterval(_loginLockTimer);
  let until = Date.now() + secs * 1000;
  if (!fresh) { try { until = Number(localStorage.getItem(LOGIN_LOCK_KEY)) || until; } catch (e) {} }
  else { try { localStorage.setItem(LOGIN_LOCK_KEY, String(until)); } catch (e) {} }
  const label = 'Sign in to Admin Panel';
  const tick = () => {
    const left = Math.ceil((until - Date.now()) / 1000);
    if (left <= 0) {
      clearInterval(_loginLockTimer); _loginLockTimer = null;
      try { localStorage.removeItem(LOGIN_LOCK_KEY); } catch (e) {}
      btn.disabled = false; btn.innerHTML = label; err.style.display = 'none';
      if (u) u.disabled = false; if (p) p.disabled = false;
      if (u) u.focus();
      return;
    }
    err.textContent = 'Too many wrong attempts. Try again in ' + left + 's.';
    err.style.display = 'block';
    btn.disabled = true; btn.textContent = 'Locked (' + left + 's)';
    if (u) u.disabled = true; if (p) p.disabled = true;
  };
  tick();
  _loginLockTimer = setInterval(tick, 1000);
}

async function doLogin() {
  const user = document.getElementById('l-user').value.trim();
  const pw   = document.getElementById('l-pw').value;
  const btn  = document.getElementById('l-btn');
  const err  = document.getElementById('login-err');
  const bar  = document.getElementById('login-progress-bar');
  if (_loginLockTimer) return;
  if (!user) { document.getElementById('l-user').focus(); return; }
  if (!pw)   { document.getElementById('l-pw').focus(); return; }
  err.style.display = 'none';
  btn.innerHTML = '<span class="spin"></span> Verifying…';
  btn.disabled = true;
  // Animate progress bar
  if (bar) {
    bar.style.display = 'block';
    bar.querySelector('.lpb-fill').style.width = '0%';
    setTimeout(() => { bar.querySelector('.lpb-fill').style.width = '40%'; }, 50);
    setTimeout(() => { bar.querySelector('.lpb-fill').style.width = '70%'; }, 600);
    setTimeout(() => { bar.querySelector('.lpb-fill').style.width = '88%'; }, 1400);
  }
  try {
    const res = await apiPost({ action: 'adminLogin', username: user, password: pw });
    if (res.success) {
      try { localStorage.removeItem(LOGIN_LOCK_KEY); } catch (e) {}
      if (bar) { bar.querySelector('.lpb-fill').style.width = '100%'; bar.querySelector('.lpb-fill').style.background = '#22c55e'; }
      // From here on the session token is what travels as "password" on every admin request
      S.session = true; S.password = res.token;
      sessionStorage.setItem('fbp_auth', '1');
      sessionStorage.setItem('fbp_pw', res.token);
      // Force route even if hash is already #/admin (mobile hashchange bug)
      if (location.hash === '#/admin' || location.hash === '' || location.hash === '#') {
        location.hash = '#/admin';
        route();
      } else {
        go('#/admin');
      }
    } else {
      if (bar) { bar.querySelector('.lpb-fill').style.width = '100%'; bar.querySelector('.lpb-fill').style.background = '#ef4444'; setTimeout(()=>{bar.style.display='none';},500); }
      document.getElementById('l-pw').value = '';
      btn.innerHTML = 'Sign in to Admin Panel'; btn.disabled = false;
      if (res.error === 'TOO_MANY_ATTEMPTS') {
        lockLogin(res.retryAfter || 60);
      } else {
        const left = res.attemptsLeft;
        err.textContent = 'Incorrect username or password.' + (left ? ' ' + left + ' attempt' + (left === 1 ? '' : 's') + ' left.' : '');
        err.style.display = 'block';
        document.getElementById('l-pw').focus();
      }
    }
  } catch (e) {
    if (bar) { bar.style.display = 'none'; }
    err.textContent = ' Connection error — check GAS_URL in config.';
    err.style.display = 'block';
    btn.innerHTML = 'Sign in to Admin Panel'; btn.disabled = false;
  }
}


// Password input with a show/hide eye button
function pwField(id, autocomplete, placeholder) {
  return `<div style="position:relative">
    <input class="a-input" id="${id}" type="password" autocomplete="${autocomplete}" placeholder="${placeholder}" style="padding-right:42px">
    <button type="button" tabindex="-1" title="Show / hide" aria-label="Show or hide password" onclick="togglePw('${id}',this)" style="position:absolute;right:8px;top:50%;transform:translateY(-50%);background:none;border:none;cursor:pointer;color:#5a6177;display:flex;align-items:center;padding:6px">${PW_EYE}</button>
  </div>`;
}
const PW_EYE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
const PW_EYE_OFF = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
function togglePw(id, btn) {
  const i = document.getElementById(id); if (!i) return;
  const show = i.type === 'password';
  i.type = show ? 'text' : 'password';
  btn.innerHTML = show ? PW_EYE_OFF : PW_EYE;
}

// ════════════════════════════════════════════════════════
// ACCOUNT SETTINGS — change admin username / password
// ════════════════════════════════════════════════════════
async function openAccountSettings() {
  document.getElementById('account-modal')?.remove();
  const bd = document.createElement('div');
  bd.className = 'modal-backdrop'; bd.id = 'account-modal'; bd.style.zIndex = '9999';
  const row = 'style="margin-bottom:12px"';
  bd.innerHTML = `
    <div class="modal-box" style="max-width:440px">
      <div class="modal-title">Account settings</div>
      <div style="font-size:.85em;color:#5a6177;margin-bottom:16px">Change your admin username and password. Leave <b>New password</b> empty to keep the current one.</div>
      <div id="ac-err" class="login-error" style="display:none;margin-bottom:12px"></div>
      <div class="a-input-wrap" ${row}><label class="a-label">Username</label>
        <input class="a-input" id="ac-user" type="text" autocomplete="username" autocapitalize="off" spellcheck="false" placeholder="Loading…"></div>
      <div class="a-input-wrap" ${row}><label class="a-label">New password</label>
        ${pwField('ac-new','new-password','At least 8 characters')}</div>
      <div class="a-input-wrap" ${row}><label class="a-label">Confirm new password</label>
        ${pwField('ac-new2','new-password','Type it again')}</div>
      <div class="a-input-wrap" ${row}><label class="a-label">Current password <span style="color:#f87171">*</span></label>
        ${pwField('ac-cur','current-password',"Needed to confirm it\'s you")}</div>
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:16px">
        <button class="btn-a" id="ac-cancel">Cancel</button>
        <button class="btn-a btn-primary-a" id="ac-save">Save changes</button>
      </div>
    </div>`;
  document.body.appendChild(bd);
  bd.onclick = e => { if (e.target === bd) bd.remove(); };
  bd.querySelector('#ac-cancel').onclick = () => bd.remove();

  const userEl = bd.querySelector('#ac-user'), err = bd.querySelector('#ac-err'), save = bd.querySelector('#ac-save');
  const showErr = m => { err.textContent = m; err.style.display = 'block'; };
  try {
    const pr = await apiPost({ action: 'getAdminProfile', password: S.password });
    if (pr.success) { userEl.value = pr.username; userEl.placeholder = 'Username'; }
  } catch (e) { userEl.placeholder = 'Username'; }

  save.onclick = async () => {
    err.style.display = 'none';
    const newUser = userEl.value.trim(), n1 = bd.querySelector('#ac-new').value, n2 = bd.querySelector('#ac-new2').value, cur = bd.querySelector('#ac-cur').value;
    if (!/^[A-Za-z0-9._@-]{3,32}$/.test(newUser)) return showErr('Username must be 3–32 characters: letters, numbers . _ - @');
    if (n1 && n1.length < 8) return showErr('New password must be at least 8 characters');
    if (n1 !== n2) return showErr('The two new passwords do not match');
    if (!cur) { bd.querySelector('#ac-cur').focus(); return showErr('Enter your current password to confirm'); }
    save.disabled = true; save.innerHTML = '<span class="spin"></span> Saving…';
    try {
      const res = await apiPost({ action: 'changeAdminCredentials', password: S.password, currentPassword: cur, newUsername: newUser, newPassword: n1 });
      if (res.success) { bd.remove(); toast('Account updated. Other devices will need to sign in again.', 'success'); return; }
      if (res.error === 'TOO_MANY_ATTEMPTS') showErr('Too many wrong attempts. Try again in ' + (res.retryAfter || 60) + ' seconds.');
      else if (res.error === 'WRONG_CURRENT_PASSWORD') showErr('Current password is wrong.' + (res.attemptsLeft ? ' ' + res.attemptsLeft + ' attempt(s) left.' : ''));
      else if (res.error !== 'SESSION_EXPIRED') showErr(res.error || 'Could not save');
    } catch (e) { showErr('Connection error — try again'); }
    save.disabled = false; save.innerHTML = 'Save changes';
  };
}

// ════════════════════════════════════════════════════════
// VIEW: DASHBOARD
// ════════════════════════════════════════════════════════
async function renderDashboard() {
  document.getElementById('root').innerHTML = adminShell(`
    <div class="a-topbar">
      <div>
        <div class="a-page-title">Dashboard</div>
        <div class="a-page-sub">Manage your forms and submissions</div>
      </div>
      <button class="btn-a btn-primary-a" onclick="go('#/new')" style="gap:6px">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M12 5v14M5 12h14"/></svg>
        New Form
      </button>
    </div>
    <div class="stats-row" id="dash-stats">
      <div class="stat-box"><div class="stat-icon"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;flex-shrink:0" ><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg></div><div class="stat-num"><span class="spin"></span></div><div class="stat-label">Total Forms</div></div>
      <div class="stat-box"><div class="stat-icon"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;flex-shrink:0" ><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg></div><div class="stat-num">—</div><div class="stat-label">Total Submissions</div></div>
      <div class="stat-box"><div class="stat-icon"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;flex-shrink:0" ><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg></div><div class="stat-num">—</div><div class="stat-label">Active Forms</div></div>
    </div>
    <div style="display:flex;gap:10px;align-items:center;margin-bottom:16px;flex-wrap:wrap">
      <div style="position:relative;flex:1;min-width:200px;max-width:400px">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#5a6177" stroke-width="2" style="position:absolute;left:12px;top:50%;transform:translateY(-50%);pointer-events:none"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/></svg>
        <input class="a-search" id="dash-search" placeholder="Search forms by name or slug…"
          style="padding-left:38px;width:100%"
          oninput="dashFilterForms(this.value)">
      </div>
      <div style="display:flex;gap:6px">
        <div class="sort-pill active" id="df-all"    onclick="dashSetFilter('all')"   >All</div>
        <div class="sort-pill"        id="df-active" onclick="dashSetFilter('active')" style="display:inline-flex;align-items:center;gap:5px">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>Active
        </div>
        <div class="sort-pill"        id="df-locked" onclick="dashSetFilter('locked')" style="display:inline-flex;align-items:center;gap:5px">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>Locked
        </div>
      </div>
    </div>
    <div id="dash-forms">
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:16px">
        ${[1,2,3,4,5,6].map(() => `
          <div style="background:#111420;border:1px solid rgba(255,255,255,.07);border-radius:18px;overflow:hidden">
            <div style="padding:18px 18px 12px;display:flex;align-items:center;justify-content:space-between">
              <div class="skel" style="width:42px;height:42px;border-radius:11px"></div>
              <div class="skel" style="width:70px;height:22px;border-radius:100px"></div>
            </div>
            <div style="padding:0 18px 14px;display:flex;flex-direction:column;gap:8px">
              <div class="skel" style="height:14px;width:70%"></div>
              <div class="skel" style="height:11px;width:45%"></div>
              <div style="display:flex;gap:14px;padding-top:6px;border-top:1px solid rgba(255,255,255,.05);margin-top:4px">
                <div class="skel" style="height:11px;width:80px"></div>
                <div class="skel" style="height:11px;width:60px"></div>
              </div>
            </div>
            <div style="padding:0 18px 16px;display:flex;gap:6px">
              <div class="skel" style="height:30px;width:52px;border-radius:8px"></div>
              <div class="skel" style="height:30px;width:52px;border-radius:8px"></div>
              <div class="skel" style="height:30px;width:80px;border-radius:8px"></div>
            </div>
          </div>`).join('')}
      </div>
    </div>
  `, 'dash');

  try {
    const res = await api({ action: 'getForms', password: S.password });
    hideProgress();
    if (!res.success) throw new Error(res.error);
    S.forms = res.forms || [];
    renderDashContent();
  } catch (e) {
    hideProgress();
    if (!document.getElementById('dash-forms')) return;   // e.g. session expired → page already switched to login
    document.getElementById('dash-forms').innerHTML = `<div class="empty"><div class="empty-icon">[!]</div><div class="empty-text">Failed to load: ${e.message}<br>Check your GAS_URL in the config section.</div></div>`;
    document.getElementById('dash-stats').innerHTML = '';
  }
}

let _dashStatusFilter = 'all';

function dashSetFilter(status) {
  _dashStatusFilter = status;
  ['all','active','locked'].forEach(s => {
    const el = document.getElementById('df-' + s);
    if (el) el.classList.toggle('active', s === status);
  });
  dashFilterForms(document.getElementById('dash-search')?.value || '');
}

function dashFilterForms(q) {
  const query = (q || '').toLowerCase().trim();
  let forms = S.forms;
  // Status filter
  if (_dashStatusFilter === 'active') forms = forms.filter(f => !f.locked);
  if (_dashStatusFilter === 'locked') forms = forms.filter(f =>  f.locked);
  // Search filter
  if (query) forms = forms.filter(f =>
    f.title.toLowerCase().includes(query) ||
    f.slug.toLowerCase().includes(query)
  );

  const container = document.getElementById('dash-forms');
  if (!container) return;

  if (!forms.length) {
    container.innerHTML = `
      <div class="empty">
        <div class="empty-icon"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.3"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/></svg></div>
        <div class="empty-text">${query ? 'No forms matching "' + q + '"' : 'No forms yet. Create your first form.'}</div>
      </div>`;
    return;
  }

  renderFormCards(forms);
}

function renderDashContent() {
  const forms    = S.forms;
  const total    = forms.length;
  const subs     = forms.reduce((s, f) => s + (f.count || 0), 0);
  const active   = forms.filter(f => !f.locked).length;

  document.getElementById('dash-stats').innerHTML = `
    <div class="stat-box">
      <div class="stat-icon"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;flex-shrink:0" ><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg></div>
      <div class="stat-num">${total}</div>
      <div class="stat-label">Total Forms</div>
    </div>
    <div class="stat-box">
      <div class="stat-icon"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;flex-shrink:0" ><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg></div>
      <div class="stat-num">${subs.toLocaleString()}</div>
      <div class="stat-label">Total Submissions</div>
    </div>
    <div class="stat-box">
      <div class="stat-icon"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;flex-shrink:0" ><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg></div>
      <div class="stat-num">${active}</div>
      <div class="stat-label">Active Forms</div>
    </div>`;

  if (!forms.length) {
    document.getElementById('dash-forms').innerHTML = `
      <div class="empty">
        <div class="empty-icon"><svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;flex-shrink:0" opacity="0.25"><rect x="3" y="3" width="18" height="18" rx="2"/></svg></div>
        <div class="empty-text">No forms yet. Create your first form to get started.</div>
      </div>`;
    return;
  }

  renderFormCards(forms);
}

function renderFormCards(forms) {
  const origin = location.origin + location.pathname.replace(/index\.html$/, '');
  document.getElementById('dash-forms').innerHTML = `
    <div class="form-cards">${forms.map(f => {
      const acc = (f.def && f.def.accentColor) || '#2563eb';
      const cnt = f.count || 0;
      const fields = f.def && f.def.fields ? f.def.fields.length : 0;
      return `
      <div class="dash-form-card" onclick="go('#/responses/${f.slug}')">
        <div class="form-card-top">
          <div class="form-card-logo" style="background:${acc}18;border-color:${acc}40;color:${acc}">${f.title.charAt(0).toUpperCase()}</div>
          <div class="form-card-status ${f.locked ? 'status-locked' : 'status-open'}">
            ${f.locked
              ? '<span style="display:inline-flex;align-items:center;gap:4px"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg> Locked</span>'
              : '<span style="display:inline-flex;align-items:center;gap:4px"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg> Active</span>'}
          </div>
        </div>
        <div class="form-card-body">
          <div class="form-card-title">${afEsc(f.title)}</div>
          ${(f.def && f.def.description || '').trim() ? `<div class="form-card-desc">${afEsc(f.def.description.trim())}</div>` : ''}
          <div class="form-card-slug">/${f.slug}</div>
          <div class="form-card-meta">
            <span><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="margin-right:3px;vertical-align:middle"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/></svg>${cnt.toLocaleString()} entr${cnt===1?'y':'ies'}</span>
            <span><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="margin-right:3px;vertical-align:middle"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>${fields} fields</span>
          </div>
        </div>
        <div class="form-card-actions" onclick="event.stopPropagation()">
          <div class="fc-icons">
            <button class="fc-icon" title="Edit form" onclick="go('#/edit/${f.slug}')"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg></button>
            <button class="fc-icon" title="Duplicate form (create a copy of this form)" onclick="confirmDuplicateForm('${f.slug}')"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg></button>
            <button class="fc-icon" title="Copy public link" onclick="copyLink('${f.slug}')"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg></button>
            <button class="fc-icon" title="${f.locked ? 'Unlock form' : 'Lock form'}" onclick="toggleFormLock('${f.slug}',${f.locked})"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/>${f.locked ? '<path d="M7 11V7a5 5 0 0 1 9.9-1"/>' : '<path d="M7 11V7a5 5 0 0 1 10 0v4"/>'}</svg></button>
            <button class="fc-icon fc-danger" title="Delete form" onclick="deleteFormConfirm('${f.slug}')"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg></button>
          </div>
        </div>
      </div>`;
    }).join('')}
    </div>`;
}
async function openFormSheet(slug) {
  try {
    const res = await api({ action: 'getSheetUrl', slug });
    if (res.success && res.url) {
      window.open(res.url, '_blank');
    } else {
      toast('Could not get sheet URL', 'error');
    }
  } catch(e) {
    toast('Error: ' + e.message, 'error');
  }
}
function copyLink(slug) {
  const origin = location.origin + location.pathname.replace(/index\.html$/, '');
  const link   = origin + '#/form/' + slug;
  navigator.clipboard.writeText(link).then(() => toast('Link copied: ' + link, 'success'));
}

async function toggleFormLock(slug, currentLocked) {
  showProgress(currentLocked ? 'Unlocking form…' : 'Locking form…', 'Updating on server');
  updateProgress(30, 'Connecting…');
  try {
    const res = await api({ action: 'toggleLock', slug, locked: !currentLocked, password: S.password });
    hideProgress();
    if (res.success) { toast(currentLocked ? 'Form unlocked' : 'Form locked', 'success'); renderDashboard(); }
    else toast(res.error, 'error');
  } catch (e) { hideProgress(); toast('Error: ' + e.message, 'error'); }
}

// Duplicate button: ask first, so it can't be hit by mistake
function confirmDuplicateForm(slug) {
  const f = (S.forms || []).find(x => x.slug === slug) || {};
  const title = afEsc(f.title || slug);
  const n = f.def && f.def.fields ? f.def.fields.length : null;
  confirm(
    `Duplicate &ldquo;${title}&rdquo;?`,
    `A new form will be created with ${n !== null ? '<b>' + n + ' fields</b> and ' : 'the same fields and '}the same settings. ` +
    `<b>Entries are not copied.</b><br>Next you'll give the copy a new title and URL slug before it is created.`,
    () => go('#/clone/' + slug),
    false, 'Yes, duplicate', 'Cancel'
  );
}

// ════════════════════════════════════════════════════════
// CLEAR ALL DATA of a form (form itself stays) — two-step confirmation
// Step 1: warning + optional CSV backup.  Step 2: type CLEAR.
// ════════════════════════════════════════════════════════
function clearFormDataFlow(slug) {
  const total = (typeof S.subTotal === 'number') ? S.subTotal : S.submissions.length;
  const title = afEsc((S.currentForm && S.currentForm.title) || slug);
  if (!total) { toast('This form has no entries to clear', 'info'); return; }

  const bd = document.createElement('div');
  bd.className = 'modal-backdrop';
  bd.innerHTML = `
    <div class="modal-box dlg-modal-clear">
      <div class="dlg-modal-icon-tight">[!]</div>
      <div class="dlg-modal-title-lg">Clear all data of &ldquo;${title}&rdquo;?</div>
      <div class="dlg-modal-note">
        This permanently deletes <b class="dlg-text-danger">all ${total.toLocaleString()} entries</b> submitted to this form.<br>
        The form, its fields, settings, link and passwords <b>stay</b>, so you can collect fresh data again.
        Photos already saved in Google Drive are not deleted.
      </div>
      <button class="btn-a btn-ghost-a btn-sm-a dlg-mb-16" id="cl-csv">&#8595; Download CSV backup first</button>
      <div class="modal-actions dlg-modal-actions-center">
        <button class="btn-a btn-danger-a" id="cl-next">Continue</button>
        <button class="btn-a btn-ghost-a" id="cl-cancel">Cancel</button>
      </div>
    </div>`;
  document.body.appendChild(bd);
  bd.querySelector('#cl-csv').onclick = () => exportCSV(slug);
  bd.querySelector('#cl-cancel').onclick = () => bd.remove();
  bd.onclick = e => { if (e.target === bd) bd.remove(); };
  bd.querySelector('#cl-next').onclick = () => { bd.remove(); clearFormDataFinal(slug, total, title); };
}

function clearFormDataFinal(slug, total, title) {
  const bd = document.createElement('div');
  bd.className = 'modal-backdrop';
  bd.innerHTML = `
    <div class="modal-box dlg-modal-final">
      <div class="dlg-modal-title-lg">Final confirmation</div>
      <div class="dlg-modal-note-tight">
        You are about to delete <b class="dlg-text-danger">${total.toLocaleString()} entries</b> from &ldquo;${title}&rdquo;.
        <b>This cannot be undone.</b><br>Type <b class="dlg-text-strong">CLEAR</b> to confirm.
      </div>
      <input class="a-input dlg-input-confirm" id="cl-type" placeholder="Type CLEAR" autocomplete="off">
      <div class="modal-actions dlg-modal-actions-center">
        <button class="btn-a btn-danger-a" id="cl-go" disabled style="opacity:.5">Delete all ${total.toLocaleString()} entries</button>
        <button class="btn-a btn-ghost-a" id="cl-cancel2">Cancel</button>
      </div>
    </div>`;
  document.body.appendChild(bd);
  const input = bd.querySelector('#cl-type'), go = bd.querySelector('#cl-go');
  input.focus();
  input.oninput = () => { const ok = input.value.trim() === 'CLEAR'; go.disabled = !ok; go.style.opacity = ok ? '1' : '.5'; };
  bd.querySelector('#cl-cancel2').onclick = () => bd.remove();
  bd.onclick = e => { if (e.target === bd) bd.remove(); };
  go.onclick = async () => {
    if (input.value.trim() !== 'CLEAR') return;
    bd.remove();
    showProgress('Clearing data…', 'Deleting entries');
    updateProgress(40, 'Deleting…');
    try {
      const res = await api({ action: 'clearSubmissions', slug, password: S.password });
      hideProgress();
      if (res.success) {
        toast((res.deleted || 0).toLocaleString() + ' entries deleted — form is ready for new data', 'success');
        _afAll = null;
        renderResponses(slug);
      } else toast(res.error || 'Could not clear data', 'error');
    } catch (e) { hideProgress(); toast('Error: ' + e.message, 'error'); }
  };
}

function deleteFormConfirm(slug) {
  const f = (S.forms || []).find(x => x.slug === slug) || {};
  confirm(`Delete "${afEsc(f.title || slug)}"?`, 'This permanently deletes the form and all its entries. This cannot be undone.', async () => {
    showProgress('Deleting form…', 'Please wait');
    updateProgress(30, 'Removing…');
    try {
      const res = await api({ action: 'deleteForm', slug, password: S.password });
      hideProgress();
      if (res.success) { toast('Form deleted', 'info'); renderDashboard(); }
      else toast(res.error, 'error');
    } catch (e) { hideProgress(); toast('Error: ' + e.message, 'error'); }
  });
}

// ════════════════════════════════════════════════════════
// VIEW: CLEANUP — find unused forms and delete them in bulk
// ════════════════════════════════════════════════════════
const CU = { filter: 'safe', days: 90, q: '', sort: 'oldest', sel: new Set() };
const CU_DAY = 86400000;

function cuInfo(f) {
  const now = Date.now();
  const created = Date.parse(f.createdAt) || now;
  const lastEntry = f.lastEntryAt ? (Date.parse(f.lastEntryAt) || 0) : 0;
  const activity = Math.max(created, lastEntry);
  const idleDays = Math.floor((now - activity) / CU_DAY);
  const ageDays = Math.floor((now - created) / CU_DAY);
  const count = f.count || 0;
  let safe = '';
  if (f.locked && idleDays >= CU.days) safe = 'Locked and unused for ' + idleDays + ' days';
  else if (count === 0 && ageDays >= 7) safe = 'Empty, created ' + ageDays + ' days ago';
  return { idleDays, ageDays, count, safe, lastEntry };
}

function cuAgo(days, hasDate) {
  if (!hasDate) return '—';
  if (days < 1) return 'Today';
  if (days < 31) return days + ' d ago';
  if (days < 365) return Math.floor(days / 30) + ' mo ago';
  return (days / 365).toFixed(1).replace('.0', '') + ' yr ago';
}

function cuVisible() {
  const q = CU.q.toLowerCase().trim();
  let list = (S.forms || []).map(f => ({ f, i: cuInfo(f) }));
  if (CU.filter === 'safe')     list = list.filter(x => x.i.safe);
  if (CU.filter === 'locked')   list = list.filter(x => x.f.locked);
  if (CU.filter === 'empty')    list = list.filter(x => x.i.count === 0);
  if (CU.filter === 'inactive') list = list.filter(x => x.i.idleDays >= CU.days);
  if (q) list = list.filter(x => x.f.title.toLowerCase().includes(q) || x.f.slug.toLowerCase().includes(q));
  const by = {
    oldest:  (a, b) => b.i.idleDays - a.i.idleDays,
    entries: (a, b) => b.i.count - a.i.count,
    fewest:  (a, b) => a.i.count - b.i.count,
    name:    (a, b) => a.f.title.localeCompare(b.f.title),
  }[CU.sort];
  return list.sort(by);
}

async function renderCleanup() {
  CU.sel = new Set();
  document.getElementById('root').innerHTML = adminShell(`
    <div class="a-topbar">
      <div>
        <div class="a-page-title">Clean<span>up</span></div>
        <div class="a-page-sub">Find forms you no longer use and delete them in one go</div>
      </div>
    </div>
    <div id="cu-body"><div class="cu-loading"><span class="spin spin-lg"></span></div></div>
  `, 'cleanup');
  try {
    const res = await api({ action: 'getForms', password: S.password });
    if (!res.success) throw new Error(res.error);
    S.forms = res.forms || [];
    cuRender();
  } catch (e) {
    document.getElementById('cu-body').innerHTML = `<div class="empty"><div class="empty-text">Failed to load: ${afEsc(e.message)}</div></div>`;
  }
}

function cuSet(key, val) {
  CU[key] = key === 'days' ? +val : val;
  cuRender(key === 'q');
}

function cuRender(keepFocus) {
  const body = document.getElementById('cu-body');
  if (!body) return;
  const all = S.forms || [];
  const safeCount = all.filter(f => cuInfo(f).safe).length;
  const safeEntries = all.filter(f => cuInfo(f).safe).reduce((s, f) => s + (f.count || 0), 0);
  const list = cuVisible();
  const visibleSlugs = list.map(x => x.f.slug);
  const allOn = visibleSlugs.length && visibleSlugs.every(s => CU.sel.has(s));
  const pill = (id, label, n) => `<button class="cu-pill ${CU.filter === id ? 'on' : ''}" onclick="cuSet('filter','${id}')">${label}${n != null ? ` <b>${n}</b>` : ''}</button>`;

  body.innerHTML = `
    <div class="cu-hint">
      <div class="cu-hint-ico">✓</div>
      <div><b>${safeCount}</b> form${safeCount === 1 ? '' : 's'} look safe to delete
        <span class="cu-dim">(${safeEntries.toLocaleString()} entries in total)</span><br>
        <span class="cu-dim">Safe = locked and unused for ${CU.days}+ days, or empty for 7+ days. Always check before deleting.</span></div>
    </div>
    <div class="cu-toolbar">
      <input class="a-search cu-search" id="cu-q" placeholder="Search by name or slug…" value="${afEsc(CU.q)}" oninput="cuSet('q',this.value)">
      <label class="cu-sel">Unused for
        <select class="a-search" onchange="cuSet('days',this.value)">
          ${[30, 60, 90, 180, 365].map(d => `<option value="${d}" ${d === CU.days ? 'selected' : ''}>${d}+ days</option>`).join('')}
        </select>
      </label>
      <label class="cu-sel">Sort
        <select class="a-search" onchange="cuSet('sort',this.value)">
          <option value="oldest" ${CU.sort === 'oldest' ? 'selected' : ''}>Longest unused</option>
          <option value="entries" ${CU.sort === 'entries' ? 'selected' : ''}>Most entries</option>
          <option value="fewest" ${CU.sort === 'fewest' ? 'selected' : ''}>Fewest entries</option>
          <option value="name" ${CU.sort === 'name' ? 'selected' : ''}>Name A–Z</option>
        </select>
      </label>
    </div>
    <div class="cu-pills">
      ${pill('safe', 'Safe to delete', safeCount)}
      ${pill('inactive', 'Unused ' + CU.days + '+ days', all.filter(f => cuInfo(f).idleDays >= CU.days).length)}
      ${pill('locked', 'Locked', all.filter(f => f.locked).length)}
      ${pill('empty', 'Empty', all.filter(f => !(f.count > 0)).length)}
      ${pill('all', 'All forms', all.length)}
    </div>
    <div class="cu-list">
      <div class="cu-head">
        <label class="cu-check"><input type="checkbox" ${allOn ? 'checked' : ''} onchange="cuToggleAll(this.checked)"><span>Select all ${list.length}</span></label>
        <span class="cu-col">Entries</span><span class="cu-col">Last entry</span><span class="cu-col">Created</span>
      </div>
      ${list.length ? list.map(({ f, i }) => `
        <div class="cu-row ${CU.sel.has(f.slug) ? 'sel' : ''}" onclick="cuToggle('${f.slug}')">
          <label class="cu-check" onclick="event.stopPropagation()"><input type="checkbox" ${CU.sel.has(f.slug) ? 'checked' : ''} onchange="cuToggle('${f.slug}')"></label>
          <div class="cu-main">
            <div class="cu-title">${afEsc(f.title)}</div>
            <div class="cu-meta">
              <span class="cu-slug">/${afEsc(f.slug)}</span>
              <span class="cu-badge ${f.locked ? 'lock' : 'open'}">${f.locked ? 'Locked' : 'Active'}</span>
              ${i.safe ? `<span class="cu-badge safe" title="${afEsc(i.safe)}">Safe to delete</span>` : (i.count > 0 ? '<span class="cu-badge warn">Has entries</span>' : '')}
            </div>
            ${i.safe ? `<div class="cu-why">${afEsc(i.safe)}</div>` : ''}
          </div>
          <div class="cu-col"><span class="cu-lbl">Entries</span>${i.count.toLocaleString()}</div>
          <div class="cu-col"><span class="cu-lbl">Last entry</span>${cuAgo(Math.floor((Date.now() - i.lastEntry) / CU_DAY), !!i.lastEntry)}</div>
          <div class="cu-col"><span class="cu-lbl">Created</span>${cuAgo(i.ageDays, true)}</div>
        </div>`).join('') : `<div class="empty"><div class="empty-text">${CU.filter === 'safe' ? 'Nothing looks safe to delete right now.' : 'No forms match.'}</div></div>`}
    </div>
    ${cuBar()}`;
  if (keepFocus) { const el = document.getElementById('cu-q'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }
}

function cuBar() {
  const n = CU.sel.size;
  if (!n) return '';
  const entries = (S.forms || []).filter(f => CU.sel.has(f.slug)).reduce((s, f) => s + (f.count || 0), 0);
  return `<div class="cu-bar">
    <div><b>${n}</b> selected <span class="cu-dim">· ${entries.toLocaleString()} entries</span></div>
    <div class="cu-bar-btns">
      <button class="btn-a btn-ghost-a" onclick="cuClear()">Clear</button>
      <button class="btn-a btn-danger-a" onclick="cuDeleteSelected()">Delete ${n}</button>
    </div>
  </div>`;
}

function cuToggle(slug) { CU.sel.has(slug) ? CU.sel.delete(slug) : CU.sel.add(slug); cuRender(); }
function cuToggleAll(on) { cuVisible().forEach(x => on ? CU.sel.add(x.f.slug) : CU.sel.delete(x.f.slug)); cuRender(); }
function cuClear() { CU.sel.clear(); cuRender(); }

function cuDeleteSelected() {
  const forms = (S.forms || []).filter(f => CU.sel.has(f.slug));
  if (!forms.length) return;
  const entries = forms.reduce((s, f) => s + (f.count || 0), 0);
  const withData = forms.filter(f => f.count > 0).length;
  const bd = document.createElement('div');
  bd.className = 'modal-backdrop';
  bd.innerHTML = `
    <div class="modal-box dlg-modal-final">
      <div class="dlg-modal-icon-tight">[!]</div>
      <div class="dlg-modal-title-lg">Delete ${forms.length} form${forms.length === 1 ? '' : 's'}?</div>
      <div class="dlg-modal-note">This permanently deletes the forms and <b class="dlg-text-danger">${entries.toLocaleString()} entries</b>${withData ? ` (${withData} form${withData === 1 ? ' has' : 's have'} data)` : ''}. It cannot be undone.</div>
      <div class="cu-names">${forms.slice(0, 8).map(f => afEsc(f.title)).join('<br>')}${forms.length > 8 ? `<br>…and ${forms.length - 8} more` : ''}</div>
      <div class="dlg-modal-note-tight">Type <b class="dlg-text-strong">DELETE</b> to confirm</div>
      <input class="a-search dlg-input-confirm" id="cu-confirm" autocomplete="off" placeholder="DELETE">
      <div class="modal-actions dlg-modal-actions-center">
        <button class="btn-a btn-danger-a" id="cu-yes" disabled>Delete ${forms.length}</button>
        <button class="btn-a btn-ghost-a" id="cu-no">Cancel</button>
      </div>
    </div>`;
  document.body.appendChild(bd);
  const inp = bd.querySelector('#cu-confirm'), yes = bd.querySelector('#cu-yes');
  inp.oninput = () => { yes.disabled = inp.value.trim() !== 'DELETE'; };
  inp.focus();
  bd.querySelector('#cu-no').onclick = () => bd.remove();
  bd.onclick = e => { if (e.target === bd) bd.remove(); };
  yes.onclick = () => { bd.remove(); cuRunDelete(forms.map(f => f.slug)); };
}

async function cuRunDelete(slugs) {
  let done = 0; const failed = [];
  showProgress('Deleting forms…', '0 / ' + slugs.length);
  for (const slug of slugs) {
    try {
      const res = await api({ action: 'deleteForm', slug, password: S.password });
      if (res.success) done++; else failed.push(slug);
    } catch (e) { failed.push(slug); }
    updateProgress(Math.round((done + failed.length) / slugs.length * 100), (done + failed.length) + ' / ' + slugs.length);
  }
  hideProgress();
  toast(failed.length ? `${done} deleted, ${failed.length} failed` : `${done} form${done === 1 ? '' : 's'} deleted`, failed.length ? 'error' : 'success');
  renderCleanup();
}

// ════════════════════════════════════════════════════════
// VIEW: FORM BUILDER (create or edit)
// ════════════════════════════════════════════════════════
async function renderFormBuilder(slug, cloneFrom) {
  document.getElementById('root').innerHTML = adminShell(`
    <div style="text-align:center;padding:60px"><span class="spin spin-lg"></span></div>
  `);

  let existing = null;
  S.mgrPwdKnown = false;
  let template = null;       // when duplicating: the form we copy fields/settings from
  let responseCount = 0;
  if (cloneFrom) {
    try {
      const tRes = await api({ action: 'getForm', slug: cloneFrom });
      if (tRes.success) template = tRes;
    } catch (e) {}
    if (!template) { toast('Source form not found', 'error'); go('#/admin'); return; }
  }
  if (slug) {
    try {
      const [formRes, respRes] = await Promise.all([
        api({ action: 'getForm', slug, password: S.password }),   // admin token → also returns the manager password
        api({ action: 'getResponses', slug }).catch(()=>({rows:[]}))
      ]);
      if (formRes.success) existing = formRes;
      S.mgrPwdKnown = !!(existing && typeof existing.managerPassword === 'string');
      // Count data rows (exclude header)
      responseCount = respRes.rows ? Math.max(0, respRes.rows.length - 1) : 0;
    } catch (e) {}
  }

  // Structure-safe mode: if form has responses, protect structural changes by default
  S.structSafeMode = responseCount > 0;

  const src = existing || template;   // what to prefill the builder from
  S.editFields = src && src.def && src.def.fields
    ? JSON.parse(JSON.stringify(src.def.fields)).map(f => {
        const backToFront = {TEXT:'text',NUMBER:'number',PARAGRAPH_TEXT:'paragraph',LIST:'dropdown',MULTIPLE_CHOICE:'radio',CHECKBOX:'checkbox',DATE:'date',FILE_UPLOAD:'file'};
        f.type = backToFront[f.type] || (f.type||'text').toLowerCase();
        if (!f.dependsOn)  f.dependsOn  = '';
        if (!f.optionsMap) f.optionsMap = {};
        return f;
      })
    : [];

  const title     = existing ? existing.title : (template ? template.title + ' (Copy)' : '');
  const desc      = src && src.def ? (src.def.description || '') : '';
  const accent    = src && src.def ? (src.def.accentColor || '#2563eb') : '#2563eb';
  const hideBranding = src && src.def ? (src.def.hideBranding || false) : false;
  const rfi       = src && src.def ? (src.def.renameFieldIndex !== undefined ? src.def.renameFieldIndex : -1) : -1;
  S.editRfi = rfi;  // persist for renderRenameSection
  const slugVal   = existing ? existing.slug : (template ? slugify(template.slug + '-copy') : '');

  document.getElementById('root').innerHTML = adminShell(`
    <div class="breadcrumb">
      <a onclick="go('#/admin')">Dashboard</a>
      <span class="breadcrumb-sep">›</span>
      <span>${existing ? 'Edit Form' : (template ? 'Duplicate Form' : 'New Form')}</span>
    </div>
    <div class="a-topbar">
      <div>
        <div class="a-page-title">${existing ? 'Edit <span>' + existing.title + '</span>' : (template ? 'Duplicate <span>' + template.title + '</span>' : 'Create <span>New Form</span>')}</div>
        <div class="a-page-sub">${existing ? 'Modify form fields and settings' : (template ? 'Fields and settings are copied — set a new title &amp; URL slug, edit what you need, then create' : 'Build a new data collection form')}</div>
      </div>
      <div style="display:flex;gap:8px">
        <button class="btn-a btn-ghost-a" onclick="go('#/admin')">Cancel</button>
        <button class="btn-a btn-primary-a" onclick="saveForm(${existing ? `'${slug}'` : 'null'})">
          ${existing ? 'Save Changes' : (template ? 'Create Duplicate' : 'Create Form')}
        </button>
      </div>
    </div>

    ${responseCount > 0 ? `
    <div id="struct-warning-banner" style="margin-bottom:20px;border-radius:12px;padding:14px 18px;
      background:rgba(251,191,36,.06);border:1.5px solid rgba(251,191,36,.3);
      display:flex;align-items:flex-start;gap:12px;flex-wrap:wrap">
      <div style="font-size:1.1em;flex-shrink:0;margin-top:2px;color:#f59e0b">&#9888;</div>
      <div style="flex:1;min-width:0">
        <div style="font-weight:700;font-size:.88em;color:#f59e0b;margin-bottom:4px">This form has ${responseCount} response${responseCount>1?'s':''} — structural changes need care</div>
        <div style="font-size:.8em;color:#6b7280;line-height:1.5">
          Safe to change: field labels, required toggle, choices, add new fields.
          <strong style="color:#f59e0b">Moving (&#8593;&#8595;) or deleting (&#215;) fields</strong> will shift spreadsheet columns — a confirmation dialog will appear before each action.
        </div>
      </div>
    </div>` : ''}

    ${template ? `
    <div style="margin-bottom:20px;border-radius:12px;padding:14px 18px;background:rgba(99,102,241,.07);border:1.5px solid rgba(99,102,241,.3);font-size:.82em;line-height:1.6;color:#818cf8">
      <strong>Duplicating "${template.title}"</strong> — all ${S.editFields.length} fields, accent colour, branding &amp; public-mode settings are copied.
      <span style="color:#6b7280">Entries (submissions) are <strong>not</strong> copied. <strong>Change the title and URL slug below</strong>, set a manager password if needed, edit the fields you want, then press Create Form.</span>
    </div>` : ''}

    <div class="builder-wrap">
      <!-- Form identity -->
      <div class="builder-section">
        <div class="builder-section-title">Form Identity</div>
        <div class="a-input-wrap">
          <label class="a-label">Form Title *</label>
          <input class="a-input" id="b-title" value="${title}" placeholder="e.g. Printo Cards — Staff ID" oninput="if(!this.dataset.slugEdited)document.getElementById('b-slug').value=slugify(this.value)">
        </div>
        <div>
          <div class="a-input-wrap">
            <label class="a-label">URL Slug * ${existing ? '<span style="color:#fbbf24;font-size:.85em">(cannot change)</span>' : ''}</label>
            <input class="a-input" id="b-slug" value="${slugVal}" placeholder="e.g. printo-cards" ${existing ? 'readonly style="opacity:.5"' : ''} oninput="this.dataset.slugEdited='1';this.value=slugify(this.value)">
            ${!existing ? '<div class="a-hint">lowercase, hyphens only — becomes the public link</div>' : ''}
          </div>
        </div>
        <div class="a-input-wrap">
          <label class="a-label">Description (shown on form)</label>
          <textarea class="a-input a-textarea" id="b-desc" placeholder="Instructions for respondents…">${desc}</textarea>
        </div>
        <div class="a-input-wrap">
          <label class="a-label">Form Accent Color</label>
          <div class="color-swatch-row">
            ${ACCENT_PRESETS.map(c => `
              <div class="color-swatch ${c===accent?'active':''}" style="background:${c}" onclick="setAccent('${c}')" data-color="${c}"></div>
            `).join('')}
            <div class="color-custom" title="Custom color">
              <input type="color" id="b-color-custom" value="${accent}" oninput="setAccent(this.value)" title="Custom">
            </div>
          </div>
          <input type="hidden" id="b-accent" value="${accent}">
		  <div class="a-toggle-row" style="margin-top:14px">
  <span class="a-toggle-label">Hide Footer Branding</span>
  <label class="toggle">
    <input type="checkbox" id="b-hide-branding" 
      ${(src && src.def && src.def.hideBranding) ? 'checked' : ''}>
    <span class="toggle-track"></span>
  </label>
</div>
<div class="a-hint">If checked, "Powered by Printo Cards &amp; Technologies" will be hidden on the public form.</div>


          <div style="margin-top:16px;padding:14px;background:rgba(99,102,241,.06);border:1px solid rgba(99,102,241,.18);border-radius:10px">
            <label class="a-label" style="color:#818cf8;margin-bottom:6px;display:flex;align-items:center;gap:6px">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
              Manager Password
            </label>
            <div style="display:flex;gap:8px;align-items:center">
              <input class="a-input" id="b-manager-pwd" type="password"
                value="${existing && existing.managerPassword ? afEsc(existing.managerPassword) : ''}"
                placeholder="Set a password for manager view…" autocomplete="new-password">
              <button type="button" onclick="toggleManagerPwdVisibility()"
                style="padding:9px 12px;border-radius:8px;border:1px solid rgba(255,255,255,.1);background:rgba(255,255,255,.05);color:#94a3b8;cursor:pointer;font-size:.8em;flex-shrink:0"
                id="mgr-pwd-toggle">Show</button>
            </div>
            <div class="a-hint" style="margin-top:6px">Share this password with the manager/headmaster. They can see, edit and delete all entries from the public form link without accessing the admin panel. Clear the box and save to remove it.</div>
          </div>
        </div>
      </div>

      <!-- Fields -->
      <div class="builder-section">
        <div class="builder-section-title">Form Fields</div>
        <div id="fields-list" class="fields-list-wrap"></div>
        <div id="dup-settings"></div>
        <div class="fb-addbar">
          <button type="button" class="fb-add fb-add-main" onclick="addField()">
            <span class="fb-add-ico"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg></span>
            <span><b>Add field</b><small>Start with a blank field</small></span>
          </button>
          <button type="button" class="fb-add fb-add-preset" id="preset-picker-btn" onclick="togglePresetPicker()">
            <span class="fb-add-ico"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg></span>
            <span><b>Add from preset</b><small>Reuse a saved field</small></span>
          </button>
        </div>
        <div id="preset-picker-panel" class="fb-preset-panel" style="display:none">
          <div class="fb-preset-head">
            <span>Your saved presets</span>
            <a onclick="go('#/presets')">Manage &rarr;</a>
          </div>
          <div id="preset-picker-list"></div>
        </div>
        <div style="margin-top:20px" id="rename-field-section" style="display:none"></div>
      </div>

      <!-- Save button bottom -->
      <div style="display:flex;gap:10px;justify-content:flex-end;padding-top:8px">
        <button class="btn-a btn-ghost-a" onclick="go('#/admin')">Cancel</button>
        <button class="btn-a btn-primary-a" onclick="saveForm(${existing ? `'${slug}'` : 'null'})">
          ${existing ? 'Save Changes' : 'Create Form'}
        </button>
      </div>
    </div>
  `);

  renderFieldsList();
}

function setAccent(color) {
  document.getElementById('b-accent').value = color;
  document.querySelectorAll('.color-swatch').forEach(s => {
    s.classList.toggle('active', s.dataset.color === color);
  });
}
// ════════════════════════════════════════════════════════
// PRESETS — synced via D1, cached in localStorage per device
// ════════════════════════════════════════════════════════
// Presets used to live only in localStorage, so a preset created on one
// device never showed up on another. They're now stored server-side (one
// shared row for the whole account), with localStorage acting purely as a
// cache so that reading presets — which happens constantly while building
// a form (picker, avatars, etc.) — never has to wait on or pay for a
// network round trip. The cache is refreshed from the server ONLY in two
// cases: it's missing entirely (first time ever on this device), or the
// admin taps the Presets page's Refresh button. There's no time-based
// polling — a device that never touches the Refresh button will keep
// serving the same cached list indefinitely, which is fine for its own
// edits (those update the cache immediately, see savePresets below) but
// means edits made on OTHER devices only show up here once Refresh is
// tapped. That trade-off is intentional: it keeps this at zero ongoing
// D1 reads instead of one every few minutes on every open device.
const PRESETS_CACHE_KEY = 'fbp_presets_cache';

function getPresetsCache() {
  try { return JSON.parse(localStorage.getItem(PRESETS_CACHE_KEY) || 'null'); } catch(e) { return null; }
}
function setPresetsCache(presets, updatedAt) {
  localStorage.setItem(PRESETS_CACHE_KEY, JSON.stringify({
    presets: presets || [],
    updatedAt: updatedAt || null,
    fetchedAt: Date.now(),
  }));
}

// Synchronous read — always returns instantly from the local cache.
// Everything that renders presets (picker, avatars, edit modal) uses this.
function getPresets() {
  const cache = getPresetsCache();
  return cache ? cache.presets : [];
}

// Pulls fresh presets from the server only if there's no local cache at
// all, or a refresh is explicitly forced (Refresh button). Returns true
// if it actually hit the network, false if it served from cache (no D1
// read at all) — e.g. every ordinary page view on a device that already
// has a cache does nothing here.
let _presetsSyncing = false;
async function syncPresetsIfNeeded(force) {
  const cache = getPresetsCache();
  if (!force && cache) return false;
  if (_presetsSyncing) return false;
  _presetsSyncing = true;
  try {
    const res = await api({ action: 'getPresets' });
    if (res.success) {
      // One-time migration: presets used to live only in this browser's
      // localStorage under the old key. If the server has nothing yet and
      // this device still has that old data, treat it as the seed for the
      // shared server copy instead of silently wiping it out.
      if ((!res.presets || res.presets.length === 0) && !cache) {
        let legacy = [];
        try { legacy = JSON.parse(localStorage.getItem('fbp_presets') || '[]'); } catch (e) {}
        if (legacy.length > 0) {
          setPresetsCache(legacy, null);
          await savePresets(legacy); // pushes to server, then refreshes the cache with the real updatedAt
          return true;
        }
      }
      setPresetsCache(res.presets, res.updatedAt);
    }
    return true;
  } catch (e) {
    return false; // offline or error — keep serving the existing cache
  } finally {
    _presetsSyncing = false;
  }
}

// Writes presets to the server, and updates the local cache immediately
// with the value we already know — no extra read needed to confirm it.
async function savePresets(list) {
  setPresetsCache(list, new Date().toISOString()); // optimistic — UI reflects it now
  try {
    const res = await api({ action: 'savePresets', password: S.password, presets: list });
    if (res.success) setPresetsCache(list, res.updatedAt);
    else toast(res.error || 'Saved locally, but syncing to server failed', 'error');
  } catch (e) {
    toast('Saved locally, but syncing to server failed — check your connection', 'error');
  }
}

// Generate initials from title (e.g., "Parent Name" -> "PN")
function getInitials(title) {
  if (!title) return '??';
  const words = title.trim().split(/\s+/).filter(w => w.length > 0);
  if (words.length === 0) return '??';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

// Deterministic color generator - same title always produces same color
function getColorForTitle(title) {
  const colors = [
    '#2563eb', // blue
    '#7c3aed', // purple
    '#059669', // green
    '#e11d48', // red
    '#ea580c', // orange
    '#0891b2', // cyan
    '#9333ea', // violet
    '#dc2626', // crimson
    '#0284c7', // sky
    '#16a34a', // emerald
  ];
  let hash = 0;
  for (let i = 0; i < title.length; i++) {
    hash = ((hash << 5) - hash) + title.charCodeAt(i);
    hash |= 0;
  }
  return colors[Math.abs(hash) % colors.length];
}

// Render avatar with initials or emoji
function renderPresetAvatar(preset) {
  if (preset.icon && preset.icon.trim() !== '') {
    return `<div style="width:36px;height:36px;border-radius:8px;background:rgba(240,68,0,.1);border:1px solid rgba(240,68,0,.2);display:flex;align-items:center;justify-content:center;font-size:1.1em">${preset.icon}</div>`;
  }
  const initials = getInitials(preset.title);
  const color = getColorForTitle(preset.title);
  return `<div style="width:36px;height:36px;border-radius:8px;background:${color}20;border:1px solid ${color}40;display:flex;align-items:center;justify-content:center;font-size:.85em;font-weight:700;color:${color}">${initials}</div>`;
}

function renderPresets() {
  const presets = getPresets();
  document.getElementById('root').innerHTML = adminShell(`
    <div class="breadcrumb">
      <a onclick="go('#/admin')">Dashboard</a>
      <span class="breadcrumb-sep">›</span>
      <span>Field Presets</span>
    </div>
    <div class="a-topbar">
      <div>
        <div class="a-page-title">Field <span>Presets</span></div>
        <div class="a-page-sub">Saved field templates for quick reuse when building forms</div>
      </div>
      <div style="display:flex;gap:8px">
        <button class="btn-a" id="presets-refresh-btn" onclick="refreshPresets()" title="Pull in presets created on other devices">↻ Refresh</button>
        <button class="btn-a btn-primary-a" onclick="openPresetModal()">+ New Preset</button>
      </div>
    </div>

    ${presets.length === 0 ? `
      <div style="text-align:center;padding:60px 20px;color:#4a5370">
        <div style="font-size:2em;margin-bottom:12px">⚡</div>
        <div style="font-weight:600;margin-bottom:6px">No presets yet</div>
        <div style="font-size:.85em">Create preset fields you use often — Name, Photo, Blood Group, etc.</div>
      </div>` : `
      <div style="display:grid;gap:10px;margin-top:4px">
        ${presets.map((p, i) => `
          <div class="preset-card" style="display:flex;align-items:center;justify-content:space-between;padding:14px 18px;border-radius:12px">
            <div style="display:flex;align-items:center;gap:14px">
              ${renderPresetAvatar(p)}
              <div>
                <div class="preset-title" style="font-weight:600;font-size:.95em">${p.title}</div>
                <div class="preset-meta" style="font-size:.76em;margin-top:2px">
                  ${FIELD_TYPES.find(t=>t.val===p.type)?.label||p.type}
                  ${p.required?'· Required':''}
                  ${p.choices&&p.choices.length?'· '+p.choices.length+' choices':''}
                </div>
              </div>
            </div>
            <div style="display:flex;gap:6px">
              <button class="btn-a btn-ghost-a btn-sm-a" onclick="openPresetModal(${i})">Edit</button>
              <button class="btn-a btn-ghost-a btn-sm-a" style="color:#f87171;border-color:rgba(248,113,113,.3)" onclick="deletePreset(${i})">Delete</button>
            </div>
          </div>`).join('')}
      </div>`}

    <!-- Modal -->
    <div id="preset-modal" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:1000;display:none;align-items:center;justify-content:center">
      <div class="preset-modal-card" style="border-radius:16px;padding:28px;width:100%;max-width:440px;margin:20px">
        <div class="preset-modal-title" style="font-size:1.05em;font-weight:700;margin-bottom:20px" id="preset-modal-title">New Preset</div>

        <div style="margin-bottom:14px">
          <label class="preset-modal-label" style="font-size:.8em;display:block;margin-bottom:5px">Icon (emoji) - optional</label>
          <div style="display:flex;align-items:center;gap:12px">
            <input id="pm-icon" class="a-input" maxlength="4" placeholder="Leave empty for auto-initials" style="width:60px;padding:8px;font-size:1.2em;text-align:center">
            <div class="preset-modal-hint" style="font-size:.75em;line-height:1.4">Leave empty to auto-generate initials from field label</div>
          </div>
        </div>
        <div style="margin-bottom:14px">
          <label class="preset-modal-label" style="font-size:.8em;display:block;margin-bottom:5px">Field Label *</label>
          <input id="pm-title" class="a-input" placeholder="e.g. Full Name" style="width:100%;padding:9px 12px;font-size:.9em;box-sizing:border-box">
        </div>
        <div style="margin-bottom:14px">
          <label class="preset-modal-label" style="font-size:.8em;display:block;margin-bottom:5px">Field Type</label>
          <select id="pm-type" class="field-type-select" style="width:100%" onchange="updatePresetChoicesVisibility()">
            ${FIELD_TYPES.map(t=>`<option value="${t.val}">${t.label}</option>`).join('')}
          </select>
        </div>
        <div style="margin-bottom:14px">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:.85em">
            <input type="checkbox" id="pm-required"> Required field
          </label>
        </div>
        <div id="pm-choices-wrap" style="display:none;margin-bottom:14px">
          <label class="preset-modal-label" style="font-size:.8em;display:block;margin-bottom:5px">Choices (one per line)</label>
          <textarea id="pm-choices" class="a-input" rows="4" placeholder="Option 1&#10;Option 2&#10;Option 3" style="width:100%;padding:9px 12px;font-size:.85em;box-sizing:border-box;resize:vertical"></textarea>
        </div>

        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:8px">
          <button class="btn-a btn-ghost-a" onclick="closePresetModal()">Cancel</button>
          <button class="btn-a btn-primary-a" onclick="savePresetFromModal()">Save Preset</button>
        </div>
      </div>
    </div>
  `, 'presets');

  // Background check — only hits the server the very first time this device
  // has no presets cache at all; otherwise this resolves to false and does
  // nothing further. Re-renders only when it actually pulled something new.
  // To see edits made on OTHER devices after that, use the Refresh button.
  syncPresetsIfNeeded().then(didFetch => {
    if (didFetch && location.hash === '#/presets') renderPresets();
  });
}

async function refreshPresets() {
  const btn = document.getElementById('presets-refresh-btn');
  if (btn) { btn.disabled = true; btn.textContent = '↻ Refreshing…'; }
  await syncPresetsIfNeeded(true);
  toast('Presets refreshed', 'success');
  renderPresets();
}

let _editPresetIdx = -1;

function openPresetModal(idx) {
  _editPresetIdx = idx !== undefined ? idx : -1;
  const modal = document.getElementById('preset-modal');
  if (!modal) return;
  modal.style.display = 'flex';

  if (_editPresetIdx >= 0) {
    const p = getPresets()[_editPresetIdx];
    document.getElementById('preset-modal-title').textContent = 'Edit Preset';
    document.getElementById('pm-icon').value    = p.icon || '';
    document.getElementById('pm-title').value   = p.title || '';
    document.getElementById('pm-type').value    = p.type || 'text';
    document.getElementById('pm-required').checked = !!p.required;
    document.getElementById('pm-choices').value = (p.choices||[]).join('\n');
  } else {
    document.getElementById('preset-modal-title').textContent = 'New Preset';
    document.getElementById('pm-icon').value    = '';
    document.getElementById('pm-title').value   = '';
    document.getElementById('pm-type').value    = 'text';
    document.getElementById('pm-required').checked = false;
    document.getElementById('pm-choices').value = '';
  }
  updatePresetChoicesVisibility();
}

function closePresetModal() {
  const modal = document.getElementById('preset-modal');
  if (modal) modal.style.display = 'none';
}

function updatePresetChoicesVisibility() {
  const type = document.getElementById('pm-type')?.value || '';
  const wrap = document.getElementById('pm-choices-wrap');
  if (wrap) wrap.style.display = ['dropdown','radio','checkbox'].includes(type) ? '' : 'none';
}

function savePresetFromModal() {
  const title = (document.getElementById('pm-title')?.value || '').trim();
  if (!title) { alert('Please enter a field label.'); return; }
  const type     = document.getElementById('pm-type')?.value || 'text';
  const required = document.getElementById('pm-required')?.checked || false;
  const iconVal  = (document.getElementById('pm-icon')?.value || '').trim();
  // Only store icon if user provided one; empty string means use auto-initials
  const icon     = iconVal !== '' ? iconVal : '';
  const choicesRaw = document.getElementById('pm-choices')?.value || '';
  const choices  = ['dropdown','radio','checkbox'].includes(type)
    ? choicesRaw.split('\n').map(c=>c.trim()).filter(Boolean)
    : [];

  const preset = { icon, title, type, required, choices };
  const list   = getPresets();

  if (_editPresetIdx >= 0) {
    list[_editPresetIdx] = preset;
  } else {
    list.push(preset);
  }
  savePresets(list);
  closePresetModal();
  renderPresets();
}

function deletePreset(idx) {
  const list = getPresets();
  const name = list[idx]?.title || 'this preset';
  if (!window.confirm('Delete preset "' + name + '"?')) return;
  list.splice(idx, 1);
  savePresets(list);
  renderPresets();
}
// One colour per card (by position) so each field is easy to tell apart
const FIELD_COLORS = [['#3b82f6','59,130,246'],['#8b5cf6','139,92,246'],['#10b981','16,185,129'],['#f43f5e','244,63,94'],
                      ['#f59e0b','245,158,11'],['#06b6d4','6,182,212'],['#ec4899','236,72,153'],['#84cc16','132,204,22']];
const FIELD_TYPES = [
  { val: 'text',      label: 'Short Text' },
  { val: 'number',    label: 'Number' },
  { val: 'paragraph', label: 'Paragraph' },
  { val: 'dropdown',  label: 'Dropdown' },
  { val: 'radio',     label: 'Multiple Choice' },
  { val: 'checkbox',  label: 'Checkboxes' },
  { val: 'date',      label: 'Date' },
  { val: 'file',      label: 'File Upload' },
  { val: 'unique_id', label: 'Unique ID' },
];

// structSafeMode is informational only — move/delete each show their own confirm dialog

function renderStructBanner() { /* static banner — no dynamic update needed */ }
function togglePresetPicker() {
  const panel = document.getElementById('preset-picker-panel');
  if (!panel) return;
  const isOpen = panel.style.display !== 'none';
  if (isOpen) { panel.style.display = 'none'; return; }

  const presets = getPresets();
  const list    = document.getElementById('preset-picker-list');
  if (list) {
    if (presets.length === 0) {
      list.innerHTML = `<div class="fb-preset-empty">No presets saved yet. <a onclick="go('#/presets')">Create one &rarr;</a></div>`;
    } else {
      list.innerHTML = `<div class="fb-preset-chips">` +
        presets.map((p, i) => `
          <button type="button" class="fb-preset-chip" onclick="addFieldFromPreset(${i})">
            ${renderPresetAvatar(p)}
            <span>${afEsc(p.title)}</span>
          </button>`).join('') + `</div>`;
    }
  }
  panel.style.display = '';
}

function addFieldFromPreset(idx) {
  const preset = getPresets()[idx];
  if (!preset) return;
  S.editFields.forEach(f => { f.expanded = false; });
  S.editFields.push({
    id:       'fld_' + Date.now(),
    title:    preset.title,
    type:     preset.type,
    required: preset.required,
    choices:  [...(preset.choices || [])],
    dependsOn:  '',
    optionsMap: {},
    expanded: true
  });
  document.getElementById('preset-picker-panel').style.display = 'none';
  renderFieldsList();
  setTimeout(() => {
    const inputs = document.querySelectorAll('.field-title-input');
    if (inputs.length) inputs[inputs.length - 1].scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, 50);
}
function addField() {
  // Adding at end is always safe — never blocked
  S.editFields.forEach(f => { f.expanded = false; });
  S.editFields.push({ id: 'fld_' + Date.now(), title: '', type: 'text', required: true, choices: [], dependsOn: '', optionsMap: {}, expanded: true });
  renderFieldsList();
  setTimeout(() => {
    const inputs = document.querySelectorAll('.field-title-input');
    if (inputs.length) inputs[inputs.length - 1].focus();
  }, 50);
}

function removeField(i) {
  if (S.structSafeMode) {
    confirm(
      'Delete field?',
      `Delete "${S.editFields[i].title || 'this field'}"? It disappears from the form, the public page and future CSV exports. Answers already collected stay in the database but are no longer shown.`,
      () => { S.editFields.splice(i, 1); renderFieldsList(); },
      true
    );
    return;
  }
  S.editFields.splice(i, 1);
  renderFieldsList();
}

// ── Reorder by dragging (mouse + touch). Answers are stored by field id, so reordering never
//    breaks existing data — no confirmation needed. ──
let _fiDrag = null;
function fiScrollParent(el) {
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return window;
}
function fiDragStart(ev, i) {
  if (ev.pointerType === 'mouse' && ev.button !== 0) return;
  ev.preventDefault();
  if (_fiDrag) return;
  const list = document.getElementById('fields-list');
  const card = list && list.children[i];
  if (!card || !card.classList.contains('field-item')) return;
  list.classList.add('fi-sorting');                 // collapse every card so all rows have the same height
  const rect = card.getBoundingClientRect();
  const ph = document.createElement('div');
  ph.className = 'fi-placeholder';
  ph.style.height = rect.height + 'px';
  list.insertBefore(ph, card);
  card.style.cssText += `;position:fixed;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;z-index:9999;pointer-events:none;margin:0`;
  card.classList.add('fi-dragging');
  document.body.classList.add('fi-no-select');
  const grab = Math.min(Math.max(ev.clientY - rect.top, 10), Math.max(rect.height - 10, 10));
  _fiDrag = { list, card, ph, grab, y: ev.clientY, scroller: fiScrollParent(list), raf: 0 };
  fiPlace();
  window.addEventListener('pointermove', fiDragMove);
  window.addEventListener('pointerup', fiDragEnd);
  window.addEventListener('pointercancel', fiDragEnd);
  _fiDrag.raf = requestAnimationFrame(fiAutoScroll);
}
function fiDragMove(e) { if (!_fiDrag) return; _fiDrag.y = e.clientY; fiPlace(); }
function fiPlace() {
  const d = _fiDrag; if (!d) return;
  d.card.style.top = (d.y - d.grab) + 'px';
  let before = null;
  for (const c of d.list.children) {
    if (c === d.card || c === d.ph) continue;
    const r = c.getBoundingClientRect();
    if (d.y < r.top + r.height / 2) { before = c; break; }
  }
  if (before) { if (d.ph.nextElementSibling !== before) d.list.insertBefore(d.ph, before); }
  else if (d.list.lastElementChild !== d.ph) d.list.appendChild(d.ph);
}
function fiAutoScroll() {
  const d = _fiDrag; if (!d) return;
  const vh = window.innerHeight, edge = 90;
  let dy = 0;
  if (d.y < edge) dy = -Math.ceil((edge - d.y) / 5);
  else if (d.y > vh - edge) dy = Math.ceil((d.y - (vh - edge)) / 5);
  if (dy) { if (d.scroller === window) window.scrollBy(0, dy); else d.scroller.scrollTop += dy; fiPlace(); }
  d.raf = requestAnimationFrame(fiAutoScroll);
}
function fiDragEnd() {
  const d = _fiDrag; if (!d) return;
  _fiDrag = null;
  cancelAnimationFrame(d.raf);
  window.removeEventListener('pointermove', fiDragMove);
  window.removeEventListener('pointerup', fiDragEnd);
  window.removeEventListener('pointercancel', fiDragEnd);
  d.list.insertBefore(d.card, d.ph);
  d.ph.remove();
  const order = [...d.list.children].filter(c => c.classList.contains('field-item')).map(c => +c.dataset.idx);
  d.list.classList.remove('fi-sorting');
  document.body.classList.remove('fi-no-select');
  if (order.some((v, k) => v !== k)) { const old = S.editFields; S.editFields = order.map(k => old[k]); }
  renderFieldsList();
}
// Keyboard: focus the grip, then Arrow Up / Down moves the field
function fiHandleKey(e, i) {
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
  e.preventDefault();
  const j = i + (e.key === 'ArrowUp' ? -1 : 1);
  if (j < 0 || j >= S.editFields.length) return;
  [S.editFields[i], S.editFields[j]] = [S.editFields[j], S.editFields[i]];
  renderFieldsList();
  const hs = document.querySelectorAll('.fi-handle'); if (hs[j]) hs[j].focus();
}
// Clicking the coloured card header (not its inputs / buttons) opens / closes the options
function fieldHeaderClick(e, i) {
  if (e.target.closest('input,select,button,textarea,a,label,.fi-req,.fi-handle')) return;
  const f = S.editFields[i];
  if (!f || !(['dropdown', 'radio', 'checkbox', 'file'].includes(f.type))) return;   // nothing to open for simple fields
  toggleFieldExpand(i);
}

// Asterisk button in the card header: red = required
function toggleRequired(i, btn) {
  const f = S.editFields[i]; f.required = !f.required;
  btn.classList.toggle('on', f.required);
  btn.setAttribute('aria-pressed', f.required ? 'true' : 'false');
  btn.title = f.required ? 'Required — click to make optional' : 'Optional — click to make required';
}

// "Depends on another field" switch (cascading dropdowns)
function toggleDependsOn(i, on) {
  const f = S.editFields[i];
  if (on) { f._depOn = true; renderFieldsList(); return; }
  const hasData = f.dependsOn && Object.keys(f.optionsMap || {}).length;
  const apply = () => { f._depOn = false; if (f.dependsOn) { f.dependsOn = ''; f.optionsMap = {}; f.choices = []; } renderFieldsList(); };
  if (!hasData) { apply(); return; }
  renderFieldsList();   // put the switch back until the user confirms
  confirm('Turn off dependency?', 'The options you entered for each parent value will be removed.', apply, true, 'Yes, turn off', 'Keep');
}

function showToastSafe(msg) {
  const t = document.createElement('div');
  t.textContent = msg;
  t.style.cssText = 'position:fixed;bottom:90px;left:50%;transform:translateX(-50%);background:#1a1d2e;color:#f59e0b;border:1px solid rgba(251,191,36,.3);padding:9px 18px;border-radius:10px;font-size:.82em;font-weight:600;z-index:99999;white-space:nowrap;box-shadow:0 4px 20px rgba(0,0,0,.4)';
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2200);
}

function toggleFieldExpand(i) {
  const isExpanded = S.editFields[i].expanded;
  // Accordion: collapse all, then open only the clicked one (unless it was already open)
  S.editFields.forEach((f, idx) => { f.expanded = false; });
  if (!isExpanded) S.editFields[i].expanded = true;
  renderFieldsList();
  // Scroll the newly opened card into view
  if (!isExpanded) {
    setTimeout(() => {
      const cards = document.querySelectorAll('.field-item');
      if (cards[i]) cards[i].scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 50);
  }
}

function updateField(i, key, value) {
  S.editFields[i][key] = value;
  if (key === 'type' && value === 'unique_id') S.editFields[i].required = false;
  if (key === 'type') renderFieldsList(); // re-render to show/hide choices
  // When dependsOn changes, reset the optionsMap so stale data doesn't carry over
  if (key === 'dependsOn') {
    S.editFields[i].optionsMap = {};
    S.editFields[i].choices    = [];
  }
}

// Update one parent-choice slice of the cascading options map
function updateCascadeMap(fieldIdx, parentChoice, rawText) {
  if (!S.editFields[fieldIdx].optionsMap) S.editFields[fieldIdx].optionsMap = {};
  const vals = rawText.split('\n').map(s => s.trim()).filter(Boolean);
  if (vals.length) {
    S.editFields[fieldIdx].optionsMap[parentChoice] = vals;
  } else {
    delete S.editFields[fieldIdx].optionsMap[parentChoice];
  }
}

// Duplicate check: which fields must ALL match for two entries to count as duplicates.
function renderDupSettings() {
  const box = document.getElementById('dup-settings');
  if (!box) return;
  const cands = (S.editFields || []).map((f, i) => ({ f, i })).filter(({ f }) => f.type !== 'file' && f.type !== 'unique_id' && (f.title || '').trim());
  if (cands.length < 2) { box.innerHTML = ''; return; }
  const chosen = cands.filter(({ f }) => f.dupKey).length;
  box.innerHTML = `
    <div class="dupset">
      <div class="dupset-head">
        <div class="dupset-title">Duplicate check</div>
        <div class="dupset-mode">${chosen ? chosen + ' field' + (chosen === 1 ? '' : 's') + ' selected' : 'Default'}</div>
      </div>
      <div class="dupset-hint">${chosen
        ? 'Two entries are duplicates only when <b>all</b> selected fields match.'
        : 'Default: the first 4 text/number/date fields must match. Tick fields below to choose your own.'}</div>
      <div class="dupset-chips">
        ${cands.map(({ f, i }) => `<label class="dupset-chip ${f.dupKey ? 'on' : ''}"><input type="checkbox" ${f.dupKey ? 'checked' : ''} onchange="S.editFields[${i}].dupKey=this.checked;renderDupSettings()">${afEsc(f.title)}</label>`).join('')}
      </div>
      ${chosen ? `<button type="button" class="dupset-reset" onclick="S.editFields.forEach(f=>f.dupKey=false);renderDupSettings()">Reset to default</button>` : ''}
    </div>`;
}

function renderFieldsList() {
  const list = document.getElementById('fields-list');
  if (!list) return;
  setTimeout(renderDupSettings, 0);

  if (!S.editFields.length) {
    list.innerHTML = `<div class="fb-empty">No fields yet. Use <b>Add field</b> below to start.</div>`;
  } else {
    list.innerHTML = S.editFields.map((f, i) => {
      const needsChoices = ['dropdown', 'radio', 'checkbox'].includes(f.type);
      const hasOpts = needsChoices || f.type === 'file' || f.type === 'unique_id';   // only these types have extra options to expand
      const typeOpts = FIELD_TYPES.map(t =>
        `<option value="${t.val}" ${f.type === t.val ? 'selected' : ''}>${t.label}</option>`
      ).join('');
      const col = FIELD_COLORS[i % FIELD_COLORS.length];
      return `
        <div class="field-item ${(f.expanded && hasOpts) ? 'expanded' : ''} ${hasOpts ? '' : 'no-opts'}" data-idx="${i}" style="--fc:${col[0]};--fc-rgb:${col[1]}">
          <div class="field-item-header" onclick="fieldHeaderClick(event,${i})" ${hasOpts ? `title="Click to ${f.expanded ? 'close' : 'open'} options"` : ''}>
            <span class="fi-handle" title="Drag to reorder" tabindex="0" onpointerdown="fiDragStart(event,${i})" onkeydown="fiHandleKey(event,${i})">
              <svg width="14" height="18" viewBox="0 0 14 18" fill="currentColor"><circle cx="4" cy="4" r="1.7"/><circle cx="10" cy="4" r="1.7"/><circle cx="4" cy="9" r="1.7"/><circle cx="10" cy="9" r="1.7"/><circle cx="4" cy="14" r="1.7"/><circle cx="10" cy="14" r="1.7"/></svg>
            </span>
            <span class="fi-num">${i + 1}</span>
            <input class="field-title-input" value="${afEsc(f.title)}" placeholder="Field name…"
              oninput="S.editFields[${i}].title=this.value;renderRenameSection()">
            <select class="field-type-select" onchange="updateField(${i},'type',this.value)">
              ${typeOpts}
            </select>
            ${f.type === 'unique_id' ? '<span style="width:30px;height:30px;flex-shrink:0" aria-hidden="true"></span>' : `<button type="button" class="fi-reqbtn ${f.required ? 'on' : ''}" aria-pressed="${f.required ? 'true' : 'false'}"
              title="${f.required ? 'Required — click to make optional' : 'Optional — click to make required'}" onclick="toggleRequired(${i},this)">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 3.5v17M4.6 7.75l14.8 8.5M19.4 7.75L4.6 16.25"/></svg>
            </button>`}
            <button type="button" class="field-del-btn" onclick="removeField(${i})" title="Delete field">&#215;</button>
            <span class="fi-chev-slot">${hasOpts ? `<svg class="fi-chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>` : ''}</span>
          </div>
          ${(f.expanded && hasOpts) ? `
          <div class="field-choices-wrap">
            ${needsChoices ? (() => {
              // Which other dropdown fields could this one depend on?
              const parentCandidates = S.editFields
                .filter((pf, pi) => pi !== i && ['dropdown','radio'].includes(pf.type) && !pf.dependsOn)
                .map(pf => `<option value="${pf.id}" ${f.dependsOn===pf.id?'selected':''}>${pf.title||'(untitled)'}</option>`)
                .join('');

              const depOn = !!f.dependsOn || !!f._depOn;
              const dependsOnSelect = `
                <div class="fb-dep">
                  <span class="fb-dep-lbl">Depends on another field</span>
                  <label class="toggle"><input type="checkbox" ${depOn ? 'checked' : ''} ${(!parentCandidates && !depOn) ? 'disabled' : ''} onchange="toggleDependsOn(${i},this.checked)"><span class="toggle-track"></span></label>
                  ${depOn
                    ? `<select class="field-type-select fb-dep-select" onchange="updateField(${i},'dependsOn',this.value);renderFieldsList()">
                         <option value="">Select parent field…</option>
                         ${parentCandidates}
                       </select>`
                    : `<span class="fb-dep-note">${parentCandidates ? 'Show different options depending on another dropdown (e.g. Course → Branch)' : 'Add another dropdown field first to use this'}</span>`}
                </div>`;

              if (depOn) {
                if (!f.dependsOn) return dependsOnSelect + `<div class="a-hint" style="margin-top:8px">Choose the parent field above, then enter the options for each of its values.</div>`;
                // Find parent field choices to build the map UI
                const parentField = S.editFields.find(pf => pf.id === f.dependsOn);
                const parentChoices = parentField ? (parentField.choices || []) : [];
                if (!parentChoices.length) {
                  return dependsOnSelect + `<div class="a-hint" style="color:#f59e0b">Parent field has no options yet — add options to it first.</div>`;
                }
                const mapSections = parentChoices.map(pc => {
                  const existing = (f.optionsMap && f.optionsMap[pc]) ? f.optionsMap[pc].join('\n') : '';
                  return `
                    <div style="margin-bottom:10px">
                      <label class="a-label" style="font-size:.78em;color:#94a3b8;margin-bottom:3px">When "${pc}":</label>
                      <textarea class="a-input a-textarea" rows="3"
                        style="min-height:60px;font-family:'JetBrains Mono',monospace;font-size:.78em"
                        placeholder="Option A&#10;Option B&#10;Option C"
                        oninput="updateCascadeMap(${i},'${pc.replace(/'/g,"\\'")}',this.value)">${existing}</textarea>
                    </div>`;
                }).join('');
                return dependsOnSelect + `
                  <label class="a-label" style="margin-top:12px;margin-bottom:6px">Options per parent value (one per line)</label>
                  <div class="fb-map-grid">${mapSections}</div>`;
              } else {
                return dependsOnSelect + `
                  <label class="a-label" style="margin-top:12px">Options (one per line)</label>
                  <textarea class="a-input a-textarea" style="min-height:80px;font-family:'JetBrains Mono',monospace;font-size:.8em"
                    placeholder="Option 1&#10;Option 2&#10;Option 3"
                    oninput="S.editFields[${i}].choices=this.value.split('\\n').map(s=>s.trim()).filter(Boolean)">${(f.choices || []).join('\n')}</textarea>`;
              }
            })() : ''}
            ${f.type === 'unique_id' ? `<div class="a-hint">Shown disabled on the public form and left blank when people submit. You allot the numbers yourself from the <b>Responses</b> page using the <b>Allot IDs</b> button (prefix, suffix, start and step are set there).</div>` : ''}
            ${f.type === 'file' ? `
              <div class="a-toggle-row" style="margin-top:10px">
                <span class="a-toggle-label">Enable image crop for this field</span>
                <label class="toggle">
                  <input type="checkbox" ${f.cropEnabled ? 'checked' : ''} onchange="S.editFields[${i}].cropEnabled=this.checked;renderFieldsList()">
                  <span class="toggle-track"></span>
                </label>
              </div>
              ${f.cropEnabled ? `
              <div class="a-toggle-row" style="margin-top:8px">
                <span class="a-toggle-label" style="font-size:.82em">Free crop (no fixed ratio)</span>
                <label class="toggle">
                  <input type="checkbox" ${f.cropFree ? 'checked' : ''} onchange="S.editFields[${i}].cropFree=this.checked;renderFieldsList()">
                  <span class="toggle-track"></span>
                </label>
              </div>
              ${!f.cropFree ? `
              <div style="margin-top:10px;display:flex;gap:10px;align-items:flex-end">
                <div style="flex:1">
                  <label class="a-label" style="margin-bottom:4px">Width (mm)</label>
                  <input class="a-input" type="number" min="5" max="300" placeholder="35" value="${f.cropWidthMm||35}" style="height:38px"
                    oninput="S.editFields[${i}].cropWidthMm=+this.value||35">
                </div>
                <div style="flex:1">
                  <label class="a-label" style="margin-bottom:4px">Height (mm)</label>
                  <input class="a-input" type="number" min="5" max="300" placeholder="45" value="${f.cropHeightMm||45}" style="height:38px"
                    oninput="S.editFields[${i}].cropHeightMm=+this.value||45">
                </div>
                <div style="font-size:.74em;color:#5a6177;padding-bottom:10px;white-space:nowrap">at 300 dpi</div>
              </div>
              <div class="a-hint">Default: 35×45mm (passport size). User crops to this ratio.</div>
              ` : `<div class="a-hint" style="margin-top:6px">User can crop freely to any size.</div>`}
              ` : ''}
              <div class="a-hint" style="margin-top:6px">Uploaded files saved to Drive → <strong>${(document.getElementById('b-slug') || {value:'[slug]'}).value || '[slug]'}</strong>/</div>
            ` : ''}
          </div>` : ''}
        </div>`;
    }).join('');
  }

  renderRenameSection();
}

function renderRenameSection() { renderDupSettings(); }

async function saveForm(existingSlug) {
  const title  = document.getElementById('b-title').value.trim();
  const slug   = existingSlug || document.getElementById('b-slug').value.trim();
  const desc   = document.getElementById('b-desc').value.trim();
  const accent = document.getElementById('b-accent').value;
  const hideBranding = document.getElementById('b-hide-branding').checked;

  if (!title) { toast('Please enter a form title', 'error'); document.getElementById('b-title').focus(); return; }
  if (!slug && !existingSlug) { toast('Please enter a URL slug', 'error'); document.getElementById('b-slug').focus(); return; }
  if (!S.editFields.length) { toast('Add at least one field', 'error'); return; }
  if (S.editFields.some(f => !f.title.trim())) { toast('All fields must have a name', 'error'); return; }

  const payload = {
    action: existingSlug ? 'updateForm' : 'createForm',
    password: S.password,
    slug,
    title,
    description: desc,
    fields: S.editFields.map((f, fi) => ({
      id: f.id || ('fld_' + (Date.now() + fi)),
      title: f.title.trim(),
      type: f.type.toUpperCase().replace('PARAGRAPH', 'PARAGRAPH_TEXT').replace('DROPDOWN', 'LIST').replace('RADIO', 'MULTIPLE_CHOICE').replace('CHECKBOX', 'CHECKBOX').replace('DATE', 'DATE').replace('FILE', 'FILE_UPLOAD').replace('NUMBER', 'NUMBER').replace('TEXT', 'TEXT'),
      required: f.type === 'unique_id' ? false : !!f.required,
      dupKey: !!f.dupKey && f.type !== 'file' && f.type !== 'unique_id',
      choices: f.choices || [],
      dependsOn:  f.dependsOn  || '',       // field ID this dropdown depends on
      optionsMap: f.optionsMap || {},       // { parentChoice: [childChoices] }
      cropEnabled: !!f.cropEnabled,
      cropFree: !!f.cropFree,
      cropWidthMm: f.cropEnabled ? (+f.cropWidthMm||35) : 35,
      cropHeightMm: f.cropEnabled ? (+f.cropHeightMm||45) : 45
    })),
    renameFieldId: '',
    accentColor: accent,
    hideBranding: hideBranding,
    ...((S.mgrPwdKnown || ((document.getElementById('b-manager-pwd') || {}).value || '').trim())
      ? { managerPassword: ((document.getElementById('b-manager-pwd') || {}).value || '').trim() }
      : {}  // field couldn't be prefilled → empty = keep the existing password
    )
  };

  const btn = document.querySelector('.a-main .btn-primary-a');
  if (btn) { btn.innerHTML = '<span class="spin"></span> Saving…'; btn.disabled = true; }
  showProgress(existingSlug ? 'Updating form…' : 'Creating form…', 'Saving to server');

  try {
    const res = await apiPost(payload);
    hideProgress();
    if (res.success) {
      toast(existingSlug ? 'Form updated successfully' : 'Form created!', 'success');
      go('#/admin');
    } else {
      toast(res.error || 'Failed to save', 'error');
      if (btn) { btn.innerHTML = existingSlug ? 'Save Changes' : 'Create Form'; btn.disabled = false; }
    }
  } catch (e) {
    hideProgress();
    toast('Error: ' + e.message, 'error');
    if (btn) { btn.innerHTML = existingSlug ? 'Save Changes' : 'Create Form'; btn.disabled = false; }
  }
}

// ════════════════════════════════════════════════════════
// VIEW: RESPONSES (admin)
// ════════════════════════════════════════════════════════
async function renderResponses(slug) {
  document.getElementById('root').innerHTML = adminShell(`
    <div style="padding:24px 0">
      <div style="height:28px;width:220px;margin-bottom:8px" class="skel"></div>
      <div style="height:16px;width:140px;margin-bottom:24px" class="skel"></div>
      <div style="height:48px;border-radius:12px;margin-bottom:16px" class="skel"></div>
      <div style="height:36px;width:300px;border-radius:20px;margin-bottom:16px" class="skel"></div>
      ${[1,2,3,4,5].map(() => `
        <div style="display:flex;gap:12px;background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.07);border-radius:12px;padding:12px 14px;margin-bottom:10px">
          <div class="skel" style="width:58px;height:74px;border-radius:9px;flex-shrink:0"></div>
          <div style="flex:1;display:flex;flex-direction:column;gap:8px;padding-top:4px">
            <div class="skel" style="height:10px;width:25%"></div>
            <div class="skel" style="height:14px;width:60%"></div>
            <div class="skel" style="height:10px;width:20%"></div>
            <div class="skel" style="height:12px;width:45%"></div>
          </div>
        </div>`).join('')}
    </div>
  `);

  let formDef = null, subs = [];
  try {
    const [fRes, sRes] = await Promise.all([
      api({ action: 'getForm', slug }),
      api({ action: 'getManagerSubmissions', slug, managerPassword: S.password, offset: 0, limit: 50 })
    ]);
    if (fRes.success) formDef = fRes;
    if (sRes.success) {
      S.submissions = sRes.records || [];
      S.subOffset   = S.submissions.length;
      S.subHasMore  = !!sRes.hasMore;
      S.subTotal    = sRes.total || S.submissions.length;
      S.searchActive  = false;
      S.searchResults = [];
    }
  } catch (e) {
    hideProgress();
    document.getElementById('root').innerHTML = adminShell(`<div class="empty"><div class="empty-icon">[!]</div><div class="empty-text">${e.message}</div></div>`);
    return;
  }

  S.currentForm = formDef;
  S.currentSort = 'newest';
  S.searchQ     = '';
  adminFilterReset(); _afAll = null; _afOpen = false; _afGroupOpen = {}; _afLoading = false;
  hideProgress();
  renderResponsesView(slug, formDef);

  // Fetch fresh dup count from server in background — updates pill/subtitle
  // without blocking page render
  try {
    const dupRes = await api({ action: 'getPublicDuplicates', slug, deviceId: '' });
    if (dupRes.success) {
      const freshGroups = dupRes.groups.length;
      const subEl = document.querySelector('.a-page-sub');
      if (subEl) subEl.textContent = `${(typeof S.subTotal === 'number') ? S.subTotal : S.submissions.length} entries · ${freshGroups} duplicates`;
      const dupPill = document.querySelector('.resp-stat-pill.dup');
      if (dupPill) dupPill.innerHTML = `&#9888; ${freshGroups} dup${freshGroups>1?'s':''}`;
      const pillEl = document.getElementById('admin-dup-pill');
      if (pillEl) pillEl.outerHTML = adminDupPillHtml(freshGroups, slug);
    }
  } catch(e) { /* silent — pill stays with client-side count if server fails */ }
}

function renderResponsesView(slug, formDef) {
  const title   = formDef ? formDef.title : slug;
  const fields  = (formDef && formDef.def && formDef.def.fields) ? formDef.def.fields : [];
  const locked  = formDef ? formDef.locked : false;
  const count   = (typeof S.subTotal === 'number') ? S.subTotal : S.submissions.length;
  const dups    = computeDuplicates(S.submissions, fields);
  const origin  = location.origin + location.pathname.replace(/index\.html$/, '');
  const pubLink = origin + '#/form/' + slug;

  document.getElementById('root').innerHTML = adminShell(`
    <div class="breadcrumb">
      <a onclick="go('#/admin')">Dashboard</a>
      <span class="breadcrumb-sep">›</span>
      <span>${title}</span>
    </div>
    <div class="a-topbar">
      <div>
        <div class="a-page-title">Responses <span>${title}</span></div>
        <div class="a-page-sub" style="font-family:'JetBrains Mono',monospace">${count} entries · ${dups.count} duplicates</div>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
        <button class="btn-a btn-ghost-a btn-sm-a" onclick="copyLink('${slug}')" title="Copy public link">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="margin-right:4px;vertical-align:middle"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>Copy Link
        </button>
        <button class="btn-a btn-ghost-a btn-sm-a" onclick="go('#/edit/${slug}')"><span style="display:inline-flex;align-items:center;gap:4px"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;flex-shrink:0" ><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg> Edit Form</span></button>
        <button class="btn-a btn-ghost-a btn-sm-a" onclick="toggleFormLockAndRefresh('${slug}',${locked})">
            ${locked
              ? '<span style="display:inline-flex;align-items:center;gap:4px"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg> Unlock</span>'
              : '<span style="display:inline-flex;align-items:center;gap:4px"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg> Lock</span>'}
          </button>
        <button class="btn-a btn-danger-a btn-sm-a" onclick="clearFormDataFlow('${slug}')" title="Delete all entries of this form (keeps the form for reuse)"><span style="display:inline-flex;align-items:center;gap:4px"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg> Clear data</span></button>
      </div>
    </div>

    ${locked ? `<div style="background:rgba(245,158,11,.08);border:1px solid rgba(245,158,11,.2);color:#fbbf24;padding:12px 16px;border-radius:10px;font-size:.84em;margin-bottom:20px">
      🔒 This form is locked — no new submissions or edits accepted.
    </div>` : ''}

    <div class="resp-toolbar">
      <div class="resp-toolbar-search">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/></svg>
        <input id="resp-search" placeholder="Search all entries…" value="${S.searchQ}" oninput="adminSearchInput(this.value,'${slug}')">
      </div>
      <span class="resp-stat-pill" id="resp-count-pill">${count} entr${count===1?'y':'ies'}</span>
      ${fields.some(f => (f.type || '').includes('UNIQUE_ID')) ? `<button class="btn-a btn-primary-a btn-sm-a" id="btn-allot" onclick="openAllotIds('${slug}')">Allot IDs</button>` : ''}
      <button class="btn-a btn-ghost-a btn-sm-a" id="btn-csv" onclick="exportCSV('${slug}')">&#8595; CSV</button>
      <button class="btn-a btn-ghost-a btn-sm-a" id="btn-photos" onclick="showPhotoDownloadModal('${slug}')">&#128247; Download Photos</button>
      <button class="btn-a btn-ghost-a btn-sm-a" onclick="openFormSheet('${slug}')" title="Open Google Sheet">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-right:4px;vertical-align:middle"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>Open Sheet
      </button>
    </div>
    <div class="sort-pill-row">
      ${['newest','oldest','name'].map(s => `<div class="sort-pill ${S.currentSort===s?'active':''}" data-s="${s}" onclick="S.currentSort='${s}';renderResponseCards('${slug}');document.querySelectorAll('.sort-pill').forEach(p=>p.classList.toggle('active',p.dataset.s==='${s}'))">${s==='newest'?'Newest':s==='oldest'?'Oldest':'A–Z'}</div>`).join('')}
      <div class="af-toggle" id="pec-expand-all" onclick="pecToggleAll()">Expand all</div>
      <div class="af-toggle" id="af-toggle" onclick="adminToggleFilters('${slug}')"></div>
      ${adminDupPillHtml(dups.count, slug)}
    </div>
    <div id="resp-filters"></div>
    <div id="resp-cards"></div>
  `);

  renderResponseCards(slug);
  adminRenderFilters(slug);
}

let _adminSearchTimer = null;
function adminSearchInput(val, slug) {
  S.searchQ = val;
  clearTimeout(_adminSearchTimer);
  if (!val.trim() || adminFilterActive()) {
    // Empty — just re-filter the loaded page instantly, no API call needed
    renderResponseCards(slug);
    return;
  }
  // Non-empty — debounce only to avoid hammering the server mid-keystroke,
  // then call the server to search ALL rows (not just the loaded 50)
  _adminSearchTimer = setTimeout(() => adminSearchServer(val.trim(), slug), 350);
}

async function adminSearchServer(q, slug) {
  const inp = document.getElementById('resp-search');
  if (inp) inp.style.opacity = '0.5';
  try {
    const res = await api({ action: 'searchSubmissions', slug, query: q, password: S.password });
    if (res.success) {
      S.searchResults = res.records || [];
      S.searchActive  = true;
    }
  } catch(e) { /* silently fall back to local results */ }
  if (inp) inp.style.opacity = '1';
  renderResponseCards(slug);
}

// ════════════════════════════════════════════════════════
// ADMIN FILTERS — dropdown / checkbox fields + submission date
// A filter needs the WHOLE dataset (the page only holds ~50 rows), so the
// full list is fetched once, only when a filter is first used, and cached.
// CSV export and photo download then use exactly the filtered rows.
// ════════════════════════════════════════════════════════
let _afDrop = {};                                   // { fieldIdx: Set<value> }
let _afDate = { type: null, from: null, to: null };
let _afOpen = false;
let _afGroupOpen = {};
let _afAll = null;                                  // full dataset cache
let _afLoading = false;
const AF_FILTER_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>';

function afEsc(s) { return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function adminFormFields() { return S.currentForm && S.currentForm.def ? S.currentForm.def.fields || [] : []; }
function adminFilterActive() { return Object.values(_afDrop).some(s => s.size > 0) || _afDate.type !== null; }
function adminFilterReset() { _afDrop = {}; _afDate = { type: null, from: null, to: null }; }

function adminChoicesOf(f) {
  const raw = (f.choices && f.choices.length) ? f.choices : Object.values(f.optionsMap || {}).flat();
  const out = [];
  raw.forEach(c => { const v = typeof c === 'string' ? c : (c.value || c.label || String(c)); if (v && !out.includes(v)) out.push(v); });
  return out;
}

function adminFilterMatch(r, fields) {
  for (const [fi, vals] of Object.entries(_afDrop)) {
    if (!vals || !vals.size) continue;
    const idx = parseInt(fi);
    const t   = ((fields[idx] && fields[idx].type) || '').toUpperCase();
    const ans = (r.answers[idx] || '').trim();
    if (t.includes('CHECKBOX')) {
      const picked = ans.split(',').map(x => x.trim());
      if (![...vals].some(v => picked.includes(v))) return false;
    } else if (!vals.has(ans)) return false;
  }
  if (_afDate.type) {
    if (!r.timestamp) return false;
    const d = new Date(r.timestamp);
    const today = new Date(); today.setHours(0,0,0,0);
    if (_afDate.type === 'today') {
      const tm = new Date(today); tm.setDate(today.getDate() + 1);
      if (d < today || d >= tm) return false;
    } else if (_afDate.type === 'yesterday') {
      const y = new Date(today); y.setDate(today.getDate() - 1);
      if (d < y || d >= today) return false;
    } else if (_afDate.type === 'range') {
      if (_afDate.from) { const a = new Date(_afDate.from); a.setHours(0,0,0,0);       if (d < a) return false; }
      if (_afDate.to)   { const b = new Date(_afDate.to);   b.setHours(23,59,59,999); if (d > b) return false; }
    }
  }
  return true;
}

async function adminEnsureAll(slug) {
  if (!_afAll) _afAll = await fetchAllManagerSubmissions(slug, S.password);
  return _afAll;
}
// Rows matching the active filter (or everything when no filter) — used by CSV + photo download
async function adminFilteredAll(slug) {
  const all = await adminEnsureAll(slug);
  const fields = adminFormFields();
  return adminFilterActive() ? all.filter(r => adminFilterMatch(r, fields)) : all;
}

async function adminLoadAllThenRender(slug) {
  if (_afLoading) return;
  _afLoading = true;
  adminRenderFilters(slug); renderResponseCards(slug);
  try { await adminEnsureAll(slug); }
  catch (e) { toast('Could not load all entries: ' + e.message, 'error'); }
  _afLoading = false;
  adminRenderFilters(slug); renderResponseCards(slug);
}
function adminToggleFilters(slug) {
  _afOpen = !_afOpen;
  if (_afOpen && !_afAll) { adminLoadAllThenRender(slug); return; }   // counts need the full dataset
  adminRenderFilters(slug);
}
function adminFilterChanged(slug) {
  if (adminFilterActive() && !_afAll) { adminLoadAllThenRender(slug); return; }
  adminRenderFilters(slug); renderResponseCards(slug);
}
function adminTogglePill(slug, fi, ci) {
  const f = adminFormFields()[fi]; if (!f) return;
  const val = adminChoicesOf(f)[ci]; if (val === undefined) return;
  if (!_afDrop[fi]) _afDrop[fi] = new Set();
  _afDrop[fi].has(val) ? _afDrop[fi].delete(val) : _afDrop[fi].add(val);
  adminFilterChanged(slug);
}
function adminToggleGroup(key, slug) { _afGroupOpen[key] = _afGroupOpen[key] === false; adminRenderFilters(slug); }
function adminSetDate(slug, type) {
  _afDate = (_afDate.type === type)
    ? { type: null, from: null, to: null }
    : { type, from: type === 'range' ? _afDate.from : null, to: type === 'range' ? _afDate.to : null };
  adminFilterChanged(slug);
}
function adminDateRange(slug) {
  _afDate = { type: 'range', from: (document.getElementById('af-from') || {}).value || null, to: (document.getElementById('af-to') || {}).value || null };
  if (!_afDate.from && !_afDate.to) _afDate.type = null;
  adminFilterChanged(slug);
}
function adminClearFilters(slug) { adminFilterReset(); adminRenderFilters(slug); renderResponseCards(slug); }

// Toolbar bits that depend on the filter (button labels, counts, toggle badge)
function adminUpdateFilterLabels() {
  const fields   = adminFormFields();
  const active   = adminFilterActive();
  const total    = (typeof S.subTotal === 'number') ? S.subTotal : S.submissions.length;
  const matching = (active && _afAll) ? _afAll.filter(r => adminFilterMatch(r, fields)).length : null;
  const nActive  = Object.values(_afDrop).filter(s => s.size).length + (_afDate.type ? 1 : 0);
  const tog = document.getElementById('af-toggle');
  if (tog) {
    tog.classList.toggle('active', _afOpen || active);
    tog.innerHTML = AF_FILTER_SVG + 'Filter' + (nActive ? `<span class="af-badge">${nActive}</span>` : '');
  }
  const tag = (active && matching !== null) ? ` <span class="af-btn-tag">${matching} filtered</span>` : '';
  const csv = document.getElementById('btn-csv');     if (csv) csv.innerHTML = '&#8595; CSV' + tag;
  const ph  = document.getElementById('btn-photos'); if (ph)  ph.innerHTML  = '&#128247; Download Photos' + tag;
  const cnt = document.getElementById('resp-count-pill');
  if (cnt) cnt.textContent = (active && matching !== null) ? `${matching} of ${total} entries` : `${total} entr${total === 1 ? 'y' : 'ies'}`;
  return matching;
}

function adminRenderFilters(slug) {
  const matching = adminUpdateFilterLabels();
  const host = document.getElementById('resp-filters');
  if (!host) return;
  const active = adminFilterActive();
  if (!_afOpen && !active) { host.innerHTML = ''; return; }

  const fields = adminFormFields();
  const total  = (typeof S.subTotal === 'number') ? S.subTotal : S.submissions.length;
  const eligible = fields.map((f, i) => ({ f, i })).filter(({ f }) => {
    const t = (f.type || '').toUpperCase();
    return (t.includes('LIST') || t.includes('MULTIPLE_CHOICE') || t.includes('CHECKBOX')) && adminChoicesOf(f).length > 0;
  });

  const groups = eligible.map(({ f, i }) => {
    const open = _afGroupOpen[i] !== false;
    const sel  = _afDrop[i] ? _afDrop[i].size : 0;
    const pills = adminChoicesOf(f).map((cv, ci) => {
      const cnt = _afAll ? _afAll.filter(r => {
        const a = (r.answers[i] || '').trim();
        return (f.type || '').toUpperCase().includes('CHECKBOX') ? a.split(',').map(x => x.trim()).includes(cv) : a === cv;
      }).length : '…';
      const on = _afDrop[i] && _afDrop[i].has(cv) ? 'active' : '';
      return `<span class="af-pill ${on}" onclick="adminTogglePill('${slug}',${i},${ci})">${afEsc(cv)} <span class="af-cnt">${cnt}</span></span>`;
    }).join('');
    return `<div class="af-group">
      <div class="af-head" onclick="adminToggleGroup('${i}','${slug}')"><span>${afEsc(f.title)}</span><span class="af-sel">${sel ? sel + ' selected' : ''}</span><span class="af-chev ${open ? 'open' : ''}">&#9662;</span></div>
      ${open ? `<div class="af-pills">${pills}</div>` : ''}
    </div>`;
  }).join('');

  const dOpen = _afGroupOpen['__date__'] !== false;
  const dp = (t, label) => `<span class="af-pill ${_afDate.type === t ? 'active' : ''}" onclick="adminSetDate('${slug}','${t}')">${label}</span>`;
  const dateGroup = `<div class="af-group">
    <div class="af-head" onclick="adminToggleGroup('__date__','${slug}')"><span>Submission date</span><span class="af-sel">${_afDate.type ? '1 selected' : ''}</span><span class="af-chev ${dOpen ? 'open' : ''}">&#9662;</span></div>
    ${dOpen ? `<div class="af-pills">${dp('today','Today')}${dp('yesterday','Yesterday')}${dp('range','Date range')}</div>
    ${_afDate.type === 'range' ? `<div class="af-range">
      <label>From</label><input type="date" id="af-from" value="${_afDate.from || ''}" onchange="adminDateRange('${slug}')">
      <label>To</label><input type="date" id="af-to" value="${_afDate.to || ''}" onchange="adminDateRange('${slug}')">
    </div>` : ''}` : ''}
  </div>`;

  const bar = active ? `<div class="af-bar">
      ${AF_FILTER_SVG}
      <span>Filter active — ${matching === null ? '…' : matching} of ${total} entries. CSV &amp; Download Photos will include only these.</span>
      <button class="btn-a btn-ghost-a btn-sm-a af-reset" onclick="adminClearFilters('${slug}')">Reset filter</button>
    </div>` : '';

  host.innerHTML = `<div class="af-panel">
    ${_afLoading ? '<div class="af-loading"><span class="spin"></span> Loading all entries to build filters…</div>' : ''}
    <div class="af-grid">${groups}${dateGroup}</div>
    ${bar}
  </div>`;
}

function renderResponseCards(slug) {
  const fields  = S.currentForm && S.currentForm.def ? S.currentForm.def.fields || [] : [];
  const q       = (S.searchQ || '').toLowerCase();
  const fActive = adminFilterActive();
  if (fActive) { S.searchActive = false; S.searchResults = []; }   // filters + search both run locally on the full set
  const dups    = computeDuplicates(_afAll || S.submissions, fields);
  const dupRows = new Set(dups.groups.flatMap(g => g.map(r => r.row)));

  // If a server search is active, use those results directly (they cover
  // the whole sheet, not just the loaded page). If the query is cleared,
  // reset back to the locally loaded page.
  if (!q && S.searchActive) {
    S.searchResults = [];
    S.searchActive  = false;
  }

  let sorted = S.searchActive ? [...(S.searchResults || [])] : [...((fActive && _afAll) ? _afAll : S.submissions)];
  if (fActive && _afAll && !S.searchActive) sorted = sorted.filter(r => adminFilterMatch(r, fields));
  if (!S.searchActive) {
    if (S.currentSort === 'newest') sorted.sort((a,b) => b.timestamp - a.timestamp);
    else if (S.currentSort === 'oldest') sorted.sort((a,b) => a.timestamp - b.timestamp);
    else if (S.currentSort === 'name') sorted.sort((a,b) => (a.answers[0]||'').localeCompare(b.answers[0]||''));
  }
  if (q && !S.searchActive) sorted = sorted.filter(r => r.answers.some(a => (a||'').toLowerCase().includes(q)));

  const container = document.getElementById('resp-cards');
  if (!container) return;
  adminUpdateFilterLabels();

  if (fActive && !_afAll) {
    container.innerHTML = `<div class="empty"><div class="empty-text"><span class="spin"></span>&nbsp; Loading all entries to apply the filter…</div></div>`;
    return;
  }
  if (!sorted.length) {
    container.innerHTML = `<div class="empty"><div class="empty-icon"><svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;flex-shrink:0" opacity="0.25"><rect x="3" y="3" width="18" height="18" rx="2"/></svg></div><div class="empty-text">${q ? 'No results for "'+q+'"' : (fActive ? 'No entries match the selected filters' : 'No submissions yet')}</div></div>`;
    return;
  }

  // Find photo field index
  const photoIdx = fields.findIndex(f => f.type && f.type.includes('FILE_UPLOAD'));

  function adminCardHtml(r) {
    const isDup  = dupRows.has(r.row);
    const photo  = photoIdx >= 0 ? r.answers[photoIdx] || '' : '';
    const src    = photo ? getDriveThumb(photo) : '';

    let photoCompact  = src
      ? `<div class="pec-compact-photo"><img src="${src}" alt="" onerror="this.parentNode.classList.add('pec-no-photo');this.remove()"></div>`
      : `<div class="pec-compact-photo pec-no-photo"></div>`;
    let photoExpanded = src
      ? `<div class="pec-exp-photo"><img src="${src}" alt="" onerror="this.parentNode.classList.add('pec-no-photo');this.remove()"></div>`
      : `<div class="pec-exp-photo pec-no-photo"></div>`;

    if (photoIdx < 0) { photoCompact = ''; photoExpanded = ''; }   // form has no photo field → no photo box
    const textFields  = fields.map((f,i) => ({f,i})).filter(({i}) => i !== photoIdx);
    const isUidF      = f => (f.type || '').toUpperCase().includes('UNIQUE_ID');
    const nameFields  = textFields.filter(({f}) => !isUidF(f));   // Unique ID is never the card title
    const nameField   = nameFields[0];
    const compactName = nameField ? (r.answers[nameField.i] || '—') : '—';
    const compactSub  = nameFields.slice(1,3).map(({f,i}) => {
      let v = r.answers[i] || '';
      if (f.type && f.type.includes('DATE')) v = normalizeDate(v);
      return v;
    }).filter(Boolean).join(' · ');

    const filledTextFields = textFields.filter(({f,i}) => !!(r.answers[i] || '').trim());
    const emptyTextFields  = textFields.filter(({f,i}) => !(r.answers[i] || '').trim() && !(f.type || '').toUpperCase().includes('UNIQUE_ID'));

    const gridCells = filledTextFields.map(({f,i}) => {
      let v = r.answers[i] || '';
      if (f.type && f.type.includes('DATE')) v = normalizeDate(v);
      const isFull = (f.type && f.type.includes('PARAGRAPH')) || v.length > 28;
      return `<div class="pec-exp-cell${isFull ? ' full' : ''}" style="align-self:flex-start">
        <span class="pec-exp-lbl">${f.title}</span>
        <span class="pec-exp-val">${v}</span>
      </div>`;
    }).join('');

    // Not-filled fields collapse into a single compact line instead of each
    // reserving their own grid cell — keeps the card height sane even when
    // a form has many optional fields left blank.
    const notFilledNote = emptyTextFields.length
      ? `<div class="pec-not-filled-note"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 9v4M12 17h.01M10.29 3.86 1.82 18a1.5 1.5 0 0 0 1.29 2.25h17.78A1.5 1.5 0 0 0 22.18 18L13.71 3.86a1.5 1.5 0 0 0-2.42 0Z"/></svg><span><b>Not filled:</b> ${emptyTextFields.map(({f}) => f.title).join(', ')}</span></div>`
      : '';

    const ts = r.timestamp
      ? new Date(r.timestamp).toLocaleDateString('en-GB', { day:'2-digit', month:'short', year:'numeric' })
        + ' · ' + new Date(r.timestamp).toLocaleTimeString('en-GB', { hour:'2-digit', minute:'2-digit', hour12:true })
      : '';

    return `<div class="pec-id-card admin-pec" id="apec-${r.row}" onclick="toggleAdminPec(${r.row})">
      <div class="pec-compact">
        ${photoCompact}
        <div class="pec-compact-info">
          <div class="pec-compact-name">${isDup ? '<span style="font-size:.65em;font-weight:700;color:#f87171;margin-right:4px">⚠</span>' : ''}${compactName}</div>
          ${compactSub ? `<div class="pec-compact-sub">${compactSub}</div>` : ''}
        </div>
        <div class="pec-compact-right"><span class="pec-chevron">▼</span></div>
      </div>
      <div class="pec-expanded">
        <div class="pec-exp-hero">
          ${photoExpanded}
          <div class="pec-exp-name-block">
            <div class="pec-exp-name">${compactName}</div>
            <div class="pec-exp-role">${ts || 'Submitted'}</div>
            ${isDup ? `<div style="display:inline-flex;align-items:center;gap:4px;margin-top:7px;padding:3px 9px;border-radius:20px;background:rgba(220,38,38,.12);border:1px solid rgba(220,38,38,.2);font-size:.6em;font-weight:700;color:#f87171">⚠ Duplicate Entry</div>` : ''}
          </div>
        </div>
        <div class="pec-exp-divider"></div>
        <div class="pec-exp-grid">${gridCells}</div>
        ${notFilledNote}
        <div class="pec-exp-actions">
          <button class="pec-exp-btn-edit" onclick="event.stopPropagation();openEditRecord('${slug}',${r.row},${JSON.stringify(r.answers).replace(/"/g,'&quot;')})">✏️ Edit</button>
          <button class="pec-exp-btn-del"  onclick="event.stopPropagation();deleteRecordConfirm('${slug}',${r.row})">🗑 Delete</button>
        </div>
      </div>
    </div>`;
  }

  container.innerHTML = `<div class="responses-grid">${sorted.map(r => adminCardHtml(r)).join('')}</div>${(!S.searchActive && !fActive && S.subHasMore) ? `
    <div style="text-align:center;margin-top:18px">
      <button id="load-more-entries-btn" onclick="loadMoreResponses('${slug}')"
        style="padding:9px 20px;border-radius:8px;font-size:.82em;font-weight:600;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.04);color:#cbd5e1;cursor:pointer">
        Load 50 More (${S.submissions.length} of ${S.subTotal})
      </button>
    </div>` : ''}`;
  pecUpdateAllBtn();
}

function toggleAdminPec(row) {
  const card = document.getElementById('apec-' + row);
  if (!card) return;
  const isOpen = card.classList.contains('expanded');
  // Cards open/close independently so several can stay open side by side for comparison
  card.classList.toggle('expanded', !isOpen);
  if (!isOpen) setTimeout(() => card.scrollIntoView({ behavior:'smooth', block:'nearest' }), 50);
  pecUpdateAllBtn();
}

async function loadMoreResponses(slug) {
  const btn = document.getElementById('load-more-entries-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Loading…'; }
  try {
    const res = await api({ action: 'getManagerSubmissions', slug, managerPassword: S.password, offset: S.subOffset, limit: 50 });
    if (res.success) {
      S.submissions = S.submissions.concat(res.records || []);
      S.subOffset  += (res.records || []).length;
      S.subHasMore  = !!res.hasMore;
      if (typeof res.total === 'number') S.subTotal = res.total;
      renderResponseCards(slug);
    } else {
      toast(res.error || 'Failed to load more', 'error');
      if (btn) { btn.disabled = false; btn.textContent = 'Load 50 More'; }
    }
  } catch(e) {
    toast('Error: ' + e.message, 'error');
    if (btn) { btn.disabled = false; btn.textContent = 'Load 50 More'; }
  }
}

function expandCard(card) {
  if (event.target.closest('button')) return;
  const expanded = card.querySelector('.sub-expanded');
  if (!expanded) return;
  const showing = expanded.style.display !== 'none';
  expanded.style.display = showing ? 'none' : 'block';
  const btn = card.querySelector('button[onclick*="toggleAdminMore"]');
  if (btn) btn.textContent = showing ? '+ more' : '- less';
}

function toggleAdminMore(btn) {
  const exp = btn.previousElementSibling;
  if (!exp || !exp.classList.contains('sub-expanded')) return;
  const open = exp.style.display !== 'none';
  exp.style.display = open ? 'none' : 'block';
  btn.textContent = open ? '+ more' : '- less';
}

// Builds the ENTIRE Dup pill markup (icon, text, and — critically — the
// onclick/style/title that determine whether it's actually clickable).
// Used both for the initial render and for background refreshes, so a
// later count update can never leave a stale, mismatched onclick/title
// behind (previously only the inner text got patched, so a pill that
// started as "No Dups" — no onclick — could end up displaying a nonzero
// count while still being unclickable underneath).
function adminDupPillHtml(count, slug) {
  return count > 0
    ? `<div class="sort-pill" id="admin-dup-pill" style="background:rgba(239,68,68,.08);color:#f87171;border-color:rgba(239,68,68,.2);cursor:pointer" onclick="showDuplicates('${slug}')">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align:middle;margin-right:4px"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
        ${count} Dup${count>1?'s':''}
      </div>`
    : `<div class="sort-pill" id="admin-dup-pill" style="opacity:.4;cursor:default" title="No duplicates found">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align:middle;margin-right:4px"><polyline points="20 6 9 17 4 12"/></svg>
        No Dups
      </div>`;
}
// Which field indexes make up the duplicate key (must match the Worker's dupKeyFieldsOf).
function dupFieldIdx(fields) {
  const usable = (fields || []).map((f, i) => ({ f, i }))
    .filter(({ f }) => !(f.type || '').includes('FILE_UPLOAD') && !(f.type || '').includes('UNIQUE_ID'));
  const chosen = usable.filter(({ f }) => f.dupKey === true);
  if (chosen.length) return chosen.map(o => o.i);
  return usable.filter(({ f }) => !['LIST', 'MULTIPLE_CHOICE', 'CHECKBOX'].some(t => (f.type || '').includes(t)))
    .map(o => o.i).slice(0, 4);
}
function computeDuplicates(records, fields) {
  const keyIdx = dupFieldIdx(fields);
  if (!keyIdx.length) return { count: 0, groups: [] };
  const map = {};
  records.forEach(r => {
    const k = keyIdx.map(i => (r.answers[i]||'').trim().replace(/\s+/g,' ').toLowerCase()).join('|');
    if (!k) return;
    if (!map[k]) map[k] = [];
    map[k].push(r);
  });
  const groups = Object.values(map).filter(g => g.length > 1);
  return { count: groups.reduce((s,g) => s + g.length - 1, 0), groups };
}
async function toggleFormLockAndRefresh(slug, currentLocked) {
  showProgress(currentLocked ? 'Unlocking form…' : 'Locking form…', 'Updating on server');
  updateProgress(30, 'Connecting…');
  try {
    const res = await api({ action: 'toggleLock', slug, locked: !currentLocked, password: S.password });
    hideProgress();
    if (res.success) { toast(currentLocked ? 'Form unlocked' : 'Form locked', 'success'); renderResponses(slug); }
    else toast(res.error, 'error');
  } catch (e) { hideProgress(); toast('Error: ' + e.message, 'error'); }
}

function deleteRecordConfirm(slug, row) {
  confirm('Delete this entry?', 'This permanently removes the submission from the sheet.', async () => {
    showProgress('Deleting entry…', 'Please wait');
    try {
      const res = await apiPost({ action: 'deleteRecord', slug, row, password: S.password });
      hideProgress();
      if (res.success) {
        toast('Entry deleted', 'info');
        S.submissions = S.submissions.filter(r => r.row !== row);
        if (_afAll) _afAll = _afAll.filter(r => r.row !== row);
        // NOTE: `row` is the permanent database id, not a sheet position — ids of the
        // other entries do NOT shift after a delete. (The old code decremented them,
        // so the next Edit/Delete on a newer entry could hit the wrong student.)
        if (typeof S.subTotal === 'number') S.subTotal = Math.max(0, S.subTotal - 1);
        S.subOffset = S.submissions.length; // keep pagination cursor in sync
        renderResponseCards(slug);
        adminRenderFilters(slug);
        // Update subtitle
        const sub = document.querySelector('.a-page-sub');
        if (sub) sub.textContent = ((typeof S.subTotal === 'number') ? S.subTotal : S.submissions.length) + ' entries';
      } else { toast(res.error, 'error'); }
    } catch (e) { hideProgress(); toast(e.message, 'error'); }
  });
}

function openEditRecord(slug, row, answers) {
  const fields = S.currentForm && S.currentForm.def ? S.currentForm.def.fields || [] : [];
  const bd     = document.createElement('div');
  bd.className = 'modal-backdrop';
  bd.innerHTML = `
    <div class="modal-box edit-modal-box" style="max-width:620px">
      <div class="modal-title">Edit Entry</div>
      <div id="edit-form-fields">
        ${fields.map((f, i) => {
          if (f.type && f.type.includes('FILE_UPLOAD')) {
            const url = answers[i] || '';
            const mm  = url.match(/\/d\/([a-zA-Z0-9_-]+)/) || url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
            const thumb = mm ? `https://drive.google.com/thumbnail?id=${mm[1]}&sz=w300-h400` : url;
            const cropHint = f.cropEnabled ? `Will be cropped to ${f.cropWidthMm||35}×${f.cropHeightMm||45} mm` : 'JPG, PNG or WEBP';
            return `<div class="edit-form-field">
              <label class="edit-label">${f.title}</label>
              <div class="ef-photo-row">
                <div class="ef-photo-box ${url ? '' : 'ef-photo-fail'}" id="ef-cur-${i}">
                  ${url ? `<a href="${url}" target="_blank" rel="noopener" title="Open full size"><img src="${thumb}" alt="Current photo" onerror="this.parentNode.parentNode.classList.add('ef-photo-fail')"></a>` : ''}
                  <div class="ef-photo-empty">${url ? 'Preview not available' : 'No photo yet'}</div>
                  <span class="ef-photo-cap">${url ? 'Current' : ''}</span>
                </div>
                <div class="ef-photo-box ef-photo-newbox" id="ef-prev-${i}" style="display:none"></div>
              </div>
              <div class="ef-upload-row">
                <label class="btn-a btn-ghost-a btn-sm-a" for="ef-file-${i}" style="cursor:pointer">${url ? 'Replace photo' : 'Choose photo'}</label>
                ${pubCameraAvailable() ? `<button type="button" class="btn-a btn-ghost-a btn-sm-a" onclick="pubTakePhoto('ef-file-${i}')">${camIcon(14)} Take photo</button>` : ''}
                <input type="file" id="ef-file-${i}" accept="image/*" style="display:none">
                <span class="a-hint" id="ef-hint-${i}" style="margin:0">${cropHint}${url ? ' · leave unchanged to keep current' : ''}</span>
              </div>
            </div>`;
          }
          if (f.type && (f.type.includes('LIST') || f.type.includes('MULTIPLE_CHOICE'))) {
            // Resolve choices: cascading uses optionsMap, flat uses choices array
            let resolvedChoices = f.choices || [];
            if (f.dependsOn && f.optionsMap && Object.keys(f.optionsMap).length) {
              const parentField = fields.find(pf => pf.id === f.dependsOn);
              const parentIdx   = parentField ? fields.indexOf(parentField) : -1;
              const parentVal   = parentIdx >= 0 ? String(answers[parentIdx] ?? '') : '';
              resolvedChoices   = parentVal ? (f.optionsMap[parentVal] || []) : [];
            }
            const curVal    = String(answers[i] ?? '');
            const isDisabled = resolvedChoices.length === 0 && !!f.dependsOn;
            const optsHtml  = resolvedChoices.map(c =>
              `<div class="pub-custom-opt edit-modal-opt ${curVal===c?'selected':''}" data-val="${c}"
                onclick="adminEditPickOpt(${i},this.dataset.val)">${c}</div>`
            ).join('');
            return `<div class="edit-form-field">
              <label class="edit-label">${f.title}</label>
              <div class="pub-custom-select">
                <div class="pub-custom-select-trigger ${curVal?'selected':''}" id="aef-trigger-${i}"
                  onclick="${isDisabled ? '' : `toggleAdminEditOpts(${i})`}"
                  style="${isDisabled ? 'opacity:.45;pointer-events:none' : 'cursor:pointer'}">
                  <span id="aef-label-${i}">${curVal || (isDisabled ? '— Select parent first —' : '— Select —')}</span>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="6 9 12 15 18 9"/></svg>
                </div>
                <div class="pub-custom-select-opts" id="aef-opts-${i}" style="display:none">${optsHtml}</div>
                <input type="hidden" id="ef-${i}" value="${curVal}"
                  data-field-idx="${i}"
                  data-depends-on="${f.dependsOn||''}"
                  data-options-map="${f.dependsOn ? encodeURIComponent(JSON.stringify(f.optionsMap||{})) : ''}">
              </div>
            </div>`;
          }
          if (f.type && f.type.includes('CHECKBOX')) {
            const checked = (answers[i]||'').split(',').map(s=>s.trim());
            return `<div class="edit-form-field">
              <label class="edit-label">${f.title}</label>
              <div style="display:flex;flex-direction:column;gap:6px;padding:10px;background:rgba(255,255,255,.03);border-radius:8px">
                ${(f.choices||[]).map((c,ci) => `<label style="display:flex;align-items:center;gap:8px;font-size:.85em;cursor:pointer">
                  <input type="checkbox" id="ef-cb-${i}-${ci}" value="${c}" ${checked.includes(c)?'checked':''} style="accent-color:var(--acc)">
                  ${c}
                </label>`).join('')}
              </div>
            </div>`;
          }
          const isDate = f.type && f.type.includes('DATE');
          const isNum  = f.type && f.type.includes('NUMBER');
          const val    = isDate ? ddmmyyyyToISO(normalizeDate(answers[i]||'')) : (answers[i]||'');
          return `<div class="edit-form-field">
            <label class="edit-label">${f.title}</label>
            <input class="edit-input" id="ef-${i}" value="${val}"
              ${(f.type && f.type.includes('UNIQUE_ID')) ? 'disabled title="Allotted from the Allot IDs button" placeholder="Not allotted yet"' : ''}
              ${isDate ? 'type="date"' : ''}
              ${isNum  ? `type="text" inputmode="tel" style="font-family:DM Mono,monospace" oninput="this.value=this.value.replace(/[^0-9+\\-\\s]/g,'')"` : ''}
              ${(!isDate && !isNum) ? 'type="text"' : ''}>
          </div>`;
        }).join('')}
      </div>
      <div class="modal-actions">
        <button class="btn-a btn-ghost-a" onclick="this.closest('.modal-backdrop').remove()">Cancel</button>
        <button class="btn-a btn-primary-a" id="edit-save-btn" onclick="saveEditRecord('${slug}',${row},${JSON.stringify(answers).replace(/"/g,'&quot;')},${fields.length})">Save</button>
      </div>
    </div>`;
  document.body.appendChild(bd);
  bd.onclick = e => { if (e.target === bd) bd.remove(); };

  // Photo fields: optional crop (same as the public form) + live preview of the new photo
  window._efFiles = {};
  fields.forEach((f, i) => {
    if (!(f.type && f.type.includes('FILE_UPLOAD'))) return;
    const input = document.getElementById('ef-file-' + i);
    if (!input) return;
    input.addEventListener('change', () => {
      const file = input.files[0];
      input.value = '';
      if (!file) return;
      if (!file.type.startsWith('image/')) { toast('Please select an image file', 'error'); return; }
      const done = fobj => { window._efFiles[i] = fobj; showEfPreview(i, fobj); };
      if (f.cropEnabled) openCropModal(file, 'ef-' + i, done, +f.cropWidthMm || 35, +f.cropHeightMm || 45, !!f.cropFree);
      else done(file);
    });
  });
}

function showEfPreview(i, file) {
  const box = document.getElementById('ef-prev-' + i);
  if (!box) return;
  const reader = new FileReader();
  reader.onload = ev => {
    box.style.display = '';
    box.innerHTML = `<img src="${ev.target.result}" alt="New photo"><span class="ef-photo-cap ef-cap-new">New · ${Math.round(file.size / 1024)} KB</span>`;
  };
  reader.readAsDataURL(file);
  const cur = document.getElementById('ef-cur-' + i); if (cur) cur.classList.add('ef-photo-old');
  const hint = document.getElementById('ef-hint-' + i); if (hint) hint.textContent = 'New photo ready — it replaces the current one when you press Save';
}

// Admin edit modal — custom dropdown helpers
function toggleAdminEditOpts(idx) {
  const opts = document.getElementById('aef-opts-' + idx);
  if (!opts) return;
  // Close all other open dropdowns in this modal
  document.querySelectorAll('[id^="aef-opts-"]').forEach(el => {
    if (el.id !== 'aef-opts-' + idx) el.style.display = 'none';
  });
  opts.style.display = opts.style.display === 'none' ? 'block' : 'none';
}

function adminEditPickOpt(idx, value) {
  const hidden  = document.getElementById('ef-' + idx);
  const label   = document.getElementById('aef-label-' + idx);
  const trigger = document.getElementById('aef-trigger-' + idx);
  const opts    = document.getElementById('aef-opts-' + idx);
  if (hidden)  hidden.value = value;
  if (label)   label.textContent = value;
  if (trigger) trigger.classList.add('selected');
  opts?.querySelectorAll('.pub-custom-opt').forEach(o =>
    o.classList.toggle('selected', o.dataset.val === value)
  );
  if (opts) opts.style.display = 'none';

  // Cascade: look up from S.currentForm — no JSON passed via onclick attribute
  const fields   = S.currentForm && S.currentForm.def ? S.currentForm.def.fields || [] : [];
  const parentId = fields[idx] && fields[idx].id;
  if (!parentId) return;

  fields.forEach((f, ci) => {
    if (!f.dependsOn || f.dependsOn !== parentId) return;
    const childHidden  = document.getElementById('ef-' + ci);
    const childTrigger = document.getElementById('aef-trigger-' + ci);
    const childLabel   = document.getElementById('aef-label-' + ci);
    const childOpts    = document.getElementById('aef-opts-' + ci);
    if (!childHidden) return;
    let optionsMap = {};
    try { optionsMap = JSON.parse(decodeURIComponent(childHidden.dataset.optionsMap || '{}')); } catch(e) {}
    const childChoices = value ? (optionsMap[value] || []) : [];
    childHidden.value = '';
    if (childLabel)   childLabel.textContent = childChoices.length ? '— Select —' : 'No options';
    if (childTrigger) {
      childTrigger.classList.remove('selected');
      childTrigger.style.opacity       = childChoices.length ? '' : '0.45';
      childTrigger.style.pointerEvents = childChoices.length ? '' : 'none';
      childTrigger.onclick = childChoices.length ? () => toggleAdminEditOpts(ci) : null;
    }
    if (childOpts) {
      childOpts.innerHTML = childChoices.map(c =>
        `<div class="pub-custom-opt" data-val="${c}" onclick="adminEditPickOpt(${ci},this.dataset.val)">${c}</div>`
      ).join('');
      childOpts.style.display = 'none';
    }
  });
}


async function saveEditRecord(slug, row, oldAnswers, fieldCount) {
  const fields  = S.currentForm && S.currentForm.def ? S.currentForm.def.fields || [] : [];
  const btn     = document.getElementById('edit-save-btn');
  if (btn) { btn.innerHTML = '<span class="spin"></span>'; btn.disabled = true; }

  showProgress('Saving entry…', 'Please wait');
  updateProgress(10, 'Preparing…');

const values    = {};   // keyed object for v3 backend
  const valuesArr = [];   // array for local state update
  for (let i = 0; i < fields.length; i++) {
    const f   = fields[i];
    const fid = f.id || String(i);
    let val;
    if (f.type && f.type.includes('FILE_UPLOAD')) {
      const newFile = window._efFiles && window._efFiles[i];
      if (newFile) {
        updateProgress(20, 'Uploading file…');
        try {
          const url = await uploadFileFrontend(newFile, slug, '', (pct, sub) => updateProgress(pct, sub));
          val = url;
          updateProgress(90, 'File uploaded OK');
        } catch (e) {
          hideProgress();
          toast('File upload failed: ' + e.message, 'error');
          if (btn) { btn.innerHTML = 'Save'; btn.disabled = false; }
          return;
        }
      } else {
        val = oldAnswers[i] || '';
      }
    } else if (f.type && f.type.includes('CHECKBOX')) {
      const checked = [];
      (f.choices||[]).forEach((c, ci) => {
        const cb = document.getElementById('ef-cb-' + i + '-' + ci);
        if (cb && cb.checked) checked.push(c);
      });
      val = checked.join(', ');
    } else if (f.type && f.type.includes('DATE')) {
      const el = document.getElementById('ef-' + i);
      // Native date input value is ISO (YYYY-MM-DD); store as DD/MM/YYYY as always.
      val = el ? normalizeDate(el.value.trim()) : (oldAnswers[i] || '');
    } else {
      const el = document.getElementById('ef-' + i);
      val = el ? el.value.trim() : (oldAnswers[i] || '');
    }
    values[fid] = val;
    valuesArr.push(val);
  }

  updateProgress(95, 'Saving to server…');
  try {
    const res = await apiPost({ action: 'updateRecord', slug, row, values, password: S.password });
    hideProgress();
    if (res.success) {
      toast('Entry updated', 'success');
      document.querySelector('.modal-backdrop')?.remove();
      // Update local state
      const rec = S.submissions.find(r => r.row === row);
      if (rec) rec.answers = valuesArr;  // use array for local display
      if (_afAll) { const ar = _afAll.find(r => r.row === row); if (ar) ar.answers = valuesArr; }
      renderResponseCards(slug);
      adminRenderFilters(slug);
    } else {
      hideProgress();
      toast(res.error, 'error');
      if (btn) { btn.innerHTML = 'Save'; btn.disabled = false; }
    }
  } catch (e) {
    hideProgress();
    toast(e.message, 'error');
    if (btn) { btn.innerHTML = 'Save'; btn.disabled = false; }
  }
}

async function showDuplicates(slug) {
  const fields   = S.currentForm && S.currentForm.def ? S.currentForm.def.fields || [] : [];
  const photoIdx = fields.findIndex(f => f.type && f.type.includes('FILE_UPLOAD'));
  const bd       = document.createElement('div');
  bd.className   = 'modal-backdrop';

  // Show loading state immediately
  bd.innerHTML = `<div class="modal-box" style="max-width:900px;padding:40px;text-align:center">
    <div class="spin spin-lg" style="margin:0 auto 16px"></div>
    <div style="color:#5a6177;font-size:.88em">Loading duplicates from server…</div>
  </div>`;
  document.body.appendChild(bd);
  bd.onclick = e => { if (e.target === bd) bd.remove(); };

  // Fetch fresh from server — same endpoint as public, guaranteed identical data + logic
  let dupData = { groups: [], totalDups: 0 };
  try {
    const res = await api({ action: 'getPublicDuplicates', slug, deviceId: '' });
    if (res.success) {
      // Map server row numbers to S.submissions for full answer data
      const rowMap = {};
      S.submissions.forEach(r => { rowMap[r.row] = r; });
      // Only ~50 newest entries are loaded on this page, but a duplicate group
      // can contain older rows. Those used to render as blank cards. Fetch just
      // the missing rows from the server (primary-key lookup — cheap on quota).
      const missing = [];
      res.groups.forEach(g => g.forEach(item => { if (!rowMap[item.row]) missing.push(item.row); }));
      if (missing.length) {
        try {
          const miss = await api({ action: 'getRecordsByRows', slug, managerPassword: S.password, rows: missing });
          if (miss.success) (miss.records || []).forEach(r => { rowMap[r.row] = r; });
        } catch (e) {}
      }
      const groups = res.groups.map(g =>
        g.map(item => rowMap[item.row] || { row: item.row, answers: [], isOwn: true })
      );
      dupData = { groups, totalDups: res.totalDups };

      // Update all admin UI count displays to match fresh server data
      const freshGroups = res.groups.length;
      const subEl = document.querySelector('.a-page-sub');
      if (subEl) subEl.textContent = `${(typeof S.subTotal === 'number') ? S.subTotal : S.submissions.length} entries · ${freshGroups} duplicates`;

      // Update resp-stat-pill dup badge
      const dupPill = document.querySelector('.resp-stat-pill.dup');
      if (dupPill) dupPill.innerHTML = `&#9888; ${freshGroups} dup${freshGroups>1?'s':''}`;

      // Update sort-pill Dups button (full replace so onclick/title stay in sync with the count)
      const pillEl2 = document.getElementById('admin-dup-pill');
      if (pillEl2) pillEl2.outerHTML = adminDupPillHtml(freshGroups, slug);
    }
  } catch(e) {
    bd.innerHTML = `<div class="modal-box" style="max-width:500px;text-align:center;padding:32px">
      <div style="color:#f87171;margin-bottom:12px">Failed to load: ${e.message}</div>
      <button class="btn-a btn-ghost-a" onclick="this.closest('.modal-backdrop').remove()">Close</button>
    </div>`;
    return;
  }

  const dups = dupData;
  const colors  = ['rgba(239,68,68,.12)','rgba(245,158,11,.12)','rgba(99,102,241,.12)','rgba(14,165,233,.12)'];
  const bcolors = ['rgba(239,68,68,.3)','rgba(245,158,11,.3)','rgba(99,102,241,.3)','rgba(14,165,233,.3)'];

  if (!dups.groups.length) {
    bd.innerHTML = `<div class="modal-box" style="max-width:500px;text-align:center;padding:40px">
      <div style="font-size:2em;margin-bottom:12px">✓</div>
      <div style="font-weight:700;color:#fff;margin-bottom:6px">No duplicates found</div>
      <div style="font-size:.84em;color:#5a6177;margin-bottom:20px">All entries have unique data</div>
      <button class="btn-a btn-ghost-a" onclick="this.closest('.modal-backdrop').remove()">Close</button>
    </div>`;
    return;
  }

  bd.innerHTML = `
    <div class="modal-box" style="max-width:900px;max-height:90vh;overflow-y:auto;padding:24px">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px">
        <div class="modal-title">Duplicate Entries — ${dups.groups.length} groups · ${dups.totalDups} entries</div>
        <button class="btn-a btn-ghost-a btn-sm-a" onclick="this.closest('.modal-backdrop').remove()">Close</button>
      </div>
      ${dups.groups.map((group, gi) => `
        <div style="background:${colors[gi%4]};border:1px solid ${bcolors[gi%4]};border-radius:12px;padding:16px;margin-bottom:16px">
          <div style="font-family:'JetBrains Mono',monospace;font-size:.7em;color:#8891a8;text-transform:uppercase;letter-spacing:.8px;margin-bottom:12px">Group ${gi+1} — ${group.length} entries</div>
          <div style="display:flex;flex-direction:column;gap:8px">
            ${group.map(r => {
              const photo = photoIdx >= 0 ? r.answers[photoIdx] || '' : '';
              const thumb = getDriveThumb(photo);
              const allTxFields = fields.map((f,i)=>({f,i})).filter(({i})=>i!==photoIdx);
              const visTx  = allTxFields.slice(0,3);
              const moreTx = allTxFields.slice(3);
              return `<div class="sub-card" onclick="expandCard(this)">
                <div class="sub-card-photo">${photo ? `<img src="${thumb}" alt="photo" onerror="this.outerHTML='<div class=sub-card-no-photo><span>?</span></div>'">` : '<div class="sub-card-no-photo"><span>?</span></div>'}</div>
                <div class="sub-card-body">
                  ${visTx.map(({f,i}) => `<div class="sub-field-label">${f.title}</div><div class="sub-field-val">${r.answers[i]||'—'}</div>`).join('')}
                  ${moreTx.length ? `<div class="sub-expanded" style="display:none">${moreTx.map(({f,i})=>`<div class="sub-field-label">${f.title}</div><div class="sub-field-val">${r.answers[i]||'—'}</div>`).join('')}</div><button style="font-size:.7em;font-weight:600;color:#5a6177;background:none;border:none;cursor:pointer;padding:2px 0;margin-top:2px" onclick="event.stopPropagation();toggleAdminMore(this)">+ more</button>` : ''}
                  <div style="font-family:'JetBrains Mono',monospace;font-size:.65em;color:#4a5370;margin-top:4px">${formatTime(r.timestamp)}</div>
                </div>
                <div class="sub-card-actions" onclick="event.stopPropagation()">
                  <button class="sub-btn-edit" onclick="this.closest('.modal-backdrop').remove();openEditRecord('${slug}',${r.row},${JSON.stringify(r.answers).replace(/"/g,'&quot;')})">Edit</button>
                  <button class="sub-btn-del"  onclick="this.closest('.modal-backdrop').remove();deleteRecordConfirm('${slug}',${r.row})">Del</button>
                </div>
              </div>`;
            }).join('')}
          </div>
        </div>`).join('')}
    </div>`;
  document.body.appendChild(bd);
  bd.onclick = e => { if (e.target === bd) bd.remove(); };
}

// The server caps getManagerSubmissions at 1000 rows per request regardless
// of the limit requested (see worker.js), so anything that needs the FULL
// dataset — CSV export, bulk photo download, duplicate-group resolution —
// must page through it rather than assume one `limit: 9999` call returns
// everything. A single big-limit call used to silently return only the
// first 1000 (most recent) rows, which is why exports were truncated on
// forms with more than 1000 entries.
async function fetchAllManagerSubmissions(slug, password) {
  const PAGE = 1000; // keep in sync with the server's clamp in worker.js
  let all = [];
  let offset = 0;
  while (true) {
    const res = await api({ action: 'getManagerSubmissions', slug, managerPassword: password, offset, limit: PAGE });
    if (!res.success) throw new Error(res.error || 'Failed to fetch submissions');
    const records = res.records || [];
    all = all.concat(records);
    if (!res.hasMore || records.length === 0) break;
    offset += records.length;
  }
  return all;
}

// ════════════════════════════════════════════════════════
// ALLOT UNIQUE IDs (admin)
// ════════════════════════════════════════════════════════
function openAllotIds(slug) {
  const fields = (S.currentForm && S.currentForm.def && S.currentForm.def.fields) || [];
  const idFields = fields.filter(f => (f.type || '').includes('UNIQUE_ID'));
  if (!idFields.length) return;
  const plain = fields.filter(f => !(f.type || '').includes('FILE_UPLOAD') && !(f.type || '').includes('UNIQUE_ID'));
  const memKey = fid => 'fbp_allot_' + slug + '_' + fid;
  let saved = {};
  const load = fid => { try { return JSON.parse(localStorage.getItem(memKey(fid)) || '{}'); } catch (e) { return {}; } };
  saved = load(idFields[0].id);

  const bd = document.createElement('div');
  bd.className = 'modal-backdrop';
  bd.innerHTML = `
    <div class="modal-box allot-box">
      <div class="allot-title">Allot Unique IDs</div>
      <div class="allot-sub">Check for duplicate or junk entries first. You can run this again any time to reallot.</div>
      ${idFields.length > 1 ? `<label class="allot-lbl">ID field</label><select class="a-search" id="al-field">${idFields.map(f => `<option value="${afEsc(f.id)}">${afEsc(f.title)}</option>`).join('')}</select>` : ''}
      <div class="allot-grid">
        <div><label class="allot-lbl">Prefix</label><input class="a-search" id="al-prefix" placeholder="e.g. PCT-" maxlength="30" value="${afEsc(saved.prefix || '')}"></div>
        <div><label class="allot-lbl">Suffix</label><input class="a-search" id="al-suffix" placeholder="e.g. -2026" maxlength="30" value="${afEsc(saved.suffix || '')}"></div>
        <div><label class="allot-lbl">Start number</label><input class="a-search" id="al-start" placeholder="0001" inputmode="numeric" maxlength="9" value="${afEsc(saved.start || '0001')}"></div>
        <div><label class="allot-lbl">Step</label><input class="a-search" id="al-step" placeholder="1" inputmode="numeric" maxlength="4" value="${afEsc(saved.step || '1')}"></div>
      </div>
      <label class="allot-lbl">Which entries</label>
      <div class="allot-modes">
        <label class="allot-mode"><input type="radio" name="al-mode" value="new" ${saved.mode !== 'all' ? 'checked' : ''}><span><b>Allot new</b><small>Only entries without an ID. Continues after the highest number.</small></span></label>
        <label class="allot-mode"><input type="radio" name="al-mode" value="all" ${saved.mode === 'all' ? 'checked' : ''}><span><b>Reallot all</b><small>Every entry gets a fresh ID from the start number.</small></span></label>
      </div>
      <div class="allot-grid">
        <div><label class="allot-lbl">Order by</label>
          <select class="a-search" id="al-order"><option value="">Submission time</option>${plain.map(f => `<option value="${afEsc(f.id)}" ${saved.orderBy === f.id ? 'selected' : ''}>${afEsc(f.title)} (A–Z)</option>`).join('')}</select></div>
        <div><label class="allot-lbl">Restart for each</label>
          <select class="a-search" id="al-restart"><option value="">Don't restart</option>${plain.map(f => `<option value="${afEsc(f.id)}" ${saved.restartBy === f.id ? 'selected' : ''}>${afEsc(f.title)}</option>`).join('')}</select></div>
      </div>
      <div class="allot-hint" id="al-restart-hint" style="display:none">The group value is added after the prefix, e.g. <b>PCT-5A-001</b>, so IDs stay unique.</div>
      <div class="allot-preview" id="al-preview">Checking…</div>
      <label class="allot-ack" id="al-ack-wrap" style="display:none"><input type="checkbox" id="al-ack"> I understand existing IDs will change</label>
      <div class="allot-actions">
        <button class="btn-a btn-primary-a" id="al-go" disabled>Allot IDs</button>
        <button class="btn-a btn-ghost-a" id="al-cancel">Cancel</button>
      </div>
    </div>`;
  document.body.appendChild(bd);
  const $ = id => bd.querySelector('#' + id);
  const read = () => ({
    fieldId: idFields.length > 1 ? $('al-field').value : idFields[0].id,
    prefix: $('al-prefix').value, suffix: $('al-suffix').value,
    start: $('al-start').value.trim(), step: $('al-step').value.trim() || '1',
    mode: bd.querySelector('input[name="al-mode"]:checked').value,
    orderBy: $('al-order').value, restartBy: $('al-restart').value,
  });
  let timer = null, seq = 0, ready = false, lastInfo = null;

  const refresh = () => {
    const v = read();
    $('al-restart-hint').style.display = v.restartBy ? '' : 'none';
    ready = false; $('al-go').disabled = true;
    $('al-preview').textContent = 'Checking…';
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const mine = ++seq;
      let res;
      try { res = await apiPost({ action: 'allotIds', slug, password: S.password, dryRun: true, ...v }); }
      catch (e) { res = { success: false, error: e.message }; }
      if (mine !== seq || !bd.isConnected) return;
      if (!res.success) { $('al-preview').innerHTML = `<span class="allot-err">${afEsc(res.error || 'Failed')}</span>`; return; }
      lastInfo = res;
      const lines = [];
      if (!res.total) lines.push('No entries yet.');
      else if (!res.toAssign) lines.push('Nothing to change. All entries already have these IDs.');
      else {
        lines.push(`<b>${res.toAssign}</b> of ${res.total} entries will get an ID.`);
        lines.push(`First: <code>${afEsc(res.first)}</code> &nbsp; Last: <code>${afEsc(res.last)}</code>`);
      }
      if (v.mode === 'new' && res.kept) lines.push(`${res.kept} entries already have an ID and stay as they are.`);
      if (res.otherFormat) lines.push(`<span class="allot-warn">${res.otherFormat} existing IDs use a different prefix/suffix.</span>`);
      if (res.dupGroups) lines.push(`<span class="allot-warn">${res.dupGroups} duplicate group${res.dupGroups === 1 ? '' : 's'} still unresolved.</span>`);
      $('al-preview').innerHTML = lines.join('<br>');
      const needAck = v.mode === 'all' && res.toAssign > 0 && res.withId > 0;
      $('al-ack-wrap').style.display = needAck ? '' : 'none';
      if (!needAck) $('al-ack').checked = false;
      ready = res.toAssign > 0;
      $('al-go').disabled = !ready || (needAck && !$('al-ack').checked);
      $('al-go').textContent = res.toAssign ? `Allot ${res.toAssign} ID${res.toAssign === 1 ? '' : 's'}` : 'Allot IDs';
    }, 350);
  };
  bd.querySelectorAll('input,select').forEach(el => el.addEventListener('input', () => {
    if (el.id === 'al-field') { saved = load($('al-field').value); }
    refresh();
  }));
  $('al-ack').addEventListener('change', () => { $('al-go').disabled = !ready || !$('al-ack').checked; });
  $('al-cancel').onclick = () => bd.remove();
  bd.onclick = e => { if (e.target === bd) bd.remove(); };
  $('al-go').onclick = async () => {
    const v = read();
    $('al-go').disabled = true; $('al-go').textContent = 'Allotting…';
    try {
      const res = await apiPost({ action: 'allotIds', slug, password: S.password, dryRun: false, ...v });
      if (!res.success) { toast(res.error || 'Failed to allot', 'error'); refresh(); return; }
      try { localStorage.setItem(memKey(v.fieldId), JSON.stringify(v)); } catch (e) {}
      bd.remove();
      toast(res.toAssign + ' ID' + (res.toAssign === 1 ? '' : 's') + ' allotted', 'success');
      renderResponses(slug);
    } catch (e) { toast('Error: ' + e.message, 'error'); refresh(); }
  };
  refresh();
}

async function exportCSV(slug) {
  const fields = S.currentForm && S.currentForm.def ? S.currentForm.def.fields || [] : [];
  const filtered = adminFilterActive();
  showProgress('Preparing CSV…', filtered ? 'Fetching entries to apply your filter' : 'Fetching all entries from server');

  let allRecords = [];
  try {
    allRecords = filtered ? await adminFilteredAll(slug) : await fetchAllManagerSubmissions(slug, S.password);
  } catch(e) {
    hideProgress();
    toast('CSV export failed: ' + e.message, 'error');
    return;
  }
  hideProgress();
  if (filtered && !allRecords.length) { toast('No entries match the current filter — nothing to export', 'info'); return; }

  // Order: by the allotted Unique ID (ascending / serial order) when the form has one;
  // entries without an ID go last. Ties and ID-less forms fall back to oldest-first.
  const idIdx = fields.findIndex(f => (f.type || '').toUpperCase().includes('UNIQUE_ID'));
  const _ts = r => { const t = new Date(r.timestamp).getTime(); return isNaN(t) ? 0 : t; };
  allRecords = allRecords.slice().sort((a, b) => {
    if (idIdx >= 0) {
      const av = String((a.answers || [])[idIdx] || '').trim(), bv = String((b.answers || [])[idIdx] || '').trim();
      if (av && !bv) return -1;
      if (!av && bv) return 1;
      if (av && bv) {
        const c = av.localeCompare(bv, undefined, { numeric: true, sensitivity: 'base' });
        if (c) return c;
      }
    }
    return _ts(a) - _ts(b);
  });

  const headers = ['Timestamp', ...fields.map(f => f.title)];
  const rows    = allRecords.map(r => [new Date(r.timestamp).toLocaleString(), ...r.answers.map((val, i) => {
    const f = fields[i];
    if (f && f.type && f.type.includes('DATE')) return normalizeDate(val);
    // NUMBER fields (phone numbers, admission numbers, etc.) get wrapped as an
    // Excel "text formula" — ="919946373639" — rather than a bare digit string.
    // Excel auto-detects any plain numeric-looking CSV cell as a number on open
    // and reformats anything beyond ~11 digits into scientific notation
    // (9.19946E+11), which is exactly what was happening to Mobile No. This
    // trick forces Excel to treat it as literal text, so it displays exactly
    // as stored regardless of length — no amount of clean digit-only data on
    // our side can prevent this on its own, since it's Excel's own CSV-open
    // heuristic, not something our CSV content controls otherwise.
    if (f && f.type && f.type.includes('NUMBER') && val) return `="${val}"`;
    return val;
  })]);
  const csv  = [headers, ...rows].map(row =>
    row.map(v => '"' + String(v||'').replace(/"/g, '""') + '"').join(',')
  ).join('\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const link = document.createElement('a');
  link.href  = URL.createObjectURL(blob);
  link.download = slug + (filtered ? '-filtered' : '') + '-responses.csv';
  link.click();
}
function showPhotoDownloadModal(slug) {
  const fields   = S.currentForm && S.currentForm.def ? S.currentForm.def.fields || [] : [];
  const photoIdx = fields.findIndex(f => f.type && f.type.includes('FILE_UPLOAD'));
  if (photoIdx < 0) { toast('No photo field in this form', 'info'); return; }

  // Use subTotal (server count) not S.submissions.length — pagination means
  // S.submissions may only contain 50 of N total entries
  const withPhotos = S.submissions.filter(r => r.answers[photoIdx]);
  const photoCount = S.subTotal || S.submissions.length;
  if (!photoCount) { toast('No photos found in submissions', 'info'); return; }
  // Note: actual photo count will be confirmed after fetching all entries on Start

  const textFields = fields.map((f,i) => ({f,i}))
    .filter(({f}) => !f.type.includes('FILE_UPLOAD'));

  const renameFieldId = S.currentForm.def.renameFieldId || '';
  const preselect     = textFields.findIndex(({f}) => f.id === renameFieldId);

  const bd = document.createElement('div');
  bd.className = 'modal-backdrop';
  bd.style.zIndex = '9999';
  bd.innerHTML = `
    <div class="modal-box" style="max-width:500px">
      <div class="modal-title">Download Photos</div>

      <div style="font-size:.88em;color:#5a6177;margin-bottom:20px">
        ${adminFilterActive()
          ? `<strong>${_afAll ? _afAll.filter(r => adminFilterMatch(r, fields)).length : '…'}</strong> entries match your active filter — only their photos will be downloaded.`
          : `<strong>${S.subTotal || withPhotos.length}</strong> entries found (photos will be fetched from all entries).`}<br>
        Photos will be copied to a Drive folder with your chosen names.
        When done, open the folder and download as ZIP from Drive.
      </div>

      <div class="a-input-wrap">
        <label class="a-label">Rename photos using this field</label>
        <select class="a-select" id="dl-rename-field">
          <option value="-1">— Keep original filename —</option>
          ${textFields.map(({f,i}) =>
            `<option value="${i}" ${i === (preselect >= 0 ? textFields[preselect].i : -1) ? 'selected' : ''}>${f.title}</option>`
          ).join('')}
        </select>
        <div class="a-hint">e.g. if field is "Student Name", photo becomes <strong>John_Smith.jpg</strong></div>
      </div>

      <div id="dl-progress-wrap" style="display:none;margin-top:16px">
        <div style="display:flex;justify-content:space-between;margin-bottom:6px">
          <span style="font-size:.82em;font-weight:600;color:#d8dce8" id="dl-status-text">Starting…</span>
          <span style="font-size:.82em;color:#5a6177;font-family:'JetBrains Mono',monospace" id="dl-pct-text">0%</span>
        </div>
        <div style="height:6px;background:rgba(255,255,255,.07);border-radius:100px;overflow:hidden;margin-bottom:8px">
          <div id="dl-progress-bar" style="height:100%;width:0%;background:linear-gradient(90deg,#6366f1,#f04400);border-radius:100px;transition:width .4s ease"></div>
        </div>
        <div style="font-size:.76em;color:#4a5370;font-family:'JetBrains Mono',monospace" id="dl-detail-text">Preparing…</div>
      </div>

      <div id="dl-done-wrap" style="display:none;margin-top:16px;padding:16px;background:rgba(240,68,0,.06);border:1px solid rgba(240,68,0,.15);border-radius:10px">
        <div style="font-size:.88em;font-weight:700;color:#f04400;margin-bottom:8px">Photos ready in Drive!</div>
        <div style="font-size:.78em;color:#5a6177;margin-bottom:14px;line-height:1.5">
          Open the folder → select all files (Ctrl+A) → right-click → Download
        </div>
        <a id="dl-folder-link" href="#" target="_blank"
          style="display:inline-flex;align-items:center;gap:7px;padding:10px 18px;border-radius:8px;background:var(--acc);color:#050708;font-weight:700;font-size:.85em;text-decoration:none">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
          Open Drive Folder
        </a>
      </div>

      <div id="dl-error-text" style="display:none;margin-top:12px;font-size:.8em;color:#f87171"></div>

      <div class="modal-actions">
        <button class="btn-a btn-ghost-a" id="dl-cancel-btn" onclick="this.closest('.modal-backdrop').remove()">Cancel</button>
        <button class="btn-a btn-primary-a" id="dl-start-btn" onclick="startPhotoDownload('${slug}')">
          Start Download
        </button>
      </div>

      <!-- Recent jobs section -->
      <div style="margin-top:20px;padding-top:16px;border-top:1px solid rgba(255,255,255,.07)">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
          <span style="font-size:.76em;font-weight:700;color:#5a6177;text-transform:uppercase;letter-spacing:.8px;font-family:'JetBrains Mono',monospace">Recent Jobs</span>
          <button onclick="loadJobHistory()" style="font-size:.74em;color:#6366f1;background:none;border:none;cursor:pointer;font-family:inherit;padding:0">↻ Refresh</button>
        </div>
        <div id="dl-history-wrap" style="font-size:.78em;color:#4a5370;font-family:'JetBrains Mono',monospace;max-height:200px;overflow-y:auto;scrollbar-width:thin;scrollbar-color:#2a2f45 transparent;padding-right:4px">
          Loading…
        </div>
      </div>
    </div>`;
  document.body.appendChild(bd);

  // Load history when modal opens
  loadJobHistory();
  bd.onclick = e => { if (e.target === bd) bd.remove(); };
}

let _dlPollTimer = null;

async function startPhotoDownload(slug) {
  const fields      = S.currentForm && S.currentForm.def ? S.currentForm.def.fields || [] : [];
  const photoIdx    = fields.findIndex(f => f.type && f.type.includes('FILE_UPLOAD'));
  const renameIdxEl = document.getElementById('dl-rename-field');
  const renameIdx   = renameIdxEl ? parseInt(renameIdxEl.value) : -1;

  const startBtn  = document.getElementById('dl-start-btn');
  const statusTxt = document.getElementById('dl-status-text');
  const pctTxt    = document.getElementById('dl-pct-text');

  // Fetch ALL submissions from server (not just the 50 loaded in S.submissions)
  let allSubmissions = [...S.submissions];
  if (adminFilterActive()) {
    // Only the entries matching the active filter
    if (startBtn) { startBtn.disabled = true; startBtn.innerHTML = '<span class="spin"></span> Applying filter…'; }
    try {
      allSubmissions = await adminFilteredAll(slug);
    } catch(e) {
      if (startBtn) { startBtn.disabled = false; startBtn.innerHTML = '⬇ Start Download'; }
      toast('Failed to load filtered entries: ' + e.message, 'error');
      return;
    }
    if (startBtn) { startBtn.disabled = true; startBtn.innerHTML = '<span class="spin"></span> Starting…'; }
  } else if (S.subTotal > S.submissions.length) {
    if (startBtn) { startBtn.disabled = true; startBtn.innerHTML = '<span class="spin"></span> Loading all entries…'; }
    try {
      allSubmissions = await fetchAllManagerSubmissions(slug, S.password);
    } catch(e) {
      if (startBtn) { startBtn.disabled = false; startBtn.innerHTML = '⬇ Start Download'; }
      toast('Failed to load all entries: ' + e.message, 'error');
      return;
    }
    if (startBtn) { startBtn.disabled = true; startBtn.innerHTML = '<span class="spin"></span> Starting…'; }
  }

  const photos = allSubmissions
    .filter(r => r.answers[photoIdx])
    .map(r => ({
      photoUrl:    r.answers[photoIdx],
      renameValue: renameIdx >= 0 ? (r.answers[renameIdx] || '') : ''
    }));

  if (!photos.length) { toast('No photos to download', 'error'); return; }

    const cancelBtn = document.getElementById('dl-cancel-btn');
  const progWrap  = document.getElementById('dl-progress-wrap');
  const bar       = document.getElementById('dl-progress-bar');
  const detailTxt = document.getElementById('dl-detail-text');
  const errTxt    = document.getElementById('dl-error-text');

  if (startBtn)  { startBtn.disabled = true; startBtn.innerHTML = '<span class="spin"></span> Starting…'; }
  if (progWrap)  progWrap.style.display = '';
  if (errTxt)    errTxt.style.display = 'none';
  if (statusTxt) statusTxt.textContent = 'Sending to worker…';

  try {
    if (!WORKER_URL || WORKER_URL.includes('PASTE_YOUR')) {
      throw new Error('WORKER_URL not configured — please add your Worker script URL in the config at the top of this file.');
    }

    const res  = await fetch(WORKER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'startJob', photos, folderName: slug }),
      redirect: 'follow'
    });
    const data = await res.json();

    if (!data.success) throw new Error(data.error || 'Worker failed to start');

    const jobId = data.jobId;
    if (startBtn)  startBtn.style.display = 'none';
    if (cancelBtn) cancelBtn.textContent = 'Close';

    _dlPollTimer && clearInterval(_dlPollTimer);
    _dlPollTimer = setInterval(async () => {
      try {
        const sUrl = WORKER_URL + '?data=' + encodeURIComponent(JSON.stringify({ action: 'getStatus', jobId }));
        const sr   = await fetch(sUrl, { redirect: 'follow' });
        const sd   = await sr.json();
        if (!sd.success) { clearInterval(_dlPollTimer); return; }

        const pct = sd.pct || 0;
        if (bar)       bar.style.width = pct + '%';
        if (pctTxt)    pctTxt.textContent = pct + '%';
        if (detailTxt) detailTxt.textContent = `${sd.processed} of ${sd.total} photos copied${sd.errors > 0 ? ' · ' + sd.errors + ' failed' : ''}`;

        if (sd.status === 'running') {
          // Detect if GAS is between batches (trigger fired, new batch not started yet)
          const secsSinceUpdate = sd.lastUpdateAt
            ? Math.round((Date.now() - sd.lastUpdateAt) / 1000) : 0;

          if (secsSinceUpdate > 40) {
            if (statusTxt) statusTxt.textContent = '⏳ Batch complete — next batch starting on Google servers…';
            if (detailTxt) detailTxt.textContent = `${sd.processed} of ${sd.total} done · Last update ${secsSinceUpdate}s ago · Safe to close and come back`;
          } else {
            if (statusTxt) statusTxt.textContent = sd.processed < 20 ? 'Copying photos…' : 'Large batch — running in background…';
          }
        } else if (sd.status === 'ready') {
          clearInterval(_dlPollTimer);
          if (bar)       bar.style.width = '100%';
          if (pctTxt)    pctTxt.textContent = '100%';
          if (statusTxt) statusTxt.textContent = 'All done!';
          if (detailTxt) detailTxt.textContent = `${sd.processed} photos copied${sd.errors > 0 ? ' · ' + sd.errors + ' errors' : ' · No errors'}`;

          const doneWrap   = document.getElementById('dl-done-wrap');
          const folderLink = document.getElementById('dl-folder-link');
          if (doneWrap)   doneWrap.style.display = '';
          if (folderLink) folderLink.href = sd.folderUrl;
          toast('Photos ready in Drive!', 'success');
        }
      } catch(pollErr) { console.warn('Poll error:', pollErr); }
    }, 5000);
  } catch(e) {
    if (startBtn)  { startBtn.disabled = false; startBtn.innerHTML = 'Start Download'; }
    if (progWrap)  progWrap.style.display = 'none';
    if (errTxt)    { errTxt.style.display = ''; errTxt.textContent = 'Error: ' + e.message; }
  }
}

async function loadJobHistory() {
  const wrap = document.getElementById('dl-history-wrap');
  if (!wrap) return;

  if (!WORKER_URL || WORKER_URL.includes('PASTE_YOUR')) {
    wrap.innerHTML = '<span style="color:#4a5370">Configure WORKER_URL to see history</span>';
    return;
  }

  try {
    const url  = WORKER_URL + '?data=' + encodeURIComponent(JSON.stringify({ action: 'getHistory' }));
    const res  = await fetch(url, { redirect: 'follow' });
    const data = await res.json();

    if (!data.success || !data.history || !data.history.length) {
      wrap.innerHTML = '<span style="color:#3d4560">No previous jobs found</span>';
      return;
    }

    const statusColor = s => s === 'ready' ? '#f04400' : s === 'running' ? '#fbbf24' : '#f87171';
    const statusIcon  = s => s === 'ready' ? '✓' : s === 'running' ? '⏳' : '✗';
    const timeAgo = ts => {
      if (!ts) return '—';
      const s = Math.round((Date.now() - ts) / 1000);
      if (s < 60)   return s + 's ago';
      if (s < 3600) return Math.round(s/60) + 'min ago';
      if (s < 86400) return Math.round(s/3600) + 'hr ago';
      return Math.round(s/86400) + 'd ago';
    };

    wrap.innerHTML = data.history.map(h => `
      <div style="display:flex;align-items:center;gap:8px;padding:7px 0;border-bottom:1px solid rgba(255,255,255,.05)">
        <span style="color:${statusColor(h.status)};flex-shrink:0">${statusIcon(h.status)}</span>
        <div style="flex:1;min-width:0">
          <div style="color:#8891a8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${h.folderName || '—'}</div>
          <div style="color:#3d4560;font-size:.9em">${h.processed !== undefined ? h.processed + '/' : ''}${h.total} photos · ${timeAgo(h.startedAt)}</div>
        </div>
        ${h.status === 'ready'
          ? `<a href="${h.folderUrl}" target="_blank" style="flex-shrink:0;padding:4px 9px;border-radius:5px;background:rgba(240,68,0,.1);color:#f04400;border:1px solid rgba(240,68,0,.2);text-decoration:none;font-size:.88em">Open</a>`
          : h.status === 'running'
          ? `<span style="flex-shrink:0;padding:4px 9px;border-radius:5px;background:rgba(251,191,36,.08);color:#fbbf24;border:1px solid rgba(251,191,36,.2);font-size:.88em">Running</span>`
          : ''
        }
      </div>`).join('');
  } catch(e) {
    wrap.innerHTML = '<span style="color:#f87171">Failed to load history</span>';
    }
  }
// ════════════════════════════════════════════════════════
// VIEW: PUBLIC FORM
// ════════════════════════════════════════════════════════
async function renderPublicForm(slug) {
  const _flMessages = [
    'Hunting down your form…',
    'Dusting off the paperwork…',
    'Almost got it…',
    'Digging through the files…',
    'Fetching your form…'
  ];
  const _flMsg = _flMessages[Math.floor(Math.random() * _flMessages.length)];
  document.getElementById('root').innerHTML = `
    <div class="form-page" style="--form-acc:#2563eb">
      <div class="form-loading-state">
        <svg class="form-loading-illustration" viewBox="0 0 160 130" xmlns="http://www.w3.org/2000/svg">
          <rect x="40" y="46" width="70" height="86" rx="10" fill="var(--form-acc,#2563eb)" opacity=".10"/>
          <rect x="48" y="36" width="70" height="86" rx="10" fill="var(--form-acc,#2563eb)" opacity=".16"/>
          <rect x="56" y="26" width="70" height="86" rx="10" fill="#fff" stroke="var(--form-acc,#2563eb)" stroke-opacity=".35" stroke-width="2"/>
          <rect x="68" y="42" width="46" height="5" rx="2.5" fill="var(--form-acc,#2563eb)" opacity=".25"/>
          <rect x="68" y="54" width="34" height="5" rx="2.5" fill="var(--form-acc,#2563eb)" opacity=".2"/>
          <rect x="68" y="66" width="40" height="5" rx="2.5" fill="var(--form-acc,#2563eb)" opacity=".2"/>
          <rect x="68" y="78" width="28" height="5" rx="2.5" fill="var(--form-acc,#2563eb)" opacity=".15"/>
          <circle class="fl-spark fl-spark1" cx="30" cy="20" r="2.5" fill="var(--form-acc,#2563eb)"/>
          <circle class="fl-spark fl-spark2" cx="140" cy="30" r="2" fill="var(--form-acc,#2563eb)"/>
          <circle class="fl-spark fl-spark3" cx="125" cy="95" r="2.5" fill="var(--form-acc,#2563eb)"/>
          <g class="fl-mag">
            <circle cx="0" cy="0" r="17" fill="#fff" fill-opacity=".9" stroke="var(--form-acc,#2563eb)" stroke-width="5"/>
            <line x1="12" y1="12" x2="26" y2="26" stroke="var(--form-acc,#2563eb)" stroke-width="5" stroke-linecap="round"/>
          </g>
        </svg>
        <div class="form-loading-text">${_flMsg}</div>
      </div>
    </div>`;

  try {
    const res = await api({ action: 'getForm', slug });
    if (!res.success) throw new Error(res.error || 'Form not found');
    renderFormUI(slug, res);
  } catch (e) {
    document.getElementById('root').innerHTML = `
      <div class="form-page">
        <div class="form-success" style="margin-top:40px">
          <div class="form-success-icon">[!]</div>
          <div class="form-success-title">Form not found</div>
          <div class="form-success-sub">${e.message}</div>
        </div>
      </div>`;
  }
}

// Shared state for public form entries
let _pubEntries       = [];
let _pubFields        = [];
let _pubDupInfo       = { groups: [], totalDups: 0 };
let _pubSlug          = '';
let _pubAccent        = '#2563eb';
let _pubLocked        = false;
let _pubEntriesLoaded = false;
let _pubDupsLoaded    = false;
let _pubOffset        = 0;
let _pubHasMore       = false;
// Manager mode state
let _pubManagerMode   = false; // true when manager password verified
let _pubMgrOffset     = 0;
let _pubMgrHasMore    = false;
let _pubMgrEntries    = [];
let _mgrPwdLockTimer  = null;
let _mgrPwdSecsLeft   = 0;

// ── Manager button labels ───────────────────────────────
const MGR_IN_LABEL  = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';
const MGR_OUT_LABEL = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>';   // open lock = manager view is on

// Switch the page between the normal screen and the manager screen
function pubApplyManagerUI(on, keepTab) {
  const btn = document.getElementById('pub-mgr-btn');
  if (btn) { btn.innerHTML = on ? MGR_OUT_LABEL : MGR_IN_LABEL; btn.classList.toggle('on', !!on); btn.title = on ? 'Exit manager view' : 'Manager'; }
  pubUpdateTabs();
  if (on) { renderMyEntries(); updateCountBadges(); if (!keepTab) pubSwitchTab('entries'); }
  else    { pubSwitchTab('form'); }
}

// ── "Pin" a field: its value stays after submit (for people adding many entries) ──
const PIN_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 3h6l-1 7 3 3v2H7v-2l3-3-1-7z"/></svg>';
function pubPinned() {
  try { return new Set(JSON.parse(localStorage.getItem('fbp_pins_' + _pubSlug) || '[]')); } catch (e) { return new Set(); }
}
function pubSetPinned(set) {
  try { localStorage.setItem('fbp_pins_' + _pubSlug, JSON.stringify([...set])); } catch (e) {}
}
function pubInjectPins() {
  const pins = pubPinned();
  let n = 0;
  (_pubFields || []).forEach((f, i) => {
    const t = (f.type || '').toUpperCase();
    if (t.includes('FILE_UPLOAD') || t.includes('UNIQUE_ID')) return;
    const label = document.querySelector('#pf-wrap-' + i + ' .form-label');
    if (!label) return;
    n++;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pf-pin' + (pins.has(f.id) ? ' on' : '');
    b.title = 'Keep this value for the next entry';
    b.setAttribute('aria-label', 'Keep this value for the next entry');
    b.innerHTML = PIN_SVG;
    b.onclick = e => { e.preventDefault(); e.stopPropagation(); pubTogglePin(f.id, b); };
    label.appendChild(b);
  });
  const tip = document.getElementById('pf-tip');
  if (tip && n < 2) tip.remove();
}
function pubTogglePin(fid, btn) {
  const s2 = pubPinned();
  if (s2.has(fid)) s2.delete(fid); else s2.add(fid);
  pubSetPinned(s2);
  btn.classList.toggle('on', s2.has(fid));
}
// After a submit: bring the form back to the top; if the person pinned fields, jump to the first empty one
function pubAfterSubmitFocus(fields) {
  const pins = pubPinned();
  const card = document.getElementById('pub-form');
  if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (!pins.size) return;
  const idx = fields.findIndex((f, i) => {
    const el = document.getElementById('pf-' + i);
    return el && !pins.has(f.id) && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') &&
           !['file', 'hidden', 'checkbox'].includes(el.type);
  });
  if (idx >= 0) setTimeout(() => { try { document.getElementById('pf-' + idx).focus({ preventScroll: true }); } catch (e) {} }, 400);
}

// ── "Your entries" for normal users ─────────────────────
// Kept on THIS device. Opening the form costs no request; the list only changes
// when this person submits / edits / deletes, or taps Sync.
const MYE_STEP = 20;
let _myeShown = MYE_STEP;
let _myeLastSync = 0;
function myeSig() { return (_pubFields || []).map(f => f.id).join('|'); }
function myeSave() {
  try {
    localStorage.setItem('fbp_mye_' + _pubSlug, JSON.stringify({
      sig: myeSig(),
      recs: _pubEntries.map(r => ({ row: r.row, timestamp: r.timestamp, answers: r.answers }))
    }));
  } catch (e) {}
}
async function initMyEntries(slug) {
  let cache = null;
  try { cache = JSON.parse(localStorage.getItem('fbp_mye_' + slug) || 'null'); } catch (e) {}
  if (cache && cache.sig === myeSig() && Array.isArray(cache.recs)) {
    _pubEntries = cache.recs.map(r => ({ ...r, isOwn: true }));
    _pubEntriesLoaded = true;
    renderMyEntries();
    return;
  }
  // No saved copy. A brand-new visitor has nothing to fetch (0 requests).
  // Someone who submitted from this device before (or the fields changed) syncs once.
  if (!getDeviceOwnedRows(slug).length && !cache) { _pubEntries = []; renderMyEntries(); return; }
  try { await syncMyEntries(); } catch (e) { _pubEntries = []; renderMyEntries(); }
}
async function syncMyEntries() {
  const all = [];
  let offset = 0;
  for (let page = 0; page < 10; page++) {
    const res = await api({ action: 'getSubmissions', slug: _pubSlug, deviceId: getDeviceId(), offset, limit: 1000 });
    if (!res || !res.success) throw new Error((res && res.error) || 'Could not load your entries');
    const recs = res.records || [];
    recs.forEach(r => all.push({ ...r, isOwn: true }));
    offset += recs.length;
    if (typeof res.total === 'number') _pubTotal = res.total;
    if (!res.hasMore || !recs.length) break;
  }
  _pubEntries = all;
  _pubEntriesLoaded = true;
  _myeLastSync = Date.now();
  myeSave();
  renderMyEntries();
}
async function myeManualSync() {
  const btn = document.getElementById('mye-sync-btn');
  if (Date.now() - _myeLastSync < 20000) { toast('Already up to date', 'success'); return; }
  if (btn) { btn.disabled = true; btn.textContent = 'Syncing…'; }
  try { await syncMyEntries(); toast('Your entries are up to date', 'success'); }
  catch (e) { toast(e.message || 'Sync failed', 'error'); if (btn) { btn.disabled = false; btn.innerHTML = '↻ Sync'; } }
}
function myeShowMore() { _myeShown += MYE_STEP; renderMyEntries(); }
let _myeQuery = '';
function myeFiltered() {
  const q = _myeQuery.trim().toLowerCase();
  return q ? _pubEntries.filter(r => (r.answers || []).some(x => String(x || '').toLowerCase().includes(q))) : _pubEntries;
}
function myeSearch(q) {
  _myeQuery = q; _myeShown = MYE_STEP;
  const list = document.getElementById('mye-list');
  if (!list) return;
  const f = myeFiltered();
  list.innerHTML = f.length ? f.slice(0, _myeShown).map(r => buildPubEntryCardHTML(r)).join('')
                            : '<div style="text-align:center;color:#9ca3af;font-size:.85em;padding:24px 0">No matching entries</div>';
}
function renderMyEntries() {
  _pubOwnCount = _pubEntries.length;
  pubUpdateTabs();
  const box = document.getElementById('pub-my-entries');
  if (!box) return;
  if (_pubManagerMode) { box.innerHTML = ''; return; }   // manager sees everything in the Entries tab (same card ids must not exist twice)
  const n = _pubEntries.length;
  if (!n) { box.innerHTML = ''; return; }
  const f = myeFiltered();
  const shown = f.slice(0, _myeShown);
  box.innerHTML = `
    <div class="mye-head">
      <div class="mye-title">Your entries <span class="mye-count">(${n})</span></div>
      <button type="button" class="mye-sync" id="mye-sync-btn" onclick="myeManualSync()">↻ Sync</button>
    </div>
    ${n > 10 ? `<input class="form-input" id="mye-search" placeholder="Search your entries…" value="${_myeQuery.replace(/"/g, '&quot;')}" oninput="myeSearch(this.value)" style="margin-bottom:12px">` : ''}
    <div class="pub-entries-list" id="mye-list">${shown.map(r => buildPubEntryCardHTML(r)).join('')}</div>
    ${f.length > shown.length ? `<div style="text-align:center;margin-top:12px"><button type="button" class="mye-more" onclick="myeShowMore()">Show more (${shown.length} of ${f.length})</button></div>` : ''}`;
}

function renderFormUI(slug, formDef) {
  const fields  = formDef.def && formDef.def.fields ? formDef.def.fields : [];
  const accent  = (formDef.def && formDef.def.accentColor) || '#2563eb';
  const desc    = (formDef.def && formDef.def.description) || '';
  const locked  = formDef.locked;
  _pubFields = fields; _pubSlug = slug; _pubAccent = accent;
  _pubLocked = locked === true || locked === 'true';
  window._pubFormDef = formDef;

  document.getElementById('root').innerHTML = `
    <div class="form-page" style="--form-acc:${accent}" id="pub-form-page">
      <button class="pub-theme-btn" onclick="togglePubTheme()" id="pub-theme-btn" title="Toggle dark/light mode">Dark Mode</button>
      <div class="form-header">
        <div class="form-logo" style="background:${accent}20;border:1px solid ${accent}40">${formDef.title.charAt(0).toUpperCase()}</div>
        <div class="form-title">${formDef.title}</div>
        ${desc ? `<div class="form-desc">${desc}</div>` : ''}
      </div>

      ${locked ? `<div class="form-locked-notice" style="display:flex;align-items:center;gap:10px">
        <span style="display:flex;align-items:center"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;flex-shrink:0" ><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg></span>
        <span>This form is currently closed for new submissions.</span>
      </div>` : ''}

      <!-- Tab bar -->
      <div class="pub-tabs" id="pub-tab-bar" style="display:none">
        <button class="pub-tab-btn active" id="pub-tab-form" onclick="pubSwitchTab('form')">
          <span style="display:inline-flex;align-items:center;gap:5px;justify-content:center"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;flex-shrink:0" ><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg> New entry</span>
        </button>
        <button class="pub-tab-btn" id="pub-tab-mine" onclick="pubSwitchTab('mine')" style="display:none">
          <span style="display:inline-flex;align-items:center;gap:5px;justify-content:center"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;flex-shrink:0"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg> Your entries</span> <span id="pub-mine-count" style="opacity:.6;font-size:.84em">(0)</span>
        </button>
        <button class="pub-tab-btn" id="pub-tab-entries" onclick="pubSwitchTab('entries')" style="display:none">
          <span style="display:inline-flex;align-items:center;gap:5px;justify-content:center"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;flex-shrink:0" ><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/></svg> Entries</span> <span id="pub-entries-count" style="opacity:.6;font-size:.84em">(…)</span>
        </button>
        <button class="pub-tab-btn" id="pub-tab-dups" onclick="pubSwitchTab('dups')" style="display:none">
          <span style="display:inline-flex;align-items:center;gap:5px;justify-content:center"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;flex-shrink:0" ><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg> Dups</span><span id="pub-dups-count" style="opacity:.6;font-size:.84em;margin-left:2px"></span>
        </button>
      </div>

      <!-- Form panel -->
      <div id="pub-panel-form" style="width:100%;max-width:600px">
        ${!locked ? `
        <div class="form-card" id="pub-form">
          <div class="pf-tip" id="pf-tip">Many entries to add? Tap the pin next to a field to keep its value for the next entry.</div>
          ${fields.map((f, i) => renderPublicField(f, i)).join('')}
          <div style="margin-top:24px">
            <button class="form-submit-btn" onclick="submitPublicForm('${slug}')">
              Submit
            </button>
          </div>
        </div>
        ` : ''}
      </div>

      <!-- Your entries panel (normal users) -->
      <div id="pub-panel-mine" class="pub-entries-wrap" style="display:none">
        <div id="pub-my-entries" class="mye-wrap" style="margin-top:0"></div>
      </div>

      <!-- Entries panel -->
      <div id="pub-panel-entries" class="pub-entries-wrap" style="display:none">
        <div style="text-align:center;padding:40px 20px">
          <div class="form-progress-spinner" style="margin:0 auto 14px;border-top-color:${accent}"></div>
          <div style="color:#9ca3af;font-size:.85em">Loading entries…</div>
        </div>
      </div>

      <!-- Duplicates panel -->
      <div id="pub-panel-dups" class="pub-entries-wrap" style="display:none">
        <div style="text-align:center;padding:40px 20px;color:#9ca3af;font-size:.85em">Loading…</div>
      </div>

      ${!((formDef.def && formDef.def.hideBranding)) ? `
<div class="form-footer">Powered by <strong>Printo Cards &amp; Technologies</strong></div>
` : ''}
      <div class="pub-mgr-row">
        <button type="button" class="pub-mgr-btn" id="pub-mgr-btn" onclick="openManagerSignIn()" title="Manager" aria-label="Manager">${MGR_IN_LABEL}</button>
      </div>
    </div>`;

  // Attach crop-based file handlers
  attachPublicFileHandlers();
  pubRestoreDraft();

  // Apply saved pub theme
  applyPubTheme();

  // Normal visitors cost ONE request (getForm, already done). Nothing else is fetched here:
  //  • their own entries come from this device's saved copy,
  //  • counts / entries / duplicates exist only after Manager sign-in.
  pubInjectPins();
  initMyEntries(slug);
  tryRestoreManagerSession(slug);
}

// ── Device-local row tracking — fallback for when server isOwn is unavailable ──
// ── Pub form state ──────────────────────────────────────
let _pubTotal         = 0;
let _pubOwnCount      = 0;


function getDeviceOwnedRows(slug) {
  try { return JSON.parse(localStorage.getItem('fbp_own_' + slug) || '[]'); } catch(e) { return []; }
}
function saveDeviceOwnedRow(slug, row) {
  try {
    const rows = getDeviceOwnedRows(slug);
    if (!rows.includes(row)) { rows.push(row); localStorage.setItem('fbp_own_' + slug, JSON.stringify(rows)); }
  } catch(e) {}
}

// Live count polling was removed to save Cloudflare quota (it cost one request per open tab every 45s).
function startCountPolling() {}
function stopCountPolling() {}

function updateCountBadges() {
  const cnt = document.getElementById('pub-entries-count');
  if (cnt) cnt.textContent = '(' + _pubTotal + ')';
  const totalEl = document.getElementById('pub-stat-total');
  if (totalEl) totalEl.textContent = _pubTotal.toLocaleString();
  const ownEl = document.getElementById('pub-stat-own');
  if (ownEl) ownEl.textContent = _pubOwnCount.toLocaleString();
}

// Fetch full entries — called lazily on first Entries tab open
async function loadPubEntries() {
  try {
    const panel = document.getElementById('pub-panel-entries');
    if (panel) showPubEntriesSkeleton(panel);

    // Run getSubmissions and getDupCount in parallel — saves 1-2 seconds
    const [res, dc] = await Promise.all([
      api({ action: 'getSubmissions', slug: _pubSlug, deviceId: getDeviceId(), offset: 0, limit: 50 }),
      api({ action: 'getDupCount', slug: _pubSlug }).catch(() => null)
    ]);

    if (res.success) {
      const localOwned = getDeviceOwnedRows(_pubSlug);
      _pubEntries  = (res.records || []).map(r => ({
        ...r,
        isOwn: r.isOwn || localOwned.includes(r.row)
      }));
      _pubTotal    = res.total    || _pubEntries.length;
      _pubOwnCount = res.ownCount || _pubEntries.filter(r => r.isOwn).length;
      _pubOffset   = _pubEntries.length;
      _pubHasMore  = !!res.hasMore;
      _pubEntriesLoaded = true;
      updateCountBadges();

      // Auto Mine filter: only makes sense in private mode, where a visitor
      // only ever gets to see their own rows anyway. In public mode this
      // was auto-hiding the ENTIRE list for anyone who had ever submitted —
      // their own entry usually isn't on the first (most-recent) page, so
      // filtering to "mine" server-side-total-1 while only a stale page is
      // loaded showed "No entries yet" even though public mode was on and
      // the data was there. Public mode should default to showing everyone.
      const isPublicMode = !!(window._pubFormDef && window._pubFormDef.def && window._pubFormDef.def.publicMode);
      _pubFilterMine = !isPublicMode && _pubOwnCount > 0;

      // Update dup badge from parallel fetch result
      if (dc && dc.success) {
        const dupCnt = document.getElementById('pub-dups-count');
        if (dupCnt) dupCnt.textContent = '(' + (dc.groupCount || 0) + ')';
      }

      if (document.getElementById('pub-panel-entries')?.style.display !== 'none')
        renderPubEntriesPanel();
    }
  } catch(e) { console.warn('loadPubEntries error:', e); }
}

// Fetch the next page of entries — appended to whatever is already loaded
async function loadMorePubEntries() {
  const btn = document.getElementById('pub-load-more-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Loading…'; }
  try {
    const res = await api({ action: 'getSubmissions', slug: _pubSlug, deviceId: getDeviceId(), offset: _pubOffset, limit: 50 });
    if (res.success) {
      const localOwned = getDeviceOwnedRows(_pubSlug);
      const existingRows = new Set(_pubEntries.map(r => r.row));
      (res.records || []).forEach(r => {
        if (!existingRows.has(r.row)) {
          _pubEntries.push({ ...r, isOwn: r.isOwn || localOwned.includes(r.row) });
        }
      });
      _pubOffset += (res.records || []).length;
      _pubHasMore = !!res.hasMore;
      if (typeof res.total === 'number') _pubTotal = res.total;
      if (typeof res.ownCount === 'number') _pubOwnCount = res.ownCount;
      updateCountBadges();
      renderPubEntriesPanel();
    } else {
      toast(res.error || 'Failed to load more', 'error');
      if (btn) { btn.disabled = false; btn.textContent = 'Load 50 More'; }
    }
  } catch(e) {
    toast('Error loading more entries', 'error');
    if (btn) { btn.disabled = false; btn.textContent = 'Load 50 More'; }
  }
}

// Fetch full dup list — called lazily on first Dups tab open
async function loadPubDups() {
  try {
    const panel = document.getElementById('pub-panel-dups');
    if (panel) panel.innerHTML = `<div style="text-align:center;padding:40px 20px">
      <div style="display:flex;flex-direction:column;gap:12px;max-width:600px;margin:0 auto">
        ${[1,2,3].map(() => `
          <div class="skel-card-wrap" style="border-radius:12px;padding:14px;display:flex;gap:12px">
            <div class="skel" style="width:58px;height:74px;border-radius:9px;flex-shrink:0"></div>
            <div style="flex:1;display:flex;flex-direction:column;gap:8px;padding-top:4px">
              <div class="skel" style="height:12px;width:65%"></div>
              <div class="skel" style="height:10px;width:45%"></div>
              <div class="skel" style="height:10px;width:55%"></div>
            </div>
          </div>`).join('')}
      </div>
    </div>`;

    _pubDupInfo = _pubManagerMode ? pubComputeDups(_pubFields, _pubMgrEntries) : await fetchPublicDuplicates();
    _pubDupsLoaded = true;
    const dupCnt = document.getElementById('pub-dups-count');
    if (dupCnt) dupCnt.textContent = '(' + (_pubDupInfo.groups.length || 0) + ')';

    if (document.getElementById('pub-panel-dups')?.style.display !== 'none')
      renderPubDupsPanel();
  } catch(e) { console.warn('loadPubDups error:', e); }
}

function showPubEntriesSkeleton(panel) {
  panel.innerHTML = `<div style="display:flex;flex-direction:column;gap:10px;max-width:600px;margin:0 auto;padding:8px 0">
    ${[1,2,3,4].map(() => `
      <div class="skel-card-wrap" style="border:1px solid #e8eaee;border-radius:12px;padding:12px 14px;display:flex;gap:12px">
        <div class="skel" style="width:58px;height:74px;border-radius:9px;flex-shrink:0"></div>
        <div style="flex:1;display:flex;flex-direction:column;gap:8px;padding-top:4px">
          <div class="skel" style="height:10px;width:30%;border-radius:4px"></div>
          <div class="skel" style="height:13px;width:70%;border-radius:4px"></div>
          <div class="skel" style="height:10px;width:25%;border-radius:4px"></div>
          <div class="skel" style="height:12px;width:55%;border-radius:4px"></div>
        </div>
      </div>`).join('')}
  </div>`;
}

// ── Manager data ─────────────────────────────────────────
// ALL entries are downloaded once at sign-in (1000 per request). After that, search, filters,
// field counts and duplicates are worked out on the phone — no more requests to Cloudflare.
const MGR_PAGE = 50;
let _pubMgrShown = MGR_PAGE;
async function fetchAllMgrEntries(pwd) {
  const all = [];
  let offset = 0, total = null;
  for (let page = 0; page < 25; page++) {
    const res = await api({ action: 'getManagerSubmissions', slug: _pubSlug, managerPassword: pwd, offset, limit: 1000, deviceId: getDeviceId() });
    if (!res.success || !res.isManagerMode) return { ok: false, res };
    const recs = res.records || [];
    all.push(...recs);
    offset += recs.length;
    if (typeof res.total === 'number') total = res.total;
    if (!res.hasMore || !recs.length) break;
  }
  return { ok: true, records: all, total };
}
function mgrSetData(r) {
  _pubMgrEntries = r.records;
  _pubMgrOffset  = _pubMgrEntries.length;
  _pubMgrHasMore = false;
  _pubMgrShown   = MGR_PAGE;
  pubRefreshMgrDerived();
}
// Recalculate everything that depends on the manager's entry list (all local, instant)
function pubRefreshMgrDerived() {
  _pubTotal = _pubMgrEntries.length;
  // field counts for the filter pills
  const counts = {};
  (_pubFields || []).forEach((f, i) => {
    const t = (f.type || '').toUpperCase();
    if (!(t.includes('LIST') || t.includes('MULTIPLE_CHOICE') || t.includes('CHECKBOX'))) return;
    const c = {};
    _pubMgrEntries.forEach(r => {
      const v = String((r.answers || [])[i] || '').trim();
      if (!v) return;
      (v.includes(',') ? v.split(',').map(x => x.trim()).filter(Boolean) : [v]).forEach(x => { c[x] = (c[x] || 0) + 1; });
    });
    counts[f.id] = c;
  });
  _pubFieldCounts = counts;
  // duplicates
  _pubDupInfo = pubComputeDups(_pubFields, _pubMgrEntries);
  _pubDupsLoaded = true;
  const d = document.getElementById('pub-dups-count');
  if (d) d.textContent = '(' + (_pubDupInfo.groups.length || 0) + ')';
  updateCountBadges();
}
function pubMgrShowMore() { _pubMgrShown += MGR_PAGE; renderPubEntriesPanel(); }
// Re-read ONE entry after the manager edits it (1 row instead of the whole list)
async function mgrRefreshRow(row) {
  const pwd = sessionStorage.getItem('fbp_mgr_' + _pubSlug) || '';
  try {
    const res = await api({ action: 'getRecordsByRows', slug: _pubSlug, managerPassword: pwd, rows: [row], deviceId: getDeviceId() });
    if (res.success && res.records && res.records[0]) {
      const i = _pubMgrEntries.findIndex(r => r.row === row);
      if (i >= 0) _pubMgrEntries[i] = { ...res.records[0], isManagerEntry: true };
    }
  } catch (e) {}
  pubRefreshMgrDerived();
  renderPubEntriesPanel();
  if (document.getElementById('pub-panel-dups')?.style.display !== 'none') renderPubDupsPanel();
}

function pubSwitchTab(tab) {
  ['form', 'mine', 'entries', 'dups'].forEach(t => {
    document.getElementById('pub-tab-' + t)?.classList.toggle('active', tab === t);
    const pnl = document.getElementById('pub-panel-' + t);
    if (pnl) pnl.style.display = tab === t ? '' : 'none';
  });
  if (tab === 'mine') renderMyEntries();
  if (tab === 'entries' && _pubManagerMode) renderPubEntriesPanel();   // manager data is already loaded at sign-in
  if (tab === 'dups') {
    if (!_pubDupsLoaded) loadPubDups(); else renderPubDupsPanel();
  }
}

// Which tabs exist: normal user → New entry (+ Your entries once they have one); manager → New entry / Entries / Dups
function pubUpdateTabs() {
  const mgr = !!_pubManagerMode, n = _pubEntries.length;
  const show = (id, on) => { const e = document.getElementById(id); if (e) e.style.display = on ? '' : 'none'; };
  show('pub-tab-mine', !mgr && n > 0);
  show('pub-tab-entries', mgr);
  show('pub-tab-dups', mgr);
  show('pub-tab-bar', mgr || n > 0);
  const c = document.getElementById('pub-mine-count');
  if (c) c.textContent = '(' + n + ')';
  const cur = ['form', 'mine', 'entries', 'dups'].find(t => document.getElementById('pub-panel-' + t)?.style.display !== 'none');
  if ((cur === 'mine' && (mgr || n === 0)) || ((cur === 'entries' || cur === 'dups') && !mgr)) pubSwitchTab('form');
}

function renderPubEntriesPanel() {
  const panel = document.getElementById('pub-panel-entries');
  if (!panel) return;

  const acc      = _pubAccent;
  const ownCount = _pubOwnCount;
  const total    = _pubTotal;
  const isPublicMode = !!(window._pubFormDef && window._pubFormDef.def && window._pubFormDef.def.publicMode);
  const searchQ  = panel.querySelector('#pub-ent-search')?.value || '';
  const hasFilter = _pubManagerMode && (Object.values(_pubDropFilters).some(s => s.size > 0) || _pubDateFilter.type !== null);
  const mineBtnActive = _pubFilterMine && !hasFilter;

  // ── Compute filtered entries ──────────────────────
  // In manager mode use the full unblurred dataset, otherwise use own+blurred entries
  const baseEntries = _pubManagerMode ? _pubMgrEntries : _pubEntries;
  let entries = baseEntries;

  if (searchQ.trim()) {
    const q = searchQ.trim().toLowerCase();
    // Manager & public mode: search all entries. Private mode: only own entries
    entries = baseEntries.filter(r => (_pubManagerMode || isPublicMode || r.isOwn) && r.answers.some(a => (a||'').toLowerCase().includes(q)));
  } else if (hasFilter) {
    // AND logic across fields: entry must match ALL active filter groups
    entries = baseEntries.filter(r => {
      // Drop filter check
      const dropOk = Object.entries(_pubDropFilters).every(([fi, vals]) => {
        if (!vals || vals.size === 0) return true;
        const ans = (r.answers[parseInt(fi)] || '').trim();
        return vals.has(ans);
      });
      if (!dropOk) return false;
      // Date filter check
      if (_pubDateFilter.type) {
        const ts = r.timestamp;
        if (!ts) return false;
        const d = new Date(ts);
        const today = new Date(); today.setHours(0,0,0,0);
        if (_pubDateFilter.type === 'today') {
          const tomorrow = new Date(today); tomorrow.setDate(today.getDate()+1);
          if (d < today || d >= tomorrow) return false;
        } else if (_pubDateFilter.type === 'yesterday') {
          const yest = new Date(today); yest.setDate(today.getDate()-1);
          if (d < yest || d >= today) return false;
        } else if (_pubDateFilter.type === 'range') {
          if (_pubDateFilter.from) {
            const from = new Date(_pubDateFilter.from); from.setHours(0,0,0,0);
            if (d < from) return false;
          }
          if (_pubDateFilter.to) {
            const to = new Date(_pubDateFilter.to); to.setHours(23,59,59,999);
            if (d > to) return false;
          }
        }
      }
      return true;
    });
    // Pin own entries to top
    if (!_pubManagerMode) entries = [
      ...entries.filter(r => r.isOwn),
      ...entries.filter(r => !r.isOwn)
    ];
  } else if (_pubFilterMine) {
    entries = baseEntries.filter(r => r.isOwn);
  }

  const filteredTotal = entries.length;
  const filteredOwn   = entries.filter(r => r.isOwn).length;

  // ── Build filter groups HTML ──────────────────────
  // Fields eligible: LIST (dropdown), MULTIPLE_CHOICE (radio), CHECKBOX
  // Skip blood-group-style fields: every option contains "+" or "-"
  const isBloodGroupField = f => {
    const ch = f.choices || [];
    return ch.length > 0 && ch.every(c => {
      const v = (typeof c === 'string' ? c : (c.value || c.label || '')).trim();
      return v.includes('+') || v.includes('-');
    });
  };

  const filterFields = _pubManagerMode ? _pubFields
    .map((f, i) => ({f, i}))
    .filter(({f}) => {
      const t = (f.type || '').toUpperCase();
      if (!(t.includes('LIST') || t.includes('MULTIPLE_CHOICE') || t.includes('CHECKBOX'))) return false;
      if (isBloodGroupField(f)) return false;
      // cascading fields have no flat choices — derive them from optionsMap
      const hasChoices = (f.choices && f.choices.length > 0) ||
        (f.optionsMap && Object.keys(f.optionsMap).length > 0);
      return hasChoices;
    }) : [];

  let filterHtml = '';
  if (filterFields.length > 0) {
    filterHtml = `<div class="pub-filter-wrap" id="pub-filter-wrap">`;
    filterFields.forEach(({f, i}) => {
      const vals  = _pubDropFilters[i] || new Set();
      const open  = _pubFilterExpanded[i] === true; // default collapsed
      const choices = f.choices && f.choices.length
        ? f.choices
        : Object.values(f.optionsMap || {}).flat();

      // Use server-side counts (full dataset) when available,
      // fall back to client-side count from loaded entries only
      const serverCounts = _pubFieldCounts[f.id] || null;
      const counts = {};
      choices.forEach(c => {
        const cv = typeof c === 'string' ? c : (c.value || c.label || c);
        counts[cv] = serverCounts
          ? (serverCounts[cv] || 0)
          : _pubEntries.filter(r => (r.answers[i]||'').trim() === cv).length;
      });

      const pillsHtml = choices.map(c => {
        const cv   = typeof c === 'string' ? c : (c.value || c.label || c);
        const cnt  = counts[cv] || 0;
        const active = vals.has(cv) ? 'active' : '';
        return `<span class="pub-filter-pill ${active}" style="--filter-acc:${acc}"
          onclick="pubToggleFilterPill(${i},'${cv.replace(/'/g,"\\'")}',this)">
          ${cv} <span class="pfc">${cnt}</span>
        </span>`;
      }).join('');

      filterHtml += `
      <div class="pub-filter-group">
        <div class="pub-filter-head" onclick="pubToggleFilterGroup(${i})">
          <span>Filter by ${f.title}</span>
          <svg class="pub-filter-head-icon ${open ? 'open' : ''}" id="pfh-icon-${i}"
            width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
            <polyline points="6 9 12 15 18 9"/>
          </svg>
        </div>
        ${open ? `<div class="pub-filter-pills" id="pfp-${i}">${pillsHtml}</div>` : `<div id="pfp-${i}" style="display:none" class="pub-filter-pills">${pillsHtml}</div>`}
      </div>`;
    });

    filterHtml += `</div>`;
  }

  // ── Date filter group ─────────────────────────────
  const hasDateFilter  = _pubDateFilter.type !== null;
  const dfOpen = _pubFilterExpanded['__date__'] === true;
  const dfTodayActive = _pubDateFilter.type === 'today' ? 'active' : '';
  const dfYestActive  = _pubDateFilter.type === 'yesterday' ? 'active' : '';
  const dfRangeActive = _pubDateFilter.type === 'range' ? 'active' : '';
  const dfFromVal     = _pubDateFilter.from || '';
  const dfToVal       = _pubDateFilter.to   || '';
  const dateFilterHtml = `
  <div class="pub-filter-group">
    <div class="pub-filter-head" onclick="pubToggleFilterGroup('__date__')">
      <span>Filter by Date</span>
      <svg class="pub-filter-head-icon ${dfOpen ? 'open' : ''}" id="pfh-icon-__date__"
        width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
        <polyline points="6 9 12 15 18 9"/>
      </svg>
    </div>
    <div id="pfp-__date__" class="pub-date-filter-pills" ${dfOpen ? '' : 'style="display:none"'}>
      <span class="pub-date-pill ${dfTodayActive}" style="--filter-acc:${acc}"
        onclick="pubSetDateFilter('today',this)">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
        Today
      </span>
      <span class="pub-date-pill ${dfYestActive}" style="--filter-acc:${acc}"
        onclick="pubSetDateFilter('yesterday',this)">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
        Yesterday
      </span>
      <span class="pub-date-pill ${dfRangeActive}" style="--filter-acc:${acc}"
        onclick="pubSetDateFilter('range',this)">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/><line x1="8" y1="14" x2="16" y2="14"/></svg>
        Date Range
      </span>
    </div>
    <div id="pfp-__date__-range" class="pub-date-range-row" style="${_pubDateFilter.type==='range' && dfOpen ? '' : 'display:none'}">
      <label>From</label>
      <input type="date" id="pub-date-from" class="pub-date-input" value="${dfFromVal}"
        onchange="pubDateRangeChanged()">
      <label>To</label>
      <input type="date" id="pub-date-to" class="pub-date-input" value="${dfToVal}"
        onchange="pubDateRangeChanged()">
      <button class="pub-date-apply-btn" id="pub-date-apply-btn"
        style="--filter-acc:${acc}" onclick="pubApplyDateRange()">Apply</button>
    </div>
  </div>`;
  const activeBarHtml = hasFilter ? `
      <div class="pub-filter-active-bar">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>
        <span>Filter active — ${filteredTotal} matching, ${filteredOwn} yours</span>
        <button class="pub-filter-reset" onclick="pubClearFilters()">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          Reset Filter
        </button>
      </div>` : '';
  // Filters (dropdown pills + date filter) are manager-only. Normal users
  // never get here with anything to filter — they only ever load their own
  // entries — so the whole filter wrap is skipped for them.
  if (_pubManagerMode) {
    filterHtml = (filterHtml
      ? filterHtml.replace(/<\/div>\s*$/, '') + dateFilterHtml + activeBarHtml + `</div>`
      : `<div class="pub-filter-wrap" id="pub-filter-wrap">` + dateFilterHtml + activeBarHtml + `</div>`);
  } else {
    filterHtml = '';
  }

  // ── Stats bar ─────────────────────────────────────
  const statsBar = `
    <div class="pub-stats-bar">
      <div class="pub-stat-chip">
        <span class="pub-stat-chip-num" id="pub-stat-total">${total.toLocaleString()}</span>
        <span class="pub-stat-chip-lbl">Total entries</span>
      </div>
      <div class="pub-stat-chip pub-stat-chip--own">
        <span class="pub-stat-chip-num" id="pub-stat-own">${ownCount.toLocaleString()}</span>
        <span class="pub-stat-chip-lbl">From this device</span>
      </div>
      <span id="pub-new-note" style="display:none;font-size:.72em;color:#059669;font-weight:700;background:#ecfdf5;padding:3px 9px;border-radius:100px;border:1px solid #a7f3d0"></span>
    </div>`;

  // ── Privacy notice ────────────────────────────────
  const privNote = `
    <div class="pub-privacy-notice">
      <svg width="14" height="14" viewBox="0 0 20 20" fill="none" style="flex-shrink:0"><path d="M10 2a5 5 0 0 0-5 5v2H4a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7a1 1 0 0 0-1-1h-1V7a5 5 0 0 0-5-5zm3 7H7V7a3 3 0 1 1 6 0v2z" fill="#166534"/></svg>
      ${_pubManagerMode
        ? `<span>Manager view — showing all ${total} entr${total===1?'y':'ies'}.</span>`
        : isPublicMode
        ? `<span>Public form — showing all ${total} entr${total===1?'y':'ies'}.</span>`
        : ownCount > 0
        ? `<span>Showing your <strong>${ownCount}</strong> entr${ownCount===1?'y':'ies'} — other submissions are private. Count syncs every 60s.</span>`
        : `<span>${total} total entr${total===1?'y':'ies'} — submit the form to see yours here.</span>`
      }
    </div>`;

  // ── Search ────────────────────────────────────────
  const searchBar = `
    <div style="position:relative;margin-bottom:12px">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#9ca3af" stroke-width="2" style="position:absolute;left:11px;top:50%;transform:translateY(-50%);pointer-events:none"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/></svg>
      <input id="pub-ent-search" class="form-input"
        style="padding-left:34px;background:#fff;border:1.5px solid #e5e7eb"
        placeholder="${(_pubManagerMode || isPublicMode) ? 'Search all entries…' : 'Search your entries…'}"
        value="${searchQ.replace(/"/g,'&quot;')}"
        oninput="pubEntSearch(this.value)">
      ${searchQ ? `<button onclick="document.getElementById('pub-ent-search').value='';pubEntSearch('')" style="position:absolute;right:10px;top:50%;transform:translateY(-50%);background:none;border:none;cursor:pointer;color:#9ca3af;display:flex;align-items:center;padding:4px"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>` : ''}
    </div>`;

  // ── Toolbar ───────────────────────────────────────
  const toolbar = `
    <div style="display:flex;gap:6px;margin-bottom:14px;flex-wrap:wrap;align-items:center">
      <button onclick="pubEntSort('newest')" class="pub-sort-btn" id="pbs-newest">Newest</button>
      <button onclick="pubEntSort('oldest')" class="pub-sort-btn" id="pbs-oldest">Oldest</button>
      <button onclick="pubEntSort('name')"   class="pub-sort-btn" id="pbs-name">A–Z</button>
      <div style="flex:1"></div>
      ${(_pubManagerMode || isPublicMode) && !hasFilter ? `
      <button onclick="pubToggleFilterMine()" class="pub-sort-btn ${mineBtnActive ? 'pbs-active' : ''}" id="pbs-mine" style="display:inline-flex;align-items:center;gap:4px">
        <svg width="11" height="11" viewBox="0 0 20 20" fill="none"><path d="M10 2a5 5 0 0 0-5 5v2H4a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7a1 1 0 0 0-1-1h-1V7a5 5 0 0 0-5-5zm3 7H7V7a3 3 0 1 1 6 0v2z" fill="currentColor"/></svg>
        Mine${ownCount > 0 ? ' ('+ownCount+')' : ''}
      </button>` : ''}
      <button onclick="refreshPubEntries()" class="pub-sort-btn" title="Refresh" style="display:inline-flex;align-items:center;gap:4px">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M23 4v6h-6"/><path d="M1 20v-6h6"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
        Refresh
      </button>
      ${window._pubFormDef && window._pubFormDef.hasManagerPassword ? `
      <button onclick="openManagerSignIn()" class="pub-sort-btn" id="mgr-signin-btn"
        style="display:inline-flex;align-items:center;gap:5px;border-color:${_pubManagerMode ? 'rgba(99,102,241,.5)' : 'rgba(99,102,241,.25)'};color:${_pubManagerMode ? '#818cf8' : '#a5b4fc'}">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
        ${_pubManagerMode ? '✓ Manager View' : 'Manager Sign In'}
      </button>` : ''}
    </div>`;

  // ── Cards ─────────────────────────────────────────
  let cardsHtml;
  if (searchQ.trim() && !entries.length) {
    cardsHtml = `<div class="pub-empty-state"><div class="pub-empty-icon"><svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.35"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg></div><div>No results for "<strong>${searchQ}</strong>"</div><button onclick="document.getElementById('pub-ent-search').value='';pubEntSearch('')" class="pub-empty-btn">Clear search</button></div>`;
  } else if (!entries.length) {
    cardsHtml = `<div class="pub-empty-state"><div class="pub-empty-icon"><svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.45"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg></div><div>${hasFilter ? 'No entries match this filter' : ownCount===0 ? 'Submit the form to see your entries here' : 'No entries yet'}</div>${hasFilter ? `<button class="pub-empty-btn" onclick="pubClearFilters()">Clear filter</button>` : ''}</div>`;
  } else {
    cardsHtml = `<div class="pub-entries-list" id="pub-entries-grid">${(_pubManagerMode ? entries.slice(0, _pubMgrShown) : entries).map(r => buildPubEntryCardHTML(r)).join('')}</div>`;
  }

  const footer = `<div style="text-align:center;font-size:.75em;color:#9ca3af;margin-top:14px;padding-bottom:6px">
    ${hasFilter
      ? `${filteredTotal} filtered entr${filteredTotal===1?'y':'ies'} (${filteredOwn} yours)`
      : searchQ ? entries.filter(r=>r.isOwn).length + ' matching'
      : _pubManagerMode ? Math.min(_pubMgrShown, entries.length) + ' of ' + entries.length + ' entries shown'
      : isPublicMode ? entries.length + ' of ' + total + ' entries loaded'
      : entries.length + ' of your ' + ownCount + ' entr' + (ownCount===1?'y':'ies') + ' loaded (' + total + ' total on this form)'
    }
  </div>`;

  const loadMoreHtml = (_pubManagerMode ? (!searchQ.trim() && entries.length > _pubMgrShown) : (!searchQ.trim() && _pubHasMore)) ? `
    <div style="text-align:center;margin-top:14px">
      <button id="pub-load-more-btn" onclick="${_pubManagerMode ? 'pubMgrShowMore()' : 'loadMorePubEntries()'}"
        style="padding:9px 20px;border-radius:100px;font-size:.82em;font-weight:600;border:1px solid #e5e7eb;background:#fff;color:#374151;cursor:pointer">
        ${_pubManagerMode
          ? `Show 50 more (${Math.min(_pubMgrShown, entries.length)} of ${entries.length})`
          : `Load 50 More (${_pubEntries.length} of ${total})`}
      </button>
    </div>` : '';

  panel.innerHTML = statsBar + privNote + filterHtml + searchBar + toolbar + cardsHtml + footer + loadMoreHtml;

  // ── Style sort/mine buttons ───────────────────────
panel.querySelectorAll('.pub-sort-btn').forEach(b => {
    const isActive = b.classList.contains('pbs-active') || (b.id && b.id === 'pbs-' + _pubEntSortCurrent);
    b.style.cssText = `padding:7px 14px;font-size:.78em;font-weight:600;border-radius:100px;border:1px solid;cursor:pointer;font-family:inherit;transition:all .15s ease;${isActive ? `background:${acc};color:#fff;border-color:${acc}` : 'background:#f3f4f6;color:#374151;border-color:#e5e7eb'}`;
  });
  // Restore cooldown state on the refresh button after re-render
  if (_refreshCooldownTimer && _refreshSecsLeft > 0) updateRefreshBtn();
}

// ── Filter pill toggle ────────────────────────────
function pubToggleFilterPill(fieldIdx, value, el) {
  _pubMgrShown = MGR_PAGE;
  if (!_pubDropFilters[fieldIdx]) _pubDropFilters[fieldIdx] = new Set();
  const s = _pubDropFilters[fieldIdx];
  if (s.has(value)) { s.delete(value); el.classList.remove('active'); }
  else              { s.add(value);    el.classList.add('active'); }
  renderPubEntriesPanel();
}

function pubToggleFilterGroup(idx) {
  _pubFilterExpanded[idx] = !(_pubFilterExpanded[idx] === true);
  const pillsEl = document.getElementById('pfp-' + idx);
  const iconEl  = document.getElementById('pfh-icon-' + idx);
  if (pillsEl) pillsEl.style.display = _pubFilterExpanded[idx] !== false ? '' : 'none';
  if (iconEl)  iconEl.classList.toggle('open', _pubFilterExpanded[idx] !== false);
  // For date filter: also toggle the range row visibility
  if (idx === '__date__') {
    const rangeRow = document.getElementById('pfp-__date__-range');
    if (rangeRow) rangeRow.style.display =
      (_pubFilterExpanded['__date__'] && _pubDateFilter.type === 'range') ? '' : 'none';
  }
}

function pubClearFilters() {
  _pubMgrShown = MGR_PAGE;
  _pubDropFilters    = {};
  _pubDateFilter     = { type: null, from: null, to: null };
  _pubFilterExpanded = {};   // collapse all filter groups
  renderPubEntriesPanel();
}

function pubSetDateFilter(type, el) {
  _pubMgrShown = MGR_PAGE;
  if (_pubDateFilter.type === type) {
    // Toggle off
    _pubDateFilter = { type: null, from: null, to: null };
  } else {
    _pubDateFilter.type = type;
    if (type !== 'range') { _pubDateFilter.from = null; _pubDateFilter.to = null; }
  }
  // Show range row if range selected and group is open
  const rangeRow = document.getElementById('pfp-__date__-range');
  if (rangeRow) rangeRow.style.display =
    (_pubDateFilter.type === 'range' && _pubFilterExpanded['__date__']) ? '' : 'none';
  renderPubEntriesPanel();
}

function pubDateRangeChanged() {
  // Just enable the Apply button — don't auto-apply so user can set both dates first
  const fromEl = document.getElementById('pub-date-from');
  const toEl   = document.getElementById('pub-date-to');
  const btn    = document.getElementById('pub-date-apply-btn');
  if (btn) btn.disabled = !fromEl?.value && !toEl?.value;
}

function pubApplyDateRange() {
  _pubMgrShown = MGR_PAGE;
  const fromEl = document.getElementById('pub-date-from');
  const toEl   = document.getElementById('pub-date-to');
  _pubDateFilter.type = 'range';
  _pubDateFilter.from = fromEl?.value || null;
  _pubDateFilter.to   = toEl?.value   || null;
  renderPubEntriesPanel();
}

let _pubEntSortCurrent = 'newest';
let _pubFilterMine     = false;
let _pubDropFilters    = {};   // { fieldIdx: Set<value> }
let _pubFilterExpanded = {};   // { fieldIdx: bool }
let _pubFieldCounts    = {};   // { fieldId: { choice: count } } — server-side, full dataset
let _pubDateFilter     = { type: null, from: null, to: null }; // date filter state

function pubEntSort(by) {
  _pubMgrShown = MGR_PAGE;
  _pubEntSortCurrent = by;
  const arr = _pubManagerMode ? _pubMgrEntries : _pubEntries;
  arr.sort((a, b) =>
    by === 'name'   ? (a.answers[0]||'').localeCompare(b.answers[0]||'') :
    by === 'newest' ? b.timestamp - a.timestamp :
                      a.timestamp - b.timestamp
  );
  renderPubEntriesPanel();
}

function pubToggleFilterMine() {
  _pubMgrShown = MGR_PAGE;
  _pubFilterMine = !_pubFilterMine;
  renderPubEntriesPanel();
}

let _pubSearchServerTimer = null;
function pubEntSearch(q) {
  _pubMgrShown = MGR_PAGE;
  clearTimeout(pubEntSearch._t);
  clearTimeout(_pubSearchServerTimer);

  // Immediately filter already-loaded entries client-side
  pubEntSearch._t = setTimeout(() => {
    const grid = document.getElementById('pub-entries-grid');
    const base = _pubManagerMode ? _pubMgrEntries : _pubEntries;
    const isPublicMode = !!(window._pubFormDef && window._pubFormDef.def && window._pubFormDef.def.publicMode);
    const entries = q.trim()
      ? base.filter(r => (_pubManagerMode || isPublicMode || r.isOwn) && r.answers.some(a => (a||'').toLowerCase().includes(q.toLowerCase())))
      : ((_pubManagerMode || isPublicMode) ? base : (_pubFilterMine ? base.filter(r => r.isOwn) : base));
    if (grid) {
      grid.innerHTML = (_pubManagerMode ? entries.slice(0, q.trim() ? 200 : _pubMgrShown) : entries).map(r => buildPubEntryCardHTML(r)).join('');
    } else {
      renderPubEntriesPanel();
      return;
    }
    // Server-side search fallback — the currently loaded page is only the
    // most recent N entries, so a match elsewhere needs a real server query.
    // Private mode: only worth doing for the visitor's own entries (that's
    // all they'll ever see). Public mode: worth doing whenever nothing
    // matched in what's loaded so far, since everyone's entries are in play.
    if (!_pubManagerMode) {
      const isPublicMode = !!(window._pubFormDef && window._pubFormDef.def && window._pubFormDef.def.publicMode);
      const ownLoaded = base.filter(r => r.isOwn).length;
      const shouldFallback = isPublicMode
        ? (q.trim() && entries.length === 0)
        : (q.trim() && (ownLoaded < _pubOwnCount || entries.filter(r=>r.isOwn).length === 0));
      if (shouldFallback) {
        _pubSearchServerTimer = setTimeout(() => doServerSearch(q), 400);
      }
    }
  }, 180);
}

async function doServerSearch(q) {
  if (!q.trim()) return;
  try {
    const res = await api({ action: 'searchSubmissions', slug: _pubSlug, query: q, deviceId: getDeviceId(), password: sessionStorage.getItem('fbp_mgr_' + _pubSlug) || '' });
    if (res.success && res.records.length) {
      const isPublicMode = !!(window._pubFormDef && window._pubFormDef.def && window._pubFormDef.def.publicMode);
      // Merge server results into _pubEntries (avoid duplicates)
      const existingRows = new Set(_pubEntries.map(r => r.row));
      res.records.forEach(r => {
        if (!existingRows.has(r.row)) {
          _pubEntries.push(r); // server already computed the correct isOwn per row
          existingRows.add(r.row);
        }
      });
      // Re-render grid with merged results
      const grid = document.getElementById('pub-entries-grid');
      const filtered = _pubEntries.filter(r => (isPublicMode || r.isOwn) && r.answers.some(a => (a||'').toLowerCase().includes(q.toLowerCase())));
      if (grid) grid.innerHTML = filtered.map(r => buildPubEntryCardHTML(r)).join('');
    }
  } catch(e) {}
}

let _refreshCooldownTimer = null;
let _refreshSecsLeft = 0;

const _refreshSVG = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M23 4v6h-6"/><path d="M1 20v-6h6"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>`;

function updateRefreshBtn() {
  const btn = document.querySelector('[onclick="refreshPubEntries()"]');
  if (!btn) return;
  if (_refreshCooldownTimer && _refreshSecsLeft > 0) {
    btn.innerHTML = `${_refreshSVG} ${_refreshSecsLeft}s`;
    btn.style.opacity   = '0.45';
    btn.style.cursor    = 'not-allowed';
    btn.style.background = '#e5e7eb';
    btn.style.color      = '#9ca3af';
    btn.style.borderColor = '#d1d5db';
  } else {
    btn.innerHTML = `${_refreshSVG} Refresh`;
    btn.style.opacity   = '1';
    btn.style.cursor    = 'pointer';
    btn.style.background = '';
    btn.style.color      = '';
    btn.style.borderColor = '';
  }
}

function toggleManagerPwdVisibility() {
  const inp = document.getElementById('b-manager-pwd');
  const btn = document.getElementById('mgr-pwd-toggle');
  if (!inp) return;
  if (inp.type === 'password') { inp.type = 'text'; if (btn) btn.textContent = 'Hide'; }
  else { inp.type = 'password'; if (btn) btn.textContent = 'Show'; }
}

// ── Manager Sign In modal ────────────────────────────────
function openManagerSignIn() {
  // Already signed in → the lock icon exits manager view
  if (_pubManagerMode) {
    confirm('Exit Manager View?', 'You will go back to the normal view. Sign in again to see all entries.', () => {
      _pubManagerMode = false;
      _pubMgrEntries  = [];
      _pubMgrOffset   = 0;
      _pubMgrHasMore  = false;
      _pubDupsLoaded  = false;
      _pubDupInfo     = { groups: [], totalDups: 0 };
      _pubFilterMine  = false;
      _pubDropFilters = {};
      _pubDateFilter  = { type: null, from: null, to: null };
      sessionStorage.removeItem('fbp_mgr_' + _pubSlug);
      pubApplyManagerUI(false);
      renderMyEntries();   // the person's own entries come back
    }, false, 'Exit', 'Stay');
    return;
  }

  // Build modal
  const overlay = document.createElement('div');
  overlay.id = 'mgr-signin-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;z-index:8500;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.5);backdrop-filter:blur(4px);animation:fadeIn .18s ease;padding:16px';

  const isDark = (document.querySelector('.form-page') || {}).dataset?.theme === 'dark';
  const bg     = isDark ? '#0f1623' : '#fff';
  const bdr    = isDark ? 'rgba(255,255,255,.1)' : '#e5e7eb';
  const txt    = isDark ? '#e2e8f0' : '#111827';
  const sub    = isDark ? '#64748b' : '#6b7280';
  const inp    = isDark ? '#161b27' : '#f9fafb';

  overlay.innerHTML = `
    <div style="background:${bg};border-radius:20px;width:100%;max-width:360px;padding:24px;box-shadow:0 24px 60px rgba(0,0,0,.35);border:1px solid ${bdr}">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:6px">
        <div style="width:38px;height:38px;border-radius:10px;background:rgba(99,102,241,.15);display:flex;align-items:center;justify-content:center;flex-shrink:0">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#818cf8" stroke-width="2.5"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
        </div>
        <div>
          <div style="font-size:.95em;font-weight:800;color:${txt}">Manager Sign In</div>
          <div style="font-size:.72em;color:${sub};margin-top:1px">Enter your manager password to view all entries</div>
        </div>
      </div>
      <div style="height:1px;background:${bdr};margin:16px 0"></div>
      <label style="font-size:.68em;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:${sub};display:block;margin-bottom:6px">Manager Password</label>
      <input id="mgr-pwd-input" type="password" placeholder="Enter password…"
        style="width:100%;padding:11px 13px;border-radius:10px;border:1.5px solid ${bdr};background:${inp};color:${txt};font-size:.9em;font-family:Plus Jakarta Sans,sans-serif;outline:none;margin-bottom:4px"
        oninput="document.getElementById('mgr-pwd-error').style.display='none'">
      <div id="mgr-pwd-error" style="display:none;font-size:.75em;color:#f87171;margin-bottom:8px;padding:6px 10px;background:rgba(239,68,68,.08);border-radius:6px;margin-top:4px"></div>
      <div id="mgr-pwd-lockout" style="display:none;font-size:.75em;color:#f87171;margin-bottom:8px;padding:6px 10px;background:rgba(239,68,68,.08);border-radius:6px;margin-top:4px"></div>
      <div style="display:flex;gap:8px;margin-top:12px">
        <button onclick="document.getElementById('mgr-signin-overlay').remove()"
          style="flex:1;padding:11px;border-radius:10px;font-size:.82em;font-weight:700;background:${isDark?'#161b27':'#f1f5f9'};color:${isDark?'#64748b':'#475569'};border:1.5px solid ${bdr};cursor:pointer;font-family:inherit">
          Cancel
        </button>
        <button id="mgr-pwd-submit" onclick="submitManagerPassword()"
          style="flex:2;padding:11px;border-radius:10px;font-size:.82em;font-weight:700;background:linear-gradient(135deg,#6366f1,#4f46e5);color:#fff;border:none;cursor:pointer;font-family:inherit">
          Sign In
        </button>
      </div>
    </div>`;

  document.body.appendChild(overlay);
  setTimeout(() => { const i = document.getElementById('mgr-pwd-input'); if(i) i.focus(); }, 100);

  // Allow Enter key to submit
  overlay.querySelector('#mgr-pwd-input').addEventListener('keydown', e => {
    if (e.key === 'Enter') submitManagerPassword();
  });
  // Tap backdrop to close
  overlay.addEventListener('click', e => {
    if (e.target === overlay) { overlay.remove(); }
  });

  // If a lockout is already running, restore countdown display
  if (_mgrPwdLockTimer && _mgrPwdSecsLeft > 0) {
    updateMgrLockoutDisplay();
    const btn2 = document.getElementById('mgr-pwd-submit');
    if (btn2) { btn2.disabled = true; btn2.style.opacity = '0.5'; btn2.style.cursor = 'not-allowed'; }
    const inp2 = document.getElementById('mgr-pwd-input');
    if (inp2) { inp2.disabled = true; inp2.style.opacity = '0.5'; } // ← this was missing, causing the input to be usable during lockout
  }
}

// Fetch choice-field counts for the filter pills — manager-only, called
// right after manager mode activates (sign-in or restored session).
function loadManagerFieldCounts() {   // counts are now worked out locally (no request)
  pubRefreshMgrDerived();
  renderPubEntriesPanel();
}

async function submitManagerPassword() {
  if (_mgrPwdLockTimer) return; // locked out

  const inp = document.getElementById('mgr-pwd-input');
  const btn = document.getElementById('mgr-pwd-submit');
  const err = document.getElementById('mgr-pwd-error');
  if (!inp) return;

  const pwd = inp.value.trim();
  if (!pwd) { if(err){err.textContent='Please enter the manager password';err.style.display='block';} return; }

  if (btn) { btn.disabled = true; btn.innerHTML = '<span style="display:inline-flex;align-items:center;gap:6px"><svg style="animation:spin 1s linear infinite" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/></svg> Checking…</span>'; }

  try {
    // The password is verified by the first download of all entries
    const all = await fetchAllMgrEntries(pwd);
    const res = all.ok ? { success: true } : all.res;

    if (all.ok) {
      // Password correct — store in sessionStorage and activate manager mode
      sessionStorage.setItem('fbp_mgr_' + _pubSlug, pwd);
      _pubManagerMode  = true;
      mgrSetData(all);
      document.getElementById('mgr-signin-overlay')?.remove();
      clearInterval(_mgrPwdLockTimer); _mgrPwdLockTimer = null;
      pubApplyManagerUI(true);
      toast('Manager view unlocked', 'success');

    } else if (res.error === 'WRONG_PASSWORD') {
      // Wrong password — start 60s lockout
      if (btn) { btn.disabled = false; btn.innerHTML = 'Sign In'; }
      if (err) { err.textContent = 'Incorrect password.'; err.style.display = 'block'; }
      startMgrLockout();

    } else {
      if (btn) { btn.disabled = false; btn.innerHTML = 'Sign In'; }
      if (err) { err.textContent = res.error || 'Something went wrong.'; err.style.display = 'block'; }
    }
  } catch(e) {
    if (btn) { btn.disabled = false; btn.innerHTML = 'Sign In'; }
    if (err) { err.textContent = 'Network error. Try again.'; err.style.display = 'block'; }
  }
}

function startMgrLockout() {
  _mgrPwdSecsLeft = 60;
  updateMgrLockoutDisplay();
  const btn = document.getElementById('mgr-pwd-submit');
  if (btn) { btn.disabled = true; btn.style.opacity = '0.5'; btn.style.cursor = 'not-allowed'; }
  const inp = document.getElementById('mgr-pwd-input');
  if (inp) { inp.disabled = true; inp.style.opacity = '0.5'; }

  _mgrPwdLockTimer = setInterval(() => {
    _mgrPwdSecsLeft--;
    updateMgrLockoutDisplay();
    if (_mgrPwdSecsLeft <= 0) {
      clearInterval(_mgrPwdLockTimer);
      _mgrPwdLockTimer = null;
      _mgrPwdSecsLeft  = 0;
      const btn2 = document.getElementById('mgr-pwd-submit');
      if (btn2) { btn2.disabled = false; btn2.style.opacity = '1'; btn2.style.cursor = 'pointer'; btn2.innerHTML = 'Sign In'; }
      const inp2 = document.getElementById('mgr-pwd-input');
      if (inp2) { inp2.disabled = false; inp2.style.opacity = '1'; inp2.focus(); }
      const lo = document.getElementById('mgr-pwd-lockout');
      if (lo) lo.style.display = 'none';
    }
  }, 1000);
}

function updateMgrLockoutDisplay() {
  const lo  = document.getElementById('mgr-pwd-lockout');
  const btn = document.getElementById('mgr-pwd-submit');
  if (lo) {
    lo.style.display = 'block';
    lo.textContent   = `Too many wrong attempts. Try again in ${_mgrPwdSecsLeft}s`;
  }
  if (btn) btn.innerHTML = `Wait ${_mgrPwdSecsLeft}s`;
}

async function loadMoreMgrEntries() {
  const btn = document.getElementById('pub-load-more-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Loading…'; }
  const pwd = sessionStorage.getItem('fbp_mgr_' + _pubSlug) || '';
  try {
    const res = await api({ action: 'getManagerSubmissions', slug: _pubSlug, managerPassword: pwd, offset: _pubMgrOffset, limit: 50, deviceId: getDeviceId() });
    if (res.success && res.isManagerMode) {
      const existing = new Set(_pubMgrEntries.map(r => r.row));
      (res.records || []).forEach(r => { if (!existing.has(r.row)) _pubMgrEntries.push(r); });
      _pubMgrOffset += (res.records || []).length;
      _pubMgrHasMore = !!res.hasMore;
      renderPubEntriesPanel();
    } else {
      toast(res.error || 'Failed to load more', 'error');
      if (btn) { btn.disabled = false; btn.textContent = 'Load 50 More'; }
    }
  } catch(e) {
    toast('Error loading more', 'error');
    if (btn) { btn.disabled = false; btn.textContent = 'Load 50 More'; }
  }
}

// Auto-restore manager session from sessionStorage on form load
function tryRestoreManagerSession(slug) {
  const pwd = sessionStorage.getItem('fbp_mgr_' + slug);
  if (!pwd) return;
  fetchAllMgrEntries(pwd)
    .then(all => {
      if (all.ok) {
        _pubManagerMode = true;
        mgrSetData(all);
        pubApplyManagerUI(true, true);   // page was reloaded: stay on the form, tabs appear
      } else {
        // Password invalidated or changed — clear session
        sessionStorage.removeItem('fbp_mgr_' + slug);
      }
    }).catch(() => {});
}

async function refreshPubEntries() {
  if (_refreshCooldownTimer) return; // already in cooldown — button shows countdown

  const btn = document.querySelector('[onclick="refreshPubEntries()"]');
  if (btn) { btn.style.opacity = '0.5'; btn.style.cursor = 'not-allowed'; }

  await (_pubManagerMode ? refreshMgrEntries() : syncMyEntries());
  toast('Entries refreshed', 'success');

  // Start 60s cooldown with live countdown on the button face
  _refreshSecsLeft = 60;
  updateRefreshBtn();

  _refreshCooldownTimer = setInterval(() => {
    _refreshSecsLeft--;
    updateRefreshBtn();
    if (_refreshSecsLeft <= 0) {
      clearInterval(_refreshCooldownTimer);
      _refreshCooldownTimer = null;
      _refreshSecsLeft = 0;
      updateRefreshBtn();
    }
  }, 1000);
}

function buildPubEntryCardHTML(r) {
  const isPublicMode = !!(window._pubFormDef && window._pubFormDef.def && window._pubFormDef.def.publicMode);
  // Not this device's entry — blurred placeholder (skip in publicMode)
  if (r.isOwn === false && !isPublicMode && !_pubManagerMode) {
    return `<div class="pec-row pec-row-blurred">
      <div class="pec-blur-photo"></div>
      <div class="pec-blur-content">
        <div class="pec-blur-line" style="width:68%"></div>
        <div class="pec-blur-line" style="width:45%"></div>
        <div class="pec-blur-line" style="width:58%"></div>
      </div>
      <div class="pec-blur-badge">
        <span class="pec-blur-icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg></span>
        <span class="pec-blur-text">Private</span>
      </div>
    </div>`;
  }

  const photoIdx   = _pubFields.findIndex(f => f.type && f.type.includes('FILE_UPLOAD'));
  const textFields = _pubFields.map((f,i) => ({f,i})).filter(({f}) => !f.type.includes('FILE_UPLOAD'));
  const canEdit    = !_pubLocked && (r.isOwn || isPublicMode || _pubManagerMode);

  // ── Photo source ──────────────────────────────────────
  function photoSrc() {
    if (photoIdx < 0 || !r.answers[photoIdx]) return '';
    const raw = r.answers[photoIdx];
    let fid = '';
    if (raw.includes('/file/d/')) { const m = raw.match(/\/d\/([a-zA-Z0-9_-]+)/); if(m) fid=m[1]; }
    else if (raw.includes('id=')) { const m = raw.match(/id=([a-zA-Z0-9_-]+)/); if(m) fid=m[1]; }
    return fid ? `https://drive.google.com/thumbnail?id=${fid}&sz=w80-h100` : raw;
  }

  const src = photoSrc();
  let photoCompact = src
    ? `<div class="pec-compact-photo"><img src="${src}" alt="" onerror="this.parentNode.classList.add('pec-no-photo');this.remove()"></div>`
    : `<div class="pec-compact-photo pec-no-photo"></div>`;
  let photoExpanded = src
    ? `<div class="pec-exp-photo"><img src="${src}" alt="" onerror="this.parentNode.classList.add('pec-no-photo');this.remove()"></div>`
    : `<div class="pec-exp-photo pec-no-photo"></div>`;

  if (photoIdx < 0) { photoCompact = ''; photoExpanded = ''; }   // form has no photo field → no photo box

  // ── Key fields for compact view ───────────────────────
  const nameFields = textFields.filter(({f}) => !(f.type || '').toUpperCase().includes('UNIQUE_ID'));   // Unique ID is never the card title
  const nameField  = nameFields[0];
  const compactName = nameField ? (r.answers[nameField.i] || '—') : '—';
  const subFields  = nameFields.slice(1, 3);
  const compactSub = subFields.map(({f,i}) => {
    let v = r.answers[i] || '';
    if (f.type && f.type.includes('DATE')) v = normDatePub(v);
    return v;
  }).filter(Boolean).join(' · ');

  const ownChip = r.isOwn
    ? `<span class="pec-own-chip">✓ Yours</span>`
    : '';

  // ── Expanded 2-col grid (filled fields only) + compact not-filled note ──
  const filledTextFields = textFields.filter(({f,i}) => !!(r.answers[i] || '').trim());
  const emptyTextFields  = textFields.filter(({f,i}) => !(r.answers[i] || '').trim() && !(f.type || '').toUpperCase().includes('UNIQUE_ID'));

  const gridCells = filledTextFields.map(({f,i}) => {
    let v = r.answers[i] || '';
    if (f.type && f.type.includes('DATE')) v = normDatePub(v);
    const isFull = (f.type && f.type.includes('PARAGRAPH')) || v.length > 28;
    return `<div class="pec-exp-cell${isFull ? ' full' : ''}" style="align-self:flex-start">
      <span class="pec-exp-lbl">${f.title}</span>
      <span class="pec-exp-val">${v}</span>
    </div>`;
  }).join('');

  const notFilledNote = emptyTextFields.length
    ? `<div class="pec-not-filled-note"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 9v4M12 17h.01M10.29 3.86 1.82 18a1.5 1.5 0 0 0 1.29 2.25h17.78A1.5 1.5 0 0 0 22.18 18L13.71 3.86a1.5 1.5 0 0 0-2.42 0Z"/></svg><span><b>Not filled:</b> ${emptyTextFields.map(({f}) => f.title).join(', ')}</span></div>`
    : '';

  const actionsHtml = canEdit ? `
    <div class="pec-exp-actions">
      <button class="pec-exp-btn-edit" onclick="event.stopPropagation();pubEditEntry(${r.row})">✏️ Edit</button>
      <button class="pec-exp-btn-del"  onclick="event.stopPropagation();pubDeleteEntry(${r.row})">🗑 Delete</button>
    </div>` : '';

  const ts = r.timestamp
    ? new Date(r.timestamp).toLocaleDateString('en-GB', { day:'2-digit', month:'short', year:'numeric' })
      + ' · ' + new Date(r.timestamp).toLocaleTimeString('en-GB', { hour:'2-digit', minute:'2-digit', hour12:true })
    : '';

  return `<div class="pec-id-card" id="pec-${r.row}" onclick="togglePecExpand(${r.row})">
    <div class="pec-compact">
      ${photoCompact}
      <div class="pec-compact-info">
        <div class="pec-compact-name">${compactName}</div>
        ${compactSub ? `<div class="pec-compact-sub">${compactSub}</div>` : ''}
      </div>
      <div class="pec-compact-right">
        ${ownChip}
        <span class="pec-chevron">▼</span>
      </div>
    </div>
    <div class="pec-expanded">
      <div class="pec-exp-hero">
        ${photoExpanded}
        <div class="pec-exp-name-block">
          <div class="pec-exp-name">${compactName}</div>
          <div class="pec-exp-role">${ts || 'Submitted'}</div>
          ${r.isOwn ? '<div class="pec-exp-badge">✓ Your Entry</div>' : ''}
        </div>
      </div>
      <div class="pec-exp-divider"></div>
      <div class="pec-exp-grid">${gridCells}</div>
      ${notFilledNote}
      ${actionsHtml}
    </div>
  </div>`;
}

function togglePecExpand(row) {
  // pick the card that is actually on screen
  const card = [...document.querySelectorAll('[id="pec-' + row + '"]')].find(c => c.offsetParent !== null) || document.getElementById('pec-' + row);
  if (!card) return;
  const isOpen = card.classList.contains('expanded');
  // Cards open/close independently so several can stay open side by side for comparison
  card.classList.toggle('expanded', !isOpen);
  if (!isOpen) setTimeout(() => card.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50);
  pecUpdateAllBtn();
}

// Expand / collapse every card currently on screen
function pecToggleAll() {
  const cards = [...document.querySelectorAll('#resp-cards .pec-id-card')];
  if (!cards.length) return;
  const allOpen = cards.every(c => c.classList.contains('expanded'));
  cards.forEach(c => c.classList.toggle('expanded', !allOpen));
  pecUpdateAllBtn();
}
function pecUpdateAllBtn() {
  const btn = document.getElementById('pec-expand-all');
  if (!btn) return;
  const cards = [...document.querySelectorAll('#resp-cards .pec-id-card')];
  const allOpen = cards.length > 0 && cards.every(c => c.classList.contains('expanded'));
  btn.style.display = cards.length ? '' : 'none';
  btn.textContent = allOpen ? 'Collapse all' : 'Expand all';
  btn.classList.toggle('active', allOpen);
}

function togglePecExpandDup(gi, row) {
  const card = document.getElementById('pec-dup-' + gi + '-' + row);
  if (!card) return;
  const isOpen = card.classList.contains('expanded');
  // Cards open/close independently so several can stay open side by side for comparison
  card.classList.toggle('expanded', !isOpen);
  if (!isOpen) setTimeout(() => card.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50);
  pecUpdateAllBtn();
}

function normDatePub(v) {
  if (!v) return '';
  // GAS/JS Date.toString(): "Sun Jun 20 1999 00:00:00 GMT+0530 (India Standard Time)"
  const gasMatch = v.match(/^[A-Za-z]{3}\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{4})/);
  if (gasMatch) {
    const months = {Jan:'01',Feb:'02',Mar:'03',Apr:'04',May:'05',Jun:'06',Jul:'07',Aug:'08',Sep:'09',Oct:'10',Nov:'11',Dec:'12'};
    const d = String(gasMatch[2]).padStart(2,'0'), m2 = months[gasMatch[1]]||'01', y = gasMatch[3];
    return `${d}/${m2}/${y}`;
  }
  // ISO: 2024-06-20 → 20/06/2024
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) { const [y,m,d]=v.split('-'); return `${d}/${m}/${y}`; }
  // Already formatted: 20/06/1999
  if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(v)) return v;
  // Timestamp number stored as string
  if (/^\d{10,13}$/.test(v)) { const dt=new Date(v.length===10?+v*1000:+v); return `${String(dt.getDate()).padStart(2,'0')}/${String(dt.getMonth()+1).padStart(2,'0')}/${dt.getFullYear()}`; }
  return v;
}

function togglePubCard(row) {
  // legacy - no longer needed but kept for any lingering calls
}

function togglePecMore(row, e) {
  if (e) e.stopPropagation();
  const more = document.getElementById('pec-more-' + row);
  const btn  = document.getElementById('pec-mbtn-' + row);
  if (!more) return;
  const open = more.style.display !== 'none';
  more.style.display = open ? 'none' : 'block';
  if (btn) btn.textContent = open ? '+ more' : '- less';
}

// ── Public form Edit ──────────────────────────────────
// Finds an entry by row. Manager mode also searches the Dups tab's groups,
// because a duplicate can be an older row that isn't in the loaded entries page.
function findPubRec(row) {
  const base = _pubManagerMode ? _pubMgrEntries : _pubEntries;
  let rec = base.find(r => r.row === row);
  if (!rec && _pubManagerMode && _pubDupInfo && _pubDupInfo.groups) {
    for (const g of _pubDupInfo.groups) {
      rec = g.find(r => r.row === row);
      if (rec) break;
    }
  }
  return rec;
}

async function pubEditEntry(row) {
  if (_pubLocked) { toast('This form is locked. Editing is disabled.', 'error'); return; }
  // Prevent stacking modals
  if (document.querySelector('.pub-edit-backdrop') || document.querySelector('.pub-confirm-backdrop')) return;
  const rec = findPubRec(row);
  if (!rec) return;
  if (!rec.isOwn && !_pubManagerMode) { toast('You can only edit your own entries.', 'error'); return; }

  // Get rename field index — this field should be readonly in edit
  const _editRfi = (window._pubFormDef && window._pubFormDef.def && window._pubFormDef.def.renameFieldIndex !== undefined)
    ? window._pubFormDef.def.renameFieldIndex : -1;

  // Build edit modal
  const bd = document.createElement('div');
  bd.className = 'pub-edit-backdrop';
  bd.innerHTML = `
    <div class="pub-edit-box" style="--form-acc:${_pubAccent}">
      <div class="pub-edit-title">Edit Entry</div>
      ${_pubFields.map((f, i) => {
        const ft       = (f.type || '').toUpperCase();
        const val      = String(rec.answers[i] ?? '');
        const choices  = f.choices || [];
        const isRename = (_editRfi >= 0 && i === _editRfi);  // this field renames uploaded files

        // FILE_UPLOAD
        if (ft.includes('FILE_UPLOAD')) {
          let fid = '';
          if (val.includes('/file/d/')) { const m = val.match(/\/d\/([a-zA-Z0-9_-]+)/); if(m) fid=m[1]; }
          else if (val.includes('id=')) { const m = val.match(/id=([a-zA-Z0-9_-]+)/); if(m) fid=m[1]; }
          const prevSrc = fid ? `https://drive.google.com/thumbnail?id=${fid}&sz=w150-h200` : val;
          const cropHint = f.cropEnabled
            ? `Will be cropped to ${f.cropWidthMm||35}×${f.cropHeightMm||45} mm`
            : 'Images only (JPG, PNG, WEBP)';
          return `<div class="pub-edit-field" id="pef-wrap-edit-${i}">
            <label class="pub-edit-label">${f.title}</label>
            ${val ? `<div id="pef-cur-${i}" style="margin-bottom:10px;display:flex;gap:10px;align-items:center">
              <img src="${prevSrc}" style="width:56px;height:72px;object-fit:cover;border-radius:7px;border:1px solid #e5e7eb" onerror="this.style.display='none'">
              <div style="font-size:.78em;color:#6b7280">Current photo<br><span style="color:#9ca3af;font-size:.9em">Upload below to replace</span></div>
            </div>` : ''}
            <div class="pub-upload-zone" id="pef-zone-${i}" style="border-color:#e5e7eb;background:#fafafa">
              <div class="uz-icon" style="font-size:1.4em">+</div>
              <div class="uz-label" style="color:#374151;font-size:.82em">${val ? 'Replace photo' : 'Choose photo'}</div>
              <div class="uz-hint" style="font-size:.72em;color:#9ca3af">${cropHint}</div>
              <input type="file" id="pef-${i}" accept="image/*" style="position:absolute;inset:0;opacity:0;cursor:pointer;width:100%;height:100%">
            </div>
            ${pubCameraAvailable() ? `<div class="pub-cam-row"><span>or</span><button type="button" class="pub-cam-btn" onclick="pubTakePhoto('pef-${i}')">${camIcon(16)} Take a photo with camera</button></div>` : ''}
            <div id="pef-preview-${i}"></div>
          </div>`;
        }

        // DROPDOWN / LIST — handles both flat and cascading dropdowns
        if (ft.includes('LIST') || ft === 'DROPDOWN') {
          if (isRename) return `<div class="pub-edit-field"><label class="pub-edit-label">${f.title} <span style="font-size:.75em;color:#f59e0b">(locked)</span></label><input type="text" class="pub-edit-input" id="pef-${i}" value="${val}" readonly style="opacity:.6;cursor:not-allowed"></div>`;

          // Cascading: resolve available choices from parent's stored value
          let resolvedChoices = choices;
          if (f.dependsOn && f.optionsMap && Object.keys(f.optionsMap).length) {
            // Find which field is the parent and get its stored answer
            const parentIdx = _pubFields.findIndex(pf => pf.id === f.dependsOn);
            const parentVal = parentIdx >= 0 ? String(rec.answers[parentIdx] ?? '') : '';
            resolvedChoices = parentVal ? (f.optionsMap[parentVal] || []) : [];
          }

          const optsHtml = resolvedChoices.map(ch =>
            `<div class="pub-custom-opt ${val===ch?'selected':''}" data-val="${ch}" onclick="pickCustomOptEdit(${i},'${ch.replace(/'/g,"\\'")}')"> ${ch}</div>`
          ).join('');
          const isDisabled = resolvedChoices.length === 0 && f.dependsOn;
          return `<div class="pub-edit-field">
            <label class="pub-edit-label">${f.title}</label>
            <div class="pub-custom-select">
              <div class="pef-select-trigger pub-custom-select-trigger ${val?'selected':''}" id="pef-trigger-${i}"
                onclick="${isDisabled ? '' : `openCustomSelectEdit(${i})`}"
                style="${isDisabled ? 'opacity:.45;pointer-events:none' : ''}">
                <span id="pef-label-${i}">${val || (isDisabled ? '— Select parent first —' : '— Select —')}</span>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="6 9 12 15 18 9"/></svg>
              </div>
              <div class="pub-custom-select-opts" id="pef-opts-${i}" style="display:none">
                ${optsHtml}
              </div>
              <input type="hidden" id="pef-${i}" value="${val}"
                data-depends-on="${f.dependsOn||''}"
                data-options-map="${f.dependsOn ? encodeURIComponent(JSON.stringify(f.optionsMap||{})) : ''}">
            </div>
          </div>`;
        }

        // RADIO / MULTIPLE CHOICE
        if (ft.includes('MULTIPLE_CHOICE') || ft === 'RADIO') {
          if (isRename) return `<div class="pub-edit-field"><label class="pub-edit-label">${f.title} <span style="font-size:.75em;color:#f59e0b">(locked)</span></label><input type="text" class="pub-edit-input" id="pef-${i}" value="${val}" readonly style="opacity:.6;cursor:not-allowed"></div>`;
          return `<div class="pub-edit-field">
            <label class="pub-edit-label">${f.title}</label>
            <div id="pef-${i}" style="display:flex;flex-direction:column;gap:7px;margin-top:4px">
              ${choices.map((ch, ci) => `
                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:.88em;color:#374151">
                  <input type="radio" name="pef-radio-${i}" value="${ch}" ${val === ch ? 'checked' : ''}
                    style="accent-color:var(--form-acc,#2563eb);width:16px;height:16px">
                  ${ch}
                </label>`).join('')}
            </div>
          </div>`;
        }

        // CHECKBOX (multi-select)
        if (ft.includes('CHECKBOX')) {
          const checked = val.split(',').map(v => v.trim());
          return `<div class="pub-edit-field">
            <label class="pub-edit-label">${f.title}</label>
            <div id="pef-${i}" style="display:flex;flex-direction:column;gap:7px;margin-top:4px">
              ${choices.map((ch, ci) => `
                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:.88em;color:#374151">
                  <input type="checkbox" data-pef-cb="${i}" value="${ch}" ${checked.includes(ch) ? 'checked' : ''}
                    style="accent-color:var(--form-acc,#2563eb);width:16px;height:16px">
                  ${ch}
                </label>`).join('')}
            </div>
          </div>`;
        }

        // DATE
        if (ft.includes('DATE')) {
          const dval = ddmmyyyyToISO(normDatePub(val));
          return `<div class="pub-edit-field">
            <label class="pub-edit-label">${f.title}</label>
            <input type="date" id="pef-${i}" class="pub-edit-input" value="${dval}">
          </div>`;
        }

        // PARAGRAPH
        if (ft.includes('PARAGRAPH')) {
          if (isRename) return `<div class="pub-edit-field"><label class="pub-edit-label">${f.title} <span style="font-size:.75em;color:#f59e0b">(locked)</span></label><input type="text" class="pub-edit-input" id="pef-${i}" value="${val}" readonly style="opacity:.6;cursor:not-allowed"></div>`;
          return `<div class="pub-edit-field">
            <label class="pub-edit-label">${f.title}</label>
            <textarea id="pef-${i}" class="pub-edit-input" style="min-height:80px;resize:vertical">${val}</textarea>
          </div>`;
        }

        // NUMBER / TEXT (default)
        const isNum = ft.includes('NUMBER');
        if (isRename) {
          return `<div class="pub-edit-field">
            <label class="pub-edit-label">${f.title}
              <span style="font-size:.75em;color:#f59e0b;font-weight:500;margin-left:6px">(used for file naming — locked)</span>
            </label>
            <input type="text" id="pef-${i}" class="pub-edit-input" value="${val}" readonly
              style="opacity:.6;cursor:not-allowed;background:#f9fafb">
          </div>`;
        }
        if (ft.includes('UNIQUE_ID')) {
          return `<div class="pub-edit-field"><label class="pub-edit-label">${f.title} <span style="font-size:.75em;color:#9ca3af">(allotted by admin)</span></label><input type="text" id="pef-${i}" class="pub-edit-input" value="${afEsc(val)}" disabled placeholder="Not allotted yet" style="opacity:.75;cursor:not-allowed;background:#f9fafb"></div>`;
        }
        return `<div class="pub-edit-field">
          <label class="pub-edit-label">${f.title}</label>
          <input type="text" id="pef-${i}" class="pub-edit-input" value="${val}"
            ${isNum ? `inputmode="tel" pattern="[0-9+\\-\\s]*" oninput="this.value=this.value.replace(/[^0-9+\\-\\s]/g,'')"` : ''}>
        </div>`;
      }).join('')}
      <div class="pub-edit-actions">
        <button class="form-submit-btn" style="width:auto;padding:12px 28px;margin-top:0" id="pef-save-btn"
          onclick="pubSaveEdit(${row})">Save Changes</button>
        <button style="padding:12px 20px;border-radius:10px;font-size:.86em;font-weight:600;background:#f3f4f6;color:#374151;border:none;cursor:pointer;font-family:Plus Jakarta Sans,sans-serif"
          onclick="this.closest('.pub-edit-backdrop').remove()">Cancel</button>
      </div>
      <div id="pef-err" style="font-size:.8em;color:#e11d48;margin-top:8px;text-align:center"></div>
    </div>`;
  document.body.appendChild(bd);
  bd.onclick = e => { if (e.target === bd) bd.remove(); };

  // Attach crop listeners for file fields inside this edit modal
  window._pefCroppedFiles = window._pefCroppedFiles || {};
  _pubFields.forEach((f, i) => {
    if (!f.type || !f.type.includes('FILE_UPLOAD')) return;
    const input = document.getElementById('pef-' + i);
    if (!input) return;
    input.addEventListener('change', () => {
      const file = input.files[0];
      input.value = '';
      if (!file) return;
      if (!file.type.startsWith('image/')) { toast('Please select an image file', 'error'); return; }
      const preview = document.getElementById('pef-preview-' + i);
      if (f.cropEnabled) {
        const wMm = +f.cropWidthMm || 35;
        const hMm = +f.cropHeightMm || 45;
        openCropModal(file, 'edit-' + i, (croppedFile) => {
          window._pefCroppedFiles['edit-' + i] = croppedFile;
          if (preview) showPefCropPreview(preview, croppedFile, i);
          // Update zone label
          const zone = document.getElementById('pef-zone-' + i);
          if (zone) zone.querySelector('.uz-label').textContent = 'Photo ready — tap to replace';
        }, wMm, hMm, !!f.cropFree);
      } else {
        // No crop — store directly
        window._pefCroppedFiles['edit-' + i] = file;
        if (preview) showPefCropPreview(preview, file, i);
      }
    });
  });
}

function showPefCropPreview(previewDiv, file, fieldIdx) {
  previewDiv.innerHTML = '';
  const card = document.createElement('div');
  card.className = 'pub-crop-preview';
  card.style.marginTop = '8px';
  const img = document.createElement('img');
  img.alt = 'New photo';
  const reader = new FileReader();
  reader.onload = e => img.src = e.target.result;
  reader.readAsDataURL(file);
  const info = document.createElement('div');
  info.className = 'pcp-info';
  info.innerHTML = `New photo ready<span>${Math.round(file.size/1024)} KB · ${file.name.replace(/_passport\.jpg$/,'.jpg')}</span>`;
  const reBtn = document.createElement('button');
  reBtn.className = 'pcp-recrop';
  reBtn.textContent = 'Change';
  reBtn.onclick = () => { const inp = document.getElementById('pef-' + fieldIdx); if(inp) inp.click(); };
  card.appendChild(img); card.appendChild(info); card.appendChild(reBtn);
  previewDiv.appendChild(card);
}

async function pubSaveEdit(row) {
  const pwd = _pubManagerMode ? (sessionStorage.getItem('fbp_mgr_' + _pubSlug) || '') : '';
  const newValues = {};
  const rec = findPubRec(row);

  // ── Duplicate check on edit ───────────────────────────
  if (_pubEntries && _pubEntries.length > 0) {
    // Build a temporary entries list excluding the row being edited
    const otherEntries = _pubEntries.filter(r => r.row !== row);
    if (otherEntries.length > 0) {
      // Collect current edit field values
      const compareIdxs = _pubFields
        .map((f,i) => ({f,i}))
        .filter(({f}) => !f.type.includes('FILE_UPLOAD') && !f.type.includes('CHECKBOX') && !f.type.includes('UNIQUE_ID'));
      const curVals = compareIdxs.map(({f,i}) => {
        const el = document.getElementById('pef-' + i);
        return pubNormForCompare(el ? el.value : '', f.type);
      });
      const dupMatches = otherEntries.filter(r =>
        compareIdxs.every(({f,i}, ci) =>
          pubNormForCompare(r.answers[i] || '', f.type) === curVals[ci]
        )
      );
      if (dupMatches.length > 0) {
        const action = await showPubDupModal(dupMatches, _pubFields);
        if (action === 'cancel') return;   // stay in the edit window
        if (action === 'edit') {
          // Close current edit and open the duplicate entry instead
          document.querySelector('.pub-edit-backdrop')?.remove();
          setTimeout(() => pubEditEntry(dupMatches[0].row), 300);
          return;
        }
        // 'submit' → fall through to save
      }
    }
  }

  showProgress('Saving changes…', 'Please wait');
  updateProgress(10, 'Preparing…');

for (let i = 0; i < _pubFields.length; i++) {
    const f   = _pubFields[i];
    const fid = f.id || String(i);  // field ID key for v3
    const el  = document.getElementById('pef-' + i);
    if (!el) { newValues[fid] = (rec?.answers[i]) || ''; continue; }

    if (f.type && f.type.includes('FILE_UPLOAD')) {
      const editKey = 'edit-' + i;
      const croppedEdit = window._pefCroppedFiles && window._pefCroppedFiles[editKey];
      if (croppedEdit) {
        updateProgress(20, 'Uploading photo…');
        try {
          // Rename value comes from existing entry (rename field is locked in edit)
          const url = await uploadFileFrontend(croppedEdit, _pubSlug, '', (pct, sub) => updateProgress(pct, sub));
          newValues[fid] = url;
          delete window._pefCroppedFiles[editKey];
          updateProgress(90, 'Photo uploaded OK');
        } catch(e) {
          hideProgress();
          document.getElementById('pef-err').textContent = 'Upload failed: ' + e.message;
          return;
        }
      } else {
        newValues[fid] = (rec?.answers[i]) || '';
      }
    } else if (f.type && (f.type.includes('MULTIPLE_CHOICE') || f.type === 'RADIO')) {
      const checked = document.querySelector(`input[name="pef-radio-${i}"]:checked`);
      newValues[fid] = checked ? checked.value : '';
    } else if (f.type && f.type.includes('CHECKBOX')) {
      const cbs = document.querySelectorAll(`input[data-pef-cb="${i}"]:checked`);
      newValues[fid] = Array.from(cbs).map(cb => cb.value).join(', ');
    } else if (f.type && f.type.includes('DATE')) {
      newValues[fid] = el ? normalizeDate(el.value.trim()) : '';
    } else {
      newValues[fid] = el ? (el.value || '') : '';
    }
  }

  updateProgress(95, 'Saving to server…');
  try {
    const saveBtn = document.getElementById('pef-save-btn');
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Saving…'; }

    const res = await apiPost({ action: 'updateRecord', slug: _pubSlug, row, values: newValues, password: pwd, deviceId: getDeviceId() });
    hideProgress();
    if (res.success) {
      document.querySelector('.pub-edit-backdrop')?.remove();
      toast('Entry updated!', 'success');
      // Reload from server so row numbers are fresh. Manager-mode edits must
      // refresh _pubMgrEntries (the dataset the manager view actually renders
      // from) — loadPubEntries() only refreshes _pubEntries, which is what
      // silently left manager edits invisible on screen even though the
      // save succeeded in the backend.
      if (_pubManagerMode) await mgrRefreshRow(row);
      else await syncMyEntries();
    } else {
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Save Changes'; }
      const errEl = document.getElementById('pef-err');
      if (errEl) errEl.textContent = res.error || 'Failed to save';
    }
  } catch(e) {
    hideProgress();
    const saveBtn = document.getElementById('pef-save-btn');
    if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Save Changes'; }
    const errEl = document.getElementById('pef-err');
    if (errEl) errEl.textContent = 'Error: ' + e.message;
  }
}

// ── Public form Delete ────────────────────────────────
function pubDeleteEntry(row) {
  if (_pubLocked) { toast('This form is locked. Deletion is disabled.', 'error'); return; }
  // Prevent stacking modals
  if (document.querySelector('.pub-edit-backdrop') || document.querySelector('.pub-confirm-backdrop')) return;
  const rec = findPubRec(row);
  if (!rec) return;
  if (!rec.isOwn && !_pubManagerMode) { toast('You can only delete your own entries.', 'error'); return; }
  const name = (rec && rec.answers[0]) || 'this entry';

  const bd = document.createElement('div');
  bd.className = 'pub-confirm-backdrop';
  bd.innerHTML = `
    <div class="pub-confirm-box">
      <div class="pub-confirm-icon">Del</div>
      <div class="pub-confirm-title">Delete Entry?</div>
      <div class="pub-confirm-msg">Delete "<strong>${name}</strong>"? This cannot be undone.</div>
      <div id="pdel-err" style="font-size:.8em;color:#e11d48;margin-bottom:10px"></div>
      <div class="pub-confirm-actions">
        <button onclick="pubConfirmDelete(${row})"
          style="flex:1;padding:12px;border-radius:10px;font-size:.86em;font-weight:700;background:#fee2e2;color:#e11d48;border:1px solid #fecaca;cursor:pointer;font-family:Plus Jakarta Sans,sans-serif">
          Delete
        </button>
        <button onclick="this.closest('.pub-confirm-backdrop').remove()"
          style="flex:1;padding:12px;border-radius:10px;font-size:.86em;font-weight:700;background:#f3f4f6;color:#374151;border:none;cursor:pointer;font-family:Plus Jakarta Sans,sans-serif">
          Cancel
        </button>
      </div>
    </div>`;
  document.body.appendChild(bd);
  bd.onclick = e => { if (e.target === bd) bd.remove(); };
}

// Re-fetch the manager's full entry list from scratch (offset 0). Used
// after a delete, since row numbers shift and local state goes stale.
async function refreshMgrEntries() {
  const pwd = sessionStorage.getItem('fbp_mgr_' + _pubSlug) || '';
  if (!pwd) return;
  try {
    const all = await fetchAllMgrEntries(pwd);
    if (all.ok) {
      mgrSetData(all);
      renderPubEntriesPanel();
      if (document.getElementById('pub-panel-dups')?.style.display !== 'none') renderPubDupsPanel();
    }
  } catch(e) {}
}

async function pubConfirmDelete(row) {
  const pwd = _pubManagerMode ? (sessionStorage.getItem('fbp_mgr_' + _pubSlug) || '') : '';
  const rec = findPubRec(row);

  // Prevent double-tap
  const delBtn = document.querySelector('.pub-confirm-box button');
  if (delBtn) { delBtn.disabled = true; delBtn.textContent = 'Deleting…'; }

  showProgress('Deleting entry…', 'Please wait');
  try {
    const res = await apiPost({ action: 'deleteRecord', slug: _pubSlug, row, password: pwd, deviceId: getDeviceId() });
    hideProgress();
    if (res.success) {
      document.querySelector('.pub-confirm-backdrop')?.remove();
      // Update local counters
      if (res.total !== undefined) _pubTotal = res.total; else _pubTotal = Math.max(0, _pubTotal - 1);
      if (rec && rec.isOwn) _pubOwnCount = Math.max(0, _pubOwnCount - 1);
      try {
        const rows = JSON.parse(localStorage.getItem('fbp_own_' + _pubSlug) || '[]').filter(r => r !== row);
        localStorage.setItem('fbp_own_' + _pubSlug, JSON.stringify(rows));
      } catch(e) {}
      updateCountBadges();
      toast('Entry deleted', 'success');
      // Row ids never change, so just drop the entry from the lists already on screen (no extra request)
      _pubEntries = _pubEntries.filter(r => r.row !== row);
      myeSave();
      renderMyEntries();
      if (_pubManagerMode) {
        _pubMgrEntries = _pubMgrEntries.filter(r => r.row !== row);
        _pubMgrOffset  = Math.max(0, _pubMgrOffset - 1);
        pubRefreshMgrDerived();
        renderPubEntriesPanel();
        if (document.getElementById('pub-panel-dups')?.style.display !== 'none') renderPubDupsPanel();
      }
    } else {
      if (delBtn) { delBtn.disabled = false; delBtn.textContent = 'Delete'; }
      const errEl = document.getElementById('pdel-err');
      if (errEl) errEl.textContent = res.error || 'Failed to delete';
    }
  } catch(e) {
    hideProgress();
    if (delBtn) { delBtn.disabled = false; delBtn.textContent = 'Delete'; }
    const errEl = document.getElementById('pdel-err');
    if (errEl) errEl.textContent = 'Error: ' + e.message;
  }
}

function renderPublicField(f, i) {
  const req   = f.required;
  const label = `<label class="form-label" for="pf-${i}">${f.title}${req ? '<span class="req">*</span>' : ''}</label>`;
  const type  = f.type || 'TEXT';

  if (type.includes('PARAGRAPH_TEXT')) {
    return `<div class="form-field" id="pf-wrap-${i}">${label}<textarea class="form-input form-textarea" id="pf-${i}" placeholder="Your answer…"></textarea></div>`;
  }
  if (type.includes('NUMBER')) {
    return `<div class="form-field" id="pf-wrap-${i}">
      ${label}
      <input class="form-input" id="pf-${i}" type="text"
        inputmode="tel" pattern="[0-9+\\-\\s]*"
        placeholder="Enter a number…"
        style="font-family:'JetBrains Mono',monospace;letter-spacing:.5px;font-size:.95em"
        oninput="this.value=this.value.replace(/[^0-9+\\-\\s]/g,'')">
    </div>`;
  }
  if (type.includes('DATE')) {
    return `<div class="form-field" id="pf-wrap-${i}">${label}<input class="form-input" id="pf-${i}" type="date"></div>`;
  }
  if (type.includes('LIST') || type.includes('MULTIPLE_CHOICE')) {
    const isCascading = !!(f.dependsOn && f.optionsMap && Object.keys(f.optionsMap).length);
    if (isCascading) {
      // Cascading: start empty + disabled; parent's pickCustomOpt will populate it
      return `<div class="form-field" id="pf-wrap-${i}">
        ${label}
        <div class="pub-custom-select">
          <div class="pub-custom-select-trigger pf-cascade-disabled" id="pf-trigger-${i}"
            onclick="openCustomSelect(${i})" style="opacity:.45;pointer-events:none">
            <span id="pf-label-${i}">— Select ${_pubFields.find(p=>p.id===f.dependsOn)?.title||'parent'} first —</span>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="6 9 12 15 18 9"/></svg>
          </div>
          <div class="pub-custom-select-opts" id="pf-opts-${i}" style="display:none"></div>
          <input type="hidden" id="pf-${i}" value=""
            data-depends-on="${f.dependsOn}"
            data-options-map="${encodeURIComponent(JSON.stringify(f.optionsMap))}">
        </div>
      </div>`;
    }
    const optsHtml = (f.choices||[]).map(c =>
      `<div class="pub-custom-opt" data-val="${c}" onclick="pickCustomOpt(${i},'${c.replace(/'/g,"\\'")}')"> ${c}</div>`
    ).join('');
    return `<div class="form-field" id="pf-wrap-${i}">
      ${label}
      <div class="pub-custom-select">
        <div class="pub-custom-select-trigger" id="pf-trigger-${i}" onclick="openCustomSelect(${i})">
          <span id="pf-label-${i}">— Select an option —</span>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="6 9 12 15 18 9"/></svg>
        </div>
        <div class="pub-custom-select-opts" id="pf-opts-${i}" style="display:none">
          ${optsHtml}
        </div>
        <input type="hidden" id="pf-${i}" value="">
      </div>
    </div>`;
  }
  if (type.includes('CHECKBOX')) {
    const items = (f.choices||[]).map((c, ci) =>
      `<label class="form-check-item"><input type="checkbox" id="pf-cb-${i}-${ci}" value="${c}"> ${c}</label>`
    ).join('');
    return `<div class="form-field" id="pf-wrap-${i}">${label}<div class="form-check-group" id="pf-${i}">${items}</div></div>`;
  }
  if (type.includes('UNIQUE_ID')) {
    return `<div class="form-field" id="pf-wrap-${i}"><label class="form-label" for="pf-${i}">${f.title}</label><input class="form-input form-input-auto" id="pf-${i}" type="text" disabled placeholder="Will be allotted later"></div>`;
  }
  if (type.includes('FILE_UPLOAD')) {
    const cropHint = f.cropEnabled
      ? `Will be cropped to ${f.cropWidthMm||35}×${f.cropHeightMm||45} mm`
      : 'Images only (JPG, PNG, WEBP)';
    return `<div class="form-field" id="pf-wrap-${i}">
      ${label}
      <div class="pub-upload-zone" id="pf-filewrap-${i}">
        <div class="uz-icon">+</div>
        <div class="uz-label">Click or tap to choose a photo</div>
        <div class="uz-hint">${cropHint}</div>
        <input type="file" id="pf-${i}" accept="image/*">
      </div>
      ${pubCameraAvailable() ? `<div class="pub-cam-row"><span>or</span><button type="button" class="pub-cam-btn" onclick="pubTakePhoto('pf-${i}')">${camIcon(18)} Take a photo with camera</button></div>` : ''}
      <div id="pf-preview-${i}"></div>
    </div>`;
  }
  return `<div class="form-field" id="pf-wrap-${i}">${label}<input class="form-input" id="pf-${i}" type="text" placeholder="Your answer…"></div>`;
}
// ── Custom dropdown for public form ──────────────────────
function openCustomSelect(idx) {
  // Close any other open dropdowns first
  document.querySelectorAll('.pub-custom-select-trigger.open').forEach(t => {
    if (t.id !== 'pf-trigger-' + idx) closeCustomSelect(parseInt(t.id.replace('pf-trigger-','')));
  });
  const trigger = document.getElementById('pf-trigger-' + idx);
  const opts    = document.getElementById('pf-opts-' + idx);
  if (!trigger || !opts) return;
  const isOpen = trigger.classList.contains('open');
  if (isOpen) { closeCustomSelect(idx); return; }
  trigger.classList.add('open');
  opts.style.display = 'block';
  pubDropdownSearchInit(opts);
  // Close on outside click
  setTimeout(() => {
    document.addEventListener('click', function handler(e) {
      if (!trigger.contains(e.target) && !opts.contains(e.target)) {
        closeCustomSelect(idx);
        document.removeEventListener('click', handler);
      }
    });
  }, 0);
}


// Search box inside long dropdowns (more than 8 options): type to filter, then tap an option
function pubDropdownSearchInit(opts) {
  const all = opts.querySelectorAll('.pub-custom-opt');
  if (all.length <= 8) return;
  let box = opts.querySelector('.pub-opt-search');
  if (!box) { // created fresh, also after a cascading dropdown repopulates its options
    box = document.createElement('div');
    box.className = 'pub-opt-search';
    box.innerHTML = '<input type="text" class="pub-opt-search-input" placeholder="Type to search…" autocomplete="off" autocapitalize="off" spellcheck="false">';
    opts.insertBefore(box, opts.firstChild);
    const inp = box.firstChild;
    inp.addEventListener('input', () => {
      const q = inp.value.trim().toLowerCase();
      let shown = 0;
      opts.querySelectorAll('.pub-custom-opt').forEach(o => {
        const hit = !q || o.textContent.toLowerCase().includes(q);
        o.style.display = hit ? '' : 'none';
        if (hit) shown++;
      });
      let none = opts.querySelector('.pub-opt-none');
      if (!shown && !none) { none = document.createElement('div'); none.className = 'pub-opt-none'; none.textContent = 'No match'; opts.appendChild(none); }
      if (shown && none) none.remove();
    });
  }
  const inp = box.firstChild;
  inp.value = '';
  opts.querySelectorAll('.pub-custom-opt').forEach(o => { o.style.display = ''; });
  opts.querySelector('.pub-opt-none')?.remove();
  setTimeout(() => inp.focus(), 0);
}

function closeCustomSelect(idx) {
  const trigger = document.getElementById('pf-trigger-' + idx);
  const opts    = document.getElementById('pf-opts-' + idx);
  if (trigger) trigger.classList.remove('open');
  if (opts)    opts.style.display = 'none';
}

function pickCustomOpt(idx, value) {
  const trigger  = document.getElementById('pf-trigger-' + idx);
  const hidden   = document.getElementById('pf-' + idx);
  const labelEl  = document.getElementById('pf-label-' + idx);
  const optsEl   = document.getElementById('pf-opts-' + idx);
  if (labelEl) { labelEl.textContent = value; }
  if (hidden)  { hidden.value = value; }
  if (trigger) { trigger.classList.add('selected'); }
  // Mark selected option
  optsEl?.querySelectorAll('.pub-custom-opt').forEach(o => {
    o.classList.toggle('selected', o.dataset.val === value);
  });
  closeCustomSelect(idx);
  setTimeout(pubSaveDraft, 0); // after cascade has run
  // Clear error state if any
  const wrap = document.getElementById('pf-wrap-' + idx);
  if (wrap) { wrap.classList.remove('form-field-error'); const m = wrap.querySelector('.form-field-error-msg'); if(m) m.remove(); }

  // ── Cascade: update any child dropdown that depends on this field ──
  const parentFieldId = _pubFields[idx] && _pubFields[idx].id;
  if (!parentFieldId) return;
  _pubFields.forEach((cf, ci) => {
    if (!cf.dependsOn || cf.dependsOn !== parentFieldId) return;
    const childHidden  = document.getElementById('pf-' + ci);
    const childTrigger = document.getElementById('pf-trigger-' + ci);
    const childLabel   = document.getElementById('pf-label-' + ci);
    const childOpts    = document.getElementById('pf-opts-' + ci);
    if (!childHidden || !childTrigger || !childOpts) return;

    // Decode optionsMap from the hidden input's data attribute
    let optionsMap = {};
    try { optionsMap = JSON.parse(decodeURIComponent(childHidden.dataset.optionsMap || '{}')); } catch(e) {}

    const childChoices = optionsMap[value] || [];

    // Reset child selection
    childHidden.value = '';
    if (childLabel) {
      const parentTitle = _pubFields[idx].title || 'parent';
      childLabel.textContent = childChoices.length
        ? '— Select an option —'
        : `No options for "${value}"`;
    }
    childTrigger.classList.remove('selected');

    // Repopulate options
    childOpts.innerHTML = childChoices.map(c =>
      `<div class="pub-custom-opt" data-val="${c}"
        onclick="pickCustomOpt(${ci},'${c.replace(/'/g,"\\'")}')"> ${c}</div>`
    ).join('');

    // Enable or disable based on whether there are options
    if (childChoices.length) {
      childTrigger.style.opacity = '';
      childTrigger.style.pointerEvents = '';
    } else {
      childTrigger.style.opacity = '0.45';
      childTrigger.style.pointerEvents = 'none';
    }

    // Clear child's own error state
    const childWrap = document.getElementById('pf-wrap-' + ci);
    if (childWrap) { childWrap.classList.remove('form-field-error'); const m = childWrap.querySelector('.form-field-error-msg'); if(m) m.remove(); }
  });
}

// Edit modal custom dropdown (pef- prefix)
function openCustomSelectEdit(idx) {
  document.querySelectorAll('.pef-select-trigger.open').forEach(t => {
    if (t.id !== 'pef-trigger-' + idx) closeCustomSelectEdit(parseInt(t.id.replace('pef-trigger-','')));
  });
  const trigger = document.getElementById('pef-trigger-' + idx);
  const opts    = document.getElementById('pef-opts-' + idx);
  if (!trigger || !opts) return;
  const isOpen = trigger.classList.contains('open');
  if (isOpen) { closeCustomSelectEdit(idx); return; }
  trigger.classList.add('open');
  opts.style.display = 'block';
  setTimeout(() => {
    document.addEventListener('click', function handler(e) {
      if (!trigger.contains(e.target) && !opts.contains(e.target)) {
        closeCustomSelectEdit(idx);
        document.removeEventListener('click', handler);
      }
    });
  }, 0);
}

function closeCustomSelectEdit(idx) {
  const trigger = document.getElementById('pef-trigger-' + idx);
  const opts    = document.getElementById('pef-opts-' + idx);
  if (trigger) trigger.classList.remove('open');
  if (opts)    opts.style.display = 'none';
}

function pickCustomOptEdit(idx, value) {
  const trigger = document.getElementById('pef-trigger-' + idx);
  const hidden  = document.getElementById('pef-' + idx);
  const labelEl = document.getElementById('pef-label-' + idx);
  const optsEl  = document.getElementById('pef-opts-' + idx);
  if (labelEl) labelEl.textContent = value;
  if (hidden)  hidden.value = value;
  if (trigger) trigger.classList.add('selected');
  optsEl?.querySelectorAll('.pub-custom-opt').forEach(o => {
    o.classList.toggle('selected', o.dataset.val === value);
  });
  closeCustomSelectEdit(idx);

  // Cascade: update any child dropdown in the edit modal that depends on this field
  const parentFieldId = _pubFields[idx] && _pubFields[idx].id;
  if (!parentFieldId) return;
  _pubFields.forEach((cf, ci) => {
    if (!cf.dependsOn || cf.dependsOn !== parentFieldId) return;
    const childHidden  = document.getElementById('pef-' + ci);
    const childTrigger = document.getElementById('pef-trigger-' + ci);
    const childLabel   = document.getElementById('pef-label-' + ci);
    const childOpts    = document.getElementById('pef-opts-' + ci);
    if (!childHidden || !childTrigger || !childOpts) return;

    let optionsMap = {};
    try { optionsMap = JSON.parse(decodeURIComponent(childHidden.dataset.optionsMap || '{}')); } catch(e) {}
    const childChoices = optionsMap[value] || [];

    // Reset child
    childHidden.value = '';
    childTrigger.classList.remove('selected');
    if (childLabel) childLabel.textContent = childChoices.length ? '— Select —' : `No options for "${value}"`;

    // Repopulate options
    childOpts.innerHTML = childChoices.map(c =>
      `<div class="pub-custom-opt" data-val="${c}" onclick="pickCustomOptEdit(${ci},'${c.replace(/'/g,"\\'")}')"> ${c}</div>`
    ).join('');

    // Enable or disable
    childTrigger.style.opacity       = childChoices.length ? '' : '0.45';
    childTrigger.style.pointerEvents = childChoices.length ? '' : 'none';
    childTrigger.onclick             = childChoices.length ? () => openCustomSelectEdit(ci) : null;
  });
}
function maskDate(input) {
  let v = input.value.replace(/\D/g, '').slice(0, 8);
  if (v.length > 4) v = v.replace(/(\d{2})(\d{2})(\d+)/, '$1/$2/$3');
  else if (v.length > 2) v = v.replace(/(\d{2})(\d+)/, '$1/$2');
  input.value = v;
}


// ── Draft autosave: keeps typed details if the browser reloads the page while the camera app is open ──
function pubSaveDraft() {
  try {
    if (!_pubSlug || !_pubFields.length) return;
    const d = {};
    _pubFields.forEach((f, i) => {
      const t = (f.type || '').toUpperCase();
      if (t.includes('FILE_UPLOAD')) return;
      if (t.includes('CHECKBOX')) {
        d[i] = (f.choices || []).filter((c, ci) => { const cb = document.getElementById('pf-cb-' + i + '-' + ci); return cb && cb.checked; });
      } else {
        const el = document.getElementById('pf-' + i);
        if (el) d[i] = el.value;
      }
    });
    sessionStorage.setItem('pf_draft_' + _pubSlug, JSON.stringify({ t: Date.now(), ids: _pubFields.map(f => f.id).join('|'), d }));
  } catch (e) {}
}
function pubRestoreDraft() {
  try {
    const raw = sessionStorage.getItem('pf_draft_' + _pubSlug);
    const camPending = sessionStorage.getItem('pf_cam_pending');
    sessionStorage.removeItem('pf_cam_pending');
    if (!raw) return;
    const o = JSON.parse(raw);
    // ignore drafts older than 30 min or from an edited form layout
    if (Date.now() - o.t > 30 * 60 * 1000 || o.ids !== _pubFields.map(f => f.id).join('|')) { sessionStorage.removeItem('pf_draft_' + _pubSlug); return; }
    const isList = f => /LIST|MULTIPLE_CHOICE/.test((f.type || '').toUpperCase());
    // parents first, then cascading children
    [false, true].forEach(child => {
      _pubFields.forEach((f, i) => {
        const v = o.d[i];
        if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) return;
        const t = (f.type || '').toUpperCase();
        if (t.includes('CHECKBOX')) {
          if (child) return;
          (f.choices || []).forEach((c, ci) => { const cb = document.getElementById('pf-cb-' + i + '-' + ci); if (cb) cb.checked = v.includes(c); });
        } else if (isList(f)) {
          if (!!f.dependsOn === child) pickCustomOpt(i, v);
        } else if (!child) {
          const el = document.getElementById('pf-' + i);
          if (el) el.value = v;
        }
      });
    });
    if (camPending) toast('Page reloaded while using the camera. Your details are restored — please take the photo again.', 'error');
  } catch (e) {}
}
document.addEventListener('input',  e => { if (e.target && /^pf-/.test(e.target.id || '')) pubSaveDraft(); });
document.addEventListener('change', e => { if (e.target && /^pf-cb-/.test(e.target.id || '')) pubSaveDraft(); });

// Map: field index -> cropped File (public form)
const croppedFiles = {};

function previewFile(input, i) {
  // Legacy: not used for public form (crop flow handles it), kept for compatibility
  const preview = document.getElementById('pf-preview-' + i);
  if (!preview) return;
  preview.innerHTML = '';
  const file = input.files[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) { toast('Please select an image file', 'error'); return; }
  openCropModal(file, i, (croppedFile) => {
    croppedFiles[i] = croppedFile;
    showCropPreview(preview, croppedFile, i);
  });
}

// ════════════════════════════════════════════════════════
// CAMERA — take a photo, then it goes through exactly the same crop → preview → upload
// flow as a photo chosen from the gallery (the captured picture is handed to the
// field's normal file input).
//  • Phones/tablets: opens the device camera app (front camera by default; can be switched there)
//  • Computers: in-page webcam window with a face guide
// ════════════════════════════════════════════════════════
function pubIsMobile() {
  const ua = navigator.userAgent || '';
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}
function pubCameraAvailable() {
  return pubIsMobile() || !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
}
function camIcon(sz) {
  return `<svg width="${sz || 18}" height="${sz || 18}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>`;
}
// Put a File into an <input type=file> and fire its normal "change" handler
function pubFeedFile(inputId, file) {
  const input = document.getElementById(inputId);
  if (!input || !file) return;
  try {
    const dt = new DataTransfer(); dt.items.add(file); input.files = dt.files;
  } catch (e) { toast('Could not use this photo — please choose it from your gallery instead', 'error'); return; }
  input.dispatchEvent(new Event('change', { bubbles: true }));
}
// Fallback: phone's own camera app (page may get reloaded by the browser while it is open)
function pubNativeCapture(inputId) {
  const c = document.createElement('input');
  c.type = 'file'; c.accept = 'image/*'; c.setAttribute('capture', 'environment'); c.style.display = 'none';
  c.addEventListener('change', () => { const f = c.files && c.files[0]; c.remove(); if (f) pubFeedFile(inputId, f); });
  document.body.appendChild(c);
  pubSaveDraft();
  try { sessionStorage.setItem('pf_cam_pending', '1'); } catch (e) {}
  window.addEventListener('focus', () => setTimeout(() => { try { sessionStorage.removeItem('pf_cam_pending'); } catch (e) {} }, 1500), { once: true });
  c.click();
}
function pubTakePhoto(inputId) {
  const hasLive = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  if (!hasLive) { if (pubIsMobile()) pubNativeCapture(inputId); else toast('Camera is not available in this browser — please choose a photo instead', 'error'); return; }
  // In-page camera: the page never leaves the browser, so nothing can be lost.
  // On phones, if the live camera cannot start (blocked / in-app browser), fall back to the camera app.
  openWebcamModal(file => pubFeedFile(inputId, file), pubIsMobile() ? () => pubNativeCapture(inputId) : null);
}
async function openWebcamModal(onFile, onFail) {
  if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) {
    toast('Camera is not available in this browser — please choose a photo instead', 'error'); return;
  }
  const bd = document.createElement('div');
  bd.className = 'cam-backdrop';
  bd.innerHTML = `
    <div class="cam-box">
      <div class="cam-head"><b>Take a photo</b><button type="button" class="cam-x" id="cam-close" aria-label="Close">&times;</button></div>
      <div class="cam-stage">
        <video id="cam-video" autoplay playsinline muted></video>
        <div class="cam-guide"></div>
        <div class="cam-msg" id="cam-msg">Starting camera…</div>
      </div>
      <div class="cam-tip">Face the camera in good light, plain background — keep your face inside the oval.</div>
      <div class="cam-actions">
        <button type="button" class="cam-btn" id="cam-switch" style="visibility:hidden">Switch camera</button>
        <button type="button" class="cam-shutter" id="cam-shot" disabled aria-label="Capture photo"></button>
        <button type="button" class="cam-btn" id="cam-cancel">Cancel</button>
      </div>
    </div>`;
  document.body.appendChild(bd);
  const video = bd.querySelector('#cam-video'), msg = bd.querySelector('#cam-msg'), shot = bd.querySelector('#cam-shot'), sw = bd.querySelector('#cam-switch');
  let stream = null, devices = [], devIdx = 0, mirrored = true, started = false;
  const stageEl = bd.querySelector('.cam-stage'), portrait = pubIsMobile();
  const stop = () => { if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; } };
  const close = () => { stop(); document.removeEventListener('keydown', onKey); bd.remove(); };
  const onKey = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  bd.querySelector('#cam-close').onclick = close;
  bd.querySelector('#cam-cancel').onclick = close;
  bd.onclick = e => { if (e.target === bd) close(); };

  async function start(deviceId) {
    stop(); shot.disabled = true; msg.style.display = 'flex'; msg.textContent = 'Starting camera…';
    try {
      const video_c = deviceId ? { deviceId: { exact: deviceId } } : { facingMode: portrait ? 'environment' : 'user' };
      stream = await navigator.mediaDevices.getUserMedia({ video: { ...video_c, ...(portrait ? { width: { ideal: 1440 }, height: { ideal: 1920 } } : { width: { ideal: 1920 }, height: { ideal: 1080 } }) }, audio: false });
      video.srcObject = stream;
      await video.play().catch(() => {});
      const st = stream.getVideoTracks()[0].getSettings();
      mirrored = st.facingMode ? st.facingMode !== 'environment' : (!deviceId && !portrait);
      video.classList.toggle('cam-mirror', mirrored);
      msg.style.display = 'none'; shot.disabled = false; started = true;
      try { devices = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput'); } catch (e) {}
      const k = devices.findIndex(d => d.deviceId === st.deviceId); if (k >= 0) devIdx = k;
      sw.style.visibility = devices.length > 1 ? 'visible' : 'hidden';
    } catch (err) {
      if (onFail && !started) {
        // phone: offer the camera app. A tap is needed (browsers block opening it without one).
        shot.disabled = true; msg.style.display = 'flex';
        msg.innerHTML = '<div style="text-align:center;padding:0 16px">Live camera could not start.<br><button type="button" id="cam-native" class="cam-btn" style="margin-top:12px">Use phone camera app</button></div>';
        msg.querySelector('#cam-native').onclick = () => { close(); onFail(); };
        return;
      }
      shot.disabled = true;
      const n = err && err.name;
      msg.style.display = 'flex';
      msg.textContent = (n === 'NotAllowedError' || n === 'SecurityError')
        ? 'Camera permission is blocked. Click the lock icon next to the web address, allow Camera, then try again — or choose a photo from your files.'
        : (n === 'NotFoundError' || n === 'OverconstrainedError')
          ? 'No camera was found on this device. Please choose a photo from your files instead.'
          : 'Could not start the camera. Please choose a photo from your files instead.';
    }
  }
  sw.onclick = () => { if (devices.length > 1) { devIdx = (devIdx + 1) % devices.length; start(devices[devIdx].deviceId); } };
  shot.onclick = () => {
    const w = video.videoWidth, h = video.videoHeight;
    if (!w || !h) return;
    // On phones, save exactly what is visible in the frame (cover-crop to the stage shape)
    let sx = 0, sy = 0, sw = w, sh = h;
    if (portrait && stageEl.clientWidth && stageEl.clientHeight) {
      const ar = stageEl.clientWidth / stageEl.clientHeight;
      if (w / h > ar) { sw = h * ar; sx = (w - sw) / 2; } else { sh = w / ar; sy = (h - sh) / 2; }
    }
    const cv = document.createElement('canvas'); cv.width = Math.round(sw); cv.height = Math.round(sh);
    cv.getContext('2d').drawImage(video, sx, sy, sw, sh, 0, 0, cv.width, cv.height);   // saved un-mirrored, like a normal photo
    cv.toBlob(blob => {
      if (!blob) { toast('Could not capture the photo — please try again', 'error'); return; }
      close();
      onFile(new File([blob], 'camera-' + Date.now() + '.jpg', { type: 'image/jpeg' }));
    }, 'image/jpeg', 0.92);
  };
  start();
}

function attachPublicFileHandlers() {
  if (!_pubFields) return;
  _pubFields.forEach((f, i) => {
    if (!f.type || !f.type.includes('FILE_UPLOAD')) return;
    const input = document.getElementById('pf-' + i);
    if (!input) return;
    input.addEventListener('change', () => {
      const file = input.files[0];
      input.value = ''; // allow same file re-selection
      if (!file) return;
      if (!file.type.startsWith('image/')) { toast('Please select an image file', 'error'); return; }
      const preview = document.getElementById('pf-preview-' + i);
      if (f.cropEnabled) {
        const wMm = +f.cropWidthMm  || 35;
        const hMm = +f.cropHeightMm || 45;
        openCropModal(file, i, (croppedFile) => {
          croppedFiles[i] = croppedFile;
          if (preview) showCropPreview(preview, croppedFile, i);
          const wrap = document.getElementById('pf-wrap-' + i);
          if (wrap) { wrap.classList.remove('form-field-error'); const msg = wrap.querySelector('.form-field-error-msg'); if (msg) msg.remove(); }
        }, wMm, hMm, !!f.cropFree);
      } else {
        // No crop — just show preview and store file
        croppedFiles[i] = file;
        if (preview) showCropPreview(preview, file, i);
        const wrap = document.getElementById('pf-wrap-' + i);
        if (wrap) { wrap.classList.remove('form-field-error'); const msg = wrap.querySelector('.form-field-error-msg'); if (msg) msg.remove(); }
      }
    });
  });
}

function showCropPreview(previewDiv, file, fieldIdx) {
  previewDiv.innerHTML = '';
  const card = document.createElement('div');
  card.className = 'pub-crop-preview';
  const img = document.createElement('img');
  img.alt = 'Preview';
  const reader = new FileReader();
  reader.onload = e => img.src = e.target.result;
  reader.readAsDataURL(file);
  const info = document.createElement('div');
  info.className = 'pcp-info';
  info.innerHTML = `OK Passport photo ready<span>${Math.round(file.size/1024)} KB · Cropped</span>`;
  const reBtn = document.createElement('button');
  reBtn.className = 'pcp-recrop';
  reBtn.textContent = 'Crop';
  reBtn.onclick = () => {
    const input = document.getElementById('pf-' + fieldIdx);
    if (input) input.click();
  };
  card.appendChild(img); card.appendChild(info); card.appendChild(reBtn);
  previewDiv.appendChild(card);
}

async function uploadFileFrontend(file, slug, renameValue, onProgress) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = async e => {
      try {
        if (onProgress) onProgress(30, 'Uploading to Drive…');
        const res = await apiPost({
          action: 'uploadFile',
          dataUrl: e.target.result,
          filename: file.name,
          slug,
          renameValue: renameValue || ''
        });
        if (onProgress) onProgress(90, 'Finalising…');
        if (res.success) resolve(res.url);
        else reject(new Error(res.error || 'Upload failed'));
      } catch (err) { reject(err); }
    };
    reader.onerror = () => reject(new Error('File read failed'));
    reader.readAsDataURL(file);
  });
}

// ── Verification card — shown after validation, before actual submit ──
// Reads current DOM values and shows a preview sheet.
// Returns a promise: true = user confirmed, false = user wants to edit.
function showVerifyCard(fields, slug) {
  return new Promise(resolve => {
    const theme   = (document.querySelector('.form-page') || {}).dataset?.theme || 'light';
    const formDef = window._pubFormDef;
    const orgName = (formDef && formDef.title) ? formDef.title : 'PrintoForms';
    const today   = new Date().toLocaleDateString('en-GB').split('/').reverse().join('-'); // YYYY-MM-DD

    // ── Collect values from DOM ──────────────────────────
    const hasPhotoField = fields.some(f => (f.type || '').toUpperCase().includes('FILE_UPLOAD'));
    let photoHtml  = hasPhotoField ? `<div class="vc-photo pec-no-photo"></div>` : '';
    let heroName   = '';
    let heroSet    = false;
    const cells    = [];

    fields.forEach((f, i) => {
      const ft  = (f.type || '').toUpperCase();
      if (ft.includes('UNIQUE_ID')) return;   // allotted later by the admin — nothing to review
      let display = '';
      let isPhoto = false;

      if (ft.includes('FILE_UPLOAD')) {
        isPhoto = true;
        const previewImg = document.querySelector('#pf-preview-' + i + ' img');
        if (previewImg && previewImg.src) {
          photoHtml = `<div class="vc-photo"><img src="${previewImg.src}" alt="photo"></div>`;
          display = ''; // photo shown in hero, skip from grid
        } else {
          const fileEl = document.getElementById('pf-' + i);
          display = (fileEl && fileEl.files && fileEl.files[0]) ? fileEl.files[0].name : '';
          isPhoto = false; // no actual preview, show filename in grid instead
        }
        if (isPhoto) return; // photo goes to hero, not grid

      } else if (ft.includes('CHECKBOX')) {
        const checked = [];
        (f.choices || []).forEach((c, ci) => {
          const cb = document.getElementById('pf-cb-' + i + '-' + ci);
          if (cb && cb.checked) checked.push(c);
        });
        display = checked.join(', ');

      } else {
        const el = document.getElementById('pf-' + i);
        display  = el ? (el.value || '').trim() : '';
        if (ft.includes('DATE') && display) {
          try {
            const [y,m,d] = display.split('-');
            if (y && m && d) display = d + '/' + m + '/' + y;
          } catch(e) {}
        }
      }

      // First non-empty text field becomes the hero name
      if (!heroSet && display && (ft.includes('TEXT') || ft === '') && !ft.includes('FILE')) {
        heroName = display;
        heroSet  = true;
        return; // hero name shown above, skip from grid
      }

      // Decide column span: long text (paragraph / address) → full width
      const isFull = ft.includes('PARAGRAPH') || (display && display.length > 28);
      cells.push({ label: f.title, val: display, full: isFull });
    });

    const gridHtml = cells.filter(c => c.val).map(c => `
      <div class="vc-cell${c.full ? ' full' : ''}">
        <span class="vc-lbl">${c.label}</span>
        <span class="vc-val">${c.val}</span>
      </div>`).join('');

    const vcNotFilled = cells.filter(c => !c.val);
    const notFilledNoteHtml = vcNotFilled.length
      ? `<div class="vc-not-filled-note"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 9v4M12 17h.01M10.29 3.86 1.82 18a1.5 1.5 0 0 0 1.29 2.25h17.78A1.5 1.5 0 0 0 22.18 18L13.71 3.86a1.5 1.5 0 0 0-2.42 0Z"/></svg><span><b>Not filled:</b> ${vcNotFilled.map(c => c.label).join(', ')}</span></div>`
      : '';

    // ── Build overlay ────────────────────────────────────
    const overlay = document.createElement('div');
    overlay.className = 'verify-overlay';
    overlay.innerHTML = `
      <div class="verify-card" role="dialog" aria-modal="true">

        <div class="vc-band">
          <div>
            <div class="vc-band-title">${orgName}</div>
            <div class="vc-band-sub">Review before submitting</div>
          </div>
          <div class="vc-band-logo">📋</div>
        </div>

        <div class="vc-scroll">
          <div class="vc-hero">
            ${photoHtml}
            <div class="vc-name-block">
              <div class="vc-name">${heroName || 'Review Your Details'}</div>
            </div>
          </div>

          <div class="vc-divider"></div>

          <div class="vc-grid">${gridHtml}</div>
          ${notFilledNoteHtml}

          <div class="vc-remind">
            <svg class="vc-remind-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/></svg>
            <div class="vc-remind-text">
              <div class="vc-remind-en">Please verify the details and submit</div>
              <div class="vc-remind-ml">വിവരങ്ങൾ കൃത്യമാണെന്ന് ഉറപ്പുവരുത്തി സബ്മിറ്റ് ചെയ്യുക</div>
              <div class="vc-remind-hint">✏️ Use the Edit button below if something needs to be changed</div>
            </div>
          </div>
        </div>

        <div class="vc-actions">
          <button class="vc-btn-edit" id="verify-edit-btn">✏️ Edit</button>
          <button class="vc-btn-submit" id="verify-submit-btn">
            Confirm &amp; Submit
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M5 12h14M12 5l7 7-7 7"/></svg>
          </button>
        </div>

      </div>`;

    document.body.appendChild(overlay);

    // Focus submit for accessibility
    setTimeout(() => overlay.querySelector('#verify-submit-btn')?.focus(), 120);

    function cleanup(result) {
      overlay.style.animation = 'fadeOut .15s ease forwards';
      setTimeout(() => { if (overlay.parentNode) overlay.remove(); resolve(result); }, 140);
    }

    overlay.querySelector('#verify-edit-btn').onclick   = () => cleanup(false);
    overlay.querySelector('#verify-submit-btn').onclick = () => cleanup(true);
    overlay.addEventListener('click', e => { if (e.target === overlay) cleanup(false); });
  });
}

async function submitPublicForm(slug) {
  const fields = _pubFields || [];
  const rfi    = (window._pubFormDef && window._pubFormDef.def) ? (window._pubFormDef.def.renameFieldIndex ?? -1) : -1;

  const submitBtn0 = document.querySelector('#pub-panel-form .form-submit-btn');
  if (submitBtn0 && submitBtn0.disabled) return; // prevent double-tap

  // Validate (synchronous — no delay)
  let valid = true;
  fields.forEach((f, i) => {
    const wrap = document.getElementById('pf-wrap-' + i);
    if (wrap) { wrap.classList.remove('form-field-error'); const msg = wrap.querySelector('.form-field-error-msg'); if (msg) msg.remove(); }
    if (!f.required) return;
    const el = document.getElementById('pf-' + i);
    let hasVal = false;
    if (el && el.tagName === 'SELECT') hasVal = el.value !== '';
    else if (el && el.tagName === 'DIV') hasVal = el.querySelector('input[type=checkbox]:checked') !== null;
    else if (el && el.type === 'file') hasVal = !!croppedFiles[i] || el.files.length > 0;
    else hasVal = el && el.value.trim() !== '';
    if (!hasVal) {
      valid = false;
      if (wrap) {
        wrap.classList.add('form-field-error');
        const msg = document.createElement('div');
        msg.className = 'form-field-error-msg';
        msg.textContent = 'This field is required';
        wrap.appendChild(msg);
      }
    }
  });

  if (!valid) {
    const firstErr = document.querySelector('.form-field-error');
    if (firstErr) firstErr.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }

  // ── Verification card — show entered details before committing ──
  const confirmed = await showVerifyCard(fields, slug);
  if (!confirmed) return; // user tapped Edit — back to form

  // Start spinner immediately — pause it if a duplicate warning appears
  if (submitBtn0) { submitBtn0.disabled = true; submitBtn0.innerHTML = '<span class="spin" style="border-top-color:currentColor;width:14px;height:14px;border-width:2px"></span> Checking…'; }
  showProgress('Checking for duplicates…', 'Comparing with existing entries');
  startProgressTicker(5, 25);

  // ── Duplicate detection ───────────────────────────────
  let dupHandled = false;
  {
    const dupMatches = await pubFindDuplicateMatches(fields);
    if (dupMatches.length > 0) {
      // Pause spinner to show warning
      hideProgress(); stopProgressTicker();
      if (submitBtn0) { submitBtn0.disabled = false; submitBtn0.innerHTML = 'Submit'; }

      const action = await showPubDupModal(dupMatches, fields);
      if (action === 'cancel') return;   // back to the form, nothing submitted (button already re-enabled)
      if (action === 'edit') {
        if (_pubManagerMode) pubSwitchTab('entries');
        setTimeout(() => pubEditEntry(dupMatches[0].row), 300);
        return;
      }
      dupHandled = true;
    }
  }

  // ── Resume / start spinner for actual submission ──────
  const submitBtn = submitBtn0;
  if (submitBtn) { submitBtn.disabled = true; submitBtn.innerHTML = '<span class="spin" style="border-top-color:currentColor;width:14px;height:14px;border-width:2px"></span> Submitting…'; }
  if (dupHandled) { showProgress('Verifying form…', 'Checking form is still open'); }
  else { showProgress('Verifying form…', 'Checking form is still open'); updateProgress(25, 'Checking form is still open'); }
  startProgressTicker(dupHandled ? 5 : 25, 30);

  // (No separate "is the form still open?" request: the server refuses a submit on a closed form anyway.)
  stopProgressTicker();
  updateProgress(30, 'Preparing upload…');
  showProgress('Uploading photo…', 'Preparing upload…');
  startProgressTicker(30, 92); // tick toward 92% while uploading / collecting

// Collect values as { fieldId: value } keyed object (v3 backend)
  const values = {};
  for (let i = 0; i < fields.length; i++) {
    const f  = fields[i];
    const fid = f.id;
    if (!fid) continue;
    const el = document.getElementById('pf-' + i);
    if (f.type && f.type.includes('FILE_UPLOAD')) {
      if (croppedFiles[i] || (el && el.files.length)) {
        try {
          const fileToUpload = croppedFiles[i] || el.files[0];
          const url = await uploadFileFrontend(fileToUpload, slug, '', () => {});
          values[fid] = url;
          delete croppedFiles[i];
        } catch (e) {
          hideProgress(); stopProgressTicker();
          toast('File upload failed: ' + e.message, 'error');
          if (submitBtn) { submitBtn.disabled = false; submitBtn.innerHTML = 'Submit'; }
          return;
        }
      } else {
        values[fid] = '';
      }
    } else if (f.type && f.type.includes('CHECKBOX')) {
      const checked = [];
      (f.choices||[]).forEach((c, ci) => {
        const cb = document.getElementById('pf-cb-' + i + '-' + ci);
        if (cb && cb.checked) checked.push(c);
      });
      values[fid] = checked.join(', ');
    } else if (f.type && f.type.includes('DATE')) {
      // The date picker's native value is ISO (YYYY-MM-DD); convert back to
      // this app's DD/MM/YYYY storage format so stored data stays unchanged.
      values[fid] = el ? normalizeDate(el.value.trim()) : '';
    } else if (f.type && f.type.includes('NUMBER')) {
      values[fid] = el ? String(el.value).trim() : '';
    } else {
      values[fid] = el ? el.value.trim() : '';
    }
  }

  stopProgressTicker();
  showProgress('Saving entry…', 'Writing to server…');
  updateProgress(95, 'Writing to server…');

  try {
    const res = await apiPost({ action: 'submitRecord', slug, values, deviceId: getDeviceId() });
    hideProgress();
    if (res.success) {
      // Track this row as owned by this device (fallback for legacy GAS)
      if (res.row) saveDeviceOwnedRow(slug, res.row);
      // Update local counters immediately
      if (res.total) _pubTotal = res.total; else _pubTotal++;
      // Keep the new entry on this device (and in the manager list if signed in) — no re-download
      const newRec = {
        row: res.row, timestamp: Date.now(), isOwn: true,
        answers: fields.map(f => (values[f.id] !== undefined && values[f.id] !== null) ? String(values[f.id]) : '')
      };
      _pubEntries.unshift(newRec);
      myeSave();
      renderMyEntries();
      if (_pubManagerMode) {
        if (!_pubMgrEntries.some(x => x.row === newRec.row)) { _pubMgrEntries.unshift({ ...newRec, isManagerEntry: true }); _pubMgrOffset++; }
        pubRefreshMgrDerived();
      }
      updateCountBadges();
      toast('Submitted successfully!', 'success');
      try { sessionStorage.removeItem('pf_draft_' + slug); } catch (e) {}
      // Reset form fields in place — no page navigation
      const _pins = pubPinned();
      fields.forEach((f, i) => {
        const el = document.getElementById('pf-' + i);
        if (!el) return;
        if (_pins.has(f.id)) return;   // pinned → keep the value for the next entry
        const ft = (f.type || '').toUpperCase();
        if (ft.includes('LIST') || ft.includes('MULTIPLE_CHOICE')) {
          // Custom dropdown reset — clear hidden input, label, and selected state
          el.value = '';
          const trigger = document.getElementById('pf-trigger-' + i);
          const labelEl = document.getElementById('pf-label-' + i);
          const optsEl  = document.getElementById('pf-opts-' + i);
          if (trigger) { trigger.classList.remove('selected', 'open'); }
          if (labelEl) { labelEl.textContent = '— Select an option —'; }
          if (optsEl)  { optsEl.querySelectorAll('.pub-custom-opt').forEach(o => o.classList.remove('selected')); optsEl.style.display = 'none'; }
        } else if (el.tagName === 'SELECT') {
          el.value = '';
        } else if (el.tagName === 'TEXTAREA') {
          el.value = '';
        } else if (el.type === 'file') {
          el.value = '';
          const prev = document.getElementById('pf-preview-' + i);
          if (prev) prev.innerHTML = '';
          // Reset upload zone label too
          const zone = document.getElementById('pf-filewrap-' + i);
          if (zone) { const lbl = zone.querySelector('.uz-label'); if (lbl) lbl.textContent = 'Click or tap to choose a photo'; }
        } else if (el.tagName === 'DIV') {
          el.querySelectorAll('input[type=checkbox]').forEach(cb => cb.checked = false);
        } else {
          el.value = '';
        }
      });
      if (submitBtn) { submitBtn.disabled = false; submitBtn.innerHTML = 'Submit'; }
      pubAfterSubmitFocus(fields);
    } else {
      toast(res.error || 'Submission failed', 'error');
      if (submitBtn) { submitBtn.disabled = false; submitBtn.innerHTML = 'Submit'; }
    }
  } catch (e) {
    hideProgress();
    toast('Error: ' + e.message, 'error');
    if (submitBtn) { submitBtn.disabled = false; submitBtn.innerHTML = 'Submit'; }
  }
}

// ── Public form duplicate helpers ─────────────────────
async function fetchPublicDuplicates() {
  try {
    const url = GAS_URL + '?data=' + encodeURIComponent(JSON.stringify({
      action: 'getPublicDuplicates', slug: _pubSlug, deviceId: getDeviceId()
    }));
    const res  = await fetch(url, { redirect: 'follow' });
    const data = await res.json();
    if (!data.success) return { groups: [], totalDups: 0 };

    // Map backend row numbers to actual entry objects.
    // Managers need the FULL dataset (not just whatever page of
    // _pubMgrEntries happens to be loaded already) so duplicate rows
    // outside the current page still resolve to real answer data
    // instead of falling back to a blank placeholder.
    const rowMap = {};
    if (_pubManagerMode) {
      const pwd = sessionStorage.getItem('fbp_mgr_' + _pubSlug) || '';
      _pubMgrEntries.forEach(r => { rowMap[r.row] = r; });
      // Only fetch the duplicate rows that aren't already loaded (older ones) —
      // primary-key lookup, so it doesn't read the whole table.
      const missing = [];
      data.groups.forEach(g => g.forEach(item => { if (!rowMap[item.row]) missing.push(item.row); }));
      if (missing.length) {
        try {
          const miss = await api({ action: 'getRecordsByRows', slug: _pubSlug, managerPassword: pwd, rows: missing, deviceId: getDeviceId() });
          if (miss.success) (miss.records || []).forEach(r => { rowMap[r.row] = r; });
        } catch(e) {}
      }
    } else {
      _pubEntries.forEach(r => { rowMap[r.row] = r; });
    }

    const groups = data.groups.map(g =>
      g.map(item => {
        const entry = rowMap[item.row] || { row: item.row, answers: [], isOwn: item.isOwn };
        // Manager view must NOT inherit the server's "not your device" flag —
        // that flag is what made every non-own duplicate render as a blurred "Private" card.
        return { ...entry, isOwn: (typeof entry.isOwn === 'boolean' && entry.answers && entry.answers.length) ? entry.isOwn : !!item.isOwn };
      })
    );
    return { groups, totalDups: data.totalDups };
  } catch(e) {
    console.warn('Duplicate check failed:', e);
    return { groups: [], totalDups: 0 };
  }
}

function pubComputeDups(fields, entries) {
  // Match admin logic exactly:
  // - Exclude LIST, MULTIPLE_CHOICE, CHECKBOX, FILE_UPLOAD
  // - Use only first 4 fields as key
  // - Compare ALL entries (own + non-own) so cross-device dups are visible
  const keyIdxs = dupFieldIdx(fields);
  if (!keyIdxs.length) return { groups:[], totalDups:0 };
  const map = {};
  entries.forEach(r => {
    if (!r.isOwn && !r.isManagerEntry) return; // non-own entries have blank text fields — can't compare (manager entries are full)
    const k = keyIdxs.map(i => pubNormForCompare(r.answers[i]||'', (fields[i]||{}).type||'')).join('|');
    if (!k.replace(/\|/g,'')) return;
    if (!map[k]) map[k] = [];
    map[k].push(r);
  });
  const groups = Object.values(map).filter(g => g.length > 1);
  return { groups, totalDups: groups.reduce((s,g)=>s+g.length,0) };
}

const PUB_DUP_COLORS = [
  {bg:'#fff3f3',border:'#fca5a5',dot:'#ef4444'},
  {bg:'#fffbeb',border:'#fcd34d',dot:'#f59e0b'},
  {bg:'#f0fdf4',border:'#86efac',dot:'#22c55e'},
  {bg:'#eff6ff',border:'#93c5fd',dot:'#3b82f6'},
  {bg:'#faf5ff',border:'#c4b5fd',dot:'#8b5cf6'},
  {bg:'#fff1f2',border:'#fda4af',dot:'#f43f5e'},
];

function renderPubDupsPanel() {
  const panel = document.getElementById('pub-panel-dups');
  if (!panel) return;
  const dupInfo = _pubDupInfo;
  const photoIdx = _pubFields.findIndex(f => f.type && f.type.includes('FILE_UPLOAD'));
  const textFields = _pubFields.map((f,i)=>({f,i})).filter(({f})=>!f.type.includes('FILE_UPLOAD'));

  if (!dupInfo.groups.length) {
    panel.innerHTML = `<div style="text-align:center;padding:48px 20px">
      <div style="font-size:2.4em;margin-bottom:12px">OK</div>
      <div style="font-weight:700;color:#111827;margin-bottom:6px">No duplicates found</div>
      <div style="font-size:.85em;color:#9ca3af">All entries have unique data</div>
    </div>`;
    return;
  }

  const groupsHtml = dupInfo.groups.map((group, gi) => {
    const col = PUB_DUP_COLORS[gi % PUB_DUP_COLORS.length];
    const _dupPublicMode = !!(window._pubFormDef && window._pubFormDef.def && window._pubFormDef.def.publicMode);
    const cardsHtml = group.map(r => {
        if (!r.isOwn && !_dupPublicMode && !_pubManagerMode) {
          return `<div class="pec-row pec-row-blurred" style="margin-bottom:8px">
            <div class="pec-blur-photo"></div>
            <div class="pec-blur-content">
              <div class="pec-blur-line" style="width:68%"></div>
              <div class="pec-blur-line" style="width:45%"></div>
            </div>
            <div class="pec-blur-badge">
              <span class="pec-blur-text">Private</span>
            </div>
          </div>`;
        }
        // Re-use buildPubEntryCardHTML for consistent ID card style
        // Give dup cards a unique id prefix to avoid clashing with entries panel
        const fakeRow = { ...r, row: 'dup_' + gi + '_' + r.row };
        return buildPubEntryCardHTML({ ...r }).replace(`id="pec-${r.row}"`, `id="pec-dup-${gi}-${r.row}"`).replace(`onclick="togglePecExpand(${r.row})"`, `onclick="togglePecExpandDup(${gi},${r.row})"`);
      }).join('');

    return `<div style="background:${col.bg};border:1.5px solid ${col.border};border-radius:14px;padding:16px;margin-bottom:16px">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px">
        <div style="width:10px;height:10px;border-radius:50%;background:${col.dot};flex-shrink:0"></div>
        <div style="font-size:.72em;font-weight:700;color:${col.dot};text-transform:uppercase;letter-spacing:.6px">Group ${gi+1} — ${group.length} entries</div>
      </div>
      ${cardsHtml}
    </div>`;
  }).join('');

  panel.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;flex-wrap:wrap;gap:8px">
      <div style="font-size:.9em;font-weight:700;color:#374151">${dupInfo.groups.length} duplicate group${dupInfo.groups.length>1?'s':''} · ${dupInfo.totalDups} entries</div>
      <button onclick="_pubDupsLoaded=false;loadPubDups()" style="padding:7px 14px;border-radius:8px;font-size:.78em;font-weight:600;border:1px solid #e5e7eb;background:#fff;color:#6b7280;cursor:pointer;font-family:Plus Jakarta Sans,sans-serif">Refresh</button>
    </div>
    ${groupsHtml}`;
}

function pubNormForCompare(val, fieldType) {
  // Normalise to lowercase stripped string; dates normalised to DD/MM/YYYY
  if (!val) return '';
  const v = String(val).trim().replace(/\s+/g,' ').toLowerCase();
  if (fieldType && fieldType.includes('DATE')) {
    // ISO 1999-06-20 → 20/06/1999
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) { const [y,m,d]=v.split('-'); return `${d}/${m}/${y}`; }
    // GAS date string
    const gm = v.match(/^[a-z]{3}\s+([a-z]{3})\s+(\d{1,2})\s+(\d{4})/);
    if (gm) { const mon={jan:'01',feb:'02',mar:'03',apr:'04',may:'05',jun:'06',jul:'07',aug:'08',sep:'09',oct:'10',nov:'11',dec:'12'}; return `${String(gm[2]).padStart(2,'0')}/${mon[gm[1]]||'01'}/${gm[3]}`; }
    return v; // already DD/MM/YYYY
  }
  return v;
}

async function pubFindDuplicateMatches(fields) {
  // Match admin logic: exclude choice/file fields, first 4 only
  const compareIdxs = dupFieldIdx(fields).map(i => ({ f: fields[i], i }));

  if (!compareIdxs.length) return [];

  const curVals = compareIdxs.map(({f,i}) => {
    const el = document.getElementById('pf-' + i);
    return pubNormForCompare(el ? el.value : '', f.type);
  });

  // Own-device matches (instant, local)
  const ownMatches = _pubEntries.filter(r => {
    if (!r.isOwn) return false;   // other devices' rows (public mode) come from the server check below as "not yours"
    return compareIdxs.every(({f,i}, ci) => {
      const stored = pubNormForCompare(r.answers[i] || '', f.type);
      return stored === curVals[ci];
    });
  });

  // Cross-device matches (server-side, full details for this one-time check)
  let otherMatches = [];
  try {
    const valuesObj = {};
    fields.forEach((f,i) => {
      const el = document.getElementById('pf-' + i);
      if (el) valuesObj[f.id] = el.value;
    });
    const url = GAS_URL + '?data=' + encodeURIComponent(JSON.stringify({
      action: 'checkSubmitDuplicate', slug: _pubSlug, values: valuesObj
    }));
    const res  = await fetch(url, { redirect: 'follow' });
    const data = await res.json();
    if (data.success && data.matches) {
      const ownRows = new Set(ownMatches.map(m => m.row));
      otherMatches = data.matches
        .filter(m => !ownRows.has(m.row))
        .map(m => ({ ...m, isOwn: false }));
    }
  } catch(e) { console.warn('Duplicate check failed:', e); }

  return [...ownMatches, ...otherMatches];
}

function showPubDupModal(matches, fields) {
  return new Promise(resolve => {
    const photoIdx = fields.findIndex(f => f.type && f.type.includes('FILE_UPLOAD'));
    const textFields = fields.map((f,i)=>({f,i})).filter(({f})=>!f.type.includes('FILE_UPLOAD') && !f.type.includes('UNIQUE_ID'));

    // Build card HTML for each matching existing entry
    const cardsHtml = matches.map(r => {
      let thumbHtml = '';
      if (photoIdx >= 0 && r.answers[photoIdx]) {
        const raw = r.answers[photoIdx];
        let fid = '';
        if (raw.includes('/file/d/')) { const m=raw.match(/\/d\/([a-zA-Z0-9_-]+)/); if(m) fid=m[1]; }
        else if (raw.includes('id=')) { const m=raw.match(/id=([a-zA-Z0-9_-]+)/); if(m) fid=m[1]; }
        const src = fid ? `https://drive.google.com/thumbnail?id=${fid}&sz=w90-h115` : raw;
        thumbHtml = `<img src="${src}" onerror="this.style.display='none'" alt="" style="width:72px;height:90px;object-fit:cover;border-radius:8px;display:block">`;
      }
      const fieldsHtml = textFields.slice(0,3).map(({f,i})=>{
        let v = r.answers[i] || '—';
        if (f.type.includes('DATE')) v = normDatePub(v);
        return `<div style="margin-bottom:6px"><div style="font-size:.68em;font-weight:700;color:var(--form-acc,#2563eb);text-transform:uppercase;letter-spacing:.4px">${f.title}</div><div style="font-size:.84em;color:#1a1a1a;font-weight:500">${v}</div></div>`;
      }).join('');
      return `<div style="display:flex;gap:12px;background:#fff8ed;border:1.5px solid #fde68a;border-radius:12px;padding:14px;margin-bottom:10px">
        ${thumbHtml ? `<div style="flex-shrink:0">${thumbHtml}</div>` : ''}
        <div style="flex:1;min-width:0">${fieldsHtml}</div>
      </div>`;
    }).join('');

    const bd = document.createElement('div');
    bd.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);backdrop-filter:blur(6px);z-index:9500;display:flex;align-items:center;justify-content:center;padding:16px;animation:fadeIn .2s ease';
    bd.innerHTML = `
      <div style="width:100%;max-width:480px;background:#fff;border-radius:20px;padding:28px;box-shadow:0 24px 64px rgba(0,0,0,.25);animation:fadeUp .3s cubic-bezier(.34,1.56,.64,1) both;max-height:85vh;overflow-y:auto">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:6px">
          <span style="font-size:1.5em">[!]</span>
          <div style="font-size:1.05em;font-weight:800;color:#1a1a1a">Possible Duplicate Found</div>
        </div>
        <div style="font-size:.83em;color:#6b7280;margin-bottom:20px">${matches.length === 1 ? 'An entry' : matches.length + ' entries'} with the same details already exist${matches.length === 1 ? 's' : ''}. Please review before submitting.</div>
        ${matches.some(m=>!m.isOwn) ? `<div style="font-size:.76em;color:#92400e;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:8px 10px;margin-bottom:14px">Note: some matches were submitted by other devices and can only be edited by an admin.</div>` : ''}
        <div style="margin-bottom:20px">${cardsHtml}</div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:flex-end">
          <button id="pub-dup-cancel" style="padding:11px 20px;border-radius:10px;font-size:.88em;font-weight:700;border:none;background:transparent;color:#6b7280;cursor:pointer;font-family:Plus Jakarta Sans,sans-serif;margin-right:auto">
            Cancel
          </button>
          ${matches.some(m=>m.isOwn) ? `<button id="pub-dup-edit" style="padding:11px 20px;border-radius:10px;font-size:.88em;font-weight:700;border:1.5px solid #e5e7eb;background:#fff;color:#374151;cursor:pointer;font-family:Plus Jakarta Sans,sans-serif">
            Edit Existing
          </button>` : ''}
          <button id="pub-dup-proceed" style="padding:11px 20px;border-radius:10px;font-size:.88em;font-weight:700;border:none;background:var(--form-acc,#2563eb);color:#fff;cursor:pointer;font-family:Plus Jakarta Sans,sans-serif">
            Submit Anyway →
          </button>
        </div>
      </div>`;
    document.body.appendChild(bd);

    const editBtn = bd.querySelector('#pub-dup-edit');
    if (editBtn) editBtn.onclick = () => { bd.remove(); resolve('edit'); };
    bd.querySelector('#pub-dup-proceed').onclick = () => { bd.remove(); resolve('submit'); };
    bd.querySelector('#pub-dup-cancel').onclick  = () => { bd.remove(); resolve('cancel'); };
    bd.onclick = e => { if (e.target === bd) { bd.remove(); resolve('cancel'); } };   // outside click = Cancel, never opens/changes anything
  });
}

// ── Mobile sidebar ────────────────────────────────────
function toggleMobileSidebar() {
  const sidebar  = document.getElementById('a-sidebar');
  const overlay  = document.getElementById('sidebar-overlay');
  if (!sidebar) return;
  const isOpen = sidebar.classList.contains('open');
  sidebar.classList.toggle('open', !isOpen);
  if (overlay) overlay.classList.toggle('active', !isOpen);
}
function closeMobileSidebar() {
  const sidebar = document.getElementById('a-sidebar');
  const overlay = document.getElementById('sidebar-overlay');
  if (sidebar) sidebar.classList.remove('open');
  if (overlay) overlay.classList.remove('active');
}

// ── Theme Management ──────────────────────────────────
function toggleAdminTheme() {
  const wrap = document.querySelector('.admin-wrap');
  if (!wrap) return;
  const isDark = wrap.getAttribute('data-theme') !== 'light';
  const newTheme = isDark ? 'light' : 'dark';
  wrap.setAttribute('data-theme', newTheme);
  localStorage.setItem('fbp_admin_theme', newTheme);
  updateAdminThemeBtn(newTheme);
}
function updateAdminThemeBtn(theme) {
  const icon  = document.getElementById('admin-theme-icon');
  const iconS = document.getElementById('admin-theme-icon-side');
  const label = document.getElementById('admin-theme-label');
  if (icon)  icon.textContent  = theme === 'light' ? 'Dark Mode' : 'Light Mode';
  if (iconS) iconS.innerHTML  = theme === 'light' ? '&#9790;' : '&#9788;';
  if (label) label.textContent = theme === 'light' ? 'Dark Mode' : 'Light Mode';
}
function applyAdminTheme() {
  const saved = localStorage.getItem('fbp_admin_theme') || 'dark';
  const wrap  = document.querySelector('.admin-wrap');
  if (wrap) wrap.setAttribute('data-theme', saved);
  updateAdminThemeBtn(saved);
}

function togglePubTheme() {
  const page = document.getElementById('pub-form-page');
  if (!page) return;
  const isDark = page.getAttribute('data-theme') === 'dark';
  const newTheme = isDark ? 'light' : 'dark';
  page.setAttribute('data-theme', newTheme);
  localStorage.setItem('fbp_pub_theme', newTheme);
  updatePubThemeBtn(newTheme);
}
function updatePubThemeBtn(theme) {
  const btn = document.getElementById('pub-theme-btn');
  if (btn) { btn.textContent = theme === 'dark' ? 'Light Mode' : 'Dark Mode'; }
}
function applyPubTheme() {
  const saved = localStorage.getItem('fbp_pub_theme') || 'light';
  const page  = document.getElementById('pub-form-page');
  if (page) { page.setAttribute('data-theme', saved); updatePubThemeBtn(saved); }
}

// Init
route();

// ─── Passport photo crop modal ───
// ════════════════════════════════════════════════════
//  PASSPORT PHOTO CROP SYSTEM
// ════════════════════════════════════════════════════
const PASSPORT_RATIO = 35 / 45;   // default 3.5cm × 4.5cm
const CROP_OUT_W     = 413;       // ~300dpi
const CROP_OUT_H     = 531;

let crop = {
  displayW:0, displayH:0, baseW:0, baseH:0, scaleX:1, scaleY:1,
  box:{x:0,y:0,w:100,h:128},
  drag:null, pinch:null, onComplete:null, fieldIdx:null, originalFile:null,
  ratio: 35/45, outW: 413, outH: 531, free: false,
  zoom: 1, panX: 0, panY: 0
};

function toggleCropFree(isFree) {
  crop.free = isFree;
  document.querySelectorAll('.crop-handle[data-h="n"],.crop-handle[data-h="s"],.crop-handle[data-h="e"],.crop-handle[data-h="w"]').forEach(h => {
    h.style.display = isFree ? '' : 'none';
  });
}

// ── Zoom / Pan helpers ──
function applyImageTransform() {
  const img = document.getElementById('cropImage');
  if (!img) return;
  // transform-origin is top-left (0 0)
  img.style.transformOrigin = '0 0';
  img.style.transform = `translate(${crop.panX}px,${crop.panY}px) scale(${crop.zoom})`;
}

function clampPan(px, py) {
  // Image rendered size after zoom
  const iW = crop.baseW * crop.zoom;
  const iH = crop.baseH * crop.zoom;
  const cW = crop.displayW;
  const cH = crop.displayH;
  // Don't let image move past edges (allow negative pan up to image overhang)
  const minX = Math.min(0, cW - iW);
  const minY = Math.min(0, cH - iH);
  return {
    px: Math.max(minX, Math.min(0, px)),
    py: Math.max(minY, Math.min(0, py))
  };
}

function updateZoomSlider() {
  const sl = document.getElementById('cropZoomSlider');
  if (sl) sl.value = (crop.zoom * 100).toFixed(0);
  const lb = document.getElementById('cropZoomLabel');
  if (lb) lb.textContent = Math.round(crop.zoom * 100) + '%';
}

function setCropZoom(newZoom, pivotX, pivotY) {
  // pivotX/Y: point in container coords to zoom toward (default center)
  const cW = crop.displayW, cH = crop.displayH;
  pivotX = pivotX ?? cW / 2;
  pivotY = pivotY ?? cH / 2;
  // Current image coords at pivot
  const imgX = (pivotX - crop.panX) / crop.zoom;
  const imgY = (pivotY - crop.panY) / crop.zoom;
  newZoom = Math.max(1, Math.min(4, newZoom));
  crop.zoom = newZoom;
  // Reposition so pivot stays fixed
  let px = pivotX - imgX * newZoom;
  let py = pivotY - imgY * newZoom;
  const clamped = clampPan(px, py);
  crop.panX = clamped.px;
  crop.panY = clamped.py;
  applyImageTransform();
  updateZoomSlider();
}

function openCropModal(file, fieldIdx, onComplete, widthMm, heightMm, freeMode) {
  const wMm = widthMm  || 35;
  const hMm = heightMm || 45;
  crop.ratio = wMm / hMm;
  crop.outW  = Math.round(wMm * 11.811);  // 300dpi: 1mm = 11.811px
  crop.outH  = Math.round(hMm * 11.811);
  crop.fieldIdx = fieldIdx;
  crop.onComplete = onComplete;
  crop.originalFile = file;
  // Apply free mode from field setting
  crop.free = !!freeMode;
  // Update modal labels
  const titleEl = document.getElementById('cropModalTitle');
  const badgeEl = document.getElementById('cropBadgeLabel');
  if (titleEl) titleEl.textContent = freeMode ? 'Free Crop' : `Crop Photo`;
  if (badgeEl) badgeEl.textContent = freeMode ? 'Free crop — any size' : `${wMm}×${hMm} mm`;
  // Show/hide crop guide
  const guideWrap = document.getElementById('cropGuideWrap');
  if (guideWrap) guideWrap.style.display = 'block';
  // Show/hide edge handles based on free mode
  document.querySelectorAll('.crop-handle[data-h="n"],.crop-handle[data-h="s"],.crop-handle[data-h="e"],.crop-handle[data-h="w"]').forEach(h => {
    h.style.display = freeMode ? '' : 'none';
  });
  const reader = new FileReader();
  reader.onload = e => {
    const img = document.getElementById('cropImage');
    img.onload = () => initCropLayout(img);
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
  document.getElementById('cropModal').classList.add('active');
  // Show the pinch guide overlay
  const guide = document.getElementById('cropPinchGuide');
  if (guide) {
    guide.classList.remove('crop-guide-hidden');
    guide.style.display = 'flex';
  }

  // Auto‑hide after 4.5 seconds
  clearTimeout(window._cropGuideTimer);
  window._cropGuideTimer = setTimeout(() => {
    if (guide) guide.classList.add('crop-guide-hidden');
  }, 8000);

  // Also hide on first user interaction with zoom controls
  function hideGuideOnInteraction() {
    if (guide) guide.classList.add('crop-guide-hidden');
    // Remove listeners after first interaction
    const sl = document.getElementById('cropZoomSlider');
    if (sl) sl.removeEventListener('input', hideGuideOnInteraction);
    window.removeEventListener('wheel', hideGuideOnInteraction);
    document.removeEventListener('touchstart', hideGuideOnInteraction, {passive: true});
  }
  const sl = document.getElementById('cropZoomSlider');
  if (sl) sl.addEventListener('input', hideGuideOnInteraction);
  window.addEventListener('wheel', hideGuideOnInteraction);
  document.addEventListener('touchstart', hideGuideOnInteraction, {passive: true});
}  // ← closes openCropModal

function initCropLayout(img) {
  const container = document.getElementById('cropContainer');
  const maxW = Math.min(window.innerWidth - 64, 576);
  const maxH = Math.min(window.innerHeight * 0.48, 380);
  const imgRatio = img.naturalWidth / img.naturalHeight;
  let dW, dH;
  if (imgRatio > maxW / maxH) { dW = maxW; dH = maxW / imgRatio; }
  else { dH = maxH; dW = maxH * imgRatio; }
  // Set base display size (at zoom=1)
  crop.baseW = dW; crop.baseH = dH;
  crop.displayW = dW; crop.displayH = dH;
  crop.scaleX = img.naturalWidth / dW;
  crop.scaleY = img.naturalHeight / dH;
  // Reset zoom/pan
  crop.zoom = 1; crop.panX = 0; crop.panY = 0;
  // Size image and container
  img.style.width = dW + 'px'; img.style.height = dH + 'px';
  img.style.position = 'absolute'; img.style.top = '0'; img.style.left = '0';
  container.style.width = dW + 'px'; container.style.height = dH + 'px';
  applyImageTransform();
  updateZoomSlider();
  // Initial crop box
  const bH = Math.min(dH * 0.80, dW * 0.80 / crop.ratio);
  const bW = bH * (crop.free ? 1 : crop.ratio);
  crop.box = { x:(dW-bW)/2, y:(dH-bH)/2, w:bW, h:bH };
  renderCropBox();
}

function renderCropBox() {
  const el = document.getElementById('cropBox');
  const {x,y,w,h} = crop.box;
  el.style.left=x+'px'; el.style.top=y+'px'; el.style.width=w+'px'; el.style.height=h+'px';
}

function clampCropBox({x,y,w,h}) {
  const minW=40, minH=crop.free ? 40 : minW/crop.ratio;
  w=Math.max(minW,Math.min(w,crop.displayW));
  h=Math.max(minH,Math.min(h,crop.displayH));
  x=Math.max(0,Math.min(x,crop.displayW-w));
  y=Math.max(0,Math.min(y,crop.displayH-h));
  return {x,y,w,h};
}

function getCropPointerPos(e) {
  const rect = document.getElementById('cropContainer').getBoundingClientRect();
  const src  = e.touches ? e.touches[0] : e;
  return { x: src.clientX-rect.left, y: src.clientY-rect.top };
}

function getCropAllTouches(e) {
  return Array.from(e.touches).map(t => {
    const rect = document.getElementById('cropContainer').getBoundingClientRect();
    return { x: t.clientX - rect.left, y: t.clientY - rect.top };
  });
}

function onCropPointerDown(e) {
  e.preventDefault();
  // Pinch-to-zoom start
  if (e.touches && e.touches.length === 2) {
    const pts = getCropAllTouches(e);
    crop.pinch = { dist: Math.hypot(pts[1].x-pts[0].x, pts[1].y-pts[0].y), zoom: crop.zoom,
      midX: (pts[0].x+pts[1].x)/2, midY: (pts[0].y+pts[1].y)/2 };
    return;
  }
  const pos = getCropPointerPos(e);
  const handle = e.target.closest && e.target.closest('.crop-handle');
  const cropBoxEl = document.getElementById('cropBox');
  const startBox = {...crop.box};
  if (handle) {
    crop.drag = {type:handle.dataset.h, startX:pos.x, startY:pos.y, startBox};
  } else if (e.target===cropBoxEl||(cropBoxEl.contains&&cropBoxEl.contains(e.target))) {
    crop.drag = {type:'move', startX:pos.x, startY:pos.y, startBox};
  } else {
    // Background: pan image
    crop.drag = {type:'pan', startX:pos.x, startY:pos.y, startPanX:crop.panX, startPanY:crop.panY};
  }
}

function onCropPointerMove(e) {
  // Pinch-to-zoom
  if (e.touches && e.touches.length === 2 && crop.pinch) {
    e.preventDefault();
    const pts = getCropAllTouches(e);
    const dist = Math.hypot(pts[1].x-pts[0].x, pts[1].y-pts[0].y);
    const newZoom = crop.pinch.zoom * (dist / crop.pinch.dist);
    const midX = (pts[0].x+pts[1].x)/2;
    const midY = (pts[0].y+pts[1].y)/2;
    setCropZoom(newZoom, midX, midY);
    return;
  }
  if (!crop.drag) return;
  e.preventDefault();
  const pos = getCropPointerPos(e);
  const dx=pos.x-crop.drag.startX, dy=pos.y-crop.drag.startY;
  const type=crop.drag.type;
  // Pan image
  if (type === 'pan') {
    const clamped = clampPan(crop.drag.startPanX + dx, crop.drag.startPanY + dy);
    crop.panX = clamped.px; crop.panY = clamped.py;
    applyImageTransform();
    return;
  }
  const sb=crop.drag.startBox;
  let {x,y,w,h}=sb;
  if (type==='move') { x=sb.x+dx; y=sb.y+dy; }
  else {
    let nW=w, nH=h;
    if (crop.free) {
      if      (type==='se') { nW=Math.max(40,sb.w+dx); nH=Math.max(40,sb.h+dy); }
      else if (type==='sw') { nW=Math.max(40,sb.w-dx); nH=Math.max(40,sb.h+dy); x=sb.x+sb.w-nW; }
      else if (type==='ne') { nW=Math.max(40,sb.w+dx); nH=Math.max(40,sb.h-dy); y=sb.y+sb.h-nH; }
      else if (type==='nw') { nW=Math.max(40,sb.w-dx); nH=Math.max(40,sb.h-dy); x=sb.x+sb.w-nW; y=sb.y+sb.h-nH; }
      else if (type==='e')  { nW=Math.max(40,sb.w+dx); }
      else if (type==='w')  { nW=Math.max(40,sb.w-dx); x=sb.x+sb.w-nW; }
      else if (type==='s')  { nH=Math.max(40,sb.h+dy); }
      else if (type==='n')  { nH=Math.max(40,sb.h-dy); y=sb.y+sb.h-nH; }
    } else {
      if      (type==='se') { nW=Math.max(40,sb.w+dx); nH=nW/crop.ratio; }
      else if (type==='sw') { nW=Math.max(40,sb.w-dx); nH=nW/crop.ratio; x=sb.x+sb.w-nW; }
      else if (type==='ne') { nW=Math.max(40,sb.w+dx); nH=nW/crop.ratio; y=sb.y+sb.h-nH; }
      else if (type==='nw') { nW=Math.max(40,sb.w-dx); nH=nW/crop.ratio; x=sb.x+sb.w-nW; y=sb.y+sb.h-nH; }
    }
    w=nW; h=nH;
  }
  crop.box = clampCropBox({x,y,w,h});
  renderCropBox();
}

function onCropPointerUp() { crop.drag=null; crop.pinch=null; }

function applyCrop() {
  const img = document.getElementById('cropImage');
  // Create a temporary canvas (without adding it to the DOM)
  const canvas = document.createElement('canvas');
  const { x, y, w, h } = crop.box;
  
  // Map display box coords back through pan/zoom to get natural image coords
  const natX = (x - crop.panX) / crop.zoom * crop.scaleX;
  const natY = (y - crop.panY) / crop.zoom * crop.scaleY;
  const natW = w / crop.zoom * crop.scaleX;
  const natH = h / crop.zoom * crop.scaleY;
  
  const outW = crop.free ? Math.round(w * (crop.scaleX / crop.zoom)) : crop.outW;
  const outH = crop.free ? Math.round(h * (crop.scaleY / crop.zoom)) : crop.outH;
  
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, natX, natY, natW, natH, 0, 0, outW, outH);
  
  canvas.toBlob(blob => {
    if (!blob) return;
    const filename = (crop.originalFile?.name || 'photo').replace(/\.[^.]+$/, '') + '_passport.jpg';
    const croppedFile = new File([blob], filename, { type: 'image/jpeg' });
    if (crop.onComplete) crop.onComplete(croppedFile);
    closeCropModal();
  }, 'image/jpeg', 0.92);
}

function closeCropModal() {
  document.getElementById('cropModal').classList.remove('active');
  crop.drag=null; crop.pinch=null; crop.onComplete=null;
  crop.zoom=1; crop.panX=0; crop.panY=0;
}

(function initCropEvents() {
  const container = document.getElementById('cropContainer');
  const cropBoxEl = document.getElementById('cropBox');
  // All pointer events on container (background pan + crop box move + handles)
  container.addEventListener('mousedown', onCropPointerDown);
  container.addEventListener('touchstart', onCropPointerDown, {passive:false});
  container.addEventListener('mousemove', onCropPointerMove);
  container.addEventListener('touchmove', onCropPointerMove, {passive:false});
  container.addEventListener('mouseup', onCropPointerUp);
  container.addEventListener('touchend', onCropPointerUp);
  container.addEventListener('touchcancel', onCropPointerUp);
  document.addEventListener('mouseup', onCropPointerUp);
  // Scroll-wheel zoom
  container.addEventListener('wheel', e => {
    e.preventDefault();
    const rect = container.getBoundingClientRect();
    const pivotX = e.clientX - rect.left;
    const pivotY = e.clientY - rect.top;
    const delta = e.deltaY > 0 ? -0.12 : 0.12;
    setCropZoom(crop.zoom + delta, pivotX, pivotY);
  }, {passive:false});
  document.getElementById('cancelCropBtn').addEventListener('click', closeCropModal);
  document.getElementById('cancelCropBtn2').addEventListener('click', closeCropModal);
  document.getElementById('applyCropBtn').addEventListener('click', applyCrop);
  document.getElementById('cropModal').addEventListener('click', e => { if (e.target===document.getElementById('cropModal')) closeCropModal(); });
  // Zoom slider
  const sl = document.getElementById('cropZoomSlider');
  if (sl) sl.addEventListener('input', () => setCropZoom(parseInt(sl.value)/100));
})();
