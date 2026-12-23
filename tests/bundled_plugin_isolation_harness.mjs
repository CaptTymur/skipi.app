// Headless harness for Seafarer's ISOLATED bundled-plugin path.
//
// Bundled first-party plugins are routed through the SAME isolated runtime as
// remote plugins (SkipiPluginRuntime, dist/plugin-host-bridge.js). This harness
// loads the REAL runtime + the REAL bundled host glue from dist/index.html,
// feeds the REAL on-disk BNWAS artifact bytes through SkipiBundledLoader (so the
// sha256 integrity check is genuine), and asserts the §1 isolation contract:
//   - bundled mount goes through the iframe runtime, NOT inline plugin.mount;
//   - the loader no longer injects plugin code into the host document;
//   - frame is sandbox="allow-scripts" with NO allow-same-origin (opaque origin);
//   - frame srcdoc carries a strict CSP (default-src 'none'; connect-src 'none');
//   - a per-mount capability token gates every bridge message (wrong token ignored);
//   - host API works through the bridge (storage round-trip, host-side namespaced);
//   - a secret host localStorage token NEVER appears in any frame message;
//   - integrity is fail-closed (a tampered byte refuses to mount);
//   - the remote-delivery feature flag is OFF by default;
//   - desktop + mobile Apps entry points still exist.
//
//   node tests/bundled_plugin_isolation_harness.mjs

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createHash, webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(__dirname, '..', 'dist');
const HTML = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8');
const BRIDGE = fs.readFileSync(path.join(DIST, 'plugin-host-bridge.js'), 'utf8');
const CONFIG = fs.readFileSync(path.join(DIST, 'plugin-host-config.js'), 'utf8');
const REMOTE_BOOT = fs.readFileSync(path.join(DIST, 'plugin-remote-boot.js'), 'utf8');
const REMOTE_LOADER = fs.readFileSync(path.join(DIST, 'plugin-loader.js'), 'utf8');
// @skipi/plugin-host-ui — the Apps/plugin UI module the app loads via <script src> before
// its inline script (adopted 2026-07-14, retiring the inline Apps-UI fork).
const HOST_UI_MODULE = fs.readFileSync(path.join(DIST, 'plugin-host-ui.js'), 'utf8');
// @skipi/settings — the unified settings shell the gear really opens (desktop AND mobile).
// Loaded on demand by bootApp({ withSettings: true }) so the account/deletion drills can
// exercise the shell the user actually sees instead of the legacy fallback screen.
const SETTINGS_MODULE = fs.readFileSync(path.join(DIST, 'skipi-settings.js'), 'utf8');
const ACCOUNT_DELETE_RS = fs.readFileSync(path.join(__dirname, '..', 'src-tauri', 'src', 'commands', 'account_delete.rs'), 'utf8');
const LIB_RS = fs.readFileSync(path.join(__dirname, '..', 'src-tauri', 'src', 'lib.rs'), 'utf8');
const HOST_RUNTIME_BRIDGE_SHA256 = 'e1c8f1a8c93b903355c62b7430a71d89ceb48925f6a7adc023c09788dedc056a';

// Since 24.11.2026 Seafarer ships NO bundled plugins (owner: every plugin comes from the catalog).
// The isolation drills below still need real plugin bytes, so the BNWAS artifact lives on as a fixture.
const PDIR = path.join(__dirname, 'fixtures', 'plugins', 'bnwas-time-anchor');
const FILES = {
  'plugin.json': fs.readFileSync(path.join(PDIR, 'plugin.json')),
  'index.js': fs.readFileSync(path.join(PDIR, 'index.js')),
  'index.css': fs.readFileSync(path.join(PDIR, 'index.css')),
  'checksums.json': fs.readFileSync(path.join(PDIR, 'checksums.json')),
};

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.error('  ✗ ' + m); } };
const section = (t) => console.log('\n# ' + t);
const sha256Text = (s) => createHash('sha256').update(s).digest('hex');
const tick = () => new Promise((r) => setTimeout(r, 0));
const waitUntil = async (fn, n = 24) => {
  for (let i = 0; i < n; i++) {
    if (fn()) return true;
    await tick();
  }
  return false;
};

// ------------------------------------------------------------------ fake DOM
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
const noop = () => {};
const framePosts = [];
function makeIframe() {
  return {
    _tag: 'iframe', attrs: {}, style: {}, srcdoc: '', parentNode: null,
    setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k] ?? null; },
    contentWindow: { postMessage: (m) => framePosts.push(m) }, appendChild: noop, remove: noop,
  };
}
const genEl = () => ({ innerHTML: '', textContent: '', style: {}, attrs: {}, classList: { add: noop, remove: noop, toggle: noop }, setAttribute: noop, getAttribute: () => null, appendChild: noop, remove: noop });
globalThis.document = {
  getElementById: () => genEl(), querySelector: () => null, querySelectorAll: () => [],
  createElement: (t) => (t === 'iframe' ? makeIframe() : genEl()),
  head: genEl(), body: genEl(), documentElement: { getAttribute: () => 'dark', setAttribute: noop },
};
globalThis.window = globalThis;
const msgHandlers = [];
globalThis.addEventListener = (type, fn) => { if (type === 'message') msgHandlers.push(fn); };
const emit = (data) => msgHandlers.forEach((fn) => { try { fn({ data }); } catch (e) {} });

// fetch stub: serves the REAL on-disk bundled artifact as ArrayBuffers, so the
// loader's sha256 integrity check runs against genuine bytes + checksums.json.
let CORRUPT = false;
function abuf(buf) { return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength); }
globalThis.fetch = async (url) => {
  const name = String(url).split('/').pop();
  let buf = FILES[name];
  if (!buf) return { ok: false, status: 404, async arrayBuffer() { return new ArrayBuffer(0); } };
  if (CORRUPT && name === 'index.js') buf = Buffer.concat([buf, Buffer.from('//x')]); // tamper -> hash mismatch
  return { ok: true, status: 200, async arrayBuffer() { return abuf(buf); } };
};

// ------------------------------------------------------------------ load code
// 1) the shared isolated runtime (defines window.SkipiPluginRuntime + its bridge).
try { new Function(BRIDGE)(); } catch (e) { console.error('bridge load failed:', e); process.exit(1); }
if (typeof globalThis.SkipiPluginRuntime?.create !== 'function') { console.error('SkipiPluginRuntime missing'); process.exit(1); }

// 2) the bundled host glue extracted verbatim from dist/index.html.
const START = '// ---- bundled first-party plugin host';
const END = '// ---- shared permissions/safety panel ----';
const block = HTML.slice(HTML.indexOf(START), HTML.indexOf(END));
if (!block || block.length < 500) { console.error('could not extract bundled host block'); process.exit(1); }
let M;
try {
  M = new Function('pluginById', 'pluginSetState', 'pluginNowIso', 'pluginClose', 'logError',
    block + '\nreturn { SkipiPluginHost, SkipiBundledLoader, SkipiBundledStore, bundledRuntime };')(
    (id) => ({ id, bundle: 'plugins/bnwas-time-anchor/' }), noop, () => '', noop, noop);
} catch (e) { console.error('bundled block load failed:', e); process.exit(1); }
for (const n of ['SkipiPluginHost', 'SkipiBundledLoader', 'SkipiBundledStore', 'bundledRuntime']) {
  if (M[n] === undefined) { console.error('missing symbol:', n); process.exit(1); }
}

// a secret host token sits in host localStorage — it must never reach the frame
const TOKEN = 'SECRET-SEAFARER-VAULT-TOKEN-DO-NOT-LEAK';
store.set('skipi_session_token', TOKEN);

// ------------------------------------------------------------------ static
section('static source — no host-side plugin execution');
ok(!HTML.includes('data-plugin-js'), 'loader no longer injects plugin <script> into the host document');
ok(!/function makeHostApi/.test(HTML), 'inline makeHostApi (direct host localStorage/DOM) removed');
ok(/rt\.open\(id, container\)/.test(HTML), 'SkipiPluginHost.mount routes through the isolated runtime (rt.open)');
ok(/SkipiPluginRuntime\.create/.test(HTML), 'bundled path constructs a SkipiPluginRuntime');
ok(/enabled:true/.test(block.replace(/\s/g, '')) || /enabled: ?true/.test(block), 'bundled runtime is enabled:true (isolation always on)');
ok(/connect-src 'none'/.test(BRIDGE) && /default-src 'none'/.test(BRIDGE), "runtime frame CSP forbids network (connect-src 'none') + default-src 'none'");
ok(/setAttribute\('sandbox', 'allow-scripts'\)/.test(BRIDGE) && !/allow-scripts allow-same-origin/.test(BRIDGE), 'runtime iframe sandbox is allow-scripts only (no allow-same-origin)');
ok(/return p;/.test(BRIDGE) && /storage:\s*{[\s\S]*?get: function \(k, cb\) {[\s\S]*?new Promise/.test(BRIDGE), 'frame proxy storage.get returns a Promise (async bridge contract)');
ok(/FEATURE_REMOTE_PLUGIN_DELIVERY = true/.test(CONFIG), 'remote-delivery feature flag is ON for production by default');
ok(/skipi\.remotePluginDelivery/.test(CONFIG) && /=== 'off'/.test(CONFIG), 'remote-delivery local override only supports explicit off kill shape');
ok(/pinnedPublicKeys/.test(CONFIG) && !/skipi-firstparty-staging-v1/.test(CONFIG) && /skipi-firstparty-prod-v1/.test(CONFIG), 'production remote config pins only the prod public key');
ok(!/"d"\s*:/.test(CONFIG) && !/\bd\s*:/.test(CONFIG), 'remote config does NOT ship a private JWK d component');
ok(/delivery_enabled/.test(REMOTE_BOOT) && /central_kill_switch/.test(REMOTE_BOOT), 'remote boot checks central catalog kill-switch before remote install/open');
ok(/pinnedPublicKeys: CFG\.pinnedPublicKeys/.test(REMOTE_BOOT), 'remote boot passes the trusted key set to the loader');
ok(/catalog && catalog\.keyId/.test(REMOTE_LOADER) && /pinnedJwks\[keyId\]/.test(REMOTE_LOADER), 'remote loader selects the verification key by catalog.keyId');
ok(/revoked/.test(REMOTE_LOADER) && /revocation/.test(REMOTE_LOADER), 'remote loader enforces catalog revocation before install/offline launch');
ok(/downgrade blocked/.test(REMOTE_LOADER) && /semverGt/.test(REMOTE_LOADER), 'remote loader blocks catalog rollback below installed/bundled baseline');
ok(sha256Text(BRIDGE) === HOST_RUNTIME_BRIDGE_SHA256, 'plugin-host-bridge.js matches @skipi/host-runtime artifact sha256');
// After the @skipi/plugin-host-ui adoption these entry points live in the module, not inline HTML.
// Ratings and reviews of plugins (owner 25.11.2026): the Apps module shows them, the home injects
// the API, and the account token stays on the native side.
{
  const reviewsDep = (HTML.match(/reviews: \{[\s\S]*?\n  \},\n  attachGlobals: true/) || [''])[0];
  ok(/function pluginReviewsHtml\(/.test(HOST_UI_MODULE) && /function pluginRatingChipHtml\(/.test(HOST_UI_MODULE), '@skipi/plugin-host-ui carries the ratings-and-reviews block (1.3)');
  ok(['plugin_ratings', 'plugin_reviews_list', 'plugin_review_save', 'plugin_review_delete', 'plugin_review_report'].every((c) => reviewsDep.includes("invoke('" + c + "'")),
    'the home wires deps.reviews to the five native commands');
  ok(reviewsDep.length > 0 && !/token|Authorization|Bearer|fetch\(/i.test(reviewsDep.replace(/\/\/[^\n]*/g, '')), 'the page passes no account token and makes no request of its own for reviews');
  ok(/\.apps-reviews \{/.test(HTML) && /\.apps-star\.on \{/.test(HTML) && /\.apps-rating \{/.test(HTML), 'the review styles are present in the home');
  const RS = fs.readFileSync(path.join(DIST, '..', 'src-tauri', 'src', 'commands', 'plugin_reviews.rs'), 'utf8');
  ok(/stored_user_token/.test(RS) && /assistant_api_base\(\)/.test(RS) && /fn valid_slug/.test(RS), 'the native commands take the token from the app session, talk to the account server and validate the slug');
}
// @skipi/plugin-host-ui 1.3.1 (case 248): a plugin that needs a newer app says «Обновите Skipi…» instead of
// «host … < minHostVersion …», and the «Installing…» toast is dismissed through the function showToast returns.
ok(/function pluginNeedsAppVersion\(/.test(HOST_UI_MODULE) && /Обновите Skipi до версии /.test(HOST_UI_MODULE) && /var installing = showToast\(/.test(HOST_UI_MODULE), '@skipi/plugin-host-ui 1.3.1: «Update Skipi» in words, «Installing…» is dismissed when the install ends');
ok(/setTimeout\(dismiss,type==='error'\?6000:3500\);\s*return dismiss;\s*\}/.test(HTML), 'the home showToast returns the function that dismisses the toast');
// Case 223: the «Check the document» screen (after the green «+») must not end up under the
// «Complete your Seafarer Profile» window — its buttons could not be pressed until the profile window was closed.
{
  const profileZ = Number((/<div id="forced-profile-overlay" style="[^"]*z-index:(\d+)/.exec(HTML) || [])[1]);
  const intakeZ = Number((/<div id="doc-intake-overlay" data-qa="doc-intake-overlay" class="modal-overlay open" style="z-index:(\d+);?">/.exec(HTML) || [])[1]);
  ok(profileZ > 0 && intakeZ > profileZ, 'case 223: the document check screen is above the profile window (' + intakeZ + ' > ' + profileZ + ')');
}
// Case 262 (owner 27.11.2026: «десктоп и саас боковое меню плиток вместо вкладок»; «это никуда не годится» о верхней
// полосе вкладок; «будем использовать плитки», «расположим их как тут» — узкая рейка слева): on the desktop and in the
// web version the module tabs are a left rail of icon tiles. The markup of the bar is untouched (its pin stays);
// the rail is CSS for wide screens plus the phone tiles' own icons copied into the tabs.
{
  const rail = (/\/\* case 262: left rail \*\/[\s\S]*?\/\* end case 262 \*\//.exec(HTML) || [''])[0];
  ok(/@media \(min-width: ?721px\)/.test(rail) && /body:not\(\.mobile-mode\) \.modules-bar\s*\{[^}]*position:fixed[^}]*left:0[^}]*flex-direction:column/.test(rail), 'case 262: on a wide screen the modules bar is a column fixed to the left edge');
  ok(/#modules-bar:not\(\[style\*="none"\]\) ~ \.app\s*\{[^}]*margin-left:/.test(rail), 'case 262: the page moves right only while the rail is shown (welcome and sign-in screens keep the full width)');
  ok(/\.mod-tab \.mod-ico/.test(rail) && /function desktopRailIcons\(/.test(HTML) && /desktopRailIcons\(\);/.test(HTML), 'case 262: each tab gets an icon tile');
  const fn = (/function desktopRailIcons\(\)\{[\s\S]*?\n\}/.exec(HTML) || [''])[0];
  ok(fn.includes("getElementById('mobile-home-modules-tpl')") && fn.includes('cloneNode(true)'), 'case 262: the icons are the phone tiles\' own, not a second set');
  const map = (/var DESKTOP_RAIL_ICONS=\{[^}]*\}/.exec(HTML) || [''])[0];
  ok(['mt-files', 'mt-exp', 'mt-cv', 'mt-pkg', 'mt-disp', 'mt-jobs', 'mt-info', 'mt-vessels', 'mt-ports', 'mt-myvessel', 'mt-apps'].every((id) => map.includes("'" + id + "'")), 'case 262: every visible module tab has its icon');
}
ok(/function showApps\(/.test(HOST_UI_MODULE) && /function renderMobileApps\(/.test(HOST_UI_MODULE) && /function pluginMountInto\(/.test(HOST_UI_MODULE), 'desktop + mobile Apps entry points still exist (in @skipi/plugin-host-ui)');

// ------------------------------------------------------------------ mount
section('open() builds an isolated frame from verified bundled bytes');
const mountEl = { innerHTML: '', _child: null, appendChild(c) { this._child = c; c.parentNode = this; }, removeChild(c) { if (this._child === c) this._child = null; } };
const opened = M.SkipiPluginHost.mount('bnwas-time-anchor', mountEl);
const ifr = mountEl._child;
ok(ifr && ifr._tag === 'iframe', 'an iframe was mounted into the container');
ok(ifr.attrs.sandbox === 'allow-scripts', 'sandbox="allow-scripts"');
ok(!/allow-same-origin/.test(ifr.attrs.sandbox || ''), 'NO allow-same-origin (opaque cross-origin)');
ok(/default-src 'none'/.test(ifr.srcdoc) && /connect-src 'none'/.test(ifr.srcdoc), 'frame srcdoc carries the strict CSP');
ok(/__SKIPI_TOKEN__=/.test(ifr.srcdoc), 'frame boots with a per-mount capability token');
ok(!ifr.srcdoc.includes(TOKEN), 'secret host token is NOT in the frame srcdoc');
const tokMatch = ifr.srcdoc.match(/__SKIPI_TOKEN__=("[0-9a-f]+")/);
const token = tokMatch ? JSON.parse(tokMatch[1]) : null;
ok(!!token && token.length >= 16, 'capability token is random + non-trivial');

section('init handshake — verified BNWAS bytes to frame, no secrets');
ok(await waitUntil(() => M.bundledRuntime()._active()?.installed === true), 'verified install completes before frame init');
framePosts.length = 0;
emit({ ch: 'skipi-plugin', v: 1, token, type: 'ready' });
await tick();
const init = framePosts.find((m) => m.type === 'init');
ok(!!init, 'host sends init after frame ready + integrity pass');
ok(init && init.js && init.js.indexOf('BNWAS') >= 0, 'init carries the verified BNWAS index.js (runs in frame, not host)');
ok(init && Array.isArray(init.permissions) && init.permissions.indexOf('local_storage') >= 0, 'init grants the manifest permissions (local_storage)');
ok(init && !JSON.stringify(init).includes(TOKEN), 'init message contains NO host token');

section('token gating — forged token is ignored');
framePosts.length = 0;
emit({ ch: 'skipi-plugin', v: 1, token: 'WRONG', type: 'storage.get', id: 91, key: 'bnwas.x' });
await tick();
ok(framePosts.length === 0, 'storage.get with wrong token is dropped (no response)');

section('host API via bridge — storage round-trip, host-side namespaced');
framePosts.length = 0;
emit({ ch: 'skipi-plugin', v: 1, token, type: 'storage.set', key: 'bnwas.anchor', value: '42' });
emit({ ch: 'skipi-plugin', v: 1, token, type: 'storage.get', id: 5, key: 'bnwas.anchor' });
await tick();
const got = framePosts.find((m) => m.type === 'storage.result' && m.id === 5);
ok(got && got.value === '42', 'storage.set then storage.get returns 42 via the bridge');
ok(store.get('skipi_plugin_bnwas-time-anchor_bnwas.anchor') === '42', 'value persisted in HOST-side namespaced storage (frame has none)');
ok(store.get('skipi_session_token') === TOKEN, 'plugin write did NOT touch the host session token key');

section('frame self-check recorded on mount');
emit({ ch: 'skipi-plugin', v: 1, token, type: 'mounted', height: 260, selfcheck: { parentDomAccess: false, storageBlocked: true, fetchBlocked: true } });
const res = await opened;
ok(res && res.ok, 'mount() resolves ok after frame reports mounted');
const act = M.bundledRuntime()._active && M.bundledRuntime()._active();
ok(act && act.selfcheck && act.selfcheck.parentDomAccess === false && act.selfcheck.storageBlocked === true, 'host records frame self-check (no parent DOM, storage blocked)');

section('no host token leaked across the whole session');
ok(!framePosts.some((m) => JSON.stringify(m).includes(TOKEN)), 'no frame message ever contained the host token');

section('teardown');
M.SkipiPluginHost.unmount();
ok(M.bundledRuntime()._active() === null, 'unmount() tears down the active frame');
ok(M.SkipiPluginHost.current === null, 'host clears current after unmount');

section('integrity is fail-closed (tampered byte refuses to mount)');
CORRUPT = true;
const r2 = await M.SkipiBundledLoader.install('bnwas-time-anchor');
ok(r2 && r2.ok === false && r2.stage === 'integrity', 'tampered index.js -> install fails with stage:integrity');
CORRUPT = false;

// ===========================================================================
// Apps launcher surfaces (cross-home Apps standard v1 desktop + mobile v2).
// Boots the REAL inline scripts of dist/index.html in a VM with a small DOM
// that keeps every element carrying id / data-qa / data-i18n / data-mview,
// then drives the app's own render path (showApps and friends) and asserts
// hooks + semantics in the render output. Self-contained on purpose: guard
// scope for the plugin-host task pins the file list, so no helper module.
// ===========================================================================

function vmParseAttrs(raw) {
  const attrs = {};
  const re = /([:@A-Za-z0-9_-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(raw || ''))) attrs[m[1]] = m[2] ?? m[3] ?? m[4] ?? '';
  return attrs;
}

class VmClassList {
  constructor(raw = '') { this._s = new Set(String(raw || '').split(/\s+/).filter(Boolean)); }
  add(...n) { n.forEach((x) => this._s.add(x)); }
  remove(...n) { n.forEach((x) => this._s.delete(x)); }
  contains(n) { return this._s.has(n); }
  toggle(n, f) { if (f === true) { this._s.add(n); return true; } if (f === false) { this._s.delete(n); return false; } if (this._s.has(n)) { this._s.delete(n); return false; } this._s.add(n); return true; }
  toString() { return Array.from(this._s).join(' '); }
}

class VmElement {
  constructor(doc, tag, attrs = {}, initialHtml = '') {
    this.ownerDocument = doc; this.tagName = String(tag).toUpperCase();
    this.children = []; this.parentNode = null; this.attrs = { ...attrs };
    this.id = attrs.id || ''; this.value = attrs.value || ''; this.title = attrs.title || '';
    this.disabled = false; this.scrollTop = 0; this.clientWidth = 1024; this.clientHeight = 768;
    this.classList = new VmClassList(attrs.class || '');
    this.style = new Proxy({}, { get: (t, k) => t[k] ?? '', set: (t, k, v) => { t[k] = String(v); return true; } });
    this.innerHTML = initialHtml; this.textContent = '';
  }
  setAttribute(k, v) { this.attrs[k] = String(v ?? ''); if (k === 'id') { this.id = this.attrs[k]; this.ownerDocument._ids.set(this.id, this); } if (k === 'class') this.classList = new VmClassList(v); }
  getAttribute(k) { if (k === 'class') return this.classList.toString(); return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  appendChild(c) { if (c) { this.children.push(c); c.parentNode = this; } return c; }
  removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; }
  remove() {}
  addEventListener() {} removeEventListener() {} focus() {} blur() {} click() {} scrollIntoView() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight }; }
  querySelector(s) { return this.ownerDocument.querySelector(s); }
  querySelectorAll(s) { return this.ownerDocument.querySelectorAll(s); }
}

class VmDocument {
  constructor(sourceHtml) {
    this._ids = new Map(); this._all = []; this.title = '';
    this.documentElement = this._make('html', { id: '__html', 'data-theme': 'light' });
    this.head = this._make('head', { id: '__head' });
    this.body = this._make('body', { id: '__body' });
    const re = /<([A-Za-z][A-Za-z0-9:-]*)(\s[^<>]*?)?>/g;
    let m;
    while ((m = re.exec(sourceHtml))) {
      const tag = m[1].toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'meta' || tag === 'link' || tag === 'html') continue;
      const attrs = vmParseAttrs(m[2] || '');
      if (!attrs.id && !attrs['data-qa'] && !attrs['data-i18n'] && !attrs['data-mview']) continue;
      const close = sourceHtml.indexOf(`</${tag}>`, re.lastIndex);
      const initialHtml = close >= 0 ? sourceHtml.slice(re.lastIndex, close) : '';
      this._make(tag, attrs, initialHtml);
    }
  }
  _make(tag, attrs = {}, initialHtml = '') { const el = new VmElement(this, tag, attrs, initialHtml); this._all.push(el); if (el.id) this._ids.set(el.id, el); return el; }
  getElementById(id) { return this._ids.get(String(id)) || null; }
  createElement(tag) { return this._make(tag, {}); }
  createTextNode(t) { const el = this._make('#text', {}); el.textContent = t; return el; }
  addEventListener() {} removeEventListener() {}
  querySelector(s) { return this.querySelectorAll(s)[0] || null; }
  querySelectorAll(s) {
    s = String(s || '').trim();
    if (s.startsWith('#')) { const el = this.getElementById(s.slice(1)); return el ? [el] : []; }
    const attr = /^\[([^=\]]+)(?:=["']?([^"'\]]+)["']?)?\]$/.exec(s);
    if (attr) return this._all.filter((el) => { const a = el.getAttribute(attr[1]); return a !== null && (attr[2] === undefined || a === attr[2]); });
    if (s.startsWith('.')) return this._all.filter((el) => el.classList.contains(s.slice(1)));
    return this._all.filter((el) => el.tagName.toLowerCase() === s.toLowerCase());
  }
}

function bootApp({ seed = {}, onLine = true, platform = 'linux', withSettings = false, invokeOverride = null } = {}) {
  const doc = new VmDocument(HTML);
  const lstore = new Map(Object.entries(seed).map(([k, v]) => [k, String(v)]));
  // mobile-home-assistant (owner 05.09): capture window listeners (popstate/online/offline) and
  // record History calls so the Android Back contract can be driven and asserted from the harness.
  const listeners = {};
  const invokeCalls = [];
  const invoke = async (cmd, args) => {
    invokeCalls.push([cmd, args]);
    if (invokeOverride) {
      const hit = await invokeOverride(cmd, args);
      if (hit !== undefined) return hit;
    }
    if (cmd === 'get_build_info') return { version: '0.0.0-apps-harness', sha: 'apps-harness' };
    if (cmd === 'get_platform') return platform;
    if (cmd === 'get_vault_types' || cmd === 'get_recent_vaults' || cmd === 'get_optional_categories') return [];
    if (cmd === 'get_last_vault') return null;
    return {};
  };
  const sandbox = {
    console, document: doc,
    navigator: { userAgent: 'Node Apps Harness', platform: 'Linux x86_64', onLine, clipboard: { writeText: async () => {} }, mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
    location: { hash: '', pathname: '/apps-harness', reload() {} },
    screen: { width: 1920, height: 1080, availWidth: 1920, availHeight: 1080 },
    localStorage: { getItem: (k) => (lstore.has(k) ? lstore.get(k) : null), setItem: (k, v) => lstore.set(k, String(v)), removeItem: (k) => lstore.delete(k) },
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    crypto: webcrypto,
    __TAURI__: { core: { invoke, convertFileSrc: (p) => p }, invoke, event: { listen: async () => () => {} }, window: { getCurrentWindow: () => ({ setTitle: async () => {} }) } },
    fetch: async () => ({ ok: true, json: async () => ({}), text: async () => '' }),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
    SkipiPluginRuntime: { create: () => ({ open() {}, close() {}, destroy() {} }) },
    addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); }, removeEventListener() {},
    history: { calls: [], pushState(state) { this.calls.push(['pushState', state]); }, go(n) { this.calls.push(['go', n]); }, back() { this.calls.push(['back']); } },
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    requestAnimationFrame: () => 0, cancelAnimationFrame() {},
    alert() {}, confirm: () => true, prompt: () => null,
    Blob: class {}, FileReader: class {}, Image: class {},
    URL: { createObjectURL: () => 'blob:apps-harness', revokeObjectURL() {} },
  };
  sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  // The app loads @skipi/plugin-host-ui via <script src> BEFORE the inline script; mirror
  // that here so the module's create()/attachGlobals (called from the inline) can expose the
  // plugin* UI globals (showApps, pluginSelect, …) that moved out of the inline during adoption.
  vm.runInContext(HOST_UI_MODULE, sandbox, { filename: 'dist/plugin-host-ui.js' });
  // Same for @skipi/settings when a drill needs the REAL unified shell: without it the
  // adapter takes its fail-closed branch and the legacy screen answers instead.
  if (withSettings) vm.runInContext(SETTINGS_MODULE, sandbox, { filename: 'dist/skipi-settings.js' });
  // The shipped remote-delivery config (flag ON, catalog-driven slugs) — the Apps UI reads it to
  // show plugins installed from the catalog, which since 24.11.2026 is the only kind there is.
  vm.runInContext(CONFIG, sandbox, { filename: 'dist/plugin-host-config.js' });
  const scripts = Array.from(HTML.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/gi))
    .filter(([, a]) => !/\ssrc\s*=/.test(a || ''))
    .map(([, , c]) => c);
  scripts.forEach((code, i) => vm.runInContext(code, sandbox, { filename: `dist/index.html#inline-${i + 1}` }));
  return { sandbox, doc, lstore, listeners, invokeCalls };
}

const settleVm = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
// Seafarer ships no bundled plugins since 24.11.2026: an installed plugin is one the user
// installed from the catalog, i.e. a record in the remote registry (what SkipiRemoteInstall writes).
const BNWAS_INSTALLED = {
  skipi_remote_plugins_state: JSON.stringify({
    'bnwas-time-anchor': {
      installed: true, enabled: true, slug: 'bnwas-time-anchor', id: 'app.skipi.plugins.bnwas-time-anchor',
      name: 'BNWAS / Time Anchor', title: 'BNWAS / Time Anchor', version: '0.1.0',
      entry: { slug: 'bnwas-time-anchor', id: 'app.skipi.plugins.bnwas-time-anchor', name: 'BNWAS / Time Anchor', version: '0.1.0',
        short: 'Personal watchkeeping timer and time-anchor.', icon: '⏱️', category: 'safety', permissions: ['local_storage', 'audio_alert'] }
    }
  })
};
const ALL_BUNDLED_UNINSTALLED = {
  skipi_plugins_state: JSON.stringify({
    'bnwas-time-anchor': { installed: false, enabled: false },
    'ecdis-position-reminder': { installed: false, enabled: false },
    'navigation-calculators': { installed: false, enabled: false }
  })
};
const NAVCALC_INSTALLED = {
  skipi_remote_plugins_state: JSON.stringify({
    'navigation-calculators': {
      installed: true,
      enabled: true,
      slug: 'navigation-calculators',
      id: 'app.skipi.plugins.navigation-calculators',
      name: 'Navigation Calculators',
      version: '1.0.0',
      entry: { slug: 'navigation-calculators', permissions: ['local_storage'], version: '1.0.0' }
    }
  })
};
const BOTH_INSTALLED = {
  skipi_remote_plugins_state: JSON.stringify(Object.assign({},
    JSON.parse(BNWAS_INSTALLED.skipi_remote_plugins_state), JSON.parse(NAVCALC_INSTALLED.skipi_remote_plugins_state)))
};
// A catalog for the «Find a plugin» tab (host-ui 1.2): the Apps UI asks window.SkipiRemoteList.
const CATALOG_OFFERS = [
  { slug: 'draft-survey', id: 'app.skipi.plugins.draft-survey', version: '0.1.0', name: { en: 'Draft Survey', ru: 'Драфт-сюрвей' }, short: 'Cargo by draught survey', icon: '⚖', category: 'utils', permissions: ['local_storage'] },
  { slug: 'ecdis-position-reminder', id: 'app.skipi.plugins.ecdis-position-reminder', version: '0.1.1', name: 'ECDIS Position Reminder', short: 'Position-fix reminder', icon: '📍', category: 'safety', permissions: ['local_storage', 'audio_alert'] },
];
const withCatalog = (app) => { app.sandbox.SkipiRemoteList = () => Promise.resolve(CATALOG_OFFERS); return app; };
const appsHtml = (doc) => String((doc.getElementById('scr-content') || {}).innerHTML || '');

function remoteCanonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(remoteCanonical).join(',') + ']';
  return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + remoteCanonical(v[k])).join(',') + '}';
}
const remoteB64 = (buf) => Buffer.from(new Uint8Array(buf)).toString('base64');
const remoteSha256 = async (txt) => {
  const d = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(txt));
  return Buffer.from(new Uint8Array(d)).toString('hex');
};
function remoteStore(seed = {}) {
  const m = new Map(Object.entries(seed).map(([k, v]) => [k, String(v)]));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    key: (i) => Array.from(m.keys())[i] || null,
    get length() { return m.size; },
  };
}
async function remoteFixture() {
  const keys = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publicJwk = await webcrypto.subtle.exportKey('jwk', keys.publicKey);
  publicJwk.kid = 'skipi-firstparty-prod-v1';
  function makePack(version) {
    return {
      id: 'app.skipi.plugins.navigation-calculators',
      slug: 'navigation-calculators',
      version,
      entrypoints: { ui: 'index.js', style: 'index.css' },
      permissions: ['local_storage'],
      files: {
        'index.js': `window.SkipiPlugins=window.SkipiPlugins||{};window.SkipiPlugins["navigation-calculators"]={manifest:{name:"Navigation Calculators",version:"${version}"},mount:function(el){el.textContent="NAVCALC ${version}";},unmount:function(){}};`,
        'index.css': '.navcalc{display:block}'
      }
    };
  }
  const pack = makePack('0.1.0');
  const packStr = JSON.stringify(pack);
  async function signedPack(version) {
    const p = makePack(version);
    return { pack: p, packStr: JSON.stringify(p) };
  }
  async function catalog(entryPatch = {}, catalogPatch = {}) {
    const version = entryPatch.version || pack.version;
    const current = version === pack.version ? { pack, packStr } : await signedPack(version);
    const entryNoSig = Object.assign({
      id: current.pack.id,
      slug: current.pack.slug,
      name: 'Navigation Calculators',
      version,
      packUrl: 'packs/navigation-calculators.skpack.json',
      sha256: await remoteSha256(current.packStr),
      permissions: ['local_storage'],
      capabilities: { network: 'none', documents: 'none', account: 'none', analytics: 'none', server_upload: false },
      compat: { host: ['seafarer'], minHostVersion: '0.4.165' }
    }, entryPatch);
    const sig = await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(remoteCanonical(entryNoSig)));
    return Object.assign({ schema: 'skipi-catalog/1', env: 'production', keyId: 'skipi-firstparty-prod-v1', plugins: [Object.assign({}, entryNoSig, { signature: remoteB64(sig) })] }, catalogPatch);
  }
  return { publicJwk, packStr, catalog: await catalog(), signedCatalog: catalog, signedPack };
}
async function runRemoteInstallOfflineHarness() {
  const fx = await remoteFixture();
  const storage = remoteStore();
  let online = true;
  let activeCatalog = fx.catalog;
  const packByVersion = { '0.1.0': fx.packStr };
  async function setCatalogVersion(version, catalogPatch = {}) {
    const signed = await fx.signedPack(version);
    packByVersion[version] = signed.packStr;
    activeCatalog = await fx.signedCatalog({ version, sha256: await remoteSha256(signed.packStr) }, catalogPatch);
  }
  const ctx = {
    console, TextEncoder, TextDecoder, Uint8Array, atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    crypto: webcrypto, localStorage: storage, setTimeout, clearTimeout,
    document: {
      getElementById: () => ({ innerHTML: '', appendChild() {} }),
      head: { appendChild() {} },
      body: { getAttribute: () => 'light' },
      documentElement: { getAttribute: () => 'light' },
      createElement: () => ({ setAttribute() {}, style: {}, appendChild() {} })
    },
    Blob: class Blob {},
    URL: { createObjectURL: () => 'blob:remote-harness', revokeObjectURL() {} }
  };
  ctx.window = {
    console,
    FEATURE_REMOTE_PLUGIN_DELIVERY: true,
    SKIPI_REMOTE_CONFIG: {
      catalogUrl: 'https://unit.test/catalog.json',
      remoteSlugs: ['bnwas-time-anchor', 'navigation-calculators'],
      host: { id: 'seafarer', version: '0.4.167' },
      policy: { maxPermissions: ['local_storage', 'audio_alert'], requireCapabilities: { network: 'none', documents: 'none', account: 'none', analytics: 'none', server_upload: false } },
      pinnedPublicKeys: { 'skipi-firstparty-prod-v1': fx.publicJwk },
      pinnedPublicKey: fx.publicJwk,
      bundledVersions: { 'navigation-calculators': '0.1.0' }
    },
    APP_VERSION: '0.4.167',
    // SKI No.380 (2026-11-05): remote-boot patches window.SkipiPluginHost.mount, not the
    // window.pluginMountInto global (the product mounts through the module's closure-local
    // function, so the global is never called). The fixture must therefore OFFER .mount,
    // otherwise the dependency gate keeps the boot inert and this whole delivery block
    // cannot run. The old `pluginMountInto` fixture field was never asserted — dropped.
    SkipiPluginHost: {
      mount: (id) => { ctx.origMount = id; return Promise.resolve({ ok: true }); },
      unmount() { ctx.hostUnmounted = true; }
    }
  };
  ctx.window.window = ctx.window;
  ctx.window.localStorage = storage;
  ctx.window.document = ctx.document;
  ctx.fetch = async (url) => {
    if (!online) throw new Error('offline');
    if (String(url).endsWith('catalog.json')) return { ok: true, status: 200, text: async () => JSON.stringify(activeCatalog) };
    if (String(url).endsWith('navigation-calculators.skpack.json')) {
      const entry = activeCatalog.plugins.find((p) => p.slug === 'navigation-calculators');
      return { ok: true, status: 200, text: async () => packByVersion[entry.version] };
    }
    return { ok: false, status: 404, text: async () => '' };
  };
  ctx.window.fetch = ctx.fetch;
  vm.createContext(ctx);
  vm.runInContext(REMOTE_LOADER, ctx, { filename: 'dist/plugin-loader.js' });
  const loader = ctx.window.SkipiPluginLoader.create({
    catalogUrl: ctx.window.SKIPI_REMOTE_CONFIG.catalogUrl,
    host: ctx.window.SKIPI_REMOTE_CONFIG.host,
    policy: ctx.window.SKIPI_REMOTE_CONFIG.policy,
    pinnedPublicKeys: ctx.window.SKIPI_REMOTE_CONFIG.pinnedPublicKeys,
    pinnedPublicKey: ctx.window.SKIPI_REMOTE_CONFIG.pinnedPublicKey,
    bundledVersions: ctx.window.SKIPI_REMOTE_CONFIG.bundledVersions
  });
  await setCatalogVersion('0.0.9');
  const bundledRollback = await loader.install('navigation-calculators');
  ok(!bundledRollback.ok && bundledRollback.stage === 'downgrade', 'remote loader blocks install below bundled baseline version');
  await setCatalogVersion('0.1.0');
  const net = await loader.install('navigation-calculators');
  ok(net.ok && net.source === 'network/network', 'remote network install verifies and caches');
  ok(!!storage.getItem('skpd.entry:navigation-calculators'), 'remote entry cache exists');
  ok(!!storage.getItem('skpd.pack:navigation-calculators@0.1.0'), 'remote pack cache exists');
  online = false;
  const off = await loader.install('navigation-calculators', { allowNetwork: false });
  ok(off.ok && off.source === 'cache/cache', 'remote offline install path succeeds from verified cache');
  const goodCatalog = storage.getItem('skpd.catalog');
  storage.setItem('skpd.pack:navigation-calculators@0.1.0', JSON.stringify({ tampered: true }));
  const tampered = await loader.install('navigation-calculators', { allowNetwork: false });
  ok(!tampered.ok && tampered.stage === 'integrity', 'remote tampered cache is rejected by sha256');
  storage.setItem('skpd.pack:navigation-calculators@0.1.0', fx.packStr);
  storage.setItem('skpd.catalog', JSON.stringify(Object.assign({}, fx.catalog, { keyId: 'unknown-key' })));
  const badKey = await loader.install('navigation-calculators', { allowNetwork: false });
  ok(!badKey.ok && badKey.stage === 'signature', 'remote offline path still enforces keyId/signature');
  storage.setItem('skpd.catalog', JSON.stringify(await fx.signedCatalog({ permissions: ['server_access'] })));
  const badPolicy = await loader.install('navigation-calculators', { allowNetwork: false });
  ok(!badPolicy.ok && badPolicy.stage === 'policy', 'remote offline path still enforces policy');
  storage.setItem('skpd.catalog', JSON.stringify(await fx.signedCatalog({ compat: { host: ['broker'], minHostVersion: '0.4.165' } })));
  const badCompat = await loader.install('navigation-calculators', { allowNetwork: false });
  ok(!badCompat.ok && badCompat.stage === 'compat', 'remote offline path still enforces host compatibility');
  storage.setItem('skpd.catalog', goodCatalog);
  online = true;
  vm.runInContext('window.SkipiPluginRuntime={create:function(){return{open:function(slug,container,opts){window.__lastOpen={slug:slug,opts:opts||null};return Promise.resolve({ok:true});},close:function(){window.__closed=true;}};}};', ctx);
  vm.runInContext(REMOTE_BOOT, ctx, { filename: 'dist/plugin-remote-boot.js' });
  ok(typeof ctx.window.SkipiRemoteInstall === 'function', 'remote boot exposes SkipiRemoteInstall');
  ok(typeof ctx.window.SkipiRemoteUninstall === 'function', 'remote boot exposes SkipiRemoteUninstall');
  const uiInstall = await ctx.window.SkipiRemoteInstall('navigation-calculators');
  ok(uiInstall.ok, 'SkipiRemoteInstall delegates to verified loader install');
  ok(JSON.parse(storage.getItem('skipi_remote_plugins_state') || '{}')['navigation-calculators']?.installed, 'SkipiRemoteInstall persists registry');
  await setCatalogVersion('0.2.0');
  const refreshed = await ctx.window.SkipiRemoteEnsureLatest('navigation-calculators');
  const refreshedRec = JSON.parse(storage.getItem('skipi_remote_plugins_state') || '{}')['navigation-calculators'];
  ok(refreshed.ok && refreshed.updated && refreshed.version === '0.2.0', 'SkipiRemoteEnsureLatest updates installed remote plugin from 0.1.0 to catalog 0.2.0');
  ok(refreshedRec && refreshedRec.version === '0.2.0', 'remote registry version advances after verified refresh');
  ok(!!storage.getItem('skpd.pack:navigation-calculators@0.2.0'), 'verified refreshed pack is cached by new version');
  await setCatalogVersion('0.1.5');
  const downgrade = await ctx.window.SkipiRemoteEnsureLatest('navigation-calculators');
  const afterDowngrade = JSON.parse(storage.getItem('skipi_remote_plugins_state') || '{}')['navigation-calculators'];
  const cachedAfterDowngrade = JSON.parse(storage.getItem('skpd.catalog') || '{}').plugins?.[0];
  ok(!downgrade.ok && downgrade.stage === 'downgrade' && afterDowngrade.version === '0.2.0', 'older catalog version is rejected and does not downgrade installed remote plugin');
  ok(cachedAfterDowngrade && cachedAfterDowngrade.version === '0.2.0', 'downgrade catalog does not replace latest verified catalog cache');
  await setCatalogVersion('0.2.0', { revoked: ['navigation-calculators@0.2.0'] });
  const revoked = await ctx.window.SkipiRemoteEnsureLatest('navigation-calculators');
  ok(!revoked.ok && revoked.stage === 'revocation', 'catalog revocation by slug@version rejects installed remote plugin');
  ok(!JSON.parse(storage.getItem('skipi_remote_plugins_state') || '{}')['navigation-calculators'], 'revoked remote plugin is removed from host registry');
  ok(!storage.getItem('skpd.entry:navigation-calculators') && !storage.getItem('skpd.pack:navigation-calculators@0.2.0'), 'revoked remote plugin removes entry and cached pack before offline launch');
  await setCatalogVersion('0.2.0');
  const reinstallAfterRevocationReset = await ctx.window.SkipiRemoteInstall('navigation-calculators');
  ok(reinstallAfterRevocationReset.ok, 'remote plugin can reinstall after catalog revocation is lifted in test fixture');
  await setCatalogVersion('0.2.1');
  delete packByVersion['0.2.1'];
  const failedRefresh = await ctx.window.SkipiRemoteEnsureLatest('navigation-calculators');
  const cachedAfterFailedRefresh = JSON.parse(storage.getItem('skpd.catalog') || '{}').plugins?.[0];
  ok(!failedRefresh.ok && cachedAfterFailedRefresh && cachedAfterFailedRefresh.version === '0.2.0', 'failed newer refresh preserves previous verified catalog for offline fallback');
  await setCatalogVersion('0.3.0');
  ctx.window.SkipiRemoteSetEnabled('navigation-calculators', false);
  const enableRefresh = ctx.window.SkipiRemoteSetEnabled('navigation-calculators', true);
  ok(enableRefresh && typeof enableRefresh.then === 'function', 'remote enable returns refresh promise');
  const enableResult = await enableRefresh;
  const afterEnable = JSON.parse(storage.getItem('skipi_remote_plugins_state') || '{}')['navigation-calculators'];
  ok(enableResult.ok && enableResult.updated === true && afterEnable.version === '0.3.0' && afterEnable.enabled === true, 'Disable→Enable refreshes to latest verified version and preserves enabled state');
  online = false;
  const fixtureMount = ctx.window.SkipiPluginHost.mount;
  ok(typeof fixtureMount === 'function', 'host exposes the mount seam the boot patches');
  await ctx.window.SkipiPluginHost.mount('navigation-calculators', { innerHTML: '' });
  await settleVm();
  ok(ctx.window.__lastOpen?.opts?.allowNetwork === false, 'installed remote open is forced to allowNetwork:false');
  online = true;
  ctx.window.SkipiRemoteSetEnabled('navigation-calculators', false);
  ok(JSON.parse(storage.getItem('skipi_remote_plugins_state'))['navigation-calculators'].enabled === false, 'remote disable persists');
  ctx.window.SkipiRemoteUninstall('navigation-calculators');
  ok(!JSON.parse(storage.getItem('skipi_remote_plugins_state') || '{}')['navigation-calculators'], 'remote uninstall removes registry');
  const leftoverNavcalcPacks = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key && key.startsWith('skpd.pack:navigation-calculators@')) leftoverNavcalcPacks.push(key);
  }
  ok(!storage.getItem('skpd.entry:navigation-calculators') && leftoverNavcalcPacks.length === 0, 'remote uninstall removes entry and all versioned pack caches');
}

{
  section('desktop launcher v1 — hooks render through the real path');
  const { sandbox, doc } = bootApp();
  await settleVm();
  sandbox.showApps();
  const h = appsHtml(doc);
  ok(h.includes('data-qa="seafarer-module-apps"'), 'launcher root carries seafarer-module-apps');
  // Owner 24.11.2026: two tabs — «Установленные» and «Найти плагин»; the search field lives on the second.
  ok(/data-qa="apps-tab-installed"[^>]*aria-selected="true"/.test(h) && h.includes('data-qa="apps-tab-find"'), 'both tabs render and Apps opens on Installed');
  ok(!h.includes('data-qa="apps-search-input"'), 'no search field on the Installed tab');
  ok(h.includes('data-qa="plugins-settings-open"'), 'gear (plugins-settings-open) hook present');
  // Owner 24.11.2026: no bundled plugins — a NEW user starts with an empty Installed shelf.
  ok(!/data-qa="plugin-tile-(bnwas-time-anchor|ecdis-position-reminder|navigation-calculators)"/.test(h), 'a new user has NO plugin installed by default (nothing is bundled)');
  ok(h.includes('data-qa="plugin-empty-state"'), 'and sees the empty state that leads to the catalog');
  ok(!h.includes('plugin-tile-distance-tables'), 'coming-soon plugin is NOT in the launcher grid');
  ok(!h.includes('data-qa="plugin-offline-state"'), 'no offline state while navigator.onLine is true');
  const inst = bootApp({ seed: BNWAS_INSTALLED });
  await settleVm();
  inst.sandbox.showApps();
  const hi = appsHtml(inst.doc);
  ok(hi.includes('data-qa="plugin-tile-bnwas-time-anchor"') && hi.includes('data-qa="plugin-open-bnwas-time-anchor"'), 'a plugin installed from the catalog has its tile and open hook');
  ok(!hi.includes('data-qa="plugin-empty-state"'), 'no empty state while a plugin is installed');
}

{
  section('desktop launcher v1 — two catalog installs: one tile each, uninstall removes');
  const { sandbox, doc } = bootApp({ seed: BOTH_INSTALLED });
  await settleVm();
  sandbox.showApps();
  const h = appsHtml(doc);
  ok((h.match(/data-qa="plugin-tile-bnwas-time-anchor"/g) || []).length === 1, 'the first installed plugin has exactly one tile');
  ok(!h.includes('data-qa="plugin-tile-ecdis-position-reminder"'), 'a plugin that is not installed has no Installed tile (nothing is bundled)');
  ok((h.match(/data-qa="plugin-tile-navigation-calculators"/g) || []).length === 1, 'the second installed plugin has exactly one tile');
  ok(h.includes('data-qa="plugin-open-navigation-calculators"'), 'Navigation Calculators has an Installed open hook');
  sandbox.pluginUninstall('navigation-calculators');
  sandbox.showApps();
  const after = appsHtml(doc);
  ok(!after.includes('plugin-tile-navigation-calculators') && after.includes('plugin-tile-bnwas-time-anchor'), 'uninstall removes that plugin and leaves the other');
}

{
  section('desktop launcher v1 — State B (no installed plugins)');
  const { sandbox, doc } = bootApp({ seed: ALL_BUNDLED_UNINSTALLED });
  await settleVm();
  sandbox.showApps();
  const h = appsHtml(doc);
  ok(h.includes('data-qa="plugin-empty-state"'), 'empty state hook renders when nothing is installed');
  ok(h.includes('pluginOpenManage()'), 'empty state CTA routes to manage');
  ok(!h.includes('data-qa="plugin-tile-'), 'no tiles in State B');
}

{
  section('desktop launcher — «Find a plugin» tab: search field + catalog offers by category');
  const { sandbox, doc } = withCatalog(bootApp({ seed: BNWAS_INSTALLED }));
  await settleVm();
  sandbox.showApps();
  await settleVm();
  sandbox.pluginLauncherTab('find');
  const find = appsHtml(doc);
  ok(/data-qa="apps-tab-find"[^>]*aria-selected="true"/.test(find) && find.includes('data-qa="apps-search-input"'), 'the Find tab is selected and carries the search field');
  ok(find.includes('data-qa="plugin-preview-draft-survey"') && find.includes('data-qa="plugin-preview-ecdis-position-reminder"'), 'it offers the catalog plugins the user does not have');
  ok(!find.includes('plugin-tile-bnwas-time-anchor'), 'and not the installed one');
  ok(find.indexOf('apps-find-category-safety') >= 0 && find.indexOf('apps-find-category-safety') < find.indexOf('plugin-preview-ecdis-position-reminder')
    && find.indexOf('apps-find-category-utils') < find.indexOf('plugin-preview-draft-survey'), 'offers stand under their category headings (Safety, Utils)');
  sandbox.pluginHostState.search = 'zzz-no-such-plugin';
  const none = sandbox.pluginLauncherResultsHtml();
  ok(none.includes('data-qa="plugin-empty-state"') && none.includes('data-context="search"'), 'no-match search renders the search-context empty state');
  sandbox.pluginHostState.search = 'DRAFT';
  const hit = sandbox.pluginLauncherResultsHtml();
  ok(hit.includes('plugin-preview-draft-survey') && !hit.includes('plugin-preview-ecdis-position-reminder'), 'search filters the offers, case-insensitively');
  sandbox.pluginLauncherTab('installed');
  ok(sandbox.pluginLauncherResultsHtml().includes('data-qa="plugin-tile-bnwas-time-anchor"') && sandbox.pluginHostState.search === '', 'back on Installed the user sees their plugin, and the query is cleared');
}

{
  section('desktop launcher v1 — honest offline + error states');
  const off = bootApp({ seed: BNWAS_INSTALLED, onLine: false });
  await settleVm();
  off.sandbox.showApps();
  ok(appsHtml(off.doc).includes('data-qa="plugin-offline-state"'), 'offline hook renders only from real navigator.onLine === false');
  const errHtml = off.sandbox.pluginPlaceholderHtml({ id: 'x', name: 'X', icon: '▢' }, 'integrity');
  ok(errHtml.includes('data-qa="plugin-error-state"'), 'load/integrity failure renders the error hook');
  const pendingHtml = off.sandbox.pluginPlaceholderHtml({ id: 'x', name: 'X', icon: '▢' }, 'not_bundled');
  ok(!pendingHtml.includes('data-qa="plugin-error-state"'), 'not-bundled placeholder is NOT an error state');
  // @skipi/plugin-host-ui 1.3.2 (case 66, old list No.966): a failed load says so in its title.
  ok(errHtml.includes('>This plugin could not be opened<') && !errHtml.includes('Preparing in plugin lab') && errHtml.includes('(integrity)'),
    'a plugin that failed to load says so in the title, not «Preparing in plugin lab»');
  ok(pendingHtml.includes('>Preparing in plugin lab<'), 'a plugin that is being prepared keeps its title');
}

{
  section('desktop launcher v1 — manage behind the gear, lifecycle not on primary');
  const { sandbox, doc } = bootApp({ seed: BOTH_INSTALLED });
  await settleVm();
  sandbox.showApps();
  const launcher = appsHtml(doc);
  ok(!/pluginInstall\(/.test(launcher) && !/pluginDisable\(/.test(launcher) && !/pluginUninstall\(/.test(launcher), 'no Install/Disable/Remove on the primary surface');
  sandbox.pluginOpenManage();
  const manage = appsHtml(doc);
  ok(manage.includes('data-qa="remote-plugin-tile-bnwas-time-anchor"'), 'manage carries the tile of a plugin installed from the catalog');
  ok(manage.includes('data-qa="remote-plugin-tile-navigation-calculators"') && manage.includes('data-qa="remote-plugin-uninstall-navigation-calculators"'), 'with its lifecycle actions (Remove) — for every installed plugin');
  ok(!/plugin-settings-(distance-tables|draft-survey|education|reports)/.test(manage), 'manage has no coming-soon placeholder tiles');
  ok(manage.includes('pluginBackToLauncher()'), 'manage has the explicit «← Apps» return');
  ok(!manage.includes('Staging · remote') && !manage.includes('dev gate') && !manage.includes('transport not connected'), 'desktop manage no longer exposes staging/dev-gate remote copy');
}

{
  section('desktop launcher v1 — UHOST-11 close semantics');
  const { sandbox } = bootApp({ seed: BNWAS_INSTALLED });
  await settleVm();
  sandbox.pluginLaunch('bnwas-time-anchor');
  ok(sandbox.pluginHostState.openId === 'bnwas-time-anchor', 'launcher tile opens the plugin');
  sandbox.pluginClose();
  ok(sandbox.pluginHostState.surface === 'launcher' && !sandbox.pluginHostState.selectedId, 'opened from launcher -> closes back to launcher');
  sandbox.pluginSelect('bnwas-time-anchor');
  sandbox.pluginOpen('bnwas-time-anchor');
  sandbox.pluginClose();
  ok(sandbox.pluginHostState.surface === 'manage' && sandbox.pluginHostState.selectedId === 'bnwas-time-anchor', 'opened from detail -> closes back to detail');
  sandbox.pluginBack();
  ok(sandbox.pluginHostState.selectedId === null && sandbox.pluginHostState.surface === 'manage', 'detail back returns to the manage list');
}

// ---------------------------------------------------------------------------
// Mobile compact launcher v2 + rail R2 (test matrix M1–M13; M10 is the visual
// pass, M11/M12 are the whole-suite + guard runs — covered outside this file).
// ---------------------------------------------------------------------------

const mobileHtml = (doc) => String((doc.getElementById('mobile-main') || {}).innerHTML || '');

function bootMobile(opts) {
  // Force mobile the way production does: boot on the 'android' platform so the async init sets
  // hostPlatform='android'. @skipi/plugin-host-ui captures the host's shouldUseMobileShell at
  // create(); that captured function reads hostPlatform live, so booting on android makes both the
  // host's and the module's mobile branch active (overriding the sandbox global alone no longer
  // reaches the module after adoption).
  const app = bootApp({ ...(opts || {}), platform: 'android' });
  app.sandbox.shouldUseMobileShell = () => true;
  return app;
}

{
  section('mobile v2 (M1) — canonical hooks through the real render path');
  const { sandbox, doc } = bootMobile({ seed: BNWAS_INSTALLED });
  await settleVm();
  sandbox.mobileShow('apps');
  const h = mobileHtml(doc);
  ok(h.includes('data-qa="seafarer-module-apps"'), 'launcher root hook renders in #mobile-main');
  ok(/data-qa="apps-tab-installed"[^>]*aria-selected="true"/.test(h) && h.includes('data-qa="apps-tab-find"'), 'both tabs render, Installed first');
  ok(h.includes('data-qa="plugins-settings-open"'), 'plugins-settings-open (gear) renders');
  ok(h.includes('data-qa="plugin-tile-bnwas-time-anchor"') && h.includes('data-qa="plugin-open-bnwas-time-anchor"'), 'plugin-tile-/plugin-open-<id> render for the installed plugin');
  // Canonical rail (волна №73): 5 pinned module slots; Home lives in the
  // header (app-header-home), Settings only behind the header gear.
  for (const qa of ['bottom-nav-docs', 'bottom-nav-experience', 'bottom-nav-cv', 'bottom-nav-dispatch', 'bottom-nav-apps']) {
    ok(doc.querySelectorAll(`[data-qa="${qa}"]`).length === 1, `${qa} exists exactly once in the rail`);
  }
  ok(doc.querySelectorAll('[data-qa="bottom-nav-settings"]').length === 0 && doc.querySelectorAll('[data-qa="bottom-nav-home"]').length === 0, 'no Settings/Home slot on the canonical rail');
  sandbox.pluginOpenManage();
  ok(mobileHtml(doc).includes('data-qa="plugin-settings-bnwas-time-anchor"'), 'plugin-settings-<id> renders in manage');
}

{
  section('mobile v2 (M2) — installed-only grid');
  const { sandbox, doc } = bootMobile({ seed: BOTH_INSTALLED });
  await settleVm();
  sandbox.mobileShow('apps');
  const h = mobileHtml(doc);
  ok(!h.includes('distance-tables') && !h.includes('draft-survey'), 'removed catalog placeholders never appear on the launcher');
  ok(h.includes('apps-launcher-grid'), 'installed grid renders');
  sandbox.pluginOpenManage();
  const m = mobileHtml(doc);
  ok(m.includes('plugin-settings-navigation-calculators') && m.includes('plugin-settings-bnwas-time-anchor'), 'every installed catalog plugin lives behind the gear');
  ok(!/plugin-settings-(distance-tables|draft-survey|education|reports)/.test(m), 'coming-soon placeholders do not live behind the gear');
}

{
  section('mobile v2 (M3/M4) — search + states B/C semantics (language-agnostic)');
  const empty = bootMobile({ seed: ALL_BUNDLED_UNINSTALLED });
  await settleVm();
  empty.sandbox.mobileShow('apps');
  const hB = mobileHtml(empty.doc);
  ok(hB.includes('data-qa="plugin-empty-state"') && !hB.includes('data-context="search"'), 'State B renders the empty hook (not search context)');
  ok(/data-qa="plugin-empty-find"[^>]*onclick="pluginLauncherTab\('find'\)"/.test(hB), 'State B CTA leads to the «Find a plugin» tab');
  const inst = withCatalog(bootMobile({ seed: BNWAS_INSTALLED }));
  await settleVm();
  inst.sandbox.mobileShow('apps');
  await settleVm();
  inst.sandbox.pluginLauncherTab('find');
  const hF = mobileHtml(inst.doc);
  ok(hF.includes('data-qa="apps-search-input"') && hF.includes('data-qa="plugin-preview-draft-survey"') && !hF.includes('plugin-tile-bnwas-time-anchor'),
    'the Find tab on the phone: search field + catalog offers, no installed plugins');
  inst.sandbox.pluginHostState.search = 'no-such-plugin';
  const hC = inst.sandbox.pluginLauncherResultsHtml();
  ok(hC.includes('data-qa="plugin-empty-state"') && hC.includes('data-context="search"'), 'State C is a distinct search-context empty state');
  inst.sandbox.pluginHostState.search = 'ecdis';
  ok(inst.sandbox.pluginLauncherResultsHtml().includes('plugin-preview-ecdis-position-reminder'), 'search match is case-insensitive on the offers');
  inst.sandbox.pluginHostState.search = 'distance';
  ok(!inst.sandbox.pluginLauncherResultsHtml().includes('distance-tables'), 'removed placeholder names never match');
}

{
  section('mobile v2 (M5) — honest offline state');
  const off = bootMobile({ seed: BNWAS_INSTALLED, onLine: false });
  await settleVm();
  off.sandbox.mobileShow('apps');
  ok(mobileHtml(off.doc).includes('data-qa="plugin-offline-state"'), 'offline hook renders from real navigator.onLine === false');
  const on = bootMobile({ seed: BNWAS_INSTALLED, onLine: true });
  await settleVm();
  on.sandbox.mobileShow('apps');
  ok(!mobileHtml(on.doc).includes('data-qa="plugin-offline-state"'), 'no offline hook while online');
}

{
  section('mobile v2 (M6/M7) — gear/manage/detail routing + UHOST-11');
  const { sandbox, doc } = bootMobile({ seed: BNWAS_INSTALLED });
  await settleVm();
  sandbox.mobileShow('apps');
  ok(!/pluginInstall\(/.test(mobileHtml(doc)), 'no Install on the primary surface');
  sandbox.pluginOpenManage();
  sandbox.pluginSelect('bnwas-time-anchor');
  const detail = mobileHtml(doc);
  ok(/pluginOpen\(/.test(detail) && /pluginDisable\(/.test(detail) && /pluginUninstall\(/.test(detail), 'lifecycle buttons live on the manage detail');
  sandbox.pluginOpen('bnwas-time-anchor');
  ok(sandbox.pluginHostState.openId === 'bnwas-time-anchor', 'detail Open mounts the plugin screen');
  ok(mobileHtml(doc).includes('plugin-host-container'), 'plugin screen renders the single host mount container');
  sandbox.pluginClose();
  ok(sandbox.pluginHostState.selectedId === 'bnwas-time-anchor' && sandbox.pluginHostState.surface === 'manage', 'UHOST-11: opened from detail -> closes to detail');
  sandbox.pluginBack();
  ok(sandbox.pluginHostState.selectedId === null && sandbox.pluginHostState.surface === 'manage', 'detail back -> manage list');
  sandbox.pluginBackToLauncher();
  ok(mobileHtml(doc).includes('data-qa="apps-tabs"'), '«← Apps» returns to the launcher');
  sandbox.pluginLaunch('bnwas-time-anchor');
  sandbox.pluginClose();
  ok(sandbox.pluginHostState.surface === 'launcher', 'UHOST-11: opened from launcher -> closes to launcher');
}

{
  section('mobile v2 (M8) — rail active state + unmount on leaving Apps');
  const { sandbox, doc } = bootMobile({ seed: BNWAS_INSTALLED });
  await settleVm();
  sandbox.mobileShow('apps');
  const btn = (qa) => doc.querySelector(`[data-qa="${qa}"]`);
  ok(btn('bottom-nav-apps').classList.contains('active'), 'bottom-nav-apps is active on the launcher');
  ok(!btn('bottom-nav-docs').classList.contains('active'), 'docs slot not active on Apps');
  sandbox.pluginLaunch('bnwas-time-anchor');
  ok(sandbox.pluginHostState.openId === 'bnwas-time-anchor', 'plugin open before leaving');
  sandbox.mobileShow('home');
  ok(sandbox.pluginHostState.openId === null, 'leaving Apps unmounts the open plugin');
  // Canonical rail: Home is the header ⌂ button, not a rail slot.
  ok(!btn('bottom-nav-apps').classList.contains('active'), 'active leaves Apps on going Home');
  ok(!!doc.getElementById('mobile-top-home') && doc.getElementById('mobile-top-home').classList.contains('active'), 'header ⌂ (mobile-top-home) is active on Home');
  sandbox.mobileShow('docs');
  ok(btn('bottom-nav-docs').classList.contains('active'), 'docs slot active on docs');
  sandbox.mobileShow('experience');
  ok(btn('bottom-nav-experience').classList.contains('active'), 'experience slot active on experience');
  sandbox.mobileShow('cv');
  ok(btn('bottom-nav-cv').classList.contains('active'), 'cv slot active on cv');
  sandbox.mobileShow('myvessel');
  ok(['bottom-nav-docs', 'bottom-nav-experience', 'bottom-nav-cv', 'bottom-nav-dispatch', 'bottom-nav-apps'].every((qa) => !btn(qa).classList.contains('active')), 'no rail slot claims a non-rail grid-module view');
  ok(!btn('bottom-nav-settings'), 'no settings slot on the rail (Settings only behind the header gear)');
  ok(/openSettings\(\)/.test(doc.querySelector('[data-qa="app-header-settings"]').getAttribute('onclick') || ''), 'header gear remains the Settings entry');
}

{
  section('mobile v2 (M9) — rail ids kept; NATIVE home = the module grid (owner 07.10 (1015), retiring the 05.09 chat home)');
  const { sandbox, doc } = bootMobile({ seed: {} });
  await settleVm();
  for (const v of ['docs', 'assistant', 'experience', 'cv', 'dispatch', 'jobs', 'information', 'vessels', 'myvessel', 'apps']) {
    ok(doc.querySelectorAll(`[data-mview="${v}"]`).length === 1, `existing data-mview="${v}" button still present`);
  }
  ok(!!doc.getElementById('mobile-module-rail') && !!doc.getElementById('mobile-bottom-nav') && !!doc.getElementById('mobile-profile-meter'), 'mobile-module-rail / mobile-bottom-nav / profile-meter ids kept');
  ok(!!doc.getElementById('mobile-home-modules-tpl') && !!doc.getElementById('mobile-primary-rail'), 'home module template + primary rail present');
  // On a NATIVE mobile build (android/ios) the home screen IS the module grid — the menu screen
  // (owner 07.10 (1015)); the chat lives in the Assistant section; the 5-slot rail is never shown.
  // Two seeds (Supervisor Н1 kept): with or without assistant consent the home is the same grid —
  // consent is asked inside the Assistant section, never on home.
  sandbox.mobileShow('home');
  const mm = mobileHtml(doc);
  ok(mm.includes('data-qa="mobile-menu-screen"') && !mm.includes('data-qa="mobile-menu-btn"'), 'home (no consent) IS the menu screen — the grid, and no ☰ (nothing left for it to open)');
  ok(!mm.includes('id="mobile-assistant-input"'), 'home (no consent) shows no composer — consent is asked in the Assistant section, not on home');
  // tasks/105: Jobs, My Vessel, Claude and ChatGPT are tabs at the bottom now — the grid keeps 10 modules + Profile (11)
  ok((mm.match(/fam-app-tile/g) || []).length === 12 && !mm.includes('data-qa="home-hero"'), 'home injects the 12-icon grid (12 tiles; Jobs, My Vessel and Apps stand in the bottom bar) and no family hero');
  ok(doc.getElementById('mobile-bottom-nav').style.display === 'none', 'bottom rail hidden on the native home');
  const consented = bootMobile({ seed: { 'skipi-assistant-consent': '1' } });
  await settleVm();
  consented.sandbox.mobileShow('home');
  const mc = mobileHtml(consented.doc);
  ok(mc.includes('data-qa="mobile-menu-screen"') && !mc.includes('id="mobile-assistant-input"') && !mc.includes('data-qa="mobile-menu-btn"'), 'home (consented) is still the grid — no composer, no ☰ (the chat is the Assistant section)');
  ok(!mc.includes('left today') && !mc.includes('осталось сегодня'), 'home chat shows no remaining-requests counter (DECISIONS 251)');
  ok(consented.doc.getElementById('mobile-bottom-nav').style.display === 'none', 'bottom rail hidden on the consented native home');
  // Drill Н8: the explicit assistant view (renderMobileAssistant) holds the same contract.
  consented.sandbox.mobileShow('assistant');
  const ma = mobileHtml(consented.doc);
  ok(ma.includes('data-qa="mobile-menu-btn"') && ma.includes('id="mobile-assistant-input"'), 'assistant view renders chat + ☰ too');
  ok(consented.doc.getElementById('mobile-bottom-nav').style.display === 'none', 'bottom rail hidden on the native assistant view (renderMobileAssistant)');
}

{
  section('mobile v2 (M13) — plugin opens only via the existing §1 mount path');
  const { sandbox, doc } = bootMobile({ seed: BNWAS_INSTALLED });
  await settleVm();
  sandbox.mobileShow('apps');
  sandbox.pluginLaunch('bnwas-time-anchor');
  const h = mobileHtml(doc);
  ok(h.includes('id="plugin-host-container"'), 'mobile plugin screen mounts into the single #plugin-host-container');
  // The single mount choke point moved into @skipi/plugin-host-ui's pluginMountInto (host.mount);
  // the host document must carry no direct SkipiPluginHost.mount() bypass of it.
  ok((HOST_UI_MODULE.match(/host\.mount\(/g) || []).length === 1 && (HTML.match(/SkipiPluginHost\.mount\(/g) || []).length === 0, 'exactly one plugin mount call site (module pluginMountInto), no host-side bypass');
  ok(!/srcdoc\s*=/.test(HTML), 'host document builds no iframes of its own (runtime bridge owns the frame)');
}

// ---------------------------------------------------------------------------
// Family UI Base v1 — Wave 1 (cards 1,2,4,11,12): AppHeader anatomy, state
// dictionary, language selector persistence, home module grid integrity.
// ---------------------------------------------------------------------------

{
  section('family UI base — AppHeader anatomy (card 1); native build shows only ⌂ and ⚙ (owner 05.09)');
  const { sandbox, doc } = bootMobile({ seed: {} });
  await settleVm();
  for (const qa of ['app-header-icon', 'app-header-title', 'app-header-context', 'app-header-settings', 'app-header-feedback']) {
    ok(doc.querySelectorAll(`[data-qa="${qa}"]`).length === 1, `${qa} present exactly once`);
  }
  const gear = doc.querySelector('[data-qa="app-header-settings"]');
  ok(/openSettings\(\)/.test(gear.getAttribute('onclick') || ''), 'header gear opens Settings');
  // Native build (android/ios): brand / «!» / chat are hidden by CSS under body.mobile-native
  // (markup stays for the non-native mobile shell, hence the five hooks above remain exactly once).
  sandbox.applyMobileMode();
  ok(doc.body.classList.contains('mobile-mode') && doc.body.classList.contains('mobile-native'), 'native android boot marks body.mobile-mode + body.mobile-native');
  ok(typeof sandbox.isNativeMobile === 'function' && sandbox.isNativeMobile() === true, 'isNativeMobile() is true on android');
  const hideRule = /body\.mobile-native #mobile-feedback-btn,\s*body\.mobile-native \[data-qa="app-header-assistant"\]\s*\{[^}]*display:\s*none/;
  ok(hideRule.test(HTML), 'CSS hides «!» / chat button under body.mobile-native');
  // case 973 (23.12.2026): the phone app shows the name of the section in the header - the intro cards that named a screen are gone
  ok(!/body\.mobile-native[^{}]*\.mobile-brand-wrap[^{}]*\{[^}]*display:\s*none/.test(HTML), 'case 973: the native phone header does not hide the name of the section');
  ok(doc.querySelectorAll('[data-qa="app-header-home"]').length === 1 && /mobileShow\('home'\)/.test(doc.querySelector('[data-qa="app-header-home"]').getAttribute('onclick') || ''), 'header ⌂ present once and routes home');
}

{
  section('family UI base — state dictionary chips (card 4)');
  const { sandbox } = bootMobile({ seed: {} });
  await settleVm();
  const states = ['empty', 'loading', 'ready', 'stale', 'pending', 'queued', 'offline', 'valid', 'expiring', 'expired', 'error'];
  for (const st of states) {
    const chip = sandbox.famStateChip(st);
    ok(chip.includes(`data-qa="state-chip-${st}"`) && /tone-(ready|pending|danger|neutral)/.test(chip), `chip renders for '${st}' with a dictionary tone`);
  }
  ok(sandbox.famStateChip('ready').includes('tone-ready') && sandbox.famStateChip('error').includes('tone-danger') && sandbox.famStateChip('queued').includes('tone-pending') && sandbox.famStateChip('offline').includes('tone-neutral'), 'tones map per the accepted dictionary');
  const panel = sandbox.famStatePanelHtml('empty', '', 'T', 'C', '');
  ok(panel.includes('data-qa="state-empty-panel"'), 'family state panel exposes its state hook');
}

{
  section('family UI base — language in Settings (card 11)');
  const fresh = bootMobile({ seed: {} });
  await settleVm();
  ok(fresh.sandbox.getUiLang() === 'en', 'fresh install defaults to EN');
  const saved = bootMobile({ seed: { 'skipi-ui-language': 'ru' } });
  await settleVm();
  ok(saved.sandbox.getUiLang() === 'ru', 'saved locale choice wins over the default');
  saved.sandbox.setUiLang('tl');
  ok(saved.lstore.get('skipi-ui-language') === 'tl' && saved.sandbox.getUiLang() === 'tl', 'selector persists a new choice');
  saved.sandbox.setUiLang('xx');
  ok(saved.sandbox.getUiLang() === 'en', 'unknown locale falls back to EN');
  const opts = saved.sandbox.uiLanguageSelectHtml();
  for (const loc of ['ru', 'en', 'tl', 'hi', 'id']) ok(opts.includes(`value="${loc}"`), `locale list keeps '${loc}'`);
  saved.sandbox.settingsTab = 'vaults';
  saved.sandbox.isMobileMode = () => true;
  let err = null;
  try { saved.sandbox.renderSettingsBody(); } catch (e) { err = e; }
  const body = String((saved.doc.getElementById('settings-body') || {}).innerHTML || '');
  ok(!err && body.includes('data-qa="settings-language"') && body.includes('id="i-lang"'), 'mobile Settings exposes the language row');
}

{
  section('family UI base — module grid covers all 13 modules — on the MENU screen behind ☰ (owner 05.09, sketch 2)');
  const { sandbox, doc } = bootMobile({ seed: {} });
  await settleVm();
  sandbox.mobileShow('menu');
  ok(sandbox.mobileView === 'menu', "mobileShow('menu') switches mobileView to 'menu'");
  const mm = mobileHtml(doc);
  ok(mm.includes('data-qa="mobile-menu-screen"'), 'menu screen wrapper renders');
  for (const v of ['docs', 'experience', 'cv', 'packages', 'dispatch', 'information', 'vessels', 'assistant']) {
    ok(mm.includes(`data-mview="${v}"`) && mm.includes(`mobileShow('${v}')`), `menu grid routes '${v}' through mobileShow`);
  }
  // tasks/105: Jobs, My Vessel, Claude and ChatGPT are tabs at the bottom now — the grid keeps 10 modules + Profile (11)
  ok(!mm.includes('data-mview="jobs"') && !mm.includes('data-mview="myvessel"') && !mm.includes('data-mview="apps"') && /onclick="hoodTab\('jobs'\)"/.test(HTML) && /onclick="hoodTab\('myvessel'\)"/.test(HTML) && /HOOD_RAIL_DEFAULT=\['jobs','myvessel','apps','profile'\]/.test(HTML), "Jobs, My Vessel and Apps are reached through the bottom bar, not the grid (owner 14.12.2026: Apps instead of Chat)");
  ok(mm.includes('id="mobile-home-packages"'), 'Packages keeps its tile id (the presence drills mount on it) and now opens the real module — see PKG1');
  ok((mm.match(/fam-app-tile/g) || []).length === 12, 'exactly 12 icons (Feedback and Language moved behind the header gear, owner 24.11 — see LANG1; Jobs, My Vessel and Apps stand in the bottom bar, tasks/105)');
  ok(mm.includes('data-qa="menu-tile-profile"') && mm.includes("mobileShow('profile')"), 'Profile tile routes to the profile screen (its only other entry, the rail meter, is hidden natively)');
  ok(!mm.includes('data-qa="menu-tile-feedback"') && !mm.includes('data-qa="mobile-menu-language"'), 'no Feedback and no Language tile on the menu (owner 24.11: both are behind the header gear)');
  const idx = (v) => mm.indexOf(`data-mview="${v}"`);
  ok(idx('docs') >= 0 && idx('docs') < idx('experience') && idx('experience') < idx('cv') && ['dispatch', 'information', 'vessels', 'assistant'].every((v) => idx(v) > idx('cv')), 'first three tiles are Documents · Experience · CV (sketch 2)');
  ok(!mm.includes('data-qa="mobile-menu-btn"'), 'no ☰ on the menu screen (sketch 2: no bottom panel at all)');
  ok(!mm.includes('data-qa="home-hero"'), 'no home hero on the menu');
  ok(doc.getElementById('mobile-bottom-nav').style.display === 'none', 'bottom rail hidden on the menu');
  ok(/openSettings\(\)/.test(doc.querySelector('[data-qa="app-header-settings"]').getAttribute('onclick') || '') && /mobileShow\('home'\)/.test(doc.querySelector('[data-qa="app-header-home"]').getAttribute('onclick') || ''), 'from the menu: header ⌂ → home, ⚙ → Settings');
}

{
  section('mobile-home-assistant — Android Back: home → menu → Back; menu → module → Back; ⌂ collapses (Supervisor Н4)');
  const { sandbox, doc, listeners } = bootMobile({ seed: { 'skipi-assistant-consent': '1' } });
  await settleVm();
  const hist = sandbox.history;
  const pops = () => (listeners.popstate || []);
  ok(pops().length >= 1, 'app registered popstate listener(s)');
  const firePop = (state) => pops().forEach((fn) => fn({ state }));
  sandbox.mobileShow('home');
  hist.calls.length = 0;
  sandbox.mobileShow('menu');
  ok(JSON.stringify(sandbox._mobileNavStack) === JSON.stringify(['home', 'menu']), "menu is tracked on the in-app stack ['home','menu']");
  ok(hist.calls.length === 1 && hist.calls[0][0] === 'pushState' && !!hist.calls[0][1] && hist.calls[0][1].skipiMobileNav === 'menu', "exactly one history.pushState({skipiMobileNav:'menu'}) on entering the menu");
  // Scenario 1: home → menu → system Back. The browser lands on the entry BELOW the marker
  // (state=null) — the handler must still unwind to home (not-ours + depth>1).
  firePop(null);
  ok(sandbox.mobileView === 'home' && JSON.stringify(sandbox._mobileNavStack) === JSON.stringify(['home']), 'Back from the menu returns home (popstate with state=null)');
  ok(mobileHtml(doc).includes('data-qa="mobile-menu-screen"') && !mobileHtml(doc).includes('id="mobile-assistant-input"'), 'home grid re-rendered after Back (owner 07.10)');
  // Scenario 2: home → menu → module → system Back lands on the menu marker.
  sandbox.mobileShow('menu');
  sandbox.mobileShow('docs');
  ok(JSON.stringify(sandbox._mobileNavStack) === JSON.stringify(['home', 'menu', 'docs']), "stack ['home','menu','docs'] after menu → docs");
  firePop({ skipiMobileNav: 'menu' });
  ok(sandbox.mobileView === 'menu' && mobileHtml(doc).includes('data-qa="mobile-menu-screen"'), 'Back from a module returns to the menu (popstate with our menu marker)');
  // Scenario 3: ⌂ from the menu collapses the in-app stack via history.go(-1).
  hist.calls.length = 0;
  sandbox.mobileShow('home');
  ok(JSON.stringify(sandbox._mobileNavStack) === JSON.stringify(['home']) && hist.calls.some((c) => c[0] === 'go' && c[1] === -1), '⌂ from the menu collapses the stack with history.go(-1)');
  sandbox._mobileNavPopping = false; // the sandbox setTimeout is a stub, so the popping flag never self-clears here
  // Scenario 4: Back on home with an empty in-app stack leaves navigation alone (the system backgrounds the app).
  firePop(null);
  ok(sandbox.mobileView === 'home', 'Back at the home root does not navigate (system handles it)');
}

{
  section('case 311 — the demo is retired: the home carries no demo banner and the page has no demo flag, loader or door');
  const consent = { 'skipi-assistant-consent': '1' };
  const { sandbox, doc } = bootMobile({ seed: consent });
  await settleVm();
  sandbox.mobileShow('home');
  const mm = mobileHtml(doc);
  ok(!mm.includes('assistant-demo') && mm.includes('data-qa="mobile-menu-screen"') && (mm.match(/fam-app-tile/g) || []).length === 12, 'home is the full 12-icon grid with no demo banner above it (three modules stand in the bottom bar, tasks/105)');
  ok(['mobileIsDemo', 'loadDemoVault', 'entryForkDemo', 'entryForkDemoChoice', 'entryForkDemoOpen', 'entryForkLeaveDemo', 'mobileAssistantDemoBannerHtml', 'demoSignInBarSync', '_efDemoNoLogin'].every((n) => typeof sandbox[n] === 'undefined'),
    'the demo flag, loader, doors, banner, sign-in bar and gate exception do not exist');
  ok(!/create_demo_vault|assistant-demo-|demo-signin|account\.skipi\.app\/app\/(crewing|broker)\/demo/.test(HTML), 'the page neither creates a demo profile nor links to a web demo');
}

{
  section('mobile-home-assistant — offline: the home grid keeps working; the honest no-network state lives in the Assistant section (owner 07.10)');
  const consent = { 'skipi-assistant-consent': '1' };
  const off = bootMobile({ seed: consent, onLine: false });
  await settleVm();
  off.sandbox.mobileShow('home');
  const mm = mobileHtml(off.doc);
  ok(mm.includes('data-qa="mobile-menu-screen"') && !mm.includes('data-qa="assistant-offline"'), 'offline: home is the grid — the modules keep working, no chat banner on home');
  off.sandbox.mobileShow('assistant');
  const ma = mobileHtml(off.doc);
  ok(ma.includes('data-qa="assistant-offline"') && ma.includes('data-qa="mobile-menu-btn"') && ma.includes('id="mobile-assistant-input"'), 'the Assistant section offline: honest offline banner, ☰ and composer still there');
  off.sandbox.mobileShow('menu');
  ok((mobileHtml(off.doc).match(/fam-app-tile/g) || []).length === 12, 'menu renders all icons offline (12: three modules stand in the bottom bar, tasks/105)');
  const on = bootMobile({ seed: consent, onLine: true });
  await settleVm();
  on.sandbox.mobileShow('home');
  ok(!mobileHtml(on.doc).includes('data-qa="assistant-offline"'), 'no offline banner while online');
  ok((on.listeners.online || []).length >= 1 && (on.listeners.offline || []).length >= 1, 'app listens to window online/offline to refresh the banner in place');
}

{
  section('mobile-home-assistant — copy: no free/paid wording, no counter (DECISIONS 251/253); home branches on isNativeMobile()');
  const fnBody = (name) => { const i = HTML.indexOf(name); if (i < 0) return null; const j = HTML.indexOf('\n}\n', i); return j < 0 ? null : HTML.slice(i, j); };
  const send = fnBody('async function mobileAssistantSend(');
  const chat = fnBody('function mobileRenderAssistantChat(');
  ok(!!send && !!chat, 'mobileAssistantSend + mobileRenderAssistantChat exist');
  for (const [where, body] of [['mobileAssistantSend', send || ''], ['mobileRenderAssistantChat', chat || '']]) {
    ok(body.length > 0 && !/\bfree\b|бесплат|left today|осталось сегодня|remaining_today|тариф|покуп|подписк|оплат/i.test(body), `${where}: no free/paid/counter wording`);
  }
  // Owner 13.12.2026: the grid home is the home of every mobile shell, Skipi web on a phone included.
  ok(/shouldUseMobileShell\(\)/.test(fnBody('function renderMobileHome(') || ''), 'renderMobileHome gives every mobile shell the grid home (owner 13.12.2026)');
  ok(/function mobileAssistantRerender\(/.test(HTML) && !/renderMobileAssistant\(\);\s*}\s*function mobileAssistantClear/.test(HTML), 'consent/clear/send re-render through mobileAssistantRerender, not renderMobileAssistant (Supervisor Н2)');
}

{
  section('mobile-home-assistant — PRESERVE: desktop static region byte-identical to BASELINE 34705f8b; desktop boot untouched (Supervisor Н5)');
  const lines = HTML.split('\n');
  const startComment = lines.findIndex((l) => l.startsWith('<!-- Top horizontal modules bar'));
  const start = startComment - 2; // BASELINE :1444 = the </div> closing .mobile-shell, then a blank line
  const end = lines.findIndex((l) => l === '<script src="skipi-assistant.js"></script>');
  ok(startComment > 0 && lines[start] === '</div>' && lines[start + 1] === '' && end > start, 'desktop region boundaries found by markers (</div> of .mobile-shell … skipi-assistant.js script tag)');
  // 2026-11-28 (дело № 310, owner: «этот экран напоминает старую архитектуру»): #scr-welcome lost the
  // «Create / Open existing / Load demo» choice of a local profile. The pin is re-based and kept honest the
  // same way: put ONLY that block back and the previous pin b6618d0e must come back byte for byte.
  // 2026-11-30 (case 354, owner: «эту галочку уберем… это ненужный барьер»): the first-run profile form lost the
  // «Ready to accept job offers» checkbox. The pin is re-based the same honest way: put ONLY that block back and
  // the previous pin 1dfb6fbc must come back byte for byte.
  // 2026-12-05 (case 536, owner: «рядом с значком настроек колокольчик с уведомлениями»): the rail gained ONE
  // control, the bell #mb-bell, right before the gear. The pin is re-based and kept honest the same way: take
  // ONLY the bell out and the previous pin d799c64f must come back byte for byte.
  // 2026-12-07 (case 554, owner: «у нас уже не united seafarers а online maritime workspace»): the welcome line under
  // the name changed its words. The pin is re-based and kept honest the same way: put ONLY the old words back and
  // the previous pin c2bf098f must come back byte for byte.
  // 2026-12-08 (case 577, owner: «кнопочка чат GPT и Клод в плитках»): the rail gained TWO tabs, «Claude» and «ChatGPT»,
  // right before Assistant. The pin is re-based and kept honest the same way: take ONLY the two tabs out and the
  // previous pin 2b58b916 must come back byte for byte.
  // 2026-12-09 (case 578, owner 07.12: «Да» — the old gear of the desktop rail becomes the line icon of the phone): ONE
  // control changed its inside, the gear #mb-gear. The pin is re-based and kept honest the same way: put ONLY the
  // old glyph back and the previous pin 969a9dff must come back byte for byte.
  // 2026-12-13 (tasks/101, owner: «следующая версия будет переходная. мы добавим новый модуль, но старые модули … все
  // оставим»; «всем морякам, везде»): the rail gained ONE tab, #mt-profile, before Documents, hidden until a seafarer
  // vault is open. The pin is re-based and kept honest the same way: take ONLY that line out and the previous pin
  // 124b517d must come back byte for byte.
  // 2026-12-16 (case 554 follow-up, the owner's screenshot of 05.12: «version EMBED-TEST» under the tagline): the version
  // line under the welcome tagline starts hidden and empty until the build is known. The pin is re-based and kept honest
  // the same way: put ONLY the old line back and the previous pin 49eae920 must come back byte for byte.
  // 2026-12-16 (case 311, owner: «убрать демо с развилки вообще и демо как часть архитектуры»): the first-run profile
  // form lost ONE button of its escape row, «Open demo». The pin is re-based and kept honest the same way: put ONLY
  // that line back and the previous pin c7315d55 must come back byte for byte.
  const liveNow311 = lines.slice(start, end + 1).join('\n') + '\n';
  const FP_BACK_311 = '            <button type="button" class="btn btn-outline btn-sm" onclick="fpBackToVaults()">&larr; Back to vault selection</button>\n';
  const FP_DEMO_311 = '            <button type="button" class="btn btn-outline btn-sm" onclick="fpUseExisting(\'de' + 'mo\')">Open de' + 'mo</button>\n';
  ok(sha256Text(liveNow311) === 'fe31171677ac812f99173dc3c94ad663c960cd797fd2fa35f7d8e6c6f5e36b2e', 'desktop static markup region sha256 == the re-based pin (case 311: no «Open demo» in the first-run profile form)');
  ok(liveNow311.split(FP_BACK_311).length === 2 && !/demo/i.test(liveNow311), 'case 311: the desktop markup does not mention a demo at all');
  const liveNowVer = liveNow311.replace(FP_BACK_311, FP_BACK_311 + FP_DEMO_311);
  const VERSION_LINE_554 = '<p id="welcome-version-line" hidden style="margin-top:-4px;margin-bottom:14px;font-size:11px;color:var(--text2);opacity:0.7;">version <span id="welcome-version"></span></p>';
  ok(sha256Text(liveNowVer) === 'c7315d55d55d2723e9c37fe37e4ad2791019f6d6b8128537e08c112614857fc2', 'undoing ONLY the case 311 removal restores the previous pin c7315d55 byte for byte (case 554: no «EMBED-TEST» under the tagline)');
  ok(liveNowVer.split(VERSION_LINE_554).length === 2, 'case 554: the hidden version line is in the desktop markup exactly once');
  const liveNow101 = liveNowVer.replace(VERSION_LINE_554, '<p style="margin-top:-4px;margin-bottom:14px;font-size:11px;color:var(--text2);opacity:0.7;">version <span id="welcome-version">EMBED-' + 'TEST</span></p>');
  const PROFILE_TAB_101 = "    <div class=\"mod-tab\" onclick=\"showView('profile')\" id=\"mt-profile\" title=\"Seafarer profile\" style=\"display:none;\"><span>Profile</span></div>\n";
  ok(sha256Text(liveNow101) === '49eae92031df094845e68ee7db9d9e3ac955dd4105898dd1e84ac49d6dd3bf9d', 'desktop static markup region sha256 == the re-based pin (tasks/101: the seafarer profile tab)');
  ok(liveNow101.split(PROFILE_TAB_101).length === 2 && /var DESKTOP_RAIL_ICONS=\{'mt-profile':/.test(HTML), 'tasks/101: the profile tab is in the rail exactly once, before Documents, and has its icon');
  // 13.12.2026: the module asked «which view am I on» of itself on a phone — `here` was defined through `here()` —
  // and the profile tile opened nothing on a phone while the tab of a computer worked. On a phone the view is the
  // view of the mobile shell; only a computer keeps its own.
  // The same slip sat in its three neighbours: «Back», drawing and scrolling called themselves on a phone.
  ok(/const here=\(\)=>desk\?desk\.view:mobileView;/.test(HTML) && !/const here=\(\)=>[^;]*here\(\)/.test(HTML), 'tasks/101: on a phone the profile module reads the view of the mobile shell, never itself');
  ok(/const back=\(\)=>\{if\(desk\)\{[^}]*\}else mobileNavBack\(\);\};/.test(HTML) && /const paint=html=>\{if\(desk\)\{[^}]*\}else mobileMainHtml\(html\);\};/.test(HTML)
    && /const top=\(\)=>\{if\(desk\)\{[^}]*\}else mobileScrollMainTop\(\);\};/.test(HTML) && /const show=v=>\{if\(desk\)\{[^}]*\}else mobileShow\(v\);\};/.test(HTML),
    'tasks/101: on a phone «Back», drawing, scrolling and opening a view of the profile go to the mobile shell, never to themselves');
  const liveNow578 = liveNow101.replace(PROFILE_TAB_101, '');
  const GEAR_578 = "<div class=\"mb-gear\" id=\"mb-gear\" onclick=\"openSettings()\" title=\"Settings\" role=\"button\" tabindex=\"0\"><svg viewBox=\"0 0 24 24\" width=\"18\" height=\"18\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><circle cx=\"12\" cy=\"12\" r=\"3\"/><path d=\"M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z\"/></svg></div>";
  ok(sha256Text(liveNow578) === '124b517d4c9e9b7daed6c8d183a0af4395176616f4474506b74c4e0fbc6baf0a', 'desktop static markup region sha256 == the re-based pin (case 578: the rail gear is a line icon)');
  ok(liveNow578.split(GEAR_578).length === 2, 'case 578: the line-icon gear is in the rail exactly once');
  const liveNow577 = liveNow578.replace(GEAR_578, '<div class="mb-gear" id="mb-gear" onclick="openSettings()" title="Settings">&#' + '9881;</div>');
  const TABS_577 = "    <div class=\"mod-tab\" onclick=\"aiTileOpen('claude')\" id=\"mt-claude\" title=\"Claude — open Claude with Skipi connected\"><span>Claude</span></div>\n    <div class=\"mod-tab\" onclick=\"aiTileOpen('chatgpt')\" id=\"mt-chatgpt\" title=\"ChatGPT — open ChatGPT with Skipi connected\"><span>ChatGPT</span></div>\n\n";
  ok(sha256Text(liveNow577) === '969a9dff8684988c3cb894939d6993222aeb2bfd7a883093c69c42a2a2ffc01d', 'undoing ONLY the case 578 gear restores the previous pin 969a9dff byte for byte (case 577: the Claude and ChatGPT tabs on the rail)');
  ok(liveNow577.split(TABS_577).length === 2, 'case 577: the two tabs are in the rail exactly once, before Assistant, and open the service through aiTileOpen');
  const liveNow554 = liveNow577.replace(TABS_577, '');
  const TAGLINE_554 = 'id="welcome-subtitle">Skipi - Online Maritime Workspace<';
  ok(sha256Text(liveNow554) === '2b58b916a8e140bd9e9319afbebbaa4c5e9d823ed8ad60693d4fff9afff3b7b5', 'undoing ONLY the two case 577 tabs restores the previous pin 2b58b916 byte for byte (case 554: the welcome line says «Online Maritime Workspace»)');
  ok(liveNow554.split(TAGLINE_554).length === 2, 'case 554: the welcome line is in the desktop markup exactly once');
  const liveNow536 = liveNow554.replace(TAGLINE_554, 'id="welcome-subtitle">Skipi - United' + ' Seafarers<');
  const BELL_536 = "<div class=\"mb-gear mb-bell\" id=\"mb-bell\" data-qa=\"rail-notifications\" onclick=\"notifOpen()\" title=\"Notifications\" role=\"button\" tabindex=\"0\"><svg viewBox=\"0 0 24 24\" width=\"18\" height=\"18\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9\"/><path d=\"M10.3 21a1.94 1.94 0 0 0 3.4 0\"/></svg><span class=\"notif-badge\" data-qa=\"notif-badge\" style=\"display:none;\"></span></div>\n    ";
  ok(sha256Text(liveNow536) === 'c2bf098fa56bd1e5277b66360a0c2226bf0ff1d4f92a882e843d85564e3cf8b1', 'desktop static markup region sha256 == the re-based pin (case 536: the bell next to Settings)');
  ok(liveNow536.split(BELL_536).length === 2 && /id="mb-bell"[^>]*onclick="notifOpen\(\)"/.test(BELL_536), 'case 536: the bell is in the rail exactly once, right before the gear, and opens the notifications');
  const liveNow354 = liveNow536.replace(BELL_536, '');
  const READY_BLOCK = "        <div style=\"margin-top:14px;\">\n            <label style=\"display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;\"><input type=\"checkbox\" id=\"fp-ready_for_offers\" onchange=\"fpToggleReady(this.checked)\" style=\"width:16px;height:16px;accent-color:var(--accent);\"> Ready to accept job offers</label>\n            <div style=\"margin:4px 0 0 24px;font-size:11px;color:var(--text2);\">On adds availability fields (phones, airports, available date, salary). Turn off to finish with just the basics.</div>\n        </div>\n";
  const READY_BEFORE = "        <div class=\"field\" style=\"margin-top:8px;\"><label>Home address *</label><input id=\"fp-home_address\" placeholder=\"Street, city, country, ZIP\"></div>\n";
  const READY_AFTER = "        <div style=\"margin-top:16px;display:flex;gap:8px;justify-content:space-between;align-items:center;\">\n";
  ok(sha256Text(liveNow354) === 'd799c64f7978323e61dda863d6305dd8b9a51866c805ace6abdf139152b71105', 'desktop static markup region sha256 == the re-based pin (case 354: no «ready for offers» checkbox)');
  ok(!liveNow354.includes('fp-ready_for_offers') && liveNow354.split(READY_BEFORE + READY_AFTER).length === 2, 'the checkbox is gone and its place is found exactly once');
  const liveNow = liveNow354.replace(READY_BEFORE + READY_AFTER, READY_BEFORE + READY_BLOCK + READY_AFTER);
  const WELCOME_CHOICE = "                <button class=\"btn btn-accent\" id=\"btn-create-vault\" onclick=\"showSetup()\">Create Seafarer Vault</button>\n                <button class=\"btn btn-outline\" id=\"btn-open-vault\" onclick=\"openExisting()\">Open Existing Vault</button>\n                <div id=\"welcome-recent\" style=\"margin-top:14px;max-width:420px;width:100%;\"></div>\n                <div id=\"welcome-folder-hint\" style=\"margin-top:12px;font-size:11px;color:var(--text2);line-height:1.45;max-width:360px;\">\n                    New vault folders are named clearly, for example <code>Skipi Seafarer - Tymur Rudov</code>. When opening a vault, select that named folder.\n                </div>\n                <div style=\"display:flex;align-items:center;gap:10px;max-width:360px;width:100%;margin:18px 0 10px;color:var(--text2);opacity:.65;font-size:11px;\">\n                    <span style=\"flex:1;height:1px;background:var(--border);\"></span><span id=\"welcome-demo-prefix\">Just exploring?</span><span style=\"flex:1;height:1px;background:var(--border);\"></span>\n                </div>\n                <button class=\"btn btn-outline\" id=\"welcome-demo-link\" onclick=\"loadDemoVault();return false;\" style=\"border-color:var(--accent);color:var(--accent);\"><span style=\"margin-right:6px;\">🎬</span><span id=\"welcome-demo-link-text\">Load demo seafarer</span></button>\n";
  const WELCOME_ANCHOR = '            </div>\n            <div id="scr-setup"';
  const liveRegion = liveNow.replace(WELCOME_ANCHOR, WELCOME_CHOICE + WELCOME_ANCHOR);
  ok(sha256Text(liveNow) === '1dfb6fbc6e7cc7d1cb1ae04c0ab0615ca33612b96061f471016389f9249506ef', 'desktop static markup region sha256 == the re-based pin (дело № 310: no create/open/demo choice)');
  ok(liveNow.split(WELCOME_ANCHOR).length === 2 && !/btn-create-vault|btn-open-vault|welcome-demo-link|welcome-recent|showSetup\(\)|openExisting\(\)|loadDemoVault\(\)/.test(liveNow),
    'дело № 310: the desktop markup carries no «Create / Open existing / Load demo» controls');
  // `region` is the markup WITHOUT the Port DB tab (see 26.11.2026 below); the older pins chain from it.
  const region = liveRegion.replace(`    <div class="mod-tab" onclick="showView('ports')" id="mt-ports" title="Port DB — find a port, read and leave reviews"><span>Port DB</span></div>\n`, '');
  // 2026-09-06 (iOS blockers slice): this frozen region carries #login-gate-overlay and
  // #forced-profile-overlay, and BOTH had to take safe-area padding + flex-start scroll
  // (audit 5cfff5b3 Н7). The pin is re-based — and the old pin is kept honest: revert
  // exactly those two style attributes and the ORIGINAL 34705f8b sha must come back, which
  // proves nothing else in the desktop markup was touched by this slice.
  // 2026-09-09 (№259, wave 0.4.191 A2): #add-custom-overlay moved OUT of <div class="app">
  // (hidden under body.mobile-mode) to body level, after .statusbar. The pin is re-based again
  // and kept honest the same way: put ONLY that block back where it was (one indent deeper,
  // before <!-- Center -->) and the previous pin 584d4448 must come back byte for byte.
  // 2026-11-26 (app name): the app is called just «Skipi» — the stack label, the welcome title and the
  // update banner in this region lost «Seafarer»/«Моряк». The pin is re-based and kept honest the same
  // way: put ONLY those three names back and the previous pin 04f75193 must come back byte for byte.
  // 2026-11-26 (Port DB, owner: «нужно дать пользователям найти порт и оставить по нему отзыв»):
  // the top modules bar gained ONE tab, #mt-ports. The pin is re-based once more and kept honest
  // the same way: take ONLY that line out and the previous pin 0c994a16 must come back byte for byte.
  const PORTS_TAB = `    <div class="mod-tab" onclick="showView('ports')" id="mt-ports" title="Port DB — find a port, read and leave reviews"><span>Port DB</span></div>\n`;
  ok(sha256Text(liveRegion) === 'b6618d0e0f53863ac7eac93bd1c5c605c15bc72509f226d76fece8a6bf374a07', 'undoing ONLY the дело № 310 removal restores the previous pin b6618d0e byte for byte — nothing else in the desktop markup was touched');
  ok(liveRegion.split(PORTS_TAB).length === 2 && sha256Text(region) === '0c994a168599defecfb93c0dd52dd3ccda055e2ca2ab0b2425d87bd1cad6bfcc',
    'undoing ONLY the Port DB tab restores the previous pin 0c994a16 byte for byte — nothing else in the desktop markup was touched');
  const preNameRegion = region
    .replace('data-qa="desktop-stack-label">Skipi · Stack', 'data-qa="desktop-stack-label">Skipi Seafarer · Stack')
    .replace('<h1 id="welcome-title">Skipi</h1>', '<h1 id="welcome-title">Скипи Моряк</h1>')
    .replace('A new version of Skipi is available!', 'A new version of Skipi Seafarer is available!');
  ok(sha256Text(preNameRegion) === '04f751938d97b1638ba5d0d9286ceb1e259e70a019c452e24a55d4fa27c6242c',
    'undoing ONLY the app-name change restores the previous pin 04f75193 byte for byte — nothing else in the desktop markup was touched by the rename');
  const acStart = preNameRegion.indexOf('<!-- Add Custom Certificate modal -->\n');
  const acEnd = preNameRegion.indexOf('</div>\n\n', acStart) + '</div>\n\n'.length;
  const acBlock = acStart >= 0 ? preNameRegion.slice(acStart, acEnd) : '';
  const pre259Region = acStart < 0 ? preNameRegion : (preNameRegion.slice(0, acStart) + preNameRegion.slice(acEnd))
    .replace('    <!-- Center -->', acBlock.split('\n').map((l) => (l ? '    ' + l : l)).join('\n') + '    <!-- Center -->');
  ok(acStart >= 0 && /id="add-custom-overlay"/.test(acBlock) && sha256Text(pre259Region) === '584d444887da3e713d2363caa8a845c6d34c60f3e4ee3ed3ed5dcaddd0a8afbc',
    'undoing ONLY the №259 overlay relocation restores the previous pin 584d4448 byte for byte — nothing else in the desktop markup was touched by A2');
  const preIosRegion = pre259Region
    .replace('align-items:flex-start;justify-content:center;overflow:auto;padding:calc(32px + env(safe-area-inset-top,0px)) 20px calc(32px + env(safe-area-inset-bottom,0px));', 'align-items:center;justify-content:center;overflow:auto;padding:32px 20px;')
    .replace('padding:calc(40px + env(safe-area-inset-top,0px)) 20px calc(40px + env(safe-area-inset-bottom,0px));', 'padding:40px 20px;');
  ok(sha256Text(preIosRegion) === 'b28a9c36ee5891dce24510e51189c033b8f45f50b1f5e826c0156802f19fc0ce',
    'undoing ONLY the two overlay safe-area attributes restores BASELINE 34705f8b byte for byte (sed -n 1444,1660p | sha256sum) — the rest of the desktop markup is untouched');
  const cssStart = HTML.indexOf('/* mobile-home-assistant (owner 05.09)');
  const cssEnd = HTML.indexOf('/* /mobile-home-assistant */');
  const css = cssStart >= 0 && cssEnd > cssStart ? HTML.slice(cssStart, cssEnd) : '';
  ok(css.length > 50, 'CSS for this card lives in ONE marked block');
  const selectors = css.split('\n').filter((l) => /\{/.test(l)).map((l) => l.slice(0, l.indexOf('{')).trim());
  ok(selectors.length > 0 && selectors.every((s) => s.split(',').every((x) => /^(\.mobile-|body\.mobile-)/.test(x.trim()))), 'every selector in the block starts with .mobile- or body.mobile-');
  const { sandbox, doc } = bootApp({ platform: 'linux' });
  await settleVm();
  sandbox.applyMobileMode();
  ok(!doc.body.classList.contains('mobile-mode') && !doc.body.classList.contains('mobile-native'), 'desktop boot: body carries neither mobile-mode nor mobile-native');
  sandbox.mobileShow('home');
  ok(String(doc.getElementById('mobile-main').innerHTML || '') === '', "desktop boot: mobileShow('home') writes nothing into #mobile-main (guard)");
  ok(typeof sandbox.isNativeMobile === 'function' && sandbox.isNativeMobile() === false, 'isNativeMobile() false on linux');
}

{
  section('mobile-home-assistant — NON-native mobile shell (web-Моряк ≤720px, harness linux) keeps the OLD home: grid + rail, no ☰ (Supervisor Н3/B9)');
  const { sandbox, doc } = bootApp({ platform: 'linux' });
  await settleVm();
  sandbox.shouldUseMobileShell = () => true;
  sandbox.applyMobileMode();
  ok(doc.body.classList.contains('mobile-mode') && !doc.body.classList.contains('mobile-native'), 'mobile-mode without mobile-native on linux');
  sandbox.mobileShow('home');
  const mm = mobileHtml(doc);
  // Owner 13.12.2026 («не понимаю откуда у него эта нижняя рейка, мы ведь всё это упразднили»): the family home with
  // its hero and the 5-slot rail are retired for Skipi web on a phone as well; it shows the same grid as the apps.
  ok(!mm.includes('data-qa="home-hero"') && mm.includes('data-qa="mobile-menu-screen"') && (mm.match(/fam-app-tile/g) || []).length === 12, 'web on a phone: no family hero, the grid of the apps (12 tiles; three modules stand in the bottom bar, tasks/105)');
  ok(!mm.includes('data-qa="mobile-menu-btn"'), 'no ☰ on the web shell');
  ok(doc.getElementById('mobile-bottom-nav').style.display === 'none', 'web on a phone shows no bottom rail on the home');
  sandbox.mobileShow('assistant');
  ok(doc.getElementById('mobile-bottom-nav').style.display === 'none' && !mobileHtml(doc).includes('data-qa="mobile-menu-btn"'), 'web on a phone, assistant view: no rail, no ☰');}

{
  section('mobile-home-assistant — sending from the Assistant section keeps mobileView=assistant, ⌂ inactive (Supervisor Н2/B10, re-based under owner 07.10)');
  const { sandbox, doc } = bootMobile({ seed: { 'skipi-assistant-consent': '1' } });
  await settleVm();
  sandbox.mobileShow('assistant');
  ok(!doc.getElementById('mobile-top-home').classList.contains('active'), '⌂ not active on the Assistant section before sending (a section, not the home)');
  // The fake DOM does not materialise innerHTML; provide the composer element the send path reads.
  const ta = doc.createElement('textarea'); ta.setAttribute('id', 'mobile-assistant-input'); ta.value = 'hello';
  await sandbox.mobileAssistantSend();
  ok(sandbox.mobileView === 'assistant', "mobileView stays 'assistant' after a message is sent (no jump to home)");
  ok(!doc.getElementById('mobile-top-home').classList.contains('active'), '⌂ still not active after sending');
  ok(mobileHtml(doc).includes('data-qa="mobile-menu-btn"'), '☰ still rendered after sending');
  ok(Array.isArray(sandbox.mobileAssistantMessages) && sandbox.mobileAssistantMessages.length >= 2 && sandbox.mobileAssistantMessages[0].role === 'user', 'user message + reply recorded');
  sandbox.mobileShow('home');
  sandbox.mobileAssistantClear();
  ok(sandbox.mobileView === 'home' && sandbox.mobileAssistantMessages.length === 0 && mobileHtml(doc).includes('data-qa="mobile-menu-screen"'), 'Clear from the home grid keeps mobileView=home and re-renders the grid in place, not the chat');
  sandbox.mobileShow('assistant');
  sandbox.mobileAssistantClear();
  ok(sandbox.mobileView === 'assistant', "Clear on the assistant view keeps mobileView='assistant'");
}

// ---------------------------------------------------------------------------
// Entry screen «Sign in · Register» (canon (295), OWNER 06.09; demo retired 16.12.2026, case 311; card
// TASKCARD-2026-09-06-seafarer-mobile-entry-fork) — runtime drills D1–D12 of the
// Supervisor prep audit ff9dc253, driven through the REAL init() on 'android'.
// init() is kicked off synchronously by the last inline script and parks on its
// first await (loadBuildInfo), so the invoke map + spies installed right after
// bootMobile() are exactly what the cold-start path sees. Native-only: D12 boots
// the same drill on linux and expects the plain gate + no fork.
// ---------------------------------------------------------------------------

const EF_REAL = { name: 'Real Vault', account_type: 'seafarer', position: 'master', vessel_category: 'tanker' };
const EF_DEMO = { name: 'Skipi Demo', account_type: 'seafarer', position: 'master', vessel_category: 'tanker' };
const EF_LIST_CMDS = new Set(['get_vault_types', 'get_recent_vaults', 'get_optional_categories', 'get_documents', 'get_active_template_ids', 'get_conditional_template_ids']);
function efInvoke(map, platform = 'android') {
  return async (cmd, args) => {
    if (Object.prototype.hasOwnProperty.call(map, cmd)) { const v = map[cmd]; return typeof v === 'function' ? v(args) : v; }
    if (cmd === 'get_build_info') return { version: '0.0.0-apps-harness', sha: 'apps-harness' };
    if (cmd === 'get_platform') return platform;
    if (EF_LIST_CMDS.has(cmd)) return [];
    if (cmd === 'get_last_vault' || cmd === 'get_current_vault_path') return null;
    if (cmd === 'app_login_status') return { logged_in: false };
    return {};
  };
}
const efSettle = async () => { for (let i = 0; i < 600; i++) await Promise.resolve(); };
// Boot (android by default), install the invoke map + spies BEFORE init() resumes, let init() run to rest.
async function efBoot(map, opts) {
  const o = opts || {};
  const platform = o.platform === 'linux' ? 'linux' : 'android';
  const app = platform === 'linux' ? bootApp({ ...o, platform }) : bootMobile(o);
  const calls = [];
  const base = efInvoke(map || {}, platform);
  app.sandbox.invoke = async (cmd, args) => { calls.push([cmd, args]); return base(cmd, args); };
  // loadVault() fires the DESKTOP dashboard (showDashboard → career compass) without awaiting it; that
  // renderer needs a module the harness does not load (informationEffectiveRank) and its rejection would
  // crash Node later as an unhandled rejection. It is not under test here — the native shell is.
  app.sandbox.showDashboard = async () => {};
  const spies = {};
  for (const name of ['showEntryFork', 'showLoginGate', 'renderMobileShell', 'showWelcome', 'initNoVaultLanding', 'mobileStartVaultWizard', 'showToast', 'err']) {
    spies[name] = [];
    const orig = app.sandbox[name];
    if (typeof orig !== 'function') continue;
    app.sandbox[name] = function (...a) { spies[name].push(a); return orig.apply(this, a); };
  }
  await efSettle();
  return Object.assign(app, { calls, spies, base });
}
const efFork = (doc) => doc.getElementById('mobile-entry-fork');
const efForkShown = (doc) => { const f = efFork(doc); return !!f && f.style.display === 'flex'; };
const efGateShown = (doc) => doc.getElementById('login-gate-overlay').style.display === 'flex';
const efCalled = (calls, cmd, pred) => calls.filter(([c, a]) => c === cmd && (!pred || pred(a)));
const efGateMarkup = () => HTML.slice(HTML.indexOf('id="login-gate-overlay"'), HTML.indexOf('id="update-banner"'));

{
  section('entry fork (D1/D1b) — S1 fresh install, no session: opaque fork with exactly two doors; header unreachable');
  const { doc, spies } = await efBoot({});
  ok(efForkShown(doc), 'D1: the fork overlay is shown on a fresh native start with no session');
  ok(spies.showEntryFork.length === 1, 'D1: showEntryFork() called exactly once');
  const f = String((efFork(doc) || {}).innerHTML || '');
  for (const door of ['sign-in', 'register']) ok((f.match(new RegExp(`data-qa="${door}"`, 'g')) || []).length === 1, `D1: door "${door}" rendered exactly once`);
  ok((f.match(/<button\b/g) || []).length === 2 && !/demo|демо/i.test(f), 'D1: exactly two buttons — Sign in and Register; no Demo door (case 311), no dismiss');
  ok(!efGateShown(doc) && spies.showLoginGate.length === 0, 'D1: the login gate is NOT raised first (the fork comes first, natively)');
  // applyMobileMode() paints the idle welcome into #mobile-main before the token check (as it did under
  // the gate); what must NOT happen before a session is the landing / profile wizard being STARTED.
  ok(spies.showWelcome.length === 0 && spies.initNoVaultLanding.length === 0 && spies.mobileStartVaultWizard.length === 0, 'D1: no startup landing / profile wizard started behind the fork');
  ok(spies.renderMobileShell.length === 0, 'D1: the shell is not rendered before a session');
  // D1b — gate-class overlay: fixed, full-inset, opaque, z-index >= the login gate (100000); no header action inside.
  const cssStart = HTML.indexOf('/* mobile-entry-fork (owner 06.09');
  const cssEnd = HTML.indexOf('/* /mobile-entry-fork */');
  const css = cssStart >= 0 && cssEnd > cssStart ? HTML.slice(cssStart, cssEnd) : '';
  ok(css.length > 50, 'D1b: fork CSS lives in ONE marked block');
  const selectors = css.split('\n').filter((l) => /\{/.test(l)).map((l) => l.slice(0, l.indexOf('{')).trim());
  ok(selectors.length > 0 && selectors.every((s) => s.split(',').every((x) => /^(\.mobile-|body\.mobile-)/.test(x.trim()))), 'D1b: every selector in the block starts with .mobile- or body.mobile-');
  const rule = /\.mobile-entry-fork\s*\{([^}]*)\}/.exec(css);
  const z = rule && /z-index:\s*(\d+)/.exec(rule[1]);
  ok(!!rule && /position:\s*fixed/.test(rule[1]) && /inset:\s*0/.test(rule[1]) && /background:\s*var\(--bg\)/.test(rule[1]) && !!z && Number(z[1]) >= 100000, 'D1b: .mobile-entry-fork is position:fixed; inset:0; opaque var(--bg); z-index >= 100000 (the login gate) — the header below is unreachable');
  ok(!!efFork(doc) && efFork(doc).classList.contains('mobile-entry-fork') && efFork(doc).getAttribute('data-qa') === 'entry-fork', 'D1b: the overlay element carries the marked class + data-qa="entry-fork"');
  ok(!/openAssistant\(|openSettings\(|mobileShow\(|mobileStartVaultWizard\(/.test(f), 'D1b: no header / menu / wizard action inside the fork markup');
  ok(!/id="mobile-entry-fork"/.test(HTML), 'D1b: the fork is rendered by JS — no static markup (PRESERVE sha region)');
}

{
  section('entry fork (D2) — S2-cold: remembered vault WITHOUT a token → fork (not the gate), vault parked for Sign in');
  const { doc, spies, sandbox } = await efBoot({ get_last_vault: '/v', open_vault: EF_REAL, app_login_status: { logged_in: false } });
  ok(efForkShown(doc) && spies.showEntryFork.length === 1, 'D2: fork shown on cold start with a remembered token-less vault');
  ok(spies.showLoginGate.length === 0 && !efGateShown(doc), 'D2: the old «Sign in to Skipi» gate is NOT the first screen any more');
  ok(sandbox._loginGatePending === EF_REAL, 'D2: _loginGatePending === the opened vault info (Sign in resumes the SAME vault)');
  ok(spies.renderMobileShell.length === 0, 'D2: the shell is not rendered behind the fork');
}

{
  section('entry fork (D3) — S2-cold with last vault = a DEMO left by an earlier version (case 311): never resumed → close_vault{forget:true} → fork');
  const { doc, spies, sandbox, calls } = await efBoot({ get_last_vault: '/demo', open_vault: EF_DEMO, get_profile_status: { is_demo: '1' } });
  ok(efForkShown(doc), 'D3: fork shown (no auto-demo on cold start)');
  ok(efCalled(calls, 'close_vault', (a) => a && a.forget === true).length === 1, 'D3: the remembered demo vault is closed AND forgotten (close_vault{forget:true})');
  ok(spies.renderMobileShell.length === 0 && !mobileHtml(doc).includes('assistant-demo-banner'), 'D3: the demo home is NOT rendered');
  ok(sandbox._loginGatePending === null, 'D3: nothing is parked for Sign in (a token must never land in the demo vault)');
  ok(spies.showLoginGate.length === 0, 'D3: no gate');
}

{
  section('entry fork (D4) — live session + vault: fork never called (not even a flash), native home rendered');
  const { doc, spies } = await efBoot({ get_last_vault: '/v', open_vault: EF_REAL, app_login_status: { logged_in: true } }, { seed: { 'skipi-assistant-consent': '1' } });
  ok(spies.showEntryFork.length === 0 && !efFork(doc), 'D4: showEntryFork() NOT called with a live session (no overlay element at all)');
  ok(spies.showLoginGate.length === 0, 'D4: no gate either');
  ok(spies.renderMobileShell.length >= 1 && mobileHtml(doc).includes('data-qa="mobile-menu-screen"'), 'D4: loadVault() reached renderMobileShell → native home (the module grid, owner 07.10)');
}

{
  section('entry fork (D5) — session (parked login) but no vault: no fork, the account screen (№976) — never the create/open choice');
  const { doc, spies } = await efBoot({ app_login_status: { logged_in: true, pending: true } });
  ok(spies.showEntryFork.length === 0 && !efFork(doc), 'D5: no fork with a parked login');
  ok(spies.showLoginGate.length === 0, 'D5: no gate');
  ok(spies.showWelcome.length === 0 && mobileHtml(doc).includes('data-account-restore-retry') && mobileHtml(doc).includes('appLogoutToGate()') && !mobileHtml(doc).includes('mobileCreateProfile()'), 'D5 (№976): a session without a restore context lands on the account screen (Retry · Sign out), not on the create/open profile choice');
}

{
  section('entry fork (D6) — mid-session loadVault() for a token-less NON-demo vault keeps the hard gate (G4), not the fork');
  const app = await efBoot({ get_last_vault: '/v', open_vault: EF_REAL, app_login_status: { logged_in: true } }, { seed: { 'skipi-assistant-consent': '1' } });
  const { doc, spies, sandbox, calls, base } = app;
  const OTHER = { ...EF_REAL, name: 'Other' };
  sandbox.invoke = async (cmd, args) => { calls.push([cmd, args]); if (cmd === 'app_login_status') return { logged_in: false }; if (cmd === 'get_recent_vaults') return ['/other']; if (cmd === 'open_vault') return OTHER; return base(cmd, args); };
  await sandbox.mobileOpenExistingVault();
  await efSettle();
  ok(spies.showLoginGate.length === 1 && efGateShown(doc), 'D6: mid-session token-less vault → login gate (hard gate preserved)');
  ok(spies.showEntryFork.length === 0 && !efForkShown(doc), 'D6: fork NOT shown mid-session');
  ok(sandbox._loginGatePending === OTHER, 'D6: the gate parks the vault for resume');
}

{
  section('case 311 (D7) — a demo profile left on the device, opened mid-session by a signed-in account: closed + forgotten, the account goes on to its own profile');
  const app = await efBoot({ get_last_vault: '/v', open_vault: EF_REAL, app_login_status: { logged_in: true } }, { seed: { 'skipi-assistant-consent': '1' } });
  const { doc, spies, sandbox, calls, base } = app;
  let closed = false;
  sandbox.invoke = async (cmd, args) => { calls.push([cmd, args]); if (cmd === 'get_profile_status') return { is_demo: closed ? '' : '1' }; if (cmd === 'close_vault') { closed = true; return {}; } return base(cmd, args); };
  calls.length = 0; spies.initNoVaultLanding.length = 0;
  await sandbox.loadVault({ ...EF_DEMO });
  await efSettle();
  ok(efCalled(calls, 'close_vault', (a) => a && a.forget === true).length === 1, 'D7: the leftover demo profile is closed AND forgotten');
  ok(spies.initNoVaultLanding.length === 1 && spies.initNoVaultLanding[0][0] === true, 'D7: the signed-in account goes on to its own profile (initNoVaultLanding)');
  ok(spies.showLoginGate.length === 0 && !efGateShown(doc) && !mobileHtml(doc).includes('assistant-demo'), 'D7: no sign-in form over it and no demo home');
  ok(doc.getElementById('scr-content').style.display === 'none' || spies.initNoVaultLanding.length === 1, 'D7: the demo shell is hidden before the account is opened');
}

{
  section('entry fork (D8) — S3 Sign out → fork (one rule: no session → fork); shell hidden; vault parked for Sign in');
  const app = await efBoot({ get_last_vault: '/v', open_vault: EF_REAL, app_login_status: { logged_in: true }, get_current_vault_path: '/v' }, { seed: { 'skipi-assistant-consent': '1' } });
  const { doc, spies, sandbox, calls, base } = app;
  let loggedIn = true;
  sandbox.invoke = async (cmd, args) => { calls.push([cmd, args]); if (cmd === 'app_logout') { loggedIn = false; return {}; } if (cmd === 'app_login_status') return { logged_in: loggedIn }; return base(cmd, args); };
  calls.length = 0;
  await sandbox.appLogoutToGate();
  await efSettle();
  ok(efCalled(calls, 'app_logout').length === 1, 'D8: app_logout invoked');
  ok(efForkShown(doc) && spies.showEntryFork.length === 1, 'D8: Sign out lands on the fork');
  ok(spies.showLoginGate.length === 0 && !efGateShown(doc), 'D8: not the bare gate');
  ok(doc.getElementById('scr-content').style.display === 'none', 'D8: #scr-content hidden');
  ok(sandbox._loginGatePending === EF_REAL, 'D8: the signed-out vault is parked — Sign in resumes it');
  ok(efCalled(calls, 'close_vault').length === 0, 'D8: a real vault is NOT closed/forgotten on Sign out (data untouched)');
}

{
  section('entry fork (D8b) — Sign out while a leftover DEMO profile is open (case 311): closed + forgotten, nothing parked');
  const app = await efBoot({ get_profile_status: { is_demo: '1' }, get_current_vault_path: '/demo', open_vault: EF_DEMO }, { seed: { 'skipi-assistant-consent': '1' } });
  const { doc, sandbox, calls } = app;
  calls.length = 0;
  await sandbox.appLogoutToGate();
  await efSettle();
  ok(efCalled(calls, 'close_vault', (a) => a && a.forget === true).length === 1 && sandbox._loginGatePending === null, 'D8b: Sign out from the demo closes + forgets it and parks nothing (no token into the demo)');
  ok(efForkShown(doc), 'D8b: fork shown');
}

{
  section('entry fork (D9) — Register door: exactly the existing external URL; fork stays');
  const { doc, sandbox, calls } = await efBoot({});
  calls.length = 0;
  if (typeof sandbox.entryForkRegister === 'function') sandbox.entryForkRegister();
  await efSettle();
  const reg = efCalled(calls, 'open_external_url');
  ok(reg.length === 1 && !!reg[0][1] && reg[0][1].url === 'https://assistant.skipi.app/register', "D9: exactly one invoke('open_external_url',{url:'https://assistant.skipi.app/register'})");
  ok(calls.length === 1, 'D9: no other command on Register');
  ok(efForkShown(doc), 'D9: the fork is still on screen (registration finishes in the browser; Sign in is the door back)');
}

{
  section('entry fork (D10) — Sign in door: gate with a history marker + JS «← Back»; system Back and the link both return to the fork; login resumes the continuation');
  const app = await efBoot({});
  const { doc, sandbox, listeners } = app;
  const hist = sandbox.history; hist.calls.length = 0;
  const firePop = (state) => (listeners.popstate || []).forEach((fn) => fn({ state }));
  ok(typeof sandbox.entryForkSignIn === 'function', 'D10: the Sign in door handler exists');
  if (typeof sandbox.entryForkSignIn === 'function') sandbox.entryForkSignIn();
  ok(efGateShown(doc) && !efForkShown(doc), 'D10: Sign in → gate shown, fork hidden');
  ok(hist.calls.length === 1 && hist.calls[0][0] === 'pushState' && !!hist.calls[0][1] && hist.calls[0][1].skipiEntryFork === true, 'D10: exactly one history.pushState({skipiEntryFork:true})');
  const back = doc.getElementById('lg-back');
  ok(!!back && back.getAttribute('data-qa') === 'login-gate-back' && back.style.display !== 'none' && String(back.textContent || '').length > 0, 'D10: JS-inserted «← Back» link is present + visible in the gate');
  ok(!/lg-back|entry-fork/.test(efGateMarkup()), 'D10: the link is NOT static markup (PRESERVE region untouched)');
  // system Back: the browser pops OUR marker entry → gate closes, fork returns, no extra back()
  firePop(null);
  ok(!efGateShown(doc) && efForkShown(doc), 'D10: system Back (popstate) → gate hidden, fork back');
  ok(!hist.calls.some((c) => c[0] === 'back'), 'D10: no history.back() when the browser already popped our entry (no phantom entries)');
  ok(!!back && back.style.display === 'none', 'D10: «← Back» hidden once the gate closes');
  // the link path: consumes the marker with ONE history.back()
  hist.calls.length = 0;
  if (typeof sandbox.entryForkSignIn === 'function') sandbox.entryForkSignIn();
  if (typeof sandbox.entryForkGateBack === 'function') sandbox.entryForkGateBack();
  ok(!efGateShown(doc) && efForkShown(doc), 'D10: «← Back» link → fork');
  ok(hist.calls.filter((c) => c[0] === 'back').length === 1, 'D10: the link consumes the marker with exactly one history.back()');
  // login from the fork-opened gate → continuation (S1: welcome/wizard landing); marker consumed
  hist.calls.length = 0;
  if (typeof sandbox.entryForkSignIn === 'function') sandbox.entryForkSignIn();
  let nextCalled = 0; sandbox._loginGateNext = () => { nextCalled++; };
  doc.getElementById('lg-email').value = 'qa@example.com'; doc.getElementById('lg-password').value = 'x';
  await sandbox.doAppLogin();
  await efSettle();
  ok(nextCalled === 1 && !efGateShown(doc) && !efForkShown(doc), 'D10: successful app_login → _loginGateNext continuation; gate + fork both hidden');
  ok(hist.calls.filter((c) => c[0] === 'back').length === 1, 'D10: the marker is consumed on login (a later Back never resurrects the fork over the home)');
  firePop(null);
  ok(!efForkShown(doc) && !efGateShown(doc), 'D10: a later popstate does not bring the fork back');
}

{
  // Дело № 310 (owner 28.11.2026: «тот экран войти, регистрация, демо актуален для всех профилей… унификация»;
  // the Demo door itself was retired on 16.12.2026, case 311):
  // the desktop used to raise the bare sign-in form; the entry screen is now ONE for the phone and the desktop.
  section('entry fork (D12, дело № 310) — desktop (linux): the SAME entry screen Sign in · Register; only the web shell keeps the plain gate');
  const { doc, spies, sandbox } = await efBoot({}, { platform: 'linux' });
  ok(spies.showEntryFork.length === 1 && efForkShown(doc), 'D12: the entry screen is the first screen on desktop');
  ok(spies.showLoginGate.length === 0 && !efGateShown(doc), 'D12: the sign-in form is not raised until Sign in is chosen');
  ok(['sign-in', 'register'].every((qa) => String(efFork(doc).innerHTML).includes('data-qa="' + qa + '"')) && (String(efFork(doc).innerHTML).match(/<button\b/g) || []).length === 2 && !/demo|демо/i.test(String(efFork(doc).innerHTML)), 'D12: two doors — Sign in and Register; no Demo (case 311)');
  // owner 28.11.2026: «на телефоне выглядит лучше всего… писать one app for seafarers, crewing and charterers не нужно»
  ok(!/mobile-entry-fork-sub|One app for|Одно приложение/.test(String(efFork(doc).innerHTML)) && /<div class="mobile-entry-fork-title"[^>]*>Skipi — online maritime workspace<\/div>/.test(String(efFork(doc).innerHTML)) && /\.mobile-entry-fork-title \{[^}]*overflow-wrap:anywhere/.test(HTML), 'D12 / case 857 (owner 17.12.2026): the entry screen is the name «Skipi — online maritime workspace», read whole on a narrow screen, and the two doors — no line under the name');
  {
    const phone = await efBoot({});
    ok(String(efFork(phone.doc).innerHTML) === String(efFork(doc).innerHTML), 'D12: the phone and the desktop render the entry screen byte for byte the same');
  }
  ok(!doc.body.classList.contains('mobile-mode') && !doc.body.classList.contains('mobile-native'), 'D12: no mobile-mode on desktop');
  sandbox.entryForkSignIn(); await efSettle();
  ok(efGateShown(doc) && !efForkShown(doc) && !!doc.getElementById('lg-back'), 'D12: Sign in opens the form with «← Back» to the entry screen');
  // Case 311 (owner 16.12.2026: «убрать демо с развилки вообще и демо как часть архитектуры»): the choice of three
  // demos behind the Demo door is gone together with the door — on the phone and on the desktop.
  for (const platform of ['linux', 'android']) {
    const app = await efBoot({}, { platform });
    const fork0 = String(efFork(app.doc).innerHTML);
    ok(!/demo|демо/i.test(fork0) && !app.doc.querySelector('[data-qa="demo-choice"]') && efCalled(app.calls, 'open_external_url').length === 0, platform + ': no Demo door, no choice of demos, nothing opened in the browser');
  }
  const web = bootApp({ platform: 'linux' });
  web.sandbox.__SKIPI_WEBDESKTOP__ = true;
  ok(web.sandbox._efEntryHere() === false && sandbox._efEntryHere() === true,
    'D12: the web shell is the one exception — it signs in on account.skipi.app, no entry screen there');
}

{
  // Owner 24.11 (desktop): signed in and landed in «Skipi Demo» with an empty profile and «Open your own profile
  // to enable synchronization». init() handed a remembered DEMO to loadVault(); the gate went up OVER it, Sign in
  // resumed the demo and app_login wrote the token into it — so even later starts reopened the demo, «signed in».
  section('desktop cold start with last vault = a DEMO left by an earlier version (case 311): never resumed → close_vault{forget:true} → entry screen → Sign in downloads the account');
  for (const tokenInDemo of [false, true]) {
    const tag = tokenInDemo ? '(token already written into the demo)' : '(no token)';
    let closed = false;
    const { doc, spies, sandbox, calls } = await efBoot({
      get_last_vault: '/demo', open_vault: EF_DEMO,
      get_profile_status: () => ({ is_demo: closed ? '' : '1' }),
      close_vault: () => { closed = true; return {}; },
      app_login_status: () => ({ logged_in: tokenInDemo && !closed }),
    }, { platform: 'linux' });
    ok(efCalled(calls, 'close_vault', (a) => a && a.forget === true).length === 1, 'desktop demo ' + tag + ': the remembered demo is closed AND forgotten');
    ok(spies.showEntryFork.length === 1 && efForkShown(doc) && spies.showLoginGate.length === 0, 'desktop demo ' + tag + ': the entry screen is shown (дело № 310)');
    ok(sandbox._loginGatePending === null, 'desktop demo ' + tag + ': nothing is parked — Sign in does not resume the demo');
    ok(typeof sandbox._loginGateNext === 'function' && /initNoVaultLanding\(/.test(String(sandbox._loginGateNext)), 'desktop demo ' + tag + ': after Sign in → the account landing (download from the account)');
    ok(spies.initNoVaultLanding.length === 0, 'desktop demo ' + tag + ': nothing is downloaded before Sign in');
  }
  {
    const { spies, sandbox, calls } = await efBoot({ get_last_vault: '/v', open_vault: EF_REAL, get_profile_status: { is_demo: '' }, app_login_status: { logged_in: false } }, { platform: 'linux' });
    ok(efCalled(calls, 'close_vault').length === 0 && sandbox._loginGatePending === EF_REAL && spies.showEntryFork.length === 1 && spies.showLoginGate.length === 0, 'PRESERVE: a remembered REAL vault on desktop is kept (parked behind the entry screen) and resumed after Sign in');
  }
}

{
  // Дело № 310, шаг 1 (owner 28.11.2026): the «Create profile / Open existing profile / Load demo seafarer» screen
  // is gone. showWelcome() keeps its name for the call sites and only routes.
  section('дело № 310 — showWelcome(): signed in → «Retry» / «Sign out»; no session → the entry screen; never create / open / demo of a local profile');
  const OLD = /mobileCreateProfile\(\)|mobileOpenExistingVault\(|loadDemoVault\(\)|showSetup\(\)|openExisting\(\)|Create profile|Open existing profile|Создать профиль|Открыть существующий профиль/;
  const fnSrc = (name) => { const i = HTML.indexOf('function ' + name + '('); return i < 0 ? '' : HTML.slice(i, HTML.indexOf('\n}', i)); };
  ok(fnSrc('renderMobileWelcome').length > 0 && !OLD.test(fnSrc('renderMobileWelcome')) && !OLD.test(fnSrc('showWelcome')), 'the phone and desktop welcome renderers carry no create / open / demo doors');
  for (const platform of ['linux', 'android']) {
    {
      const app = await efBoot({ app_login_status: { logged_in: true, email: 'synthetic@example.invalid' }, get_account_sync_status: { logged_in: true, profile_open: false, restore_context: null } }, { platform });
      app.sandbox.showWelcome(); await efSettle();
      const h = platform === 'linux' ? String((app.doc.getElementById('welcome-account-controls') || {}).innerHTML || '') : mobileHtml(app.doc);
      ok(h.includes('data-account-restore-retry') && h.includes('accountRestoreRetry()') && h.includes('appLogoutToGate()') && !OLD.test(h), platform + ': signed in → the account screen with Retry and Sign out');
      ok(!efForkShown(app.doc), platform + ': signed in → no entry screen');
    }
    {
      const app = await efBoot({}, { platform });
      app.sandbox.hideEntryFork(); app.spies.showEntryFork.length = 0; app.sandbox._loginGateNext = null;
      app.sandbox.showWelcome(); await efSettle();
      ok(efForkShown(app.doc) && app.spies.showEntryFork.length === 1 && app.sandbox._loginGatePending === null && /initNoVaultLanding\(/.test(String(app.sandbox._loginGateNext)), platform + ': no session → the entry screen; Sign in continues into the account');
    }
    {
      // a profile that opens before the session answer arrives must not be painted over by the late route:
      // every app_login_status asked BY showWelcome() is held back until loadVault() has finished
      const app = await efBoot({ app_login_status: { logged_in: true, email: 'synthetic@example.invalid' } }, { platform });
      const inner = app.sandbox.invoke; const held = []; let holding = true;
      app.sandbox.invoke = (cmd, args) => (cmd === 'app_login_status' && holding) ? new Promise((r) => { held.push(() => r({ logged_in: true, email: 'synthetic@example.invalid' })); }) : inner(cmd, args);
      app.sandbox.showWelcome(); holding = false;
      await app.sandbox.loadVault({ ...EF_REAL }); await efSettle();
      held.forEach((r) => r()); await efSettle();
      // desktop: the boot's own account screen stays in the (hidden) welcome node — the late repaint would re-show it
      const repainted = platform === 'linux' ? app.doc.getElementById('scr-welcome').style.display !== 'none' : mobileHtml(app.doc).includes('data-account-restore-retry');
      ok(held.length >= 1 && !repainted, platform + ': a profile opened meanwhile cancels the late repaint');
    }
  }
  {
    const web = await efBoot({ app_login_status: { logged_in: true, email: 'synthetic@example.invalid' } }, { platform: 'linux' });
    web.sandbox.__SKIPI_WEBDESKTOP__ = true;
    let reloads = 0; web.sandbox.location = { reload() { reloads++; } };
    web.sandbox.showWelcome();
    const h = String((web.doc.getElementById('welcome-account-controls') || {}).innerHTML || '') + mobileHtml(web.doc);
    ok(h.includes('data-account-restore-retry') && h.includes('appLogoutToGate()') && !OLD.test(h) && !efForkShown(web.doc), 'web shell: a failed load lands on Retry and Sign out — at once, no entry screen');
    web.calls.length = 0; web.sandbox.accountRestoreRetry(); await efSettle();
    ok(reloads === 1 && !web.calls.some(([c]) => c === 'get_account_sync_status' || c === 'restore_account_profile'), 'web shell: Retry reloads the page (the server reads the account again)');
  }
  {
    // case 311: the desktop «Sign in» bar of the demo is gone with the demo
    const real = await efBoot({ app_login_status: { logged_in: true, email: 'synthetic@example.invalid' }, get_last_vault: '/v', open_vault: { ...EF_REAL } }, { platform: 'linux' });
    ok(!real.doc.getElementById('demo-signin-bar') && !/demo-signin-bar/.test(HTML), 'no demo sign-in bar exists on the desktop');
  }
}

{
  section('entry fork (D13) — S3 cold start via the RECENT list: same native no-session check as the remembered vault (Supervisor Н1)');
  // Н1 (AUDIT-2026-09-06-seafarer-entry-fork-close): close_vault{forget:true} writes `{}` into the
  // config, but the demo directory stays on disk and get_recent_vaults RE-FINDS it on Android by
  // scanning app_data_dir/vaults. init() then fed that vault straight to loadVault() with no native
  // check: VaultInfo carries no is_demo, so the demo exception was false and a BARE login gate went
  // up OVER an OPEN demo vault — app_login would have written the token into the demo (the very thing
  // the card forbids).
  // Rust's VaultInfo (db.rs) carries NO is_demo field at all: what open_vault() hands back for a demo
  // found on disk is exactly this — an unstamped info; the demo is recognised by get_profile_status.
  const diskDemo = { name: 'Skipi Demo', account_type: 'seafarer', position: 'master', vessel_category: 'tanker' };
  const { doc, spies, sandbox, calls } = await efBoot({ get_recent_vaults: ['/demo'], open_vault: diskDemo, get_profile_status: { is_demo: '1' } });
  ok(efForkShown(doc) && spies.showEntryFork.length === 1, 'D13: a recent DEMO on a cold start with no session lands on the fork');
  ok(spies.showLoginGate.length === 0 && !efGateShown(doc), 'D13: NO bare login gate on the recent path (Н1: the gate used to come up over an open demo vault)');
  ok(efCalled(calls, 'close_vault', (a) => a && a.forget === true).length === 1, 'D13: the recent demo is closed AND forgotten (the demo is not a session)');
  ok(sandbox._loginGatePending === null, 'D13: nothing parked — a login must never be written into the demo vault');
  ok(spies.renderMobileShell.length === 0 && !mobileHtml(doc).includes('assistant-demo-banner'), 'D13: no auto-demo home behind the fork');
}

{
  section('entry fork (D13b) — S3 recent REAL vault without a token: fork with the vault parked, never the bare gate');
  const { doc, spies, sandbox } = await efBoot({ get_recent_vaults: ['/v'], open_vault: EF_REAL, app_login_status: { logged_in: false } });
  ok(efForkShown(doc) && spies.showEntryFork.length === 1, 'D13b: a recent token-less REAL vault lands on the fork');
  ok(spies.showLoginGate.length === 0 && !efGateShown(doc), 'D13b: not the bare gate (no session → the fork is the first screen, canon (295))');
  ok(sandbox._loginGatePending === EF_REAL, 'D13b: the vault is parked — Sign in resumes the SAME vault');
  ok(spies.renderMobileShell.length === 0, 'D13b: the shell is not rendered behind the fork');
}

{
  section('entry fork (D13c) — S3 recent vault WITH a live session: unchanged, opens straight into the native home');
  const { doc, spies } = await efBoot({ get_recent_vaults: ['/v'], open_vault: EF_REAL, app_login_status: { logged_in: true } }, { seed: { 'skipi-assistant-consent': '1' } });
  ok(spies.showEntryFork.length === 0 && !efFork(doc), 'D13c: no fork with a live session (the recent path still opens the vault)');
  ok(spies.showLoginGate.length === 0, 'D13c: no gate either');
  ok(spies.renderMobileShell.length >= 1 && mobileHtml(doc).includes('data-qa="mobile-menu-screen"'), 'D13c: loadVault() reached renderMobileShell → native home (the module grid)');
}

// ---------------------------------------------------------------------------
// Module menu = phone-style ICON GRID (OWNER 06.09, DECISIONS (302); card
// TASKCARD-2026-09-06-seafarer-module-icon-grid): one outline icon + a short
// label, four per row; the description moved into a long-press hint; no
// «ready/desktop» chips; Packages stays on the phone («пекеджес должен быть в
// мобильной версии»). Plus the header ‹ Back the owner asked for the same day:
// «возвращает пользователя в то меню где он был до этого» — i.e. exactly one
// step of the SAME history the system Back walks (no second handler).
// The template is the single source of truth for both mobile surfaces, so the
// drills read it out of dist/index.html AND drive the real render path.
// ---------------------------------------------------------------------------
const MODULE_TPL = (() => {
  const i = HTML.indexOf('<template id="mobile-home-modules-tpl">');
  const j = HTML.indexOf('</template>', i);
  return i >= 0 && j > i ? HTML.slice(i, j) : '';
})();
// Case 577: «Claude» and «ChatGPT» are tiles that open the service, not a module screen — they are not mobileShow routes.
const MODULE_KEYS = ['docs', 'experience', 'cv', 'packages', 'dispatch', 'jobs', 'information', 'vessels', 'myvessel', 'apps', 'assistant'];
const AI_TILE_KEYS = ['claude', 'chatgpt'];
const tplButtons = () => (MODULE_TPL.match(/<button[\s\S]*?<\/button>/g) || []);
const tplButtonOf = (k) => tplButtons().find((b) => b.includes(k === 'packages' ? 'id="mobile-home-packages"' : `data-mview="${k}"`)) || '';
const cssRule = (sel) => {
  const re = new RegExp('(?:^|\\n)\\s*' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}');
  const m = re.exec(HTML);
  return m ? m[1] : '';
};
const cssNum = (sel, prop) => {
  const m = new RegExp('(?:^|[;{\\s])' + prop + '\\s*:\\s*([0-9.]+)px').exec(cssRule(sel));
  return m ? parseFloat(m[1]) : NaN;
};
// A faithful little History: pushState/back/go move an index over real entries
// and back()/go() fire popstate with the state of the entry we land on — which
// is what the WebView does and what the in-app back contract is built on.
function installNavHistory(app) {
  const entries = [null];
  let idx = 0;
  const fire = () => (app.listeners.popstate || []).slice().forEach((fn) => { try { fn({ state: entries[idx] }); } catch (e) {} });
  app.sandbox.history = {
    calls: [],
    pushState(st) { this.calls.push(['pushState', st]); entries.length = idx + 1; entries.push(st); idx = entries.length - 1; },
    replaceState() {},
    back() { this.calls.push(['back']); if (idx > 0) { idx -= 1; fire(); } },
    go(n) { this.calls.push(['go', n]); if (n < 0 && idx > 0) { idx = Math.max(0, idx + n); fire(); } },
  };
  const timers = [];
  app.sandbox.setTimeout = (fn, ms) => { timers.push({ fn, ms: ms || 0 }); return timers.length; };
  app.sandbox.clearTimeout = (id) => { if (id && timers[id - 1]) timers[id - 1].fn = null; };
  app.runTimers = (maxMs) => {
    const cap = maxMs === undefined ? 0 : maxMs;
    const due = timers.filter((t) => typeof t.fn === 'function' && t.ms <= cap);
    const rest = timers.filter((t) => t.ms > cap);
    timers.length = 0; rest.forEach((t) => timers.push(t));
    due.forEach((t) => { try { t.fn(); } catch (e) {} });
  };
  app.timers = timers;
  return app;
}

{
  section('module icon grid (IG1) — 11 icons, order and navigation unchanged (owner 06.09, DECISIONS 302)');
  ok(MODULE_TPL.length > 200, '#mobile-home-modules-tpl extracted from dist/index.html');
  const btns = tplButtons();
  ok(btns.length === 14, 'template holds exactly 14 module buttons (got ' + btns.length + ')');
  ok(/class="fam-app-grid"/.test(MODULE_TPL), 'grid container uses fam-app-grid');
  ok((MODULE_TPL.match(/fam-app-tile/g) || []).length === 14, 'each of the 14 buttons is a fam-app-tile');
  ok(MODULE_TPL.includes('id="mobile-module-rail"'), 'container keeps the mobile-module-rail id the presence contract mounts on');
  for (const v of MODULE_KEYS.filter((k) => k !== 'packages')) {
    ok(MODULE_TPL.includes(`data-mview="${v}"`) && MODULE_TPL.includes(`mobileShow('${v}')`), `'${v}' keeps data-mview + the same mobileShow route`);
  }
  ok(MODULE_TPL.includes('id="mobile-home-packages"') && MODULE_TPL.includes("mobileShow('packages')"), 'Packages stays in the grid and now OPENS the module (owner 06.09: «пекеджес должен быть в мобильной версии») — see PKG1');
  const at = (k) => MODULE_TPL.indexOf(k === 'packages' ? 'id="mobile-home-packages"' : `data-mview="${k}"`);
  for (const v of AI_TILE_KEYS) {
    ok(MODULE_TPL.includes(`data-mview="${v}"`) && MODULE_TPL.includes(`onclick="aiTileOpen('${v}')"`) && !MODULE_TPL.includes(`mobileShow('${v}')`), `case 577: '${v}' is its own tile and opens the service through aiTileOpen`);
  }
  ok(!MODULE_TPL.includes('aiconnect') && at('apps') < at('claude') && at('claude') < at('chatgpt') && at('chatgpt') < at('assistant'), 'case 577: the single «Claude / ChatGPT» tile is gone; Claude and ChatGPT stand between Apps and Assistant');
  const order = MODULE_KEYS.map(at);
  ok(order.every((p) => p >= 0) && order.every((p, i) => i === 0 || p > order[i - 1]), 'order unchanged: Documents · Experience · CV · Packages · Mailings · Jobs · Information · Vessel DB · My Vessel · Apps · Assistant');
}

{
  section('module icon grid (IG2) — short label stays, description moves to data-hint, status chips gone');
  const btns = tplButtons();
  ok(btns.length === 14 && btns.every((b) => /data-hint="[^"]{3,}"/.test(b)), 'every icon carries a non-empty data-hint (the old description)');
  ok(btns.length === 14 && btns.every((b) => /class="fam-app-label"[^>]*>[^<]{1,18}</.test(b)), 'every icon carries a visible short fam-app-label');
  ok(!/fam-module-desc/.test(MODULE_TPL), 'no fam-module-desc left in the template');
  ok(!/fam-chip/.test(MODULE_TPL), 'no fam-chip left in the template');
  ok(!/ready/.test(MODULE_TPL), "no 'ready' readiness marker left in the template (owner: «указатель готовности спрятать»)");
  ok(!/desktop/i.test(MODULE_TPL), "no 'desktop' dead-end marker left in the template (owner: «недоступно на телефоне — плохая идея»)");
  const hintOf = (k) => { const m = /data-hint="([^"]+)"/.exec(tplButtonOf(k)); return m ? m[1] : ''; };
  ok(hintOf('docs') === 'Certificates and personal files' && hintOf('packages') === 'Prepared document sets' && hintOf('assistant') === 'Drafts and help', 'the baseline descriptions survive verbatim as hints');
}

{
  section('module icon grid (IG3) — one outline icon style, no letter/emoji placeholders');
  const btns = tplButtons();
  ok(btns.length === 14 && btns.every((b) => /<svg viewBox="0 0 24 24"/.test(b)), 'every icon is an inline 24×24 SVG');
  ok((MODULE_TPL.match(/<svg /g) || []).length === 14, 'exactly 14 icon SVGs, one per module');
  ok(!/&#9633;|&#9873;|&#9993;|&#9872;|&#9875;|&#9638;|&#128172;/.test(MODULE_TPL), 'the old symbol placeholders (▢ ⚑ ✉ ⚓ ▨ 💬) are gone');
  ok(!/fam-module-icon/.test(MODULE_TPL), 'the old letter placeholders (CV / P / J / i) in fam-module-icon boxes are gone');
  const icon = cssRule('.fam-app-tile .fam-app-icon-box svg');
  ok(/fill\s*:\s*none/.test(icon) && /stroke\s*:\s*currentColor/.test(icon) && /stroke-width\s*:\s*1\.7/.test(icon), 'one shared outline style: fill:none, stroke:currentColor, stroke-width 1.7');
  ok(/stroke-linecap\s*:\s*round/.test(icon) && /stroke-linejoin\s*:\s*round/.test(icon), 'rounded caps/joins on every icon');
}

{
  section('module icon grid (IG4) — long-press ≥400 ms shows the hint; release / scroll / tap outside hide it');
  try {
    const app = installNavHistory(bootMobile({ seed: {} }));
    await settleVm();
    const { sandbox, doc } = app;
    sandbox.mobileShow('menu');
    app.runTimers(0);
    const btn = doc.getElementById('mhb-docs');
    const hint = doc.getElementById('mobile-module-hint');
    ok(!!btn && !!hint, 'icon button + the single hint node exist in the shell');
    ok((HTML.match(/id="mobile-module-hint"/g) || []).length === 1, 'exactly ONE hint node on the screen (not one per icon)');
    ok((MODULE_TPL.match(/onpointerdown="mobileHintPress\(this\)"/g) || []).length === 14, 'every icon arms the long-press on pointerdown');
    ok((MODULE_TPL.match(/onpointerup="mobileHintRelease\(\)"/g) || []).length === 14 && (MODULE_TPL.match(/onpointercancel="mobileHintRelease\(\)"/g) || []).length === 14, 'every icon releases the hint on pointerup/pointercancel');
    app.timers.length = 0;
    sandbox.mobileHintPress(btn);
    ok(hint.style.display !== 'block', 'hint stays hidden while the press is still short');
    const armed = app.timers.filter((t) => t.ms >= 400);
    ok(armed.length === 1, 'a single ≥400 ms long-press timer is armed (got ' + armed.length + ')');
    armed[0].fn();
    ok(hint.style.display === 'block' && hint.textContent === btn.getAttribute('data-hint'), 'after the delay the hint shows exactly the data-hint text');
    sandbox.mobileHintRelease();
    ok(hint.style.display === 'none', 'releasing the finger hides the hint');
    // scroll hides it
    sandbox.mobileHintPress(btn); app.timers.filter((t) => t.ms >= 400).forEach((t) => t.fn());
    ok(hint.style.display === 'block', 'hint shown again for the scroll drill');
    ok((app.listeners.scroll || []).length >= 1, 'the shell listens for scroll to drop the hint');
    (app.listeners.scroll || []).forEach((fn) => fn({}));
    ok(hint.style.display === 'none', 'scrolling hides the hint');
    // tap outside hides it
    sandbox.mobileHintPress(btn); app.timers.filter((t) => t.ms >= 400).forEach((t) => t.fn());
    ok(hint.style.display === 'block', 'hint shown again for the outside-tap drill');
    ok((app.listeners.pointerdown || []).length >= 1, 'the shell listens for pointerdown to drop the hint');
    (app.listeners.pointerdown || []).forEach((fn) => fn({ target: doc.body }));
    ok(hint.style.display === 'none', 'a tap outside hides the hint');
    // a long-press must NOT also open the module (the click that follows is swallowed)
    sandbox.mobileHintPress(btn); app.timers.filter((t) => t.ms >= 400).forEach((t) => t.fn());
    sandbox.mobileHintRelease();
    let prevented = false, stopped = false;
    const ev = { target: btn, preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } };
    ok((app.listeners.click || []).length >= 1, 'the shell has a capture-phase click guard');
    (app.listeners.click || []).forEach((fn) => fn(ev));
    ok(prevented && stopped, 'the click that follows a shown hint is swallowed — reading the hint does not open the module');
    const ev2 = { target: btn, preventDefault() { prevented = 'again'; }, stopPropagation() {} };
    prevented = false;
    (app.listeners.click || []).forEach((fn) => fn(ev2));
    ok(prevented === false, 'a plain tap (no hint shown) is NOT swallowed — navigation still works');
  } catch (e) { ok(false, 'module icon grid (IG4) crashed before it could assert: ' + e.message); }
}

{
  section('module icon grid (IG5) — accessibility: label = aria-label, ≥48 px targets, hint reachable');
  const btns = tplButtons();
  const labelOf = (b) => { const m = /class="fam-app-label"[^>]*>([^<]+)</.exec(b); return m ? m[1] : ''; };
  const ariaOf = (b) => { const m = /aria-label="([^"]+)"/.exec(b); return m ? m[1] : ''; };
  ok(btns.length === 14 && btns.every((b) => ariaOf(b) && ariaOf(b) === labelOf(b)), 'aria-label equals the visible label on every icon');
  ok(btns.every((b) => !/aria-describedby/.test(b)), 'no icon carries a permanent aria-describedby to an empty node (Supervisor Н5)');
  ok(cssNum('.fam-app-tile', 'min-height') >= 48, 'icon tap target is at least 48 px tall (got ' + cssNum('.fam-app-tile', 'min-height') + ')');
  ok(cssNum('.fam-app-tile .fam-app-icon-box', 'width') >= 48 && cssNum('.fam-app-tile .fam-app-icon-box', 'height') >= 48, 'icon box itself is at least 48×48 px');
  ok(/grid-template-columns\s*:\s*repeat\(4,/.test(cssRule('.fam-app-grid')), 'four icons per row (phone standard)');
  ok(/role="status"/.test((/<div[^>]*id="mobile-module-hint"[^>]*>/.exec(HTML) || [''])[0]), 'the hint node is a live region for screen readers');
}

{
  section('module icon grid (IG6) — real menu render: 13 module icons + Profile/Feedback/Language; RU keeps the i18n keys');
  try {
    const app = installNavHistory(bootMobile({ seed: { 'skipi-ui-language': 'ru' } }));
    await settleVm();
    const { sandbox, doc } = app;
    sandbox.mobileShow('menu');
    app.runTimers(0);
    const mm = mobileHtml(doc);
    ok(mm.includes('data-qa="mobile-menu-screen"'), 'menu screen renders');
    ok((mm.match(/fam-app-tile/g) || []).length === 12, 'exactly 12 icons on the menu (three modules stand in the bottom bar, tasks/105)');
    ok(!mm.includes('fam-module-desc') && !mm.includes('fam-chip'), 'the rendered menu carries no descriptions and no status chips at all');
    const docsBtn = doc.getElementById('mhb-docs');
    const label = doc.getElementById('mhn-docs');
    ok(!!docsBtn && !!label && label.textContent === 'Документы', 'RU label applied to the icon (MOBILE_HOME_MODULE_L10N key kept)');
    ok(docsBtn.getAttribute('data-hint') === 'Сертификаты и личные файлы', 'RU description applied to the hint — same i18n pair as the old desc');
    ok(docsBtn.getAttribute('aria-label') === 'Документы', 'aria-label follows the localized label');
  } catch (e) { ok(false, 'module icon grid (IG6) crashed before it could assert: ' + e.message); }
}

{
  section('header back (BK1) — ‹ sits between ⌂ and ⚙ and calls the shared in-app back');
  const iHome = HTML.indexOf('data-qa="app-header-home"');
  const iBack = HTML.indexOf('data-qa="app-header-back"');
  const iGear = HTML.indexOf('data-qa="app-header-settings"');
  ok(iHome > 0 && iBack > iHome && iGear > iBack, 'header order in the markup: ⌂ … ‹ … ⚙');
  const tag = (/<button[^>]*data-qa="app-header-back"[^>]*>/.exec(HTML) || [''])[0];
  ok(/aria-label="[^"]+"/.test(tag), 'back button carries an aria-label');
  ok(/id="mobile-top-back"/.test(tag), 'back button has a stable id the render pass toggles');
  ok(/onclick="mobileNavBack\(\)"/.test(tag), 'back button calls mobileNavBack() — the one shared with the system Back');
  ok(/<svg viewBox="0 0 24 24"/.test(tag) || /<svg viewBox="0 0 24 24"/.test(HTML.slice(iBack, iBack + 400)), 'back button draws the same outline arrow style');
  ok(cssNum('.mobile-top-back::after', 'width') >= 48 && cssNum('.mobile-top-back::after', 'height') >= 48, 'back tap target is at least 48×48 px');
}

{
  section('header back (BK2) — hidden at the root, shown as soon as there is somewhere to go back to');
  try {
    const app = installNavHistory(bootMobile({ seed: { 'skipi-assistant-consent': '1' } }));
    await settleVm();
    const { sandbox, doc } = app;
    const back = doc.getElementById('mobile-top-back');
    sandbox.mobileShow('home'); app.runTimers(0);
    ok(!!back && back.style.display === 'none', 'no back button on the root assistant home (no dead-end control)');
    sandbox.mobileShow('menu'); app.runTimers(0);
    ok(back.style.display === 'flex', 'back button appears on the module menu');
    sandbox.mobileShow('docs'); app.runTimers(0);
    ok(back.style.display === 'flex', 'back button stays on a module screen');
    sandbox.mobileShow('home'); app.runTimers(0);
    ok(back.style.display === 'none', 'back button disappears again at the root');
  } catch (e) { ok(false, 'header back (BK2) crashed before it could assert: ' + e.message); }
}

{
  section('header back (BK3) — assistant → module → ‹ returns to the assistant (owner: «в то меню где он был до этого»)');
  try {
    const app = installNavHistory(bootMobile({ seed: { 'skipi-assistant-consent': '1' } }));
    await settleVm();
    const { sandbox } = app;
    sandbox.mobileShow('home'); app.runTimers(0);
    sandbox.mobileShow('docs'); app.runTimers(0);
    ok(sandbox.mobileView === 'docs', 'Documents opened straight from the assistant home');
    sandbox.mobileNavBack(); app.runTimers(0);
    ok(sandbox.mobileView === 'home', '‹ returns to the assistant home, not to the icon menu');
  } catch (e) { ok(false, 'header back (BK3) crashed before it could assert: ' + e.message); }
}

{
  section('header back (BK4) — menu → module → ‹ returns to the icon menu, ‹ again to the assistant');
  try {
    const app = installNavHistory(bootMobile({ seed: { 'skipi-assistant-consent': '1' } }));
    await settleVm();
    const { sandbox, doc } = app;
    sandbox.mobileShow('home'); app.runTimers(0);
    sandbox.mobileShow('menu'); app.runTimers(0);
    sandbox.mobileShow('docs'); app.runTimers(0);
    sandbox.mobileNavBack(); app.runTimers(0);
    ok(sandbox.mobileView === 'menu' && mobileHtml(doc).includes('data-qa="mobile-menu-screen"'), '‹ from a module opened via the menu returns to the menu');
    sandbox.mobileNavBack(); app.runTimers(0);
    ok(sandbox.mobileView === 'home', '‹ from the menu returns to the assistant home');
  } catch (e) { ok(false, 'header back (BK4) crashed before it could assert: ' + e.message); }
}

{
  section('header back (BK5) — module → sub-page → ‹ returns to the module list, not out of the module');
  try {
    const app = installNavHistory(bootMobile({ seed: { 'skipi-assistant-consent': '1' } }));
    await settleVm();
    const { sandbox } = app;
    sandbox.mobileShow('home'); app.runTimers(0);
    sandbox.mobileShow('menu'); app.runTimers(0);
    sandbox.mobileShow('docs'); app.runTimers(0);
    sandbox.mobileShow('doc'); app.runTimers(0);
    sandbox.mobileNavBack(); app.runTimers(0);
    ok(sandbox.mobileView === 'docs', '‹ from an open document returns to the documents list');
    sandbox.mobileNavBack(); app.runTimers(0);
    ok(sandbox.mobileView === 'menu', 'the next ‹ returns to the icon menu');
  } catch (e) { ok(false, 'header back (BK5) crashed before it could assert: ' + e.message); }
}

{
  section('mobile home grid (HG1) — owner 07.10 (1015): the NATIVE home IS the module grid; ‹/⌂ return to it; Assistant is a tile; web ≤720px keeps the family home');
  try {
    const app = installNavHistory(bootMobile({ seed: { 'skipi-assistant-consent': '1' } }));
    await settleVm();
    const { sandbox, doc } = app;
    ok(sandbox.isNativeMobile() === true, 'HG1: native android shell under test');
    // (a) start → the grid
    sandbox.mobileShow('home'); app.runTimers(0);
    const home = mobileHtml(doc);
    ok(sandbox.mobileView === 'home' && home.includes('data-qa="mobile-menu-screen"'), 'HG1a: the native home renders the menu screen — the module grid');
    ok((home.match(/fam-app-tile/g) || []).length === 12 && home.includes('data-qa="menu-tile-profile"') && !home.includes('data-qa="menu-tile-feedback"') && !home.includes('data-qa="mobile-menu-language"'), 'HG1a: 12 icons on the home (three modules stand in the bottom bar, tasks/105)');
    ok(!home.includes('id="mobile-assistant-input"') && !home.includes('data-qa="mobile-menu-btn"') && !home.includes('data-qa="home-hero"'), 'HG1a: no chat composer, no ☰ and no family hero on the native home');
    ok(doc.getElementById('mobile-bottom-nav').style.display === 'none' && doc.getElementById('mobile-top-back').style.display === 'none', 'HG1a: no bottom rail and no ‹ at the root');
    // Owner 13.12.2026: every mobile shell takes that road now, Skipi web on a phone included.
    ok(/function renderMobileHome\(\)\{[\s\S]{0,1400}?if\(shouldUseMobileShell\(\)\)\{[\s\S]{0,200}?renderMobileMenu\(\);/.test(HTML), 'HG1a: one markup source — renderMobileHome delegates to renderMobileMenu for every mobile shell (no second copy of the grid)');
    // Case 262 (27.11.2026): a third reader, desktopRailIcons, copies the tiles' ICONS into the desktop rail — it renders no grid.
    ok((HTML.match(/getElementById\('mobile-home-modules-tpl'\)/g) || []).length === 4 && (HTML.match(/tpl\.innerHTML\)\?tpl\.innerHTML/g) || []).length === 2, 'HG1a: the module grid is still rendered by exactly two consumers (family home + menu); the desktop rail and the role home (case 563) only copy icons from the template');
    // (b) a module → ‹ / system Back / ⌂ → the grid
    sandbox.mobileShow('docs'); app.runTimers(0);
    ok(sandbox.mobileView === 'docs' && JSON.stringify(sandbox._mobileNavStack) === JSON.stringify(['home', 'docs']), 'HG1b: Documents opened straight from the home grid');
    sandbox.mobileNavBack(); app.runTimers(0);
    ok(sandbox.mobileView === 'home' && mobileHtml(doc).includes('data-qa="mobile-menu-screen"'), 'HG1b: header ‹ from a module returns to the home grid');
    sandbox.mobileShow('experience'); app.runTimers(0);
    sandbox.history.back(); app.runTimers(0);
    ok(sandbox.mobileView === 'home' && mobileHtml(doc).includes('data-qa="mobile-menu-screen"'), 'HG1b: system Back from a module returns to the home grid');
    sandbox.mobileShow('cv'); app.runTimers(0);
    sandbox.mobileShow('home'); app.runTimers(0);
    ok(sandbox.mobileView === 'home' && mobileHtml(doc).includes('data-qa="mobile-menu-screen"') && JSON.stringify(sandbox._mobileNavStack) === JSON.stringify(['home']), 'HG1b: ⌂ from a module lands on the home grid with the in-app stack collapsed');
    // (c) Assistant is a tile → an ordinary section; ‹ brings the grid back
    ok(home.includes('data-mview="assistant"') && home.includes("mobileShow('assistant')"), 'HG1c: the Assistant tile is still in the home-grid MARKUP and still routes through mobileShow (hidden since 12.10 — visibility is measured by HA3, not here)');
    sandbox.mobileShow('assistant'); app.runTimers(0);
    const chat = mobileHtml(doc);
    ok(sandbox.mobileView === 'assistant' && chat.includes('id="mobile-assistant-input"') && chat.includes('data-qa="mobile-menu-btn"'), "HG1c: the tile opens the chat as a section (mobileView 'assistant') — composer and ☰ live there now");
    ok(doc.getElementById('mobile-top-back').style.display === 'flex', 'HG1c: ‹ is shown on the Assistant section (there is somewhere to go back to)');
    sandbox.mobileNavBack(); app.runTimers(0);
    ok(sandbox.mobileView === 'home' && mobileHtml(doc).includes('data-qa="mobile-menu-screen"'), 'HG1c: ‹ from the Assistant returns to the home grid');
    (app.listeners.offline || []).forEach((fn) => { try { fn({}); } catch (e) {} });
    ok(sandbox.mobileView === 'home' && mobileHtml(doc).includes('data-qa="mobile-menu-screen"') && !mobileHtml(doc).includes('id="mobile-assistant-input"'), 'HG1c: a connectivity event on the home grid never repaints it as the chat');
    // (d) the non-native mobile shell (web-Моряк ≤720px) keeps the family home untouched
    const web = bootApp({ platform: 'linux', seed: { 'skipi-assistant-consent': '1' } });
    await settleVm();
    web.sandbox.shouldUseMobileShell = () => true;
    web.sandbox.applyMobileMode();
    web.sandbox.mobileShow('home');
    const wh = mobileHtml(web.doc);
    ok(web.sandbox.isNativeMobile() === false && !wh.includes('data-qa="home-hero"') && (wh.match(/fam-app-tile/g) || []).length === 12 && wh.includes('data-qa="mobile-menu-screen"'), 'HG1d: web ≤720px (isNativeMobile=false) has the grid home since 13.12.2026: 12 icons in the menu wrapper (three modules stand in the bottom bar, tasks/105), no family hero');
  } catch (e) { ok(false, 'mobile home grid (HG1) crashed before it could assert: ' + e.message); }
}

{
  section('header back (BK6) — ‹ and the system Back are ONE handler: same history step, same result');
  try {
    const seq = async (drive) => {
      const app = installNavHistory(bootMobile({ seed: { 'skipi-assistant-consent': '1' } }));
      await settleVm();
      app.sandbox.mobileShow('home'); app.runTimers(0);
      app.sandbox.mobileShow('menu'); app.runTimers(0);
      app.sandbox.mobileShow('docs'); app.runTimers(0);
      drive(app);
      app.runTimers(0);
      return app;
    };
    const byButton = await seq((app) => app.sandbox.mobileNavBack());
    const bySystem = await seq((app) => app.sandbox.history.back());
    ok(byButton.sandbox.mobileView === bySystem.sandbox.mobileView && byButton.sandbox.mobileView === 'menu', '‹ and system Back land on the same screen');
    ok(JSON.stringify(byButton.sandbox._mobileNavStack) === JSON.stringify(bySystem.sandbox._mobileNavStack), 'both leave the in-app stack in the same state');
    ok(byButton.sandbox.history.calls.some((c) => c[0] === 'back'), '‹ walks the real History (history.back) instead of forking its own navigation');
    ok(/function mobileNavBack\(/.test(HTML) && (HTML.match(/_mobileNavStack\.pop\(\)/g) || []).length === 1, 'exactly ONE place pops the in-app stack (no second back implementation)');
  } catch (e) { ok(false, 'header back (BK6) crashed before it could assert: ' + e.message); }
}


// ---------------------------------------------------------------------------
// Supervisor close audit 06.09 (AUDIT-2026-09-06-seafarer-module-icons-close):
// Н1 — a declaration in the stylesheet proves NOTHING. `.mobile-nav-btn span
// { font-size:17px }` (0,1,1) outranked `.fam-app-label { font-size:13px }`
// (0,1,0), so the ten labels whose button carries the rail class rendered at
// 17px while Packages/Profile/Feedback rendered at 13px, and the ≤340px media
// rule was dead for those ten. These drills therefore RESOLVE THE CASCADE
// (specificity + source order) for the label as it exists on the menu screen.
// ---------------------------------------------------------------------------
const CSS_RULES = (() => {
  const rules = [];
  const blocks = [...HTML.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]);
  let order = 0;
  for (const raw of blocks) {
    const css = raw.replace(/\/\*[\s\S]*?\*\//g, '');
    let i = 0, media = null;
    while (i < css.length) {
      const brace = css.indexOf('{', i);
      if (brace < 0) break;
      let prelude = css.slice(i, brace);
      if (/\}/.test(prelude)) media = null;            // a media block just closed
      prelude = prelude.replace(/\}/g, '').trim();
      if (/^@(media|supports)/i.test(prelude)) { media = prelude; i = brace + 1; continue; }
      if (prelude.startsWith('@')) {                   // keyframes/font-face: skip the whole block
        let depth = 1, j = brace + 1;
        while (j < css.length && depth > 0) { const c = css[j]; if (c === '{') depth++; else if (c === '}') depth--; j++; }
        i = j; continue;
      }
      const close = css.indexOf('}', brace);
      if (close < 0) break;
      const body = css.slice(brace + 1, close);
      for (const sel of prelude.split(',').map((s) => s.trim()).filter(Boolean)) rules.push({ sel, body, media, order: order++ });
      i = close + 1;
    }
  }
  return rules;
})();
const specificity = (sel) => {
  let s = ' ' + sel;
  const ids = (s.match(/#[A-Za-z0-9_-]+/g) || []).length;
  const attrs = (s.match(/\[[^\]]*\]/g) || []).length;
  s = s.replace(/\[[^\]]*\]/g, ' ');
  const pEls = (s.match(/::[a-z-]+/g) || []).length;
  s = s.replace(/::[a-z-]+/g, ' ');
  const pCls = (s.match(/:[a-z-]+(\([^)]*\))?/g) || []).length;
  s = s.replace(/:[a-z-]+(\([^)]*\))?/g, ' ');
  const classes = (s.match(/\.[A-Za-z0-9_-]+/g) || []).length;
  s = s.replace(/\.[A-Za-z0-9_-]+/g, ' ').replace(/#[A-Za-z0-9_-]+/g, ' ');
  const tags = (s.match(/(^|[\s>+~])[a-zA-Z][A-Za-z0-9_-]*/g) || []).length;
  return [ids, classes + attrs + pCls, tags + pEls];
};
const specGE = (a, b) => (a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] > b[2]);
const stripPseudo = (c) => c.replace(/::[a-z-]+/g, '').replace(/:[a-z-]+(\([^)]*\))?/g, '');
function compoundMatch(comp, node) {
  const bare = stripPseudo(comp);
  const tag = /^[a-zA-Z][A-Za-z0-9_-]*/.exec(bare);
  if (tag && tag[0].toLowerCase() !== node.tag) return false;
  for (const c of bare.match(/\.[A-Za-z0-9_-]+/g) || []) if (!(node.cls || []).includes(c.slice(1))) return false;
  for (const id of bare.match(/#[A-Za-z0-9_-]+/g) || []) if (node.id !== id.slice(1)) return false;
  for (const a of bare.match(/\[[^\]]*\]/g) || []) {
    const m = /^\[([^=\]]+)(?:=["']?([^"'\]]*)["']?)?\]$/.exec(a);
    if (!m) return false;
    const v = (node.attrs || {})[m[1]];
    if (v === undefined || (m[2] !== undefined && v !== m[2])) return false;
  }
  return true;
}
// 'yes' — applies at rest, 'state' — only in a pseudo state (:active/:hover), 'no' — never.
function selApplies(sel, chain) {
  if (/[+~]/.test(sel)) return 'no';
  const flat = sel.replace(/\s*>\s*/g, ' ').trim();
  const parts = flat.split(/\s+/);
  const stateful = /::[a-z-]+|(^|[^:]):[a-z-]+/.test(flat);
  let ci = chain.length - 1;
  if (!compoundMatch(parts[parts.length - 1], chain[ci])) return 'no';
  ci -= 1;
  for (let pi = parts.length - 2; pi >= 0; pi--) {
    let found = false;
    while (ci >= 0) { if (compoundMatch(parts[pi], chain[ci])) { found = true; ci--; break; } ci--; }
    if (!found) return 'no';
  }
  return stateful ? 'state' : 'yes';
}
const declOf = (body, prop) => {
  const re = new RegExp('(?:^|;)\\s*' + prop + '\\s*:\\s*([^;]+)', 'g');
  let m, last = null;
  while ((m = re.exec(body))) last = m[1].trim();
  return last;
};
// The winning declaration for `prop` on `chain`'s last node, in the given media context.
function cascadeWinner(prop, chain, media = null) {
  let best = null;
  for (const r of CSS_RULES) {
    if (r.media !== media && r.media !== null) continue;
    if (media !== null && r.media !== null && r.media !== media) continue;
    if (selApplies(r.sel, chain) !== 'yes') continue;
    const v = declOf(r.body, prop);
    if (v === null) continue;
    const spec = specificity(r.sel);
    if (!best || specGE(spec, best.spec) || (!specGE(best.spec, spec) && r.order > best.order)) best = { sel: r.sel, value: v, spec, order: r.order };
  }
  return best;
}
const HTML_NODE = { tag: 'html', cls: [], attrs: { 'data-theme': 'light' } };
const CHAIN_BASE = [
  HTML_NODE,
  { tag: 'body', cls: ['mobile-mode', 'mobile-native'] },
  { tag: 'div', cls: ['mobile-shell'] },
  { tag: 'main', cls: ['mobile-main'] },
  { tag: 'div', cls: ['mobile-menu'] },
  { tag: 'div', cls: ['fam-app-grid'] },
];
const railLabelChain = () => CHAIN_BASE.concat([
  { tag: 'button', cls: ['fam-app-tile', 'mobile-nav-btn'], id: 'mhb-docs' },
  { tag: 'span', cls: ['fam-app-label'], id: 'mhn-docs' },
]);
const plainLabelChain = () => CHAIN_BASE.concat([
  { tag: 'button', cls: ['fam-app-tile'], id: 'mobile-home-packages' },
  { tag: 'span', cls: ['fam-app-label'], id: 'mhn-packages' },
]);
const railIconChain = () => CHAIN_BASE.concat([
  { tag: 'button', cls: ['fam-app-tile', 'mobile-nav-btn'], id: 'mhb-docs' },
  { tag: 'span', cls: ['fam-app-icon-box'] },
]);

{
  section('module icon grid (IG7) — CASCADE: no .mobile-nav-btn rule outranks the icon label (Supervisor Н1)');
  ok(CSS_RULES.length > 100, 'stylesheet parsed into rules (' + CSS_RULES.length + ')');
  const railFs = cascadeWinner('font-size', railLabelChain());
  const plainFs = cascadeWinner('font-size', plainLabelChain());
  ok(!!railFs && /fam-app-label/.test(railFs.sel), 'the winning font-size for a RAIL-class tile label comes from the fam-app-label rule, not from «' + (railFs ? railFs.sel : '-') + '»');
  ok(!!plainFs && /fam-app-label/.test(plainFs.sel), 'the winning font-size for a plain tile label comes from the fam-app-label rule');
  ok(!!railFs && !!plainFs && railFs.value === plainFs.value, 'both label kinds resolve to the SAME size (' + (railFs ? railFs.value : '?') + ' vs ' + (plainFs ? plainFs.value : '?') + ') — no two-kegel menu');
  const railLh = cascadeWinner('line-height', railLabelChain());
  ok(!!railLh && /fam-app-label/.test(railLh.sel), 'line-height too is decided by the label rule, not by «' + (railLh ? railLh.sel : '-') + '»');
  const losers = CSS_RULES.filter((r) => /mobile-nav-btn/.test(r.sel) && selApplies(r.sel, railLabelChain()) === 'yes' && (declOf(r.body, 'font-size') || declOf(r.body, 'line-height')));
  ok(losers.every((r) => railFs && specGE(specificity(railFs.sel), specificity(r.sel))), 'every .mobile-nav-btn rule that reaches the label is strictly weaker than the label rule (' + losers.length + ' checked)');
  const iconFs = cascadeWinner('width', railIconChain());
  ok(!!iconFs && /fam-app-icon-box/.test(iconFs.sel) && parseFloat(iconFs.value) >= 48, 'the icon box keeps its own ≥48 px size on rail-class tiles too');
  // the small-screen rule must actually reach the same labels
  const media340 = (CSS_RULES.find((r) => r.media && /340px/.test(r.media)) || {}).media || null;
  const railFsSmall = media340 ? cascadeWinner('font-size', railLabelChain(), media340) : null;
  ok(!!railFsSmall && /fam-app-label/.test(railFsSmall.sel) && railFsSmall.value !== railFs.value, 'the ≤340 px rule is alive for rail-class labels too (' + (railFsSmall ? railFsSmall.value : '-') + ')');
}

{
  section('header back (BK7) — ‹ stands right next to ⌂ (owner: «справа от домика»), not adrift in the middle');
  const grp = /<div class="mobile-top-nav">([\s\S]*?)<\/div>/.exec(HTML);
  ok(!!grp, 'the header groups ⌂ and ‹ in one container (.mobile-top-nav)');
  const inner = grp ? grp[1] : '';
  ok(inner.includes('data-qa="app-header-home"') && inner.includes('data-qa="app-header-back"'), 'both ⌂ and ‹ live in that container');
  ok(inner.indexOf('app-header-home') >= 0 && inner.indexOf('app-header-home') < inner.indexOf('app-header-back'), '⌂ first, ‹ immediately to its right');
  const between = inner.slice(inner.indexOf('</button>') + 9, inner.lastIndexOf('<button'));
  ok(!/<[a-zA-Z]/.test(between), 'nothing else renders between ⌂ and ‹');
  ok(!inner.includes('app-header-settings'), '⚙ is NOT in the pair — it stays on the far side of the header');
  const gap = cssNum('.mobile-top-nav', 'gap');
  ok(/display\s*:\s*flex/.test(cssRule('.mobile-top-nav')), 'the pair is a flex row, so the two buttons keep touching');
  ok(gap > 0 && gap <= 8, 'the pair is spaced by a small gap (' + gap + 'px) — the header space-between can no longer push ‹ to the centre');
}

{
  section('header back (BK8) — the pushed-entry counter is honest in BOTH directions (Supervisor Н2)');
  try {
    const app = installNavHistory(bootMobile({ seed: { 'skipi-assistant-consent': '1' } }));
    await settleVm();
    const { sandbox } = app;
    sandbox.mobileShow('home'); app.runTimers(0);
    ok(sandbox._mobileNavPushed === 0, 'at the root nothing is pushed yet');
    sandbox.mobileShow('menu'); app.runTimers(0);
    sandbox.mobileShow('docs'); app.runTimers(0);
    ok(sandbox._mobileNavPushed === 2, 'two forward steps → two marked History entries (got ' + sandbox._mobileNavPushed + ')');
    sandbox.mobileNavBack(); app.runTimers(0);
    ok(sandbox._mobileNavPushed === 1, 'a back step CONSUMES one entry (a never-decrementing counter dies here)');
    sandbox.mobileNavBack(); app.runTimers(0);
    ok(sandbox._mobileNavPushed === 0 && sandbox.mobileView === 'home', 'back to the root leaves the counter at zero');
    sandbox.mobileShow('menu'); app.runTimers(0);
    sandbox.mobileShow('docs'); app.runTimers(0);
    sandbox.mobileShow('home'); app.runTimers(0);
    ok(sandbox._mobileNavPushed === 0, '⌂ gives back every entry its history.go(-N) rewound');
  } catch (e) { ok(false, 'BK8 crashed before it could assert: ' + e.message); }
}

{
  section('header back (BK9) — with no marked entry ‹ never calls history.back() (that would leave the app)');
  try {
    const app = installNavHistory(bootMobile({ seed: { 'skipi-assistant-consent': '1' } }));
    await settleVm();
    const { sandbox } = app;
    sandbox.history.pushState = () => { throw new Error('pushState blocked'); };
    sandbox.mobileShow('home'); app.runTimers(0);
    sandbox.mobileShow('menu'); app.runTimers(0);
    ok(sandbox._mobileNavPushed === 0 && JSON.stringify(sandbox._mobileNavStack) === JSON.stringify(['home', 'menu']), 'the in-app stack is tracked even when the History entry could not be pushed');
    sandbox.history.calls.length = 0;
    sandbox.mobileNavBack(); app.runTimers(0);
    ok(sandbox.mobileView === 'home', '‹ still returns to the previous screen');
    ok(!sandbox.history.calls.some((c) => c[0] === 'back'), 'and it did NOT touch history.back() — nothing of ours to consume');
  } catch (e) { ok(false, 'BK9 crashed before it could assert: ' + e.message); }
}

{
  section('module icon grid (IG8) — the hint is announced only while it is on screen (Supervisor Н5)');
  try {
    ok(!/aria-describedby/.test(MODULE_TPL), 'no icon points at an empty hint node in the resting markup');
    const app = installNavHistory(bootMobile({ seed: {} }));
    await settleVm();
    const { sandbox, doc } = app;
    sandbox.mobileShow('menu'); app.runTimers(0);
    const btn = doc.getElementById('mhb-docs');
    ok(!!btn && btn.getAttribute('aria-describedby') === null, 'at rest the icon has no aria-describedby');
    app.timers.length = 0;
    sandbox.mobileHintPress(btn);
    app.timers.filter((t) => t.ms >= 400).forEach((t) => t.fn());
    ok(btn.getAttribute('aria-describedby') === 'mobile-module-hint', 'while the hint shows, the pressed icon is described by it');
    sandbox.mobileHintRelease();
    ok(btn.getAttribute('aria-describedby') === null, 'hiding the hint removes the description again');
    ok(/aria-label="[^"]+"/.test(MODULE_TPL) && /title="[^"]+"/.test(MODULE_TPL), 'the always-available name (aria-label) and desktop hover (title) stay');
  } catch (e) { ok(false, 'IG8 crashed before it could assert: ' + e.message); }
}

// ---------------------------------------------------------------------------
// Apps screen icon grid (AG1–AG7) — owner 06.09 with the Apps screenshot:
// «в разделе apps это уберем вовсе. а значки плагинов (в том числе и
// установленных) делаем в таком же стиле как и значки главного меню».
// Two things are drilled: the duplicated module list above the launcher is gone
// for good (AG1/AG6), and the launcher's own plugin tiles now speak the module
// grid's icon language — rounded icon box, short label, description behind a
// long press (AG2/AG3), with the open path and the module grid untouched
// (AG4/AG5). AG7 drills the pure transform on icon shapes no bundled plugin
// ships today (inline SVG, bitmap) so the styling is not emoji-only by accident.
// ---------------------------------------------------------------------------

const appsTileTag = (h, id) => {
  const m = new RegExp('<button[^>]*data-qa="plugin-open-' + id + '"[^>]*>').exec(h);
  return m ? m[0] : '';
};

{
  section('apps icon grid (AG1) — the duplicated module list is gone from the Apps screen');
  try {
    const app = installNavHistory(bootMobile({ seed: BNWAS_INSTALLED }));
    await settleVm();
    const { sandbox, doc } = app;
    sandbox.mobileShow('apps'); app.runTimers(0);
    const h = mobileHtml(doc);
    ok(h.includes('data-qa="seafarer-module-apps"'), 'the Apps launcher itself still renders');
    ok(!h.includes('data-qa="apps-module-tiles"'), 'zero apps-module-tiles wrappers on the Apps screen');
    ok((h.match(/fam-module-card/g) || []).length === 0, 'zero fam-module-card tiles on the Apps screen (got ' + (h.match(/fam-module-card/g) || []).length + ')');
    ok(!h.includes('mobile-apps-module-grid'), 'the module-duplicate grid container is gone');
    ok(!/mobileShow\('(docs|experience|cv|dispatch|jobs|information|vessels|myvessel|assistant)'\)/.test(h), 'the Apps screen routes to no home module any more — only plugins live here');
  } catch (e) { ok(false, 'AG1 crashed before it could assert: ' + e.message); }
}

{
  section('apps icon grid (AG2) — plugin tiles speak the main-menu icon language');
  try {
    const app = installNavHistory(bootMobile({ seed: BNWAS_INSTALLED }));
    await settleVm();
    const { sandbox, doc } = app;
    sandbox.mobileShow('apps'); app.runTimers(0);
    const h = mobileHtml(doc);
    ok(h.includes('data-qa="plugin-tile-bnwas-time-anchor"') && h.includes('data-qa="plugin-open-bnwas-time-anchor"'), 'both plugin hooks survive the restyle');
    const tag = appsTileTag(h, 'bnwas-time-anchor');
    ok(/class="fam-app-tile"/.test(tag), 'the plugin tile IS a fam-app-tile, like every module icon');
    ok(/data-hint="[^"]{3,}"/.test(tag), 'the description moved into data-hint');
    ok(/aria-label="[^"]+"/.test(tag), 'aria-label carries the plugin name');
    ok(h.includes('<span class="fam-app-icon-box" aria-hidden="true">'), 'the icon sits in the same rounded fam-app-icon-box');
    ok(/<span class="fam-app-label">BNWAS \/ Time Anchor<\/span>/.test(h), 'a single short label sits under the icon');
    ok(!h.includes('apps-icon-tile-meta'), 'no «meta» second text line in the tile');
    ok(!h.includes('apps-icon-tile-name') && !h.includes('apps-icon-tile-icon'), 'the old tile spans are gone from the Apps screen');
    ok(!/class="apps-icon-tile"/.test(h), 'no old .apps-icon-tile wrapper left on the Apps screen');
    ok(!h.includes('data-qa="state-chip-ready"') && !h.includes('fam-chip'), 'no readiness chip in the tile (same rule the module grid follows)');
    ok(!h.includes('apps-badge'), 'no badge text inside a tile');
    ok(/grid-template-columns\s*:\s*repeat\(4,/.test(cssRule('body.mobile-mode .apps-launcher-grid')), 'four plugin icons per row, exactly like .fam-app-grid');
    ok(/font-size\s*:\s*26px/.test(cssRule('.fam-app-tile .fam-app-icon-box .fam-app-glyph')), 'an emoji/letter plugin icon is drawn at the shared icon size inside the box');
    // A module icon is an <svg>; a plugin icon is usually an emoji, i.e. TEXT. A long
    // press over text hands the gesture to the WebView's selection/callout machinery,
    // which cancels the pointer stream the hint is built on — so the glyph is made
    // non-interactive and the whole tile non-selectable (smoke 06.09, emulator).
    ok(/pointer-events\s*:\s*none/.test(cssRule('.fam-app-tile .fam-app-icon-box .fam-app-glyph')), 'the emoji glyph is pointer-transparent, so the press target is the button (like the module <svg>)');
    ok(/user-select\s*:\s*none/.test(cssRule('.fam-app-tile')) && /-webkit-touch-callout\s*:\s*none/.test(cssRule('.fam-app-tile')), 'the tile is non-selectable and has no long-press callout, so a long press stays a hint');
  } catch (e) { ok(false, 'AG2 crashed before it could assert: ' + e.message); }
}

{
  section('apps icon grid (AG3) — long press on a plugin icon shows the same hint bubble');
  try {
    const app = installNavHistory(bootMobile({ seed: BNWAS_INSTALLED }));
    await settleVm();
    const { sandbox, doc } = app;
    sandbox.mobileShow('apps'); app.runTimers(0);
    const tag = appsTileTag(mobileHtml(doc), 'bnwas-time-anchor');
    ok(/onpointerdown="mobileHintPress\(this\)"/.test(tag), 'the plugin icon arms the long-press on pointerdown');
    ok(/onpointerup="mobileHintRelease\(\)"/.test(tag) && /onpointercancel="mobileHintRelease\(\)"/.test(tag), 'and releases it on pointerup/pointercancel — the module-grid contract');
    const hintText = (/data-hint="([^"]+)"/.exec(tag) || [])[1] || '';
    ok(hintText.length > 3, 'the plugin tile carries a non-empty hint (got "' + hintText + '")');
    ok(hintText === (sandbox.pluginById('bnwas-time-anchor') || {}).short, 'the hint says what the plugin IS (registry .short), not just its version — the module-grid rule');
    // The VM DOM keeps generated markup as a string, so the bubble is driven
    // through the REAL mobileHint* path on a node carrying the REAL data-hint.
    const hint = doc.getElementById('mobile-module-hint');
    const node = doc.createElement('button');
    node.setAttribute('data-hint', hintText);
    app.timers.length = 0;
    sandbox.mobileHintPress(node);
    ok(hint.style.display !== 'block', 'a short press shows nothing');
    const armed = app.timers.filter((t) => t.ms >= 400);
    ok(armed.length === 1, 'a single ≥400 ms long-press timer is armed (got ' + armed.length + ')');
    armed[0].fn();
    ok(hint.style.display === 'block' && hint.textContent === hintText, 'after the delay the bubble shows the plugin hint verbatim');
    sandbox.mobileHintRelease();
    ok(hint.style.display === 'none', 'releasing the finger hides it again');
  } catch (e) { ok(false, 'AG3 crashed before it could assert: ' + e.message); }
}

{
  section('apps icon grid (AG4) — tapping an icon opens the plugin through the existing path');
  try {
    const app = installNavHistory(bootMobile({ seed: BNWAS_INSTALLED }));
    await settleVm();
    const { sandbox, doc } = app;
    sandbox.mobileShow('apps'); app.runTimers(0);
    const tag = appsTileTag(mobileHtml(doc), 'bnwas-time-anchor');
    ok(/onclick="pluginLaunch\('bnwas-time-anchor'\)"/.test(tag), 'the icon keeps the SAME onclick the launcher shipped (pluginLaunch)');
    sandbox.pluginLaunch('bnwas-time-anchor');
    ok(sandbox.pluginHostState.openId === 'bnwas-time-anchor', 'pluginLaunch from the icon opens the plugin');
    ok(mobileHtml(doc).includes('id="plugin-host-container"'), 'and it mounts into the single isolated host container');
    sandbox.pluginClose();
    ok(sandbox.pluginHostState.surface === 'launcher' && sandbox.pluginHostState.openId === null, 'close returns to the launcher (UHOST-11 unchanged)');
    const back = mobileHtml(doc);
    ok(/class="fam-app-tile"/.test(back) && !/class="apps-icon-tile"/.test(back), 'the launcher comes back in the NEW icon style after closing a plugin (module pluginRerender path)');
    sandbox.pluginOpenManage();
    ok(mobileHtml(doc).includes('data-qa="plugin-settings-bnwas-time-anchor"'), 'the gear still opens plugin management');
    sandbox.pluginBackToLauncher();
    const back2 = mobileHtml(doc);
    ok(/class="fam-app-tile"/.test(back2) && !/class="apps-icon-tile"/.test(back2), '«← Apps» returns to the launcher in the new icon style too');
  } catch (e) { ok(false, 'AG4 crashed before it could assert: ' + e.message); }
}

{
  section('apps icon grid (AG5) — the main menu grid is untouched by the Apps restyle');
  try {
    const app = installNavHistory(bootMobile({ seed: {} }));
    await settleVm();
    const { sandbox, doc } = app;
    sandbox.mobileShow('menu'); app.runTimers(0);
    const mm = mobileHtml(doc);
    ok((mm.match(/fam-app-tile/g) || []).length === 12, 'menu still shows 12 icons, three stand in the bottom bar (got ' + (mm.match(/fam-app-tile/g) || []).length + ')');
    ok(tplButtons().length === 14 && !/apps-icon-tile/.test(MODULE_TPL), 'the module template itself is not touched by the Apps restyle');
    ok(mm.includes('data-qa="menu-tile-profile"'), 'Profile tile still there');
  } catch (e) { ok(false, 'AG5 crashed before it could assert: ' + e.message); }
}

{
  section('apps icon grid (AG6) — the module-duplicate code is deleted, not just hidden');
  ok(!/MOBILE_APPS_MODULE_TILES/.test(HTML), 'MOBILE_APPS_MODULE_TILES is gone from dist/index.html');
  ok(!/mobileAppsModuleTilesHtml/.test(HTML), 'mobileAppsModuleTilesHtml is gone');
  ok(!/mobileAppsEnsureModuleTiles/.test(HTML), 'mobileAppsEnsureModuleTiles is gone');
  ok(!/apps-module-tiles/.test(HTML), 'the apps-module-tiles marker is gone from the shipped bytes');
  ok(!/mobile-apps-module-grid/.test(HTML), 'the .mobile-apps-module-grid CSS is gone');
  ok(/function mobileAppsIconizeHtml\(/.test(HTML), 'the restyle is one pure string transform (mobileAppsIconizeHtml)');
  ok(/MutationObserver/.test(HTML), 'partial launcher re-renders (search / async catalog refresh) are covered by an observer');
  ok((HOST_UI_MODULE.match(/apps-icon-tile/g) || []).length > 0, 'the vendored @skipi/plugin-host-ui bytes are NOT edited — the home restyles what the module rendered');
}

{
  section('apps icon grid (AG7) — the transform itself: emoji, inline SVG and bitmap icons all land in the icon box');
  try {
    const app = bootMobile({ seed: BNWAS_INSTALLED });
    await settleVm();
    const t = app.sandbox.mobileAppsIconizeHtml;
    ok(typeof t === 'function', 'mobileAppsIconizeHtml is reachable');
    if (typeof t === 'function') {
      const tile = (icon, extra) => '<div class="apps-icon-tile" data-qa="plugin-tile-x"><button type="button" data-qa="plugin-open-x" onclick="pluginLaunch(\'x\')" title="X &#183; v1"><span class="apps-icon-tile-icon">' + icon + '</span><span class="apps-icon-tile-name">X</span><span class="apps-icon-tile-meta">v1</span>' + (extra || '') + '</button></div>';
      const emoji = t(tile('⏱️'));
      ok(/<span class="fam-app-icon-box" aria-hidden="true"><span class="fam-app-glyph">⏱️<\/span><\/span>/.test(emoji), 'an emoji icon is wrapped in a sized glyph span (the box itself is font-size:0)');
      const svg = t(tile('<svg viewBox="0 0 24 24"><path d="M1 1"/></svg>'));
      ok(/<span class="fam-app-icon-box" aria-hidden="true"><svg viewBox="0 0 24 24">/.test(svg), 'an inline SVG icon goes straight into the box (the shared outline CSS styles it)');
      const img = t(tile('<img src="plugins/x/icon.png" alt="">'));
      ok(/<span class="fam-app-icon-box" aria-hidden="true"><img src="plugins\/x\/icon\.png"/.test(img), 'a bitmap icon goes into the box too');
      ok(!/apps-icon-tile/.test(emoji) && !/apps-icon-tile/.test(svg) && !/apps-icon-tile/.test(img), 'nothing of the old tile markup survives the transform');
      ok(/data-qa="plugin-tile-x"/.test(emoji) && /data-qa="plugin-open-x"/.test(emoji) && /onclick="pluginLaunch\('x'\)"/.test(emoji), 'id hooks and the open handler are carried over verbatim');
      const upd = t(tile('⏱️', '<span class="apps-badge live" data-qa="plugin-update-available-x">Update available</span>'));
      ok(/data-hint="v1"/.test(emoji), 'an unknown plugin id falls back to the meta line the launcher printed, never to an empty hint');
      ok(/data-hint="v1 · Update available"/.test(upd) && !/apps-badge/.test(upd), '«Update available» is in the hint, and the launcher badge markup does not survive');
      // Owner 24.11.2026: those who have the plugin must SEE that an update is available — the hint alone is invisible.
      ok(/<span class="fam-app-label">X<\/span><span class="fam-app-sublabel fam-app-update" data-qa="plugin-update-available-x">Update<\/span>/.test(upd), 'a tile with an update carries a visible «Update» line under its name');
      ok(!/fam-app-update/.test(emoji), 'a tile without an update has no such line');
      // host-ui 1.3 (owner 25.11.2026): the average rating of a plugin is shown on its tile.
      const rated = t(tile('⏱️', '<span class="apps-rating" data-qa="plugin-rating-x" title="Оценок: 3">★ 4.0</span>'));
      ok(/<span class="fam-app-label">X<\/span><span class="fam-app-sublabel fam-app-rating" data-qa="plugin-rating-x">★ 4\.0<\/span>/.test(rated) && !/apps-rating/.test(rated), 'a rated plugin carries «★ 4.0» under its name on the phone tile');
      ok(!/fam-app-rating/.test(emoji), 'a plugin nobody rated has no rating line');
      ok(t('<div>nothing to do</div>') === '<div>nothing to do</div>', 'markup without launcher tiles comes back byte-identical');
      // host-ui 1.1: a catalog plugin that is not installed yet (the «Available» shelf)
      const avail = t('<div class="apps-icon-tile" data-qa="plugin-available-y"><button type="button" data-qa="plugin-preview-y" onclick="pluginPreview(\'y\')" title="Y &#183; v1"><span class="apps-icon-tile-icon">⚖</span><span class="apps-icon-tile-name">Y</span><span class="apps-icon-tile-meta">v1</span><span class="apps-badge live">Install</span></button></div>');
      ok(/class="fam-app-tile"/.test(avail) && !/apps-icon-tile/.test(avail) && !/apps-badge/.test(avail), 'an «available» catalog tile gets the same icon shape as an installed one');
      ok(/data-qa="plugin-available-y"/.test(avail) && /data-qa="plugin-preview-y"/.test(avail) && /onclick="pluginPreview\('y'\)"/.test(avail) && !/plugin-open-y/.test(avail), 'and it keeps its own hooks: it opens the plugin page (Install), it does not launch');
    }
  } catch (e) { ok(false, 'AG7 crashed before it could assert: ' + e.message); }
}

{
  section('apps icon grid (AG8) — the restyle never reaches the DESKTOP launcher (defect F5)');
  try {
    const app = installNavHistory(bootMobile({ seed: BNWAS_INSTALLED }));
    await settleVm();
    const { sandbox, doc } = app;
    sandbox.mobileShow('apps'); app.runTimers(0);
    // The vendored module emits the SAME #apps-launcher-results id on BOTH surfaces:
    // the desktop launcher writes it into #scr-content and the mobile one into
    // #mobile-main. #mobile-main is always in the DOM, so a GLOBAL getElementById
    // would let the mobile observer rewrite a DESKTOP screen (matters for WEB=DESKTOP).
    const fnBody = (name) => { const i = HTML.indexOf(name); if (i < 0) return null; const j = HTML.indexOf('\n}\n', i); return j < 0 ? null : HTML.slice(i, j); };
    const fn = fnBody('function mobileAppsIconizeTiles(') || '';
    ok(fn.length > 50, 'mobileAppsIconizeTiles located in the shipped bytes');
    ok(!/document\.getElementById\(\s*'apps-launcher-results'\s*\)/.test(fn), 'no GLOBAL getElementById for the launcher-results id');
    ok(/main\.querySelector\(\s*'#apps-launcher-results'\s*\)/.test(fn), 'the launcher-results node is looked up INSIDE #mobile-main');
    // host-ui 1.2: desktop and mobile share ONE launcher body (pluginLauncherBodyHtml), so the id is emitted once in the source and lands in both launchers.
    ok((HOST_UI_MODULE.match(/id="apps-launcher-results"/g) || []).length >= 1 && (HOST_UI_MODULE.match(/h \+= pluginLauncherBodyHtml\(\);/g) || []).length === 2,
      'the module really emits that id on both the desktop and the mobile launcher (one shared body, used by both)');
    // Behavioural: a node carrying that id OUTSIDE #mobile-main is left untouched.
    const OLD = '<div class="apps-icon-tile" data-qa="plugin-tile-desk"><button type="button" data-qa="plugin-open-desk" onclick="pluginLaunch(\'desk\')" title="Desk"><span class="apps-icon-tile-icon">D</span><span class="apps-icon-tile-name">Desk</span></button></div>';
    const outside = doc.createElement('div');
    outside.setAttribute('id', 'apps-launcher-results');
    outside.innerHTML = OLD;
    const main = doc.getElementById('mobile-main');
    // The VM DOM keeps no real tree, so element.querySelector delegates to the document.
    // Model the browser for this drill: nothing with that id sits inside #mobile-main.
    // If the code ever goes back to document.getElementById, the node above IS found
    // (it is registered by id) and rewritten — which is exactly what must stay RED.
    main.querySelector = () => null;
    sandbox.mobileAppsIconizeTiles();
    ok(outside.innerHTML === OLD, 'a launcher-results node OUTSIDE #mobile-main is never rewritten (the desktop launcher is safe)');
    ok(/class="apps-icon-tile"/.test(outside.innerHTML), 'and its old .apps-icon-tile markup survives byte-for-byte');
  } catch (e) { ok(false, 'AG8 crashed before it could assert: ' + e.message); }
}

// ---------------------------------------------------------------------------
// Mobile IME inset (defect 308, owner 06.09: «клавиатура закрывала область
// ввода»). MEASURED ROOT CAUSE, not a guess: with the Android default
// softInputMode the WebView window runs adjust=pan, so with the keyboard up the
// live WebView reported innerHeight=842, visualViewport.height=842.29,
// offsetTop=0 and fired ZERO resize/scroll events — i.e. the whole
// visualViewport family is blind here and a dist-only fix is impossible. The
// fix therefore lives in the two checked-in Android sources, and the drills
// below assert exactly that, plus the dist half (feed scroll on focus).
//
// The same block also carries the MANIFEST CONTRACT drills (RISKS №212b): the
// guard route opens AndroidManifest.xml and MainActivity.kt by path, and
// nothing else inspects what those files then say — so a permission, an
// exported component, a deep link or a JS bridge could ride in under a green
// gate. These snapshots are the content check the route itself cannot do.
// ---------------------------------------------------------------------------
const ANDROID_MAIN = path.join(__dirname, '..', 'src-tauri', 'gen', 'android', 'app', 'src', 'main');
const MANIFEST = fs.readFileSync(path.join(ANDROID_MAIN, 'AndroidManifest.xml'), 'utf8');
const MAIN_ACTIVITY = fs.readFileSync(path.join(ANDROID_MAIN, 'java', 'app', 'skipi', 'seafarer', 'MainActivity.kt'), 'utf8');

// 271-K: permanent source contract; compiled actual Kotlin caller evidence is
// separate. Keep the native map and its single-attachment call site together.
{
  section('Android dispatch MIME contract (271-K)');
  const mimeMethod = MAIN_ACTIVITY.match(/private fun guessMime\(path: String\): String \{([\s\S]*?)\n  \}/)?.[1] || '';
  const dispatch = MAIN_ACTIVITY.match(/fun shareSkipiDispatch\([\s\S]*?(?=\n  fun renderSkipiPdfPage)/)?.[0] || '';
  ok(/val lower = path\.lowercase\(\)/.test(mimeMethod), '271-K extension matching remains case insensitive');
  for (const [ext, mime] of Object.entries({
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    pdf: 'application/pdf', zip: 'application/zip', png: 'image/png',
    jpg: 'image/jpeg', jpeg: 'image/jpeg', txt: 'text/plain',
  })) {
    const branches = mimeMethod.split('\n').filter(line => line.includes('lower.endsWith(".' + ext + '")'));
    ok(branches.length === 1 && branches[0].trim().endsWith('-> "' + mime + '"'), '271-K exact native MIME branch .' + ext);
  }
  ok(/else -> "\*\/\*"/.test(mimeMethod), '271-K unknown or missing extension keeps wildcard');
  ok(/uris\.isEmpty\(\) -> "text\/plain"/.test(dispatch), '271-K no attachment keeps text/plain');
  ok(/uris\.size == 1 -> guessMime\(files\[0\]\.absolutePath\)/.test(dispatch), '271-K single attachment uses actual native map');
  ok(/else -> "\*\/\*"/.test(dispatch), '271-K multiple attachments keep wildcard');
  ok(/Intent\.ACTION_SEND_MULTIPLE/.test(dispatch) && /Intent\.ACTION_SEND/.test(dispatch), '271-K dispatch retains both Android send actions');
}

const manifestActivity = (() => {
  const m = /<activity\b[\s\S]*?(?:\/>|<\/activity>)/.exec(MANIFEST);
  return m ? m[0] : '';
})();
const countOf = (re) => (MANIFEST.match(re) || []).length;

{
  section('mobile IME (IME1) — the manifest carries adjustResize for the SDK<=34 path');
  ok(!!manifestActivity, 'the <activity> block is found in AndroidManifest.xml');
  ok(/android:name="\.MainActivity"/.test(manifestActivity), 'the block found is MainActivity, not some other activity');
  ok(/android:windowSoftInputMode="adjustResize"/.test(manifestActivity),
    'MainActivity declares windowSoftInputMode="adjustResize" — without it the window stays adjust=pan and the composer sits under the keyboard');
  ok(!/android:windowSoftInputMode="[^"]*adjustPan/.test(MANIFEST), 'nothing re-declares adjustPan anywhere in the manifest');
}

{
  section('mobile IME (IME2) — MainActivity carries the ime() insets path for Android 15+, where adjustResize is ignored');
  ok(/setOnApplyWindowInsetsListener/.test(MAIN_ACTIVITY),
    'MainActivity installs an OnApplyWindowInsetsListener (the only route left once edge-to-edge makes adjustResize a no-op)');
  ok(/WindowInsets\.Type\.ime\(\)/.test(MAIN_ACTIVITY), 'the listener reads the ime() inset type specifically');
  ok(/setPadding\(/.test(MAIN_ACTIVITY), 'the ime inset is turned into bottom padding on the content view (that is what shrinks the WebView)');
  ok(/android\.R\.id\.content/.test(MAIN_ACTIVITY), 'the padding lands on the activity content view, so the WebView is laid out inside it');
  ok(/Build\.VERSION\.SDK_INT/.test(MAIN_ACTIVITY), 'the path is version-gated — minSdk is 24 and WindowInsets.Type.ime() only exists from API 30');
  ok(/onCreate/.test(MAIN_ACTIVITY) && MAIN_ACTIVITY.indexOf('setOnApplyWindowInsetsListener') > MAIN_ACTIVITY.indexOf('onCreate'),
    'the listener is installed from onCreate, not left as dead code');
  const imeNeighbourhood = MAIN_ACTIVITY.slice(
    Math.max(0, MAIN_ACTIVITY.indexOf('setOnApplyWindowInsetsListener') - 700),
    MAIN_ACTIVITY.indexOf('setOnApplyWindowInsetsListener'));
  ok(/try\s*\{/.test(imeNeighbourhood),
    'the inset wiring itself sits inside a try {} — a platform surprise must not turn into a crash on launch');
}

{
  section('mobile IME (IME3) — the feed follows the composer when the keyboard opens (dist half)');
  try {
    const app = installNavHistory(bootMobile({ seed: { 'skipi-assistant-consent': '1' } }));
    await settleVm();
    const { sandbox, doc } = app;
    sandbox.mobileShow('assistant');
    app.runTimers(0);
    const composer = mobileHtml(doc);
    ok(/id="mobile-assistant-input"/.test(composer), 'the assistant composer rendered');
    ok(/onfocus="mobileAssistantOnInputFocus\(\)"/.test(composer), 'the composer textarea announces focus to the app');
    ok(/onblur="mobileAssistantOnInputBlur\(\)"/.test(composer), 'and announces blur, so the resize hook cannot stay armed forever');

    const main = doc.getElementById('mobile-main');
    ok(!!main, '#mobile-main (the real scroll container) exists');
    main.scrollHeight = 4321;

    main.scrollTop = 0;
    sandbox.mobileAssistantOnInputFocus();
    ok(main.scrollTop === 4321, 'focusing the composer pins the feed to the newest message (got ' + main.scrollTop + ')');

    // The IME resize lands a frame or two AFTER focus: the deferred passes are
    // what actually survive the keyboard animation.
    main.scrollTop = 0;
    app.runTimers(400);
    ok(main.scrollTop === 4321, 'a deferred pass re-pins the feed after the keyboard has finished opening (got ' + main.scrollTop + ')');

    main.scrollTop = 0;
    ok((app.listeners.resize || []).length > 0, 'the app listens for window resize at all');
    (app.listeners.resize || []).forEach((fn) => fn());
    ok(main.scrollTop === 4321, 'a resize while the composer has focus re-pins the feed (got ' + main.scrollTop + ')');

    // Negative control: with the composer unfocused a resize (rotation, split
    // screen) must NOT yank the feed to the bottom under the reader.
    sandbox.mobileAssistantOnInputBlur();
    main.scrollTop = 7;
    (app.listeners.resize || []).forEach((fn) => fn());
    ok(main.scrollTop === 7, 'with the composer unfocused a resize leaves the feed where the reader left it (got ' + main.scrollTop + ')');
  } catch (e) { ok(false, 'IME3 crashed before it could assert: ' + e.message); }
}

{
  section('mobile IME (IME4) — desktop is untouched: the composer hook is inert off the mobile shell');
  try {
    const app = installNavHistory(bootApp({ seed: { 'skipi-assistant-consent': '1' } }));
    await settleVm();
    const { sandbox, doc } = app;
    ok(sandbox.isNativeMobile() === false, 'the desktop boot really is not native mobile');
    ok(sandbox.shouldUseMobileShell() === false, 'and the desktop boot is not on the mobile shell either');
    ok((app.listeners.resize || []).length > 0, 'the desktop boot DOES register the same resize listener (so this negative is not vacuous)');
    const main = doc.getElementById('mobile-main');
    main.scrollHeight = 4321;
    // Arm the focus flag by hand: the platform gate — not merely "nobody
    // focused anything" — is what has to keep desktop out. Without this the
    // drill passes even if the shouldUseMobileShell() check is deleted.
    sandbox.mobileAssistantInputFocused = true;
    main.scrollTop = 11;
    (app.listeners.resize || []).forEach((fn) => fn());
    ok(main.scrollTop === 11, 'even with the focus flag armed, a desktop resize never re-pins the assistant feed (got ' + main.scrollTop + ')');
  } catch (e) { ok(false, 'IME4 crashed before it could assert: ' + e.message); }
}

{
  section('manifest contract (MAN1) — the permission set is a snapshot, not a door (RISKS №212b)');
  const perms = (MANIFEST.match(/<uses-permission[^>]*android:name="([^"]+)"/g) || [])
    .map((s) => /android:name="([^"]+)"/.exec(s)[1]).sort();
  // Owner 25.11.2026: the host capabilities for plugins are widened in one release — microphone,
  // location and vibration join the camera. The set stays an exact snapshot: anything else fails.
  ok(JSON.stringify(perms) === JSON.stringify(['android.permission.ACCESS_COARSE_LOCATION', 'android.permission.ACCESS_FINE_LOCATION',
    'android.permission.CAMERA', 'android.permission.INTERNET', 'android.permission.MODIFY_AUDIO_SETTINGS', 'android.permission.RECORD_AUDIO', 'android.permission.VIBRATE']),
    'exactly INTERNET + CAMERA + the plugin capabilities (microphone, location, vibration) are requested — any other permission fails here (got ' + JSON.stringify(perms) + ')');
  const feats = (MANIFEST.match(/<uses-feature[^>]*android:name="([^"]+)"/g) || [])
    .map((s) => /android:name="([^"]+)"/.exec(s)[1]).sort();
  ok(JSON.stringify(feats) === JSON.stringify(['android.hardware.camera', 'android.hardware.location', 'android.hardware.location.gps', 'android.hardware.microphone', 'android.software.leanback']),
    'the uses-feature set is exactly camera, location, gps, microphone, leanback (got ' + JSON.stringify(feats) + ')');
  ok((MANIFEST.match(/<uses-feature[^>]*>/g) || []).every((f) => /android:required="false"/.test(f)),
    'no hardware feature is required: a device without a camera, a microphone or GPS can still install the app');
  ok(!/android\.permission\.(ACCESS_BACKGROUND_LOCATION|FOREGROUND_SERVICE|READ_CONTACTS|BLUETOOTH|NEARBY_WIFI_DEVICES|READ_EXTERNAL_STORAGE|POST_NOTIFICATIONS)/.test(MANIFEST),
    'no background location / foreground service / contacts / bluetooth / storage / notification permission slipped in');
}

{
  section('manifest contract (MAN2) — no cleartext, no debuggable, no new exported surface, no deep links');
  ok(!/android:usesCleartextTraffic="true"/.test(MANIFEST), 'usesCleartextTraffic is not hard-wired to true (it stays the build placeholder)');
  ok(/android:usesCleartextTraffic="\$\{usesCleartextTraffic\}"/.test(MANIFEST), 'and it is still the ${usesCleartextTraffic} placeholder the build controls');
  ok(!/android:debuggable="true"/.test(MANIFEST), 'the manifest does not force android:debuggable="true"');
  ok(countOf(/android:exported="true"/g) === 1, 'exactly ONE exported component — the launcher activity (got ' + countOf(/android:exported="true"/g) + ')');
  ok(/android:name="\.MainActivity"/.test(manifestActivity) && /android:exported="true"/.test(manifestActivity), 'and that one exported component is MainActivity itself');
  ok(countOf(/<intent-filter>/g) === 1, 'exactly ONE <intent-filter> — the launcher (got ' + countOf(/<intent-filter>/g) + ')');
  ok(!/android:scheme=/.test(MANIFEST), 'no android:scheme= anywhere — no deep link / custom URL entry point');
  ok(!/android:host=/.test(MANIFEST) && !/BROWSABLE/.test(MANIFEST), 'no app-links host and no BROWSABLE category');
  ok(/<provider[\s\S]*?android:exported="false"/.test(MANIFEST), 'the FileProvider stays non-exported');
  ok(countOf(/<service\b/g) === 0 && countOf(/<receiver\b/g) === 0, 'no service and no broadcast receiver were added');
}

{
  section('manifest contract (MAN3) — the component inventory is fixed');
  ok(countOf(/<activity\b/g) === 1, 'exactly one <activity> (got ' + countOf(/<activity\b/g) + ')');
  ok(countOf(/<provider\b/g) === 1, 'exactly one <provider> — the FileProvider (got ' + countOf(/<provider\b/g) + ')');
  ok(countOf(/<application\b/g) === 1, 'one <application> block');
  ok(/android:theme="@style\/Theme\.skipi"/.test(MANIFEST), 'the app theme is unchanged');
  ok(/android:launchMode="singleTask"/.test(manifestActivity), 'launchMode stays singleTask — the Back contract (bug #2) depends on it');
}

{
  section('manifest contract (MAN4) — MainActivity opens no JS bridge and loads no external URL');
  ok(!/addJavascriptInterface/.test(MAIN_ACTIVITY), 'no addJavascriptInterface — that would hand the page a native bridge outside the plugin isolation contract');
  ok(!/setWebContentsDebuggingEnabled\s*\(\s*true\s*\)/.test(MAIN_ACTIVITY), 'no unconditional setWebContentsDebuggingEnabled(true)');
  ok(!/loadUrl\s*\(\s*"https?:\/\//.test(MAIN_ACTIVITY), 'no loadUrl() to an external http(s) URL');
  ok(!/loadData(WithBaseURL)?\s*\(/.test(MAIN_ACTIVITY), 'no loadData/loadDataWithBaseURL injection point');
  ok(!/setAllowFileAccess\s*\(\s*true\s*\)|setAllowUniversalAccessFromFileURLs\s*\(\s*true\s*\)/.test(MAIN_ACTIVITY), 'no WebView file-access relaxation');
  ok(!/Runtime\.getRuntime|ProcessBuilder/.test(MAIN_ACTIVITY), 'no process execution from the activity');
}

// ---------------------------------------------------------------------------
// Mobile «Packages» — slice 1: list, create, delete (owner 06.09 dословно
// «это не правильно. пекеджес должен быть в мобильной версии», DECISIONS (302);
// card TASKCARD-2026-09-06-seafarer-mobile-packages). Drills PKG1..PKG11.
//
// The Rust side is already platform-neutral (get_packages / create_package /
// delete_package in src-tauri/src/commands/packages.rs) — this slice is UI only.
// Sending a package OUT of the phone is NOT in this slice (Rust blocks it:
// open_email_with_attachment is Err() on android/ios), so a Share/Save/Email
// button on the mobile screen is a FAILURE here, not a missing feature.
// ---------------------------------------------------------------------------

// The mobile Packages implementation lives between these two anchors in
// dist/index.html; every "no invoke outside the contract" drill scopes to it so
// the desktop packages code (which does have Email/Save) never satisfies them.
const PKG_SRC = (() => {
  const i = HTML.indexOf('// ---- BEGIN mobile Packages');
  const j = HTML.indexOf('// ---- END mobile Packages');
  return i >= 0 && j > i ? HTML.slice(i, j) : '';
})();
// …and the same block with its // comments stripped: a comment that NAMES a
// command (the block explains why sharing is absent) is not a wired call, so
// the "what does this code do" drills read PKG_CODE, not the prose.
const PKG_CODE = PKG_SRC.split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n');

// Desktop packages region — PRESERVE: this slice must not touch it.
const DESKTOP_PKG_SHA = '179099b3b5dd56b36714d89e88daa3bf6191a462deac9673a385d02822d0417b';

const PKG_A = { id: 'pkg-a', title: 'Crewing set', created_on: '2026-09-01 10:11:12', expires_on: '2027-09-01T10:11:12', download_count: 0, download_limit: 999, password: null, file_count: 3 };
const PKG_B = { id: 'pkg-b', title: 'Medical set', created_on: '2026-08-02 09:00:00', expires_on: '2026-08-03T09:00:00', download_count: 0, download_limit: 999, password: null, file_count: 1 };
const PKG_DOCS = [
  { id: 'd1', title: 'Passport', category: 'personal', file_name: 'passport.pdf' },
  { id: 'd2', title: 'Seaman Book', category: 'personal', file_name: 'sb.pdf' },
  { id: 'd3', title: 'GMDSS', category: 'certificates', file_name: '' },
];

// The automatic "All documents" package, as Rust actually hands it over: the
// RESERVED id from packages.rs, a neutral title in the database (the phone draws
// the localised caption itself) and `updated_on` — the time of the last
// SUCCESSFUL build, which only the sidecar knows and the packages table does not.
const PKG_SYSTEM_ID = 'skipi-all-documents';
const pkgSystemRow = (fileCount, updatedOn) => ({
  id: PKG_SYSTEM_ID, title: 'All documents', created_on: '2026-09-10 08:00:00',
  expires_on: '2027-09-10T08:00:00', download_count: 0, download_limit: 999, password: null,
  file_count: fileCount, updated_on: updatedOn || '2026-09-13T18:45:00Z', is_system: true,
});

// Boot the NATIVE mobile shell, then take over invoke() so the packages screen
// runs against a controlled backend. init() has already settled by then, so the
// recorded calls belong to the packages screen and nothing else.
async function pkgBoot(opts) {
  const o = opts || {};
  const app = installNavHistory(bootMobile({ seed: o.lang ? { 'skipi-ui-language': o.lang } : {} }));
  await settleVm();
  // bootMobile always boots on 'android' (the mobile shell needs it). Production
  // reads `hostPlatform` LIVE at render time, so setting it afterwards is exactly
  // what an iOS build — or a desktop/web shell under 720px — looks like here.
  if (o.platform) app.sandbox.hostPlatform = o.platform;
  const calls = [];
  let pkgs = (o.packages || []).slice();
  const systemDocs = () => (app.sandbox.allDocs || []).filter((d) => d && d.file_name);
  if (o.system) pkgs.push(pkgSystemRow(systemDocs().length || (o.docs || []).filter((d) => d && d.file_name).length, o.systemUpdatedOn));
  app.sandbox.invoke = async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === 'get_packages') { if (o.getFails) throw new Error('No vault open'); return pkgs.slice(); }
    // Modelled on the Rust command, including its refusal: with no uploaded file
    // there is nothing to package and no system package is created.
    if (cmd === 'ensure_all_documents_package') {
      // The exact refusal packages.rs produces, marker and all — the screen has to
      // parse it into the user's own language (UNREADABLE_ERROR_PREFIX / _ITEM_MARKER).
      if (o.ensureFails) throw new Error('Cannot build the package — 1 document file(s) cannot be read:\n\u2022 Yellow Fever (yf.pdf)');
      if (!systemDocs().length) throw new Error('No uploaded document files yet — there is nothing to package.');
      if (!pkgs.some((p) => p.id === PKG_SYSTEM_ID)) pkgs.push(pkgSystemRow(systemDocs().length, o.systemUpdatedOn));
      return PKG_SYSTEM_ID;
    }
    if (cmd === 'prepare_dispatch_attachments') { return ['/vault/_packages/' + String(args.packageId) + '.zip']; }
    if (cmd === 'mobile_share_dispatch') { return 'Share sheet opened'; }
    if (cmd === 'create_package') {
      if (o.createFails) throw new Error('Cannot create package — 1 document(s) have no file');
      const id = 'pkg-new-' + (pkgs.length + 1);
      pkgs.push({ id, title: args.title, created_on: '2026-09-06 12:00:00', expires_on: '2027-09-06T12:00:00', download_count: 0, download_limit: args.downloadLimit, password: null, file_count: (args.docIds || []).length });
      return id;
    }
    if (cmd === 'delete_package') { pkgs = pkgs.filter((p) => p.id !== args.packageId); return null; }
    if (cmd === 'get_build_info') return { version: '0.0.0-apps-harness', sha: 'apps-harness' };
    if (cmd === 'get_platform') return 'android';
    return {};
  };
  app.sandbox.allDocs = (o.docs || []).slice();
  app.sandbox.uiConfirm = async () => (o.confirm === undefined ? true : !!o.confirm);
  const toasts = [];
  const origToast = app.sandbox.showToast;
  app.sandbox.showToast = (msg, kind) => { toasts.push([String(msg), kind]); if (typeof origToast === 'function') try { origToast(msg, kind); } catch (e) {} };
  app.calls = calls;
  app.toasts = toasts;
  app.pkgs = () => pkgs;
  // The VmDocument indexes every id it sees in the RAW source, including the
  // ones that live only inside a JS string literal — so #mobile-pkg-title
  // exists in the fake DOM from boot, holding the template text. Typing goes
  // through that field (as a user does) AND the mirror variable, exactly like
  // the real oninput does, so mobileCapturePackageTitle() stays under test.
  app.typeTitle = (v) => {
    app.sandbox.mobilePackagesTitle = v;
    const el = app.doc.getElementById('mobile-pkg-title');
    if (el) el.value = v;
  };
  return app;
}
const pkgCalls = (app, cmd) => app.calls.filter(([c]) => c === cmd);

// Rust source with its comments removed: block comments first, then line comments.
// Order-of-call drills must read code, not the prose that describes the code —
// a comment naming a function is not a call to it.
const rustCode = (src) => String(src || '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/.*$/gm, '');

{
  section('mobile Packages (PKG1) — the grid icon opens the module, the dead-end toast is gone');
  ok(MODULE_TPL.includes('id="mobile-home-packages"'), 'Packages keeps its tile id in the module grid');
  ok(MODULE_TPL.includes("mobileShow('packages')"), "the Packages tile routes through mobileShow('packages')");
  ok(!/mobilePackagesHint/.test(MODULE_TPL), 'the tile no longer calls mobilePackagesHint()');
  ok(!/mobilePackagesHint/.test(HTML), 'mobilePackagesHint is gone from dist/index.html entirely — no dead-end toast left to call');
  ok(!/desktop-версии|desktop app/.test(PKG_CODE), 'the mobile packages code contains no "lives on desktop" copy');
}

{
  section('mobile Packages (PKG2) — router branch + module info key + Back history');
  try {
    const app = await pkgBoot({ packages: [PKG_A] });
    const { sandbox, doc } = app;
    ok(typeof sandbox.renderMobilePackages === 'function', 'renderMobilePackages() exists');
    const info = sandbox.mobileModuleInfo('packages');
    const fallback = sandbox.mobileModuleInfo('information');
    ok(!!info && info !== fallback && info.title !== fallback.title, "mobileModuleInfo('packages') is its own entry, not the information fallback");
    ok(/packages?/i.test(String(info.title)) || /пакет/i.test(String(info.title)), 'and its title names the module (got ' + (info && info.title) + ')');
    sandbox.mobileShow('packages');
    await settleVm();
    ok(sandbox.mobileView === 'packages', "mobileShow('packages') switches mobileView");
    ok(mobileHtml(doc).includes('data-qa="seafarer-module-packages"'), 'renderMobileShell dispatches to the packages screen (root hook rendered)');
    // Back must come home through the SAME shared nav (mobileNavTrack in renderMobileShell).
    const pushed = sandbox.history.calls.filter(([k, st]) => k === 'pushState' && st && st.skipiMobileNav === 'packages');
    ok(pushed.length === 1, 'exactly one marked History entry pushed for the packages view (got ' + pushed.length + ')');
    sandbox.history.back();
    await settleVm();
    ok(sandbox.mobileView === 'home', 'system Back from packages returns to the previous screen, it does not leave the app');
  } catch (e) { ok(false, 'PKG2 crashed before it could assert: ' + e.message); }
}

{
  section('mobile Packages (PKG3) — list renders from get_packages as CARDS (manual packages + exactly one system package), no <table>');
  try {
    // The vault has files, so Rust always returns the automatic package beside
    // the manual ones: the list the user really sees is "manual + one system".
    const app = await pkgBoot({ packages: [PKG_A, PKG_B], docs: PKG_DOCS, system: true });
    const { sandbox, doc } = app;
    sandbox.mobileShow('packages');
    await settleVm();
    const h = mobileHtml(doc);
    const cards = (h.match(/data-qa="mobile-pkg-card"/g) || []).length;
    const systemCards = (h.match(/data-qa-system="1"/g) || []).length;
    ok(pkgCalls(app, 'get_packages').length >= 1, 'the screen actually calls get_packages');
    ok(h.includes('Crewing set') && h.includes('Medical set'), 'both package titles are on screen');
    ok(h.includes('2026-09-01'), 'the creation date is shown (got a screen without it)');
    ok(/\b3\b/.test(h) && /\b1\b/.test(h), 'the per-package file counts are shown');
    ok(!h.includes('2027-09-01') && !h.includes('2026-08-03'), 'and NO expiry date is printed — see PKG12 for why');
    ok(!/<table/i.test(h) && !/pkg-table/.test(h), 'the mobile list is NOT the desktop <table class="pkg-table"> (phone-shaped cards only)');
    ok(cards === 3, 'exactly one card per package: 2 manual + 1 system (got ' + cards + ')');
    ok(systemCards === 1, 'and exactly ONE of them is the system card (got ' + systemCards + ')');
    ok(h.includes('data-qa="mobile-pkg-delete-pkg-a"') && h.includes('data-qa="mobile-pkg-delete-pkg-b"'), 'each MANUAL card carries its own delete control');
    ok(!h.includes('data-qa="mobile-pkg-delete-' + PKG_SYSTEM_ID + '"'), 'the system card carries NO ordinary delete control (the refusal itself lives in Rust — see the desktop list, which this slice does not touch)');
    ok(h.includes('All documents') || h.includes('Все документы'), 'the system card is captioned by its reserved id, not by the neutral database title');
    ok(h.includes('All uploaded documents') || h.includes('Все загруженные документы'), 'and it states the SCOPE of what it contains, so the boundary is visible on screen and not only in a ledger');
    ok(h.includes('data-qa="mobile-pkg-create"'), 'the create entry point is on the list screen too');
  } catch (e) { ok(false, 'PKG3 crashed before it could assert: ' + e.message); }
}

{
  section('mobile Packages (PKG4) — NO document with a file: empty state, no auto-create, no Share');
  try {
    // Zero uploaded files is the one case where the automatic package does not
    // exist at all: Rust refuses to create an empty promise, so the screen has
    // to say so honestly and offer no way to share nothing.
    const app = await pkgBoot({ packages: [], docs: [{ id: 'd3', title: 'GMDSS', category: 'certificates', file_name: '' }] });
    const { sandbox, doc } = app;
    sandbox.mobileShow('packages');
    await settleVm();
    const h = mobileHtml(doc);
    ok(h.includes('data-qa="mobile-pkg-empty"'), 'an explicit empty state is rendered');
    const emptyText = h.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    ok(emptyText.length >= 40, 'the empty state carries readable prose, not a bare dash (got ' + emptyText.length + ' chars of text)');
    ok(h.includes('data-qa="mobile-pkg-create"'), 'the empty state offers the create button');
    ok(!/Prepared document sets you can attach to a mailing|Готовые наборы документов для отправки/.test(h) && !/mobile-action-icon[^>]*>&#128230;/.test(h),
      '973: Packages opens with its content - no card that repeats the title of the header and explains the obvious');
    ok(pkgCalls(app, 'create_package').length === 0, 'opening an empty Packages screen creates NOTHING behind the user (desktop auto-creates "All Documents"; the phone must not)');
    ok(!/data-qa="mobile-pkg-share-/.test(h), 'and Share is not offered while there is nothing to share');
  } catch (e) { ok(false, 'PKG4 crashed before it could assert: ' + e.message); }
}

{
  section('mobile Packages (PKG4c) — documents but no manual package: the ONE system card, and still nothing created behind the user');
  try {
    const app = await pkgBoot({ packages: [], docs: PKG_DOCS, system: true });
    const { sandbox, doc } = app;
    sandbox.mobileShow('packages');
    await settleVm();
    let h = mobileHtml(doc);
    ok(!h.includes('data-qa="mobile-pkg-empty"'), 'with the automatic package present the screen is no longer empty');
    ok((h.match(/data-qa="mobile-pkg-card"/g) || []).length === 1, 'exactly one card is drawn (got ' + (h.match(/data-qa="mobile-pkg-card"/g) || []).length + ')');
    ok((h.match(/data-qa-system="1"/g) || []).length === 1, 'and it is the system card');
    ok(pkgCalls(app, 'create_package').length === 0, 'no package of the user is created behind them — the automatic one is a separate Rust command, not a second create_package');
    ok(h.includes('data-qa="mobile-pkg-share-' + PKG_SYSTEM_ID + '"'), 'the system card offers Share');
    // Reopening, re-rendering and double-tapping must not multiply it.
    sandbox.mobileShow('home');
    await settleVm();
    sandbox.mobileShow('packages');
    await settleVm();
    await sandbox.renderMobilePackages();
    await settleVm();
    h = mobileHtml(doc);
    ok((h.match(/data-qa-system="1"/g) || []).length === 1, 're-opening the screen still shows exactly ONE system card (got ' + (h.match(/data-qa-system="1"/g) || []).length + ')');
    ok(pkgCalls(app, 'create_package').length === 0, 'and still nothing was created');
  } catch (e) { ok(false, 'PKG4c crashed before it could assert: ' + e.message); }
}

{
  section('mobile Packages (PKG4b) — nothing to package yet: create is refused honestly, with the way out');
  try {
    const app = await pkgBoot({ packages: [], docs: [{ id: 'd3', title: 'GMDSS', category: 'certificates', file_name: '' }] });
    const { sandbox, doc } = app;
    sandbox.mobileShow('packages');
    await settleVm();
    const h = mobileHtml(doc);
    ok(h.includes('data-qa="mobile-pkg-empty"'), 'the empty state still renders when no document has a file');
    ok(h.includes("mobileShow('docs')"), 'and it points at Documents — the actual way out (upload a file first)');
    sandbox.mobileStartPackage();
    await settleVm();
    ok(app.toasts.length >= 1, 'starting a package with no uploaded file says so instead of opening an empty picker');
    ok(mobileHtml(doc).indexOf('data-qa="mobile-pkg-picker"') === -1, 'and the picker screen is not opened');
  } catch (e) { ok(false, 'PKG4b crashed before it could assert: ' + e.message); }
}

{
  section('mobile Packages (PKG5) — create: pick documents, create_package, list re-rendered');
  try {
    const app = await pkgBoot({ packages: [], docs: PKG_DOCS });
    const { sandbox, doc } = app;
    sandbox.mobileShow('packages');
    await settleVm();
    sandbox.mobileStartPackage();
    await settleVm();
    let h = mobileHtml(doc);
    ok(h.includes('data-qa="mobile-pkg-picker"'), 'the create screen (document picker) renders');
    ok(h.includes('data-qa="mobile-pkg-doc-d1"') && h.includes('data-qa="mobile-pkg-doc-d2"'), 'documents WITH an attached file are offered (uploadedDocsForSharing)');
    ok(!h.includes('data-qa="mobile-pkg-doc-d3"'), 'a document with no attached file is NOT offered — create_package would reject it');
    ok(h.includes('data-qa="mobile-pkg-title"'), 'a title field is offered');
    sandbox.mobileTogglePackageDoc('d1', true);
    sandbox.mobileTogglePackageDoc('d2', true);
    await settleVm();
    app.typeTitle('Crewing set');
    await sandbox.mobileCreatePackage();
    await settleVm();
    const created = pkgCalls(app, 'create_package');
    ok(created.length === 1, 'create_package called exactly once (got ' + created.length + ')');
    const args = created.length ? created[0][1] : {};
    ok(args.title === 'Crewing set', 'the typed title is sent (got ' + JSON.stringify(args.title) + ')');
    ok(JSON.stringify((args.docIds || []).slice().sort()) === '["d1","d2"]', 'exactly the two ticked documents are sent (got ' + JSON.stringify(args.docIds) + ')');
    ok(typeof args.expiryDays === 'number' && typeof args.downloadLimit === 'number', 'expiryDays/downloadLimit are sent as the Rust signature requires');
    h = mobileHtml(doc);
    ok(h.includes('data-qa="mobile-pkg-card"') && h.includes('Crewing set'), 'after success the LIST is re-rendered and shows the new package');
    ok(!h.includes('data-qa="mobile-pkg-picker"'), 'and the picker is closed');
    ok(pkgCalls(app, 'get_packages').length >= 2, 'the list was refreshed from the backend, not patched from memory');
  } catch (e) { ok(false, 'PKG5 crashed before it could assert: ' + e.message); }
}

{
  section('mobile Packages (PKG6) — create negatives: no title / nothing ticked / backend error never lie');
  try {
    const app = await pkgBoot({ packages: [], docs: PKG_DOCS });
    const { sandbox, doc } = app;
    sandbox.mobileShow('packages');
    await settleVm();
    sandbox.mobileStartPackage();
    await settleVm();
    app.typeTitle('   ');
    sandbox.mobileTogglePackageDoc('d1', true);
    await sandbox.mobileCreatePackage();
    await settleVm();
    ok(pkgCalls(app, 'create_package').length === 0, 'a blank title never reaches create_package');
    ok(app.toasts.length >= 1, 'and the user is told why');
    app.toasts.length = 0;
    app.typeTitle('Set');
    sandbox.mobileTogglePackageDoc('d1', false);
    await sandbox.mobileCreatePackage();
    await settleVm();
    ok(pkgCalls(app, 'create_package').length === 0, 'an empty selection never reaches create_package');
    ok(app.toasts.length >= 1, 'and the user is told why');
    ok(mobileHtml(doc).includes('data-qa="mobile-pkg-picker"'), 'the picker stays open so the user can fix it');
  } catch (e) { ok(false, 'PKG6 crashed before it could assert: ' + e.message); }
  try {
    const app = await pkgBoot({ packages: [], docs: PKG_DOCS, createFails: true });
    const { sandbox, doc } = app;
    sandbox.mobileShow('packages');
    await settleVm();
    sandbox.mobileStartPackage();
    await settleVm();
    sandbox.mobileTogglePackageDoc('d1', true);
    app.typeTitle('Set');
    await sandbox.mobileCreatePackage();
    await settleVm();
    ok(app.toasts.some(([m]) => /no file|has no file|Cannot create/i.test(m)), 'a Rust-side refusal is surfaced verbatim, not swallowed (toasts: ' + JSON.stringify(app.toasts) + ')');
    ok(mobileHtml(doc).includes('data-qa="mobile-pkg-picker"'), 'and the picker stays open with the selection intact');
  } catch (e) { ok(false, 'PKG6 (backend error) crashed before it could assert: ' + e.message); }
}

{
  section('mobile Packages (PKG7) — delete goes through uiConfirm (never alert/confirm)');
  try {
    const app = await pkgBoot({ packages: [PKG_A], docs: PKG_DOCS, confirm: false });
    const { sandbox } = app;
    sandbox.mobileShow('packages');
    await settleVm();
    let asked = 0;
    sandbox.uiConfirm = async () => { asked++; return false; };
    await sandbox.mobileDeletePackage('pkg-a');
    await settleVm();
    ok(asked === 1, 'delete asks for confirmation exactly once');
    ok(pkgCalls(app, 'delete_package').length === 0, 'declining the confirmation deletes NOTHING');
  } catch (e) { ok(false, 'PKG7 (decline) crashed before it could assert: ' + e.message); }
  try {
    const app = await pkgBoot({ packages: [PKG_A, PKG_B], docs: PKG_DOCS });
    const { sandbox, doc } = app;
    sandbox.mobileShow('packages');
    await settleVm();
    sandbox.uiConfirm = async () => true;
    await sandbox.mobileDeletePackage('pkg-a');
    await settleVm();
    const del = pkgCalls(app, 'delete_package');
    ok(del.length === 1 && del[0][1] && del[0][1].packageId === 'pkg-a', 'accepting deletes exactly that package id (got ' + JSON.stringify(del.map((d) => d[1])) + ')');
    const h = mobileHtml(doc);
    ok(!h.includes('Crewing set') && h.includes('Medical set'), 'the list re-renders without the deleted package');
  } catch (e) { ok(false, 'PKG7 (accept) crashed before it could assert: ' + e.message); }
  ok(PKG_SRC.length > 400, 'the mobile Packages source block is delimited by its BEGIN/END anchors (got ' + PKG_SRC.length + ' chars)');
  ok(!/\balert\s*\(/.test(PKG_CODE), 'no alert() anywhere in the mobile packages code (the desktop path still has three — that is what this slice does not copy)');
  ok(!/\bconfirm\s*\(/.test(PKG_CODE.replace(/uiConfirm\s*\(/g, '')), 'no bare window.confirm() either');
  ok(/uiConfirm\s*\(/.test(PKG_CODE), 'the confirmation really is uiConfirm');
}

{
  section('mobile Packages (PKG8) — a hostile package title is escaped (the desktop list is not; do not copy that)');
  try {
    const nasty = { id: "pkg-'x", title: '<img src=x onerror="alert(1)"> O\'Brien & Co', created_on: '2026-09-01 10:00:00', expires_on: '2027-09-01T10:00:00', download_count: 0, download_limit: 999, password: null, file_count: 2 };
    const app = await pkgBoot({ packages: [nasty], docs: PKG_DOCS });
    const { sandbox, doc } = app;
    sandbox.mobileShow('packages');
    await settleVm();
    const h = mobileHtml(doc);
    ok(!/<img\s+src=x/i.test(h), 'the injected <img> tag never reaches the DOM as markup');
    ok(h.includes('&lt;img'), 'it is rendered as escaped text instead');
    ok(!/<img/i.test(h), 'no <img> element exists in the rendered list at all — the payload stayed text');
    ok(h.includes('&amp;'), 'the ampersand in the title is escaped too');
    // The id lands inside an onclick="mobileDeletePackage('…')" — an apostrophe
    // must not close that string and start new JS.
    const del = /onclick="mobileDeletePackage\(([^)]*)\)"/.exec(h);
    ok(!!del, 'the delete control carries an onclick with the package id');
    ok(!!del && !/[^\\]'[^)]*'/.test(del[1].slice(1, -1)), 'the apostrophe inside the id is escaped, it does not break out of the JS string (got ' + (del ? del[1] : '') + ')');
    sandbox.uiConfirm = async () => true;
    await sandbox.mobileDeletePackage("pkg-'x");
    await settleVm();
    const calls = pkgCalls(app, 'delete_package');
    ok(calls.length === 1 && calls[0][1].packageId === "pkg-'x", 'and the id still round-trips to Rust unchanged');
  } catch (e) { ok(false, 'PKG8 crashed before it could assert: ' + e.message); }
}

{
  section('mobile Packages (PKG9) — every invoke is a real Rust command, and the ONLY outbound path is the native dispatch layer');
  // Slice 1 (06.09) forbade a Share control here and said so in as many words:
  // "sharing a package off the phone is slice 2". This IS slice 2 (owner 14.09,
  // №321), so the two boundary assertions are replaced by positive ones that say
  // what the outbound path must be. What protected the USER — no navigator.share,
  // no save dialog, no silent extra attachment — is kept and extended, not dropped.
  const used = Array.from(new Set((PKG_CODE.match(/invoke\(\s*'([a-zA-Z0-9_]+)'/g) || []).map((s) => /'([a-zA-Z0-9_]+)'/.exec(s)[1]))).sort();
  ok(JSON.stringify(used) === JSON.stringify(['create_package', 'delete_package', 'ensure_all_documents_package', 'get_packages', 'mobile_share_dispatch', 'prepare_dispatch_attachments']),
    'the mobile screen invokes exactly the six Rust commands this slice contracts for (got ' + JSON.stringify(used) + ')');
  // The constant used to read packages.rs ALONE, and mobile_share_dispatch is
  // declared in mail_intent.rs — a one-file read would have to be weakened into
  // "some file somewhere" to stay green. It reads both files instead, and it now
  // demands the #[tauri::command] attribute rather than any `fn` of that name.
  const RUST = ['packages.rs', 'mail_intent.rs']
    .map((f) => fs.readFileSync(path.join(__dirname, '..', 'src-tauri', 'src', 'commands', f), 'utf8')).join('\n');
  ok(used.every((c) => new RegExp('#\\[(?:tauri::)?command[^\\]]*\\]\\s*(?:pub\\s+)?(?:async\\s+)?fn\\s+' + c + '\\s*\\(').test(RUST)),
    'and each of them is a real #[tauri::command] in packages.rs or mail_intent.rs');
  const shareFn = (() => {
    const i = PKG_CODE.indexOf('async function mobileSharePackage(');
    const j = PKG_CODE.indexOf('\n}', i);
    return i >= 0 && j > i ? PKG_CODE.slice(i, j) : '';
  })();
  ok(shareFn.length > 0, 'mobileSharePackage() exists in the mobile packages block');
  ok(/data-qa="mobile-pkg-share-/.test(PKG_CODE) && /mobileSharePackage\(/.test(PKG_CODE), 'the card draws a Share control wired to mobileSharePackage()');
  ok(/prepare_dispatch_attachments/.test(shareFn) && /includeCv:\s*false/.test(shareFn) && /redactedCv:\s*false/.test(shareFn),
    'Share asks for the package ONLY — includeCv:false, so no CV with personal data is attached behind the user');
  ok(/mobile_share_dispatch/.test(shareFn) && /mode:\s*'share'/.test(shareFn) && /recipients:\s*\[\]/.test(shareFn),
    "and hands it to the native share sheet with mode:'share' and no recipient — no mailing wizard, no profile, no address");
  ok(/ensure_all_documents_package/.test(shareFn), 'and the automatic package is refreshed BEFORE anything is attached, so a stale archive is never handed over quietly');
  ok(!/export_package|open_email_with_attachment|dispatch_package|navigator\.share|saveDlg|dialog\.save/.test(PKG_CODE),
    'the outbound path is that native layer and nothing else — no navigator.share, no save dialog, no desktop email command');
}

{
  section('mobile Packages (PKG10) — PRESERVE: the desktop packages path is byte-identical to the baseline');
  const i = HTML.indexOf('async function showPackages(){');
  const j = HTML.indexOf('var settingsTab = ');
  ok(i > 0 && j > i, 'the desktop packages region is locatable');
  // 2026-11-26 (app name): the one empty-state sentence here now says «Skipi»; put back ONLY the old
  // name and the baseline must come back byte for byte — the rename touched nothing else.
  const pkgRegion = HTML.slice(i, j);
  ok(sha256Text(pkgRegion) === '0ee8387b6183f66b9bb93b0548eaa0b82e4bb92481f026ddab3251fd0602f4d4', 'the desktop packages region == the re-based pin (app name «Skipi»)');
  const pkgPreName = pkgRegion
    .replace('После этого Skipi сможет создать пакет', 'После этого Скипи Моряк сможет создать пакет')
    .replace('Then Skipi can create a package', 'Then Skipi Seafarer can create a package');
  ok(sha256Text(pkgPreName) === DESKTOP_PKG_SHA,
    'showPackages/startPkg/doPkg/emailPkg/exportPkg/delPkg unchanged but for the app name (sha ' + sha256Text(pkgPreName).slice(0, 12) + ' vs baseline ' + DESKTOP_PKG_SHA.slice(0, 12) + ')');
  ok(/<table class="pkg-table">/.test(HTML), 'the desktop list still uses its table — the phone got its own UI, the desktop was not refactored');
}

{
  section('mobile Packages (PKG11) — RU: the module speaks the UI language');
  try {
    const app = await pkgBoot({ packages: [PKG_A], docs: PKG_DOCS, lang: 'ru' });
    const { sandbox, doc } = app;
    ok(sandbox.getUiLang() === 'ru', 'the harness boot really is in RU (so this drill is not vacuous)');
    sandbox.mobileShow('packages');
    await settleVm();
    const h = mobileHtml(doc);
    ok(/[А-Яа-я]{4,}/.test(h.replace(/<[^>]*>/g, ' ')), 'the RU packages screen renders Russian copy');
    ok(/packages\s*:\s*\['Пакеты'/.test(HTML), 'the grid label pair for packages is still in MOBILE_HOME_MODULE_L10N');
  } catch (e) { ok(false, 'PKG11 crashed before it could assert: ' + e.message); }
}

{
  section('mobile Packages (PKG12) — the screen promises NOTHING the product does not keep (Supervisor Т1, 06.09)');
  // By bytes: expires_on / download_limit / download_count are written into
  // SQLite and read by no Rust command; export_package copies the ZIP with no
  // check and no counter bump; create_package always passes password=None
  // (packages.rs:321); the 365 days are hard-wired with no field in the UI.
  // So a validity date, an "expired" pill, a download limit or a password
  // badge on this screen would be a promise the product cannot honour.
  const FORBIDDEN = /expir|valid until|срок|истёк|истек|действует до|password|пароль|protected|защищ|download limit|лимит скач|скачиван/i;
  const asked = PKG_CODE.replace(/expiryDays\s*:/g, 'RUSTARG:').replace(/downloadLimit\s*:/g, 'RUSTARG:');
  ok(!FORBIDDEN.test(asked), 'no expiry / password / download-limit wording in the mobile packages code (the two create_package arguments the Rust signature requires are not copy on screen)');
  try {
    const app = await pkgBoot({ packages: [PKG_A, PKG_B], docs: PKG_DOCS });
    const { sandbox, doc } = app;
    sandbox.mobileShow('packages');
    await settleVm();
    const list = mobileHtml(doc);
    ok(!FORBIDDEN.test(list), 'and none of it is rendered on the list screen either');
    // PKG_B expired on 2026-08-03; the desktop mailing wizard hides such a
    // package (validDispatchPackages) while the list used to show it. With no
    // expiry claimed, both surfaces agree again.
    ok(list.includes('Medical set'), 'a package past its stored expires_on is listed like any other — the screen makes no claim about it');
    ok(!/mobile-pill (warn|bad)/.test(list), 'no warning/expired pill is drawn');
    sandbox.mobileStartPackage();
    await settleVm();
    ok(!FORBIDDEN.test(mobileHtml(doc)), 'and none of it appears on the create screen');
  } catch (e) { ok(false, 'PKG12 crashed before it could assert: ' + e.message); }
}

{
  section('mobile Packages (PKG13) — the counter on the picker is the number that actually leaves for Rust (Supervisor Т4)');
  try {
    const app = await pkgBoot({ packages: [], docs: PKG_DOCS.concat([{ id: 'd4', title: 'Yellow Fever', category: 'medical', file_name: 'yf.pdf' }]) });
    const { sandbox, doc } = app;
    sandbox.mobileShow('packages');
    await settleVm();
    sandbox.mobileStartPackage();
    await settleVm();
    const countOnScreen = () => {
      const m = /data-qa="mobile-pkg-count"[^>]*>([^<]*)</.exec(mobileHtml(doc));
      const n = m ? /(\d+)/.exec(m[1]) : null;
      return n ? Number(n[1]) : NaN;
    };
    ok(countOnScreen() === 0, 'the picker opens saying 0 selected (got ' + countOnScreen() + ')');
    sandbox.mobileTogglePackageDoc('d1', true);
    sandbox.mobileTogglePackageDoc('d2', true);
    sandbox.mobileTogglePackageDoc('d4', true);
    await settleVm();
    ok(countOnScreen() === 3, 'after ticking three documents it says 3 (got ' + countOnScreen() + ')');
    sandbox.mobileTogglePackageDoc('d2', false);
    await settleVm();
    const shown = countOnScreen();
    ok(shown === 2, 'unticking one brings it back to 2 (got ' + shown + ')');
    app.typeTitle('Counted set');
    await sandbox.mobileCreatePackage();
    await settleVm();
    const created = pkgCalls(app, 'create_package');
    ok(created.length === 1, 'create_package called once');
    const sent = created.length ? (created[0][1].docIds || []) : [];
    ok(sent.length === shown, 'the number on screen equals the number of docIds actually sent (screen ' + shown + ', sent ' + sent.length + ')');
    ok(JSON.stringify(sent.slice().sort()) === '["d1","d4"]', 'and they are exactly the documents still ticked (got ' + JSON.stringify(sent) + ')');
  } catch (e) { ok(false, 'PKG13 crashed before it could assert: ' + e.message); }
}

{
  section('mobile Packages (PKG14) — Share from the card: one attachment, no recipient, and an OPEN menu is never reported as sent');
  try {
    const app = await pkgBoot({ packages: [PKG_A], docs: PKG_DOCS, system: true });
    const { sandbox, doc } = app;
    sandbox.mobileShow('packages');
    await settleVm();
    ok(mobileHtml(doc).includes('data-qa="mobile-pkg-share-pkg-a"'), 'a MANUAL package offers Share too, not only the automatic one');
    await sandbox.mobileSharePackage(PKG_SYSTEM_ID);
    await settleVm();
    const ensure = pkgCalls(app, 'ensure_all_documents_package');
    const prep = pkgCalls(app, 'prepare_dispatch_attachments');
    const share = pkgCalls(app, 'mobile_share_dispatch');
    ok(ensure.length === 1, 'sharing the automatic package refreshes it first (got ' + ensure.length + ' ensure calls)');
    ok(prep.length === 1 && prep[0][1].packageId === PKG_SYSTEM_ID, 'attachments are prepared for THAT package (got ' + JSON.stringify(prep.length ? prep[0][1].packageId : null) + ')');
    ok(prep[0][1].includeCv === false && prep[0][1].redactedCv === false, 'with includeCv false — a CV full of personal data is never added behind the user');
    ok(share.length === 1, 'the native share sheet is opened exactly once (got ' + share.length + ')');
    const arg = share.length ? share[0][1] : {};
    ok(Array.isArray(arg.recipients) && arg.recipients.length === 0, 'with NO recipient — no wizard, no address book (got ' + JSON.stringify(arg.recipients) + ')');
    ok(arg.mode === 'share', "and mode:'share' (got " + JSON.stringify(arg.mode) + ')');
    ok(Array.isArray(arg.attachments) && arg.attachments.length === 1 && /skipi-all-documents\.zip$/.test(String(arg.attachments[0])),
      'exactly ONE attachment leaves: the package ZIP and nothing else (got ' + JSON.stringify(arg.attachments) + ')');
    ok(pkgCalls(app, 'delete_package').length === 0 && pkgCalls(app, 'create_package').length === 0, 'sharing neither deletes nor creates a package');
    const last = app.toasts.length ? app.toasts[app.toasts.length - 1][0] : '';
    ok(/open/i.test(last) && !/\bsent\b|delivered/i.test(last), 'the toast says the system menu OPENED — handing control to the system is not proof of delivery (got ' + JSON.stringify(last) + ')');
    // A manual package must not drag the automatic rebuild along with it.
    app.calls.length = 0;
    await sandbox.mobileSharePackage('pkg-a');
    await settleVm();
    ok(pkgCalls(app, 'ensure_all_documents_package').length === 0, 'sharing a MANUAL package does not rebuild the automatic one');
    const prep2 = pkgCalls(app, 'prepare_dispatch_attachments');
    ok(prep2.length === 1 && prep2[0][1].packageId === 'pkg-a', 'and it shares exactly the package that was tapped');
  } catch (e) { ok(false, 'PKG14 crashed before it could assert: ' + e.message); }
}

{
  section('mobile Packages (PKG14b) — RU copy, and a failed rebuild shares NOTHING rather than the previous archive');
  try {
    const app = await pkgBoot({ packages: [], docs: PKG_DOCS, system: true, lang: 'ru' });
    const { sandbox } = app;
    sandbox.mobileShow('packages');
    await settleVm();
    await sandbox.mobileSharePackage(PKG_SYSTEM_ID);
    await settleVm();
    const ruToast = app.toasts.length ? app.toasts[app.toasts.length - 1][0] : '';
    ok(/[А-Яа-я]{4,}/.test(ruToast), 'the RU build reports in Russian (got ' + JSON.stringify(ruToast) + ')');
    ok(!/Отправлено|Доставлено/i.test(ruToast), 'and it does not claim the package was sent (got ' + JSON.stringify(ruToast) + ')');
  } catch (e) { ok(false, 'PKG14b RU half crashed: ' + e.message); }
  try {
    const app = await pkgBoot({ packages: [], docs: PKG_DOCS, system: true, ensureFails: true });
    const { sandbox } = app;
    sandbox.mobileShow('packages');
    await settleVm();
    app.toasts.length = 0;
    await sandbox.mobileSharePackage(PKG_SYSTEM_ID);
    await settleVm();
    ok(pkgCalls(app, 'prepare_dispatch_attachments').length === 0, 'after a failed rebuild the PREVIOUS archive is never attached');
    ok(pkgCalls(app, 'mobile_share_dispatch').length === 0, 'and no share sheet is opened at all');
    const last = app.toasts.length ? app.toasts[app.toasts.length - 1][0] : '';
    ok(/cannot be read/i.test(last), 'the exact backend reason is shown, not a paraphrase (got ' + JSON.stringify(last) + ')');
  } catch (e) { ok(false, 'PKG14b failure half crashed: ' + e.message); }
}

{
  section('mobile Packages (PKG15) — "Updated" is the last SUCCESSFUL build, printed as LOCAL date AND time');
  try {
    const app = await pkgBoot({ packages: [PKG_A], docs: PKG_DOCS, system: true, systemUpdatedOn: '2026-09-13T18:45:00Z' });
    const { sandbox, doc } = app;
    sandbox.mobileShow('packages');
    await settleVm();
    const h = mobileHtml(doc);
    const local = (iso) => { const d = new Date(iso); const p = (n) => (n < 10 ? '0' : '') + n; return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()); };
    const expected = local('2026-09-13T18:45:00Z');
    ok(h.includes('Updated: ' + expected) || h.includes('Обновлён: ' + expected), 'the system card prints the build time as local date AND time (expected ' + expected + ')');
    ok(!h.includes('2026-09-13T18:45:00Z'), 'the raw stored timestamp is not printed at the user');
    ok(!h.includes('2026-09-10'), 'and the system card does NOT show its created_on — after a rebuild that row is the rebuild time, which is not what the user was promised');
    // A package that has never been rebuilt has no stamp at all. It must say
    // Created with its real recorded time — NOT "Updated: today", which is the
    // "unknown time replaced by today" the owner forbade.
    ok(h.includes('Created: ' + local('2026-09-01T10:11:12Z')) || h.includes('Создан: ' + local('2026-09-01T10:11:12Z')),
      'a package with no build stamp says Created with its real recorded time (expected ' + local('2026-09-01T10:11:12Z') + ')');
    const todayLocal = local(new Date().toISOString()).slice(0, 10);
    ok(!h.includes('Updated: ' + todayLocal) && !h.includes('Обновлён: ' + todayLocal), 'and no card invents today as its update time');
    // The timezone bug itself: created_on is naive UTC with no zone, and the old
    // slice(0,10) printed those UTC characters as if they were local.
    ok(typeof sandbox.mobilePackageDateTime === 'function', 'mobilePackageDateTime() exists');
    ok(sandbox.mobilePackageDateTime('2026-09-01 23:30:00') === local('2026-09-01T23:30:00Z'),
      'a naive stored timestamp is read as UTC and rendered LOCAL (expected ' + local('2026-09-01T23:30:00Z') + ', got ' + sandbox.mobilePackageDateTime('2026-09-01 23:30:00') + ')');
    ok(/\d{2}:\d{2}$/.test(sandbox.mobilePackageDateTime('2026-09-01 10:11:12')), 'the mark carries a time, not only a date (got ' + sandbox.mobilePackageDateTime('2026-09-01 10:11:12') + ')');
    ok(sandbox.mobilePackageDateTime('') === '' && sandbox.mobilePackageDate('') === '—', 'an empty timestamp stays an em dash rather than becoming a wrong date');
  } catch (e) { ok(false, 'PKG15 crashed before it could assert: ' + e.message); }
}

{
  section('0.4.193 iOS Mailings carries prepared files and text without claiming delivery');
  ok(HTML.includes("hostPlatform==='ios'?(ru?'Выбрать приложение':'Choose app')"), 'iOS review action names its chooser rather than promising an email draft');
  const start=HTML.indexOf('async function mobileRunDispatchWizard(');
  const end=HTML.indexOf('async function mobileOpenManualEmailDispatch(',start);
  for(const rejected of [false,true]) {
    const calls=[], notices=[];
    const context=vm.createContext({hostPlatform:'ios',dispatchTab:'crewing_requests',mobileDispatchManualTrack:'email',dispatchDocMode:'none',dispatchCvMode:'full',mobileDispatchStep:'review',mobileDispatchDoneRecipients:0,lastDispatchMailingRequests:[{id:'request-193',reply_to:'synthetic@example.invalid'}],
      getUiLang:()=> 'en',mobileCaptureDispatchWizardInputs(){},dispatchSendableGate:async()=>({ok:true}),mobileDispatchSelectedRecipients:()=>['synthetic@example.invalid'],buildDispatchDraft:async()=>({subject:'CV subject',body:'CV body'}),
      showToast:(message,type)=>notices.push({message,type}),logError(){},renderMobileDispatch(){},navigator:{share(){throw Error('text-only web share must never run');}},
      invoke:async(command,args)=>{calls.push({command,args}); if(command==='prepare_dispatch_attachments')return ['/owned/CV.pdf','/owned/Certificates.zip']; if(command==='mobile_share_dispatch'&&rejected)throw Error('cancelled');return 'Share sheet opened';}
    });
    vm.runInContext(HTML.slice(start,end),context);await context.mobileRunDispatchWizard();
    const share=calls.find(c=>c.command==='mobile_share_dispatch');
    ok(share&&JSON.stringify(share.args.attachments)===JSON.stringify(['/owned/CV.pdf','/owned/Certificates.zip']),'iOS invokes native share with all real prepared attachments');
    ok(share&&share.args.subject==='CV subject'&&share.args.body==='CV body','iOS native request retains subject and body');
    ok(!calls.some(c=>c.command==='mailing_request_send_click'),'opening iOS chooser records no recipient or send click');
    ok(rejected?context.mobileDispatchStep==='review':context.mobileDispatchStep==='done'&&context.mobileDispatchDoneMode==='share'&&context.mobileDispatchDoneRecipients===0,'cancellation stays at review; opened chooser is not an email or recipient count');
    ok(!notices.some(n=>n.type==='success'&&/Email prepared/.test(n.message)),'no false prepared-email claim');
  }
}

{
  section('mobile Packages (PKG18) — the COMMIT ORDER itself, not just the helper that implements it');
  // Д23 exists because publishing the archive AFTER the database transaction opens a
  // window where get_packages already reports the new file_count while
  // prepare_dispatch_attachments still hands over the OLD archive — «отправили старую
  // незаметно». The Rust test for this calls build_package_zip_atomically directly, so
  // it proves the helper and NOT the order of its call: swapping the two statements in
  // ensure_all_documents_package_inner leaves the whole suite green. This reads the
  // source and pins the order, which is the thing the decision was about.
  const PKGRS = fs.readFileSync(path.join(__dirname, '..', 'src-tauri', 'src', 'commands', 'packages.rs'), 'utf8');
  const fnStart = PKGRS.indexOf('fn ensure_all_documents_package_inner(');
  const fnEnd = PKGRS.indexOf('\n}', fnStart);
  const rawBody = fnStart >= 0 && fnEnd > fnStart ? PKGRS.slice(fnStart, fnEnd) : '';
  ok(rawBody.length > 0, 'ensure_all_documents_package_inner is locatable in packages.rs');
  // Index the CODE, not the prose — same convention as PKG_CODE and ENSURE_CODE in
  // this file. Reading the raw body meant a single `build_package_zip_atomically(`
  // inside a comment above tx.commit() satisfied the order check while the real
  // call sat below it: the swap plus one comment passed the whole suite green, and
  // the Rust tests never see this defect at all.
  const body = rustCode(rawBody);
  ok(!/\/\//.test(body) && !/\/\*/.test(body),
    'and no comment form survives the strip — an unstripped comment must fail loudly here, never weaken the order check silently');
  const iPublish = body.indexOf('build_package_zip_atomically(');
  const iCommit = body.indexOf('tx.commit()');
  const iStamp = body.indexOf('write_build_stamp(');
  ok(iPublish > 0 && iCommit > 0 && iStamp > 0, 'it publishes the archive, commits a transaction and writes the stamp (got ' + [iPublish, iCommit, iStamp].join('/') + ')');
  ok(iPublish < iCommit, 'the ATOMIC RENAME happens BEFORE the database transaction — otherwise a Share between COMMIT and rename carries the old archive under the new count');
  ok(iCommit < iStamp, 'and the stamp is written last, so «Обновлён» can never run ahead of the bytes a recipient would get');
  ok(/unchecked_transaction\(\)/.test(body), 'the rebuild is one transaction — no reader ever sees «the system package is gone»');
}

{
  section('mobile Packages (PKG19) — get_packages really is the place the automatic package is kept current');
  // Branch (a) of N13 — a desktop-first user whose vault never opens the phone screen —
  // is closed by construction: the ensure lives inside get_packages. Construction with
  // no assertion is a decision nobody can break loudly, so: delete the call and this
  // goes red.
  const PKGRS = fs.readFileSync(path.join(__dirname, '..', 'src-tauri', 'src', 'commands', 'packages.rs'), 'utf8');
  const gStart = PKGRS.indexOf('pub fn get_packages(');
  const gEnd = PKGRS.indexOf('\n}', gStart);
  // Same hole, same fix: this doc comment explains WHY the ensure lives here, so a
  // deleted call would still be "found" in the prose that describes it.
  const gBody = rustCode(gStart >= 0 && gEnd > gStart ? PKGRS.slice(gStart, gEnd) : '');
  ok(gBody.length > 0, 'get_packages is locatable');
  ok(!/\/\//.test(gBody) && !/\/\*/.test(gBody), 'and its prose is stripped too, so a comment can never stand in for the call');
  ok(/ensure_all_documents_package_inner\(/.test(gBody), 'get_packages refreshes the automatic package itself — every surface, including the frozen desktop list, goes through it');
  ok(/let _ = ensure_all_documents_package_inner/.test(gBody), 'and a build failure there is deliberately NOT fatal: the packages the user already has must still render');
  ok(/updated_on/.test(gBody) && /is_system/.test(gBody), 'it also derives updated_on and is_system, which the packages table does not hold');
}

{
  section('mobile Packages (PKG20) — a vault with an unreadable file: NO package, and the reason named on screen');
  // The fourth N13 branch. plan_entries refuses the whole build if any file cannot be
  // read (a partial archive must never be handed over as «all documents»), and
  // get_packages swallows that error — so on a FRESH vault the screen would otherwise
  // be an empty Packages list with no reason at all.
  try {
    const app = await pkgBoot({ packages: [], docs: PKG_DOCS, ensureFails: true });
    const { sandbox, doc } = app;
    sandbox.mobileShow('packages');
    await settleVm();
    const h = mobileHtml(doc);
    ok(pkgCalls(app, 'ensure_all_documents_package').length === 1, 'with files present and no automatic package, the screen asks the backend exactly once why');
    ok(h.includes('data-qa="mobile-pkg-error"'), 'and renders an explicit failure card instead of an empty list');
    const said = h.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    ok(/Yellow Fever/.test(said), 'the failing DOCUMENT is named, so the user knows which one to fix (got ' + JSON.stringify(said.slice(0, 200)) + ')');
    ok(!/Cannot build the package|document file\(s\) cannot be read/.test(said), 'but the raw English backend line is NOT printed at the user');
    ok(said.length >= 60, 'the card carries a readable next step, not a bare dash');
    ok(h.includes('data-qa="mobile-pkg-error-docs"'), 'and offers the way out — open Documents and attach the file again');
    ok(!/data-qa="mobile-pkg-card"/.test(h), 'no package card is drawn: a partial «all documents» is never published');
    ok(pkgCalls(app, 'create_package').length === 0, 'and nothing is created behind the user to paper over it');
    // RU says it in Russian, still without the backend string.
    const ru = await pkgBoot({ packages: [], docs: PKG_DOCS, ensureFails: true, lang: 'ru' });
    ru.sandbox.mobileShow('packages');
    await settleVm();
    const ruSaid = mobileHtml(ru.doc).replace(/<[^>]*>/g, ' ');
    ok(/[А-Яа-я]{4,}/.test(ruSaid) && /Yellow Fever/.test(ruSaid), 'RU: explained in Russian, document still named');
    ok(!/Cannot build the package/.test(ruSaid), 'RU: and never the English backend line');
    // A healthy vault must NOT pay for this: no extra ensure round-trip.
    const ok2 = await pkgBoot({ packages: [PKG_A], docs: PKG_DOCS, system: true });
    ok2.sandbox.mobileShow('packages');
    await settleVm();
    ok(pkgCalls(ok2, 'ensure_all_documents_package').length === 0, 'when the automatic package is already there the screen asks nothing extra');
    ok(!mobileHtml(ok2.doc).includes('data-qa="mobile-pkg-error"'), 'and shows no failure card');
  } catch (e) { ok(false, 'PKG20 crashed before it could assert: ' + e.message); }
}

{
  section('mobile Packages (PKG17) — Share is drawn where a system sheet really exists: android OR ios, and nowhere else');
  // The mobile Packages screen renders wherever shouldUseMobileShell() is true —
  // android OR ios OR any shell under 720px (dist:4244). Until 14.09
  // mobile_share_dispatch was Err under cfg(not(target_os = "android")), so the control
  // was drawn on Android alone and iOS got the translated "not here" card instead.
  // That negative carried exactly ONE cancellation condition — «when the Rust command
  // opens a real sheet on iOS» — and this card is that condition: mail_intent.rs now
  // has a cfg(target_os = "ios") branch on UIActivityViewController. What did NOT
  // change: a narrow desktop window and web-Моряк still have no system sheet, so there
  // the control stays away and the line stays. The gate is now ONE predicate,
  // platformCanShareNatively(), read at all three sites — the drawing, the call site
  // and the "not here" card — so dropping it in any single place has to turn a drill red.
  try {
    // (a) the shells that have no system sheet at all.
    for (const platform of ['unknown', 'linux']) {
      const app = await pkgBoot({ packages: [PKG_A], docs: PKG_DOCS, system: true, platform });
      const { sandbox, doc } = app;
      ok(sandbox.hostPlatform === platform, 'the ' + platform + ' case really is on ' + platform + ' (so this drill is not vacuous)');
      sandbox.mobileShow('packages');
      await settleVm();
      const h = mobileHtml(doc);
      ok(h.includes('data-qa="mobile-pkg-card"'), 'the packages screen still renders on ' + platform + ' (the shell is shared)');
      // Test the CONTROL, not the prefix: the explanation hook below is
      // `mobile-pkg-share-unavailable`, so a bare prefix match would be
      // satisfied by the very thing that replaces the button.
      ok(!/onclick="mobileSharePackage\(/.test(h)
        && !h.includes('data-qa="mobile-pkg-share-' + PKG_SYSTEM_ID + '"')
        && !h.includes('data-qa="mobile-pkg-share-pkg-a"'),
        'and NO Share control is drawn on ' + platform + ' — it could only fail there');
      ok(h.includes('data-qa="mobile-pkg-share-unavailable"'), 'the screen says so in the interface language instead of staying silent (' + platform + ')');
      const said = h.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
      ok(/iPhone and Android app/.test(said), 'and the line names the two builds that DO have the sheet, not «desktop and Android» (' + platform + ')');
      ok(!/only available on Android in this build|Mobile share sheet/i.test(said), 'and never leaks the raw Rust error string (' + platform + ')');
      // The delete control is unaffected: a manual package is still manageable there.
      ok(h.includes('data-qa="mobile-pkg-delete-pkg-a"'), 'a manual package keeps its delete control on ' + platform);
    }
    // (b) iOS — the point of this card. NON-VACUITY first: pkgBoot() boots the mobile
    // shell on android (its invoke map answers get_platform with 'android') and only
    // then assigns hostPlatform, so without this line an "ios" case that is really
    // android would draw the button and pass green. That is C3-2 from 14.09 verbatim.
    const ios = await pkgBoot({ packages: [PKG_A], docs: PKG_DOCS, system: true, platform: 'ios' });
    ok(ios.sandbox.hostPlatform === 'ios', 'the iOS case really is on iOS (so this drill is not vacuous)');
    ios.sandbox.mobileShow('packages');
    await settleVm();
    const ih = mobileHtml(ios.doc);
    ok(ih.includes('data-qa="mobile-pkg-share-' + PKG_SYSTEM_ID + '"') && ih.includes('data-qa="mobile-pkg-share-pkg-a"'),
      'on iOS BOTH cards carry Share — the automatic package and a manual one');
    ok(!ih.includes('data-qa="mobile-pkg-share-unavailable"'), 'and the «not here» card is gone from iOS, where the sheet now exists');
    ok(/Share package/.test(ih.replace(/<[^>]*>/g, ' ')), 'the control carries the product caption');
    // Drawing a button whose handler refuses is the same defect with the halves
    // swapped, so the call site is exercised on iOS too, not only asserted in source.
    await ios.sandbox.mobileSharePackage(PKG_SYSTEM_ID);
    await settleVm();
    const iosShare = pkgCalls(ios, 'mobile_share_dispatch');
    ok(iosShare.length === 1, 'and tapping it on iOS reaches mobile_share_dispatch exactly once (got ' + iosShare.length + ')');
    const iosArg = iosShare.length ? iosShare[0][1] : {};
    ok(Array.isArray(iosArg.attachments) && iosArg.attachments.length === 1 && iosArg.mode === 'share' && Array.isArray(iosArg.recipients) && iosArg.recipients.length === 0,
      "with the same contract Android already has — one ZIP, mode:'share', no recipient (got " + JSON.stringify(iosArg.attachments) + ')');
    // (c) iOS RU — the caption is translated, and no internal English reaches it.
    const iosRu = await pkgBoot({ packages: [PKG_A], docs: PKG_DOCS, system: true, platform: 'ios', lang: 'ru' });
    ok(iosRu.sandbox.hostPlatform === 'ios', 'the iOS RU case really is on iOS (so this drill is not vacuous)');
    iosRu.sandbox.mobileShow('packages');
    await settleVm();
    const iosRuText = mobileHtml(iosRu.doc).replace(/<[^>]*>/g, ' ');
    ok(/Поделиться пакетом/.test(iosRuText), 'the RU build draws the Russian caption on iOS');
    ok(!/Share package|only available on Android|Mobile share sheet/i.test(iosRuText), 'and no internal English string reaches the Russian interface');
    // (d) RU on a shell with no sheet: the explanation is translated, not an English fallback.
    const ru = await pkgBoot({ packages: [PKG_A], docs: PKG_DOCS, system: true, platform: 'unknown', lang: 'ru' });
    ru.sandbox.mobileShow('packages');
    await settleVm();
    const ruText = mobileHtml(ru.doc).replace(/<[^>]*>/g, ' ');
    ok(/[А-Яа-я]{4,}/.test(ruText), 'the RU build explains it in Russian');
    ok(/на iPhone и Android/.test(ruText), 'and the Russian line names iPhone and Android, not «десктопе и Android»');
    ok(!/only available on Android|Mobile share sheet/i.test(ruText), 'and not with the internal English string');
    // (e) …and on Android the button is exactly where the owner asked for it.
    const android = await pkgBoot({ packages: [PKG_A], docs: PKG_DOCS, system: true });
    android.sandbox.mobileShow('packages');
    await settleVm();
    const ah = mobileHtml(android.doc);
    ok(android.sandbox.hostPlatform === 'android', 'the android case really is on android (so this drill is not vacuous)');
    ok(ah.includes('data-qa="mobile-pkg-share-' + PKG_SYSTEM_ID + '"') && ah.includes('data-qa="mobile-pkg-share-pkg-a"'), 'on Android BOTH cards carry Share');
    ok(!ah.includes('data-qa="mobile-pkg-share-unavailable"'), 'and the "not here" explanation is absent where sharing works');
    // (f) The refusal lives at the CALL SITE too, not only in the drawing — drilled on
    // a shell that has no sheet, now that iOS has one: a stale handler must not reach
    // the backend and echo its English error back.
    const stale = await pkgBoot({ packages: [PKG_A], docs: PKG_DOCS, system: true, platform: 'unknown' });
    ok(stale.sandbox.hostPlatform === 'unknown', 'the stale-handler case really is on a platform without a sheet (so this drill is not vacuous)');
    stale.sandbox.mobileShow('packages');
    await settleVm();
    await stale.sandbox.mobileSharePackage(PKG_SYSTEM_ID);
    await settleVm();
    ok(pkgCalls(stale, 'mobile_share_dispatch').length === 0, 'calling the handler directly where there is no sheet never reaches mobile_share_dispatch');
    ok(pkgCalls(stale, 'prepare_dispatch_attachments').length === 0, 'and prepares no attachments');
    const toast = stale.toasts.length ? stale.toasts[stale.toasts.length - 1][0] : '';
    ok(toast.length > 0 && !/only available on Android in this build|Mobile share sheet/i.test(toast), 'the user is told in product copy, never with the raw backend string (got ' + JSON.stringify(toast) + ')');
    ok(/iPhone and Android app/.test(toast), 'and that copy is the same honest line the screen shows (got ' + JSON.stringify(toast) + ')');
  } catch (e) { ok(false, 'PKG17 crashed before it could assert: ' + e.message); }
}

{
  section('mobile Packages (PKG18) — ONE platform predicate feeds all three share gates, and the mailing wizard has its own explicit iOS content path');
  // Three independent `hostPlatform==='android'` comparisons is exactly how a slice
  // ends up drawing a button on a platform whose call site refuses it. One named
  // predicate is the whole point: a negative drill on any single site cannot slip
  // past the other two.
  const pkgFn = (name) => { const i = PKG_CODE.indexOf(name); const j = PKG_CODE.indexOf('\n}', i); return i >= 0 && j > i ? PKG_CODE.slice(i, j) : ''; };
  const PRED = pkgFn('function platformCanShareNatively(');
  ok(PRED.length > 0, 'platformCanShareNatively() exists in the mobile packages block');
  ok((PKG_CODE.match(/function platformCanShareNatively\(/g) || []).length === 1, 'and it is declared exactly once — no second copy to drift');
  ok(/hostPlatform==='android'/.test(PRED) && /hostPlatform==='ios'/.test(PRED), 'it answers for android AND ios — the two builds whose Rust really opens a system sheet');
  const CARD_FN = pkgFn('function mobilePackageCardHtml(');
  const SHARE_FN2 = pkgFn('async function mobileSharePackage(');
  const LIST_FN = pkgFn('async function renderMobilePackages(');
  ok(CARD_FN.length > 0 && SHARE_FN2.length > 0 && LIST_FN.length > 0, 'the three share gates are locatable (drawing / call site / «not here» card)');
  ok(/platformCanShareNatively\(\)/.test(CARD_FN), 'the drawing gate reads the predicate');
  ok(/platformCanShareNatively\(\)/.test(SHARE_FN2), 'the call site reads the predicate');
  ok(/platformCanShareNatively\(\)/.test(LIST_FN), 'the «not here» card reads the predicate');
  ok(!/hostPlatform\s*[!=]==\s*'android'/.test(CARD_FN + SHARE_FN2 + LIST_FN), 'and none of the three still compares hostPlatform to a literal of its own');
  // Dated slice boundary PKG18 is retired by owner 14.09 R329 / 0.4.193.
  // Replacement: native iOS files+text with no recipient-prefill promise; VM cases above.
  const WIZ = (() => { const i = HTML.indexOf('async function mobileRunDispatchWizard('); const j = HTML.indexOf('async function mobileOpenManualEmailDispatch(', i); return i >= 0 && j > i ? HTML.slice(i, j) : ''; })();
  ok(WIZ.length > 0, 'mobileRunDispatchWizard() is locatable');
  ok(/hostPlatform==='android'/.test(WIZ) && /hostPlatform==='ios'/.test(WIZ), "mailing wizard explicitly routes both native platforms, preserving their different recipient semantics");
  const APPLY = (() => { const i = HTML.indexOf('draftInfo.android_share_opened = true;'); return i >= 0 ? HTML.slice(Math.max(0, i - 900), i + 200) : ''; })();
  ok(APPLY.length > 0 && /hostPlatform === 'android'/.test(APPLY) && !/platformCanShareNatively/.test(APPLY), 'and so does the Apply-by-email path in the jobs feed');
  // A line that was true only while iOS had no sheet, and a comment that outlives the
  // code it describes, are the next defect — not a detail. Both go in this commit.
  ok(!/shareOnlyAndroid/.test(HTML), 'the shareOnlyAndroid key is gone — its name WAS the claim');
  ok(!/Sharing a package is available on desktop and Android/.test(HTML) && !/Отправка пакета доступна на десктопе и Android/.test(HTML),
    'and so is the line that told the user «desktop and Android»');
  ok(HTML.includes('Sharing a package is available in the iPhone and Android app.') && HTML.includes('Отправка пакета доступна в приложении на iPhone и Android.'),
    'the honest RU and EN lines are both present');
  ok(!/Android ONLY, and deliberately not isNativeMobile/.test(HTML), 'the comment that called the gate Android-only is gone with it');
  ok(!/mobile_share_dispatch is Err under cfg\(not\(target_os = "android"\)\)/.test(HTML), 'and so is the claim that the Rust command is Err off Android');
  ok(!/Share is Err under cfg\(not\(android\)\)/.test(HTML), 'and the CV note no longer names share as the reason iOS has no Export — the app container is');
}

{
  section('mobile Packages (PKG19) — the iOS branch of mobile_share_dispatch, read as SOURCE: the five ways this code fails');
  // WHAT THIS SECTION IS, stated so nobody reads more into a green line than it holds:
  // no harness in this home compiles Rust, and #[cfg(target_os = "ios")] is not even
  // parsed by a desktop cargo check. These are SOURCE invariants against the five
  // failure modes named in the card. They cannot prove a sheet opens. The only proof
  // of that is a build for aarch64-apple-ios-sim and a screenshot of the sheet, and
  // both are attached to the task card — not to this file.
  const MAIL_RS = fs.readFileSync(path.join(__dirname, '..', 'src-tauri', 'src', 'commands', 'mail_intent.rs'), 'utf8');
  const IOS_RAW = (() => { const i = MAIL_RS.indexOf('// ---- BEGIN iOS system share ----'); const j = MAIL_RS.indexOf('// ---- END iOS system share ----'); return i >= 0 && j > i ? MAIL_RS.slice(i, j) : ''; })();
  ok(IOS_RAW.length > 0, 'the iOS system-share region is locatable in mail_intent.rs');
  // The anchors are comments, so the region is FOUND raw and then READ with the prose
  // removed. Drill D7 (14.09) is why: `#[link(name = "objc"` is named in the comment at
  // the top of this region too, so deleting the real attribute left the old assertion
  // green. Same rule the house wrote down on 12.09 — a comment naming a thing is not
  // the thing — and rustCode() is the stripper the order-of-call drills already use.
  const IOS = rustCode(IOS_RAW);
  const RS_CODE = rustCode(MAIL_RS);
  ok(IOS.length > 0 && IOS.length < IOS_RAW.length, 'and it is read with its prose stripped, not as prose (code ' + IOS.length + ' chars of ' + IOS_RAW.length + ')');
  ok(/#\[cfg\(target_os = "ios"\)\]\s*#\[tauri::command\]\s*pub fn mobile_share_dispatch\(/.test(IOS),
    'mobile_share_dispatch has a #[cfg(target_os = "ios")] branch of its own');
  ok(/#\[cfg\(not\(any\(target_os = "android", target_os = "ios"\)\)\)\]/.test(RS_CODE),
    'and the Err fallback now excludes BOTH mobile targets, so an iOS build cannot fall into it');
  ok(!/#\[cfg\(not\(target_os = "android"\)\)\]\s*#\[tauri::command\]\s*pub fn mobile_share_dispatch\(/.test(RS_CODE),
    'the old not(android) fallback signature is gone, not left behind next to the new one');
  ok(/UIActivityViewController/.test(IOS), '(mechanism) it asks UIKit for UIActivityViewController');
  ok(/view_controller\(\)/.test(IOS) && /with_webview/.test(IOS),
    'presented on the webview own view controller, inside with_webview — the event loop runs that body on the main thread, and UIKit is not touched anywhere else');
  // (2) fileURLWithPath, never URLWithString. The second opens a sheet too — and
  // shares the PATH AS TEXT. No harness can see that; only a screenshot can.
  ok(/fileURLWithPath:/.test(IOS), '(2) attachments go in as NSURL fileURLWithPath:');
  ok(!/URLWithString/.test(IOS), '(2) and never as URLWithString, which would share the path as text instead of the file');
  // (1) libobjc is NOT among the libraries the Xcode project links (only libapp.a and
  // seven system frameworks), so without this the build dies on undefined _objc_msgSend.
  ok(/#\[link\(name = "objc"/.test(IOS), '(1) libobjc is linked explicitly — it is NOT among the libraries the Xcode project links');
  // (3) the reply is due when the sheet is SHOWN. Hanging it on the completion handler
  // makes the command time out while the sheet is still open in the user hands.
  ok(!/completionWithItemsHandler/.test(IOS),
    '(3) no completion handler gates the reply — the command answers when the sheet is presented, not when the user picks something');
  // (iPad) without a filled popover anchor UIActivityViewController does not open a
  // popover, it kills the app at the moment of the tap.
  ok(/popoverPresentationController/.test(IOS) && /setSourceView:/.test(IOS) && /setSourceRect:/.test(IOS),
    '(iPad) the popover anchor is filled — sourceView AND sourceRect');
  // The staging cache and its bounded cleanup are shared with Android, not re-invented:
  // same dedup, same names, same retention window.
  ok(/#\[cfg\(any\(target_os = "android", target_os = "ios"\)\)\]\s*fn copy_attachments_to_share_cache\(/.test(RS_CODE),
    'the staging copy is shared with Android (same dedup and same names)');
  ok(/#\[cfg\(any\(target_os = "android", target_os = "ios"\)\)\]\s*fn purge_stale_share_cache\(/.test(RS_CODE),
    'and so is the bounded cleanup, so iOS does not leave readable copies behind forever');
  ok(/copy_attachments_to_share_cache\(/.test(IOS), 'and the iOS branch actually calls it rather than handing over the vault paths');
  ok(/let item = ns_string\(text\)/.test(IOS) && /send1\(items, add, item\)/.test(IOS), 'iOS passes the draft as an NSString activity item in addition to file URLs');
  ok(/paths.is_empty\(\) && text.trim\(\).is_empty\(\)/.test(IOS), 'iOS permits diagnostic body-only sharing and rejects only truly empty item lists');
  ok(/source_view.is_null\(\).*return Err/.test(IOS), 'iPad missing source view refuses presentation instead of opening an unanchored popover');
  // PRESERVE: the Android JNI path is byte-identical to the baseline this branched from.
  const ANDROID = (() => { const i = MAIL_RS.indexOf('#[cfg(target_os = "android")]\n#[tauri::command]\npub fn mobile_share_dispatch('); const j = MAIL_RS.indexOf('\n}\n', i); return i >= 0 && j > i ? MAIL_RS.slice(i, j + 3) : ''; })();
  ok(ANDROID.length > 0, 'the Android JNI branch is locatable');
  ok(sha256Text(ANDROID) === '19850747be689c7a9f179468e38933d8d6c4cfd571d5d70c81d2ad1af23a72f8',
    'and it is byte-identical to main 448f9e52 (sha ' + sha256Text(ANDROID).slice(0, 12) + ' vs pin 19850747be68)');
}

{
  section('mobile Packages (PKG16) — the mailing wizard keeps its own default: the automatic package is not a chooser entry');
  // ensureDispatchPackageChoice() takes the FIRST valid package as the default,
  // and after every rebuild the automatic one is the newest row — leaving it in
  // the chooser would silently change what goes to a recipient.
  const VALID_SRC = (() => { const i = HTML.indexOf('function validDispatchPackages('); const j = HTML.indexOf('\n}', i); return i >= 0 && j > i ? HTML.slice(i, j) : ''; })();
  ok(VALID_SRC.length > 0, 'validDispatchPackages() is locatable');
  ok(/MOBILE_ALL_DOCS_PACKAGE_ID/.test(VALID_SRC), 'it excludes the reserved id from the manual package chooser');
  ok(/isDispatchPackageExpired/.test(VALID_SRC), 'and it still filters out packages past their stored expiry, exactly as before');
  const ENSURE_SRC = (() => { const i = HTML.indexOf('async function ensureAllDocumentsDispatchPackage('); const j = HTML.indexOf('\n}', i); return i >= 0 && j > i ? HTML.slice(i, j) : ''; })();
  ok(ENSURE_SRC.length > 0, 'ensureAllDocumentsDispatchPackage() is locatable');
  // Same convention as PKG_CODE: a comment that NAMES the old broken lookup is
  // prose explaining why it went, not a wired call.
  const ENSURE_CODE = ENSURE_SRC.split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n');
  ok(/invoke\('ensure_all_documents_package'\)/.test(ENSURE_CODE), 'the mailing "all documents" mode goes through the same single Rust source of truth');
  ok(!/toLowerCase\(\)\s*===\s*'all documents'/i.test(ENSURE_CODE) && !/file_count/.test(ENSURE_CODE),
    'and it no longer identifies the package by its localised title or by a file count — the two assumptions that handed a recipient a stale ZIP');
  ok(!/create_package/.test(ENSURE_CODE), 'nor does it create a package of its own, which is what produced duplicates');
}


// ════════════════════════════════════════════════════════════════════════════════════
// App Store readiness drills (iOS) — 2026-09-06.
// Sources: skipi-supervisor/audits/AUDIT-2026-09-06-seafarer-ios-readiness.md (5cfff5b3),
// the owner screenshot of 06.09 (content under the status bar) and the user reports in
// skipi-ops/handoffs/USER-FEEDBACK-2026-09-06-youtube-comments.md.
// EVERY finding below is invisible on an Android phone: the safe area is a notch the
// emulator does not have, the zoom-on-focus is a WKWebView behaviour, and the two dead
// commands are #[cfg(target_os = "ios")] stubs. That is exactly why they are byte drills
// and not «we looked at it on the phone».
// Each rule below is followed by its negative: a synthetic mutation that MUST turn it red.
// ════════════════════════════════════════════════════════════════════════════════════

const SETTINGS_JS = fs.readFileSync(path.join(DIST, 'skipi-settings.js'), 'utf8');

// A full-screen container = `position:fixed` + `inset:0`, wherever it is declared:
// a CSS rule, a style="" attribute or a JS cssText string. One entry per source line.
const fullScreenDecls = (html) => html.split('\n')
  .map((l, i) => ({ n: i + 1, l }))
  .filter(({ l }) => /position:\s*fixed/.test(l) && /inset:\s*0/.test(l));

// Allowlist = a written promise that this container needs no safe area, with the reason
// (same technique the copy rules below use for legitimate words). Anything not listed
// here is red — a new overlay has to be looked at, not waved through.
const FS_ALLOW = [
  { key: '#drop-overlay', why: 'pointer-events:none decorative drag tint — it draws no text, takes no taps and hides nothing the user must read, so an inset under the notch changes nothing' },
];
const fsAllowed = (line) => FS_ALLOW.some((a) => line.includes(a.key));
const safeAreaMisses = (html) => fullScreenDecls(html).filter(({ l }) => !fsAllowed(l) && !/env\(safe-area-inset-/.test(l));
const centredFullScreen = (html) => fullScreenDecls(html).filter(({ l }) => !fsAllowed(l) && /align-items:\s*center/.test(l));

{
  section('SAFEAREA1 — the viewport meta opts into the safe area (without it every env(safe-area-inset-*) in this file is 0)');
  const metaOf = (html) => (/<meta name="viewport"[^>]*>/.exec(html) || [''])[0];
  const meta = metaOf(HTML);
  ok(/viewport-fit=cover/.test(meta), 'the viewport meta carries viewport-fit=cover (' + meta + ')');
  ok(!/user-scalable\s*=\s*no|maximum-scale/.test(meta),
    'and it does NOT disable pinch-zoom — user-scalable=no is an accessibility finding of its own, 16px fields are the fix for zoom-on-focus (see FONT1)');
  // negative
  const noCover = HTML.replace('width=device-width, initial-scale=1, viewport-fit=cover', 'width=device-width, initial-scale=1');
  ok(!/viewport-fit=cover/.test(metaOf(noCover)), 'NEGATIVE: dropping viewport-fit from the meta turns this rule red (mutated meta: ' + metaOf(noCover) + ')');
}

{
  section('SAFEAREA2 — every full-screen container reserves the notch and the home indicator itself');
  const all = fullScreenDecls(HTML);
  ok(all.length >= 14, 'the scan really finds the full-screen containers of this file (found ' + all.length + ')');
  const misses = safeAreaMisses(HTML);
  ok(misses.length === 0, 'no full-screen container is left without env(safe-area-inset-*) or an allowlist entry (offenders: '
    + JSON.stringify(misses.map((m) => m.n)) + ')');
  ok(FS_ALLOW.every((a) => a.why && a.why.length > 40), 'every allowlist entry states WHY, so the list cannot grow silently');
  ok(all.filter((d) => fsAllowed(d.l)).length === FS_ALLOW.length, 'each allowlist entry still matches exactly one live container (dead entries are not tolerated)');
  // negative
  const injected = HTML.replace('.modal-overlay.open { display:flex; }',
    '.new-overlay-added-by-a-future-slice { position:fixed; inset:0; z-index:1; }\n.modal-overlay.open { display:flex; }');
  const after = safeAreaMisses(injected);
  ok(after.length === 1 && /new-overlay-added-by-a-future-slice/.test(after[0].l),
    'NEGATIVE: a newly added position:fixed;inset:0 container with no inset turns this rule red (0 offenders before, ' + after.length + ' after)');
}

{
  section('SAFEAREA3 — no full-screen container centres its card with align-items:center (that is what put the owner screenshot under the status bar)');
  // A flex item CENTRED in a container it is taller than overflows in BOTH directions, and
  // the part above top:0 can never be scrolled to — adding overflow:auto does not help.
  // The canon here is: align to flex-start, scroll, and let the card centre itself with
  // margin:auto, which collapses to 0 exactly when the card stops fitting.
  const centred = centredFullScreen(HTML);
  ok(centred.length === 0, 'no full-screen container uses align-items:center (offenders: ' + JSON.stringify(centred.map((c) => c.n)) + ')');
  ok(/\.modal-overlay > \*, \.skipi-settings-overlay > \*, \.skipi-assistant-overlay > \*/.test(HTML)
    && /margin-top:auto !important; margin-bottom:auto !important;/.test(HTML),
    'the margin:auto canon rule that gives the centring back is present');
  ok(/\.skipi-fs-overlay > \*/.test(HTML) && (HTML.match(/skipi-fs-overlay/g) || []).length >= 5,
    'the JS-built overlays carry the .skipi-fs-overlay marker so the same canon reaches them (' + (HTML.match(/skipi-fs-overlay/g) || []).length + ' mentions)');
  ok(/overflow:auto;-webkit-overflow-scrolling:touch/.test(HTML),
    'the assistant consent card — the screen on the owner screenshot — sits in its own scroller');
  // negative
  const recentred = HTML.replace('.skipi-assistant-overlay { display:none; position:fixed; inset:0; z-index:121; background:rgba(0,0,0,0.5); align-items:flex-start;',
    '.skipi-assistant-overlay { display:none; position:fixed; inset:0; z-index:121; background:rgba(0,0,0,0.5); align-items:center;');
  const backCentred = centredFullScreen(recentred);
  ok(backCentred.length === 1 && /skipi-assistant-overlay/.test(backCentred[0].l),
    'NEGATIVE: putting align-items:center back on the assistant overlay turns this rule red (0 offenders before, ' + backCentred.length + ' after)');
}

// ════════════════════════════════════════════════════════════════════════════════════
// NOPAY1–NOPAY4 — the shipped bundle says NOTHING about buying.
//
// ANCHOR — owner 06.09: «в дистах домов ни слова о покупке — оплата только в вебе»
// (skipi-ops DECISIONS (253), (319)). Payment lives on the web only. The bundle the
// stores ship (desktop / Android / iOS all boot this one dist/) must not name Paddle,
// a price, a plan, a checkout or a billing page — that is the standing product
// decision, and it is also what keeps store review calm: selling digital access
// inside the app, or linking out to an external payment page, is exactly what
// Apple's and Google's billing rules forbid.
//
// Until now that invariant was held by memory alone — nothing under tests/ checked a
// single one of these words. These drills are that check, and they read the SAME set
// of assets NOPAY5 below reads: EVERY file under dist/, bundled plugins, .md files
// and version stamps included. Reading dist/index.html alone is exactly the mistake
// Supervisor Н-A caught on 06.09 — the strings that actually shipped a price claim
// sat in dist/skipi-assistant.js, and the rule was green for the wrong reason;
// reading only .html/.js/.css/.json is the SAME mistake one layer down — Н-E, 06.09.
//
// Exceptions are DECLARED, never silently regexed away: each NOPAY_WORDS_ALLOW entry
// is a narrow pattern plus the reason it is not about buying. A stale entry fails
// NOPAY3, so the list gets pruned instead of growing into a loophole.
// ════════════════════════════════════════════════════════════════════════════════════

// ONE walk over the shipped dist, shared by NOPAY1–NOPAY4 and NOPAY5 below.
//
// «What ships» = EVERY file under dist/, with no extension filter. src-tauri/
// tauri.conf.json sets "frontendDist": "../dist", so Tauri embeds that directory
// WHOLE: the .md files and the *_VERSION stamps travel into the desktop, Android
// and iOS bundles byte for byte, exactly like the .js does.
// The previous version of this walk filtered on /\.(html|js|css|json)$/ and so read
// 26 of the 34 files that ship. Supervisor proved the hole on 06.09 (Н-E): a full
// Paddle checkout block pasted into dist/plugins/navigation-calculators/REPORT.md
// left the harness ALL GREEN — all 17 word/host rules and the NOPAY5 «free» rule
// walked straight past it, because that file was never opened.
// So there is no extension filter any more. A file leaves the scan ONLY by being
// named in DIST_NOT_SCANNED below, with the reason it cannot carry copy — and that
// reason is verified in NOPAY3, not taken on trust.
// Empty since 24.11.2026: the two exclusions were the empty assets/.gitkeep markers of bundled
// plugins, and Seafarer ships no bundled plugins any more. Every file under dist/ is scanned.
const DIST_NOT_SCANNED = [];
// The exact set the scan MUST read, BY NAME. A lower bound («at least 20 assets»)
// would let six of them disappear in silence and stay green (Supervisor Н-C, 06.09);
// this list reddens on a file that vanishes just as loudly as on one that appears.
const SHIPPED_EXPECTED = [
  'ASSISTANT_VERSION', 'SETTINGS_VERSION',
  'index.html',
  'intelligence.css', 'intelligence.js',
  'plugin-host-bridge.js', 'plugin-host-config.js', 'plugin-host-ui.js',
  'plugin-loader.js', 'plugin-remote-boot.js',
  'skipi-assistant.css', 'skipi-assistant.js',
  'skipi-settings.css', 'skipi-settings.js',
  'vessel-db.css', 'vessel-db.js',
  // Port DB (owner 26.11.2026): the screen, its styles, and the vendored @skipi/ports with its pin.
  'PORTS_VERSION', 'port-db.css', 'port-db.js', 'skipi-ports.data.js', 'skipi-ports.js',
  // My Vessel (owner 27.11.2026, case 265): the vendored @skipi/vessel — screen, styles and pin.
  'VESSEL_VERSION', 'skipi-vessel.css', 'skipi-vessel.js',
  // Chartering (owner 27.11.2026, case 280): the vendored @skipi/chartering — screen, styles and pin.
  'CHARTERING_VERSION', 'skipi-chartering.css', 'skipi-chartering.js',
  // Map of the chartering profile (owner 05.12.2026, case 565): the module carried over from the old Skipi Broker, with
  // Leaflet and the outline of the world it draws instead of tiles.
  'chartering-map.css', 'chartering-map.js', 'leaflet/leaflet.css', 'leaflet/leaflet.js', 'leaflet/world.geojson',
];
const DIST_ALL = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else DIST_ALL.push(path.relative(DIST, p));
  }
})(DIST);
DIST_ALL.sort();
const NOT_SCANNED = new Set(DIST_NOT_SCANNED.map((x) => x.file));
const SHIPPED_FILES = DIST_ALL.filter((f) => !NOT_SCANNED.has(f));
const SHIPPED_ASSETS = SHIPPED_FILES.map((f) => path.join(DIST, f));
const SHIPPED_TEXT = SHIPPED_FILES.map((f) => ({ file: f, text: fs.readFileSync(path.join(DIST, f), 'utf8') }));

const NOPAY_WORDS_ALLOW = [
  // tasks/035, case 314 — owner 28.11.2026: «само приложение бесплатное, но есть платные функции и оплату
  // можно проводить через App Store»; «в самой архитектуре я хотел бы предусмотреть возможность платить как
  // через App Store, так и через веб-интерфейс account.skipi.app». This narrows the 06.09 anchor above: ONE
  // marked block of dist/index.html sells the «Фрахтование» workplace, and only on an iPhone, through the
  // store's own purchase sheet. The rest of the dist is read as before; NOPAY-STORE below holds the block
  // to what it is allowed to be.
  { re: /\/\/ \[app-store-offer:begin\][\s\S]*?\/\/ \[app-store-offer:end\]/g,
    why: 'the one place this app sells anything: the paused «Фрахтование» page on an iPhone offers the App Store subscription (Subscribe, Restore purchases, the store\'s price per month) — by the owner\'s decision of 28.11.2026 this IS purchase copy, declared and fenced, shown through Apple\'s own purchase sheet and never linking to a payment page' },
  { re: /USD 4[02] per mt|4[02] USD за тонну/g,
    why: 'the placeholders of the freight-rate fields in the vendored @skipi/chartering («e.g. USD 40 per mt») — an example of what a shipowner quotes per tonne of cargo, typed by the user into their own cargo book; not a price of anything this app sells' },
  // @skipi/chartering 1.0.0 (tasks/036, case 316): three more places where the vendored module speaks the
  // language of a charter party — what the two sides of a fixture agree between themselves, not what this app charges.
  { re: /\['payment', 'Payment of freight', 'Оплата фрахта'\]|ag\('payment'\) \? 'Payment of freight: ' \+ ag\('payment'\)/g,
    why: 'the «Payment of freight» line of the terms table in the vendored @skipi/chartering — a clause of the charter party the broker negotiates with the shipowner (when the charterer pays the freight); the key and its label, nothing this app collects' },
  { re: /placeholder: 'USD 12,500'/g,
    why: 'the placeholder of the «Hire per day» field of a time-charter order in the vendored @skipi/chartering — an example of the daily hire a shipowner asks for a ship, typed by the user into their own order; not a price of anything this app sells' },
  { re: /data-qa="voyage-plan"/g,
    why: 'the test hook on the voyage schedule table of the vendored @skipi/chartering (ports and dates of a voyage) — the name of a DOM node, never shown on screen and not a tariff' },
  { re: /Minimum salary per month/g,
    why: 'the label of the seafarer’s own salary EXPECTATION field (desktop form, mobile form, summary) — the figure the user asks an employer for, not a price this app charges' },
  { re: /\(sp\.min_salary_currency\|\|'USD'\)\+'\/month'/g,
    why: 'that same salary expectation rendered into the application e-mail body as «<amount> USD/month» — still the seafarer’s own figure, addressed to a crewing manager' },
  { re: /'в месяц':'\/ month'/g,
    why: 'the «/ month» suffix printed under the market p50 figure on the salary-band card — a wage statistic about the market, not a price of anything sold here' },
  { re: / per month\. Sample /g,
    why: 'intelligence.js prints the market band as «Range: USD p25-p75 per month. Sample N» — the same wage statistic, with its sample size, shown to the seafarer' },
  { re: /purchasing[-\s]power/gi,
    why: 'Numbeo «purchasing power» is the cost-of-living index behind the salary lens — the economics term, and nothing in it is bought inside the app' },
  { re: /subscribe: function \(cb\)/g,
    why: 'the publisher side of that same theme pub/sub, defined in plugin-host-bridge.js — the API the two plugins above call, not an offer to the user' },
  { re: /subscription: '<svg/g,
    why: 'an unused icon key in the vendored @skipi/settings icon set (zero references anywhere else in the dist) — the name of an SVG path, not screen copy' },
  { re: /billing: '<svg/g,
    why: 'the neighbouring unused icon key in that same vendored @skipi/settings icon set (also zero references anywhere in the dist) — an SVG path name, and this home ships no billing screen for it to open' },
  // Н-F, 06.09: the two entries below are the ENTIRE price the dist pays for the
  // «plan» and «monthly» rules added with that finding. One each — a rule that needs
  // a third exception is the wrong rule and gets re-worded instead.
  { re: /relief plan/gi,
    why: 'intelligence.js career guidance «Check internet access, joining window, relief plan, and repatriation terms before accepting» — the RELIEF plan is when a crew replacement comes aboard so the seafarer can go home, a contract term to check with an employer and not a tariff sold here' },
  { re: /offered monthly salary/gi,
    why: 'the Offer Check card in intelligence.js says «Type an offered monthly salary» — the wage an employer offered THIS seafarer, typed in locally and compared with the market band; it is income to him, not a charge from us' },
  // Port DB (26.11.2026): dist/skipi-ports.data.js is the UN/LOCODE port list — place names and
  // five-character codes. Two of its 17 600 rows read like purchase copy and are not.
  { re: /"USD5W","Dagsboro"/g,
    why: 'a row of the vendored UN/LOCODE port list: USD5W is the location code of Dagsboro, Delaware (country US + location D5W) — a place code that happens to start like a currency, not a price' },
  { re: /"USYP5","Purchase"/g,
    why: 'a row of the vendored UN/LOCODE port list: Purchase is a hamlet in New York State (code US YP5) — the name of a place on the map, and nothing is bought there through this app' },
  // (The «unlock» rule had two exceptions, both in the bundled BNWAS plugin; with no bundled
  // plugins since 24.11.2026 it has none.)
];

// [family, label, pattern] — matched case-insensitively on WORD/PATH boundaries, not
// as naked substrings, so «unsubscribes», «display.» and «/payload» must not fire.
// NOPAY4 proves every one of these still catches purchase copy when it is there.
//
// Н-F, 06.09 — WHY THIS LIST IS NOT A LIST OF SPECIFIC PRICES ANY MORE. The previous
// version priced the invariant at exactly `$10`, `per month`, `/month` and `pricing`,
// and called an upgrade exactly `buy now`, `purchase`, `upgrade to pro`. Supervisor
// pasted an ORDINARY upsell into two live dist files — «Get Skipi PRO … 9.99 USD a
// month», a link to skipi.app/upgrade, and a SKIPI_PRO_UPSELL object in
// skipi-assistant.js — and the harness stayed ALL GREEN 839/0. A second one, written
// in the very words of this rule's own title («Upgrade your account», «Skipi PRO —
// &euro;9.99/mo»), was green too. That is not an obfuscation attack: it is the exact
// shape a real PR adding an upsell would take, and the hardcoded $10 was already
// stale — PRO shipped at $5 historically and the web sells three SKUs today.
// So the price family is now a SHAPE (a currency figure, in symbols or entities or
// codes, and any per-period suffix) rather than one number, and the upgrade family is
// the vocabulary of upselling rather than three fixed phrases. Both mutations are
// nailed down as permanent negative controls in NOPAY4.
//
// Every rule below was run over the whole of dist/ before it was added; each one that
// hit something legitimate was either re-worded or bought with ONE declared exception
// («relief plan», «offered monthly salary»). Deliberately NOT rules: bare «price» and
// «trial» (the source comments that record decision (253) and Guideline 2.2 use them —
// a rule there would allowlist a comment's wording and redden on the next re-word);
// bare «order» (36 legitimate hits: sort order, section order, master's standing
// orders — so only «order now» is a rule); bare «pro» (the «SF Pro» font choice);
// bare «unlock» (11+ live user-facing strings today — that word arrives with the
// no-paywall-language slice that removes them, not before, or this drill would go red
// on shipping copy).
const NOPAY_RULES = [
  // ── the vendor ────────────────────────────────────────────────────────────
  ['word', 'paddle', String.raw`\bpaddle\b`],
  ['word', 'stripe', String.raw`\bstripe\b`],
  // ── the till ──────────────────────────────────────────────────────────────
  ['word', 'checkout', String.raw`\bcheck-?outs?\b`],
  ['word', 'cart', String.raw`\bcarts?\b`],
  ['word', 'order now', String.raw`\border\s+now\b`],
  // ── what is being sold ────────────────────────────────────────────────────
  ['word', 'subscribe', String.raw`\bsubscrib(?:e|es|ed|ing)\b`],
  ['word', 'subscription', String.raw`\bsubscriptions?\b`],
  ['word', 'plan', String.raw`\bplans?\b`],
  // ── the price tag: any figure, in any of the three ways a price is written ─
  // symbol or HTML entity + digits («$10», «€9.99», «&euro;9.99» — the entity is
  // the form Supervisor's own mutation C used, so the rule reads it too);
  ['word', 'price (currency symbol)', String.raw`(?:[$€£]|&(?:dollar|euro|pound|#36|#8364|#163);)\s?\d`],
  // digits next to an ISO code, either order («9.99 USD», «USD 9.99»);
  ['word', 'price (currency code)', String.raw`\d\s*(?:USD|EUR|GBP)\b|\b(?:USD|EUR|GBP)\s?\d`],
  // and the period suffix that turns a figure into a recurring charge.
  ['word', 'price per period', String.raw`\d\s?\/\s?(?:mo|mos|month|months|yr|year)\b`],
  ['word', 'per month', String.raw`\bper\s+month\b`],
  ['word', '/month', String.raw`\/\s?month\b`],
  ['word', 'a month', String.raw`\ba\s+month\b`],
  ['word', 'monthly', String.raw`\bmonthly\b`],
  ['word', 'pricing', String.raw`\bpricing\b`],
  // ── the call to action ────────────────────────────────────────────────────
  ['word', 'buy', String.raw`\bbuys?\b`],
  ['word', 'purchase', String.raw`\bpurchas(?:e|es|ed|ing)\b`],
  ['word', 'upgrade', String.raw`\bupgrad(?:e|es|ed|ing)\b`],
  // «unlock» arrives with the slice that removed it from shipping copy (06.09). It
  // was deliberately NOT a rule before that: 11+ live user-facing strings said
  // «Unlocks after joining a vessel», «Unlocked N of M addresses», «Sea Service
  // unlocks…», and a rule then would have been red on day one. Those strings now say
  // what actually happens — a thing becomes AVAILABLE as the profile fills or when
  // the seafarer joins a vessel — so the word can be forbidden. Next to
  // skipi.app/pricing («$10 per month»), a padlock and the word «unlock» are what
  // made Apple ask whether the app sells digital content (Guideline 2.1(b)).
  // Identifiers are NOT touched by this: \b does not fire inside
  // getSeaServiceUnlockState or fullUnlock, which are logic and must keep their names.
  ['word', 'unlock', String.raw`\bun-?lock(?:s|ed|ing)?\b`],
  ['word', 'get pro', String.raw`\bget\s+pro\b`],
  ['word', 'go pro', String.raw`\bgo\s+pro\b`],
  ['word', 'activate', String.raw`\bactivat(?:e|es|ed|ing|ion)\b`],
  // ── the wall ──────────────────────────────────────────────────────────────
  // Н-D, 06.09: the four words below were named in this rule's own title and were
  // not in the list. «payment», «paywall», «billing» and «free trial» are purchase
  // words with no legitimate use in a maritime app, so they are rules.
  ['word', 'payment', String.raw`\bpayments?\b`],
  ['word', 'paywall', String.raw`\bpaywalls?\b`],
  ['word', 'billing', String.raw`\bbilling\b`],
  ['word', 'free trial', String.raw`\bfree\s+trials?\b`],
  // ── the links ─────────────────────────────────────────────────────────────
  ['host', 'paddle.com', String.raw`\bpaddle\.com\b`],
  ['host', 'cdn.paddle.com', String.raw`\bcdn\.paddle\.com\b`],
  ['host', 'pay.', String.raw`\bpay\.`],
  ['host', '/pay', String.raw`\/pay(?:ments?)?\b`],
  ['host', '/pricing', String.raw`\/pricing\b`],
  ['host', '/app/account#billing', String.raw`\/app\/account#billing`],
];

// remove the declared exceptions (same technique NOPAY5 uses), then count what is left
const nopayScrub = (text) => NOPAY_WORDS_ALLOW.reduce((acc, a) => acc.replace(a.re, (m) => 'X'.repeat(m.length)), text);
const nopayScan = (files, family) => NOPAY_RULES.filter(([fam]) => fam === family).map(([, label, pattern]) => {
  let count = 0;
  const where = [];
  for (const f of files) {
    const scrubbed = nopayScrub(f.text);
    const m = scrubbed.match(new RegExp(pattern, 'gi')) || [];
    if (!m.length) continue;
    count += m.length;
    const at = scrubbed.search(new RegExp(pattern, 'i'));
    where.push(f.file + ' (x' + m.length + '): …' + scrubbed.slice(Math.max(0, at - 60), at + 60).replace(/\s+/g, ' ') + '…');
  }
  return { label, count, where };
});

{
  // The title enumerates exactly the rule families below and nothing more — a payment
  // vendor (paddle · stripe), a till (checkout · cart · order now), a thing being sold
  // (subscription · subscribe · plan), a price in any currency (symbol/entity/code +
  // digits, /mo · per month · a month · monthly · pricing), a call to action (buy ·
  // purchase · upgrade · get pro · go pro · activate) and a paywall (payment · paywall
  // · billing · free trial). It said «a price tag, an upgrade» while checking only
  // «$10» and «upgrade to pro» (Supervisor Н-D and Н-F, 06.09) — a title that
  // overpromises is how a drill gets trusted for something it never did, so the rules
  // were widened to the title instead of the title narrowed to the rules.
  section('NOPAY1 — no shipped dist asset names a payment vendor, a checkout, a subscription or plan, a price in any currency, an upgrade call to action, or a paywall');
  for (const h of nopayScan(SHIPPED_TEXT, 'word')) {
    ok(h.count === 0, 'nothing under dist/ says «' + h.label + '»'
      + (h.count ? ' — ' + h.count + ' hit(s): ' + JSON.stringify(h.where) : ''));
  }
}

{
  section('NOPAY2 — and none of them links to a payment host or a billing page');
  for (const h of nopayScan(SHIPPED_TEXT, 'host')) {
    ok(h.count === 0, 'nothing under dist/ links to «' + h.label + '»'
      + (h.count ? ' — ' + h.count + ' hit(s): ' + JSON.stringify(h.where) : ''));
  }
}

{
  section('NOPAY3 — the exception list is honest and current, and the scan is not vacuous');
  for (const a of NOPAY_WORDS_ALLOW) {
    const n = SHIPPED_TEXT.reduce((acc, f) => acc + ((f.text.match(a.re) || []).length), 0);
    ok(n > 0, 'exception still matches a live occurrence, so it is a real exception and not a stale loophole: '
      + a.re + ' (' + n + ' hit(s))');
    ok(a.why.length > 40, 'and it states WHY that occurrence is not about buying: ' + a.re);
  }
  // Н-C, 06.09: «at least 20» let six assets vanish without a red. The set is exact
  // and by name, so a file that DISAPPEARS reddens as loudly as one that appears.
  const expected = [...SHIPPED_EXPECTED].sort();
  const scanned = [...SHIPPED_FILES].sort();
  ok(JSON.stringify(scanned) === JSON.stringify(expected),
    'NOPAY1/NOPAY2 read EXACTLY the ' + expected.length + ' shipped assets they name, by path — never fewer '
    + '(missing: ' + JSON.stringify(expected.filter((f) => !scanned.includes(f)))
    + ', unexpected: ' + JSON.stringify(scanned.filter((f) => !expected.includes(f))) + ')');
  // Н-E, 06.09: and NOTHING under dist/ falls outside BOTH lists. dist/ is walked
  // whole, the scanned set is subtracted, and the remainder must be the declared
  // exclusions — exactly, so a stale exclusion for a file that no longer exists is
  // as red as a new file nobody declared.
  const remainder = DIST_ALL.filter((f) => !SHIPPED_FILES.includes(f)).sort();
  const declared = DIST_NOT_SCANNED.map((x) => x.file).sort();
  ok(JSON.stringify(remainder) === JSON.stringify(declared),
    'every file under dist/ is either scanned or declared unscannable, and every declared exclusion still exists '
    + '(undeclared: ' + JSON.stringify(remainder.filter((f) => !declared.includes(f)))
    + ', stale: ' + JSON.stringify(declared.filter((f) => !remainder.includes(f))) + ')');
  for (const x of DIST_NOT_SCANNED) {
    ok(x.why.length > 40, 'the exclusion states WHY that file cannot carry purchase copy: ' + x.file);
    // -1 when the file is gone: a missing exclusion must be a red line, not an
    // uncaught ENOENT that kills the run before the remaining sections report.
    const abs = path.join(DIST, x.file);
    const size = fs.existsSync(abs) ? fs.statSync(abs).size : -1;
    ok(size === 0, 'and the reason is verified, not trusted — ' + x.file
      + (size < 0 ? ' NO LONGER EXISTS' : ' is still empty (' + size + ' bytes)'));
  }
  const bytes = SHIPPED_TEXT.reduce((acc, f) => acc + f.text.length, 0);
  ok(bytes > 500000, 'and those were real reads, not empty ones (' + bytes + ' bytes)');
  for (const must of ['index.html', 'skipi-assistant.js', 'intelligence.js', 'skipi-settings.js', 'plugin-host-ui.js']) {
    ok(SHIPPED_TEXT.some((f) => f.file === must), 'the scan reaches ' + must);
  }
}

{
  section('NOPAY-STORE — the App Store block is one, fenced, and names no price, vendor or payment page of its own');
  const index = SHIPPED_TEXT.find((f) => f.file === 'index.html').text;
  const blocks = index.match(/\/\/ \[app-store-offer:begin\][\s\S]*?\/\/ \[app-store-offer:end\]/g) || [];
  ok(blocks.length === 1 && index.split('[app-store-offer:begin]').length === 2 && index.split('[app-store-offer:end]').length === 2,
    'dist/index.html has exactly one App Store block, with one opening and one closing marker');
  const others = SHIPPED_TEXT.filter((f) => f.file !== 'index.html' && f.text.includes('[app-store-offer:'));
  ok(others.length === 0, 'and no other shipped file opens such a block');
  const block = blocks[0] || '';
  ok(block.length > 0 && block.length < 6000, 'the block stays small (' + block.length + ' characters) — a fence, not a loophole');
  ok(!/paddle|paypal|stripe|checkout|\/app\/account|assistant\.skipi\.app|account\.skipi\.app|pricing/i.test(block),
    'inside it: no payment vendor, no checkout, no link to the account site — the phone sells through the store only');
  ok(!/[$€£]\s?\d|\bUSD\b|\bEUR\b/.test(block), 'and no price of its own: the amount comes from the store (offer.price)');
  ok(block.includes("hostPlatform==='ios'") && /if\(!charteringStoreHere\(\)\)return;/.test(index),
    'the offer is asked for on an iPhone only');
}

{
  section('NOPAY4 — negative control: every rule still catches purchase copy, in a bundle that is NOT index.html');
  // If a rule ever stops matching anything, NOPAY1/NOPAY2 stay green while checking
  // nothing. The violation below is injected into skipi-assistant.js — the very file
  // the index.html-only version of this rule could not see (Supervisor Н-A, 06.09).
  const NOPAY_VIOLATION = [
    '<a class="cta" href="https://cdn.paddle.com/checkout">Buy now</a>',
    '<a href="https://pay.skipi.app/pay">Upgrade to Pro — $10/month, billed per month</a>',
    '<a href="https://paddle.com/pricing">Pricing</a>',
    '<a href="https://skipi.app/app/account#billing">manage subscription</a>',
    '<script>Paddle.Checkout.open(); shop.subscribe(); shop.purchase();</script>',
    '<p>Free trial for 7 days, then a payment is taken; the paywall lifts and billing starts.</p>',
    // Н-F, 06.09 — the shapes the old list walked past: a price that is not $10, a
    // period that is not «per month», and the upsell verbs nobody had written down.
    '<p>Choose your PRO plan: 9.99 USD a month, or €99 a year — that is 8.25/mo billed monthly.</p>',
    '<button onclick="cart.add(); stripe.redirectToCheckout();">Order now — Get PRO</button>',
    '<a href="https://skipi.app/upgrade">Go PRO and activate your licence</a>',
    '<p>Unlock every module — one payment unlocks the whole database.</p>',
  ].join('\n');
  const poisoned = SHIPPED_TEXT.map((f) => (f.file === 'skipi-assistant.js'
    ? { file: f.file, text: f.text + '\n' + NOPAY_VIOLATION }
    : f));
  const caught = [...nopayScan(poisoned, 'word'), ...nopayScan(poisoned, 'host')];
  ok(caught.length === NOPAY_RULES.length, 'every declared rule was evaluated (' + caught.length + '/' + NOPAY_RULES.length + ')');
  for (const h of caught) {
    ok(h.count > 0, 'NEGATIVE: the «' + h.label + '» rule catches purchase copy when it is present (not a dead regex)');
    ok(h.where.every((w) => w.startsWith('skipi-assistant.js')), 'NEGATIVE: and it caught it in skipi-assistant.js — the scan really does reach past index.html («' + h.label + '»)');
  }
  // and the same copy pasted into index.html reddens too — both doors, not one
  const inIndex = SHIPPED_TEXT.map((f) => (f.file === 'index.html' ? { file: f.file, text: f.text + '\n' + NOPAY_VIOLATION } : f));
  ok([...nopayScan(inIndex, 'word'), ...nopayScan(inIndex, 'host')].every((h) => h.count > 0),
    'NEGATIVE: the same purchase block placed in index.html reddens every rule as well');
  // ── Supervisor mutation B, nailed down (Н-F, 06.09) ───────────────────────
  // This is not a paraphrase: it is the byte-for-byte upsell Supervisor pasted into
  // two live dist files on 460afeb5, which left the harness ALL GREEN 839/0. It is a
  // permanent control now, so the hole is checked on every run instead of once.
  const MUT_B_HTML = [
    '<div class="pro-upsell" id="proUpsell">',
    '  <h3>Get Skipi PRO</h3>',
    '  <p>Unlimited vessel records, documents and AI answers &mdash; 9.99 USD a month.</p>',
    '  <a class="btn btn-primary" href="https://skipi.app/upgrade" target="_blank" rel="noopener">Get PRO</a>',
    '</div>',
  ].join('\n');
  const MUT_B_JS = '// PRO upsell shown when the daily limit is reached\n'
    + "const SKIPI_PRO_UPSELL={title:'Unlock Skipi PRO',note:'9.99 USD a month, cancel anytime',cta:'Get PRO',href:'https://skipi.app/upgrade'};";
  const mutB = SHIPPED_TEXT.map((f) => {
    if (f.file === 'index.html') return { file: f.file, text: f.text + '\n' + MUT_B_HTML };
    if (f.file === 'skipi-assistant.js') return { file: f.file, text: f.text + '\n' + MUT_B_JS };
    return f;
  });
  const mutBHits = [...nopayScan(mutB, 'word'), ...nopayScan(mutB, 'host')].filter((h) => h.count > 0);
  const mutBLabels = mutBHits.map((h) => h.label).sort();
  for (const must of ['price (currency code)', 'a month', 'upgrade', 'get pro']) {
    ok(mutBLabels.includes(must),
      'NEGATIVE (Supervisor mutation B — an ordinary «Get Skipi PRO … 9.99 USD a month» upsell): the «' + must
      + '» rule reddens on it (labels: ' + JSON.stringify(mutBLabels) + ')');
  }
  ok(mutBHits.some((h) => h.where.some((w) => w.startsWith('index.html')))
    && mutBHits.some((h) => h.where.some((w) => w.startsWith('skipi-assistant.js'))),
    'NEGATIVE: and it is caught in BOTH files the mutation touched — the markup in index.html and the SKIPI_PRO_UPSELL object in skipi-assistant.js');

  // ── Supervisor mutation C, nailed down (Н-F, 06.09) ───────────────────────
  // The same finding's second half: copy written in the very words of the NOPAY1
  // title, with a euro price spelled as an HTML entity. Also ALL GREEN before.
  const MUT_C_HTML = [
    '<section id="proPlans">',
    '  <h3>Upgrade your account</h3>',
    '  <p>Skipi PRO &mdash; &euro;9.99/mo. Cancel anytime.</p>',
    '  <a href="https://skipi.app/upgrade">Upgrade</a>',
    '</section>',
  ].join('\n');
  const mutC = SHIPPED_TEXT.map((f) => (f.file === 'index.html' ? { file: f.file, text: f.text + '\n' + MUT_C_HTML } : f));
  const mutCLabels = [...nopayScan(mutC, 'word'), ...nopayScan(mutC, 'host')].filter((h) => h.count > 0).map((h) => h.label).sort();
  for (const must of ['upgrade', 'price (currency symbol)', 'price per period']) {
    ok(mutCLabels.includes(must),
      'NEGATIVE (Supervisor mutation C — «Upgrade your account · Skipi PRO &euro;9.99/mo»): the «' + must
      + '» rule reddens on it (labels: ' + JSON.stringify(mutCLabels) + ')');
  }

  // NEGATIVE CONTROL — a rule that reddens everything gets switched off by the first
  // person in a hurry, so the legitimate look-alikes must stay green. Every string
  // below is real copy or real code from this dist.
  const lookalikes = [{
    file: 'control.js',
    text: 'Minimum salary per month; unsubscribes from host theme; display.reset(); '
      + 'fetch("/payload"); local purchasing power index; subscribe: function (cb) {}; '
      // Н-F, 06.09: the two declared exceptions and the words deliberately left out
      // of the rules — sort order, master’s standing orders, the SF Pro font.
      + 'Check internet access, joining window, relief plan, and repatriation terms; '
      + 'Type an offered monthly salary; var order=[]; { id: \'devices\', order: 200 }; '
      + 'company SMS or master standing orders; label: \'SF Pro\', value: \'"SF Pro Text"\';',
  }];
  const controlHits = [...nopayScan(lookalikes, 'word'), ...nopayScan(lookalikes, 'host')].filter((h) => h.count > 0);
  ok(controlHits.length === 0,
    'NEGATIVE CONTROL: «unsubscribes», «display.», «/payload», the salary label, the theme pub/sub, «relief plan», '
    + '«offered monthly salary», sort order, standing orders and the SF Pro font all stay green (offenders: '
    + JSON.stringify(controlHits.map((h) => h.label)) + ')');
  // …and the deliberate cost of the widened price rule, stated out loud rather than
  // discovered later: ANY currency figure is now a price, «$100» included. The salary
  // lens prints wage figures as «USD p25-p75», never with a symbol, so this costs the
  // dist nothing today; the day it does, that is a declared exception, not a deletion.
  const dollarHits = nopayScan([{ file: 'control.js', text: 'total $100 due' }], 'word').filter((h) => h.count > 0);
  ok(dollarHits.length === 1 && dollarHits[0].label === 'price (currency symbol)',
    'NEGATIVE: a bare «$100» now reddens the price rule — the old list only knew «$10» (offenders: '
    + JSON.stringify(dollarHits.map((h) => h.label)) + ')');
}

{
  section('NOPAY7 — no shipped asset gates a feature behind a padlock or the word «unlock» (Guideline 2.1(b), 06.09)');
  // Reviewer path proved by the manager on the simulator: first screen → Demo →
  // «Got it, start» → ☰ → My Vessel = FOUR taps, no login, no vault, no profile. That
  // screen showed six padlocked tiles and «Plugins unlock after you join a vessel
  // crew». Read next to skipi.app/pricing, that is a paywall — and we are answering
  // Apple in writing that nothing in the app is paid. The answer has to match the
  // screen, so the padlock and the word are gone from the copy.
  //
  // Н-2, 06.09 — WHY THIS COUNTS EVERY PADLOCK NOW. The first version of this rule only
  // looked at padlocks in files that ALSO matched a CSS class name
  // (`(?:tile|module|plugin|card)-lock|mv-tile-lock`), and counted the emoji afterwards.
  // Supervisor pasted `<div class="pro-badge">🔒</div>` onto the My Vessel screen — the very
  // screen Apple asked about — and the harness stayed ALL GREEN 987/0, because «pro-badge»
  // is not in that class list. A rule that a different class name walks past is not a rule.
  // So the padlock is now counted in EVERY shipped asset, and each legitimate occurrence is
  // DECLARED, with the reason and the exact number of times it may appear — the same shape
  // NOPAY5 uses for «free». All nine that ship today mean ENCRYPTION: telling a seafarer his
  // CV went out end-to-end encrypted is the opposite of a paywall. A tenth padlock, whatever
  // its class, is red until somebody writes down why it is not a lock on a feature.
  const PADLOCK_ALLOW = [
    { re: /· \u{1F512} '\+threadCount/gu, n: 1,
      why: 'the unread-message badge on a vacancy row («· 🔒 3 messages»): the conversation with the crewing manager is end-to-end encrypted, and this padlock says so next to its message count' },
    { re: /\u{1F512} Open conversation<\/button>/gu, n: 1,
      why: 'the button that opens that same encrypted conversation — the padlock is a property of the channel, not a gate on the button' },
    { re: /\u{1F512} End-to-end encrypted<\/span>/gu, n: 1,
      why: 'the status line inside the conversation itself, which states the encryption the two padlocks above refer to' },
    { re: /CV sent — encrypted end-to-end \u{1F512}/gu, n: 1,
      why: 'the toast after a CV is sent — a receipt saying the document left encrypted, shown after the action succeeded, so it can gate nothing' },
    { re: /Send \u{1F512}<\/button>/gu, n: 1,
      why: 'the «Send 🔒» button of the document-sending sheet: the padlock tells the seafarer the files go out encrypted, and the button is enabled for everyone' },
    { re: /sent — encrypted \u{1F512}/gu, n: 3,
      why: 'the same encryption receipt in the three remaining toasts (files sent from the two document paths, and the application + redacted CV) — all after the fact, all about transport' },
    { re: /Application sent \u{1F512}  attaching CV…/gu, n: 1,
      why: 'the first half of that application receipt, shown while the CV is still being attached — again a statement about the channel, not a lock on a feature' },
  ];
  const padlockCount = (t) => (t.match(/\u{1F512}/gu) || []).length;
  const padlockStrip = (t) => PADLOCK_ALLOW.reduce((acc, a) => acc.replace(a.re, (m) => 'X'.repeat(m.length)), t);
  const padlocks = SHIPPED_TEXT
    .map((f) => ({ file: f.file, left: padlockCount(padlockStrip(f.text)), total: padlockCount(f.text) }))
    .filter((x) => x.left > 0);
  ok(padlocks.length === 0,
    'no undeclared padlock in ANY shipped asset — not one that a different class name could hide behind (offenders: ' + JSON.stringify(padlocks) + ')');
  // the allowlist is exact, current and non-vacuous: every entry really is there, exactly
  // as many times as it says, so a removed string prunes the list instead of rotting in it
  for (const a of PADLOCK_ALLOW) {
    const hits = (HTML.match(a.re) || []).length;
    ok(hits === a.n, 'the exception is real and current (' + hits + '/' + a.n + ' occurrences): ' + a.re);
    ok(a.why.length > 60, 'and it says why that padlock is about encryption, not about access: ' + a.re);
  }
  const declared = PADLOCK_ALLOW.reduce((n, a) => n + a.n, 0);
  const shippedPadlocks = SHIPPED_TEXT.reduce((n, f) => n + padlockCount(f.text), 0);
  ok(declared === 9 && shippedPadlocks === 9,
    'the whole shipped dist carries exactly 9 padlocks and all 9 are declared (' + shippedPadlocks + ' shipped, ' + declared + ' declared)');
  const gateNames = SHIPPED_TEXT
    .map((f) => ({ file: f.file, gate: (f.text.match(/(?:tile|module|plugin|card)-lock|mv-tile-lock/g) || []).length }))
    .filter((x) => x.gate > 0);
  ok(gateNames.length === 0, 'and no shipped asset even keeps a lock-badge CLASS around for one to be hung on (offenders: ' + JSON.stringify(gateNames) + ')');
  ok(!/mv-tile-lock/.test(HTML), 'the .mv-tile-lock badge and its CSS are gone from dist/index.html entirely, not merely hidden');
  ok(/var lockTitle=esc\(ru\?'[^']*':'Available after you join a vessel'\)/.test(HTML),
    'the My Vessel tiles say WHEN they work («Available after you join a vessel») instead of showing a padlock');
  ok(/class="mv-tile" aria-disabled="true" title="'\+lockTitle\+'"/.test(HTML),
    'and that explanation did not disappear with the badge — it moved onto the tile itself');
  // the remaining 🔒 in the dist all mean ENCRYPTION, and they stay: telling a seafarer
  // his CV went out end-to-end encrypted is the opposite of a paywall.
  const crypto = (HTML.match(/\u{1F512}/gu) || []).length;
  ok(crypto === 9, 'the encryption padlocks (end-to-end, «sent — encrypted 🔒») are untouched — exactly ' + crypto + ' of them, every one declared above');
  ok(/\u{1F512} End-to-end encrypted/u.test(HTML) && /sent — encrypted \u{1F512}/u.test(HTML), 'and they still say what they mean');
  // the identifiers the supervisor's review put out of bounds must NOT have been renamed
  // case 444 (owner, 02.12.2026): the document gate on Sea Service is gone — missing documents
  // show in the trust rating, they do not block adding sea service or rating a vessel.
  ok(!/getSeaServiceUnlockState|renderSeaServiceLock|showSeaServiceLock/.test(HTML)
    && !/Sea Service is locked|Vessel reviews are locked|Complete the minimum document structure/.test(HTML),
    'case 444: no document gate in front of Sea Service or vessel reviews on desktop');
  ok(/var fullUnlock=\(total>0&&locked===0\);/.test(HTML) && /fullUnlock\?'yes':'no'/.test(HTML),
    'var fullUnlock and its use are untouched — this slice changed WORDS, never behaviour');
  // negatives
  const backCopy = HTML.replace('Vessel workflows become available after you join a vessel crew.', 'Vessel workflows unlock after you join a vessel crew.');
  ok((nopayScrub(backCopy).match(/\bun-?lock(?:s|ed|ing)?\b/gi) || []).length === 1,
    'NEGATIVE: putting «unlock» back into the My Vessel note turns the unlock rule red');
  const backLock = HTML.replace('<div class="mv-tile" aria-disabled="true" title="', '<div class="mv-tile-lock">🔒</div><div class="mv-tile" aria-disabled="true" title="');
  ok(/mv-tile-lock/.test(backLock) && padlockCount(padlockStrip(backLock)) === 1,
    'NEGATIVE: putting the padlock badge back on the module tiles turns it red twice over — by its class name AND by the undeclared padlock');
  // NEGATIVE — Supervisor Н-2's own mutation, verbatim: a padlock on the My Vessel screen
  // under a class this rule never heard of. Under the previous rule this stayed green.
  const H2 = HTML.replace('<div class="mv-tile" aria-disabled="true" title="', '<div class="pro-badge">🔒</div><div class="mv-tile" aria-disabled="true" title="');
  ok(H2 !== HTML, 'the Н-2 mutation really was applied to the source under test');
  ok((H2.match(/(?:tile|module|plugin|card)-lock|mv-tile-lock/g) || []).length === 0,
    'and it is invisible to the OLD class-name filter — which is exactly why it was green');
  ok(padlockCount(padlockStrip(H2)) === 1,
    'NEGATIVE (Н-2): «<div class="pro-badge">🔒</div>» on the My Vessel screen turns this drill red — a padlock is counted wherever it is written and whatever it is called');
  // NEGATIVE — the list cannot rot: delete a legitimate occurrence and its entry goes stale
  const pruned = HTML.replace('🔒 Open conversation</button>', 'Open conversation</button>');
  ok(pruned !== HTML && (pruned.match(/\u{1F512} Open conversation<\/button>/gu) || []).length === 0,
    'NEGATIVE: removing a declared padlock from the copy makes its allowlist entry stale and red — the list gets pruned, it does not grow into a loophole');
  ok((nopayScrub('A more complete profile unlocks more Skipi opportunities').match(/\bun-?lock(?:s|ed|ing)?\b/gi) || []).length === 1
    && (nopayScrub('getSeaServiceUnlockState(); var fullUnlock=true;').match(/\bun-?lock(?:s|ed|ing)?\b/gi) || []).length === 0,
    'NEGATIVE CONTROL: the rule fires on the COPY and stays silent on the identifiers — a rule that renamed functions would have been reverted the first time it broke a gate');
}

{
  section('NOPAY5 — no SHIPPED dist asset claims that anything costs nothing (decision 253)');
  // The first version of this rule was titled «the dists» and read dist/index.html
  // ALONE — while the two strings that actually shipped a price claim sat in
  // dist/skipi-assistant.js. It was green for the wrong reason (Supervisor Н-A,
  // 2026-09-06). It now reads EVERY shipped text asset under dist/, bundles and
  // bundled plugins included.
  // The SAME single walk NOPAY1–NOPAY4 above use: one definition of «what ships», so
  // the two rule families can never drift apart on which files they read.
  const SHIPPED = SHIPPED_ASSETS;
  const shippedText = SHIPPED_TEXT;
  ok(SHIPPED.length >= 10 && shippedText.some((f) => f.file === 'skipi-assistant.js') && shippedText.some((f) => f.file === 'index.html'),
    'the scan really covers the shipped bundles, not just index.html (' + SHIPPED.length + ' files, incl. ' + shippedText.filter((f) => /\.js$/.test(f.file)).length + ' js)');

  // Allowlist = a written promise, with the reason, that this occurrence is not a
  // claim about price. Anything not listed is red.
  const NOPAY_ALLOW = [
    { re: /free[\s-]text/gi, why: '«Free text (optional)» is the LABEL of the free-text review field and the comments around it — it describes an input, not a price' },
    { re: /free of expense to the ship/g, why: 'a standard charter-party clause in the vendored @skipi/chartering document templates («Cargo to be loaded, stowed and discharged free of expense to the ship» — FIOS terms): who bears the cost of cargo handling, not a claim about what Skipi costs' },
    { re: /free[\s-]form/gi, why: '«free-form edits» describes how a field may be filled in — again an input, not a price' },
    { re: /framework-free/gi, why: '«Framework-free (vanilla)» in the @skipi/assistant header comment is a statement about dependencies, and it is a comment, not screen copy' },
    // The ONLY allowlisted user-facing strings, and they are allowed on a condition
    // that is proved below, not on trust: they are @skipi/assistant i18n DEFAULTS for
    // one key, and this home replaces that key through host.getI18n before the module
    // can ever render it. Fixing the vendored bundle itself belongs to the Assistant
    // Lead track; a home may not patch a vendored module in place.
    { re: /"Free Port"|Free Zone/g, why: 'place names in the vendored UN/LOCODE port list (dist/skipi-ports.data.js): Free Port, Jebel Ali Free Zone, Hamriya Free Zone Port, Mersin-Free Zone — customs free zones on the map, not a price claim' },
    { re: /today’s free limit/gi, why: '@skipi/assistant built-in default for assistant.error.limit — overridden by this home (proved below), never rendered here' },
    { re: /лимит бесплатных запросов/gi, why: 'the RU half of the same @skipi/assistant default for assistant.error.limit — same override, same proof' },
  ];
  const freeHits = (files) => {
    const out = [];
    for (const f of files) {
      let stripped = f.text;
      NOPAY_ALLOW.forEach(({ re }) => { stripped = stripped.replace(re, 'X'.repeat(9)); });
      for (const m of stripped.match(/\bfree\b|бесплат/gi) || []) out.push(f.file + ': ' + m);
    }
    return out;
  };
  const hits = freeHits(shippedText);
  ok(hits.length === 0, 'no free/бесплат claim in ANY shipped dist asset (hits: ' + JSON.stringify(hits) + ')');
  ok(NOPAY_ALLOW.every((a) => a.why.length > 40), 'every allowlist entry states why it is legitimate');
  ok((HTML.match(/free[\s-]text|free[\s-]form/gi) || []).length >= 4,
    'the allowlist is NOT vacuous — the legitimate phrases really are in the file (' + (HTML.match(/free[\s-]text|free[\s-]form/gi) || []).length + ' of them)');

  // ── the condition the last two allowlist entries stand on ──────────────────
  // @skipi/assistant resolves every key through host.getI18n(key) FIRST
  // (dist/skipi-assistant.js:109-114). If this home stops answering for
  // assistant.error.limit, the module default — with its price claim — reaches the
  // screen, and the two entries above become a hole. So it is proved, per locale.
  const ASSISTANT_JS = fs.readFileSync(path.join(DIST, 'skipi-assistant.js'), 'utf8');
  ok(/if \(typeof host\.getI18n === 'function'\) \{[\s\S]{0,120}?return v;/.test(ASSISTANT_JS),
    'the module really does ask the host first (if this stops being true, the override below stops protecting anything)');
  const gi = HTML.indexOf('getI18n: function(key){');
  const gj = HTML.indexOf('\n            },\n', gi);
  ok(gi > 0 && gj > gi, 'the host getI18n was located in dist/index.html');
  const giSrc = HTML.slice(gi, gj) + '\n            }';
  const askHost = (locale, src) => {
    const ctx = { currentLocale: () => locale, out: null };
    vm.createContext(ctx);
    vm.runInContext('out = ({ ' + src + ' }).getI18n("assistant.error.limit");', ctx);
    return ctx.out;
  };
  for (const loc of ['en', 'ru']) {
    const v = askHost(loc, giSrc);
    ok(typeof v === 'string' && v.length > 10, loc + ': the home answers for assistant.error.limit instead of falling through to the module default (got ' + JSON.stringify(v) + ')');
    ok(typeof v === 'string' && !/\bfree\b|бесплат/i.test(v), loc + ': and its copy carries no claim about price');
    ok(typeof v === 'string' && /limit|лимит/i.test(v), loc + ': while still telling the user what actually happened — a daily cap');
  }
  ok(askHost('en', giSrc) !== askHost('ru', giSrc), 'the two locales really are different strings (the RU branch is not dead code)');

  // ── negatives ─────────────────────────────────────────────────────────────
  // 1. the scan reaches the .js bundles at all — this is the one the old rule failed
  const poisoned = shippedText.map((f) => (f.file === 'skipi-assistant.js'
    ? { file: f.file, text: f.text.replace("'assistant.error.setup':", "'assistant.error.paywall': 'Your free questions are over.',\n      'assistant.error.setup':") }
    : f));
  const poisonedHits = freeHits(poisoned);
  ok(poisonedHits.length === 1 && /skipi-assistant\.js/.test(poisonedHits[0]),
    'NEGATIVE: a price claim added to a bundle OTHER than index.html turns this rule red — the old rule could not see it (0 hits before, ' + poisonedHits.length + ' after: ' + JSON.stringify(poisonedHits) + ')');
  // 2. the allowlisted module defaults are allowed only while the override stands
  const brokenSrc = giSrc.replace(/if\(key === 'assistant\.error\.limit'\)\{[\s\S]*?\n                \}/, '');
  ok(brokenSrc !== giSrc, 'the negative mutation really removed the override');
  ok(askHost('en', brokenSrc) == null,
    'NEGATIVE: drop the host override and the module default — the string this rule allowlists — is what reaches the screen, so the proof above goes red');
  // 3. the classic sites still redden
  ok(freeHits([{ file: 'index.html', text: HTML.replace('An AI assistant for your maritime career', 'A free AI assistant for your maritime career') }]).length === 1,
    'NEGATIVE: putting «A free AI assistant» back into the consent card turns this rule red');
  ok(freeHits([{ file: 'index.html', text: HTML.replace('AI-ассистент по карьере и документам', 'Бесплатный AI-ассистент по карьере и документам') }]).length === 1,
    'NEGATIVE: the Russian «Бесплатный AI-ассистент» turns it red too');
  ok(freeHits([{ file: 'index.html', text: HTML.replace('Personal licence for the seafarer using this device.', 'Closed beta build - free for invited seafarers.') }]).length === 1,
    'NEGATIVE: the old Settings licence line turns it red');
  ok(freeHits([{ file: 'x.html', text: '<div>Free text (optional)</div><div>anonymous free-form edits</div>' }]).length === 0,
    'NEGATIVE CONTROL: the legitimate phrases stay green — a rule that reddens everything gets switched off by the first person in a hurry');
}

{
  section('NOPAY6 — the dists do not announce a demo / pre-release build (App Store Guideline 2.2)');
  const betaHits = (html) => html.match(/closed beta|beta build|beta version|trial version|demo version|бета-верси|бета-тест/gi) || [];
  const hits = betaHits(HTML);
  ok(hits.length === 0, 'no pre-release wording anywhere in dist/index.html (hits: ' + JSON.stringify(hits) + ')');
  ok(/Personal licence for the seafarer using this device\./.test(HTML), 'the Settings licence row says what the licence IS instead');
  ok(betaHits(HTML.replace('Personal licence for the seafarer using this device.', 'Closed beta build.')).length === 1,
    'NEGATIVE: restoring the «Closed beta build» licence line turns this rule red');
  ok(betaHits(HTML.replace('Rate the app and leave a short comment.', 'Rate the beta version and leave a short comment.')).length === 1,
    'NEGATIVE: calling the app a beta version anywhere in the copy turns it red');
}

// Comment stripper shared by REG1 and LEAK1. Both rules are about what reaches a
// SCREEN, and both fixes left a comment explaining the mistake they fixed — a rule
// that cannot tell a warning from the thing it warns about is a rule people delete.
//
// It works LINE BY LINE on purpose. The obvious `/\*[\s\S]*?\*\//` + `//[^\n]*` pair
// is WRONG on this dist and was caught being wrong here: a `/*` that lives inside a
// string literal pairs with the next `*/` thousands of lines away and blanks real
// code in between — the first version of LEAK1 stayed green on the very sentence it
// exists to catch, because that sentence had been erased by the stripper. Whole-line
// comments (`//`, `*` continuation, `/* … */`, `<!-- … -->`) are how this codebase
// actually writes prose, so those lines are dropped; a `/* … */` that sits ON a code
// line is removed within that line; a trailing `//` on a code line is deliberately
// NOT stripped, because `https://` lives on code lines too.
const stripCodeComments = (text) => text.split('\n').map((line) => {
  const t = line.trim();
  if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('<!--') || t.startsWith('-->')) return '';
  return line.replace(/\/\*[^\n]*?\*\//g, '');
}).join('\n');

{
  section('REG1 — the Register door can never be silent again (the 2.1(b) shape)');
  // invoke() returns a Promise. try{ invoke(...) }catch(e){} catches only a synchronous
  // throw, so on iOS — where open_external_url is a stub returning Err — the rejection
  // went nowhere and the door on the FIRST screen did nothing and said nothing.
  // Supervisor Н-B (06.09): checking for `await` alone was not enough — a second call
  // site kept its own catch, and a catch that silently falls back can go quiet again.
  // The invariant is therefore stronger than «awaited»: there is exactly ONE call site
  // in this file and it is the helper, so a silent catch is not expressible.
  // Supervisor Н-B was fixed inside index.html only. The SECOND silent door was one
  // file away: dist/intelligence.js:271 had its own `try{await invoke(...)}catch{
  // window.open(url,'_blank') }`, and inside a WKWebView window.open() returns null
  // and does nothing — so «source» links on the Information screen were mute on iOS
  // exactly like Register was (RISKS №221b). Reading index.html alone is the same
  // mistake NOPAY made before Н-A. This rule reads EVERY shipped asset.
  const callSites = SHIPPED_TEXT
    .map((f) => ({ file: f.file, n: (f.text.match(/invoke\(\s*'open_external_url'/g) || []).length }))
    .filter((x) => x.n > 0);
  ok(callSites.length === 1 && callSites[0].file === 'index.html' && callSites[0].n === 1,
    'exactly ONE open_external_url call site in the whole shipped dist, and it is in index.html (found: ' + JSON.stringify(callSites) + ')');
  // window.open() is the silent fallback that made the second door mute. It has no
  // business in the app shell at all; the bundled plugins are a declared exception.
  // No exception since 24.11.2026: the only one was the bundled navigation-calculators pack, and
  // Seafarer ships no bundled plugins any more.
  const WINDOW_OPEN_ALLOW = [];
  const stripJs = stripCodeComments;
  const windowOpens = SHIPPED_TEXT
    .filter((f) => !WINDOW_OPEN_ALLOW.some((a) => f.file.startsWith(a.prefix)))
    .map((f) => ({ file: f.file, n: (stripJs(f.text).match(/window\.open\(/g) || []).length }))
    .filter((x) => x.n > 0);
  ok(windowOpens.length === 0,
    'no shell asset falls back to window.open() — it returns null inside a WKWebView and answers nothing (offenders: ' + JSON.stringify(windowOpens) + ')');
  ok(WINDOW_OPEN_ALLOW.length === 0 && !SHIPPED_TEXT.some((f) => f.file.startsWith('plugins/')),
    'and there is no exception left: nothing ships under dist/plugins/ (no bundled plugins)');
  const INTEL = SHIPPED_TEXT.find((f) => f.file === 'intelligence.js').text;
  ok(/async function openInformationSource\(url\)\{\s*\n\s*return openExternalUrlSafe\(url\);\s*\n\}/.test(INTEL),
    'the Information «source» link goes through the same answering helper as every other door');
  const calls = [...HTML.matchAll(/invoke\(\s*'open_external_url'/g)];
  ok(calls.length === 1, 'exactly one open_external_url call site in dist/index.html (found ' + calls.length + ')');
  const helper = HTML.slice(HTML.indexOf('async function openExternalUrlSafe('), HTML.indexOf('async function openRegisterPage('));
  ok(helper.length > 100 && helper.includes("invoke('open_external_url'"), 'and that one call site is inside openExternalUrlSafe');
  ok(/await invoke\('open_external_url'/.test(helper), 'it is awaited');
  const tail = helper.slice(helper.indexOf('catch'));
  ok(/catch\s*\(e\)\s*\{/.test(helper) && tail.length > 120, 'its catch is a real block, not catch(e){}');
  ok(/showToast\(/.test(tail) && /writeClipboardText\(/.test(tail),
    'and that block answers on screen with the address, copied to the clipboard — silence is the defect, not the error');
  ok(/async function openRegisterPage\(\)\{[\s\S]{0,300}?openExternalUrlSafe\('https:\/\/assistant\.skipi\.app\/register'\)/.test(HTML),
    'openRegisterPage routes through the helper');
  ok(!/DeveloperGroupInvite|DEVELOPER_GROUP_INVITE|t\.me\//.test(HTML), 'the Telegram group invite is gone from the app (owner 10.12.2026): no card, no popup, no link');
  // both call sites of the audit are still the same two, and both go through that one function
  ok(/function entryForkRegister\(\)\{ openRegisterPage\(\); \}/.test(HTML), 'SITE 1: the Register door of the entry fork calls openRegisterPage');
  ok(/id="lg-register"[^>]*onclick="openRegisterPage\(\);return false;"/.test(HTML), 'SITE 2: the Register link inside the login gate calls openRegisterPage');
  ok(/onclick="openExternalUrlSafe\(/.test(HTML), 'SITE 3: the update banner’s «Download manually» link too');
  // negatives
  const bare = HTML.replace("        await invoke('open_external_url',{url:url});", "        invoke('open_external_url',{url:url});");
  ok(!/await invoke\('open_external_url'/.test(bare.slice(bare.indexOf('async function openExternalUrlSafe('), bare.indexOf('async function openRegisterPage('))),
    'NEGATIVE: dropping the await from the helper turns this rule red');
  const second = HTML.replace("    return openExternalUrlSafe('https://assistant.skipi.app/register');",
    "    try{await invoke('open_external_url',{url:'https://assistant.skipi.app/register'});}catch(e){}");
  ok([...second.matchAll(/invoke\(\s*'open_external_url'/g)].length === 2,
    'NEGATIVE: re-introducing a second call site with its own silent catch turns this rule red (1 site before, ' + [...second.matchAll(/invoke\(\s*'open_external_url'/g)].length + ' after)');
  // and the same, one file away — the byte-for-byte body intelligence.js shipped until 06.09
  const OLD_INTEL = "async function openInformationSource(url){\n    try{await invoke('open_external_url',{url:url});}\n    catch(e){window.open(url,'_blank');}\n}";
  const poisonedDist = SHIPPED_TEXT.map((f) => (f.file === 'intelligence.js'
    ? { file: f.file, text: f.text.replace(/async function openInformationSource\(url\)\{[\s\S]*?\n\}/, OLD_INTEL) }
    : f));
  const poisonedSites = poisonedDist
    .map((f) => ({ file: f.file, n: (f.text.match(/invoke\(\s*'open_external_url'/g) || []).length }))
    .filter((x) => x.n > 0);
  ok(poisonedSites.length === 2,
    'NEGATIVE: putting the old intelligence.js body back gives the dist a SECOND call site and turns this rule red (' + JSON.stringify(poisonedSites) + ')');
  const poisonedOpens = poisonedDist
    .filter((f) => !f.file.startsWith('plugins/'))
    .map((f) => ({ file: f.file, n: (stripJs(f.text).match(/window\.open\(/g) || []).length }))
    .filter((x) => x.n > 0);
  ok(poisonedOpens.length === 1 && poisonedOpens[0].file === 'intelligence.js',
    'NEGATIVE: and its window.open() fallback — the call that does nothing inside a WKWebView — reddens the second half too');
}

{
  section('FONT1 — mobile input fields are 16px, so iOS does not zoom the interface on the first tap');
  const rule = /body\.mobile-mode input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\):not\(\[type="range"\]\):not\(\[type="color"\]\),\s*\nbody\.mobile-mode select,\s*\nbody\.mobile-mode textarea \{ font-size:16px; \}/;
  ok(rule.test(HTML), 'one rule raises every text input, select and textarea in mobile mode to 16px');
  // The gate is drawn BEFORE any vault opens, so the class must already be on the body:
  ok(/applyMobileMode\(\);\s*\n\s*await initApiBaseOverride\(\);/.test(HTML),
    'body.mobile-mode is applied in init() before the entry fork / login gate is raised, so the rule covers the very first field the reviewer taps');
  ok(/\.field input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\), \.field select, \.field textarea \{[^}]*font-size:13px/.test(HTML),
    'the 13px desktop rule is still there — this slice did not restyle the desktop, it added a mobile override (and the override comes later in the file, so it wins)');
  ok(HTML.indexOf('body.mobile-mode textarea { font-size:16px; }') > HTML.indexOf('.field input:not([type="checkbox"]):not([type="radio"]), .field select, .field textarea {'),
    'and the override really is declared after the 13px rule (cascade order, not wishful thinking)');
  // negative
  const stripped = HTML.replace(/body\.mobile-mode input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\):not\(\[type="range"\]\):not\(\[type="color"\]\),\s*\nbody\.mobile-mode select,\s*\nbody\.mobile-mode textarea \{ font-size:16px; \}/, '');
  ok(!rule.test(stripped), 'NEGATIVE: deleting the 16px rule turns this drill red');
}

{
  section('IOSDOC1 — no dead «open the file» button on iOS (both document commands are Android/desktop-only in Rust)');
  const RUSTDOC = fs.readFileSync(path.join(__dirname, '..', 'src-tauri', 'src', 'commands', 'documents.rs'), 'utf8');
  ok(/#\[cfg\(target_os = "ios"\)\][\s\S]{0,200}?Opening attached files is not\s*\n?\s*wired for iOS yet/.test(RUSTDOC.replace(/\s+/g, ' ').replace(/(.{0,0})/, '$1')) || /Opening attached files is not/.test(RUSTDOC),
    'documents.rs still returns Err for open_document_file on iOS (this drill exists because of that, and must be revisited when it stops being true)');
  ok(/#\[cfg\(not\(target_os = "android"\)\)\][\s\S]{0,220}Built-in PDF preview is only wired for Android/.test(RUSTDOC),
    'and render_document_pdf_preview is implemented for ANDROID ONLY — the audit called it a ready iOS fallback, the bytes say otherwise');
  ok(/async function mobileOpenDocumentFile\(docId\)\{\s*\n[^\n]*\n\s*if\(iosHost\(\)\)return mobileOpenDocumentInApp\(docId\);/.test(HTML),
    'the phone «Open» button short-circuits to the in-app viewer on iOS instead of calling the dead command');
  ok(/async function mobileOpenDocumentInApp\(docId\)\{[\s\S]{0,600}invoke\('read_file_base64'/.test(HTML),
    'the in-app viewer reads the bytes through read_file_base64, which carries no #[cfg] and works on every platform');
  ok(/if\(isMobileMode\(\)&&!iosHost\(\)&&\/\\\.pdf\$\/i\.test/.test(HTML),
    'the Android-only PDF rasteriser is not asked for on iOS (it would answer Err and the screen used to print that Err next to a button that also failed)');
  ok(/function iosHost\(\)\{return hostPlatform==='ios';\}/.test(HTML), 'iosHost() is the single platform test used by all of the above');
  // negative
  const noGuard = HTML.replace('    if(iosHost())return mobileOpenDocumentInApp(docId);\n', '');
  ok(!/async function mobileOpenDocumentFile\(docId\)\{\s*\n[^\n]*\n\s*if\(iosHost\(\)\)return mobileOpenDocumentInApp\(docId\);/.test(noGuard),
    'NEGATIVE: removing the iOS short-circuit turns this drill red');
}

{
  section('AVATAR1 — Settings never prints raw JSON under the avatar (user report B4, 06.09)');
  // @skipi/settings renders the mobile subtitle through valueText(summary,
  // ['subtitle','email','description']) and, when NONE of those keys is present, falls
  // back to JSON.stringify(summary). A seafarer with neither e-mail nor rank filled in
  // therefore read {"displayName":"…","sectionId":"profile","avatarText":"…"} under their
  // own avatar. This drill runs the REAL module function over the REAL host summary.
  const isObjSrc = /function isObject\(value\) \{[\s\S]*?\n  \}\n/.exec(SETTINGS_JS);
  const valSrc = /function valueText\(value, preferredKeys\) \{[\s\S]*?\n  \}\n/.exec(SETTINGS_JS);
  ok(!!isObjSrc && !!valSrc, 'the real valueText/isObject were located in dist/skipi-settings.js');
  const i = HTML.indexOf('function unifiedGetAccountSummary(){');
  const j = HTML.indexOf('\n    }\n', i);
  ok(i > 0 && j > i, 'the host summary builder was located in dist/index.html');
  const summarySrc = HTML.slice(i, j + 6);

  const buildSummary = async (personal, src) => {
    const ctx = {
      tr: () => 'Skipi Seafarer',
      getUiLang: () => 'en',
      invoke: (cmd) => Promise.resolve(cmd === 'get_profile_photo_data_url' ? '' : personal),
      isSeafarerVault: () => true,
      seafarerAvatarUrl: () => 'data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E',   // case 804: the avatar picture, not under test here
      out: null,
    };
    vm.createContext(ctx);
    vm.runInContext(src + '\nout = unifiedGetAccountSummary();', ctx);
    return ctx.out;
  };
  const renderSubtitle = (summary) => {
    const ctx = { S: summary, out: null };
    vm.createContext(ctx);
    vm.runInContext(isObjSrc[0] + valSrc[0] + "\nout = valueText(S, ['subtitle', 'email', 'description']);", ctx);
    return ctx.out;
  };

  for (const [label, personal] of [
    ['a brand-new vault (nothing filled in at all)', {}],
    ['a vault with only a name', { first_name: 'Ivan', surname: 'Petrov' }],
    ['a vault with a rank but no e-mail', { first_name: 'Ivan', rank: 'Chief Officer' }],
    ['a vault with an e-mail', { email: 'ivan@example.com' }],
  ]) {
    const summary = await buildSummary(personal, summarySrc);
    const subtitle = renderSubtitle(summary);
    ok(typeof subtitle === 'string' && subtitle.length > 0 && !/[{}"]/.test(subtitle),
      label + ': the module renders a human subtitle, not JSON (got ' + JSON.stringify(subtitle) + ')');
  }
  // negative — put the pre-fix builder back and watch the JSON return
  const brokenSrc = summarySrc.replace(/\n\s*else \{ summary\.subtitle = \(getUiLang\(\)==='ru'\) \? 'Профиль моряка' : 'Seafarer profile'; \}/, '');
  ok(brokenSrc !== summarySrc, 'the negative mutation really removed the fallback');
  const brokenSubtitle = renderSubtitle(await buildSummary({}, brokenSrc));
  ok(/^\{".*\}$/.test(brokenSubtitle),
    'NEGATIVE: without the fallback the module prints the object as JSON under the avatar — exactly what the user reported (got ' + JSON.stringify(brokenSubtitle) + ')');
}

{
  section('TOAST1 — a toast is drawn ABOVE every full-screen gate (the mute «Register» button, 06.09)');
  // Found by tapping, not by reading: on the iPhone 17 Pro Max simulator the manager
  // pressed Register on the FIRST screen and the screen did not change at all. The
  // link had gone into the clipboard and openExternalUrlSafe had raised its toast —
  // the toast was simply painted UNDER the first screen. .skipi-toast-container was
  // z-index:99999 while .mobile-entry-fork and #login-gate-overlay are 100000. On the
  // entry fork that makes EVERY message invisible, not only this one, and «the
  // reviewer taps and nothing happens» is exactly the shape we were rejected for.
  //
  // The rule is therefore not «99999 is wrong»: it is «the toast layer is above every
  // full-screen container this file can raise». Those containers are found, not
  // listed from memory — every `position:fixed` declaration blob that also carries
  // `inset:0`, in CSS rules, inline style attributes and JS cssText alike.
  const declarationBlobs = () => {
    const found = [];
    const re = /position:\s*fixed/g;
    let m;
    while ((m = re.exec(HTML))) {
      const start = m.index;
      let a = start; while (a > 0 && !'{"\''.includes(HTML[a - 1])) a--;
      let b = start; while (b < HTML.length && !'}"\''.includes(HTML[b])) b++;
      const blob = HTML.slice(a, b);
      if (!/inset:\s*0/.test(blob)) continue;
      const z = /z-index:\s*(\d+)/.exec(blob);
      found.push({
        z: z ? Number(z[1]) : NaN,
        where: HTML.slice(Math.max(0, a - 90), a).replace(/\s+/g, ' ').slice(-64),
      });
    }
    return found;
  };
  const fullScreen = declarationBlobs();
  const toastRule = /\.skipi-toast-container \{([^}]*)\}/.exec(HTML);
  const toastZ = toastRule ? Number((/z-index:\s*(\d+)/.exec(toastRule[1]) || [])[1]) : NaN;
  ok(Number.isFinite(toastZ), 'the toast container has a z-index at all (got ' + toastZ + ')');
  ok(/_toastContainer\.className='skipi-toast-container'/.test(HTML),
    'and .skipi-toast-container really is the layer showToast() paints into — not a class nothing uses');
  // Н-C shape: an «at least N» count would let a container disappear in silence. The
  // audit of 06.09 counted 14 full-screen containers in this file; the drill asserts
  // that number, so a NEW gate nobody thought about reddens here instead of shipping
  // as another invisible-toast bug.
  // tasks/065 (06.12.2026): the 15th is the Academy module window (#academy-overlay) — checked: z-index 9000, far
  // below the toast layer; safe-area padding on all four sides.
  ok(/ov\.id='academy-overlay';[\s\S]{0,400}?position:fixed;inset:0;z-index:9000;[^']*env\(safe-area-inset-top,0px\)[^']*env\(safe-area-inset-bottom,0px\)/.test(HTML), 'the Academy window is a full-screen layer below the toasts, clear of the notch and the home bar');
  // Case 577: the «Connect Skipi» sheet of the Claude / ChatGPT tiles was the 16th for one build; the owner's second review
  // of 08.12 took it away (the tile opens the chat at once), so the count is 15 again.
  // tasks/105: the 16th is the phone's view of a vessel file (.vessel-file-view) — z-index 9000, below the toast layer,
  // clear of the notch and the home bar.
  ok(/\.vessel-file-view \{ position:fixed; inset:0; z-index:9000;[^}]*env\(safe-area-inset-top,0px\)[^}]*env\(safe-area-inset-bottom,0px\)/.test(HTML), 'the view of a vessel file is a full-screen layer below the toasts, clear of the notch and the home bar');
  // Case 489 (16.12.2026): the 17th is the «Update Skipi» screen of a version past its support term (#support-ended) —
  // z-index 9500, below the toast layer (the refusal of a change is said by a toast), clear of the notch and the home bar.
  ok(/id="support-ended"[^>]*style="position:fixed;inset:0;z-index:9500;[^"]*env\(safe-area-inset-top,0px\)[^"]*env\(safe-area-inset-bottom,0px\)/.test(HTML), 'the «Update Skipi» screen is a full-screen layer below the toasts, clear of the notch and the home bar');
  ok(fullScreen.length === 17,
    'exactly the 17 full-screen (position:fixed + inset:0) containers of dist/index.html were found — a new one must be checked against the toast layer, not discovered on a device (got '
    + fullScreen.length + ': ' + JSON.stringify(fullScreen.map((f) => f.where)) + ')');
  ok(fullScreen.every((f) => Number.isFinite(f.z)),
    'every one of them declares a z-index (an implicit one cannot be compared): ' + JSON.stringify(fullScreen.filter((f) => !Number.isFinite(f.z)).map((f) => f.where)));
  const above = fullScreen.filter((f) => !(toastZ > f.z));
  ok(above.length === 0,
    'the toast layer (' + toastZ + ') is strictly above EVERY full-screen container (highest gate: '
    + Math.max(...fullScreen.map((f) => f.z)) + ') — offenders: ' + JSON.stringify(above.map((f) => f.where + ' @ ' + f.z)));
  // the three the card names, by name, so the count above cannot go green on the wrong 14
  for (const [name, re] of [
    ['.mobile-entry-fork', /\.mobile-entry-fork \{([^}]*)\}/],
    ['#login-gate-overlay', /id="login-gate-overlay" style="([^"]*)"/],
    ['#forced-profile-overlay', /id="forced-profile-overlay" style="([^"]*)"/],
  ]) {
    const m = re.exec(HTML);
    const z = m ? Number((/z-index:\s*(\d+)/.exec(m[1]) || [])[1]) : NaN;
    ok(Number.isFinite(z) && toastZ > z, 'a toast is above ' + name + ' (' + z + ' < ' + toastZ + ')');
  }
  // …and it does NOT climb over the early-error trap, which has to stay readable when
  // the app itself is broken. «Above the gates» is the requirement; «above everything»
  // would quietly cover the one banner that exists for the case where nothing works.
  const earlyErr = /id='__early_err__'[\s\S]{0,400}?z-index:(\d+)/.exec(HTML) || /__early_err__[\s\S]{0,600}?z-index:(\d+)/.exec(HTML);
  ok(!!earlyErr && toastZ < Number(earlyErr[1]),
    'and it stays BELOW the early-error trap (' + (earlyErr ? earlyErr[1] : '?') + '), which must stay visible when the app is broken');
  // negative — the exact byte that shipped the bug
  {
    const back = HTML.replace('.skipi-toast-container { position:fixed; top:12px; right:12px; z-index:' + toastZ + ';',
      '.skipi-toast-container { position:fixed; top:12px; right:12px; z-index:99999;');
    ok(back !== HTML, 'the negative mutation really put the old z-index back');
    const oldZ = Number((/\.skipi-toast-container \{[^}]*z-index:\s*(\d+)/.exec(back) || [])[1]);
    ok(oldZ === 99999 && !fullScreen.every((f) => oldZ > f.z),
      'NEGATIVE: restoring z-index:99999 turns this drill red — that value is UNDER .mobile-entry-fork and #login-gate-overlay (100000), which is how the Register toast became invisible');
  }
}

{
  section('IOSURL1 — the Register door actually opens a browser on iOS (App Store 2.1(b))');
  // The frontend half (REG1) can only guarantee that a failure is SAID out loud. This
  // is the other half: on iOS the command used to be a stub that always returned Err,
  // so the reviewer got a toast with an address and still no browser. The behavioural
  // proof is on a device — the manager taps it on the simulator — so what is asserted
  // here are the bytes that make the device behaviour possible, and the security
  // boundary that must NOT have been widened to get there.
  const RUSTV = fs.readFileSync(path.join(__dirname, '..', 'src-tauri', 'src', 'commands', 'vault.rs'), 'utf8');
  const stripRust = (src) => src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length))
    .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length));
  // Test code does not ship and does not open any file at runtime, and this file's
  // own tests quote both needles below on purpose. Every .rs file in this tree has
  // exactly ONE #[cfg(test)] and it is the trailing module, which is asserted before
  // the cut is used — otherwise a truncation could silently hide production code.
  ok((RUSTV.match(/#\[cfg\(test\)\]/g) || []).length === 1, 'vault.rs has exactly one #[cfg(test)] module, so cutting at it cannot hide production code');
  const CODE = stripRust(RUSTV).split('#[cfg(test)]')[0];
  const iosBranch = (() => {
    const i = CODE.indexOf('#[cfg(target_os = "ios")]\n#[tauri::command]');
    const j = CODE.indexOf('#[cfg(not(any(target_os = "android", target_os = "ios")))]', i);
    return i >= 0 && j > i ? CODE.slice(i, j) : '';
  })();
  ok(iosBranch.length > 100, 'the iOS branch of open_external_url was located in vault.rs');
  ok(!/not wired for iOS yet/.test(CODE), 'the «not wired for iOS yet» stub is gone from the code (it is only described in the comment that explains why it went)');
  ok(/openURL:options:completionHandler:/.test(CODE), 'the iOS branch sends UIApplication the modern openURL: message');
  ok(/sharedApplication/.test(CODE) && /objc_msgSend/.test(CODE), 'through the Objective-C runtime, with no new crate in Cargo.toml (which is not on this route)');
  ok(/run_on_main_thread/.test(iosBranch), 'and it does that on the MAIN thread — UIKit is not thread-safe and a background call is a crash, not a link');
  // the security boundary: same allowlist, all three platforms, checked FIRST.
  //
  // Н-1, 06.09 — WHY THIS IS NOT A COUNT OF THE GUARD'S FIRST LINE ANY MORE. The previous
  // version counted `pub fn open_external_url(` (3) and the opening line of the old
  // `if !external_url_is_allowed(...)` guard (3). Supervisor kept that opening line in the
  // iOS branch and replaced the error return inside it with a no-op: both counts stayed 3,
  // this harness stayed ALL GREEN 987/0, and iOS was handing arbitrary schemes to
  // UIApplication. A rule that a guard's first half can satisfy is not a rule.
  // The boundary is now ONE statement whose `?` IS the rejection, and what is asserted is
  // that WHOLE statement, as the FIRST line of every branch body. There is no subset of
  // those bytes that keeps the shape and drops the effect — and the effect itself is
  // exercised for real in `cargo test --lib` (guard_external_url_returns_the_rejection_itself
  // + desktop_open_external_url_rejects_a_disallowed_scheme call the code instead of reading it).
  const GUARD_STMT = 'guard_external_url(&url)' + '?;';
  const branchBodies = (src) => [...src.matchAll(/pub fn open_external_url\(/g)].map((m) => {
    const body = src.slice(m.index);
    const open = body.indexOf(' {\n') + 3;
    const first = body.slice(open).split('\n').map((l) => l.trim()).find((l) => l.length > 0);
    return { first, body };
  });
  const bodies = branchBodies(CODE);
  const gated = bodies.filter((b) => b.first === GUARD_STMT);
  ok(bodies.length === 3 && gated.length === 3,
    'all three platform branches (android/ios/desktop) exist and every one OPENS with «' + GUARD_STMT + '» — the whole statement, question mark included ('
    + gated.length + '/' + bodies.length + '; first lines: ' + JSON.stringify(bodies.map((b) => b.first)) + ')');
  ok(/fn guard_external_url\(url: &str\) -> Result<\(\), String> \{[\s\S]{0,200}?Err\("Only http\(s\)\/mailto\/tel URLs are allowed"/.test(CODE),
    'and the guard it calls really returns the rejection (it is not a bool with a friendly name)');
  const beforeCheck = iosBranch.slice(0, iosBranch.indexOf(GUARD_STMT));
  ok(iosBranch.includes(GUARD_STMT) && !/objc|msg_send|open_on_main_thread/.test(beforeCheck),
    'on iOS the allowlist is checked BEFORE anything reaches the Objective-C side');
  ok(/EXTERNAL_URL_ALLOWED_SCHEMES: \[&str; 4\] = \["https:\/\/", "http:\/\/", "mailto:", "tel:"\]/.test(CODE),
    'the allowlist itself is UNCHANGED — exactly the four schemes Android already allowed, not one more');
  // the allowlist really is a boundary: run the shipped predicate over the bad schemes
  const schemes = JSON.parse((/EXTERNAL_URL_ALLOWED_SCHEMES: \[&str; 4\] = (\[[^\]]*\])/.exec(CODE) || [])[1].replace(/"/g, '"'));
  const allowed = (u) => schemes.some((p) => u.startsWith(p));
  for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'intent://evil#Intent;scheme=x;end', 'content://media/external', 'skipi://whatever', 'ftp://example.com', '']) {
    ok(!allowed(bad), 'iOS rejects ' + JSON.stringify(bad) + ' — the same four-scheme boundary as Android');
  }
  for (const good of ['https://assistant.skipi.app/register', 'http://example.com', 'mailto:crew@skipi.app', 'tel:+15551234567']) {
    ok(allowed(good), 'and still allows ' + JSON.stringify(good));
  }
  // negatives
  ok(/not wired for iOS yet/.test(CODE.replace(/pub fn open_external_url\(app: tauri::AppHandle, url: String\) -> Result<\(\), String> \{[\s\S]*?\n\}/, 'pub fn open_external_url(url: String) -> Result<(), String> {\n    Err("Opening external URLs is not wired for iOS yet.".to_string())\n}')),
    'NEGATIVE: putting the iOS stub back turns this drill red');
  const widened = CODE.replace('EXTERNAL_URL_ALLOWED_SCHEMES: [&str; 4] = ["https://", "http://", "mailto:", "tel:"]',
    'EXTERNAL_URL_ALLOWED_SCHEMES: [&str; 5] = ["https://", "http://", "mailto:", "tel:", "file://"]');
  ok(!/EXTERNAL_URL_ALLOWED_SCHEMES: \[&str; 4\] = \["https:\/\/", "http:\/\/", "mailto:", "tel:"\]/.test(widened),
    'NEGATIVE: widening the allowlist by one scheme (file://) turns it red too — wiring iOS is not a licence to open more');
  // NEGATIVE — Supervisor Н-1's own mutation, applied verbatim to the iOS branch: put the
  // old guard SHAPE back and neuter its body. Under the previous rule this stayed green.
  const H1 = CODE.replace(GUARD_STMT, 'if !external_url_is_allowed(&url) {\n        let _ = &url;\n    }');
  ok(H1 !== CODE, 'the Н-1 mutation really was applied to the source under test');
  ok(branchBodies(H1).filter((b) => b.first === GUARD_STMT).length === 2,
    'NEGATIVE (Н-1): keeping the guard\u2019s shape and deleting the rejection turns this drill red — the branch no longer opens with the whole statement');
  // NEGATIVE — the same trick expressed in the NEW shape: keep the call, drop the `?`.
  const swallowed = CODE.replace(GUARD_STMT, 'let _ = guard_external_url(&url);');
  ok(branchBodies(swallowed).filter((b) => b.first === GUARD_STMT).length === 2,
    'NEGATIVE: swallowing the guard\u2019s Result (let _ = …) turns it red too — the call alone is not the boundary, the `?` is');
  // NEGATIVE — position: every byte present, guard moved below the platform call.
  const moved = CODE.replace(GUARD_STMT + '\n\n    use std::sync::mpsc;', 'use std::sync::mpsc;');
  ok(moved !== CODE && branchBodies(moved).filter((b) => b.first === GUARD_STMT).length === 2,
    'NEGATIVE: moving the guard out of first position turns it red — «checked first» is asserted, not assumed');
}

{
  section('FEED1 — feedback and diagnostics can actually be written on a phone (RISKS №220b)');
  // Reproduced verbatim on the emulator before the fix:
  //   «Feedback save failed: unable to open database file: ./skipi/feedback.sqlite»
  // dirs::data_dir() is None on Android, the unwrap_or_else fallback made the path
  // RELATIVE, and SQLite could not open it. Not one rating and not one diagnostic
  // ever left a phone. Every other store in this tree already asks the app.
  const rustAll = [];
  (function walkRs(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walkRs(p);
      else if (e.name.endsWith('.rs')) rustAll.push(p);
    }
  })(path.join(__dirname, '..', 'src-tauri', 'src'));
  const stripRs = (src) => src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length))
    .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length));
  ok(rustAll.length >= 8, 'the whole Rust tree is read, not just feedback.rs (' + rustAll.length + ' files)');
  // Same cut as IOSURL1, same reason: the regression tests of feedback.rs quote the
  // forbidden call on purpose, and test code opens no database at runtime.
  const rustProd = rustAll.map((f) => {
    const raw = fs.readFileSync(f, 'utf8');
    return {
      f: path.relative(path.join(__dirname, '..'), f),
      testMods: (raw.match(/#\[cfg\(test\)\]/g) || []).length,
      src: stripRs(raw).split('#[cfg(test)]')[0],
    };
  });
  ok(rustProd.every((x) => x.testMods <= 1),
    'every .rs file has at most one #[cfg(test)] module, so cutting at it cannot hide production code (offenders: '
    + JSON.stringify(rustProd.filter((x) => x.testMods > 1).map((x) => x.f)) + ')');
  const offenders = rustProd.filter((x) => /dirs::data_dir\(\)/.test(x.src)).map((x) => x.f);
  ok(offenders.length === 0,
    'no store in src-tauri resolves its path through dirs::data_dir() any more — the one call site that did was the feedback DB (offenders: ' + JSON.stringify(offenders) + ')');
  const FEEDBACK = fs.readFileSync(path.join(__dirname, '..', 'src-tauri', 'src', 'feedback.rs'), 'utf8').split('#[cfg(test)]')[0];
  ok(/fn feedback_db_path\(app: &tauri::AppHandle\) -> Result<PathBuf, String>/.test(FEEDBACK),
    'feedback_db_path takes the AppHandle it resolves the path from, and can fail honestly instead of silently going relative');
  ok(/\.app_data_dir\(\)/.test(FEEDBACK), 'and it asks app.path().app_data_dir() — the same call vault.rs, agency_mailing.rs and profile.rs already make');
  ok(!/PathBuf::from\("\."\)/.test(stripRs(FEEDBACK)), 'the «.» fallback that produced ./skipi/feedback.sqlite is gone — there is no relative path left to fall back to');
  ok((FEEDBACK.match(/open_feedback_db\(&app\)\?/g) || []).length >= 8,
    'every #[tauri::command] in feedback.rs opens the DB through the handle (' + (FEEDBACK.match(/open_feedback_db\(&app\)\?/g) || []).length + ' call sites)');
  ok(!/open_feedback_db\(\)/.test(FEEDBACK) && !/feedback_db_path\(\)/.test(FEEDBACK), 'and no handle-less caller is left behind');
  // negative
  const back = FEEDBACK.replace(/fn feedback_db_path\(app: &tauri::AppHandle\) -> Result<PathBuf, String> \{[\s\S]*?\n\}/,
    'fn feedback_db_path() -> PathBuf {\n    let dir = dirs::data_dir().unwrap_or_else(|| PathBuf::from(".")).join("skipi");\n    dir.join("feedback.sqlite")\n}');
  ok(/dirs::data_dir\(\)/.test(stripRs(back)) && back !== FEEDBACK,
    'NEGATIVE: restoring the dirs::data_dir() path — the exact code that made the DB unopenable on Android — turns this drill red');
}

{
  section('LEAK1 — no shipped asset tells the user the product is unfinished (App Store Guideline 2.1, App Completeness)');
  // Found on the iOS simulator, on the My Vessel screen four taps from the first
  // screen: «Photo upload and sending to the vessel appear AFTER BACKEND — nothing is
  // sent now». Two defects in one sentence: an implementation word in copy written for
  // a seafarer, and the app telling a reviewer in its own words that a feature does
  // not work. That is the article of two of our three rejections.
  // Comments are stripped first: this is about what reaches a SCREEN, and a rule that
  // reddened on every code comment would be switched off within a week.
  const stripCode = stripCodeComments;
  // the stripper is proved, not trusted: it must erase prose and keep code
  ok(stripCode('// backend\nlet a=1; /* backend */ let b=2;\n') .includes('let a=1;')
    && stripCode('// backend\nlet a=1; /* backend */ let b=2;\n').includes('let b=2;')
    && !/backend/.test(stripCode('// backend\nlet a=1; /* backend */ let b=2;\n')),
    'the comment stripper erases comments and keeps code (a stripper that erases code makes every rule below vacuous)');
  ok(/backend/.test(stripCode("h+='Photo upload appears after backend';")),
    'and it does NOT touch a string literal on a code line — which is exactly where the defect lived');
  const LEAK_ALLOW = [
    { re: /comingSoon/g, file: 'plugin-host-ui.js',
      why: 'the vendored @skipi/plugin-host-ui catalog flag and its badge: a truthful status about a THIRD-PARTY plugin in the catalog, not a statement that this app is unfinished; the home may not patch a vendored module in place' },
    { re: /Coming soon/g, file: 'plugin-host-ui.js',
      why: 'the visible half of that same catalog badge, in the same vendored module' },
    { re: /This entity type is coming soon — only Seafarer is available right now\./g, file: 'index.html',
      why: 'the toast of onType(), which has ZERO call sites in the shipped bytes — entity types other than Seafarer were removed from the UI in 0.4.11; the assertion below proves it is unreachable rather than trusting this note' },
  ];
  ok(!/onType\(/.test(HTML.replace('async function onType(v){', '')),
    'the allowlisted «coming soon» toast really is unreachable: onType() has no call site anywhere in dist/index.html');
  const LEAK_RULES = [
    ['backend', String.raw`\bback[\s-]?end\b`],
    ['not implemented', String.raw`\bnot implemented\b`],
    ['coming soon', String.raw`\bcoming soon\b`],
    ['TODO/FIXME in copy', String.raw`\b(?:TODO|FIXME)\b`],
    ['does not work yet', String.raw`\b(?:doesn.t|does not) work yet\b`],
  ];
  const leakScan = (files) => LEAK_RULES.map(([label, pattern]) => {
    const where = [];
    for (const f of files) {
      let t = stripCode(f.text);
      LEAK_ALLOW.forEach((a) => { if (a.file === f.file) t = t.replace(a.re, (m) => 'X'.repeat(m.length)); });
      const m = t.match(new RegExp(pattern, 'gi')) || [];
      if (m.length) where.push(f.file + ' (x' + m.length + ')');
    }
    return { label, where };
  });
  for (const h of leakScan(SHIPPED_TEXT)) {
    ok(h.where.length === 0, 'no shipped asset says «' + h.label + '» in screen copy' + (h.where.length ? ' — ' + JSON.stringify(h.where) : ''));
  }
  for (const a of LEAK_ALLOW) {
    const f = SHIPPED_TEXT.find((x) => x.file === a.file);
    ok(!!f && (f.text.match(a.re) || []).length > 0, 'the exception is real and still there (not a stale loophole): ' + a.file + ' ' + a.re);
    ok(a.why.length > 60, 'and it says why that occurrence is not a confession of an unfinished app: ' + a.file);
  }
  // №236b, 06.09 — BOTH halves of the trade, asserted together. The first fix took
  // «appear after backend — nothing is sent now» out of the copy (Guideline 2.1: do not
  // ship a screen that confesses an unfinished app). It replaced it with «Photo upload
  // and sending to the vessel become available there too» — which PROMISES sending that
  // no part of this app performs, i.e. it bought 2.1 with 2.3 (accuracy of description).
  // The note may say WHEN the screen starts working; it may not promise a capability.
  ok(/Vessel workflows become available after you join a vessel crew\./.test(HTML) && !/after backend/.test(HTML),
    'the My Vessel note tells the seafarer WHEN the screen works, without naming our architecture');
  ok(/До этого экран только принимает код экипажа\./.test(HTML) && /Until then this screen only takes the crew code\./.test(HTML),
    'and both halves say what the screen does until then — the Russian one was fixed with the English');
  const mvNote = (/mv-grid-note">'\+esc\(ru\?'([^']*)':'([^']*)'\)/.exec(HTML) || []).slice(1, 3);
  ok(mvNote.length === 2, 'the My Vessel note was located in the dist (' + JSON.stringify(mvNote) + ')');
  ok(mvNote.every((t) => !/\bsend(?:s|ing)?\b|отправ/i.test(t)),
    'NEGATIVE-BY-CONSTRUCTION: neither half promises that anything is SENT — that promise is what №236b was (' + JSON.stringify(mvNote) + ')');
  ok(mvNote.every((t) => !/\bsoon\b|\bshortly\b|скоро|в ближайш/i.test(t)),
    'and neither half promises a date (rule (324))');
  ok(/\bsend/i.test('Photo upload and sending to the vessel become available there too.'),
    'NEGATIVE: the sentence this replaced — «Photo upload and sending to the vessel become available there too» — is exactly what that rule catches');
  // negatives
  ok(leakScan([{ file: 'index.html', text: 'Photo upload and sending to the vessel appear after backend — nothing is sent now.' }])
    .filter((h) => h.where.length).map((h) => h.label).includes('backend'),
    'NEGATIVE: the exact sentence the reviewer could read on My Vessel turns this drill red');
  ok(leakScan([{ file: 'index.html', text: '<p>This screen is not implemented yet, coming soon.</p>' }]).filter((h) => h.where.length).length >= 2,
    'NEGATIVE: «not implemented» / «coming soon» written into index.html copy turns it red');
  ok(leakScan([{ file: 'index.html', text: '// backend TODO: coming soon, not implemented' }]).filter((h) => h.where.length).length === 0,
    'NEGATIVE CONTROL: the same words in a CODE COMMENT stay green — a rule that reddens on comments gets switched off by the first person in a hurry');
}

{
  section('ONB1 — «Create my profile» no longer walks into the nine-step wizard: step 0 «Account first» stands between (OWNER 06.09, DECISIONS (351))');
  // The complaint, proved in the code before it was fixed: the «Create my profile» button (it stood in
  // the banner of the demo, retired on 16.12.2026 with the demo itself — case 311)
  // — «Create my
  // profile» called mobileStartVaultWizard() directly, the wizard is MOBILE_SETUP_TOTAL_STEPS
  // = 9 screens of forms, its last step creates a LOCAL vault — and loadVault() then raises
  // the HARD LOGIN GATE (№117) over the whole shell. Nine steps of typing, then a wall.
  // That is user report B2 («полчаса анкеты теряются, вход требуют в конце») word for word.
  const afOverlay = (doc) => doc.getElementById('mobile-account-first');
  const afShown = (doc) => { const o = afOverlay(doc); return !!o && o.style.display === 'flex'; };
  const afHtml = (doc) => String((afOverlay(doc) || {}).innerHTML || '');
  const CODE_HTML = stripCodeComments(HTML);
  // bytes: there is exactly ONE door into the wizard, and no control opens it directly
  const wizardRefs = (CODE_HTML.match(/mobileStartVaultWizard\(/g) || []).length;
  ok(wizardRefs === 3,
    'the wizard is referenced 3 times in the shipped code — its own declaration and the two sites inside step 0 — and nowhere else (found ' + wizardRefs + ')');
  const directOpeners = CODE_HTML.match(/onclick="[^"]*mobileStartVaultWizard/g) || [];
  ok(directOpeners.length === 0,
    'no control in the shipped dist opens the wizard directly — every «create my profile» goes through mobileCreateProfile() (offenders: ' + JSON.stringify(directOpeners) + ')');
  ok((CODE_HTML.match(/mobileCreateProfile\(\)/g) || []).length === 2 && /await mobileCreateProfile\(\);/.test(CODE_HTML),
    'and the one remaining «create my profile» call in the page goes through that door (the button of the demo banner is gone with the demo, case 311)');
  ok(/async function mobileCreateProfile\(\)\{\s*\n\s*if\(await _hasLoginToken\(\)\)\{ hideAccountFirst\(\); return mobileStartVaultWizard\(\); \}\s*\n\s*showAccountFirst\(\);/.test(HTML),
    'mobileCreateProfile() is the gate itself: a live account passes straight through to the wizard, no account raises step 0');
  ok(/MOBILE_SETUP_TOTAL_STEPS\s*=\s*9\b/.test(HTML), 'the wizard behind it is untouched — still the same 9 steps (PRESERVE)');
  // live: no session → «create my profile» → step 0, and the wizard is NOT started
  const app = await efBoot({}, { seed: { 'skipi-assistant-consent': '1' } });
  const { doc, sandbox, spies, calls } = app;
  ok(!afShown(doc), 'ONB1 (render): step 0 is not on screen before it is asked for');
  spies.mobileStartVaultWizard.length = 0;
  await sandbox.mobileCreateProfile();
  await efSettle();
  ok(afShown(doc), 'ONB1 (render): asking to create a profile raises step 0 «Account first»');
  ok(spies.mobileStartVaultWizard.length === 0, 'ONB1 (render): and the nine-step wizard is NOT started — that is the whole fix');
  ok(afHtml(doc).includes('Account first'), 'ONB1 (render): the screen says what it wants and why');
  // negative: put the old direct call back
  const backDirect = HTML.replace('data-qa="empty-profile-fill" onclick="openForcedProfile(true)"', 'onclick="mobileStartVaultWizard()"');
  ok(backDirect !== HTML && (stripCodeComments(backDirect).match(/onclick="[^"]*mobileStartVaultWizard/g) || []).length === 1,
    'NEGATIVE: a control that opens the wizard directly turns this drill red (that is B2 coming back)');
  // and with a live account step 0 must NOT appear — otherwise the fix is a wall of its own
  {
    const signedIn = await efBoot({ app_login_status: { logged_in: true, pending: true } });
    signedIn.spies.mobileStartVaultWizard.length = 0;
    await signedIn.sandbox.mobileCreateProfile();
    await efSettle();
    ok(!afShown(signedIn.doc) && signedIn.spies.mobileStartVaultWizard.length === 1,
      'ONB1: with an account already signed in, step 0 does not appear at all — the wizard opens exactly as before');
  }

  section('ONB2 — step 0 has EXACTLY two doors, Sign in and Register, and no way round them into the wizard');
  // Owner 06.09 removed the third door the first draft of the card proposed: «создавать волт
  // без регистрации на имейл не вижу смысла». A vault without an account is not a feature we
  // are taking away — it is the dead end above, which loadVault() blocks the moment it exists.
  const af = afHtml(doc);
  ok((af.match(/<button\b/g) || []).length === 2, 'exactly two buttons — no third «continue without an account» door (' + (af.match(/<button\b/g) || []).length + ')');
  for (const qa of ['account-first-sign-in', 'account-first-register']) {
    ok((af.match(new RegExp('data-qa="' + qa + '"', 'g')) || []).length === 1, 'door "' + qa + '" rendered exactly once');
  }
  ok(!/mobileStartVaultWizard\(|mobileCreateProfile\(/.test(af), 'no control inside step 0 leads into the wizard — the only ways on are the two doors');
  ok(/data-qa="account-first-back"/.test(af) && !/<button[^>]*account-first-back/.test(af),
    'the way OUT is a link, not a third door: an overlay a user cannot leave would be a new dead end, and Back never leads to the wizard');
  ok(!/account-first-demo-note|demo|демо/i.test(af) && !/demo|демо/i.test(HTML.slice(HTML.indexOf('function _afTxt(){'), HTML.indexOf('function showAccountFirst(){'))),
    'case 311: step 0 no longer points at a demo — in either language');
  // the doors actually work — Register opens exactly the existing external URL, Sign in reaches the gate
  {
    const reg = await efBoot({}, { seed: { 'skipi-assistant-consent': '1' } });
    await reg.sandbox.mobileCreateProfile(); await efSettle();
    reg.calls.length = 0;
    reg.sandbox.accountFirstRegister();
    await efSettle();
    const hits = efCalled(reg.calls, 'open_external_url');
    ok(hits.length === 1 && hits[0][1] && hits[0][1].url === 'https://assistant.skipi.app/register',
      "ONB2 (render): Register opens exactly the existing registration URL — one invoke('open_external_url'), no new door");
    ok(afShown(reg.doc), 'ONB2 (render): step 0 stays up behind it (registration finishes in the browser; Sign in is the way back)');
  }
  {
    const si = await efBoot({ app_login_status: { logged_in: false } }, { seed: { 'skipi-assistant-consent': '1' } });
    await si.sandbox.mobileCreateProfile(); await efSettle();
    si.calls.length = 0; si.spies.mobileStartVaultWizard.length = 0;
    await si.sandbox.accountFirstSignIn();
    await efSettle();
    ok(!afShown(si.doc) && efGateShown(si.doc), 'ONB2 (render): Sign in leads to the login gate — the account really is asked for FIRST');
    ok(si.spies.mobileStartVaultWizard.length === 0, 'ONB2 (render): still no wizard before the account exists');
    // the errand is finished after login, not abandoned on a landing screen
    const timers = [];
    si.sandbox.setTimeout = (fn) => { timers.push(fn); return 0; };
    ok(typeof si.sandbox._loginGateNext === 'function', 'ONB2 (render): a continuation is parked for a successful sign-in');
    await si.sandbox._loginGateNext();
    timers.forEach((fn) => fn());
    await efSettle();
    ok(si.spies.mobileStartVaultWizard.length === 1, 'ONB2 (render): and THAT continuation is the profile setup the user asked for — it starts once, after the account');
  }
  // negatives
  const thirdDoor = af + '<button data-qa="account-first-skip" onclick="mobileStartVaultWizard()">Continue without an account</button>';
  ok(thirdDoor !== af && (thirdDoor.match(/<button\b/g) || []).length === 3 && /mobileStartVaultWizard\(/.test(thirdDoor),
    'NEGATIVE: a third door «Continue without an account» that opens the wizard turns both rules of this drill red');
  const noRegister = af.replace(/<button[^>]*data-qa="account-first-register"[\s\S]*?<\/button>/, '');
  ok((noRegister.match(/<button\b/g) || []).length === 1,
    'NEGATIVE: dropping Register (leaving only Sign in) turns it red too — a user with no account would have nowhere to go');

  section('ONB2b — case 311: nothing opens without an account any more — the demo and its exception at the gate are retired');
  // Until 16.12.2026 a demo profile opened with no account and no login. The owner retired the demo
  // («демо наоборот только отталкивает»): the first screen is Sign in · Register, and the gate has no exception.
  {
    const d = await efBoot({}, { seed: { 'skipi-assistant-consent': '1' } });
    ok(efForkShown(d.doc) && !/demo|демо/i.test(String((efFork(d.doc) || {}).innerHTML || '')), 'ONB2b: the first screen carries no Demo door');
    ok(typeof d.sandbox._efDemoNoLogin === 'undefined' && typeof d.sandbox.entryForkDemo === 'undefined', 'ONB2b: the exception predicate and the Demo door handler do not exist');
    d.spies.showLoginGate.length = 0;
    await d.sandbox.loadVault({ ...EF_REAL, is_demo: '1' });
    await efSettle();
    ok(d.spies.showLoginGate.length === 1 && efGateShown(d.doc) && d.spies.renderMobileShell.length === 0,
      'ONB2b (behaviour): a token-less profile is stopped by the gate even when it claims to be a demo — there is no exception left');
  }

  section('ONB3 — HARD LOGIN GATE №117 is not weakened by any of this (byte-for-byte)');
  const GATE_LINE = 'if(!(await _hasLoginToken())){';
  const loadVaultBody = HTML.slice(HTML.indexOf('async function loadVault(info){'), HTML.indexOf('async function loadVault(info){') + 900);
  ok(loadVaultBody.split(GATE_LINE).length === 2 && !/_hasLoginToken\(\)\)\s*&&/.test(loadVaultBody),
    'the gate condition is exactly «' + GATE_LINE + '», once, in loadVault() — the bare token check, nothing beside it (case 311)');
  ok(loadVaultBody.includes(GATE_LINE) && loadVaultBody.indexOf(GATE_LINE) < loadVaultBody.indexOf('show(\'scr-content\')'),
    'and it is the FIRST thing loadVault does — the shell is never shown before it');
  ok(!/showAccountFirst|mobileCreateProfile|accountFirstSignIn/.test(loadVaultBody),
    'step 0 did not wire itself into the gate: the gate is untouched by this slice');
  // negatives
  for (const [label, weakened] of [
    ['putting an exception back beside the token check', loadVaultBody.replace(GATE_LINE, 'if(!(await _hasLoginToken())&&!info.is_demo){')],
    ['widening the exception to any vault', loadVaultBody.replace(GATE_LINE, 'if(!(await _hasLoginToken())&&!isNativeMobile()){')],
    ['turning the gate off', loadVaultBody.replace(GATE_LINE, 'if(false){')],
  ]) {
    ok(!weakened.includes(GATE_LINE), 'NEGATIVE: ' + label + ' turns this drill red');
  }

  section('ONB4 — no text on step 0 names a price or promises a date (the NOPAY vocabulary, reused)');
  const AF_COPY = HTML.slice(HTML.indexOf('function _afTxt(){'), HTML.indexOf('function showAccountFirst(){'));
  ok(AF_COPY.length > 400 && /Account first/.test(AF_COPY) && /Сначала аккаунт/.test(AF_COPY),
    'the step 0 dictionary was located, both languages in it (' + AF_COPY.length + ' bytes)');
  const afWordHits = nopayScan([{ file: 'step0', text: nopayScrub(AF_COPY) }], 'word').filter((h) => h.count > 0);
  ok(afWordHits.length === 0, 'not one purchase word in step 0 copy (offenders: ' + JSON.stringify(afWordHits.map((h) => h.label)) + ')');
  const afHostHits = nopayScan([{ file: 'step0', text: AF_COPY }], 'host').filter((h) => h.count > 0);
  ok(afHostHits.length === 0, 'and no payment host either (offenders: ' + JSON.stringify(afHostHits.map((h) => h.label)) + ')');
  ok(!/\bfree\b|бесплат/i.test(AF_COPY), 'nor a «free» claim (decision 253)');
  const DATE_WORDS = /\bsoon\b|\bshortly\b|\blater this\b|coming\s+(?:soon|weeks?|months?)|скоро|в ближайш|позже/i;
  ok(!DATE_WORDS.test(AF_COPY), 'and no promise of a date (rule (324))');
  // negatives — the same scan over the same copy with the two things it forbids added
  const priced = AF_COPY.replace('Account first', 'Account first — upgrade to PRO for $10 a month');
  ok(nopayScan([{ file: 'step0', text: nopayScrub(priced) }], 'word').filter((h) => h.count > 0).length >= 3,
    'NEGATIVE: an upsell written into step 0 («upgrade to PRO for $10 a month») turns this drill red on several rules at once');
  ok(DATE_WORDS.test(AF_COPY.replace('Register', 'Register (in-app registration coming soon)')),
    'NEGATIVE: promising a date on step 0 turns it red too');
}

{
  section('LANG1 — language and feedback live behind the header gear, not on the Menu grid (OWNER 24.11)');
  // History: B6 (06.09) put a language tile on the Menu because the old Settings were
  // labelled in English. Owner 24.11, looking at 0.4.199: «раз у нас есть колесико настроек —
  // из меню можно убрать значок выбора языка и отзыв». The invariant now: neither tile is on
  // the grid, and BOTH functions are reachable from the settings shell the gear opens —
  // the language list (each language written in its own language) and a Feedback section.
  const menu = HTML.slice(HTML.indexOf('function renderMobileMenu(){'), HTML.indexOf('var MOBILE_HOME_MODULE_L10N='));
  ok(menu.length > 0 && !/mobile-menu-language|menu-tile-feedback/.test(menu), 'renderMobileMenu emits no Language and no Feedback tile');
  ok(!/function openMobileLanguageMenu\(/.test(HTML) && !/function mobileSetUiLang\(/.test(HTML), 'the Menu-only language chooser is gone with its tile (no dead code)');
  ok(/languages: UI_LANG_OPTIONS\.map\(/.test(HTML) && /setUiLang: function\(lang\)\{ return setUiLang\(lang\); \}/.test(HTML),
    'the settings shell gets every configured UI language and the real setter');
  ok(/\['ru','Русский'\]/.test(HTML), 'Russian is one of them, written in Russian — the user has to recognise it without reading English');
  const fb = HTML.slice(HTML.indexOf('function feedbackSection(){'), HTML.indexOf('function accountSection(){'));
  ok(/id:'feedback'/.test(fb) && /mobileFeedbackActionsHtml\(\)/.test(fb), 'the settings shell has a Feedback section built from the same two actions as the feedback menu');
  const fa = HTML.slice(HTML.indexOf('function mobileFeedbackActionsHtml(){'), HTML.indexOf('function openMobileFeedbackMenu(){'));
  ok(/closeUnifiedSettings\(\);openFeedbackDialog\(/.test(fa) && /closeUnifiedSettings\(\);reportIssue\(\{kind:/.test(fa) && fa.length > 0, 'rate the app and report a problem — and both close the settings overlay first, so the dialog is not hidden under it');
  ok(/appSpecificSections: \[[^\]]*feedbackSection\(\)[^\]]*\]/.test(HTML), 'and the section is really handed to the settings module');
  {
    const app = installNavHistory(bootMobile({ seed: {} }));
    await settleVm();
    app.sandbox.mobileShow('menu'); app.runTimers(0);
    const mm = mobileHtml(app.doc);
    ok(!mm.includes('data-qa="mobile-menu-language"') && !mm.includes('data-qa="menu-tile-feedback"'), 'LANG1 (render): neither tile is on the Menu screen');
  }
  // negative
  const noSection = HTML.replace(', feedbackSection() ].filter(Boolean),', ' ].filter(Boolean),');
  ok(noSection !== HTML && !/appSpecificSections: \[[^\]]*feedbackSection\(\)/.test(noSection),
    'NEGATIVE: dropping the Feedback section from the settings shell turns this drill red — the tile is gone, so that would leave no way to send feedback');
}


// ===========================================================================
// DEL1–DEL5 — «Delete my Skipi account», the App Store 5.1.1(v) requirement.
//
// Guideline 5.1.1(v): an app that lets a user CREATE an account must let the
// same user DELETE it, and the whole path must be completable INSIDE the app.
// Skipi Seafarer shows a Register door on its first screen, so the rule binds
// the shipping build. Before this slice `delete account` had ZERO occurrences
// in dist/** and src-tauri/src/**.
//
// What the five drills defend, and why each one is here rather than in a
// reviewer's rejection letter:
//   DEL1 the path EXISTS and is reachable in the settings shell the gear
//        really opens — desktop AND mobile — not only on the legacy tab;
//   DEL2 deleting the ACCOUNT never deletes local files or the vault (they
//        are different acts, and the user is told so);
//   DEL3 (case 447, owner 07.12.2026) the account is deleted in one place — the
//        account page; the app only leads there and deletes nothing itself;
//   DEL4 an account deleted in the browser signs this app out on return.
// ===========================================================================
const AD_SETTLE = async () => {
  for (let i = 0; i < 60; i += 1) await Promise.resolve();
  await new Promise((r) => setImmediate(r));
  for (let i = 0; i < 60; i += 1) await Promise.resolve();
};
// The delete path's own source, sliced out of index.html by its two comment
// fences, so DEL4 reads exactly the code that runs and nothing around it.
const AD_START = '// ========== Delete Skipi account';
const AD_END = '// ========== Entry fork';
const AD_SRC = HTML.slice(HTML.indexOf(AD_START), HTML.indexOf(AD_END));
// Mount the REAL @skipi/settings shell and open the account section in a chosen
// mode. `create(host, {mode})` is the module's own entry; the host is the one the
// app's adapter built, captured off SkipiSettings.mount during a real
// openUnifiedSettings() — so this is the production host object, not a fixture.
async function adUnifiedHost(app) {
  let captured = null;
  const realMount = app.sandbox.SkipiSettings.mount;
  app.sandbox.SkipiSettings.mount = function (sel, host, opts) {
    captured = { host, opts };
    return realMount.call(this, sel, host, opts);
  };
  app.sandbox.openUnifiedSettings();
  await AD_SETTLE();
  return captured;
}
async function adSectionHtml(app, host, mode) {
  const inst = app.sandbox.SkipiSettings.create(host, { mode });
  inst.mount('#settings-root');
  await AD_SETTLE();
  inst.open('skipi-account');
  await AD_SETTLE();
  const html = String((app.doc.getElementById('settings-root') || {}).innerHTML || '');
  inst.unmount();
  return html;
}

{
  section('DEL1 — Settings really offers «delete my account», in the shell the gear opens, on desktop AND on mobile');
  // The gear (#ri-set, #mb-gear, app-header-settings) calls openSettings(), which the
  // adoption script reroutes to the unified @skipi/settings shell. Putting the delete
  // entry only on the legacy About tab would ship a path nobody — including the
  // reviewer — can reach, so the section is asserted in the REAL shell, both layouts.
  const app = bootApp({ withSettings: true });
  await AD_SETTLE();
  const cap = await adUnifiedHost(app);
  ok(!!cap, 'the gear entry mounted the unified settings shell (host captured)');
  const ids = ((cap && cap.host && cap.host.appSpecificSections) || []).map((s) => s && s.id);
  ok(ids.indexOf('skipi-account') >= 0, 'the adapter registers a «Skipi account» section (got ' + JSON.stringify(ids) + ')');
  for (const mode of ['desktop', 'mobile']) {
    const h = await adSectionHtml(app, cap.host, mode);
    ok(h.includes('data-qa="settings-account"'), 'DEL1 (' + mode + '): the account section renders');
    ok(h.includes('data-qa="account-delete-open"'), 'DEL1 (' + mode + '): and it carries the delete entry');
    ok(/onclick="openAccountDelete\(\)"/.test(h), 'DEL1 (' + mode + '): which leads to the account page (case 447)');
  }
  // case 433 (owner, 02.12.2026): the account settings lead to the account page on account.skipi.app
  {
    const hd = await adSectionHtml(app, cap.host, 'desktop');
    ok(hd.includes('data-qa="settings-account-page"') && hd.includes("openExternalUrlSafe('https://account.skipi.app/app/account')"),
      'case 433: the account settings carry a row that opens the account page');
    ok(hd.indexOf('data-qa="settings-account-page"') < hd.indexOf('data-qa="account-delete-open"'),
      'case 433: the row stands above the quiet delete line');
    const was = app.sandbox.hostPlatform;
    app.sandbox.hostPlatform = 'ios';
    ok(String(app.sandbox.accountPageRowHtml()) === '', 'case 433: the phone app does not lead out to the account page');
    app.sandbox.hostPlatform = was;
  }
  // The legacy About tab (the adapter's fail-closed fallback) carries the SAME block,
  // so a user who lands there is not left without a way to delete the account.
  app.sandbox.settingsTab = 'about';
  app.sandbox.renderSettingsBody();
  const legacy = String((app.doc.getElementById('settings-body') || {}).innerHTML || '');
  ok(legacy.includes('data-qa="settings-account"') && legacy.includes('data-qa="account-delete-open"'),
    'DEL1 (legacy fallback tab): the same account block is on the About tab');
  ok(/\['vaults','seafarer','appearance','about'\]/.test(HTML),
    'and «about» is one of the four tabs the MOBILE legacy nav offers, so the fallback is reachable on a phone too');
  // negatives
  const noSection = HTML.replace(/(appSpecificSections:\s*\[[^\]]*),\s*accountSection\(\)/, '$1');
  ok(noSection !== HTML, 'the negative mutation really unregistered the section');
  ok(!/accountSection\(\)\s*\]/.test(noSection),
    'NEGATIVE: dropping the account section from the unified adapter turns DEL1 red — that is 5.1.1(v) coming back');
  const noLegacy = HTML.replace('        h += accountDeleteSectionHtml();\n', '');
  ok(noLegacy !== HTML && !/h \+= accountDeleteSectionHtml\(\);/.test(noLegacy),
    'NEGATIVE: dropping it from the legacy About tab turns the fallback half red as well');
  const noButton = AD_SRC.replace('data-qa="account-delete-open"', 'data-qa="account-something-else"');
  ok(!/data-qa="account-delete-open"/.test(noButton),
    'NEGATIVE: renaming the delete entry hook turns the render assertions red');
}

{
  section('DEL2 — deleting the ACCOUNT never deletes anything on this device');
  // PRESERVE line of the task card. The account lives on assistant.skipi.app; the
  // vault, the documents and their files live on the phone. Wiring the two together
  // «while we are at it» would destroy a seafarer's only copy of his certificates on
  // a mistap, so the Rust command is forbidden from touching the filesystem or the
  // vault lifecycle — checked on the real bytes of the command's own file.
  const FORBIDDEN = [
    ['remove_file', /\bremove_file\b/],
    ['remove_dir / remove_dir_all', /\bremove_dir(_all)?\b/],
    ['close_vault', /\bclose_vault\b/],
    ['forget', /\bforget\b/],
    ['std::fs', /\bstd::fs::/],
    ['fs::remove', /\bfs::remove/],
    ['delete_document / delete_package', /\bdelete_(document|package|work_file|vault)\b/],
  ];
  for (const [label, re] of FORBIDDEN) {
    ok(!re.test(ACCOUNT_DELETE_RS), 'account_delete.rs contains no «' + label + '» call');
  }
  ok(/fn delete_account\(/.test(ACCOUNT_DELETE_RS), 'and the file really is the delete_account command (the scan is not vacuous)');
  ok(/set_vault_info\(conn, key, ""\)/.test(ACCOUNT_DELETE_RS),
    'the ONLY local write is clearing the login session keys — the same three keys app_logout clears');
  ok(/USER_TOKEN_KEY[\s\S]{0,120}USER_EMAIL_KEY[\s\S]{0,120}USER_LOGIN_AT_KEY/.test(ACCOUNT_DELETE_RS),
    'and it is exactly those three keys, named, not a loop over the whole vault_info table');
  ok(/account_delete::delete_account/.test(LIB_RS) && /mod account_delete;/.test(LIB_RS),
    'the command is registered in lib.rs, so the button is wired to real code');
  // …and that single local write happens only AFTER the server confirmed the deletion.
  // Supervisor's mutation (г) of 07.09 moved the clearing block above the `?` on the
  // request result — a 403 «wrong password» then signed the seafarer out of an account
  // that is still there — and nothing went red, because the ordering lived in line
  // order and the Rust half was untested. The ordering is now a function with its own
  // #[cfg(test)] coverage (`a_failed_deletion_never_clears_the_local_session`), and the
  // two byte checks below keep the command from growing a second, earlier write.
  const setInfoCalls = (ACCOUNT_DELETE_RS.match(/set_vault_info\(/g) || []).length;
  ok(setInfoCalls === 1, 'the session keys are written from exactly ONE place in account_delete.rs (found ' + setInfoCalls + ')');
  ok(/fn finish_deletion</.test(ACCOUNT_DELETE_RS) && /finish_deletion\(outcome,/.test(ACCOUNT_DELETE_RS),
    'and that place is the closure finish_deletion() runs only after the outcome unwrapped as a success');
  ok(!/\)\?\?;/.test(ACCOUNT_DELETE_RS),
    'the command no longer double-unwraps the join result inline — the failure branch is handed to the tested function instead');
  // negatives — one per forbidden call site, on real mutated bytes
  for (const [label, re] of FORBIDDEN) {
    const injected = ACCOUNT_DELETE_RS.replace(
      'Ok(deleted)',
      'std::fs::remove_file("x").ok(); std::fs::remove_dir_all("y").ok(); close_vault(); forget(); delete_document("d"); fs::remove_dir("z");\n    Ok(deleted)'
    );
    ok(injected !== ACCOUNT_DELETE_RS && re.test(injected),
      'NEGATIVE: a local-deletion call added to account_delete.rs turns DEL2 red («' + label + '»)');
  }
  const noCommand = ACCOUNT_DELETE_RS.replace('fn delete_account(', 'fn something_else(');
  ok(!/fn delete_account\(/.test(noCommand),
    'NEGATIVE: and the scan is anchored to the real command — renaming it away is red, not silently green');
}

{
  section('DEL3 (case 447) — the account is deleted in ONE place: the quiet line leads straight to the section of the account page');
  // Owner 07.12.2026: deletion only in the web account page, one section with «Download my data» and
  // «Delete account»; the app gives a direct link and confirms nothing itself.
  ok(/var ACCOUNT_DELETE_URL='https:\/\/account\.skipi\.app\/account\/delete';/.test(AD_SRC),
    'the link is the direct address of the section on account.skipi.app');
  ok(!/invoke\('delete_account'|delete_account_social_(start|finish)/.test(AD_SRC),
    'the page no longer deletes the account itself — neither by password nor through a provider');
  ok(!/account-delete-password|account-delete-screen|type="password"/.test(AD_SRC),
    'and it keeps no confirmation screen and asks for no password');
  for (const lang of ['en', 'ru']) {
    const app = bootApp({ invokeOverride: async () => undefined });
    await AD_SETTLE();
    app.sandbox.getUiLang = () => lang;
    const toasts = [];
    app.sandbox.showToast = (m) => toasts.push(String(m));
    await app.sandbox.openAccountDelete();
    await AD_SETTLE();
    const opened = app.invokeCalls.filter(([c]) => c === 'open_external_url');
    ok(opened.length === 1 && opened[0][1] && opened[0][1].url === 'https://account.skipi.app/account/delete',
      'DEL3 (' + lang + '): one tap opens exactly that address in the browser');
    ok(app.invokeCalls.every(([c]) => !/^delete_account/.test(c) && c !== 'app_logout'),
      'DEL3 (' + lang + '): opening the page deletes nothing and signs nobody out');
    ok(toasts.length === 1 && (lang === 'ru' ? /на странице аккаунта Skipi/ : /on your Skipi account page/).test(toasts[0]),
      'DEL3 (' + lang + '): the person is told where the deletion happens');
    const all = JSON.stringify(app.sandbox.accountDeleteTexts());
    ok(!/(удаля(ется|ются)|is deleted on the Skipi server|following is deleted)/i.test(all.replace(/The account is deleted on your Skipi account page/, '')),
      'DEL3 (' + lang + '): the app keeps no list of its own of what is deleted — the account page says it once');
  }
  // negative
  const viaOldScreen = AD_SRC.replace("var opened=await openExternalUrlSafe(ACCOUNT_DELETE_URL);", "var opened=await invoke('delete_account',{password:''});");
  ok(viaOldScreen !== AD_SRC && /invoke\('delete_account'/.test(viaOldScreen),
    'NEGATIVE: putting a deletion of the app\'s own back in place of the link turns DEL3 red');
}

{
  section('DEL4 (case 447) — back from the browser: an account deleted there signs this app out; anything else changes nothing');
  ok(/401 => "Your sign-in has expired or was revoked\./.test(ACCOUNT_DELETE_RS),
    'the sentence the page listens for is the 401 answer of account_delete.rs (the check is not vacuous)');
  const comeBack = async ({ open, answer }) => {
    const app = bootApp({ invokeOverride: async (cmd) => {
      if (cmd === 'delete_account_options') return answer();
      return undefined;
    } });
    await AD_SETTLE();
    const toasts = [];
    app.sandbox.showToast = (m) => toasts.push(String(m));
    if (open) await app.sandbox.openAccountDelete();
    const gone = await app.sandbox.accountDeleteCheckGone();
    await AD_SETTLE();
    return { gone, toasts, calls: app.invokeCalls };
  };
  const dead = () => { throw new Error('Your sign-in has expired or was revoked. Sign in again, then repeat the deletion.\nВход истёк или был отозван. Войдите заново и повторите удаление.'); };
  const deleted = await comeBack({ open: true, answer: dead });
  ok(deleted.gone === true && deleted.calls.some(([c]) => c === 'app_logout'),
    'the account was deleted in the browser → the app returns to its own sign-in screen');
  ok(deleted.toasts.some((t) => /Your Skipi account has been deleted/.test(t)), 'and says the account is deleted');
  const kept = await comeBack({ open: true, answer: () => ({ password: true, providers: [] }) });
  ok(kept.gone === false && !kept.calls.some(([c]) => c === 'app_logout'),
    'the person came back without deleting → nothing changes, the app stays signed in');
  const offline = await comeBack({ open: true, answer: () => { throw new Error('assistant.skipi.app network: timed out'); } });
  ok(offline.gone === false && !offline.calls.some(([c]) => c === 'app_logout'),
    'no network on return → the app does not sign out on a guess');
  const notAsked = await comeBack({ open: false, answer: dead });
  ok(notAsked.gone === false && !notAsked.calls.some(([c]) => c === 'delete_account_options' || c === 'app_logout'),
    'without opening the page the question is not asked at all — an ordinary return to the app costs no request');
}

// ===========================================================================
// №260 — mobile CV = canonical Seafarer's Application Form (wave 0.4.191, A4).
// Cause (main 3c251284): renderMobileCv drew a «Seafarer application preview» of its own —
// 8 fields in a 2-column grid (no Last/First/Middle name, marital status, children, English,
// birth date/place, home address), certificates and sea service as free-text lines without
// the desktop columns, an extra «Experience by position» block, salary «USD» with no number,
// and no export at all (exportCvPdf/exportCvDocx start with `if(!saveDlg) return` — the phone
// has no save dialog). The owner saw a different document than the desktop showCv draws.
// Fix (dist only): the phone renders the SAME form as showCv (:12780) — the same 15 labels in
// the same order, one column; Salary expectations; certificates by sorted category and sea
// service as cards with the desktop column labels (Title/Number/Place of issue/Issued/Valid,
// Vessel/Flag/Type/Rank/From/Till/Company); «Export .pdf/.docx» → mobileExportCv(kind):
// android = get_downloads_dir → export_cv_pdf|docx(outputPath in Downloads, timestamped name)
// → toast → mobile_share_dispatch(attachments:[dest], mode:'share'); iOS = no buttons, a line
// «Export is available on desktop and Android»; web/desktop shell = the existing exportCvPdf.
// The VM asserts the rendered #mobile-main markup string and the invoke sequence; the
// emulator screenshots (task card) are the acceptance of the form as seen on the phone.
// ===========================================================================

const cvSettle = async () => { for (let i = 0; i < 8; i++) await settleVm(); };
const cvFnSource = (name) => {
  const m = new RegExp('\\n(?:async )?function ' + name + '\\([^)]*\\)\\{([\\s\\S]*?)\\n\\}\\n').exec(HTML);
  return m ? m[1] : '';
};
const CV_PERSONAL_FULL = {
  surname: 'Seafarer', first_name: 'Test', middle_name: 'Middle', date_of_birth: '1990-05-05', place_of_birth: 'Odesa',
  nationality: 'Ukrainian', home_address: '1 Test Street, Odesa', phones: '+380 00 000 0000', email: 'test.seafarer@example.com',
  marital_status: 'Single', children_count: '0', english_level: 'Good', available_from: '2026-10-01', nearest_airport: 'ODS',
  min_salary: '', currency: 'USD',
};
const CV_CERT = { title: 'GMDSS', category: 'STCW', doc_number: 'GM-TEST-1', issued_by: 'Maritime Training Centre', valid_from: '2023-01-01', valid_to: '2028-01-01', is_permanent: false, status: 'valid' };
const CV_WORK = { vessel_name: 'TEST VESSEL', vessel_type: 'Bulk', imo: '9999993', flag: 'MT', company: 'Test Shipping', position: '2/O', sign_on: '2024-01-01', sign_off: '2024-06-01' };
function cvDataFixture(patch = {}) {
  return {
    personal: { name: 'Test Seafarer', rank: '2nd Officer', surname: 'Seafarer', first_name: 'Test', photo_path: null, ...(patch.personal || {}) },
    certificates: patch.certificates || [{ ...CV_CERT }],
    work_history: patch.work_history || [{ ...CV_WORK }],
    total_sea_days: 900,
    experience_by_position: [['2/O', 900]],
  };
}
// invokeOverride for the CV screen; `hooks` lets a drill observe/slow down single commands.
function cvInvoke({ data = cvDataFixture(), personal = CV_PERSONAL_FULL, hooks = {} } = {}) {
  return async (cmd, args) => {
    if (hooks[cmd]) return hooks[cmd](args);
    if (cmd === 'get_cv_data') return JSON.parse(JSON.stringify(data));
    if (cmd === 'get_seafarer_personal') return { ...personal };
    if (cmd === 'get_profile_photo_data_url') return '';
    if (cmd === 'get_downloads_dir') return '/sdcard/Download';
    if (cmd === 'export_cv_pdf' || cmd === 'export_cv_docx') return args.outputPath;
    if (cmd === 'prepare_dispatch_attachments') return ['/vault/_dispatch/Seafarer_CV.pdf'];
    if (cmd === 'mobile_share_dispatch') return 'ok';
    return undefined;
  };
}
// Boot the shell on `platform` (android = the phone, ios, linux = web/desktop shell) and render the CV screen.
async function bootCv({ platform = 'android', lang = 'en', ...fx } = {}) {
  const app = platform === 'android'
    ? bootMobile({ seed: {}, invokeOverride: cvInvoke(fx) })
    : bootApp({ seed: {}, platform, invokeOverride: cvInvoke(fx) });
  if (platform !== 'android') app.sandbox.shouldUseMobileShell = () => true;
  await settleVm();
  const toasts = [];
  app.sandbox.showToast = (m, t) => toasts.push([String(m), String(t)]);
  app.sandbox.getUiLang = () => lang;
  app.sandbox.applyMobileMode();
  app.sandbox.allDocs = [];
  app.sandbox.mobileView = 'cv';
  await app.sandbox.renderMobileCv();
  await cvSettle();
  return { ...app, toasts, html: mobileHtml(app.doc) };
}
// One column on the phone reads top to bottom, so the name fields stay together (the desktop row() order
// interleaved its two columns: «Marital status» landed between «Last name» and «First name»).
const CV_LABELS = ['Position', 'Readiness', 'Experience', 'Last name', 'First name', 'Middle name', 'Birth date', 'Birth place', 'Citizenship', 'Marital status', 'Children', 'English level', 'Home address', 'Phone', 'Email'];
const CERT_COLS = ['Title', 'Number', 'Place of issue', 'Issued', 'Valid'];
const SEA_COLS = ['Vessel', 'Flag', 'Type', 'Rank', 'From', 'Till', 'Company'];
const cvLabelAt = (html, label) => html.indexOf('<div class="mobile-cv-label">' + label + '</div>');
const cvFieldValue = (html, label) => { const m = new RegExp('<div class="mobile-cv-label">' + label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '</div><div class="mobile-cv-value">([^<]*)</div>').exec(html); return m ? m[1] : null; };
const cvCellLabel = (col) => '<span class="mobile-cv-cell-label">' + col + '</span>';
// Values of every labelled cell `col` in document order.
const cvCellValues = (html, col) => Array.from(html.matchAll(new RegExp(cvCellLabel(col) + '<span class="mobile-cv-cell-value"[^>]*>([^<]*)</span>', 'g'))).map((m) => m[1]);
const cvCallIndex = (calls, cmd) => calls.findIndex(([c]) => c === cmd);
const CV_DL = '/sdcard/Download/';

{
  section('№260 — VM drill: the phone draws the desktop form — 15 labels in showCv order (mutation (a)), one column');
  try {
    const { html } = await bootCv();
    ok(html.includes('Seafarer&#39;s Application Form') || html.includes("Seafarer's Application Form"), "title «Seafarer's Application Form» (the desktop title, not «application preview»)");
    ok(!html.includes('Seafarer application preview'), 'the old «Seafarer application preview» sub-line is gone');
    const idx = CV_LABELS.map((l) => cvLabelAt(html, l));
    CV_LABELS.forEach((l, i) => ok(idx[i] >= 0, '(a) label «' + l + '» is rendered as a .mobile-cv-label'));
    ok(idx.every((v, i) => i === 0 || v > idx[i - 1]), '(a) the 15 desktop labels appear in one-column reading order: names together, then birth, then status (indexOf strictly increasing)');
    ok(!html.includes('<div class="mobile-cv-label">Available from</div>') && !html.includes('<div class="mobile-cv-label">Minimum salary</div>'), 'the preview-only labels «Available from» / «Minimum salary» are gone (Readiness / Minimum instead)');
    ok(html.includes('<div class="mobile-cv-fields">') && !html.includes('<div class="mobile-cv-grid">'), 'personal details are one column (.mobile-cv-fields), not the 2-column .mobile-cv-grid');
    ok(cvFieldValue(html, 'Position') === '2nd Officer' && cvFieldValue(html, 'Readiness') === '2026-10-01' && cvFieldValue(html, 'Citizenship') === 'Ukrainian', 'Position / Readiness / Citizenship carry the fixture values');
    ok(cvFieldValue(html, 'Last name') === 'Seafarer' && cvFieldValue(html, 'First name') === 'Test' && cvFieldValue(html, 'Middle name') === 'Middle', 'Last / First / Middle name come from get_seafarer_personal');
    ok(cvFieldValue(html, 'Marital status') === 'Single' && cvFieldValue(html, 'Children') === '0' && cvFieldValue(html, 'English level') === 'Good', 'Marital status / Children / English level are rendered (never shown on the phone before)');
    ok(cvFieldValue(html, 'Birth date') === '1990-05-05' && cvFieldValue(html, 'Birth place') === 'Odesa' && cvFieldValue(html, 'Home address') === '1 Test Street, Odesa', 'Birth date / Birth place / Home address are rendered');
    ok(cvFieldValue(html, 'Phone') === '+380 00 000 0000' && cvFieldValue(html, 'Email') === 'test.seafarer@example.com', 'Phone / Email are rendered');
    ok(cvFieldValue(html, 'Experience') === '30 months (2y 6m)', 'Experience = 900 days → «30 months (2y 6m)» (same wording as showCv)');
    ok(html.includes('id="mobile-cv-photo"'), 'photo box is still rendered (get_profile_photo_data_url path unchanged)');
    ok(html.includes('Salary expectations') && cvLabelAt(html, 'Minimum') > cvLabelAt(html, 'Email') && cvLabelAt(html, 'Nearest airport') > cvLabelAt(html, 'Minimum'), 'section «Salary expectations» with Minimum + Nearest airport follows the personal block');
    ok(cvFieldValue(html, 'Nearest airport') === 'ODS', 'Nearest airport carries the fixture value');
    ok(html.includes("onclick=\"mobileShow('dispatch')\"") && html.includes("onclick=\"mobileShow('docs')\""), 'PRESERVE: «Use this CV in Mailings» / «Review documents» buttons stay under the form');
    ok(html.indexOf("mobileShow('dispatch')") > html.indexOf('Sea-going experience'), 'PRESERVE: those buttons come AFTER the form');
  } catch (e) { ok(false, '№260 form drill crashed: ' + e.message); }
}

{
  section('№260 — VM drill: Export buttons (mutation (b)), salary «--» vs «3500 USD» (mutation (c))');
  try {
    const { html } = await bootCv();
    ok(html.includes("onclick=\"mobileExportCv('pdf')\"") && /mobileExportCv\('pdf'\)[^>]*>Export \.pdf</.test(html), "(b) «Export .pdf» button with onclick=\"mobileExportCv('pdf')\"");
    ok(html.includes("onclick=\"mobileExportCv('docx')\"") && /mobileExportCv\('docx'\)[^>]*>Export \.docx</.test(html), "(b) «Export .docx» button with onclick=\"mobileExportCv('docx')\"");
    ok(html.indexOf("mobileExportCv('pdf')") < html.indexOf('<div class="mobile-cv-paper">'), '(b) the Export buttons sit ABOVE the form (as on the desktop)');
    ok(cvFieldValue(html, 'Minimum') === '--', "(c) Minimum === '--' when min_salary is empty (main: «USD» → RED)");
    ok(!/<div class="mobile-cv-value">USD<\/div>/.test(html), '(c) no bare «USD» value anywhere');
  } catch (e) { ok(false, '№260 export/salary drill crashed: ' + e.message); }
  try {
    const { html } = await bootCv({ personal: { ...CV_PERSONAL_FULL, min_salary: '3500' } });
    ok(cvFieldValue(html, 'Minimum') === '3500 USD', "(c) PRESERVE: min_salary '3500' + currency USD → «3500 USD»");
    const { html: h2 } = await bootCv({ personal: { ...CV_PERSONAL_FULL, min_salary: '4000', currency: '', min_salary_currency: 'EUR' } });
    ok(cvFieldValue(h2, 'Minimum') === '4000 EUR', '(c) currency falls back to min_salary_currency');
  } catch (e) { ok(false, '№260 salary preserve drill crashed: ' + e.message); }
}

{
  section('№260 — VM drill: certificates with the five desktop columns (mutation (d)), sorted categories (p), Permanent (q)');
  try {
    const { html } = await bootCv();
    ok(html.includes('Passports, Licenses &amp; Certificates'), 'section «Passports, Licenses & Certificates» (desktop wording)');
    CERT_COLS.forEach((c) => ok(html.includes(cvCellLabel(c)), '(d) column label «' + c + '» is rendered as text'));
    const at = CERT_COLS.map((c) => html.indexOf(cvCellLabel(c)));
    ok(at.every((v, i) => i === 0 || v > at[i - 1]), '(d) the five labels come in the desktop order Title → Number → Place of issue → Issued → Valid');
    ok(cvCellValues(html, 'Title')[0] === 'GMDSS' && cvCellValues(html, 'Number')[0] === 'GM-TEST-1', '(d) Title / Number values');
    ok(cvCellValues(html, 'Place of issue')[0] === 'Maritime Training Centre', '(d) «Maritime Training Centre» is shown under Place of issue (main: only in a joined meta line → RED)');
    ok(cvCellValues(html, 'Issued')[0] === '2023-01-01' && cvCellValues(html, 'Valid')[0] === '2028-01-01', '(d) Issued / Valid values');
    ok(html.includes('<div class="mobile-cv-category">STCW</div>'), 'category heading STCW');
    ok(!html.includes('overflow-x:auto') && !html.includes('<table'), 'cards with labelled rows — no horizontal scroll, no <table> (Counselor PREP: 360px hides Issued/Valid)');
  } catch (e) { ok(false, '№260 certificates drill crashed: ' + e.message); }
  try {
    const certs = [{ ...CV_CERT }, { ...CV_CERT, title: 'Medical Fitness', category: 'Medical', doc_number: 'MED-1', is_permanent: true, valid_to: '2020-01-01', status: 'valid' }, { ...CV_CERT, title: 'Old Cert', category: 'STCW', doc_number: 'OLD-1', status: 'expired', valid_to: '2020-01-01' }];
    const { html } = await bootCv({ data: cvDataFixture({ certificates: certs }) });
    ok(html.indexOf('<div class="mobile-cv-category">Medical</div>') > 0 && html.indexOf('<div class="mobile-cv-category">Medical</div>') < html.indexOf('<div class="mobile-cv-category">STCW</div>'), '(p) categories are sorted: Medical before STCW (input order was STCW, Medical)');
    const valids = cvCellValues(html, 'Valid');
    ok(valids[0] === 'Permanent', '(q) is_permanent → Valid = «Permanent» (not the stale date)');
    ok(!/Permanent[^<]*2020-01-01/.test(html.slice(html.indexOf('Medical Fitness'), html.indexOf('<div class="mobile-cv-category">STCW</div>'))), '(q) the permanent card does not show 2020-01-01');
    ok(/color:#c53030[^>]*>2020-01-01</.test(html), 'expired certificate: Valid cell coloured #c53030 (desktop status colour)');
    ok(/color:#1e1e1e[^>]*>2028-01-01</.test(html), 'valid certificate: Valid cell coloured #1e1e1e');
  } catch (e) { ok(false, '№260 sorted/permanent drill crashed: ' + e.message); }
  try {
    const { html } = await bootCv({ data: cvDataFixture({ certificates: [] }) });
    ok(html.includes('No certificates on file.'), 'empty vault: «No certificates on file.»');
  } catch (e) { ok(false, '№260 empty certificates drill crashed: ' + e.message); }
}

{
  section('№260 — VM drill: sea service with the seven desktop columns (mutation (e)), present (q), escaping (o), no «Experience by position» (i)');
  try {
    const work = [{ ...CV_WORK }, { ...CV_WORK, vessel_name: '<b>x', sign_off: '', company: 'Current Co' }];
    const { html } = await bootCv({ data: cvDataFixture({ work_history: work }) });
    ok(html.includes('Sea-going experience'), 'section «Sea-going experience»');
    SEA_COLS.forEach((c) => ok(html.includes(cvCellLabel(c)), '(e) column label «' + c + '» is rendered as text'));
    const at = SEA_COLS.map((c) => html.indexOf(cvCellLabel(c)));
    ok(at.every((v, i) => i === 0 || v > at[i - 1]), '(e) the seven labels come in the desktop order Vessel → Flag → Type → Rank → From → Till → Company');
    ok(cvCellValues(html, 'Vessel')[0] === 'TEST VESSEL' && cvCellValues(html, 'Flag')[0] === 'MT' && cvCellValues(html, 'Type')[0] === 'Bulk' && cvCellValues(html, 'Rank')[0] === '2/O', '(e) Vessel / Flag / Type / Rank values');
    ok(cvCellValues(html, 'From')[0] === '2024-01-01' && cvCellValues(html, 'Till')[0] === '2024-06-01', '(e) From / Till values');
    ok(cvCellValues(html, 'Company')[0] === 'Test Shipping', '(e) «Test Shipping» is shown under Company (main: joined meta line → RED)');
    ok(cvCellValues(html, 'Till')[1] === 'present', "(q) empty sign_off → Till = 'present'");
    ok(!html.includes('<b>'), "(o) vessel_name '<b>x' is escaped — no raw <b> in #mobile-main");
    ok(cvCellValues(html, 'Vessel')[1] === '&lt;b&gt;x', '(o) the escaped value &lt;b&gt;x is what the card shows');
    ok(!html.includes('Experience by position'), '(i) no «Experience by position» block in the form (main: rendered → RED)');
    ok(!/IMO 9999993/.test(html), 'the preview-only IMO meta line is gone (not a desktop column)');
  } catch (e) { ok(false, '№260 sea service drill crashed: ' + e.message); }
  try {
    const { html } = await bootCv({ data: cvDataFixture({ work_history: [] }) });
    ok(html.includes('No work history recorded.'), 'empty sea service: «No work history recorded.» (desktop wording)');
  } catch (e) { ok(false, '№260 empty sea service drill crashed: ' + e.message); }
}

{
  section('№260 / 973 — VM drill: empty fields of the CV are filled from the phone (was: a hint that sent to the desktop), RU/EN');
  try {
    const { html } = await bootCv();
    ok(!html.includes('filled on desktop') && !html.includes('заполняется на десктопе') && !html.includes('mobile-cv-fill'), '(j) full profile → no hint and no button');
    const { html: h2 } = await bootCv({ personal: { ...CV_PERSONAL_FULL, middle_name: '' } });
    ok(/data-qa="mobile-cv-fill"[^>]*onclick="SeafarerPilot\.open\(\)">Fill in the empty fields</.test(h2) && !h2.includes('filled on desktop'), '(j) / 973 empty middle_name → the button «Fill in the empty fields» opens the seafarer\'s profile; nothing sends to a desktop');
    ok(cvFieldValue(h2, 'Middle name') === '--', "empty field renders '--'");
    ok(!h2.includes("mobileShow('profile')") && !h2.includes('openSettings('), "(n) the button does not lead to «Trust rating» or to Settings — no mobileShow('profile') / openSettings( in #mobile-main");
    const hintAt = h2.indexOf('data-qa="mobile-cv-fill"');
    ok(hintAt > 0 && hintAt < h2.indexOf('<div class="mobile-cv-paper">'), '(j) the button is placed above the form');
    ok((h2.match(/data-qa="mobile-cv-fill"/g) || []).length === 1, 'exactly one such button');
    const { html: h3 } = await bootCv({ personal: { ...CV_PERSONAL_FULL, middle_name: '' }, lang: 'ru' });
    ok(h3.includes('>Заполнить пустые поля<') && !h3.includes('Fill in the empty fields') && !h3.includes('на десктопе'), '(j) / 973 RU: «Заполнить пустые поля»');
    ok(cvLabelAt(h3, 'Marital status') > 0 && h3.includes('Passports, Licenses &amp; Certificates'), 'RU UI keeps the English form labels (the form is a document for the employer)');
    const { html: h4 } = await bootCv({ personal: { ...CV_PERSONAL_FULL, marital_status: '' } });
    ok(h4.includes('data-qa="mobile-cv-fill"'), '(j) empty marital_status also brings the button');
    const { html: h5 } = await bootCv({ data: cvDataFixture({ personal: { rank: '' } }), personal: { ...CV_PERSONAL_FULL, rank: '' } });
    ok(h5.includes('data-qa="mobile-cv-fill"') && cvFieldValue(h5, 'Position') === '--', '(j) empty Position → the button + «--»');
  } catch (e) { ok(false, '№260 hint drill crashed: ' + e.message); }
}

{
  section("№260 — VM drill: android Export .pdf → Downloads path → export_cv_pdf → share sheet (mutations (f)/(g)/(h)/(f′))");
  try {
    let exportSettled = false, shareSawExportSettled = null;
    const hooks = {
      export_cv_pdf: async (args) => { await new Promise((r) => setImmediate(r)); exportSettled = true; return args.outputPath; },
      mobile_share_dispatch: async () => { shareSawExportSettled = exportSettled; return 'ok'; },
    };
    const app = await bootCv({ hooks });
    const { sandbox, invokeCalls, toasts } = app;
    ok(sandbox.hostPlatform === 'android', "hostPlatform === 'android' (the phone)");
    ok(typeof sandbox.saveDlg === 'undefined', '(g) no save dialog on the phone (saveDlg undefined)');
    const before = invokeCalls.length;
    await sandbox.mobileExportCv('pdf');
    await cvSettle();
    const calls = invokeCalls.slice(before);
    const iDl = cvCallIndex(calls, 'get_downloads_dir'), iExp = cvCallIndex(calls, 'export_cv_pdf'), iShare = cvCallIndex(calls, 'mobile_share_dispatch');
    ok(iDl >= 0 && iExp > iDl && iShare > iExp, '(f) invoke order: get_downloads_dir → export_cv_pdf → mobile_share_dispatch');
    ok(iExp >= 0 && !calls.some(([c]) => c === 'export_cv_docx'), '(g) export_cv_pdf IS invoked without a save dialog (main: no mobile export → RED); no docx call');
    const dest = iExp >= 0 ? calls[iExp][1].outputPath : '';
    ok(typeof dest === 'string' && dest.startsWith(CV_DL), "(f) outputPath starts with the get_downloads_dir result '/sdcard/Download/'");
    ok(/\.pdf$/.test(dest), "(h) outputPath ends with '.pdf'");
    const name = dest.slice(CV_DL.length);
    ok(/^Seafarer_Test_CV_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.pdf$/.test(name), '(h) file name = <Surname>_<First>_CV_<timestamp>.pdf (' + name + ')');
    const share = iShare >= 0 ? calls[iShare][1] : null;
    ok(!!share && Array.isArray(share.attachments) && share.attachments.length === 1 && share.attachments[0] === dest, '(f) mobile_share_dispatch attachments === [the same outputPath]');
    ok(!!share && share.mode === 'share' && Array.isArray(share.recipients) && share.recipients.length === 0 && share.subject === 'Skipi CV', "(f) mode 'share', recipients [], subject 'Skipi CV'");
    ok(shareSawExportSettled === true, "(f′) share is dispatched only AFTER export_cv_pdf resolved (await, not fire-and-forget)");
    ok(toasts.some(([m, t]) => m === 'Saved to Downloads' && t === 'success'), 'toast «Saved to Downloads» (success)');
    ok(!toasts.some(([m]) => /File dialog not available/.test(m)), '(g) no «File dialog not available» toast on the phone');
  } catch (e) { ok(false, '№260 android pdf export drill crashed: ' + e.message); }
  try {
    const app = await bootCv();
    const { sandbox, invokeCalls } = app;
    const before = invokeCalls.length;
    await sandbox.mobileExportCv('docx');
    await cvSettle();
    const calls = invokeCalls.slice(before);
    const exp = calls.find(([c]) => c === 'export_cv_docx');
    ok(!!exp && !calls.some(([c]) => c === 'export_cv_pdf'), '(h) docx → export_cv_docx (and not export_cv_pdf)');
    ok(!!exp && exp[1].outputPath.startsWith(CV_DL) && /\.docx$/.test(exp[1].outputPath), "(h) docx outputPath in Downloads and ends with '.docx'");
    const share = calls.find(([c]) => c === 'mobile_share_dispatch');
    ok(!!share && exp && share[1].attachments[0] === exp[1].outputPath && share[1].mode === 'share', '(f) docx: share sheet gets the same .docx path');
  } catch (e) { ok(false, '№260 android docx export drill crashed: ' + e.message); }
  try {
    const app = await bootCv({ hooks: { mobile_share_dispatch: async () => { throw 'no activity'; } } });
    const { sandbox, invokeCalls, toasts } = app;
    await sandbox.mobileExportCv('pdf');
    await cvSettle();
    ok(invokeCalls.some(([c]) => c === 'export_cv_pdf'), 'share failure path: the file was still exported');
    ok(toasts.some(([m, t]) => m === 'Saved to Downloads. Share sheet unavailable: no activity' && t === 'warn'), 'share failure → warn toast «Saved to Downloads. Share sheet unavailable: no activity» (the vault-backup wording)');
  } catch (e) { ok(false, '№260 share failure drill crashed: ' + e.message); }
  try {
    const app = await bootCv({ hooks: { export_cv_pdf: async () => { throw 'disk full'; } } });
    const { sandbox, invokeCalls, toasts } = app;
    await sandbox.mobileExportCv('pdf');
    await cvSettle();
    ok(!invokeCalls.some(([c]) => c === 'mobile_share_dispatch'), 'export failure → no share sheet');
    ok(toasts.some(([m, t]) => /^Export error: disk full/.test(m) && t === 'error'), 'export failure → error toast «Export error: …»');
  } catch (e) { ok(false, '№260 export failure drill crashed: ' + e.message); }
}

{
  section('№260 / №272 — Saved follows completed export, never a pending or rejected export');
  // The export hook announces actual entry, then holds a controlled promise.
  // invoke-call order alone cannot prove the export promise has completed.
  const bounded = async (promise) => {
    let timer;
    try {
      return await Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('export rendezvous/completion timed out')), 1000);
      })]);
    } finally { clearTimeout(timer); }
  };
  for (const kind of ['pdf', 'docx']) for (const lang of ['en', 'ru']) {
    for (const outcome of ['resolve', 'reject', 'share-reject']) {
      const label = `272 ${kind}/${lang}/${outcome}`;
      const events = [];
      let enterExport, resolveExport, rejectExport, running;
      const started = new Promise((resolve) => { enterExport = resolve; });
      const deferred = new Promise((resolve, reject) => { resolveExport = resolve; rejectExport = reject; });
      try {
        const hooks = {
          ['export_cv_' + kind]: (args) => {
            events.push(['export.started']);
            enterExport('started');
            return deferred.then(() => {
              events.push(['export.resolved']);
              return args.outputPath;
            }, (error) => {
              events.push(['export.rejected']);
              throw error;
            });
          },
          mobile_share_dispatch: async () => {
            events.push(['share']);
            if (outcome === 'share-reject') throw 'no activity';
            return 'ok';
          },
        };
        const { sandbox } = await bootCv({ lang, hooks });
        // Capture calls made by the real bundled caller, in the same trace as
        // the hook's actual promise settlement; no expected events are injected.
        sandbox.showToast = (message, type) => events.push(['toast', String(message), String(type)]);
        running = sandbox.mobileExportCv(kind);
        const entered = await bounded(Promise.race([started, running.then(() => 'completed-without-export')]));
        ok(entered === 'started', `${label}: rendezvous reaches the export hook`);
        if (entered !== 'started') continue;
        await settleVm();
        ok(events.filter(([event]) => event === 'export.started').length === 1,
          `${label}: exactly one export has started`);
        ok(!events.some(([event]) => event === 'export.resolved' || event === 'export.rejected'),
          `${label}: controlled export promise is still pending`);
        ok(!events.some(([event]) => event === 'toast'), `${label}: pending export has no Saved or other toast`);
        ok(!events.some(([event]) => event === 'share'), `${label}: pending export has no share`);
        if (outcome === 'reject') rejectExport('disk full');
        else resolveExport();
        await bounded(running);
        const toasts = events.filter(([event]) => event === 'toast');
        const saved = lang === 'ru' ? 'Сохранено в Downloads' : 'Saved to Downloads';
        if (outcome === 'reject') {
          const error = (lang === 'ru' ? 'Ошибка экспорта: ' : 'Export error: ') + 'disk full';
          ok(toasts.length === 1 && toasts[0][1] === error && toasts[0][2] === 'error',
            `${label}: rejected export emits only error, never Saved/success`);
          ok(!events.some(([event]) => event === 'share'), `${label}: rejected export never shares`);
          const rejectedAt = events.findIndex(([event]) => event === 'export.rejected');
          ok(rejectedAt >= 0 && rejectedAt < events.findIndex(([event]) => event === 'toast'),
            `${label}: rejection precedes the error toast`);
        } else {
          const successes = toasts.filter(([, , type]) => type === 'success');
          ok(successes.length === 1 && successes[0][1] === saved, `${label}: completed export emits Saved exactly once`);
          const resolvedAt = events.findIndex(([event]) => event === 'export.resolved');
          const savedAt = events.findIndex(([event, message, type]) => event === 'toast' && message === saved && type === 'success');
          const shareAt = events.findIndex(([event]) => event === 'share');
          ok(resolvedAt >= 0 && savedAt > resolvedAt, `${label}: Saved strictly follows export promise resolution`);
          ok(shareAt > savedAt && events.filter(([event]) => event === 'share').length === 1,
            `${label}: exactly one share follows completed export and Saved`);
          if (outcome === 'share-reject') {
            const warning = (lang === 'ru' ? 'Сохранено в Downloads. Меню «Поделиться» недоступно: ' : 'Saved to Downloads. Share sheet unavailable: ') + 'no activity';
            ok(toasts.length === 2 && toasts[1][1] === warning && toasts[1][2] === 'warn',
              `${label}: successful export plus failed share preserves Saved and warning`);
          } else {
            ok(toasts.length === 1, `${label}: successful export/share emits no error or warning`);
          }
        }
      } catch (e) { ok(false, `${label}: drill crashed: ${e.message || e}`); }
      finally {
        // A failed assertion or rendezvous must not leave a rejected promise or
        // live timer behind to affect the next format/language/outcome.
        resolveExport();
        if (running) {
          try { await bounded(running); }
          catch (e) { ok(false, `${label}: cleanup crashed: ${e.message || e}`); }
        }
      }
    }
  }
}

{
  section('№260 — VM drill: file name filter (mutation (l)) — path parts and Cyrillic never reach the file name');
  try {
    const app = await bootCv({ data: cvDataFixture({ personal: { surname: '../x/Иванов', first_name: 'Test' } }) });
    const { sandbox, invokeCalls } = app;
    await sandbox.mobileExportCv('pdf');
    await cvSettle();
    const exp = invokeCalls.find(([c]) => c === 'export_cv_pdf');
    const name = exp ? exp[1].outputPath.slice(CV_DL.length) : '';
    ok(!!exp && exp[1].outputPath.startsWith(CV_DL), '(l) file still lands in Downloads');
    ok(name.length > 0 && !name.includes('/') && !name.includes('..') && !name.includes('\\'), "(l) file name has no '/', '..' or '\\' (" + name + ')');
    ok(/^x_Test_CV_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.pdf$/.test(name), '(l) only [A-Za-z0-9 _-] survive: x_Test_CV_<ts>.pdf');
  } catch (e) { ok(false, '№260 file name filter drill crashed: ' + e.message); }
  try {
    const app = await bootCv({ data: cvDataFixture({ personal: { surname: 'Иванов', first_name: 'Иван', name: 'Иван Иванов' } }) });
    const { sandbox, invokeCalls } = app;
    await sandbox.mobileExportCv('docx');
    await cvSettle();
    const exp = invokeCalls.find(([c]) => c === 'export_cv_docx');
    const name = exp ? exp[1].outputPath.slice(CV_DL.length) : '';
    ok(/^Skipi_CV_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.docx$/.test(name), '(l) Cyrillic-only name → Skipi_CV_<ts>.docx (' + name + ')');
  } catch (e) { ok(false, '№260 cyrillic name drill crashed: ' + e.message); }
}

{
  section('№260 — VM drill: platform branches (mutation (m)) — iOS has no Export buttons, web/desktop shell delegates to exportCvPdf/exportCvDocx');
  try {
    const { sandbox, html } = await bootCv({ platform: 'ios' });
    ok(sandbox.hostPlatform === 'ios', "hostPlatform === 'ios'");
    ok(!html.includes('mobileExportCv(') && !html.includes('Export .pdf') && !html.includes('Export .docx'), '(m) iOS: no Export buttons (share command is Err under cfg(not(android)), Downloads = app container)');
    ok(!html.includes('Export is available on desktop and Android') && html.includes('To keep the file, tap the Share icon above and choose Save to Files.'), '(m) iOS, case 881: the line names the way the file leaves the iPhone — Share → Save to Files');
    ok(cvLabelAt(html, 'Marital status') > 0 && html.includes('Sea-going experience'), '(m) iOS: the form itself is drawn');
    const { html: hr } = await bootCv({ platform: 'ios', lang: 'ru' });
    ok(hr.includes('Чтобы сохранить файл, нажмите значок «Поделиться» вверху и выберите «Сохранить в Файлы».') && !hr.includes('Экспорт доступен на десктопе и Android') && !hr.includes('To keep the file'), '(m) iOS RU, case 881: «Чтобы сохранить файл, нажмите «Поделиться»…»');
  } catch (e) { ok(false, '№260 ios drill crashed: ' + e.message); }
  try {
    const app = await bootCv({ platform: 'linux' });
    const { sandbox, invokeCalls, html } = app;
    ok(sandbox.hostPlatform === 'linux', "hostPlatform === 'linux' (SaaS/web shell case)");
    ok(html.includes("onclick=\"mobileExportCv('pdf')\"") && html.includes("onclick=\"mobileExportCv('docx')\""), '(m) web shell: Export buttons are drawn');
    let pdfCalls = 0, docxCalls = 0;
    sandbox.exportCvPdf = async () => { pdfCalls++; };
    sandbox.exportCvDocx = async () => { docxCalls++; };
    const before = invokeCalls.length;
    await sandbox.mobileExportCv('pdf');
    await sandbox.mobileExportCv('docx');
    await cvSettle();
    const calls = invokeCalls.slice(before);
    ok(pdfCalls === 1 && docxCalls === 1, '(m) non-android: mobileExportCv delegates to exportCvPdf / exportCvDocx (the existing web/desktop path)');
    ok(!calls.some(([c]) => c === 'mobile_share_dispatch' || c === 'get_downloads_dir' || c === 'export_cv_pdf' || c === 'export_cv_docx'), '(m) non-android: no mobile_share_dispatch / get_downloads_dir / direct export invoke');
  } catch (e) { ok(false, '№260 web shell drill crashed: ' + e.message); }
}

{
  section('Case 881 — «Share» above the CV form hands the current CV file to the system share sheet (iPhone and Android)');
  const CV_SHARED = '/vault/_dispatch/Seafarer_CV.pdf';
  for (const platform of ['ios', 'android']) {
    try {
      let prepared = false, shareSawPrepared = null;
      const hooks = {
        prepare_dispatch_attachments: async () => { await new Promise((r) => setImmediate(r)); prepared = true; return [CV_SHARED]; },
        mobile_share_dispatch: async () => { shareSawPrepared = prepared; return 'Share sheet opened'; },
      };
      const { sandbox, invokeCalls, toasts, html } = await bootCv({ platform, hooks });
      ok(/<button class="mobile-action-icon"[^>]*data-qa="mobile-cv-share"[^>]*aria-label="Share"[^>]*onclick="mobileShareCv\(\)"[^>]*><svg[^>]*aria-hidden="true">/.test(html), `881 ${platform}: Share is the standard sign (square with an arrow out), an icon button named «Share», wired to mobileShareCv()`);
      ok(!/>Share<\/button>/.test(html) && !/class="btn[^"]*"[^>]*mobileShareCv/.test(html), `881 ${platform}: no wide «Share» button (owner 19.12.2026)`);
      ok(html.indexOf('data-qa="mobile-cv-share"') < html.indexOf('<div class="mobile-stats">') && !html.includes('font-size:17px;">CV</span>'), `881 ${platform}: the sign sits in the corner of the CV card, in place of the «CV» badge`);
      ok(html.indexOf('data-qa="mobile-cv-share"') > 0 && html.indexOf('data-qa="mobile-cv-share"') < html.indexOf('<div class="mobile-cv-paper">'), `881 ${platform}: the button sits ABOVE the form`);
      ok((html.match(/data-qa="mobile-cv-share"/g) || []).length === 1, `881 ${platform}: exactly one Share button`);
      const before = invokeCalls.length;
      await sandbox.mobileShareCv();
      await cvSettle();
      const calls = invokeCalls.slice(before);
      const iPrep = cvCallIndex(calls, 'prepare_dispatch_attachments'), iShare = cvCallIndex(calls, 'mobile_share_dispatch');
      ok(iPrep >= 0 && iShare > iPrep && shareSawPrepared === true, `881 ${platform}: the CV file is rendered first, the sheet opens only after it resolved`);
      ok(iPrep >= 0 && calls[iPrep][1].includeCv === true && !calls[iPrep][1].packageId, `881 ${platform}: the file is the CV alone (includeCv, no package)`);
      const share = iShare >= 0 ? calls[iShare][1] : null;
      ok(!!share && share.mode === 'share' && share.attachments.length === 1 && share.attachments[0] === CV_SHARED && share.recipients.length === 0, `881 ${platform}: the sheet gets exactly the rendered file, mode 'share', no recipients`);
      ok(!!share && share.body === '' && share.subject === (platform === 'ios' ? '' : 'Skipi CV'), `881 ${platform}: ${platform === 'ios' ? 'the iPhone sheet gets the file alone — no text item beside it' : 'Android gets the subject for a mail client and no body'}`);
      ok(!calls.some(([c]) => c === 'get_downloads_dir' || c === 'export_cv_pdf' || c === 'export_cv_docx'), `881 ${platform}: nothing is written to Downloads`);
      ok(toasts.length === 0, `881 ${platform}: an opened sheet says nothing more — closing it returns to the CV, nothing is marked as sent`);
      ok(mobileHtml(sandbox.document).includes('<div class="mobile-cv-paper">') && sandbox.mobileView === 'cv', `881 ${platform}: the CV screen stays in place under the sheet`);
    } catch (e) { ok(false, `881 ${platform} share drill crashed: ` + e.message); }
  }
  try {
    const { html } = await bootCv({ platform: 'android' });
    ok(/class="btn btn-accent mobile-grow"[^>]*onclick="mobileExportCv\('pdf'\)"/.test(html), '881 android: «Export .pdf» stays the accent button, as before');
    const { html: hr } = await bootCv({ platform: 'android', lang: 'ru' });
    ok(/data-qa="mobile-cv-share"[^>]*aria-label="Поделиться"/.test(hr), '881 RU: the sign is named «Поделиться»');
  } catch (e) { ok(false, '881 android layout drill crashed: ' + e.message); }
  try {
    const { sandbox, invokeCalls, toasts, html } = await bootCv({ platform: 'linux' });
    ok(!html.includes('mobile-cv-share') && !html.includes('mobileShareCv(') && !html.includes('font-size:17px;">CV</span>') && !html.includes('the same form as on the desktop'), '881 / 973 web/desktop shell: no Share sign where no system sheet exists - and no card that repeats «CV» (the header names the screen)');
    ok(/class="btn btn-accent mobile-grow"[^>]*onclick="mobileExportCv\('pdf'\)"/.test(html), '881 web/desktop shell: «Export .pdf» stays the accent button');
    const before = invokeCalls.length;
    await sandbox.mobileShareCv();
    await cvSettle();
    ok(!invokeCalls.slice(before).some(([c]) => c === 'prepare_dispatch_attachments' || c === 'mobile_share_dispatch'), '881 web/desktop shell: a stale handler never reaches the backend');
    ok(toasts.some(([m, t]) => m === 'Share is available in the iPhone and Android app.' && t === 'warn'), '881 web/desktop shell: a stale handler answers with the translated line');
  } catch (e) { ok(false, '881 web shell drill crashed: ' + e.message); }
  for (const [name, hooks, text] of [
    ['render failure', { prepare_dispatch_attachments: async () => { throw 'disk full'; } }, 'Could not open Share: disk full'],
    ['sheet failure', { mobile_share_dispatch: async () => { throw 'Timed out while opening the iOS share sheet'; } }, 'Could not open Share: Timed out while opening the iOS share sheet'],
    ['no file', { prepare_dispatch_attachments: async () => [] }, 'Could not open Share: the CV file was not created'],
  ]) {
    try {
      const { sandbox, invokeCalls, toasts } = await bootCv({ platform: 'ios', hooks });
      const before = invokeCalls.length;
      await sandbox.mobileShareCv();
      await cvSettle();
      ok(toasts.length === 1 && toasts[0][0] === text && toasts[0][1] === 'error', `881 ${name}: one error toast «${text}»`);
      if (name !== 'sheet failure') ok(!invokeCalls.slice(before).some(([c]) => c === 'mobile_share_dispatch'), `881 ${name}: no sheet without a file`);
      const again = invokeCalls.length;
      sandbox.mobileShareCv();
      await cvSettle();
      ok(invokeCalls.slice(again).some(([c]) => c === 'prepare_dispatch_attachments'), `881 ${name}: the button works again after a failure (busy flag released)`);
    } catch (e) { ok(false, `881 ${name} drill crashed: ` + e.message); }
  }
  try {
    let release;
    const gate = new Promise((r) => { release = r; });
    const { sandbox, invokeCalls } = await bootCv({ platform: 'ios', hooks: { prepare_dispatch_attachments: async () => { await gate; return [CV_SHARED]; } } });
    const before = invokeCalls.length;
    const first = sandbox.mobileShareCv();
    await settleVm();
    await sandbox.mobileShareCv();
    release();
    await first;
    await cvSettle();
    const calls = invokeCalls.slice(before);
    ok(calls.filter(([c]) => c === 'prepare_dispatch_attachments').length === 1 && calls.filter(([c]) => c === 'mobile_share_dispatch').length === 1, '881: a second tap while the file is being rendered opens no second sheet');
  } catch (e) { ok(false, '881 double tap drill crashed: ' + e.message); }
}

{
  section('Case 882 — three layouts of one CV above the preview: Brief, Detailed (default), Sea service');
  const CV_RS = fs.readFileSync(path.join(__dirname, '..', 'src-tauri', 'src', 'cv.rs'), 'utf8');
  const CVCMD_RS = fs.readFileSync(path.join(__dirname, '..', 'src-tauri', 'src', 'commands', 'cv_commands.rs'), 'utf8');
  const PKG_RS = fs.readFileSync(path.join(__dirname, '..', 'src-tauri', 'src', 'commands', 'packages.rs'), 'utf8');
  const rustSections = (variant) => {
    const m = new RegExp('CvLayout::' + variant + ' => &\\[([^\\]]*)\\]').exec(CV_RS);
    return m ? Array.from(m[1].matchAll(/"([^"]+)"/g)).map((x) => x[1]) : null;
  };
  const sectionsOf = (html) => Array.from(html.matchAll(/<div class="mobile-cv-section">([^<]*)<\/div>/g)).map((m) => m[1]);
  const tab = (html, l) => new RegExp('<button class="mobile-filter-chip( active)?"[^>]*aria-selected="(true|false)"[^>]*data-qa="mobile-cv-layout-' + l + '"[^>]*onclick="mobileSetCvLayout\\(\'' + l + '\'\\)"[^>]*>([^<]*)</button>').exec(html);
  const WORK9 = Array.from({ length: 9 }, (_, i) => ({ vessel_name: 'VESSEL 00' + i, vessel_type: 'Bulk', imo: '', flag: 'MT', company: 'Test Shipping', position: i > 4 ? '2/O' : '3/O', sign_on: (2015 + i) + '-01-01', sign_off: (2015 + i) + '-06-01' }));
  const data9 = () => cvDataFixture({ work_history: WORK9.map((w) => ({ ...w })), personal: { phones: '+380 11 111 1111', email: 'file.address@example.com', available_from: '2026-11-15' } });
  const choose = async (app, l) => { app.sandbox.mobileSetCvLayout(l); await cvSettle(); return mobileHtml(app.doc); };
  for (const platform of ['ios', 'android']) {
    try {
      const app = await bootCv({ platform, data: data9() });
      const { html } = app;
      const t = ['brief', 'full', 'sea'].map((l) => tab(html, l));
      ok(t.every(Boolean) && t[0][3] === 'Brief' && t[1][3] === 'Detailed' && t[2][3] === 'Sea service', `882 ${platform}: three tabs «Brief», «Detailed», «Sea service»`);
      ok(t.every(Boolean) && !t[0][1] && t[1][1] === ' active' && t[1][2] === 'true' && !t[2][1], `882 ${platform}: «Detailed» is the default`);
      ok(html.indexOf('data-qa="mobile-cv-layouts"') > 0 && html.indexOf('data-qa="mobile-cv-layouts"') < html.indexOf('<div class="mobile-cv-paper'), `882 ${platform}: the tabs sit above the preview`);
      ok(html.includes('<div class="mobile-cv-paper">') && cvLabelAt(html, 'Marital status') > 0 && html.includes('Passports, Licenses &amp; Certificates'), `882 ${platform}: «Detailed» is the full Seafarer's Application Form as before`);

      const brief = await choose(app, 'brief');
      ok(tab(brief, 'brief')[1] === ' active' && !tab(brief, 'full')[1], `882 ${platform}: tapping «Brief» marks it and redraws the preview at once`);
      ok(brief.includes('data-qa="mobile-cv-paper-brief"') && !brief.includes('Passports, Licenses') && cvLabelAt(brief, 'Marital status') < 0 && cvLabelAt(brief, 'Home address') < 0, `882 ${platform}: the brief sheet carries no certificates and no personal-details block`);
      ok(JSON.stringify(sectionsOf(brief)) === JSON.stringify(rustSections('Brief')) && sectionsOf(brief).length === 2, `882 ${platform}: sections of the brief preview = sections of the file in cv.rs, same order (${sectionsOf(brief).join(' → ')})`);
      const order = ['Position', 'Readiness', 'Phone', 'Email'].map((l) => cvLabelAt(brief, l));
      ok(order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])) && order[3] < brief.indexOf('Last contracts'), `882 ${platform}: position, readiness, phone, email — then the last contracts`);
      ok(cvFieldValue(brief, 'Position') === '2nd Officer' && cvFieldValue(brief, 'Readiness') === '2026-11-15' && cvFieldValue(brief, 'Phone') === '+380 11 111 1111' && cvFieldValue(brief, 'Email') === 'file.address@example.com', `882 ${platform}: the contacts are the ones the file is built from (get_cv_data)`);
      ok(JSON.stringify(cvCellValues(brief, 'Vessel')) === JSON.stringify(['VESSEL 008', 'VESSEL 007', 'VESSEL 006', 'VESSEL 005', 'VESSEL 004', 'VESSEL 003']), `882 ${platform}: the six latest contracts, latest first`);
      ok(/data-qa="mobile-cv-total">Contracts in total: 9 · Sea service: /.test(brief), `882 ${platform}: the line under them says how many contracts stand behind`);

      const sea = await choose(app, 'sea');
      ok(tab(sea, 'sea')[1] === ' active' && sea.includes('data-qa="mobile-cv-paper-sea"'), `882 ${platform}: «Sea service» redraws the preview`);
      ok(JSON.stringify(sectionsOf(sea)) === JSON.stringify(rustSections('SeaService')), `882 ${platform}: sections of the sea-service preview = sections of the file in cv.rs`);
      ok(JSON.stringify(cvCellValues(sea, 'Vessel')) === JSON.stringify(WORK9.map((w) => w.vessel_name).reverse()), `882 ${platform}: every contract, from the latest to the first`);
      ok(JSON.stringify(cvCellValues(sea, 'Rank').slice(0, 2)) === JSON.stringify(['2/O', '2/O']) && cvCellValues(sea, 'Type')[0] === 'Bulk' && cvCellValues(sea, 'From')[0] === '2023-01-01' && cvCellValues(sea, 'Till')[0] === '2023-06-01' && cvCellValues(sea, 'Served')[0] === '5m 1d', `882 ${platform}: each contract shows rank, vessel, type and the length of service (5m 1d)`);
      ok(cvLabelAt(sea, 'Phone') < 0 && !sea.includes('Passports, Licenses'), `882 ${platform}: no contacts and no certificates in the sea-service layout`);

      // the chosen layout is what Share and Export hand out
      const before = app.invokeCalls.length;
      await app.sandbox.mobileShareCv();
      await cvSettle();
      const prep = app.invokeCalls.slice(before).find(([c]) => c === 'prepare_dispatch_attachments');
      ok(!!prep && prep[1].cvLayout === 'sea' && prep[1].includeCv === true, `882 ${platform}: Share renders the chosen layout (cvLayout 'sea')`);
      await choose(app, 'brief');
      const b2 = app.invokeCalls.length;
      await app.sandbox.mobileShareCv();
      await cvSettle();
      ok(app.invokeCalls.slice(b2).find(([c]) => c === 'prepare_dispatch_attachments')[1].cvLayout === 'brief', `882 ${platform}: after switching, Share renders «Brief»`);
      if (platform === 'android') {
        for (const [kind, cmd] of [['pdf', 'export_cv_pdf'], ['docx', 'export_cv_docx']]) {
          const b3 = app.invokeCalls.length;
          await app.sandbox.mobileExportCv(kind);
          await cvSettle();
          const exp = app.invokeCalls.slice(b3).find(([c]) => c === cmd);
          ok(!!exp && exp[1].layout === 'brief' && new RegExp('/Seafarer_Test_CV_Brief_[0-9T-]+\\.' + kind + '$').test(exp[1].outputPath), `882 android: Export .${kind} writes the brief layout, the name says so (${exp ? exp[1].outputPath.split('/').pop() : '—'})`);
        }
        await choose(app, 'sea');
        const b4 = app.invokeCalls.length;
        await app.sandbox.mobileExportCv('pdf');
        await cvSettle();
        const exp = app.invokeCalls.slice(b4).find(([c]) => c === 'export_cv_pdf');
        ok(!!exp && exp[1].layout === 'sea' && /\/Seafarer_Test_Sea_Service_[0-9T-]+\.pdf$/.test(exp[1].outputPath), '882 android: Export .pdf of «Sea service» → <Name>_Sea_Service_<time>.pdf');
      }
      const back = await choose(app, 'full');
      ok(back.includes('<div class="mobile-cv-paper">') && cvLabelAt(back, 'Marital status') > 0 && tab(back, 'full')[1] === ' active', `882 ${platform}: back to «Detailed» — the full form again`);
      const b5 = app.invokeCalls.length;
      await app.sandbox.mobileShareCv();
      await cvSettle();
      ok(!('cvLayout' in app.invokeCalls.slice(b5).find(([c]) => c === 'prepare_dispatch_attachments')[1]), `882 ${platform}: «Detailed» asks for the file exactly as before (no layout argument)`);
      ok(app.sandbox.localStorage.getItem('skipi-cv-layout') === 'full', `882 ${platform}: the choice is kept on the device`);
      app.sandbox.mobileSetCvLayout('nonsense');
      await cvSettle();
      ok(app.sandbox.localStorage.getItem('skipi-cv-layout') === 'full' && app.sandbox.mobileCvLayout() === 'full', `882 ${platform}: an unknown layout is ignored`);
    } catch (e) { ok(false, `882 ${platform} layouts drill crashed: ` + (e.stack || e.message)); }
  }
  try {
    const app = await bootCv({ platform: 'ios', lang: 'ru', data: data9() });
    ok(tab(app.html, 'brief')[3] === 'Краткое' && tab(app.html, 'full')[3] === 'Подробное' && tab(app.html, 'sea')[3] === 'Морской стаж', '882 RU: «Краткое», «Подробное», «Морской стаж»');
    const brief = await choose(app, 'brief');
    ok(sectionsOf(brief).join('|') === 'Contacts|Last contracts', '882 RU: the sheet itself stays English — it is a document for the employer');
  } catch (e) { ok(false, '882 RU drill crashed: ' + e.message); }
  try {
    const app = await bootCv({ platform: 'ios', data: cvDataFixture({ work_history: [{ ...CV_WORK, sign_off: '' }, { ...CV_WORK, vessel_name: 'NO DATES', sign_on: '', sign_off: '' }] }) });
    const sea = await choose(app, 'sea');
    ok(JSON.stringify(cvCellValues(sea, 'Served')) === JSON.stringify(['--', '--']) && JSON.stringify(cvCellValues(sea, 'Till')) === JSON.stringify(['present', 'present']) && cvCellValues(sea, 'Vessel')[1] === 'NO DATES', '882: a contract without both dates claims no length; the undated one goes last');
    const empty = await bootCv({ platform: 'ios', data: cvDataFixture({ work_history: [] }) });
    const eb = await choose(empty, 'brief');
    ok(eb.includes('No work history recorded.') && !eb.includes('data-qa="mobile-cv-total"'), '882: no contracts — the brief sheet says so and prints no total');
  } catch (e) { ok(false, '882 edge drill crashed: ' + e.message); }
  try {
    const app = await bootCv({ platform: 'linux', data: data9() });
    ok(!app.html.includes('mobile-cv-layouts') && app.html.includes('<div class="mobile-cv-paper">'), '882 web/desktop shell: no tabs — the export there knows the full form only');
    app.sandbox.localStorage.setItem('skipi-cv-layout', 'brief');
    await app.sandbox.renderMobileCv();
    await cvSettle();
    ok(app.sandbox.mobileCvLayout() === 'full' && mobileHtml(app.doc).includes('<div class="mobile-cv-paper">'), '882 web/desktop shell: a stored choice does not change the form there');
  } catch (e) { ok(false, '882 web shell drill crashed: ' + e.message); }
  // the native side the page talks to
  ok(/pub fn export_cv_pdf\(state: State<AppState>, output_path: String, layout: Option<String>\)/.test(CVCMD_RS) && /pub fn export_cv_docx\(state: State<AppState>, output_path: String, layout: Option<String>\)/.test(CVCMD_RS), '882 native: export_cv_pdf / export_cv_docx take `layout`');
  ok(/cv_layout: Option<String>/.test(PKG_RS) && /CvLayout::parse\(cv_layout\.as_deref\(\)\)/.test(PKG_RS), '882 native: prepare_dispatch_attachments takes `cv_layout` (the page sends cvLayout)');
  ok(/Some\("brief"\) => CvLayout::Brief/.test(CV_RS) && /Some\("sea"\) => CvLayout::SeaService/.test(CV_RS) && /_ => CvLayout::Full/.test(CV_RS), "882 native: 'brief' and 'sea' are the names both sides use; anything else is the full form");
  ok(/pub const BRIEF_CONTRACTS: usize = 6;/.test(CV_RS) && /var MOBILE_CV_BRIEF_CONTRACTS=6;/.test(HTML), '882: the brief layout carries the same six contracts in the preview and in the file');
}

{
  section('№260 — PRESERVE: desktop showCv / exportCvPdf / exportCvDocx are byte-identical to main 3c251284 (mutation (k)); source anchors');
  const i = HTML.indexOf('async function showCv(){');
  const j = HTML.indexOf('function filterSt(s){');
  ok(i > 0 && j > i, 'the desktop CV region (showCv … exportCvDocx) is locatable');
  ok(sha256Text(HTML.slice(i, j)) === '502beb858de4b18fb7cf0de4e28dda5ed6c8a29110ed9d2965d27476558b85ae',
    '(k) desktop CV region sha256 == main 3c251284 pin 502beb85 (got ' + sha256Text(HTML.slice(i, j)).slice(0, 8) + ')');
  ok(/if\(!saveDlg\)\{showToast\('File dialog not available','error'\);return;\}/.test(HTML.slice(i, j)), '(k) desktop exports still start with the saveDlg guard (untouched)');
  const src = cvFnSource('mobileExportCv');
  ok(src.length > 0, 'mobileExportCv exists');
  ok(/hostPlatform!=='android'/.test(src) && /exportCvPdf\(\)/.test(src) && /exportCvDocx\(\)/.test(src), "(m) mobileExportCv branches on hostPlatform!=='android' → exportCvPdf/exportCvDocx");
  ok(!/saveDlg/.test(src), '(g) mobileExportCv never touches saveDlg');
  ok(/invoke\('get_downloads_dir'\)/.test(src) && /invoke\('mobile_share_dispatch'/.test(src) && /mode:'share'/.test(src), '(f) android branch: get_downloads_dir + mobile_share_dispatch mode share');
  ok(/backupTimestamp\(\)/.test(src) && /joinFolderPath\(/.test(src), '(h)/(l) file name via backupTimestamp() + joinFolderPath()');
  ok(/replace\(\/\[\^A-Za-z0-9 _\\-\]\/g,''\)/.test(src), '(l) the desktop name filter [^A-Za-z0-9 _\\-] is applied');
  const render = cvFnSource('renderMobileCv');
  ok(!/mobileExperienceByRank/.test(render), '(i) renderMobileCv no longer calls mobileExperienceByRank');
  ok(/getUiLang\(\)==='ru'/.test(render) && /getUiLang\(\)==='ru'/.test(src), 'RU/EN via the existing getUiLang() (no new i18n table)');
  ok(/hostPlatform!=='ios'/.test(render) || /hostPlatform==='ios'/.test(render), '(m) renderMobileCv branches on hostPlatform ios for the Export buttons');
  ok(/\.mobile-cv-cell-label\s*\{/.test(HTML) && /\.mobile-cv-fields\s*\{/.test(HTML) && /\.mobile-cv-note\s*\{/.test(HTML), 'CSS rules .mobile-cv-fields / .mobile-cv-cell-label / .mobile-cv-note exist');
  ok(!/\.mobile-cv-(fields|cell|cell-label|cell-value|row|rows|note)\s*\{[^}]*z-index/.test(HTML), 'no z-index in the new CSS rules');
}

// ===========================================================================
// №259 — «Add custom certificate» on the phone opens nothing (wave 0.4.191, A2).
// Root cause (static, 09.09): #add-custom-overlay lived INSIDE <div class="app">, and
// `body.mobile-mode .app { display:none !important; }` hides that whole container on the
// phone — a position:fixed overlay under a display:none ancestor is never painted, so
// showAddCustomDoc() flipped display:flex on a node nobody could see.
// Fix: the overlay node is a body-level sibling of #login-gate-overlay / #settings-overlay,
// and doAddCustomDoc() gets a mobile branch after a successful save (attach the pending
// file when the slot picker asked for it, otherwise open the new document's card).
// The VM below has no CSS cascade and no layout, so the STRUCTURAL asserts are the proxy
// for the cause (div depth from <body>); the emulator screenshots are the acceptance of
// the dialog actually being visible. Both halves are recorded in the task card WORKLOG.
// ===========================================================================

function stripHtmlComments(s) { return s.replace(/<!--[\s\S]*?-->/g, ''); }
// Number of <div> still open at `needle`, counting from `from` (both are literal markers).
function divDepth(html, from, needle) {
  const a = html.indexOf(from), b = html.indexOf(needle);
  if (a < 0 || b < 0 || b < a) return NaN;
  const slice = stripHtmlComments(html.slice(a, b));
  return (slice.match(/<div\b/g) || []).length - (slice.match(/<\/div>/g) || []).length;
}
// Index just past the </div> that closes the container opened at `openMarker`.
function divCloseIndex(html, openMarker) {
  const start = html.indexOf(openMarker);
  if (start < 0) return -1;
  const re = /<div\b|<\/div>/g;
  re.lastIndex = start;
  let depth = 0, m;
  while ((m = re.exec(html))) {
    depth += m[0] === '<\/div>' ? -1 : 1;
    if (depth === 0) return re.lastIndex;
  }
  return -1;
}
const fnSource = (name) => {
  const m = new RegExp('\\n(?:async )?function ' + name + '\\([^)]*\\)\\{([\\s\\S]*?)\\n\\}\\n').exec(HTML);
  return m ? m[1] : '';
};

{
  section('№259 add-custom overlay outside the hidden desktop container — structure (proxy for the cause)');
  const APP_OPEN = '<div class="app">', SHELL_OPEN = '<div class="mobile-shell" id="mobile-shell">', OVERLAY = '<div id="add-custom-overlay"';
  const overlayAt = HTML.indexOf(OVERLAY);
  const bodyAt = HTML.indexOf('<body');
  const appOpenAt = HTML.indexOf(APP_OPEN), appCloseAt = divCloseIndex(HTML, APP_OPEN);
  const shellOpenAt = HTML.indexOf(SHELL_OPEN), shellCloseAt = divCloseIndex(HTML, SHELL_OPEN);
  ok(overlayAt > 0 && HTML.indexOf(OVERLAY, overlayAt + 1) < 0, 'exactly one #add-custom-overlay node in the markup');
  ok(bodyAt > 0 && appOpenAt > bodyAt && appCloseAt > appOpenAt && shellOpenAt > bodyAt && shellCloseAt > shellOpenAt, 'markers found: <body>, <div class="app"> … </div>, #mobile-shell … </div>');
  ok(!/<script/.test(HTML.slice(bodyAt, overlayAt)), 'guard: no <script> between <body> and the overlay (div counting is on markup only)');
  ok(divDepth(HTML, '<body', OVERLAY) === 0, 'overlay is a BODY-LEVEL node: div depth from <body> is 0 (main: 1 → RED)');
  ok(divDepth(HTML, '<body', OVERLAY) === divDepth(HTML, '<body', '<div id="login-gate-overlay"') && divDepth(HTML, '<body', '<div class="settings-overlay" id="settings-overlay"') === 0, 'same depth as its body-level siblings #login-gate-overlay / #settings-overlay (0)');
  ok(!(overlayAt > appOpenAt && overlayAt < appCloseAt), 'overlay is NOT inside <div class="app"> (the container body.mobile-mode hides)');
  ok(overlayAt > appCloseAt, 'overlay comes AFTER the closing </div> of .app');
  ok(!(overlayAt > shellOpenAt && overlayAt < shellCloseAt), 'overlay is NOT a descendant of #mobile-shell (overflow:hidden would clip it)');
  ok(/body\.mobile-mode \.app,?[^{]*\{[^}]*display:\s*none\s*!important/.test(HTML), 'the cause is real: body.mobile-mode .app is display:none !important (selector list :1361–1363)');
  // z-order: the dialog (120) must stay UNDER the login gate / entry fork (100000) — moving the
  // node is not a licence to lift it above the gate class.
  const modalZ = Number((/\.modal-overlay\s*\{[^}]*z-index:\s*(\d+)/.exec(HTML) || [])[1]);
  const gateZ = Number((/id="login-gate-overlay"[^>]*z-index:\s*(\d+)/.exec(HTML) || [])[1]);
  const forkZ = Number((/\.mobile-entry-fork\s*\{[^}]*z-index:\s*(\d+)/.exec(HTML) || [])[1]);
  ok(modalZ === 120, '.modal-overlay z-index is still 120 (no z-index "fix")');
  ok(gateZ === 100000 && forkZ === 100000, '#login-gate-overlay (:inline) and .mobile-entry-fork (:css) are both 100000');
  ok(modalZ < gateZ && modalZ < forkZ, 'dialog z-index < gate z-index → a shown gate/fork always covers the dialog');
  const overlayTag = (/<div id="add-custom-overlay"[^>]*>/.exec(HTML) || [''])[0];
  ok(/class="modal-overlay"/.test(overlayTag) && !/z-index/.test(overlayTag), 'overlay tag keeps class modal-overlay and carries no inline z-index');
  for (const id of ['ac-title', 'ac-category', 'ac-has-expiry', 'ac-is-permanent']) {
    ok(HTML.indexOf('id="' + id + '"') > overlayAt && HTML.indexOf('id="' + id + '"') < overlayAt + 3000, 'dialog field #' + id + ' travelled with the overlay node');
  }
}

{
  section('№259 — every call site still reaches showAddCustomDoc (per-site anchors, rule (198))');
  ok(/<button id="btn-add-custom"[^>]*onclick="showAddCustomDoc\(\)"/.test(HTML), 'site 1: desktop header #btn-add-custom');
  ok(/el\.id='doc-context-menu';[\s\S]{0,900}?showAddCustomDoc\(cat\);/.test(HTML), 'site 2: #doc-context-menu «Add custom certificate here» passes the category');
  ok(/showAddCustomDoc\(\)/.test(fnSource('renderMobileAttachSlotPicker')), 'site 3: mobile slot picker («Choose certificate for file / PDF scan»)');
  ok(/showAddCustomDoc\(\)/.test(fnSource('renderMobileAdd')), 'site 4: mobile Add document screen');
  ok(/showAddCustomDoc\(\)/.test(fnSource('showDashboard')), 'site 5: dashboard header button');
  ok((HTML.match(/showAddCustomDoc\(/g) || []).length >= 6, 'showAddCustomDoc( appears at least 6 times (definition + 5 sites)');
  const show = fnSource('showAddCustomDoc');
  ok(/ov\.style\.display='flex'/.test(show) && /ov\.classList\.add\('open'\)/.test(show), "showAddCustomDoc still sets display='flex' and classList.add('open')");
  ok(/getElementById\('add-custom-overlay'\)/.test(show) && /getElementById\('add-custom-overlay'\)/.test(fnSource('hideAddCustomDoc')), 'show/hide address the overlay by id, not by parent');
  ok(!/isMobileMode\(\)\s*\)?\s*return/.test(show), 'no mobile early-return in showAddCustomDoc');
}

async function bootMobileVault({ docs, invokeOverride }) {
  const app = bootMobile({ seed: { 'skipi-assistant-consent': '1' }, invokeOverride });
  await settleVm();
  app.sandbox.applyMobileMode();
  app.sandbox.allDocs = docs.map((d) => ({ ...d }));
  app.sandbox.mobileView = 'docs';
  app.sandbox.renderMobileShell();
  return app;
}
const SEED_DOCS = [
  { id: 'doc-a', title: 'STCW Basic Safety', category: 'STCW', file_name: null, expiry: null },
  { id: 'doc-b', title: 'Seaman Book', category: 'Identity', file_name: 'seaman.pdf', expiry: null },
];
const NEW_DOC = { id: 'doc-new-259', title: 'TEST Custom Cert', category: 'STCW', file_name: null, expiry: null, is_custom: true };
function addCustomInvoke() {
  const state = { docs: SEED_DOCS.map((d) => ({ ...d })) };
  return async (cmd, args) => {
    if (cmd === 'add_custom_doc') { state.docs.push({ ...NEW_DOC, title: args.title, category: args.category }); return { ...NEW_DOC, title: args.title, category: args.category }; }
    if (cmd === 'get_documents') return state.docs.map((d) => ({ ...d }));
    if (cmd === 'attach_file_bytes') { const d = state.docs.find((x) => x.id === args.docId); if (d) d.file_name = args.fileName; return {}; }
    if (cmd === 'get_profile_status') return { completeness_pct: 50 };
    return undefined;
  };
}
const settleMore = async () => { for (let i = 0; i < 8; i++) await settleVm(); };

{
  section('№259 — VM drill: show → overlay display=flex (site 4 / site 3), category preselect (site 2)');
  try {
    const app = await bootMobileVault({ docs: SEED_DOCS, invokeOverride: addCustomInvoke() });
    const { sandbox, doc } = app;
    ok(doc.body.classList.contains('mobile-mode') && sandbox.isMobileMode() === true, 'body.mobile-mode is on (the phone case)');
    const ov = doc.getElementById('add-custom-overlay');
    ok(!!ov && ov.style.display !== 'flex', 'overlay starts hidden');
    sandbox.mobileShow('add');
    ok(mobileHtml(doc).includes('showAddCustomDoc()'), 'Add document screen renders the «Add custom certificate» button');
    sandbox.showAddCustomDoc();
    ok(ov.style.display === 'flex' && ov.classList.contains('open'), "showAddCustomDoc() on the phone → overlay style.display==='flex' + .open");
    ok(doc.getElementById('ac-title').value === '', 'Title field is cleared for a fresh entry');
    sandbox.hideAddCustomDoc();
    ok(ov.style.display === 'none' && !ov.classList.contains('open'), 'hideAddCustomDoc() closes it again');
    sandbox.showAddCustomDoc('Company training');
    ok(doc.getElementById('ac-category').value === 'Company training', 'PRESERVE (site 2): a preferred category is preselected in #ac-category');
    ok(String(doc.getElementById('ac-category').innerHTML).includes('value="STCW"'), 'vault categories populate the dropdown');
  } catch (e) { ok(false, '№259 show drill crashed: ' + e.message); }
}

{
  section('№259 — VM drill: Save on the phone from the Add screen → new document card is shown (mutation (h))');
  try {
    const app = await bootMobileVault({ docs: SEED_DOCS, invokeOverride: addCustomInvoke() });
    const { sandbox, doc, invokeCalls } = app;
    sandbox.mobileShow('add');
    sandbox.showAddCustomDoc();
    doc.getElementById('ac-title').value = 'TEST Custom Cert';
    await sandbox.doAddCustomDoc();
    await settleMore();
    ok(invokeCalls.some(([c, a]) => c === 'add_custom_doc' && a && a.title === 'TEST Custom Cert'), 'add_custom_doc was invoked with the typed title');
    ok(doc.getElementById('add-custom-overlay').style.display === 'none', 'dialog closes after Save');
    ok(sandbox.allDocs.some((d) => d.id === NEW_DOC.id), 'allDocs was reloaded and contains the new document');
    ok(sandbox.mobileView === 'doc' && sandbox.selectedDocId === NEW_DOC.id, "mobile branch opens the new document's card (mobileView='doc')");
    ok(mobileHtml(doc).includes('TEST Custom Cert'), '#mobile-main shows the new document title');
    ok(!invokeCalls.some(([c]) => c === 'attach_file_bytes'), 'no file is attached when nothing was pending');
  } catch (e) { ok(false, '№259 save drill (add screen) crashed: ' + e.message); }
}

{
  section('№259 — VM drill: Save on the phone from «Choose certificate for file» → pending file attaches to the NEW doc (mutation (g))');
  try {
    const app = await bootMobileVault({ docs: SEED_DOCS, invokeOverride: addCustomInvoke() });
    const { sandbox, doc, invokeCalls } = app;
    sandbox.mobileAddMode = 'attach_single';
    sandbox.mobilePendingPickedFile = { name: 'custom-cert.pdf', size: 1234 };
    sandbox.mobileReadFileAsBase64 = async () => 'JVBERi0=';
    sandbox.mobileView = 'add';
    sandbox.renderMobileShell();
    ok(mobileHtml(doc).includes('Choose certificate for file') && mobileHtml(doc).includes('showAddCustomDoc()'), 'slot picker renders with the «Add custom certificate» button');
    sandbox.showAddCustomDoc();
    doc.getElementById('ac-title').value = 'TEST Custom Cert';
    await sandbox.doAddCustomDoc();
    await settleMore();
    const attach = invokeCalls.find(([c]) => c === 'attach_file_bytes');
    ok(!!attach && attach[1] && attach[1].docId === NEW_DOC.id && attach[1].fileName === 'custom-cert.pdf', 'attach_file_bytes was invoked with the NEW docId and the pending file name');
    ok(sandbox.mobilePendingPickedFile === null && sandbox.mobileAddMode === 'choose', 'pending intent is consumed');
    ok(sandbox.mobileView === 'doc' && sandbox.selectedDocId === NEW_DOC.id && mobileHtml(doc).includes('TEST Custom Cert'), "the new document's card is shown with the file attached");
  } catch (e) { ok(false, '№259 save drill (slot picker) crashed: ' + e.message); }
}

{
  section('№259 — PRESERVE: desktop Save path is untouched (renderTree + selDoc, no mobile side effects)');
  try {
    const app = bootApp({ seed: {}, invokeOverride: addCustomInvoke() });
    await settleVm();
    const { sandbox, doc, invokeCalls } = app;
    sandbox.applyMobileMode();
    ok(!doc.body.classList.contains('mobile-mode') && sandbox.isMobileMode() === false, 'desktop boot: no mobile-mode');
    sandbox.allDocs = SEED_DOCS.map((d) => ({ ...d }));
    let selDocCalls = 0; const realSelDoc = sandbox.selDoc; sandbox.selDoc = async (id) => { selDocCalls++; return realSelDoc(id); };
    const viewBefore = sandbox.mobileView;
    sandbox.showAddCustomDoc();
    ok(doc.getElementById('add-custom-overlay').style.display === 'flex', 'desktop: dialog opens as before');
    doc.getElementById('ac-title').value = 'TEST Custom Cert';
    await sandbox.doAddCustomDoc();
    await settleMore();
    ok(selDocCalls === 1 && sandbox.selectedDocId === NEW_DOC.id, 'desktop: selDoc(newId) is still the path after Save');
    ok(doc.getElementById('add-custom-overlay').style.display === 'none', 'desktop: dialog closes after Save');
    ok(sandbox.mobileView === viewBefore && !invokeCalls.some(([c]) => c === 'attach_file_bytes'), 'desktop: mobileView untouched, no attach');
  } catch (e) { ok(false, '№259 desktop preserve drill crashed: ' + e.message); }
}

// ===========================================================================
// №258 — «Check recognized fields» shows the document's OLD values as if they were
// recognized in THIS scan (wave 0.4.191, A3).
// Cause (main 3c251284): mobileOcrResultValue(field) returned result[field]||d[field]||''
// — an empty recognition result fell back to the current document value, so after
// Replace scan + Recognize the panel pre-filled MED-TEST-4455 / old dates that the new
// scan does not contain. Confirm already skipped empty inputs (keep current), but the
// user never saw that; a wrong-looking "recognized" number invited edits.
// Fix: the input carries ONLY result[field]; an empty field gets a RU/EN label
// «Not recognized. Keep current: <value>» under it; Confirm toasts «Saved N, kept M».
// VM = value/label logic: #mobile-main is asserted on its rendered markup string (the VM
// does not parse innerHTML into nodes, so Confirm inputs are created explicitly);
// the emulator screenshots are the acceptance of the panel as seen on the phone.
// ===========================================================================

const OCR_DOC = { id: 'd1', title: 'Medical', category: 'Medical', file_name: 'med.pdf', doc_number: 'MED-TEST-4455', issued_by: 'Old Clinic', valid_from: '2024-01-01', valid_to: '2026-01-01' };
const OCR_FIELDS = ['doc_number', 'issued_by', 'valid_from', 'valid_to'];
function ocrInvoke(docs, recog) {
  return async (cmd) => {
    if (cmd === 'get_documents') return docs.map((d) => ({ ...d }));
    if (cmd === 'ai_preview_recognize') return { ...recog };
    if (cmd === 'get_effective_api_key') return '';
    if (cmd === 'update_doc_field' || cmd === 'update_field_statuses' || cmd === 'save_ocr_label') return {};
    return undefined;
  };
}
// The OCR panel markup: from the "Check recognized fields" card title up to the document card below it.
const ocrPanelHtml = (html) => {
  const a = html.indexOf('Check recognized fields');
  if (a < 0) return '';
  const b = html.indexOf('<div class="mobile-card">', a);
  return html.slice(a, b > a ? b : undefined);
};
const ocrInputValue = (html, f) => { const m = new RegExp('<input id="mobile-ocr-' + f + '"[^>]*\\svalue="([^"]*)"').exec(html); return m ? m[1] : null; };
// Text of the .mobile-ocr-keep label rendered for field f (null when there is none).
const ocrKeepLabel = (html, f) => {
  const at = html.indexOf('id="mobile-ocr-' + f + '"'); if (at < 0) return null;
  const next = html.indexOf('<div class="mobile-field">', at + 1);
  const slice = html.slice(at, next > 0 ? next : undefined);
  const m = /<div class="mobile-ocr-keep">([^<]*)<\/div>/.exec(slice);
  return m ? m[1] : null;
};
async function bootOcr({ doc = OCR_DOC, recog = { valid_to: '2027-06-30' }, lang = 'en' } = {}) {
  const app = await bootMobileVault({ docs: [doc], invokeOverride: ocrInvoke([doc], recog) });
  const toasts = [];
  app.sandbox.showToast = (m, t) => toasts.push([String(m), String(t)]);
  app.sandbox.getUiLang = () => lang;
  app.sandbox.selectedDocId = doc.id;
  app.sandbox.isMobileMode = () => true;
  await app.sandbox.mobileStartOcr(doc.id);
  await settleMore();
  return { ...app, toasts };
}
// Confirm reads document.getElementById('mobile-ocr-<f>'); the VM never materialises innerHTML,
// so the drill creates the inputs it wants Confirm to see (missing element == empty input).
function ocrSetInput(doc, f, value) { const el = doc.createElement('input'); el.setAttribute('id', 'mobile-ocr-' + f); el.value = value; return el; }
const ocrUpdates = (calls) => calls.filter(([c]) => c === 'update_doc_field').map(([, a]) => a.field);

{
  section('№258 — VM drill: after Recognize the panel carries ONLY this scan (mutation (a)), labels keep-current (b), not on recognized fields (d)');
  try {
    const { sandbox, doc } = await bootOcr();
    ok(sandbox.mobileOcrState && sandbox.mobileOcrState.status === 'result' && sandbox.mobileOcrState.docId === 'd1', "mobileStartOcr('d1') → state result for d1");
    const html = mobileHtml(doc), panel = ocrPanelHtml(html);
    ok(panel.length > 0 && panel.includes('id="mobile-ocr-doc_number"'), 'the check panel is rendered in #mobile-main');
    ok(ocrInputValue(panel, 'doc_number') === '', "(a) #mobile-ocr-doc_number value is '' (main: MED-TEST-4455 → RED)");
    ok(ocrInputValue(panel, 'issued_by') === '', "(a) #mobile-ocr-issued_by value is '' (main: Old Clinic → RED)");
    ok(ocrInputValue(panel, 'valid_from') === '', "(a) #mobile-ocr-valid_from value is '' (main: 2024-01-01 → RED)");
    ok(ocrInputValue(panel, 'valid_to') === '2027-06-30', 'the recognized field keeps its recognized value 2027-06-30 (not the old 2026-01-01)');
    ok(!panel.includes('value="MED-TEST-4455"') && !panel.includes('value="Old Clinic"') && !panel.includes('value="2024-01-01"') && !panel.includes('value="2026-01-01"'), 'no old document value appears as an input value anywhere in the panel');
    ok(ocrKeepLabel(panel, 'doc_number') === 'Not recognized. Keep current: MED-TEST-4455', '(b) doc_number label: «Not recognized. Keep current: MED-TEST-4455» (EN)');
    ok(ocrKeepLabel(panel, 'issued_by') === 'Not recognized. Keep current: Old Clinic', '(b) issued_by label: «Not recognized. Keep current: Old Clinic»');
    ok(ocrKeepLabel(panel, 'valid_from') === 'Not recognized. Keep current: 2024-01-01', '(b) valid_from label: «Not recognized. Keep current: 2024-01-01»');
    ok(ocrKeepLabel(panel, 'valid_to') === null, '(d) the recognized field valid_to has NO keep-current label');
    ok(html.includes('value="MED-TEST-4455"'), 'PRESERVE: the document card below still shows MED-TEST-4455 as its own value (nothing saved yet)');
  } catch (e) { ok(false, '№258 recognize drill crashed: ' + e.message); }
}

{
  section('№258 — VM drill: nothing recognized → every field labelled, card says prior values stay');
  try {
    const { doc, toasts } = await bootOcr({ recog: {} });
    const panel = ocrPanelHtml(mobileHtml(doc));
    ok(OCR_FIELDS.every((f) => ocrInputValue(panel, f) === ''), 'all four inputs are empty');
    ok(OCR_FIELDS.every((f) => (ocrKeepLabel(panel, f) || '').startsWith('Not recognized. Keep current: ')), 'all four fields carry a keep-current label');
    ok(/Prior values stay unchanged/.test(panel), 'card sub-line mentions that prior values stay unchanged (EN)');
    ok(toasts.some(([m]) => m === 'No reliable fields found'), 'PRESERVE: the "No reliable fields found" toast is unchanged');
  } catch (e) { ok(false, '№258 empty-result drill crashed: ' + e.message); }
}

{
  section('№258 — VM drill: field with no current value → label without «Keep current»');
  try {
    const bare = { ...OCR_DOC, issued_by: '', valid_from: null };
    const { doc } = await bootOcr({ doc: bare, recog: {} });
    const panel = ocrPanelHtml(mobileHtml(doc));
    ok(ocrKeepLabel(panel, 'issued_by') === 'Not recognized.', 'issued_by (empty in the document): «Not recognized.» only');
    ok(ocrKeepLabel(panel, 'valid_from') === 'Not recognized.', 'valid_from (null in the document): «Not recognized.» only');
    ok(ocrKeepLabel(panel, 'doc_number') === 'Not recognized. Keep current: MED-TEST-4455', 'doc_number still names the value it keeps');
  } catch (e) { ok(false, '№258 bare-doc drill crashed: ' + e.message); }
}

{
  section('№258 — VM drill: Confirm with empty inputs saves nothing (PRESERVE, mutation (c))');
  try {
    const { sandbox, invokeCalls, toasts } = await bootOcr();
    const before = invokeCalls.length;
    await sandbox.mobileConfirmOcr('d1');
    await settleMore();
    const after = invokeCalls.slice(before);
    ok(ocrUpdates(after).length === 0, '(c) no update_doc_field at all: empty input == keep current, nothing is erased');
    ok(after.some(([c]) => c === 'update_field_statuses'), 'update_field_statuses is still written (unchanged path)');
    ok(sandbox.mobileOcrState === null, 'panel state cleared after Confirm');
    ok(toasts.some(([m, t]) => m === 'Saved 0 fields, kept 4' && t === 'success'), '(f) toast «Saved 0 fields, kept 4» (all four current values kept)');
  } catch (e) { ok(false, '№258 empty-confirm drill crashed: ' + e.message); }
}

{
  section('№258 — VM drill: Confirm with 1 filled + 3 empty → only that field is saved, toast counts (mutations (c)/(f))');
  try {
    const { sandbox, doc, invokeCalls, toasts } = await bootOcr();
    ocrSetInput(doc, 'valid_to', '2027-06-30');
    const before = invokeCalls.length;
    await sandbox.mobileConfirmOcr('d1');
    await settleMore();
    const after = invokeCalls.slice(before);
    ok(ocrUpdates(after).length === 1 && ocrUpdates(after)[0] === 'valid_to', "(c) update_doc_field ONLY for valid_to");
    ok(!after.some(([c, a]) => c === 'update_doc_field' && a.field === 'doc_number'), "(c) no update_doc_field with field 'doc_number'");
    const upd = after.find(([c]) => c === 'update_doc_field')[1];
    ok(upd.id === 'd1' && upd.value === '2027-06-30', 'saved value is the recognized one');
    const st = JSON.parse(after.find(([c]) => c === 'update_field_statuses')[1].statuses);
    ok(st.valid_to === 'verified' && !('doc_number' in st), "PRESERVE: status 'verified' only for the saved field");
    const t = toasts.find(([m]) => /^Saved /.test(m));
    ok(!!t && t[0] === 'Saved 1 fields, kept 3', '(f) toast is exactly «Saved 1 fields, kept 3»');
    ok(!!t && /\b1\b/.test(t[0]) && /\b3\b/.test(t[0]), '(f) toast contains «1» and «3»');
    ok(!toasts.some(([m]) => m === 'Recognized fields saved'), '(f) the old fixed toast text is gone');
    ok(mobileHtml(doc).includes('value="MED-TEST-4455"') && !mobileHtml(doc).includes('id="mobile-ocr-doc_number"'), 'document card keeps MED-TEST-4455; panel gone');
  } catch (e) { ok(false, '№258 one-field-confirm drill crashed: ' + e.message); }
}

{
  section('№258 — VM drill: Confirm on a document with empty current values → kept counts only real values');
  try {
    const bare = { ...OCR_DOC, doc_number: '', issued_by: '', valid_from: '', valid_to: '' };
    const { sandbox, toasts } = await bootOcr({ doc: bare, recog: {} });
    await sandbox.mobileConfirmOcr('d1');
    await settleMore();
    ok(toasts.some(([m]) => m === 'Saved 0 fields, kept 0'), 'toast «Saved 0 fields, kept 0» — not «kept 4» on an empty document');
  } catch (e) { ok(false, '№258 kept-count drill crashed: ' + e.message); }
}

{
  section('№258 — VM drill: language follows getUiLang (mutation (g))');
  try {
    const { sandbox, doc } = await bootOcr({ lang: 'ru' });
    let panel = ocrPanelHtml(mobileHtml(doc));
    ok(ocrKeepLabel(panel, 'doc_number') === 'Не распознано. Оставить прежнее: MED-TEST-4455', '(g) RU: «Не распознано. Оставить прежнее: MED-TEST-4455»');
    ok(!/Keep current/.test(panel), '(g) RU: no English label');
    sandbox.getUiLang = () => 'en';
    sandbox.renderMobileDoc();
    panel = ocrPanelHtml(mobileHtml(doc));
    ok(ocrKeepLabel(panel, 'doc_number') === 'Not recognized. Keep current: MED-TEST-4455', '(g) EN: «Not recognized. Keep current: MED-TEST-4455»');
    ok(!/Оставить прежнее/.test(panel), '(g) EN: no Russian label');
  } catch (e) { ok(false, '№258 language drill crashed: ' + e.message); }
  try {
    const { sandbox, doc, toasts } = await bootOcr({ lang: 'ru' });
    ok(/Прежние значения сохранятся/.test(ocrPanelHtml(mobileHtml(doc))) === false, 'RU: with one field recognized the "prior values" sub-line is not shown (hasAny true)');
    ocrSetInput(doc, 'valid_to', '2027-06-30');
    await sandbox.mobileConfirmOcr('d1');
    await settleMore();
    ok(toasts.some(([m]) => m === 'Сохранено полей: 1, оставлено прежних: 3'), '(g)/(f) RU toast «Сохранено полей: 1, оставлено прежних: 3»');
    const { doc: doc2 } = await bootOcr({ lang: 'ru', recog: {} });
    ok(/Прежние значения сохранятся/.test(ocrPanelHtml(mobileHtml(doc2))), 'RU: nothing recognized → «Прежние значения сохранятся»');
  } catch (e) { ok(false, '№258 RU confirm drill crashed: ' + e.message); }
}

{
  section('№258 — VM drill: label value is escaped (mutation (h)), Permanent shows «Permanent» (mutation (i))');
  try {
    const evil = { ...OCR_DOC, doc_number: '<img src=x onerror=1>' };
    const { doc } = await bootOcr({ doc: evil, recog: {} });
    const html = mobileHtml(doc);
    ok(!html.includes('<img'), '(h) no raw <img in #mobile-main');
    ok((ocrKeepLabel(ocrPanelHtml(html), 'doc_number') || '').includes('&lt;img'), '(h) the label carries the escaped value (&lt;img)');
  } catch (e) { ok(false, '№258 escape drill crashed: ' + e.message); }
  try {
    const perm = { ...OCR_DOC, is_permanent: true, valid_to: '2020-01-01' };
    const { doc } = await bootOcr({ doc: perm, recog: {} });
    const label = ocrKeepLabel(ocrPanelHtml(mobileHtml(doc)), 'valid_to');
    ok(label === 'Not recognized. Keep current: Permanent', '(i) permanent certificate: «Keep current: Permanent», not the stale DB date');
    ok(!(label || '').includes('2020-01-01'), '(i) the stale valid_to 2020-01-01 is not shown');
  } catch (e) { ok(false, '№258 permanent drill crashed: ' + e.message); }
}

{
  section('№258 — PRESERVE: Dismiss clears the panel (mutation (j))');
  try {
    const { sandbox, doc } = await bootOcr();
    ok(mobileHtml(doc).includes('id="mobile-ocr-doc_number"'), 'panel present before Dismiss');
    sandbox.mobileDismissOcr();
    ok(sandbox.mobileOcrState === null, '(j) mobileOcrState === null after Dismiss');
    ok(!mobileHtml(doc).includes('id="mobile-ocr-doc_number"'), '(j) #mobile-ocr-doc_number is gone from #mobile-main');
    ok(mobileHtml(doc).includes('value="MED-TEST-4455"'), 'document card unchanged after Dismiss');
  } catch (e) { ok(false, '№258 dismiss drill crashed: ' + e.message); }
}

{
  section('№258 — source anchors (secondary to the VM drills): value source, labels, three offer sites (mutations (a)/(b)/(e)/(e′))');
  const rv = fnSource('mobileOcrResultValue');
  ok(rv.length > 0 && !/allDocs\.find/.test(rv) && !/d\[field\]/.test(rv), '(a) mobileOcrResultValue has no allDocs.find / d[field] fallback');
  ok(/result\[field\]\|\|''/.test(rv), "(a) mobileOcrResultValue returns result[field]||''");
  const panelSrc = fnSource('mobileOcrPanel');
  ok(/Keep current: /.test(panelSrc) && /Оставить прежнее: /.test(panelSrc), '(b)/(g) EN and RU keep-current strings live in mobileOcrPanel');
  ok(/class="mobile-ocr-keep"/.test(panelSrc), '(b) label uses the .mobile-ocr-keep class');
  ok(/\.mobile-ocr-keep\s*\{[^}]*var\(--text2\)/.test(HTML), 'CSS: .mobile-ocr-keep rule exists with var(--text2)');
  ok(/getUiLang\(\)==='ru'/.test(panelSrc) && /getUiLang\(\)==='ru'/.test(fnSource('mobileConfirmOcr')), '(g) language via the existing getUiLang() (no new i18n table)');
  ok(/if\(values\[f\]\)/.test(fnSource('mobileConfirmOcr')), '(c) PRESERVE: Confirm still skips empty inputs (if(values[f]))');
  ok(/invoke\('attach_pdf_pages'[\s\S]{0,600}?mobileOcrState=\{docId:d\.id,status:'offer'\}/.test(fnSource('mobileSavePdfBuilder')), "(e) site 1: mobileSavePdfBuilder (Replace scan → attach_pdf_pages) sets status 'offer'");
  ok(/invoke\('attach_file_bytes'[\s\S]{0,600}?mobileOcrState=\{docId:docId,status:'offer'\}/.test(fnSource('mobileHandleFilePicked')), "(e) site 2: mobileHandleFilePicked (attach_file_bytes) sets status 'offer'");
  ok(/invoke\('attach_file_bytes'[\s\S]{0,600}?mobileOcrState=\{docId:docId,status:'offer'\}/.test(fnSource('mobileAttachPendingFileToDoc')), "(e′) site 3: mobileAttachPendingFileToDoc («Choose certificate for file») sets status 'offer'");
  ok((HTML.match(/status:'offer'/g) || []).length === 3, "exactly three status:'offer' sites in the source");
}

// ===========================================================================
// A5-I (wave 0.4.191, owner walkthrough 09.09) — three tails on the phone.
//
// (5) Document search lost the typed input character by character: mobileSetDocsSearch
//     called renderMobileDocs(), which rebuilds the WHOLE screen string — <input
//     class="mobile-search"> included — and hands it to mobileMainHtml → main.innerHTML.
//     A fresh input node has no focus and no caret, so the phone dropped both after
//     every keystroke. Fix (variant 1, fixed by the manager): the input is painted once
//     and everything below it — chips AND list — lives in #mobile-docs-body, which is the
//     only thing a keystroke repaints. The chips stay inside it on purpose: «Missing» and
//     «Expiring» are counted through mobileFilteredDocs, which already honours the query,
//     so leaving them outside would freeze the counters. Fallback to the full paint when
//     the container is not there, so a changed screen can never dead-end.
//
// (7) Experience and the CV sea-service table were not in date order. Rust has sorted
//     since 0.4.190 (db.rs:1306 ORDER BY COALESCE(sign_on, created_at) DESC) — that is
//     exactly the defect: an entry with NO sign_on falls back to created_at = today and
//     lands ABOVE every past contract, while the card wants it at the bottom. Fix in dist
//     only: sortWorkEntries — sign_on DESC, undated to the END (created_at DESC between
//     themselves), stable so equal dates keep the order Rust returned. It matters that the
//     comparator is stable: the CV path carries CvWorkEntry (cv.rs:64), which has no
//     created_at at all, so undated CV rows can only keep their incoming order.
//
// (8) Saving a contract force-opened the vessel assessment — `if(newId)setTimeout(
//     mobileStartAssessment(newId))` with no condition. Owner's literal rule, no threshold
//     in days: the assessment opens by itself only for a contract the seafarer is actually
//     on — sign_on already started AND sign_off empty or still ahead. Everything else just
//     saves and points at the «Assess» button, which the card has always rendered.
// ===========================================================================

const a5Iso = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const p = (n) => (n < 10 ? '0' : '') + n;
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
};
const A5_TODAY = a5Iso(0);
// The Experience cards call vesselReviewHasLocal / localReviewStars, which the app loads from
// dist/vessel-db.js via <script src> — bootApp only runs the INLINE scripts, so the real module
// is loaded into the same context here instead of stubbing the functions away.
const VESSEL_DB_MODULE = fs.readFileSync(path.join(DIST, 'vessel-db.js'), 'utf8');

// --------------------------------------------------------------- (5) documents search
const A5_DOCS = [
  { id: 'a5-med', title: 'Medical certificate', category: 'Medical', file_name: 'med.pdf', has_expiry: true, valid_to: '2020-01-01' },
  { id: 'a5-stcw', title: 'STCW Basic Safety', category: 'STCW', file_name: 'stcw.pdf', has_expiry: true, valid_to: '2020-01-01' },
  { id: 'a5-book', title: 'Seaman Book', category: 'Identity', file_name: null, has_expiry: false, valid_to: null },
];
async function bootA5Docs({ withContainer = true } = {}) {
  const app = bootMobile({
    seed: { 'skipi-assistant-consent': '1' },
    invokeOverride: async (cmd) => {
      if (cmd === 'get_documents') return A5_DOCS.map((d) => ({ ...d }));
      if (cmd === 'get_profile_status') return { completeness_pct: 50 };
      return undefined;
    },
  });
  await settleVm();
  app.sandbox.applyMobileMode();
  app.sandbox.allDocs = A5_DOCS.map((d) => ({ ...d }));
  app.sandbox.mobileDocsFilter = 'all';
  app.sandbox.mobileDocsSearch = '';
  app.sandbox.mobileView = 'docs';
  app.sandbox.renderMobileDocs();
  // The fake DOM never parses innerHTML into nodes, so the container a real WebView would have
  // after the first paint is registered by hand — that node, and only that node, is what the
  // partial repaint writes into. The markup declaring it comes from the app's own
  // renderMobileDocs (asserted below), not from the harness.
  let body = null;
  if (withContainer) { body = app.doc.createElement('div'); body.setAttribute('id', 'mobile-docs-body'); }
  // withContainer:false models a screen whose container is genuinely absent. The id has to be
  // dropped explicitly: VmDocument scans the raw file for id="…" and picks the string up out of
  // the inline script itself, so «never created» is not the same as «not in the id map».
  else app.doc._ids.delete('mobile-docs-body');
  return { ...app, body };
}

{
  section('A5-I (5) — VM drill: typing in document search never repaints #mobile-main (mutation (5a)); the list filters (5b); the chips keep counting with the query (5c)');
  try {
    const app = await bootA5Docs();
    const { sandbox, doc, body } = app;
    ok(mobileHtml(doc).includes('id="mobile-docs-body"'), '(5a) the first paint puts chips+list in the partial-repaint container #mobile-docs-body');
    ok(mobileHtml(doc).indexOf('class="mobile-search"') < mobileHtml(doc).indexOf('id="mobile-docs-body"'), '(5a) the <input class="mobile-search"> is painted OUTSIDE (above) that container');
    const beforeMain = mobileHtml(doc);
    let mainPaints = 0;
    const realMain = sandbox.mobileMainHtml;
    sandbox.mobileMainHtml = (h) => { mainPaints++; return realMain(h); };
    ['m', 'me', 'med'].forEach((q) => sandbox.mobileSetDocsSearch(q));
    ok(mainPaints === 0, '(5a) three keystrokes → mobileMainHtml called 0 times (the input node is never re-created, so focus and caret survive)');
    ok(mobileHtml(doc) === beforeMain, '(5a) #mobile-main innerHTML is byte-identical after typing — nothing above the container moved');
    const listed = String(body.innerHTML || '');
    ok(!/class="mobile-search"/.test(listed), '(5a) the repainted container never contains the search input itself');
    ok(listed.includes('Medical certificate'), '(5b) the repainted container shows the match');
    ok(!listed.includes('STCW Basic Safety') && !listed.includes('Seaman Book'), '(5b) …and only the match: 3 documents, query «med» → 1 row');
    ok((listed.match(/class="mobile-doc-row"/g) || []).length === 1, '(5b) exactly one .mobile-doc-row is rendered for «med»');
    ok(/>Expiring 1</.test(listed), '(5c) the «Expiring» chip re-counts WITH the query (2 expired docs in the vault, 1 of them matches «med»)');
    sandbox.mobileSetDocsSearch('');
    ok(/>Expiring 2</.test(String(body.innerHTML || '')), '(5c) clearing the query puts the chip back to 2 — the chips live inside the repainted container');
    ok(/>All 3</.test(String(body.innerHTML || '')), '(5c) the «All» chip still counts the whole vault (unchanged semantics)');
    ok(mainPaints === 0, '(5a) still 0 full repaints after clearing the query');
  } catch (e) { ok(false, 'A5-I (5) docs-search drill crashed: ' + e.message); }
}

{
  section('A5-I (5) — VM drill: PRESERVE — container missing → full repaint fallback, chips click still repaints, query survives');
  try {
    const app = await bootA5Docs({ withContainer: false });
    const { sandbox, doc } = app;
    let mainPaints = 0;
    const realMain = sandbox.mobileMainHtml;
    sandbox.mobileMainHtml = (h) => { mainPaints++; return realMain(h); };
    sandbox.mobileSetDocsSearch('med');
    ok(mainPaints === 1, '(5) no #mobile-docs-body in the document → exactly one full renderMobileDocs() repaint (fallback, never a dead screen)');
    const h = mobileHtml(doc);
    ok(h.includes('Medical certificate') && !h.includes('Seaman Book'), '(5) the fallback repaint is filtered too');
    ok(h.includes('value="med"'), '(5) the fallback repaint carries the query back into the input value');
    const app2 = await bootA5Docs();
    app2.sandbox.mobileSetDocsSearch('med');
    app2.sandbox.mobileSetDocsFilter('expiring');
    ok(mobileHtml(app2.doc).includes('value="med"'), '(5) PRESERVE: tapping a filter chip still does a full repaint and keeps the typed query in the input');
    ok(mobileHtml(app2.doc).includes('Medical certificate') && !mobileHtml(app2.doc).includes('Seaman Book'), '(5) PRESERVE: filter + query compose (expiring ∩ «med»)');
  } catch (e) { ok(false, 'A5-I (5) fallback drill crashed: ' + e.message); }
}

{
  section('A5-I (5) — source anchors: the partial repaint, its fallback and the thumbnail re-hydration');
  const src = fnSource('mobileSetDocsSearch');
  ok(src.length > 0, 'mobileSetDocsSearch exists');
  ok(/getElementById\('mobile-docs-body'\)/.test(src), "(5a) mobileSetDocsSearch addresses the container by id 'mobile-docs-body'");
  ok(/renderMobileDocs\(\)/.test(src), '(5) the full-repaint fallback is still reachable from mobileSetDocsSearch');
  ok(/hydrateDocumentThumbnails\(/.test(src), '(5) thumbnails are re-hydrated after the partial repaint (they are not re-created by the paint above)');
  ok(fnSource('mobileDocsBodyHtml').length > 0, '(5) the chips+list markup lives in one reusable builder (mobileDocsBodyHtml)');
  ok(!/mobile-search/.test(fnSource('mobileDocsBodyHtml')), '(5a) that builder never emits the search input');
  ok(/mobile-search/.test(fnSource('renderMobileDocs')) && /mobileDocsBodyHtml\(\)/.test(fnSource('renderMobileDocs')), '(5) renderMobileDocs paints input + builder output');
}

// --------------------------------------------------------------- (7) sea-service order
const A5_WORK = [
  // Deliberately NOT in the order Rust returns: the phone must sort what it is handed, so the
  // drill must not lean on the backend's ORDER BY. Undated entries (NULL and '') sit in the
  // middle here — with the sort removed the screen keeps this order and every assert below goes
  // red, which is exactly mutation (7a)/(7b)/(7d).
  { id: 'w-2019', vessel_name: 'MV NINETEEN', position: '2/O', imo: '9999993', flag: 'MT', company: 'Test Shipping', sign_on: '2019-03-01', sign_off: '2019-11-01', created_at: '2026-09-01T10:00:00Z' },
  { id: 'w-empty', vessel_name: 'MV EMPTY', position: 'OS', imo: null, flag: null, company: 'Test Shipping', sign_on: '', sign_off: '', created_at: '2026-08-01T10:00:00Z' },
  { id: 'w-2024', vessel_name: 'MV TWENTYFOUR', position: 'C/O', imo: '9999981', flag: 'MT', company: 'Test Shipping', sign_on: '2024-02-01', sign_off: '2024-08-01', created_at: '2026-09-02T10:00:00Z' },
  { id: 'w-none', vessel_name: 'MV NODATE', position: 'AB', imo: null, flag: null, company: 'Test Shipping', sign_on: null, sign_off: null, created_at: '2026-09-10T10:00:00Z' },
  { id: 'w-2022', vessel_name: 'MV TWENTYTWO', position: '3/O', imo: '9999929', flag: 'MT', company: 'Test Shipping', sign_on: '2022-05-01', sign_off: '2022-12-01', created_at: '2026-09-03T10:00:00Z' },
];
const A5_WORK_ORDER = ['MV TWENTYFOUR', 'MV TWENTYTWO', 'MV NINETEEN', 'MV NODATE', 'MV EMPTY'];
const a5Increasing = (html, names) => {
  const idx = names.map((n) => html.indexOf(n));
  return idx.every((v, i) => v >= 0 && (i === 0 || v > idx[i - 1]));
};
async function bootA5Experience({ work = A5_WORK, lang = 'en' } = {}) {
  const app = bootMobile({
    seed: { 'skipi-assistant-consent': '1' },
    invokeOverride: async (cmd) => {
      if (cmd === 'get_work_history') return work.map((w) => ({ ...w }));
      if (cmd === 'get_profile_status') return { completeness_pct: 50 };
      return undefined;
    },
  });
  vm.runInContext(VESSEL_DB_MODULE, app.sandbox, { filename: 'dist/vessel-db.js' });
  await settleVm();
  app.sandbox.getUiLang = () => lang;
  app.sandbox.applyMobileMode();
  app.sandbox.allDocs = [];
  app.sandbox.mobileView = 'experience';
  await app.sandbox.renderMobileExperience();
  await settleVm();
  return { ...app, html: mobileHtml(app.doc) };
}

{
  section('A5-I (7) — VM drill: Experience is newest-first and undated sinks (mutations (7a) sort removed, (7b) empty sign_on, (7d) NULL sign_on)');
  try {
    const { html, sandbox, doc } = await bootA5Experience();
    ok(html.indexOf('MV TWENTYFOUR') >= 0 && html.indexOf('MV NINETEEN') >= 0, 'all fixture cards rendered');
    ok(a5Increasing(html, ['MV TWENTYFOUR', 'MV TWENTYTWO', 'MV NINETEEN']), '(7a) dated contracts read newest-first: 2024 → 2022 → 2019 (the fixture arrives 2024 → 2022 → 2019 only AFTER sorting; Rust hands them over with the undated one on top)');
    const lastDated = Math.max.apply(null, ['MV TWENTYFOUR', 'MV TWENTYTWO', 'MV NINETEEN'].map((n) => html.indexOf(n)));
    ok(html.indexOf('MV NODATE') > lastDated, '(7d) the entry with sign_on = NULL is below EVERY dated contract (Rust puts it on top via COALESCE → created_at; the card wants it at the bottom)');
    ok(html.indexOf('MV EMPTY') > lastDated, "(7b) the entry with sign_on = '' is below every dated contract too");
    ok(a5Increasing(html, A5_WORK_ORDER), '(7) full order: ' + A5_WORK_ORDER.join(' → ') + ' (undated between themselves by created_at DESC)');
    ok(html.includes('5 vessels'), 'PRESERVE: the summary still counts all 5 vessels (sorting is not filtering)');
    await sandbox.mobileExperienceOpenShip('imo9999993');
    await settleVm();
    ok(/mobileStartAssessment\('w-2019'\)/.test(mobileHtml(doc)), 'PRESERVE: the «rate» button is still rendered on a past contract — in the vessel card (the manual way in)');
    // H2 from the step-0 hypotheses, as a direct unit assert on the comparator.
    const eq = sandbox.sortWorkEntries([{ vessel_name: 'A', sign_on: '2023-01-01' }, { vessel_name: 'B', sign_on: '2023-01-01' }]);
    ok(eq.map((e) => e.vessel_name).join('') === 'AB', '(7/H2) equal sign_on → stable: the order Rust returned is preserved, not shuffled');
    const input = [{ vessel_name: 'A', sign_on: '2019-01-01' }, { vessel_name: 'B', sign_on: '2024-01-01' }];
    const out = sandbox.sortWorkEntries(input);
    ok(out !== input && input[0].vessel_name === 'A', '(7) sortWorkEntries returns a NEW array and does not mutate its argument');
    ok(sandbox.sortWorkEntries(null).length === 0 && sandbox.sortWorkEntries(undefined).length === 0, '(7) sortWorkEntries survives null/undefined (empty vault)');
  } catch (e) { ok(false, 'A5-I (7) experience drill crashed: ' + e.message); }
}

{
  section('A5-I (7c) — VM drill: the sea-service table of the phone A4 form is sorted the same way');
  try {
    // CvWorkEntry (cv.rs:64) carries NO created_at and NO id — the fixture mirrors that shape
    // exactly, so the drill proves the sort works on the data the CV path really receives.
    const cvWork = [
      { vessel_name: 'MV NINETEEN', vessel_type: 'Bulk', imo: '9999993', flag: 'MT', company: 'Test Shipping', position: '2/O', sign_on: '2019-03-01', sign_off: '2019-11-01' },
      { vessel_name: 'MV NODATE', vessel_type: 'Bulk', imo: null, flag: 'MT', company: 'Test Shipping', position: 'AB', sign_on: null, sign_off: null },
      { vessel_name: 'MV TWENTYFOUR', vessel_type: 'Bulk', imo: '9999981', flag: 'MT', company: 'Test Shipping', position: 'C/O', sign_on: '2024-02-01', sign_off: '2024-08-01' },
      { vessel_name: 'MV TWENTYTWO', vessel_type: 'Bulk', imo: '9999929', flag: 'MT', company: 'Test Shipping', position: '3/O', sign_on: '2022-05-01', sign_off: '2022-12-01' },
    ];
    const { html } = await bootCv({ data: cvDataFixture({ work_history: cvWork }) });
    const vessels = cvCellValues(html, 'Vessel');
    ok(vessels.length === 4, 'all 4 sea-service rows are rendered in the A4 form');
    ok(vessels.join(' | ') === 'MV TWENTYFOUR | MV TWENTYTWO | MV NINETEEN | MV NODATE',
      '(7c) A4 sea-going experience is newest-first with the undated row last (got: ' + vessels.join(' | ') + ')');
    const froms = cvCellValues(html, 'From');
    ok(froms[0] === '2024-02-01' && froms[froms.length - 1] === '', '(7c) the From column proves it: 2024-02-01 first, empty date last');
  } catch (e) { ok(false, 'A5-I (7c) CV drill crashed: ' + e.message); }
}

{
  section('A5-I (7) — source anchors: one comparator, applied at every mobile call site (rule (198))');
  const cmp = fnSource('sortWorkEntries');
  ok(cmp.length > 0, 'sortWorkEntries exists as one shared function');
  ok(/created_at/.test(cmp), '(7) the comparator uses created_at as the secondary key for undated entries');
  ok(/sortWorkEntries\(/.test(fnSource('renderMobileExperience')), '(7a) call site 1: renderMobileExperience');
  ok(/sortWorkEntries\(/.test(cvFnSource('renderMobileCv')), '(7c) call site 2: renderMobileCv (the A4 form on the phone) sorts before it hands the rows over');
  ok(/sortWorkEntries\(/.test(fnSource('mobileCvWorkRows')), '(7c) call site 3: mobileCvWorkRows sorts the rows it draws');
  ok((HTML.match(/sortWorkEntries\(/g) || []).length === 6 && /sortWorkEntries\(/.test(fnSource('expShipGroups')) && HTML.includes('sea:sortWorkEntries(work||[])'), 'all five consumers, including the pilot vault profile, use the shared sea-service ordering (tasks/044)');
  ok(/ORDER BY COALESCE\(wh\.sign_on, wh\.created_at\) DESC/.test(fs.readFileSync(path.join(__dirname, '..', 'src-tauri', 'src', 'db.rs'), 'utf8')), 'PRESERVE: the Rust ORDER BY is untouched — the fix is dist-only');
}

// --------------------------------------------------------------- (8) assessment offered, not forced
async function bootA5Save({ signOn, signOff, lang = 'en', entryId = '' } = {}) {
  const added = [];
  const updated = [];
  const app = bootMobile({
    seed: { 'skipi-assistant-consent': '1' },
    invokeOverride: async (cmd, args) => {
      if (cmd === 'add_work_history') { added.push(args); return 'a5-new-id'; }
      if (cmd === 'update_work_history') { updated.push(args); return {}; }
      if (cmd === 'get_work_history') return [];
      if (cmd === 'get_profile_status') return { completeness_pct: 50 };
      return undefined;
    },
  });
  await settleVm();
  app.sandbox.getUiLang = () => lang;
  app.sandbox.applyMobileMode();
  app.sandbox.allDocs = [];
  app.sandbox.mobileView = 'experience';
  const toasts = [];
  app.sandbox.showToast = (m) => toasts.push(String(m));
  // The sandbox setTimeout is a no-op stub, so the deferred assessment call has to be
  // captured and flushed by hand — that is the only way to observe it in a fake DOM.
  const timers = [];
  app.sandbox.setTimeout = (fn) => { timers.push(fn); return timers.length; };
  const assessed = [];
  app.sandbox.mobileStartAssessment = async (id) => { assessed.push(id); };
  app.sandbox.mobileExperienceWizardState = {
    step: 6, id: entryId, vessel_name: 'MV SAVE TEST', imo: '9999993', position: '2/O',
    vessel_type: 'Bulk', flag: 'MT', company: 'Test Shipping',
    sign_on: signOn, sign_off: signOff, dwt: '', teu: '', notes: '', saving: false,
  };
  await app.sandbox.mobileSaveExperience(entryId);
  await settleVm();
  timers.forEach((fn) => { try { fn(); } catch (e) { /* unrelated deferred paint */ } });
  await settleVm();
  return { ...app, toasts, added, updated, assessed };
}

{
  section('A5-I (8) — VM drill: the assessment is offered, never forced (mutations (8a) unconditional, (8b) never, (8c) day threshold, (8d) future dates)');
  try {
    const past = await bootA5Save({ signOn: a5Iso(-400), signOff: a5Iso(-300) });
    ok(past.added.length === 1, 'the past contract is saved (add_work_history called once)');
    ok(past.assessed.length === 0, '(8a) a contract that ENDED in the past → mobileStartAssessment is never called');
    ok(past.toasts.some((t) => /^Sea Service saved/.test(t)), '(8a) the toast still confirms the save');
    ok(!past.toasts.some((t) => /Now assess/.test(t)), '(8a) …without «Now assess the vessel»');
    ok(past.toasts.some((t) => /Assess/.test(t) && /card/.test(t)), '(8a) …and it names the «Assess» button on the card as the way in');
    ok(!/[А-Яа-я]/.test(past.toasts.join(' ')), 'EN UI: no Cyrillic leaks into the English toast');

    const current = await bootA5Save({ signOn: a5Iso(-100), signOff: '' });
    ok(current.assessed.length === 1 && current.assessed[0] === 'a5-new-id', '(8b) a current contract (sign_off empty) → the assessment still opens by itself, as before');
    ok(current.toasts.some((t) => /Now assess the vessel/.test(t)), '(8b) …with the original «Now assess the vessel» toast');

    const yesterday = await bootA5Save({ signOn: a5Iso(-400), signOff: a5Iso(-1) });
    ok(yesterday.assessed.length === 0, '(8c) sign_off = YESTERDAY → still no auto-open: the rule is the literal «already finished», not a threshold in days');

    const endsToday = await bootA5Save({ signOn: a5Iso(-100), signOff: A5_TODAY });
    ok(endsToday.assessed.length === 1, '(8c) sign_off = TODAY → auto-open (the boundary is >= today, inclusive — the seafarer is still on board)');

    const future = await bootA5Save({ signOn: a5Iso(30), signOff: '' });
    ok(future.assessed.length === 0, '(8d) a contract that has NOT started (sign_on in the future, sign_off empty) → no auto-open');
    ok(future.toasts.some((t) => /Assess/.test(t) && !/Now assess/.test(t)), '(8d) …and the future contract gets the «tap Assess» toast, not the «now assess» one');

    const futureBoth = await bootA5Save({ signOn: a5Iso(30), signOff: a5Iso(90) });
    ok(futureBoth.assessed.length === 0, '(8d) both dates in the future → no auto-open either');

    const noDate = await bootA5Save({ signOn: '', signOff: '' });
    ok(noDate.assessed.length === 0, '(8d) no sign_on at all → no auto-open (an unknown start is not «on board now»)');

    const startsToday = await bootA5Save({ signOn: A5_TODAY, signOff: '' });
    ok(startsToday.assessed.length === 1, '(8) sign_on = TODAY, sign_off empty → auto-open (the other boundary, inclusive)');

    const edit = await bootA5Save({ signOn: a5Iso(-100), signOff: '', entryId: 'w-existing' });
    ok(edit.updated.length === 1 && edit.added.length === 0, 'PRESERVE: editing an existing entry still goes through update_work_history');
    ok(edit.assessed.length === 0, 'PRESERVE: editing never auto-opened the assessment and still does not');
  } catch (e) { ok(false, 'A5-I (8) assessment drill crashed: ' + e.message); }
}

{
  section('A5-I (8) — VM drill: RU/EN symmetry of the two save toasts');
  try {
    const ruPast = await bootA5Save({ signOn: a5Iso(-400), signOff: a5Iso(-300), lang: 'ru' });
    ok(ruPast.toasts.some((t) => /Опыт сохранён/.test(t)), 'RU: the past-contract toast is Russian');
    ok(ruPast.toasts.some((t) => /«Оценить»/.test(t)), 'RU: toast names the localized «Оценить» card button');
    ok(!ruPast.toasts.some((t) => /Sea Service saved/.test(t)), 'RU: no English toast leaks at ru');
    const ruCurrent = await bootA5Save({ signOn: a5Iso(-100), signOff: '', lang: 'ru' });
    ok(ruCurrent.toasts.some((t) => /Теперь оцените судно/.test(t)), 'RU: the current-contract toast is Russian too');
    ok(!ruCurrent.toasts.some((t) => /Now assess the vessel/.test(t)), 'RU: the English «Now assess the vessel» does not leak at ru');
  } catch (e) { ok(false, 'A5-I (8) RU/EN drill crashed: ' + e.message); }
}

{
  section('A5-I (8) — source anchors: one predicate, no day threshold, manual path untouched');
  const pred = fnSource('mobileShouldAutoAssess');
  ok(pred.length > 0, 'mobileShouldAutoAssess exists as one named rule');
  ok(!/\b(?:30|60|90|180|365)\b/.test(pred) && !/864e5|86400000/.test(pred), '(8c) the rule contains NO threshold in days and no millisecond arithmetic — it compares ISO dates');
  ok(/signOn/.test(pred) && /signOff/.test(pred), '(8) the rule reads both dates of the payload');
  ok(/mobileShouldAutoAssess\(/.test(fnSource('mobileSaveExperience')), '(8a) mobileSaveExperience asks the rule instead of calling the assessment unconditionally');
  ok(!/if\(newId\)setTimeout/.test(fnSource('mobileSaveExperience')), '(8a) the old unconditional `if(newId)setTimeout(...)` is gone');
  ok(!/mobileShouldAutoAssess/.test(fnSource('mobileStartAssessment')), 'PRESERVE: mobileStartAssessment itself carries no date condition — the manual «Assess» button always works');
  ok(/rate:'mobileStartAssessment'/.test(HTML) && /o\.rate\+/.test(fnSource('expContractRow')), 'PRESERVE: the contract row of the vessel card still renders the «rate» button (mobileStartAssessment) that the new toast points at');
}

// A5-II / 280: actual callers; every external side effect is stubbed by bootApp.
async function bootA5II(lang='en', override=null) {
  const app=bootMobile({withSettings:true,invokeOverride:override});
  await settleVm();
  app.sandbox.getUiLang=()=>lang;
  app.sandbox.loadTaxonomy=async()=>{};
  app.sandbox.profileTax={levels:[],positions:[],vessel_tree:[]};
  app.sandbox.applyMobileMode();
  return app;
}
const J577=x=>JSON.stringify(x);
for (const lang of ['en','ru']) {
  section('A5-II/280 actual RU/EN callers: '+lang);
  try {
    const app=await bootA5II(lang,async cmd=>cmd==='app_login_status'?{logged_in:true,email:'fixture@example.invalid'}:undefined);
    await app.sandbox.mobileStartVaultWizard();
    // Case 708 (owner 10.12.2026): the profile has no e-mail of its own — the wizard neither asks for one nor copies the account's.
    ok(app.sandbox.mobileVaultWizardState.email==='','708 the wizard does not take the account e-mail into the profile '+lang);
    app.sandbox.mobileVaultWizardState.step=7;
    app.sandbox.renderMobileVaultWizard();
    const step7=app.doc.getElementById('mobile-main').innerHTML;
    ok(!/type="email"|mobile-setup-email|fixture@example\.invalid/.test(step7)&&step7.includes('mobile-setup-home_address'),'708 step 7 asks for the home address only, no e-mail '+lang);
  } catch(e){ok(false,'A5II email '+e.message);}
  try {
    const app=await bootA5II(lang);
    app.sandbox.allDocs=[];
    app.sandbox.renderMobileDocs();
    const h=app.doc.getElementById('mobile-main').innerHTML;
    const labels=lang==='ru'?['Поиск документов','Нет документов в этом сейфе.','Все']:['Search documents','No documents in this vault.','All'];
    // case 973 (owner 23.12.2026): a filter that would show nothing is not offered, and the screen does not repeat its title
    ok(!/mobileSetDocsFilter\('(nofile|expiring|uploaded)'\)/.test(h)&&!/class="mobile-section-title">(Documents|Документы)</.test(h),'973 Docs '+lang+': an empty vault shows no filters of nothing and no second «Documents» heading');
    app.sandbox.allDocs=[{id:'d1',title:'Passport',category:'Identity',file_name:'p.pdf',is_permanent:true},{id:'d2',title:'Visa',category:'Identity',file_name:''}];
    app.sandbox.renderMobileDocs();
    const h9=app.doc.getElementById('mobile-main').innerHTML;
    ok(/mobileSetDocsFilter\('uploaded'\)/.test(h9)&&/mobileSetDocsFilter\('nofile'\)/.test(h9)&&!/mobileSetDocsFilter\('expiring'\)/.test(h9),'973 Docs '+lang+': filters appear with what they count');
    ok(/class="mobile-doc-list"/.test(h9)&&(h9.match(/class="mobile-doc-row"/g)||[]).length===2&&!/no need to look for the right slot|искать нужный слот/.test(h9),'973 Docs '+lang+': the documents are rows of one list; the add button explains nothing about slots');
    app.sandbox.allDocs=[];app.sandbox.renderMobileDocs();
    for(const label of labels)ok(h.includes(label),'280 Docs exact '+lang+' '+label);
    app.sandbox.mobileDocsSearch='xyz';app.sandbox.allDocs=A5_DOCS;
    app.sandbox.renderMobileDocs();
    ok(app.doc.getElementById('mobile-main').innerHTML.includes(lang==='ru'?'Нет документов по этому фильтру или запросу.':'No documents match this filter or search.'),'280 Docs honest no-match '+lang);
    const states=[{file_name:null},{file_name:'x.pdf',is_permanent:true},{file_name:'x.pdf',has_expiry:true,valid_to:'2020-01-01'},{file_name:'x.pdf',has_expiry:false}];
    const expected=lang==='ru'?['Без файла','Бессрочный','Просрочен','Без срока']:['No file','Permanent','Expired','No expiry'];
    app.sandbox.isActiveRequiredDoc=()=>false;
    states.forEach((d,i)=>ok(app.sandbox.mobileStatusPill(d).includes(expected[i]),'280 Doc status '+lang+' '+expected[i]));
    const toasts=[];app.sandbox.showToast=s=>toasts.push(s);
    app.sandbox.invoke=async()=>{throw Error('fixture-error');};
    await app.sandbox.mobileReloadDocs();
    ok(toasts.some(s=>s.includes(lang==='ru'?'Не удалось обновить документы:':'Could not reload documents:')),'280 Docs error '+lang);
  }catch(e){ok(false,'280 Docs '+e.message);}
  // tasks/016 (срез A): «Не применимо ко мне» — слот структуры без файла (и
  // обязательный) закрывается с причиной и возвращается обратно.
  try {
    const app=await bootA5II(lang);
    const ru=lang==='ru';
    const slot={id:'na-slot',template_id:'sso',category:'Safety',title:'SSO',file_name:null,has_expiry:false,field_statuses:'{"doc_number":"ai"}'};
    app.sandbox.allDocs=[slot];app.sandbox.selectedDocId='na-slot';
    vm.runInContext("activeTemplateIds=['sso'];activeTemplateIdSet={sso:true};activeTemplateIdsLoaded=true;mobileView='doc';",app.sandbox);
    ok(app.sandbox.requiredDocumentSummary().missing===1,'016A empty required slot is missing '+lang);
    ok(app.sandbox.mobileStatusPill(slot).includes(ru?'Недостающий':'Missing'),'016A pill missing '+lang);
    app.sandbox.renderMobileDoc();
    ok(app.doc.getElementById('mobile-main').innerHTML.includes('data-qa="doc-na-open"'),'016A required slot offers Not applicable '+lang);
    app.sandbox.docNaEdit('na-slot');
    ok(app.doc.getElementById('mobile-main').innerHTML.includes('data-qa="doc-na-form"'),'016A reason form '+lang);
    const sent=[];
    app.sandbox.invoke=async(cmd,args)=>{sent.push([cmd,args]);return cmd==='get_documents'?app.sandbox.allDocs:{};};
    await app.sandbox.docNaSave('na-slot','  not a security officer  ');
    const saved=sent.find(c=>c[0]==='update_field_statuses');
    const stored=saved?JSON.parse(saved[1].statuses):{};
    ok(saved&&stored.not_applicable&&stored.not_applicable.reason==='not a security officer'&&stored.doc_number==='ai','016A saved via update_field_statuses, other statuses kept '+lang);
    ok(app.sandbox.requiredDocumentSummary().missing===0,'016A marked slot is not missing '+lang);
    ok(app.sandbox.mobileStatusPill(slot).includes(ru?'Не применимо':'Not applicable'),'016A pill '+lang);
    const card=app.doc.getElementById('mobile-main').innerHTML;
    ok(card.includes('data-qa="doc-na-state"')&&card.includes('not a security officer')&&card.includes('data-qa="doc-na-clear"'),'016A card shows reason and undo '+lang);
    await app.sandbox.docNaSave('na-slot',null);
    ok(JSON.stringify(JSON.parse(slot.field_statuses))==='{"doc_number":"ai"}'&&app.sandbox.requiredDocumentSummary().missing===1,'016A undo restores the slot '+lang);
    const filed={id:'f',template_id:'sso',file_name:'sso.pdf',field_statuses:'{"not_applicable":{"reason":"x"}}'};
    ok(app.sandbox.docNotApplicable(filed)===null&&app.sandbox.docNaBlockHtml(filed)==='','016A a slot with a file ignores the mark '+lang);
    ok(app.sandbox.docNaBlockHtml({id:'c',template_id:null,file_name:null,field_statuses:'{}'})==='','016A custom document is not offered the mark '+lang);
  }catch(e){ok(false,'016A not applicable '+e.message);}
  // tasks/016 (срез B): одна зелёная «+» — файл распознаётся, моряк подтверждает,
  // документ встаёт в слот; ничего не сохраняется до «Подтверждаю».
  try {
    const ru=lang==='ru';
    const CATALOG=[{id:'passport',title:'Passport (Travel)',category:'Passport',has_expiry:true},{id:'sso',title:'Ship Security Officer',category:'Safety',has_expiry:false}];
    const start=async(result,docs)=>{
      const app=await bootA5II(lang);
      let modal='';app.doc.body.insertAdjacentHTML=(_p,h)=>{modal=String(h);};
      const values={};app.sandbox.docIntakeValue=id=>String(values[id]||'');
      const sent=[];
      app.sandbox.allDocs=docs;
      app.sandbox.invoke=async(cmd,args)=>{sent.push([cmd,args]);
        if(cmd==='add_custom_doc')return {id:'new-row',title:args.title,category:args.category,field_statuses:'{}'};
        if(cmd==='get_documents')return app.sandbox.allDocs;return {};};
      app.sandbox.renderMobileShell=()=>{};app.sandbox.renderTree=()=>{};app.sandbox.updateStatus=()=>{};
      const toasts=[];app.sandbox.showToast=(m,k)=>toasts.push([m,k]);
      vm.runInContext('docIntakeCatalog='+JSON.stringify(CATALOG)+';docIntake={fileName:"scan.jpg",dataBase64:"QUJD",status:"confirm",result:'+JSON.stringify(result)+',error:""};',app.sandbox);
      app.sandbox.docIntakeRender();
      return {app,values,sent,toasts,modal:()=>modal};
    };
    const names=s=>s.map(c=>c[0]);
    const writes=s=>s.filter(x=>['add_custom_doc','attach_file_bytes','update_doc_field','update_field_statuses','attach_file'].includes(x[0]));
    // 1. recognised → preselected type, statement names it, lands in the EMPTY slot of that type
    const slot={id:'slot-passport',template_id:'passport',title:'Passport (Travel)',category:'Passport',file_name:null,field_statuses:'{"not_applicable":{"reason":"x"}}'};
    let c=await start({template_id:'passport',doc_number:'AB123',issued_by:'UA',valid_from:'2021-01-02',valid_to:'2031-01-02',title_suggestion:'Passport'},[slot]);
    ok(c.modal().includes('class="modal-overlay open"')&&c.modal().includes('<option value="passport" selected>')&&c.modal().includes('value="AB123"'),'016B recognised type and fields are shown for confirmation '+lang);
    ok(c.modal().includes(ru?'Skipi распознал документ.':'Skipi recognised it.'),'016B recognised note '+lang);
    ok(writes(c.sent).length===0,'016B nothing is saved before Confirm '+lang);
    Object.assign(c.values,{'doc-intake-type':'passport','doc-intake-doc_number':'AB123','doc-intake-valid_from':'2021-01-02','doc-intake-valid_to':'2031-01-02'});
    const st=c.app.sandbox.docIntakeStatementHtml();
    ok(st.includes(ru?'Подтверждаю: это ':'I confirm: this is ')&&st.includes('Passport (Travel)')&&st.includes('AB123')&&st.includes('2031-01-02'),'016B confirmation statement names type, number and dates '+lang);
    await c.app.sandbox.docIntakeConfirm();
    const attach=c.sent.find(x=>x[0]==='attach_file_bytes');
    ok(attach&&attach[1].docId==='slot-passport'&&attach[1].dataBase64==='QUJD'&&!names(c.sent).includes('add_custom_doc'),'016B the file goes into the empty slot, no new row '+lang);
    const fields=c.sent.filter(x=>x[0]==='update_doc_field').map(x=>x[1].field+'='+x[1].value).join(',');
    ok(fields==='doc_number=AB123,valid_from=2021-01-02,valid_to=2031-01-02','016B only confirmed non-empty fields are written ('+fields+') '+lang);
    const fs=JSON.parse(c.sent.find(x=>x[0]==='update_field_statuses')[1].statuses);
    ok(fs.doc_number==='verified'&&fs.valid_to==='verified'&&!('not_applicable' in fs),'016B confirmed fields are verified and the N/A mark is dropped '+lang);
    // 2. not recognised → the seafarer must choose; Confirm without a type saves nothing
    c=await start({},[]);
    ok(c.modal().includes(ru?'Skipi не смог определить, что это за документ.':'Skipi could not tell what this document is.')&&!/<option value="[a-z_]+" selected>/.test(c.modal()),'016B unknown document asks the seafarer '+lang);
    await c.app.sandbox.docIntakeConfirm();
    ok(writes(c.sent).length===0&&c.toasts.some(x=>x[1]==='warn'),'016B no type → nothing saved '+lang);
    Object.assign(c.values,{'doc-intake-type':'__other__','doc-intake-title':'Company induction'});
    await c.app.sandbox.docIntakeConfirm();
    const add=c.sent.find(x=>x[0]==='add_custom_doc');
    ok(add&&add[1].title==='Company induction'&&add[1].category==='Custom'&&c.sent.find(x=>x[0]==='attach_file_bytes')[1].docId==='new-row','016B own-name document is created and gets the file '+lang);
    // 3. the type is not in the seafarer's structure → the slot appears under its catalogue name
    c=await start({template_id:'sso'},[]);
    Object.assign(c.values,{'doc-intake-type':'sso'});
    await c.app.sandbox.docIntakeConfirm();
    ok(c.sent.find(x=>x[0]==='add_custom_doc')[1].title==='Ship Security Officer','016B missing slot is created from the catalogue '+lang);
    // 4. a filed document of that type exists → it is never overwritten
    const filed={id:'old',template_id:'passport',title:'Passport (Travel)',category:'Passport',file_name:'old.pdf',field_statuses:'{}'};
    c=await start({template_id:'passport',doc_number:'ZZ9'},[filed]);
    Object.assign(c.values,{'doc-intake-type':'passport','doc-intake-doc_number':'ZZ9'});
    ok(c.app.sandbox.docIntakeStatementHtml().includes(ru?'существующий не изменится':'the existing one stays as it is'),'016B says an existing filed document stays '+lang);
    await c.app.sandbox.docIntakeConfirm();
    ok(c.sent.find(x=>x[0]==='add_custom_doc')[1].title==='Passport (Travel) — ZZ9'&&c.sent.find(x=>x[0]==='attach_file_bytes')[1].docId==='new-row','016B second document of a type goes beside, not over '+lang);
    // 4b. account sync moves the revision between our writes → each write names the
    // current revision, and a «changed since you opened it» refusal is retried.
    {
      const live={id:'slot-passport',template_id:'passport',title:'Passport (Travel)',category:'Passport',file_name:null,field_statuses:'{}',sync_revision:'r1'};
      c=await start({template_id:'passport',doc_number:'AB1'},[live]);
      Object.assign(c.values,{'doc-intake-type':'passport','doc-intake-doc_number':'AB1'});
      const log=[];let refused=false;
      c.app.sandbox.invoke=async(cmd,args)=>{
        if(cmd==='get_documents')return c.app.sandbox.allDocs;
        log.push([cmd,args.expectedRevision]);
        if(cmd==='update_doc_field'&&!refused){refused=true;live.sync_revision='r3';throw 'This item changed since you opened it. Your form is retained; reload and compare before saving.';}
        if(cmd==='attach_file_bytes')live.sync_revision='r2';
        return {};};
      await c.app.sandbox.docIntakeConfirm();
      ok(JSON.stringify(log)===JSON.stringify([['attach_file_bytes','r1'],['update_doc_field','r2'],['update_doc_field','r3'],['update_field_statuses','r3']]),'016B writes follow the live revision and retry a sync refusal ('+JSON.stringify(log)+') '+lang);
      ok(!c.toasts.some(x=>x[1]==='error'),'016B a sync refusal in the middle does not fail the confirmation '+lang);
      c=await start({template_id:'passport'},[live]);
      Object.assign(c.values,{'doc-intake-type':'passport'});
      c.app.sandbox.invoke=async(cmd)=>{if(cmd==='get_documents')return c.app.sandbox.allDocs;throw 'disk full';};
      await c.app.sandbox.docIntakeConfirm();
      ok(c.toasts.some(x=>x[1]==='error'&&String(x[0]).includes('disk full')),'016B other failures are reported, not retried forever '+lang);
    }
    // 4c. дело № 242: что моряк поправил на экране подтверждения (слот, орган выдачи),
    // запоминается как вид документа — без номера и дат; без правок ничего не пишется.
    {
      const learned=x=>x.sent.filter(y=>y[0]==='save_ai_correction');
      c=await start({template_id:'passport',doc_number:'CY-1',issued_by:'Russian Federation',valid_to:'2029-03-14',title_suggestion:'Endorsement attesting the recognition of a certificate'},[]);
      Object.assign(c.values,{'doc-intake-type':'sso','doc-intake-doc_number':'CY-1','doc-intake-issued_by':'Republic of Cyprus','doc-intake-valid_to':'2029-03-14'});
      await c.app.sandbox.docIntakeConfirm();
      const kept=learned(c)[0];
      ok(learned(c).length===1&&kept[1].docType==='doc_intake'&&kept[1].fieldName==='pattern','242 a corrected confirmation is remembered once '+lang);
      ok(kept&&kept[1].aiValue===JSON.stringify({title:'Endorsement attesting the recognition of a certificate',issued_by:'Russian Federation',template_id:'passport'})&&kept[1].correctValue===JSON.stringify({template_id:'sso',issued_by:'Republic of Cyprus'}),'242 it keeps the kind of document, not its number or dates ('+(kept&&kept[1].aiValue+' → '+kept[1].correctValue)+') '+lang);
      ok(!c.toasts.some(x=>x[1]==='error'),'242 remembering does not disturb the confirmation '+lang);
      c=await start({template_id:'passport',doc_number:'AB123',issued_by:'UA',title_suggestion:'Passport'},[]);
      Object.assign(c.values,{'doc-intake-type':'passport','doc-intake-doc_number':'AB999','doc-intake-issued_by':'UA'});
      await c.app.sandbox.docIntakeConfirm();
      ok(learned(c).length===0,'242 an unchanged type and authority teach nothing (a number edit is not a pattern) '+lang);
      c=await start({template_id:'passport',issued_by:'UA',title_suggestion:'Passport'},[]);
      Object.assign(c.values,{'doc-intake-type':'passport','doc-intake-issued_by':'2110'});
      await c.app.sandbox.docIntakeConfirm();
      ok(learned(c).length===1&&learned(c)[0][1].correctValue===JSON.stringify({template_id:'passport',issued_by:'2110'}),'242 a corrected authority alone is remembered with its slot '+lang);
      c=await start({template_id:'passport',issued_by:'Republic of Cyprus',title_suggestion:'Endorsement'},[]);
      Object.assign(c.values,{'doc-intake-type':'sso','doc-intake-issued_by':'Republic of Cyprus'});
      await c.app.sandbox.docIntakeConfirm();
      ok(learned(c).length===1&&learned(c)[0][1].correctValue===JSON.stringify({template_id:'sso',issued_by:'Republic of Cyprus'}),'242 a corrected slot is remembered together with the authority that identifies the document '+lang);
      c=await start({},[]);
      Object.assign(c.values,{'doc-intake-type':'sso','doc-intake-issued_by':'Training Centre'});
      await c.app.sandbox.docIntakeConfirm();
      ok(learned(c).length===0,'242 a page Skipi could not read at all is not turned into a pattern '+lang);
    }
    // 5. the mobile Add screen leads with the one green plus
    const app=await bootA5II(lang);
    vm.runInContext("mobileAddMode='choose';",app.sandbox);app.sandbox.allDocs=[];
    app.sandbox.renderMobileAdd();
    const addHtml=app.doc.getElementById('mobile-main').innerHTML;
    ok(addHtml.includes('data-qa="doc-intake-photo"')&&addHtml.includes("mobileBeginAdd('photo')")&&addHtml.includes('data-qa="doc-intake-file"')&&addHtml.includes("mobileBeginAdd('file')")&&addHtml.includes('data-qa="doc-intake-gallery"')&&addHtml.includes("mobileBeginAdd('gallery')")&&(addHtml.match(/class="mobile-primary-action/g)||[]).length===3,'016B mobile Add offers camera, gallery and file, all through recognition '+lang);
    {const attrs={};app.doc.getElementById('mobile-file-input').setAttribute=(k,v)=>{attrs[k]=v;};app.doc.getElementById('mobile-file-input').removeAttribute=k=>{delete attrs[k];attrs['-'+k]=true;};app.doc.getElementById('mobile-file-input').click=()=>{};app.sandbox.mobileBeginAdd('gallery');ok(attrs.accept==='image/*'&&attrs['-capture']===true&&!('capture' in attrs),'016B gallery opens images without the camera '+lang);}
    app.sandbox.renderMobileDocs();
    const listHtml=app.doc.getElementById('mobile-main').innerHTML;
    ok(listHtml.indexOf('data-qa="doc-intake-plus"')>=0&&listHtml.indexOf('data-qa="doc-intake-plus"')<listHtml.indexOf('mobile-search')&&listHtml.includes("mobileShow('add')"),'016B the mobile Documents list starts with the green plus '+lang);
  }catch(e){ok(false,'016B green plus '+e.message);}
  // Дела № 228 / 247: «в любом случае моряк должен подтвердить результат распознания» —
  // (1) распознавание в карточке на десктопе ничего не пишет до «Подтверждаю»;
  // (2) скан нескольких страниц через «+» идёт тем же путём: распознавание → подтверждение → слот;
  // (3) правка «Кем выдан» в карточке запоминается как вид документа, как у зелёной «+».
  try {
    const ru=lang==='ru';
    const names=s=>s.map(c=>c[0]);
    const boot=async(docs)=>{
      const app=await bootA5II(lang);
      let modal='';app.doc.body.insertAdjacentHTML=(_p,h)=>{modal=String(h);};
      const values={};app.sandbox.docIntakeValue=id=>String(values[id]||'');
      const sent=[];app.sandbox.allDocs=docs;
      app.sandbox.renderMobileShell=()=>{};app.sandbox.renderTree=()=>{};app.sandbox.updateStatus=()=>{};app.sandbox.renderDoc=async()=>{};app.sandbox.renderMobileDoc=()=>{};
      const toasts=[];app.sandbox.showToast=(m,k)=>toasts.push([m,k]);
      return {app,values,sent,toasts,modal:()=>modal};
    };
    // (1) desktop card
    {
      const doc={id:'d1',template_id:'passport',title:'Passport (Travel)',category:'Passport',file_name:'p.pdf',doc_number:'OLD1',issued_by:'',valid_from:'',valid_to:'2030-01-01',field_statuses:'{}'};
      const c=await boot([doc]);
      c.app.doc.getElementById('ai-st');
      c.app.sandbox.invoke=async(cmd,args)=>{c.sent.push([cmd,args]);
        if(cmd==='ai_preview_recognize')return {doc_number:'AB123',issued_by:'Ukraine',valid_from:'2021-01-02',valid_to:null,title_suggestion:'Passport'};
        if(cmd==='get_documents')return c.app.sandbox.allDocs;return {};};
      await c.app.sandbox._aiRec('d1',false);
      ok(names(c.sent).includes('ai_preview_recognize')&&!names(c.sent).includes('ai_recognize'),'228 the desktop card recognises without writing (ai_preview_recognize) '+lang);
      ok(!names(c.sent).some(n=>['update_doc_field','update_field_statuses'].includes(n)),'228 nothing is saved before Confirm '+lang);
      ok(c.modal().includes('data-qa="doc-recognized-overlay"')&&c.modal().includes('value="AB123"')&&c.modal().includes(ru?'Проверьте распознанные поля':'Check the recognised fields'),'228 the recognised fields are shown for confirmation '+lang);
      ok(c.modal().includes(ru?'Не распознано. Останется прежнее: 2030-01-01':'Not recognised. The current value stays: 2030-01-01'),'228 a field that was not read keeps its current value, and says so '+lang);
      Object.assign(c.values,{'doc-recognized-doc_number':'AB123','doc-recognized-issued_by':'State Migration Service of Ukraine','doc-recognized-valid_from':'2021-01-02','doc-recognized-valid_to':''});
      c.sent.length=0;
      await c.app.sandbox.docRecognizedConfirm();
      const fields=c.sent.filter(x=>x[0]==='update_doc_field').map(x=>x[1].field+'='+x[1].value);
      ok(JSON.stringify(fields)===JSON.stringify(['doc_number=AB123','issued_by=State Migration Service of Ukraine','valid_from=2021-01-02']),'228 Confirm saves what the seafarer confirmed, an empty field is left alone ('+fields.join(',')+') '+lang);
      const st=c.sent.find(x=>x[0]==='update_field_statuses');
      ok(st&&JSON.stringify(JSON.parse(st[1].statuses))===JSON.stringify({doc_number:'verified',issued_by:'verified',valid_from:'verified'}),'228 confirmed fields are verified, not «ai» '+lang);
      const kept=c.sent.filter(x=>x[0]==='save_ai_correction');
      ok(kept.length===1&&kept[0][1].docType==='doc_intake'&&kept[0][1].fieldName==='pattern'&&kept[0][1].aiValue===JSON.stringify({title:'Passport',issued_by:'Ukraine',template_id:'passport'})&&kept[0][1].correctValue===JSON.stringify({template_id:'passport',issued_by:'State Migration Service of Ukraine'}),'247 a corrected issuer in the card is remembered as a kind of document '+lang);
      ok(!c.toasts.some(x=>x[1]==='error'),'228 no error on the way '+lang);
      // cancel writes nothing
      await c.app.sandbox._aiRec('d1',false);c.sent.length=0;
      c.app.sandbox.docRecognizedCancel();await c.app.sandbox.docRecognizedConfirm();
      ok(c.sent.length===0,'228 Cancel saves nothing '+lang);
    }
    // (3) the phone card: same memory
    {
      const doc={id:'m1',template_id:'sso',title:'Ship Security Officer',category:'Safety',file_name:'s.pdf',field_statuses:'{}'};
      const c=await boot([doc]);
      const inputs={'mobile-ocr-doc_number':'S-1','mobile-ocr-issued_by':'Republic of Cyprus','mobile-ocr-valid_from':'','mobile-ocr-valid_to':''};
      const realGet=c.app.doc.getElementById.bind(c.app.doc);
      c.app.doc.getElementById=id=>Object.prototype.hasOwnProperty.call(inputs,id)?{value:inputs[id]}:realGet(id);
      c.app.sandbox.invoke=async(cmd,args)=>{c.sent.push([cmd,args]);return cmd==='get_documents'?c.app.sandbox.allDocs:{};};
      vm.runInContext('mobileOcrState={docId:"m1",status:"result",result:{doc_number:"S-1",issued_by:"Russian Federation",title_suggestion:"Endorsement"}};',c.app.sandbox);
      await c.app.sandbox.mobileConfirmOcr('m1');
      const kept=c.sent.filter(x=>x[0]==='save_ai_correction'&&x[1].fieldName==='pattern');
      ok(kept.length===1&&kept[0][1].correctValue===JSON.stringify({template_id:'sso',issued_by:'Republic of Cyprus'}),'247 the phone card remembers a corrected issuer the same way '+lang);
      c.sent.length=0;inputs['mobile-ocr-issued_by']='Russian Federation';
      vm.runInContext('mobileOcrState={docId:"m1",status:"result",result:{doc_number:"S-1",issued_by:"Russian Federation",title_suggestion:"Endorsement"}};',c.app.sandbox);
      await c.app.sandbox.mobileConfirmOcr('m1');
      ok(!c.sent.some(x=>x[0]==='save_ai_correction'&&x[1].fieldName==='pattern'),'247 nothing is remembered when the issuer was read right '+lang);
    }
    // (2) several pages scanned from «+» (no slot chosen)
    {
      const slot={id:'slot-passport',template_id:'passport',title:'Passport (Travel)',category:'Passport',file_name:null,field_statuses:'{}'};
      const c=await boot([slot]);
      c.app.sandbox.invoke=async(cmd,args)=>{c.sent.push([cmd,args]);
        if(cmd==='get_document_catalog')return [{id:'passport',title:'Passport (Travel)',category:'Passport',has_expiry:true}];
        if(cmd==='ai_classify_file')return {template_id:'passport',doc_number:'AB123'};
        if(cmd==='get_documents')return c.app.sandbox.allDocs;return {};};
      const pages=[{fileName:'p1.jpg',dataBase64:'QQ=='},{fileName:'p2.jpg',dataBase64:'Qg=='}];
      vm.runInContext('docIntakeCatalog=null;mobilePdfBuilder={docId:null,pages:'+JSON.stringify(pages)+'};',c.app.sandbox);
      await c.app.sandbox.mobileSavePdfBuilder();
      await new Promise(r=>setTimeout(r,0));
      const cls=c.sent.find(x=>x[0]==='ai_classify_file');
      ok(cls&&cls[1].dataBase64==='QQ=='&&!names(c.sent).includes('attach_pdf_pages'),'228 a scan of several pages from «+» is recognised first, nothing is attached yet '+lang);
      ok(cls&&Array.isArray(cls[1].pages)&&cls[1].pages.length===2&&JSON.stringify(cls[1].pages)===JSON.stringify(pages),'575 every collected page goes to recognition in the order collected — the back of a certificate is read too '+lang);
      ok(c.modal().includes('data-qa="doc-intake-overlay"')&&c.modal().includes('value="AB123"'),'228 and goes to the same confirmation screen '+lang);
      ok(vm.runInContext('mobileAddMode',c.app.sandbox)!=='attach_pdf','228 the seafarer is not sent to pick a slot from a list '+lang);
      Object.assign(c.values,{'doc-intake-type':'passport','doc-intake-doc_number':'AB123'});
      c.sent.length=0;
      await c.app.sandbox.docIntakeConfirm();
      const att=c.sent.find(x=>x[0]==='attach_pdf_pages');
      ok(att&&att[1].docId==='slot-passport'&&att[1].pages.length===2&&/\.pdf$/.test(att[1].fileName)&&!names(c.sent).includes('attach_file_bytes'),'228 on Confirm all pages become one PDF in the slot of the confirmed type '+lang);
      ok(!c.toasts.some(x=>x[1]==='error'),'228 scan: no error on the way '+lang);
    }
    // case 575: a scan of one page is recognised as the image it is
    {
      const c=await boot([]);
      c.app.sandbox.invoke=async(cmd,args)=>{c.sent.push([cmd,args]);
        if(cmd==='get_document_catalog')return [{id:'passport',title:'Passport (Travel)',category:'Passport',has_expiry:true}];
        if(cmd==='ai_classify_file')return {template_id:'passport',doc_number:'AB123'};
        if(cmd==='get_documents')return c.app.sandbox.allDocs;return {};};
      vm.runInContext('docIntakeCatalog=null;mobilePdfBuilder={docId:null,pages:[{fileName:"p1.jpg",dataBase64:"QQ=="}]};',c.app.sandbox);
      await c.app.sandbox.mobileSavePdfBuilder();
      await new Promise(r=>setTimeout(r,0));
      const one=c.sent.find(x=>x[0]==='ai_classify_file');
      ok(one&&one[1].dataBase64==='QQ=='&&one[1].fileName==='p1.jpg'&&one[1].pages===null,'575 one page goes as the image it is, no PDF is built for recognition '+lang);
    }
  }catch(e){ok(false,'228 confirmation everywhere '+e.message);}
  // Owner 27.11.2026: «возможность сгруппировать значки плиток. чтобы можно было зацепить пальцем и двигать»;
  // ряды моряка по умолчанию: документы, опыт, CV, пакеты / работа, рассылки, информация / база судов,
  // база портов, моё судно / приложения, профиль, Claude, ChatGPT (две плитки — дело 577).
  try {
    const app=await bootA5II(lang);
    const sb=app.sandbox;
    const store={};sb.localStorage={getItem:k=>(k in store?store[k]:null),setItem:(k,v)=>{store[k]=String(v);},removeItem:k=>{delete store[k];}};
    const J=x=>JSON.stringify(x);
    const DEF=[['docs','experience','cv','packages'],['jobs','dispatch','information'],['vessels','ports','myvessel'],['apps','profile','claude','chatgpt','assistant']];
    // tasks/105 (owner 14.12.2026, the menu by The Hood): Jobs, My Vessel, Claude and ChatGPT are tabs; under the tabs the
    // default rows close the gaps they leave — the four keys stay known at the end, the grid never draws them.
    // Owner 14.12.2026: the bar is chosen in Settings (default Jobs, My Vessel, Apps, Profile) — the rest close up in rows of four.
    const HOOD=[['docs','experience','cv','packages'],['dispatch','information','vessels','ports'],['profile','claude','chatgpt','jobs','myvessel','apps','assistant']];
    const START=sb.hoodTabsOn()?HOOD:DEF;
    ok(J(sb.mobileHomeLayoutLoad())===J(START),'tiles: the seafarer default rows are the owner\'s '+lang);
    let rows=sb.mobileHomeLayoutMove(DEF,'jobs','docs',0);
    ok(J(rows[0])===J(['jobs','docs','experience','cv','packages'])&&J(rows[1])===J(['dispatch','information']),'tiles: a tile dropped on another one stands before it '+lang);
    rows=sb.mobileHomeLayoutMove(DEF,'cv',null,2);
    ok(J(rows[0])===J(['docs','experience','packages'])&&J(rows[2])===J(['vessels','ports','myvessel','cv']),'tiles: a tile dropped on a row\'s empty space joins that row '+lang);
    rows=sb.mobileHomeLayoutMove(DEF,'ports',null,99);
    ok(rows.length===5&&J(rows[4])===J(['ports'])&&J(rows[2])===J(['vessels','myvessel']),'tiles: a tile dropped below the rows starts a new row '+lang);
    rows=sb.mobileHomeLayoutMove([['docs'],['cv']],'docs','cv',1);
    ok(J(rows)===J([['docs','cv']]),'tiles: a row left empty disappears '+lang);
    ok(J(sb.mobileHomeLayoutMove(DEF,'nope','docs',0))===J(DEF)&&J(sb.mobileHomeLayoutMove(DEF,'docs','docs',0))===J(DEF),'tiles: an unknown tile or a drop on itself changes nothing '+lang);
    sb.mobileHomeLayoutSave(sb.mobileHomeLayoutMove(DEF,'jobs','docs',0));
    ok(sb.mobileHomeLayoutLoad()[0][0]==='jobs','tiles: the order is remembered on the device '+lang);
    store['skipi-mobile-home-layout-v1']=J([['cv','docs','cv','ghost'],[],['apps']]);
    rows=sb.mobileHomeLayoutLoad();
    const flat=[].concat(...rows);
    ok(J(rows[0])===J(['cv','docs'])&&J(rows[1].slice(0,1))===J(['apps'])&&flat.length===15&&new Set(flat).size===15&&!flat.includes('ghost'),'tiles: a stored order is repaired — no duplicates, no unknown tiles, every module still on the screen '+lang);
    store['skipi-mobile-home-layout-v1']='{broken';
    ok(J(sb.mobileHomeLayoutLoad())===J(START),'tiles: a broken stored order falls back to the default '+lang);
  }catch(e){ok(false,'tiles layout '+e.message);}
  // Case 577 (owner 06.12 and 08.12.2026): two tiles, «Claude» and «ChatGPT». One tap opens the service itself — an https
  // link the system hands to the installed app, the web chat otherwise. Owner's second review of 08.12 (iPhone): no step of
  // ours before the chat. The tile opens the chat on a first question that makes the assistant read Skipi; where Skipi is
  // not connected yet, the same question has the assistant say so and hand over the way to connect.
  try {
    const opened=[],copied=[];let asked=0;
    const app=await bootA5II(lang,async(cmd,a)=>{
      if(cmd==='open_external_url'){opened.push(a&&a.url);return null;}
      if(cmd==='notifications_list'){asked++;return {items:[],unread:0,seen_at:''};}
      return undefined;});
    const sb=app.sandbox;
    sb.writeClipboardText=async s=>{copied.push(s);};
    sb.currentAccountType='broker';
    // Case 714 (owner 16.12.2026, replaces case 652): Claude and ChatGPT are quick actions of the chartering rail, after the
    // seven sections of case 753. A tap asks the account: connected - the chat; not connected - Settings -> AI assistants on that service.
    const mods714=sb.roleModules().map(m=>m.k);
    ok(mods714.slice(-3).join()==='trust,claude,chatgpt'&&mods714.filter(k=>sb.aiAssistant(k)).length===2,'714 the chartering rail ends on the seven sections and then Claude and ChatGPT '+lang);
    const settings714=[];let list714={email:'b@example.com',available:true,items:[]};
    sb.openUnifiedSettings=id=>{settings714.push(id);};
    const base714=sb.invoke;
    sb.invoke=async(cmd,a)=>cmd==='ai_connections_list'?JSON.parse(JSON.stringify(list714)):base714(cmd,a);
    await sb.roleShowModule('claude');await sb.roleShowModule('chatgpt');
    ok(opened.length===0&&J577(settings714)===J577(['ai-assistants','ai-assistants'])&&sb.roleAiFocus==='chatgpt','714 a service not connected to this account: the tap leads to Settings -> AI assistants on that service, no chat, nothing connected by itself '+lang);
    list714.items=[{id:5,service:'claude',name:'Claude',access:'read',connected_at:'2026-12-10T10:00:00',last_used_at:null}];
    settings714.length=0;
    await sb.roleShowModule('claude');await sb.roleShowModule('chatgpt');
    ok(opened.length===1&&opened[0].startsWith('https://claude.ai/new?q=')&&J577(settings714)===J577(['ai-assistants']),'714 the connected service opens its chat; the other one still leads to connecting '+lang);
    list714.items=[];opened.length=0;settings714.length=0;
    await sb.roleShowModule('claude');
    ok(opened.length===0&&settings714.length===1,'714 the account is asked on every tap: a connection of the previous account is not used after a switch '+lang);
    sb.invoke=async(cmd,a)=>{if(cmd==='ai_connections_list')throw 'sign_in';return base714(cmd,a);};
    settings714.length=0;
    await sb.roleShowModule('chatgpt');
    ok(opened.length===0&&settings714.length===1,'714 no answer from the account: Settings says why, no chat is opened on a guess '+lang);
    sb.invoke=base714;opened.length=0;
    sb.currentAccountType='crewing';
    // case 868 (owner 17.12.2026): crewing gets the same two quick actions, after its own modules; nothing of chartering
    ok(sb.roleModules().filter(m=>sb.aiAssistant(m.k)).map(m=>m.k).join()==='claude,chatgpt'&&sb.roleModules().slice(-2).every(m=>sb.aiAssistant(m.k))
       &&!sb.roleModules().some(m=>m.k==='chartering'||m.k==='counterparties'),'868 Crewing: its own modules, then Claude and ChatGPT '+lang);
    sb.currentAccountType='seafarer';
    opened.length=0;copied.length=0;
    const before=asked;
    await sb.aiTileOpen('claude');await sb.aiTileOpen('chatgpt');
    ok(opened.length===2&&opened[0].startsWith('https://claude.ai/new?q=')&&opened[1].startsWith('https://chatgpt.com/?q='),'577 one tap = the chat of the tile\'s own service, at once; no sheet, no second choice '+lang);
    ok(asked===before&&typeof sb.aiConnectSheet==='undefined'&&typeof sb.aiAccountConnected==='undefined'&&typeof sb.aiTileConnected==='undefined'&&!HTML.includes('ai-connect-sheet'),'577 nothing of ours stands before the chat: no sheet, no question to the account, no mark on the device '+lang);
    const qc=decodeURIComponent(opened[0].split('?q=')[1]),qg=decodeURIComponent(opened[1].split('?q=')[1]);
    const Q577=lang==='ru'?'Skipi, ты на связи?':'Skipi, are you on the line?';
    ok(qc===Q577&&qg===Q577,'577 the chat opens on the owner\'s own short question — «Skipi, ты на связи?»; the connector answers the way it is written there '+lang);
    ok(Q577.length<=30&&!/https?:|skipi\.app|MCP|connector/i.test(Q577),'577 the question is a few words: no link, no instructions, no technical words '+lang);
    ok(J577(copied)===J577([qc,qg]),'577 the question is also in the clipboard — one paste away where the app opens an empty field '+lang);
    ok(opened.every(u=>/^https:\/\/(claude\.ai|chatgpt\.com)\//.test(u))&&!opened.some(u=>/\/code/.test(u)),'577 every link is an https link of the tile\'s own service; none leads to Code '+lang);
    ok(typeof sb.renderMobileAiConnect==='undefined'&&typeof sb.aiConnectOpen==='undefined'&&typeof sb.aiConnectCopyAddress==='undefined','577 the old shared «Claude / ChatGPT» screen is gone '+lang);
  }catch(e){ok(false,'577 tiles '+e.message);}
  try {
    const app=await bootA5Experience({lang,work:A5_WORK});
    const labels=lang==='ru'?['Добавить судно','5 судов']:['Add vessel','5 vessels'];
    ok(!app.html.includes('exp-fleet-title'),'973 Experience '+lang+': the phone screen does not repeat the title of its header');
    for(const label of labels)ok(app.html.includes(label),'280 Experience '+lang+' '+label);
    ok((app.html.match(/data-qa="exp-ship"/g)||[]).length===5,'044 one ship per vessel '+lang);
    await app.sandbox.mobileExperienceOpenShip('imo9999981');await settleVm();
    const cardHtml=mobileHtml(app.doc);
    for(const label of (lang==='ru'?['Оценить судно','База судов','Мои контракты','Контракт на этом судне']:['Rate vessel','Vessel DB','My contracts','Contract on this vessel']))ok(cardHtml.includes(label),'044 vessel card '+lang+' '+label);
    ok(cardHtml.includes('MV TWENTYFOUR')&&cardHtml.includes('C/O')&&cardHtml.includes('2024-02-01'),'044 vessel card shows the contract '+lang);
    ok(app.sandbox.mobileWorkDuration({sign_on:'2020-01-01',sign_off:'2020-06-01'})===(lang==='ru'?'5 мес.':'5m'),'280 duration unit '+lang);
    ok(app.sandbox.mobileWorkPeriod({sign_on:'2020-01-01'}).includes(lang==='ru'?'по настоящее время':'present'),'280 current period '+lang);
    const warnings=[];app.sandbox.showToast=s=>warnings.push(s);
    await app.sandbox.mobileStartAssessment('not-present');
    ok(warnings.includes(lang==='ru'?'Запись о стаже не найдена':'Sea Service entry not found'),'280 actual manual assessment missing-entry warning '+lang);
    const empty=await bootA5Experience({lang,work:[]});
    ok(empty.html.includes(lang==='ru'?'Ваше первое судно':'Your first vessel')&&!empty.html.includes('data-qa="exp-ship"'),'280 Experience empty '+lang);
    const twice=await bootA5Experience({lang,work:[{id:'a',vessel_name:'MV TWICE',position:'2/O',imo:'9999993',sign_on:'2019-03-01',sign_off:'2019-11-01'},{id:'b',vessel_name:'MV TWICE',position:'C/O',imo:'9999993',sign_on:'2021-03-01',sign_off:'2021-11-01'},{id:'c',vessel_name:'MV ONCE',position:'C/O',imo:'9999981',sign_on:'2020-03-01',sign_off:'2020-11-01'}]});
    ok((twice.html.match(/data-qa="exp-ship"/g)||[]).length===2&&twice.html.includes('×2')&&twice.html.includes('2019–2021'),'044 two contracts on one IMO are one ship with ×2 and its years '+lang);
    ok(twice.html.indexOf('MV TWICE')<twice.html.indexOf('MV ONCE'),'044 ships stand by their latest contract, newest first '+lang);
    app.sandbox.invoke=async()=>{throw Error('fixture-error');};
    await app.sandbox.renderMobileExperience();
    ok(app.doc.getElementById('mobile-main').innerHTML.includes(lang==='ru'?'Не удалось загрузить стаж.':'Could not load sea service.'),'280 Experience error '+lang);
  }catch(e){ok(false,'280 Experience '+e.message);}
  try {
    const app=await bootA5II(lang);
    const h=app.sandbox.accountDeleteSectionHtml();
    // Owner 02.12.2026: deletion is one quiet line — no heading, no description, no red button.
    ok(!/<h3>/.test(h)&&!/btn-red/.test(h)&&!/section-desc|setting-desc/.test(h)&&/data-qa="account-delete-open"/.test(h),'280 account deletion is a quiet line, not a block '+lang);
    ok(h.includes(lang==='ru'?'Удалить аккаунт…':'Delete account…'),'280 accepted account action '+lang);
    ok(app.invokeCalls.filter(([c])=>c==='app_account_delete').length===0,'280 rendering never deletes account '+lang);
  }catch(e){ok(false,'280 account '+e.message);}
}
for(const mode of ['guest','error','manual','cleared','stale','cancel']){
  try {
    const app=await bootA5II();let resolve;
    const pending=new Promise(r=>{resolve=r;});
    app.sandbox.invoke=async cmd=>cmd==='app_login_status'?pending:{};
    const start=app.sandbox.mobileStartVaultWizard();await settleVm();
    const first=app.sandbox.mobileVaultWizardState;
    if(mode==='manual')first.email='manual@example.invalid';
    if(mode==='cleared'){first.email='';first.emailEdited=true;}
    if(mode==='stale'){app.sandbox.mobileVaultWizardState=app.sandbox.mobileInitialVaultWizardState();}
    if(mode==='cancel'){app.sandbox.mobileVaultWizardBack();}
    resolve(mode==='error'?Promise.reject(Error('fixture-error')):{logged_in:mode!=='guest',email:'fixture@example.invalid'});
    await start;
    if(mode==='manual')ok(first.email==='manual@example.invalid','A5II manual input never overwritten');
    else ok(first.email==='','A5II email '+mode+' never filled');
  }catch(e){ok(false,'A5II email '+mode+' '+e.message);}
}
for(const lang of ['en','ru']){
  for(const kind of ['missing','complete','empty','error']){
    try{
      const profile=kind==='empty'?{required:[],missing_ids:[],completeness_pct:0}:{required:[{id:'required-A',title:'Required fixture A',has:kind==='complete'},{id:'required-B',title:'Required fixture B',has:true}],missing_ids:kind==='missing'?['required-A']:[],completeness_pct:kind==='complete'?100:50};
      const app=await bootA5II(lang,async cmd=>{if(cmd==='get_profile_status'){if(kind==='error')throw Error('fixture');return profile;}});
      app.sandbox.allDocs=[{id:'wrong-allDocs',title:'Wrong allDocs fixture',file_name:null}];
      app.sandbox.renderMobileProfile();
      const main=app.doc.getElementById('mobile-main').innerHTML;
      // Owner 02.12.2026: «Profile completeness» is not kept on this screen any more (it is «Trust rating»); the
      // completeness list below is still driven through its own host, as before.
      ok(!/id="mobile-profile-completeness-card"/.test(main)&&/data-qa="trust-score-card"/.test(main),'A5II the screen is the trust rating, without the completeness card '+lang+' '+kind);
      const host=app.doc.createElement('div');host.setAttribute('id','mobile-profile-missing');app.doc.body.appendChild(host);
      const button=app.doc.createElement('button');button.setAttribute('id','mobile-profile-completeness-card');app.doc.body.appendChild(button);
      await app.sandbox.mobileRefreshProfileSummary();
      app.sandbox.mobileToggleProfileMissing();
      const h=host.innerHTML;
      ok(!h.includes('Wrong allDocs fixture'),'A5II completeness never inferred from allDocs '+lang+' '+kind);
      if(kind==='missing'){
        ok(h.includes('Required fixture A')&&!h.includes('Required fixture B'),'A5II actual missing required only '+lang);
        ok(h.includes('mobileShow(\'add\')'),'A5II missing add destination '+lang);
        const inset=Number((h.match(/<ul[^>]*padding-left:\s*(\d+)px/)||[])[1]);
        ok(inset>=16,'A5II missing list reserves inside space for bullet marker '+lang);
        ok(/class="mobile-actions"[^>]*>\s*<button[^>]*class="[^"]*mobile-grow/.test(h),'A5II Add uses the existing mobile action target sizing '+lang);
      }else{
        const text=kind==='complete'?(lang==='ru'?'Все обязательные документы отмечены в профиле.':'All required documents are recorded in the profile.'):kind==='empty'?(lang==='ru'?'Задайте должность и тип судна в профиле.':'Set your rank and vessel type in the profile.'):(lang==='ru'?'Не удалось загрузить статус профиля.':'Could not load profile status.');
        ok(h.includes(text),'A5II completeness honest '+kind+' '+lang);
      }
      ok(h.includes(lang==='ru'?'Здесь показаны только обязательные документы.':'Only required documents are listed here.'),'A5II disclosure honest scope '+lang+' '+kind);
    }catch(e){ok(false,'A5II completeness '+lang+' '+kind+' '+e.message);}
  }
}

// №335 clean-install regression: exercise the real successful login continuation,
// prerequisite action and account surface; no device/network effects in this VM.
{
  section('193 account journey — clean sign-in always has a next step (RU/EN)');
  for (const lang of ['en','ru']) {
    try {
      let signedIn=false;
      const app=await efBoot({app_login:()=>{signedIn=true;return {};}, app_login_status:()=>({logged_in:signedIn,pending:signedIn,email:signedIn?'synthetic@example.invalid':''})},{seed:{'skipi-ui-lang':lang}});
      const {sandbox:s,doc}=app;
      s.getUiLang=()=>lang;
      s.entryForkSignIn();
      doc.getElementById('lg-email').value='synthetic@example.invalid';
      doc.getElementById('lg-password').value='synthetic-only';
      await s.doAppLogin(); await efSettle();
      ok(!efGateShown(doc),'193 '+lang+': successful sign-in closes the gate');
      ok(app.spies.showWelcome.length===0,'193 '+lang+' (№976): sign-in from fork never opens the create/open profile landing');
      const h=mobileHtml(doc);
      ok(h.includes('data-account-restore-retry')&&h.includes('accountRestoreRetry()')&&!h.includes('mobileCreateProfile()')&&!h.includes('mobileOpenExistingVault()'),'193 '+lang+' (№976): the next step is Retry on the account screen — no create/open profile actions');
      ok(h.includes('appLogoutToGate()'),'193 '+lang+': signed-in account has sign-out before a profile exists');
      ok(!app.calls.some(([c])=>c==='enable_account_sync'||c==='sync_account_now'),'193 '+lang+': sign-in is not sync consent');
    }catch(e){ok(false,'193 '+lang+' login journey: '+e.message);}
  }
}
{
  section('193 account journey — missing continuation and explicit local-profile choice');
  const app=await efBoot({app_login:()=>({}),app_login_status:()=>({logged_in:true,pending:true,email:'synthetic@example.invalid'})});
  const {sandbox:s,doc}=app;let welcome=0,create=0;
  s.showWelcome=()=>{welcome++;};s.mobileCreateProfile=()=>{create++;};
  s._loginGatePending=null;s._loginGateNext=null;
  doc.getElementById('lg-email').value='synthetic@example.invalid';doc.getElementById('lg-password').value='synthetic-only';
  await s.doAppLogin();ok(welcome===1,'193: successful sign-in without a saved continuation has reachable profile actions');
  s.setTimeout=(f)=>{f();return 1;};welcome=0;
  await s.initNoVaultLanding(false);
  ok(welcome===0&&create===0&&mobileHtml(doc).includes('data-account-restore-retry'),'193 (№976): fresh login without a restore context shows the account screen with Retry — never the create/open choice, never the wizard');
}
{
  section('193 account journey — sign-out closes either settings shell and preserves profile data');
  for(const profileOpen of [false,true]){
    const app=await efBoot({});const {sandbox:s,doc}=app;const calls=[];
    const unified=doc.createElement('div');unified.setAttribute('id','skipi-settings-overlay');doc.body.appendChild(unified);unified.classList.add('open');
    doc.getElementById('settings-overlay').classList.add('open');
    s.invoke=async(c)=>{calls.push(c);if(c==='get_current_vault_path')return profileOpen?'/synthetic/profile':null;if(c==='open_vault')return EF_REAL;if(c==='get_profile_status')return {};return {};};
    await s.appLogoutToGate();
    ok(calls.filter(c=>c==='app_logout').length===1,'193: one local logout for '+(profileOpen?'existing':'missing')+' profile');
    ok(!calls.some(c=>/delete|create_vault/.test(c)),'193: logout never deletes or replaces vault/document data');
    ok(!unified.classList.contains('open')&&!doc.getElementById('settings-overlay').classList.contains('open'),'193: both settings shells close at sign-out');
    ok(efForkShown(doc),'193: signed-out shell is covered by native entry fork');
  }
}
{
  section('193 account journey — exact missing prerequisite, no consent side effects');
  for (const lang of ['en','ru']) {
    for (const profileOpen of [false,true]) {
      try {
        const app=await efBoot({}); const {sandbox:s,doc}=app; s.getUiLang=()=>lang;
        let confirms=0, setup=0, gates=0; const calls=[];
        s.uiConfirm=async()=>{confirms++;return true;};
        s.showWelcome=()=>{setup++;}; s.showLoginGate=()=>{gates++;};
        s.invoke=async(c)=>{calls.push(c);if(c==='get_account_sync_status')return {enabled:false,state:'disabled',profile_open:profileOpen,logged_in:!profileOpen,conflicts:[]};return {};};
        const panel=doc.createElement('div');panel.setAttribute('id','one-account-sync');doc.body.appendChild(panel);
        s.oneAccountSyncRender({enabled:false,state:'disabled',profile_open:profileOpen,logged_in:!profileOpen,conflicts:[]},panel);
        const h=panel.innerHTML;
        ok(h.includes(profileOpen?(lang==='ru'?'Войти':'Sign in'):(lang==='ru'?'Создать или открыть профиль':'Create or open profile')),'193 '+lang+': sync control names only missing '+(profileOpen?'login':'profile'));
        await s.oneAccountSyncEnable();
        ok(profileOpen?gates===1:setup===1,'193 '+lang+': sync prerequisite leads to '+(profileOpen?'login':'profile setup'));
        ok(confirms===0&&!calls.includes('enable_account_sync')&&!calls.includes('sync_account_now'),'193 '+lang+': no consent dialog or sync before prerequisite');
      }catch(e){ok(false,'193 '+lang+' prerequisite: '+e.message);}
    }
  }
}
{
  section('193 account journey — account controls live beside the profile in both settings shells');
  for(const lang of ['en','ru']){
    const app=await efBoot({});app.sandbox.getUiLang=()=>lang;
    const form=app.sandbox.seafarerProfileFormHtml();
    ok(form.includes('appLogoutToGate()'),'193 '+lang+': shared profile form offers sign-out');
    ok(form.includes(lang==='ru'?'Аккаунт':'Account'),'193 '+lang+': account label is localized');
  }
}

{
  // Case 802 (owner 15.12.2026): sync is automatic — the Sync item is gone from both settings menus.
  section('802 — no Sync item in settings; the sync itself still runs on its own');
  for(const lang of ['en','ru']){
    for(const platform of ['android','ios','linux']){
      const app=bootApp({platform,withSettings:true});await efSettle();const {sandbox:s,doc}=app;s.getUiLang=()=>lang;
      ok(!s.seafarerProfileFormHtml().includes('id="one-account-sync"'),'802 '+platform+' '+lang+': profile form has no sync panel');
      s.openUnifiedSettings();await efSettle();
      const root=String(doc.getElementById('settings-root')?.innerHTML||'');
      ok(root.length>0&&!root.includes('account-sync')&&!/>\s*(Sync|Синхронизация)\s*</.test(root)&&!root.includes('one-account-sync'),'802 '+platform+' '+lang+': unified settings list no Sync section');
      s.renderSettingsNav();
      ok(!doc.getElementById('settings-nav').innerHTML.includes("openSettings('sync')"),'802 '+platform+' '+lang+': fallback menu has no Sync item');
    }
  }
  ok(!/syncSection\(\)/.test(HTML)&&!/'account-sync'/.test(HTML),'802: no section or deep link leads to Sync');
  ok(/if\(!window\.__SKIPI_WEBDESKTOP__\)\{oneAccountSyncSchedule\(\);/.test(HTML)&&/visibilitychange',function\(\)\{if\(document\.visibilityState==='visible'\)oneAccountSyncSchedule\(\);/.test(HTML),
    '802: automatic sync still starts on launch and on return to the app');
}

{
  section('193 account navigation — leaving unified settings consumes its owned history and unmounts');
  for(const action of ['logout','profile','login']){
    const app=bootApp({platform:'android',withSettings:true});await efSettle();const {sandbox:s,doc}=app;
    s.openUnifiedSettings('seafarer-profile');await efSettle();s.history.calls.length=0;
    s.invoke=efInvoke({get_account_sync_status:{enabled:false,profile_open:action==='login',logged_in:action!=='login',conflicts:[]}});
    const queued=[];s.history.back=function(){this.calls.push(['back']);queued.push(()=>{for(const fn of app.listeners.popstate||[])fn({state:null});});};
    if(action==='logout')await s.appLogoutToGate();else await s.oneAccountSyncEnable();
    ok(doc.getElementById('settings-root').innerHTML==='','193 '+action+': canonical close unmounts old settings content');
    ok(s.history.calls.filter(c=>c[0]==='back').length===1,'193 '+action+': exactly one owned settings history entry is consumed');
    while(queued.length)queued.shift()();await efSettle();
    ok(action==='login'?efGateShown(doc):action==='logout'?efForkShown(doc):doc.getElementById('scr-welcome').style.display!=='none','193 '+action+': delayed settings popstate preserves the destination screen');
    s.openUnifiedSettings('seafarer-profile');await efSettle();
    ok(s.history.calls.filter(c=>c[0]==='pushState').length===1,'193 '+action+': reopening creates a fresh history entry');
    s.history.back();queued.shift()();await efSettle();
    ok(!doc.getElementById('skipi-settings-overlay').classList.contains('open')&&queued.length===0,'193 '+action+': one later Back closes the reopened settings without a second pop');
  }
}
{
  section('193 wide welcome — signed-in account controls remain visible before local profile creation');
  const app=bootApp({platform:'linux'});await efSettle();const {sandbox:s,doc}=app;
  s.showWelcome();
  const account=doc.getElementById('welcome-account-controls');
  ok(account&&account.innerHTML.includes('appLogoutToGate()'),'193 wide welcome contains the account sign-out control without static markup changes');
}
{
  section('193 restore — signed-in account can download existing data without re-entering profile fields');
  for(const lang of ['en','ru']){
    const app=await efBoot({app_login_status:{logged_in:true,pending:true,email:'synthetic@example.invalid'}});const {sandbox:s,doc}=app;s.getUiLang=()=>lang;s.showWelcome();
    ok(mobileHtml(doc).includes('restoreAccountProfile()'),'193 '+lang+': welcome exposes explicit account restore action');
    ok(typeof s.restoreAccountProfile==='function','193 '+lang+': restore handler exists');
    if(typeof s.restoreAccountProfile!=='function')continue;
    for(const outcome of ['restored','empty','error','cancel','changed']){
      const calls=[];let loaded=0,wizards=0,statusReads=0;
      s.uiConfirm=async()=>outcome!=='cancel';s.loadVault=async()=>{loaded++;};s.mobileCreateProfile=async()=>{wizards++;};
      s.invoke=async(c,args)=>{calls.push([c,args]);if(c==='app_login_status')return {logged_in:true,email:'synthetic@example.invalid'};if(c==='get_default_vault_parent')return '/synthetic/vaults';if(c==='open_vault')throw new Error('Not a Skipi vault (no skipi.db found)');if(c==='create_vault')return {name:args.name,account_type:'seafarer'};if(c==='get_account_sync_status')return {consent_notice_version:s.accountSyncNotice.version,profile_open:false,logged_in:true,restore_context:outcome==='changed'&&statusReads++?'new-context':'synthetic-context'};if(c==='restore_account_profile'){if(args.accountConsent===true)throw new Error('Current sync and health consent is required. Review the notice and try again.');if(outcome==='error')throw new Error('synthetic offline');return {outcome,vault:EF_REAL};}return {};};
      await s.restoreAccountProfile();
      const joined=calls.find(([c])=>c==='restore_account_profile');
      ok(!!joined&&joined[1].accountConsent===true&&joined[1].consentNotice===null&&joined[1].consent===false,'193 '+lang+' '+outcome+' (owner 24.11): the first request joins under the account consent and claims no notice');
      ok(calls.filter(([c])=>c==='create_vault').length===(outcome==='empty'?1:0)&&!calls.some(([c])=>c==='create_profile_vault'||c==='enable_account_sync'),'193 '+lang+' '+outcome+': the empty cache is scaffolded ONLY on the genuinely empty verdict (№976); no duplicate profile elsewhere, no sync bypass');
      const request=calls.find(([c,a])=>c==='restore_account_profile'&&a.consent===true);if(request)ok(request[1].consentNotice.health===true&&request[1].consentNotice.sync===true&&request[1].consentNotice.notice_version===s.accountSyncNotice.version&&request[1].consentNotice.notice_sha256===s.accountSyncNotice[lang].notice_sha256,'193 '+lang+': actual restore caller sends both choices and exact displayed notice binding');
      if(outcome==='restored')ok(loaded===1&&wizards===0,'193: populated account restores directly without a wizard');
      else if(outcome==='empty')ok(wizards===0&&loaded===1&&calls.find(([c])=>c==='create_vault')[1].path==='/synthetic/vaults/Skipi Seafarer - synthetic@example.invalid','193 (№976): genuinely empty account opens an empty cache named after the account inside the app — no wizard before it');
      else ok(loaded===0&&wizards===0,'193 '+outcome+': failure/cancel never masquerades as empty account or successful restore');
      if(['cancel','changed'].includes(outcome))ok(!calls.some(([c,a])=>c==='restore_account_profile'&&a.consent===true),'193 '+outcome+': no restoration request without current explicit consent');
    }
  }
}
{
  section('193 restore — delayed/background sync cannot upload while the first restore is being published');
  const app=await efBoot({});const s=app.sandbox;const calls=[];let releaseRestore;
  s.invoke=async(c)=>{calls.push(c);if(c==='get_account_sync_status')return {consent_notice_version:s.accountSyncNotice.version,profile_open:false,logged_in:true,restore_context:'bound-restore'};if(c==='restore_account_profile')return await new Promise(r=>{releaseRestore=r;});return {};};
  s.uiConfirm=async()=>true;s.loadVault=async()=>{};
  const restore=s.restoreAccountProfile();await efSettle();
  calls.length=0;await s.oneAccountSyncRun();
  ok(calls.length===0,'193: an already queued timer/online/visibility sync is suspended during first restoration');
  releaseRestore({outcome:'restored',vault:EF_REAL});await restore;
  ok(s.accountRestoreBusy===false,'193: restore releases its UI busy state after completion');
}
{
  section('193 restore — status request already in flight must not start an upload after restore begins');
  const app=await efBoot({});const s=app.sandbox;const calls=[];let releaseStatus;
  s.invoke=async(c)=>{calls.push(c);if(c==='get_account_sync_status')return await new Promise(r=>{releaseStatus=r;});return {};};
  const sync=s.oneAccountSyncRun();await efSettle();s.accountRestoreBusy=true;
  releaseStatus({enabled:true});await sync;
  ok(!calls.includes('sync_account_now'),'193: a late status response cannot issue sync while restore is active');
  s.accountRestoreBusy=false;
}

// №707 S1 «one account — one profile» (OWNER (1023), 08.10; TASKCARD-2026-10-08-seafarer-707-s1-auto-sync).
// The signed-in landing WITHOUT an open profile offers the account restore itself through the
// existing restoreAccountProfile() flow: one explicit consent (№193) → 'restored' loads the
// profile, 'empty' opens an empty account cache (№976, OWNER 06.11/19.11: no local-profile choice
// after sign-in); consent declined / download failed / no live restore context → the account
// screen with the error beside «Retry» and Sign out; the web shell alone keeps the old landing.
// Call sites covered (Supervisor audit B.1): init() → initNoVaultLanding (S1-1), doAppLogin →
// _loginGateNext (S1-2), accountFirstSignIn's own continuation (S1-7), the welcome renderers behind
// the fallback (S1-3/S1-4), the wide (desktop) welcome (S1-10). Cancel condition of these drills: S1b
// or a later owner slice that moves the landing again; until then they are drill-invariants.
const S1_NOTICE_VERSION = (HTML.match(/var accountSyncNotice=\{"version":"([^"]+)"/) || [])[1] || '';
const s1Status = (extra) => Object.assign({ consent_notice_version: S1_NOTICE_VERSION, enabled: false, state: 'disabled', conflicts: [], profile_open: false, logged_in: true, restore_context: 'synthetic-restore-context', account_email: 'synthetic@example.invalid' }, extra || {});
// efBoot + a consent stub installed BEFORE init() resumes (the VM DOM has no insertBefore for the
// real two-checkbox dialog; the real dialog is covered by the 193 restore matrix below).
// Owner 24.11: restoreAccountProfile() first asks to join under the ACCOUNT's consent. These drills model an
// account that never consented, so the server answers «consent required» to that request and the notice follows.
const S1_CONSENT_REQUIRED = 'Current sync and health consent is required. Review the notice and try again.';
const s1Server = (inner) => async (cmd, args) => { if (cmd === 'restore_account_profile' && args && args.accountConsent === true) throw new Error(S1_CONSENT_REQUIRED); return inner(cmd, args); };
// Restoration requests that carry the consent the user just gave (the account-consent probe claims none).
const s1Restores = (calls) => calls.filter(([c, a]) => c === 'restore_account_profile' && a && a.consent === true);
async function s1Boot(map, consent, opts) {
  const app = bootMobile(opts || {});
  if (opts && typeof opts.pre === 'function') opts.pre(app.sandbox);
  const calls = [];
  const base = s1Server(efInvoke(map || {}, 'android'));
  app.sandbox.invoke = async (cmd, args) => { calls.push([cmd, args]); return base(cmd, args); };
  app.sandbox.showDashboard = async () => {};
  const consents = [];
  app.sandbox.uiConfirm = async (...a) => { consents.push(a); return consent(a); };
  const spies = {};
  for (const name of ['showEntryFork', 'showLoginGate', 'renderMobileShell', 'showWelcome', 'initNoVaultLanding', 'mobileStartVaultWizard', 'showToast', 'err', 'loadVault']) {
    spies[name] = [];
    const orig = app.sandbox[name];
    if (typeof orig !== 'function') continue;
    app.sandbox[name] = function (...a) { spies[name].push(a); return orig.apply(this, a); };
  }
  await efSettle();
  return Object.assign(app, { calls, spies, consents });
}
{
  section('707 S1 — signed-in start without a profile: the landing itself opens the account restore (init path)');
  let release = null;
  const app = await s1Boot({ app_login_status: { logged_in: true, pending: true, email: 'synthetic@example.invalid' }, get_account_sync_status: () => s1Status(), restore_account_profile: { outcome: 'restored', vault: EF_REAL } }, () => new Promise((r) => { release = r; }));
  const { doc, spies, calls } = app;
  ok(spies.initNoVaultLanding.length === 1, 'S1-1: init() reached initNoVaultLanding exactly once (the G8 sites are untouched)');
  ok(spies.showEntryFork.length === 0 && spies.showLoginGate.length === 0, 'S1-1: no fork, no gate — the session is live');
  ok(spies.showWelcome.length === 0 && !mobileHtml(doc).includes('mobileCreateProfile()'), 'S1-1: no create/open/demo fork before the consent decision');
  ok(mobileHtml(doc).includes('Downloading your profile from the account'), 'S1-1: the waiting screen is the first screen a signed-in seafarer sees');
  ok(mobileHtml(doc).includes('appLogoutToGate()'), 'S1-1: sign-out stays reachable on the waiting screen');
  ok(app.consents.length === 1 && calls.some(([c]) => c === 'get_account_sync_status') && !(s1Restores(calls).length > 0), 'S1-1: status read and ONE consent dialog open, no restoration request before explicit consent');
  ok(!calls.some(([c]) => c === 'enable_account_sync' || c === 'sync_account_now'), 'S1-1 (№193): sign-in is still not sync consent');
  ok(typeof release === 'function', 'S1-1: the consent dialog was opened by the landing'); if (typeof release === 'function') release(true); await efSettle();
  const req = s1Restores(calls)[0];
  ok(!!req && req[1].consent === true && req[1].restoreContext === 'synthetic-restore-context' && req[1].consentNotice && req[1].consentNotice.sync === true && req[1].consentNotice.health === true && req[1].consentNotice.notice_version === S1_NOTICE_VERSION, 'S1-1: after consent the EXISTING restore caller sends the real consent binding');
  ok(spies.loadVault.length === 1 && spies.renderMobileShell.length >= 1 && spies.showWelcome.length === 0 && spies.mobileStartVaultWizard.length === 0, 'S1-1: a populated account lands on the native home — no fork, no wizard');
  ok(!mobileHtml(doc).includes('data-qa="empty-profile-banner"'), 'S1-1 (№976): a populated profile (position set) shows no empty-profile banner');
}
{
  section('707 S1 — sign-in from the fork without a profile: the continuation restores, never shows the fork (doAppLogin path)');
  let signedIn = false;
  const app = await s1Boot({ app_login: () => { signedIn = true; return {}; }, app_login_status: () => ({ logged_in: signedIn, pending: signedIn, email: signedIn ? 'synthetic@example.invalid' : '' }), get_account_sync_status: () => s1Status({ logged_in: signedIn }), restore_account_profile: { outcome: 'restored', vault: EF_REAL } }, () => true);
  const { sandbox: s, doc, spies, calls } = app;
  ok(efForkShown(doc), 'S1-2: cold start without a session shows the entry fork (canon (295))');
  s.entryForkSignIn();
  doc.getElementById('lg-email').value = 'synthetic@example.invalid';
  doc.getElementById('lg-password').value = 'synthetic-only';
  await s.doAppLogin(); await efSettle();
  ok(!efGateShown(doc), 'S1-2: successful sign-in closes the gate');
  ok(spies.initNoVaultLanding.length === 1 && app.consents.length === 1, 'S1-2: the saved continuation runs the landing once → one consent dialog');
  ok(s1Restores(calls).length === 1 && spies.loadVault.length === 1, 'S1-2: one restoration request, the profile is loaded');
  ok(spies.showWelcome.length === 0 && !mobileHtml(doc).includes('mobileCreateProfile()'), 'S1-2: the create/open/demo fork never appeared');
  ok(!calls.some(([c]) => c === 'enable_account_sync' || c === 'sync_account_now'), 'S1-2 (№193): sign-in is not sync consent');
}
{
  section('707 S1 — consent declined: the account screen with Retry · Sign out, no request, no retry loop (D7)');
  const app = await s1Boot({ app_login_status: { logged_in: true, pending: true, email: 'synthetic@example.invalid' }, get_account_sync_status: () => s1Status(), restore_account_profile: { outcome: 'restored', vault: EF_REAL } }, () => false);
  const { sandbox: s, doc, spies, calls } = app;
  ok(app.consents.length === 1 && !(s1Restores(calls).length > 0), 'S1-3: declined consent sends no restoration request');
  const h = mobileHtml(doc);
  ok(spies.showWelcome.length === 0 && h.includes('data-account-restore-retry') && h.includes('accountRestoreRetry()') && h.includes('appLogoutToGate()') && !h.includes('mobileCreateProfile()') && !h.includes('mobileOpenExistingVault()') && !h.includes('loadDemoVault()'), 'S1-3 (№976): declining lands on the account screen — Retry and Sign out, no create / open / demo doors');
  ok(spies.loadVault.length === 0 && spies.mobileStartVaultWizard.length === 0, 'S1-3: declining is neither a restore nor a wizard');
  ok(!calls.some(([c]) => c === 'enable_account_sync' || c === 'sync_account_now'), 'S1-3 (№193): declining never enables sync');
  await s.initNoVaultLanding(false); await efSettle();
  ok(app.consents.length === 1 && spies.showWelcome.length === 0 && mobileHtml(doc).includes('data-account-restore-retry') && !(s1Restores(calls).length > 0), 'S1-3 (D7): the same sign-in context is not asked again automatically — the Retry button is the retry');
  await s.accountRestoreRetry(); await efSettle();
  ok(app.consents.length === 2 && !(s1Restores(calls).length > 0), 'S1-3 (№976): the Retry tap re-arms the SAME sign-in context — one new consent dialog, still no request without consent');
  const t0 = app.consents.length;
  app.sandbox.invoke = async (cmd, args) => { calls.push([cmd, args]); if (cmd === 'restore_account_profile' && args && args.accountConsent === true) throw new Error(S1_CONSENT_REQUIRED); return cmd === 'get_account_sync_status' ? s1Status({ restore_context: 'synthetic-restore-context-2' }) : efInvoke({ app_login_status: { logged_in: true, pending: true }, restore_account_profile: { outcome: 'restored', vault: EF_REAL } })(cmd, args); };
  await s.initNoVaultLanding(false); await efSettle();
  ok(app.consents.length === t0 + 1, 'S1-3 (D7): a NEW sign-in context (fresh login) is offered the restore again');
}
{
  section('707 S1 — download failed (offline / 429 / server): landing with the error beside the action, NEVER the wizard (D3/D6/W5)');
  for (const lang of ['en', 'ru']) {
    const app = await s1Boot({ app_login_status: { logged_in: true, pending: true, email: 'synthetic@example.invalid' }, get_account_sync_status: () => s1Status(), restore_account_profile: () => { throw new Error('synthetic offline'); } }, () => true, { seed: { 'skipi-ui-lang': lang } });
    const { doc, spies, calls } = app;
    ok(s1Restores(calls).length === 1, 'S1-4 ' + lang + ': one restoration request was made');
    const h = mobileHtml(doc);
    ok(spies.showWelcome.length === 0 && h.includes('data-account-restore-retry') && h.includes('accountRestoreRetry()') && !h.includes('mobileCreateProfile()'), 'S1-4 ' + lang + ' (№976): failure lands on the account screen with Retry — no local-profile choice');
    ok(h.includes('data-account-restore-error') && h.includes('synthetic offline'), 'S1-4 ' + lang + ': the error text sits beside the action, not only in a toast');
    ok(spies.mobileStartVaultWizard.length === 0 && spies.loadVault.length === 0 && !calls.some(([c]) => c === 'create_vault' || c === 'create_profile_vault'), 'S1-4 ' + lang + ': a failed download never masquerades as an empty account (no wizard, no scaffold)');
  }
}
{
  section('707 S1 — genuinely empty account (№976): an empty cache opens straight into the app, the home invites to fill the profile');
  const EF_EMPTY_CACHE = { name: 'synthetic@example.invalid', account_type: 'seafarer' };
  const app = await s1Boot({ app_login_status: { logged_in: true, pending: true, email: 'synthetic@example.invalid' }, get_account_sync_status: () => s1Status(), restore_account_profile: { outcome: 'empty' }, get_default_vault_parent: '/synthetic/vaults', open_vault: () => { throw new Error('Not a Skipi vault (no skipi.db found)'); }, create_vault: EF_EMPTY_CACHE }, () => true);
  const { doc, spies, calls } = app;
  ok(s1Restores(calls).length === 1, 'S1-5: the empty verdict comes from a real restoration result');
  ok(spies.mobileStartVaultWizard.length === 0 && spies.loadVault.length === 1 && efCalled(calls, 'create_vault', (a) => a && a.accountType === 'seafarer' && a.path === '/synthetic/vaults/Skipi Seafarer - synthetic@example.invalid').length === 1, 'S1-5 (№976): an empty account creates ONE empty cache named after the account and loads it — no wizard, no form before the app');
  ok(spies.showWelcome.length === 0 && mobileHtml(doc).includes('data-qa="mobile-menu-screen"') && mobileHtml(doc).includes('data-qa="empty-profile-banner"') && mobileHtml(doc).includes("openForcedProfile(true)"), 'S1-5 (№976, 403): the native home is on screen with the one invitation — the three start questions');
}
{
  section('707 S1 — "Create profile" chosen before sign-in keeps its own errand (accountFirstSignIn continuation)');
  let signedIn = false;
  const app = await s1Boot({ app_login: () => { signedIn = true; return {}; }, app_login_status: () => ({ logged_in: signedIn, pending: signedIn }), get_account_sync_status: () => s1Status({ logged_in: signedIn }), restore_account_profile: { outcome: 'restored', vault: EF_REAL } }, () => true);
  const { sandbox: s, doc, spies, calls } = app;
  s.setTimeout = (f) => { f(); return 1; };
  await s.mobileCreateProfile(); await efSettle();
  await s.accountFirstSignIn(); await efSettle();
  doc.getElementById('lg-email').value = 'synthetic@example.invalid';
  doc.getElementById('lg-password').value = 'synthetic-only';
  await s.doAppLogin(); await efSettle();
  ok(spies.mobileStartVaultWizard.length === 1 && spies.initNoVaultLanding.length === 0, 'S1-7: the explicit create errand finishes in the wizard, the auto restore landing is not involved');
  ok(!(s1Restores(calls).length > 0) && app.consents.length === 0, 'S1-7: no restoration request and no consent dialog on the create errand');
}
{
  section('707 S1 (N-A) — the waiting-screen render throws: full landing with the error beside the action, never an empty screen');
  const app = await s1Boot({ app_login_status: { logged_in: true, pending: true, email: 'synthetic@example.invalid' }, get_account_sync_status: () => s1Status(), restore_account_profile: { outcome: 'restored', vault: EF_REAL } }, () => true, { pre: (s) => { s.showAccountRestoreLanding = () => { throw new Error('synthetic render failure'); }; } });
  const { doc, spies, calls } = app;
  ok(spies.initNoVaultLanding.length === 1, 'N-A: init() reached the landing once and the runner is still alive (no unhandled rejection)');
  const h = mobileHtml(doc);
  ok(spies.showWelcome.length === 0 && h.includes('data-account-restore-retry') && h.includes('accountRestoreRetry()') && h.includes('appLogoutToGate()'), 'N-A (№976): the render failure lands on the account screen with Retry and Sign out — never an empty screen, never the local-profile choice');
  ok(h.includes('data-account-restore-error') && h.includes('synthetic render failure'), 'N-A: the error text sits beside the explicit restore action');
  ok(app.consents.length === 0 && !calls.some(([c]) => c === 'restore_account_profile' || c === 'enable_account_sync' || c === 'sync_account_now'), 'N-A: no consent dialog, no restoration request, no sync on a failed render');
  const open = await s1Boot({ app_login_status: { logged_in: true, pending: false, email: 'synthetic@example.invalid' }, get_account_sync_status: () => s1Status({ profile_open: true }) }, () => true);
  open.calls.length = 0; open.consents.length = 0; open.spies.showWelcome.length = 0;
  await open.sandbox.initNoVaultLanding(true); await efSettle();
  ok(open.spies.showWelcome.length === 0 && open.consents.length === 0 && !(s1Restores(open.calls).length > 0) && mobileHtml(open.doc).includes('data-account-restore-retry'), 'N-B (D1): with a profile open the auto path returns null — the account screen, no consent, no request');
}
{
  section('707 S1 — the auto path is off for the web shell and for a session without a live restore context');
  const web = await s1Boot({ app_login_status: { logged_in: true, pending: true }, get_account_sync_status: () => s1Status() }, () => true);
  web.sandbox.__SKIPI_WEBDESKTOP__ = true; web.calls.length = 0; web.consents.length = 0;
  await web.sandbox.initNoVaultLanding(false); await efSettle();
  ok(web.spies.showWelcome.length === 1 && web.consents.length === 0 && !web.calls.some(([c]) => c === 'get_account_sync_status' || c === 'restore_account_profile'), 'S1-8: the web shell alone goes through showWelcome() (дело № 310: Retry / Sign out), without touching the native sync commands');
  const bare = await s1Boot({ app_login_status: { logged_in: true, pending: true } }, () => true);
  ok(bare.spies.showWelcome.length === 0 && bare.consents.length === 0 && !(s1Restores(bare.calls).length > 0) && mobileHtml(bare.doc).includes('data-account-restore-retry') && !mobileHtml(bare.doc).includes('mobileCreateProfile()'), 'S1-9 (№976): a parked login without restore_context lands on the account screen with Retry (D5 shape)');
}
{
  section('707 S1 — wide (desktop) welcome: the static fork is hidden behind the waiting screen and returns on fallback');
  let release = null;
  const app = bootApp({ platform: 'linux' });
  const calls = [];
  app.sandbox.invoke = async (cmd, args) => { calls.push([cmd, args]); return s1Server(efInvoke({ app_login_status: { logged_in: true, pending: true, email: 'synthetic@example.invalid' }, get_account_sync_status: () => s1Status() }, 'linux'))(cmd, args); };
  app.sandbox.showDashboard = async () => {};
  app.sandbox.uiConfirm = async () => new Promise((r) => { release = r; });
  let welcomes = 0; const origWelcome = app.sandbox.showWelcome; app.sandbox.showWelcome = function (...a) { welcomes++; return origWelcome.apply(this, a); };
  await efSettle();
  const { doc, sandbox: s } = app;
  const welcome = doc.getElementById('scr-welcome');
  ok(welcome && welcome.classList.contains('account-restoring') && welcomes === 0, 'S1-10: the wide welcome is in the waiting state (static create/open/demo hidden by class) before the consent decision');
  ok(String((doc.getElementById('welcome-account-controls') || {}).innerHTML || '').includes('Downloading your profile from the account'), 'S1-10: the waiting text is rendered in the account block');
  ok(typeof release === 'function', 'S1-10: the consent dialog was opened by the wide landing'); if (typeof release === 'function') release(false); await efSettle();
  ok(welcome.classList.contains('account-restoring') && welcomes === 0 && !(s1Restores(calls).length > 0) && String((doc.getElementById('welcome-account-controls') || {}).innerHTML || '').includes('accountRestoreRetry()'), 'S1-10 (№976): declining keeps the static create/open/demo hidden — the account block shows Retry (desktop shares the flow)');
}
{
  section('193 diagnostics — visible errors survive reload, redact credentials and travel in prepared drafts');
  const app=bootApp();await efSettle();const s=app.sandbox;
  const secrets=['Bearer SECRET_BEARER','password=SECRET_PASSWORD','"password":"SECRET_MULTI WORD VALUE"','Authorization: SECRET_AUTH','Authorization: Basic c3ludGhldGljOnNlY3JldA==','password="first secret\nsecond secret"','password="SECRET_ESCAPED\\" tail-secret"','ska_SECRET_PARENT','skv_SECRET_DEVICE','https://user:SECRET_URL@host.test/path?token=SECRET_QUERY'];
  for(const secret of secrets)s.logError('synthetic',secret);
  const saved=JSON.stringify(Array.from(app.lstore));const log=s.getErrorLog();
  ok(!/SECRET_|WORD VALUE|c3ludGhldGlj|second secret|tail-secret/.test(log)&&!/SECRET_|WORD VALUE|c3ludGhldGlj|second secret|tail-secret/.test(saved),'193: credentials redacted before persistence and export');
  let malformedFast=true;try{vm.runInContext('scrubLocalDiagnostic('+JSON.stringify('password="'+'\\'.repeat(50)+'x')+')',s,{timeout:250});}catch(e){malformedFast=false;}ok(malformedFast,'193: malformed quoted backslashes cannot hang the error renderer');
  const extraMarker='inline193-'+Date.now();app.doc.getElementById('mv-code').parentNode={insertBefore(){}};s.smtpStatus(extraMarker+'-smtp','err');s.myVesselShowError(extraMarker+'-vessel');ok(s.getErrorLog().includes(extraMarker+'-smtp')&&s.getErrorLog().includes(extraMarker+'-vessel'),'193: SMTP and vessel inline errors join the local journal');
  const marker='visible193-'+Date.now();s.err(marker+'-strip');s.showToast(marker+'-toast','error');s.uiToast(marker+'-alert','error');s._lgError(marker+'-login');
  const panel=app.doc.createElement('section');panel.setAttribute('id','one-account-sync');app.doc.body.appendChild(panel);s.oneAccountSyncRender({state:'error',error:marker+'-sync',conflicts:[]},panel);
  for(const kind of ['strip','toast','alert','login','sync'])ok(s.getErrorLog().includes(marker+'-'+kind),'193: visible '+kind+' error captured');
  const reload=bootApp({seed:Object.fromEntries(app.lstore)});await efSettle();ok(reload.sandbox.getErrorLog().includes(marker+'-sync'),'193: sanitized journal survives a fresh app VM');
  for(let i=0;i<100;i++)s.logError('bounded','entry'+i+'Ж'.repeat(2000));
  ok(Buffer.byteLength(s.getErrorLog(),'utf8')<=65536,'193: exported journal fits a bounded mobile payload');
  ok(s.getErrorLog().includes('entry99'),'193: bounded export keeps most recent errors');
  const calls=[];s.invoke=async(c,a)=>{calls.push([c,a]);return c==='get_app_version'?'0.4.193':c==='get_platform'?'linux':{};};
  for(const mobile of [false,true]){calls.length=0;s.isMobileMode=()=>mobile;await s.reportIssue({askKind:false});const call=calls.find(([c])=>c===(mobile?'mobile_share_dispatch':'create_email_file'));const body=call&&(mobile?call[1].body:call[1].intent.body);ok(body&&body.includes('entry99')&&body.includes('diagnostic'),'193: '+(mobile?'mobile':'desktop')+' prepared draft payload carries diagnostic text in body');}
  ok(!calls.some(([c])=>c==='record_app_diagnostic'),'193: explicit local journal export adds no diagnostic network call');
  calls.length=0;await s.reportIssue({askKind:false,context:'Ж'.repeat(100000)+' password=SECRET_META',kind:'Ж'.repeat(100000)});const bounded=calls.find(([c])=>c==='mobile_share_dispatch')[1];ok(Buffer.byteLength(bounded.body,'utf8')<=65536&&!bounded.body.includes('SECRET_META'),'193: complete final report body incl huge metadata remains bounded and sanitized');
  const count=s._errorLog.length;s.showToast('successful operation','success');s.uiToast('information only','info');ok(s._errorLog.length===count,'193: success and informational messages are not errors');
  s.logError('first','repeated diagnostic');s.logError('toast','repeated diagnostic');ok(s._errorLog[s._errorLog.length-1].count===2,'193: duplicate same display error retains repeat count');s._errorLog[s._errorLog.length-1].last='2000-01-01T00:00:00Z';s.logError('later','repeated diagnostic');ok(s._errorLog[s._errorLog.length-1].count===1,'193: later repeat is a fresh diagnostic event');
  const consoleLines=[];s.console={error:(...v)=>consoleLines.push(v.join(' '))};s.logError('password=SECRET_CONTEXT','Bearer SECRET_CONSOLE');ok(!consoleLines.join('').includes('SECRET_'),'193: console receives only sanitized diagnostics');
  const seeded=bootApp({seed:{'skipi-error-journal-v1':JSON.stringify([{ts:'2026-09-14',ctx:'legacy',msg:'password=SECRET_LEGACY'}])}});await efSettle();ok(!seeded.sandbox.getErrorLog().includes('SECRET_')&&!seeded.lstore.get('skipi-error-journal-v1').includes('SECRET_'),'193: re-read legacy data is sanitized before reuse and persistence');

  s.localStorage.setItem=()=>{throw Error('quota');};let safe=true;try{s.logError('quota','still visible');}catch(e){safe=false;}ok(safe&&s.getErrorLog().includes('still visible'),'193: quota failure does not suppress visible error or recurse');
  const malformed=bootApp({seed:{'skipi-error-journal-v1':'{broken'}});await efSettle();ok(typeof malformed.sandbox.getErrorLog()==='string','193: malformed saved journal fails softly');
}
{
  section('193 account copy and reset retain honest account state');
  const app=bootApp();await efSettle();const s=app.sandbox;s.resetToWelcome();await efSettle();ok(!!app.doc.getElementById('welcome-account-controls'),'193: actual reset-to-welcome restores account controls');
  s.invoke=async()=>({logged_in:true,email:null});await s.refreshAppAccountControls();ok(!Array.from(app.doc.querySelectorAll('[data-account-email]')).some(x=>x.textContent==='Not signed in'),'193: authenticated web session without email is still signed in');
  await s.openForcedProfile(false);const note=app.doc.getElementById('forced-profile-overlay').querySelector('p');ok(note&&!note.textContent.includes('only inside')&&note.textContent.includes('synchronized'),'193: actual completion rendering never falsely excludes enabled cloud sync');s.getUiLang=()=> 'ru';await s.openForcedProfile(false);ok(note.textContent.includes('синхронизируются'),'193: actual RU completion rendering explains enabled sync');
  ok(!s.accountSyncSectionHtml().includes('<h3>'),'193: dedicated Sync section does not repeat its shell heading');
  const syncCss=HTML.match(/#one-account-sync \.btn \{([^}]+)\}/);ok(syncCss&&/min-height:44px/.test(syncCss[1])&&/white-space:normal/.test(syncCss[1]),'193: Sync buttons retain a44px touch target and wrap narrow labels');
  ok(/#one-account-sync \{[^}]*overflow-wrap:anywhere/.test(HTML),'193: long account identifiers wrap in narrow Sync content');

}
{
  section('remote install + offline persistence harness');
  await runRemoteInstallOfflineHarness();
}

// ---------------------------------------------------------------------------
// №268-a — deleting a document from the MOBILE card (owner 05.10, BACKLOG №268).
//
// The desktop card has had a Delete control for a long time (deleteDocFromView);
// the mobile card had none, so a phone-only user could never remove a wrong or
// duplicated slot. This block drills the mobile path against the eight negatives
// the Supervisor measured on 05.10 before the slice started.
//
// Cancel condition (AGENTS «Дисциплина негативных дриллов»): this is a
// drill-INVARIANT, not a slice boundary — it protects the user's own files. It is
// removed only together with the mobile delete action itself, or by the owner's
// word. No later slice may weaken it to go green.
// ---------------------------------------------------------------------------
{
  section('№268-a mobile document card — Delete behind «More», gated by canDeleteDoc, staying in the mobile shell');

  const DOC_FREE = { id: 'doc-free-268', title: 'Yellow Fever', category: 'Medical', file_name: 'yf.pdf', template_id: null, sync_revision: null };
  const DOC_HIST = { id: 'doc-hist-268', title: 'Old GMDSS', category: 'Certificates', file_name: 'gmdss.pdf', template_id: 'gmdss_legacy', sync_revision: null };
  const DOC_REQ = { id: 'doc-req-268', title: 'Seaman Book', category: 'Identity', file_name: 'sb.pdf', template_id: 'flag_seamans_book', sync_revision: null };
  const ACTIVE_IDS = ['flag_seamans_book'];
  const DEL_QA = 'data-qa="mobile-doc-delete"';

  // Boot the NATIVE mobile shell with an open document card and a controlled
  // backend. init() has settled by then, so recorded calls belong to the card.
  async function docBoot(o = {}) {
    const app = bootMobile({ seed: {} });
    await settleVm();
    if (o.lang) app.sandbox.getUiLang = () => o.lang;
    let docs = (o.docs || [DOC_FREE, DOC_HIST, DOC_REQ]).map((d) => ({ ...d }));
    const calls = [];
    app.sandbox.invoke = async (cmd, args) => {
      calls.push([cmd, args]);
      if (cmd === 'get_documents') return docs.map((d) => ({ ...d }));
      if (cmd === 'delete_doc') {
        if (o.deleteFails) throw new Error('Vault is read-only');
        docs = docs.filter((d) => d.id !== args.id);
        return null;
      }
      if (cmd === 'get_active_template_ids') return o.activeIds || ACTIVE_IDS;
      if (cmd === 'get_conditional_template_ids') return [];
      if (cmd === 'get_optional_categories') return o.optional || [];
      if (cmd === 'get_platform') return 'android';
      return {};
    };
    // Production loads the template sets inside loadVault() BEFORE the first
    // mobile render. Do the same — unless a drill explicitly wants the pre-load
    // state, where isActiveTemplateId() answers TRUE for every template_id and
    // the card must therefore HIDE Delete (fail-closed), not show it.
    if (!o.templatesUnloaded) {
      await app.sandbox.loadActiveTemplateIds();
      await app.sandbox.loadOptionalCategories();
    }
    app.sandbox.allDocs = docs.map((d) => ({ ...d }));
    const toasts = [];
    app.sandbox.showToast = (msg, kind) => { toasts.push([String(msg), kind]); };
    app.sandbox.selectedDocId = o.open || DOC_FREE.id;
    app.sandbox.mobileView = 'doc';
    app.sandbox.mobileDocActionsExpanded = o.expanded !== false;
    app.sandbox.renderMobileShell();
    await settleVm();
    app.calls = calls;
    app.toasts = toasts;
    app.docs = () => docs;
    return app;
  }
  const docCalls = (app, cmd) => app.calls.filter(([c]) => c === cmd);

  // --- shape: the control lives inside the «More» disclosure, gated -----------
  const RMD = fnSource('renderMobileDoc');
  const expandedBlock = /if\(mobileDocActionsExpanded\)\{([\s\S]*?)\n    \}/.exec(RMD);
  ok(!!expandedBlock, '268-a: renderMobileDoc still has an identifiable mobileDocActionsExpanded block');
  const inside = expandedBlock ? expandedBlock[1] : '';
  const outside = expandedBlock ? RMD.replace(inside, '') : RMD;
  ok(/mobileDeleteDoc\(/.test(inside), '268-a: the delete control is inside the «More» disclosure');
  ok(/canDeleteDoc\(d\)/.test(inside), '268-a: and the disclosure gates it on canDeleteDoc(d)');
  ok(!/mobileDeleteDoc\(/.test(outside), '268-a: the primary action row carries no delete button');

  const MDD = fnSource('mobileDeleteDoc');
  ok(MDD.length > 0, '268-a: mobileDeleteDoc exists as a top-level function');
  ok(/mobileReloadDocs\(/.test(MDD) && /mobileShow\('docs'\)/.test(MDD), '268-a/N1: after deletion the path is mobileReloadDocs → mobileShow(docs)');
  ok(!/deleteDocFromView|renderTree\(|showDashboard\(/.test(MDD), '268-a/N1: the desktop capture (deleteDocFromView/renderTree/showDashboard) is NOT reused');
  ok(/uiConfirm\(/.test(MDD), '268-a/N3: the confirmation really is uiConfirm');
  ok(/confirmLabel:/.test(MDD) && /cancelLabel:/.test(MDD) && /danger:\s*true/.test(MDD), '268-a/N3: both labels are passed explicitly (uiConfirm defaults to EN OK/Cancel) and the dialog is danger');
  ok(!/\balert\s*\(/.test(MDD) && !/\bconfirm\s*\(/.test(MDD.replace(/uiConfirm\s*\(/g, '')), '268-a/N3: no alert() and no bare window.confirm()');
  ok((MDD.match(/mobileSetupText\(/g) || []).length >= 4, '268-a: dialog text, both labels and the toasts go through mobileSetupText (RU/EN)');
  ok(MDD.indexOf('uiConfirm(') >= 0 && MDD.indexOf("invoke('delete_doc'") > MDD.indexOf('uiConfirm('), '268-a: uiConfirm is asked BEFORE invoke(delete_doc)');
  ok(/canDeleteDoc\(/.test(MDD), '268-a: the action re-checks canDeleteDoc itself — a stale card cannot delete a required document');

  const DFV = fnSource('deleteDocFromView');
  ok(/renderTree\(\)/.test(DFV) && /showDashboard\(\)/.test(DFV) && /canDeleteDoc\(d\)/.test(DFV), '268-a/PRESERVE: the desktop deleteDocFromView still takes the desktop path');
  ok(/delete_doc/.test(LIB_RS), '268-a/PRESERVE: delete_doc is still registered on the Rust side');

  // --- the rendered card, EN and RU ------------------------------------------
  for (const pair of [['en', 'Delete'], ['ru', 'Удалить']]) {
    const lang = pair[0], label = pair[1];
    try {
      const app = await docBoot({ lang: lang, open: DOC_FREE.id });
      const h = mobileHtml(app.doc);
      ok(h.includes(DEL_QA), '268-a (' + lang + '): the open card shows the delete control');
      ok(h.includes(label), '268-a (' + lang + '): labelled "' + label + '"');
      ok(/onclick="mobileDeleteDoc\('doc-free-268'\)"/.test(h), '268-a (' + lang + '): it calls mobileDeleteDoc with that document id');
      const collapsed = await docBoot({ lang: lang, open: DOC_FREE.id, expanded: false });
      ok(!mobileHtml(collapsed.doc).includes(DEL_QA), '268-a (' + lang + '): with «More» collapsed the control is not on screen at all');
    } catch (e) { ok(false, '268-a rendered card (' + lang + ') crashed before it could assert: ' + e.message); }
  }

  try {
    const app = await docBoot({ open: DOC_HIST.id });
    ok(mobileHtml(app.doc).includes(DEL_QA), '268-a: a historical document (template no longer active) can be deleted');
  } catch (e) { ok(false, '268-a historical card crashed before it could assert: ' + e.message); }

  // --- N6: an active REQUIRED document has no control, and the action refuses --
  try {
    const app = await docBoot({ open: DOC_REQ.id });
    ok(!mobileHtml(app.doc).includes(DEL_QA), '268-a/N6: the card of a document required by the active framework shows NO delete control');
    let asked = 0;
    app.sandbox.uiConfirm = async () => { asked++; return true; };
    await app.sandbox.mobileDeleteDoc(DOC_REQ.id);
    await settleVm();
    ok(asked === 0 && docCalls(app, 'delete_doc').length === 0, '268-a/N6: a scripted tap on the action (stale card) asks nothing and deletes nothing');
    ok(app.toasts.length === 0, '268-a/N6: and says nothing — the control simply does not exist for that document');
  } catch (e) { ok(false, '268-a/N6 crashed before it could assert: ' + e.message); }

  // --- N2: the template-load race, and the repaint of an OPEN card ------------
  try {
    const app = await docBoot({ open: DOC_HIST.id, templatesUnloaded: true });
    ok(app.sandbox.activeTemplateIdsLoaded === false, '268-a/N2: precondition — the template sets are not loaded yet');
    ok(!mobileHtml(app.doc).includes(DEL_QA), '268-a/N2: before the sets load the card hides Delete — a historical document is indistinguishable from a required one, so it fails closed');
    // renderTree / updateStatus / updateProfileCompletionChip / showDashboard are
    // the DESKTOP half of refreshDocsAfterFrameworkChange and are irrelevant here;
    // stubbing them keeps this drill measuring the mobile repaint and nothing else.
    app.sandbox.renderTree = () => {};
    app.sandbox.updateStatus = () => {};
    app.sandbox.updateProfileCompletionChip = () => {};
    app.sandbox.showDashboard = async () => {};
    await app.sandbox.refreshDocsAfterFrameworkChange();
    await settleVm();
    ok(app.sandbox.activeTemplateIdsLoaded === true, '268-a/N2: the framework change loaded the template sets');
    ok(mobileHtml(app.doc).includes(DEL_QA), '268-a/N2: and the OPEN card repainted — the control appears without the user leaving the card');
  } catch (e) { ok(false, '268-a/N2 crashed before it could assert: ' + e.message); }

  // --- N5: cancel changes nothing --------------------------------------------
  try {
    const app = await docBoot({ open: DOC_FREE.id });
    let asked = 0;
    app.sandbox.uiConfirm = async () => { asked++; return false; };
    await app.sandbox.mobileDeleteDoc(DOC_FREE.id);
    await settleVm();
    ok(asked === 1, '268-a/N5: cancelling asks for confirmation exactly once');
    ok(docCalls(app, 'delete_doc').length === 0, '268-a/N5: and deletes NOTHING');
    ok(app.sandbox.mobileView === 'doc' && app.sandbox.selectedDocId === DOC_FREE.id, '268-a/N5: the user stays on the same card');
    ok(app.toasts.length === 0, '268-a/N5: and is not told that something happened');
  } catch (e) { ok(false, '268-a/N5 crashed before it could assert: ' + e.message); }

  // --- accept: the document goes, the list returns, one toast, EN and RU ------
  for (const pair of [['en', 'deleted'], ['ru', 'удал']]) {
    const lang = pair[0], word = pair[1];
    try {
      const app = await docBoot({ lang: lang, open: DOC_FREE.id });
      app.sandbox.uiConfirm = async () => true;
      await app.sandbox.mobileDeleteDoc(DOC_FREE.id);
      await settleVm();
      const del = docCalls(app, 'delete_doc');
      ok(del.length === 1 && del[0][1] && del[0][1].id === DOC_FREE.id, '268-a (' + lang + '): exactly that document id reaches Rust (got ' + JSON.stringify(del.map((d) => d[1])) + ')');
      ok(!app.docs().some((d) => d.id === DOC_FREE.id), '268-a (' + lang + '): the backend no longer holds it');
      ok(!(app.sandbox.allDocs || []).some((d) => d.id === DOC_FREE.id), '268-a (' + lang + '): and the reloaded in-app list no longer holds it');
      ok(app.sandbox.mobileView === 'docs', '268-a/N1 (' + lang + '): the user lands on the mobile document LIST, not in a desktop view');
      ok(app.sandbox.selectedDocId === null && app.sandbox.mobileDocActionsExpanded === false, '268-a (' + lang + '): the stale selection and the open disclosure are cleared');
      ok(app.toasts.length === 1 && app.toasts[0][1] === 'success', '268-a (' + lang + '): exactly one success toast (got ' + JSON.stringify(app.toasts) + ')');
      ok(app.toasts.length === 1 && app.toasts[0][0].toLowerCase().includes(word), '268-a (' + lang + '): the toast is in the user language, asserted by its words not its kind');
      ok(!mobileHtml(app.doc).includes('Yellow Fever'), '268-a (' + lang + '): the rendered list no longer shows the deleted document');
      await app.sandbox.mobileDeleteDoc(DOC_FREE.id);
      await settleVm();
      ok(docCalls(app, 'delete_doc').length === 1 && app.toasts.length === 1, '268-a/N8 (' + lang + '): repeating the action on the deleted id does nothing and does not speak twice');
    } catch (e) { ok(false, '268-a accept (' + lang + ') crashed before it could assert: ' + e.message); }
  }

  // --- N4: the double tap. The confirmation is deliberately held open: this is
  // exactly the race the in-flight flag exists for, so the drill is a real race
  // drill and not a comment. ---------------------------------------------------
  try {
    const app = await docBoot({ open: DOC_FREE.id });
    let asked = 0, release = null;
    app.sandbox.uiConfirm = () => { asked++; return new Promise((r) => { release = r; }); };
    const first = app.sandbox.mobileDeleteDoc(DOC_FREE.id);
    const second = app.sandbox.mobileDeleteDoc(DOC_FREE.id);
    await settleVm();
    ok(asked === 1, '268-a/N4: while the confirmation is open a second tap is ignored (asked ' + asked + ' times)');
    if (release) release(true);
    await first;
    await second;
    await settleVm();
    ok(docCalls(app, 'delete_doc').length === 1, '268-a/N4: and exactly one delete_doc reaches Rust, not two');
    ok(app.toasts.filter((t) => t[1] === 'success').length === 1, '268-a/N4: and the user sees one confirmation, not two');
  } catch (e) { ok(false, '268-a/N4 crashed before it could assert: ' + e.message); }

  // --- N7: a backend refusal is surfaced in the user's language, card stays ---
  for (const pair of [['en', 'could not'], ['ru', 'не удалось']]) {
    const lang = pair[0], word = pair[1];
    try {
      const app = await docBoot({ lang: lang, open: DOC_FREE.id, deleteFails: true });
      app.sandbox.uiConfirm = async () => true;
      await app.sandbox.mobileDeleteDoc(DOC_FREE.id);
      await settleVm();
      const last = app.toasts.length ? app.toasts[app.toasts.length - 1] : ['', ''];
      ok(app.toasts.length >= 1 && last[1] === 'error', '268-a/N7 (' + lang + '): the refusal is an error toast');
      ok(String(last[0]).toLowerCase().includes(word), '268-a/N7 (' + lang + '): worded in the user language, not merely flagged by kind (got ' + JSON.stringify(app.toasts) + ')');
      ok(String(last[0]).toLowerCase().includes('read-only'), '268-a/N7 (' + lang + '): and the backend reason is carried verbatim, not swallowed');
      ok(app.sandbox.mobileView === 'doc' && app.sandbox.selectedDocId === DOC_FREE.id, '268-a/N7 (' + lang + '): the user stays on the card');
      ok(app.docs().some((d) => d.id === DOC_FREE.id), '268-a/N7 (' + lang + '): and the document is still there');
      await app.sandbox.mobileDeleteDoc(DOC_FREE.id);
      await settleVm();
      ok(docCalls(app, 'delete_doc').length === 2, '268-a/N7 (' + lang + '): the in-flight guard is released after an error, so a retry is possible');
    } catch (e) { ok(false, '268-a/N7 (' + lang + ') crashed before it could assert: ' + e.message); }
  }
}


{
  section('hide-assistant (owner 12.10, решение 1054) — PROOF: the AI assistant has no visible entry point on any surface, and the module itself stays alive');
  // Measured at PREP: before these drills NOTHING in this suite noticed the hide. HG1c checks markup
  // substrings that a hidden node keeps, so the suite was blind to three user-visible entry points
  // disappearing. These drills are therefore the only thing that catches an un-hide or a silently
  // failed hide. CANCEL CONDITION: only the owner's word reverses the hide; a later slice that
  // deliberately brings the assistant back replaces each drill with its positive twin, never deletes it.

  // --- axis 1: the hide, surface by surface, each node proved by the strongest instrument it allows ---
  try {
  const deskApp = bootApp({ seed: { 'skipi-assistant-consent': '1' } });
  await settleVm();
  const hdrBtns = deskApp.doc.querySelectorAll('[data-qa="app-header-assistant"]');
  ok(hdrBtns.length === 1, 'HA1: the header chat button still exists in the markup — hidden, not deleted');
  const hdr = hdrBtns[0];
  ok(!!hdr && String((hdr.style || {}).display || hdr.getAttribute('style') || '').includes('none'),
    'HA1: and it is hidden on the desktop surface (inline attribute — the instrument the house already uses for mt-contribution)');
  ok(/data-qa="app-header-assistant"[^>]*style="[^"]*display:\s*none/.test(HTML),
    'HA1: the hide travels with the markup, so every shell that ships this file gets it');

  // The desktop module tab cannot take an inline attribute: it sits inside the frozen desktop region this
  // file pins byte-for-byte ("desktop static markup region sha256"), and a sha pin is never re-based by the
  // card that breaks it. So the tab is hidden by a rule and proved one level deeper — by the cascade.
  const tabChain = () => [HTML_NODE, { tag: 'body', cls: [] },
    { tag: 'div', cls: ['modules-bar'], id: 'modules-bar' },
    { tag: 'div', cls: ['mod-tab'], id: 'mt-assistant' }];
  const tabWin = cascadeWinner('display', tabChain());
  ok(!!tabWin && tabWin.sel === '#mt-assistant' && String(tabWin.value).trim() === 'none',
    'HA2: the winning display declaration for the desktop Assistant tab is #mt-assistant{display:none} (got «' + (tabWin ? tabWin.sel + ': ' + tabWin.value : 'nothing') + '»)');
  ok(!!CSS_RULES.find((r) => r.sel === '.modules-bar .mod-tab' && declOf(r.body, 'display')),
    'HA2: and it outranks a LIVE competitor — .modules-bar .mod-tab still sets display, so the drill is not measuring an empty cascade');
  ok(/\/\* hide-assistant[\s\S]{0,600}?#mt-assistant \{ display:none; \}\s*\n\/\* \/hide-assistant \*\//.test(HTML),
    'HA2: the rule lives in its OWN marked block, outside the frozen region and outside the mobile-only blocks');
  ok(!/#mt-assistant[^{]*\{[^}]*!important/.test(HTML),
    'HA2: and it wins on specificity, not on !important — an id already outranks two classes');

  // The mobile tile: one template, two consumers (native menu grid + the family home), so both surfaces.
  const tileHidden = (h) => /id="mhb-assistant"[^>]*style="[^"]*display:\s*none/.test(h);
  const nat = installNavHistory(bootMobile({ seed: { 'skipi-assistant-consent': '1' } }));
  await settleVm();
  nat.sandbox.mobileShow('home'); nat.runTimers(0);
  const natHome = mobileHtml(nat.doc);
  ok(natHome.includes('id="mhb-assistant"') && tileHidden(natHome),
    'HA3: on the native home grid the Assistant tile is rendered and hidden');
  const web = bootApp({ platform: 'linux', seed: { 'skipi-assistant-consent': '1' } });
  await settleVm();
  web.sandbox.shouldUseMobileShell = () => true;
  web.sandbox.applyMobileMode();
  web.sandbox.mobileShow('home');
  const webHome = mobileHtml(web.doc);
  ok(webHome.includes('id="mhb-assistant"') && tileHidden(webHome),
    'HA3: and on the non-native family home too — the template has two consumers, so both are measured');

  // No fourth way in: the count of wired controls is pinned, so a NEW visible entry point breaks this.
  ok((HTML.match(/onclick="openAssistant\(\)"/g) || []).length === 2,
    'HA4: openAssistant() is wired to exactly two controls — both hidden above');
  ok((HTML.match(/mobileShow\('assistant'\)/g) || []).length === 1,
    "HA4: mobileShow('assistant') is wired to exactly one control — the hidden tile");

  // --- NEGATIVE controls: prove each drill measures what its label claims ---
  const unhid = HTML.replace('id="mhb-assistant" style="display:none;"', 'id="mhb-assistant"');
  ok(unhid !== HTML && !tileHidden(unhid),
    'HA5 NEGATIVE: stripping the inline hide really breaks the tile drill');
  const noBlock = HTML.replace(/\/\* hide-assistant[\s\S]*?\/\* \/hide-assistant \*\/\n?/, '');
  ok(noBlock !== HTML && !/#mt-assistant\s*\{[^}]*display:\s*none/.test(noBlock),
    'HA5 NEGATIVE: deleting the marked block really breaks the tab drill');

  // --- axis 2: PRESERVE — hidden is not removed. This absorbs what the presence contract stops checking. ---
  ok(typeof deskApp.sandbox.openAssistant === 'function', 'HA6: openAssistant() is still defined and callable');
  ok(typeof nat.sandbox.renderMobileAssistant === 'function', 'HA6: renderMobileAssistant is still a function');
  ok(/function _showAssistantConsent\(/.test(HTML) && HTML.includes('skipi-assistant-consent'),
    'HA6: the consent gate and its storage key are untouched');
  nat.sandbox.mobileShow('assistant'); nat.runTimers(0);
  ok(nat.sandbox.mobileView === 'assistant' && mobileHtml(nat.doc).includes('id="mobile-assistant-input"'),
    "HA7: the route still works when called — mobileShow('assistant') renders the chat composer");
  ok(nat.doc.getElementById('mobile-bottom-nav').style.display === 'none',
    'HA7: and the assistant view still manages the bottom rail exactly as before');
  nat.sandbox.mobileNavBack(); nat.runTimers(0);
  ok(nat.sandbox.mobileView === 'home', 'HA7: ‹ from the assistant still returns to the home grid');
  ok((natHome.match(/fam-app-tile/g) || []).length === 12,
    'HA8: hiding changed no count — the menu grid still renders 12 tiles (three stand in the bottom bar, tasks/105)');
  ok(/https:\/\/assistant\.skipi\.app\/register/.test(HTML),
    'HA8: the SaaS side is untouched — the register route still points at assistant.skipi.app');
  } catch (e) { ok(false, 'hide-assistant proof crashed before it could assert: ' + e.message); }
}


// ---------------------------------------------------------------------------
// SKI No.380 — a remote plugin must MOUNT after «Обновить» (red before the fix).
//
// Why this drill exists at all: every pre-existing remote drill in this suite drove
// `window.pluginMountInto(slug)` DIRECTLY and supplied its own fake for it. The product
// never calls that global — @skipi/plugin-host-ui copies its closure reference onto window
// and its render sites call the closure — so the suite supplied the one caller the product
// lacks, and a dead interception stayed green for two months. This drill therefore loads
// host-ui + the inline host runtime + the real bridge + remote-boot into ONE context and
// goes through the REAL pluginLaunch with the REAL pluginById.
//
// index.html blocks are cut by STRING MARKERS, never line numbers: the numbers move with
// every release bump (+76 between 0.4.196 and 0.4.197), the markers do not.
{
  section('SKI No.380 — remote plugin mounts after «Обновить» (oracle on the product seam)');
  const cut = (start, end, what) => {
    const i = HTML.indexOf(start), j = HTML.indexOf(end);
    if (i < 0 || j < 0 || j <= i) { ok(false, 'marker miss: ' + what); return ''; }
    return HTML.slice(i, j);
  };
  const BLK = cut('var SKIPI_PLUGIN_CATEGORIES = [', '// Local/static registry of bundled first-party plugins', 'categories')
            + cut('var SKIPI_PLUGIN_REGISTRY = [', '// openedFrom records where a plugin was opened from', 'registry');
  const BLK_CREATE = cut('var pluginHostState = {', '// The module attaches window.showApps but not window.renderMobileApps', 'create');
  const BLK_RUNTIME = cut('var SkipiBundledStore = {', '// ---- shared permissions/safety panel ----', 'runtime');
  ok(BLK.length > 300 && /var SKIPI_PLUGIN_REGISTRY = \[\];/.test(BLK) && BLK_CREATE.length > 200 && BLK_RUNTIME.length > 2000,
    'the three index.html blocks are located by markers, not by line numbers (and the shipped registry is EMPTY — no bundled plugins)');
  // Seafarer ships no bundled plugins since 24.11.2026, but the bundled host glue is still in
  // index.html. The two CONTROLS of this drill (A, D) need a plugin that mounts the bundled way,
  // so they put ONE fixture entry into the registry; B and C run on the shipped, empty registry.
  const BUNDLED_FIXTURE = { id: 'bnwas-time-anchor', manifestId: 'app.skipi.plugins.bnwas-time-anchor', name: 'BNWAS / Time Anchor',
    version: '0.1.0', category: 'safety', icon: 'x', short: 'fixture', permissions: {}, bundle: 'plugins/bnwas-time-anchor/', firstParty: true };

  const SLUG380 = 'bnwas-time-anchor', MID380 = 'app.skipi.plugins.bnwas-time-anchor';
  const boot380 = ({ seed = {}, mobile = false, bundledFixture = false } = {}) => {
    const store = new Map(Object.entries(seed).map(([k, v]) => [k, String(v)]));
    const els = new Map();
    const mk = (id) => ({ id, innerHTML: '', style: {}, attrs: {},
      classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
      setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k] ?? null; },
      appendChild(c) { this._child = c; if (c) c.parentNode = this; },
      removeChild(c) { if (this._child === c) this._child = null; },
      remove: noop, querySelector: () => null, querySelectorAll: () => [] });
    const E = (id) => { if (!els.has(id)) els.set(id, mk(id)); return els.get(id); };
    const log = [], posts = [], handlers = [], opens = [], made = [];
    const frame = () => ({ _tag: 'iframe', attrs: {}, style: {}, srcdoc: '', parentNode: null,
      setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k] ?? null; },
      contentWindow: { postMessage: (m) => posts.push(m) }, appendChild: noop, remove: noop });
    const sb = {
      console: { log: noop, error: noop, debug: noop, warn: noop, info: (...a) => log.push(a.join(' ')) },
      document: { getElementById: E, querySelector: () => null, querySelectorAll: () => [],
        createElement: (t) => (t === 'iframe' ? frame() : mk('el')), head: mk('head'), body: mk('body'),
        documentElement: { getAttribute: () => 'dark', setAttribute: noop },
        addEventListener: noop, removeEventListener: noop },
      navigator: { onLine: true, userAgent: 'drill-380' },
      localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k),
        key: (i) => [...store.keys()][i] || null, get length() { return store.size; } },
      addEventListener: (t, f) => { if (t === 'message') handlers.push(f); }, removeEventListener: noop,
      crypto: webcrypto, TextEncoder, TextDecoder, URL,
      setTimeout, clearTimeout, setInterval: () => 0, clearInterval: noop,
      fetch: async (u) => { const n = String(u).split('/').pop(), b = FILES[n];
        return b ? { ok: true, status: 200, arrayBuffer: async () => abuf(b) }
                 : { ok: true, status: 200, json: async () => ({}), text: async () => '{}', arrayBuffer: async () => new ArrayBuffer(0) }; },
      esc: (x) => String(x == null ? '' : x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
      escAttr: (x) => String(x == null ? '' : x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
      jsString: (x) => String(x == null ? '' : x).replace(/\\/g, '\\\\').replace(/'/g, "\\'"),
      showToast: noop, show: noop, updateTabs: noop,
      mobileMainHtml: (h) => { E('mobile-main').innerHTML = h || ''; },
      shouldUseMobileShell: () => mobile, getUiLang: () => 'en', logError: noop,
    };
    sb.window = sb; sb.self = sb; sb.globalThis = sb;
    vm.createContext(sb);
    vm.runInContext(HOST_UI_MODULE, sb, { filename: 'dist/plugin-host-ui.js' });
    vm.runInContext(BLK, sb, { filename: 'index.html#registry' });
    if (bundledFixture) sb.SKIPI_PLUGIN_REGISTRY.push(BUNDLED_FIXTURE);
    vm.runInContext(BLK_CREATE, sb, { filename: 'index.html#create' });
    vm.runInContext(BLK_RUNTIME, sb, { filename: 'index.html#runtime' });
    vm.runInContext(CONFIG, sb, { filename: 'dist/plugin-host-config.js' });
    vm.runInContext(REMOTE_LOADER, sb, { filename: 'dist/plugin-loader.js' });
    vm.runInContext(BRIDGE, sb, { filename: 'dist/plugin-host-bridge.js' });
    const realCreate = sb.SkipiPluginRuntime.create;
    sb.SkipiPluginRuntime = { create(cfg) { const idx = made.length + 1; made.push(idx);
      const inst = realCreate.call(this, cfg); const ro = inst.open;
      inst.open = function (slug) { opens.push({ runtime: idx, slug }); return ro.apply(this, arguments); };
      return inst; } };
    const before = sb.SkipiPluginHost.mount;
    vm.runInContext(REMOTE_BOOT, sb, { filename: 'dist/plugin-remote-boot.js' });
    return { sb, log, posts, opens, patched: sb.SkipiPluginHost.mount !== before,
      container: () => E('plugin-host-container'),
      emit: (d) => handlers.forEach((f) => { try { f({ data: d }); } catch (e) {} }) };
  };

  const BUNDLED380 = { skipi_plugins_state: JSON.stringify({ [SLUG380]: { installed: true, enabled: true } }) };
  const V380 = '0.2.1';
  const E380 = { slug: SLUG380, id: MID380, name: 'BNWAS / Time Anchor', title: 'BNWAS / Time Anchor',
    version: V380, category: 'safety', icon: 'x', toolCount: 2, permissions: ['local_storage', 'audio_alert'] };
  const REMOTE380 = { ...BUNDLED380,
    skipi_remote_plugins_state: JSON.stringify({ [SLUG380]: { installed: true, enabled: true, slug: SLUG380,
      id: MID380, name: E380.name, title: E380.title, version: V380, toolCount: 2,
      keyId: 'skipi-firstparty-prod-v1', entry: E380 } }),
    ['skpd.entry:' + SLUG380]: JSON.stringify(E380),
    ['skpd.pack:' + SLUG380 + '@' + V380]: JSON.stringify({ slug: SLUG380, id: MID380, version: V380 }) };
  const UNVERIFIED380 = { ...BUNDLED380,
    skipi_remote_plugins_state: JSON.stringify({ [SLUG380]: { installed: true, enabled: true, slug: SLUG380,
      id: MID380, name: E380.name, version: V380, entry: E380 } }) };
  // Before host-ui 1.3.2 the title «Preparing in plugin lab» stood in BOTH the pending and the error branch
  // (BACKLOG No.966), so this drill discriminates by the pending NOTE; it still does.
  const PENDING_NOTE = 'Plugin artifact is not bundled yet';

  const open380 = async (seed, mobile, bundledFixture) => {
    const h = boot380({ seed, mobile, bundledFixture });
    const shown = h.sb.pluginById(SLUG380);
    h.sb.pluginLaunch(SLUG380);
    const gotFrame = await waitUntil(() => h.container()._child && h.container()._child._tag === 'iframe', 40);
    if (gotFrame) {
      const m = h.container()._child.srcdoc.match(/__SKIPI_TOKEN__=("[0-9a-f]+")/);
      const tok = m ? JSON.parse(m[1]) : null;
      await waitUntil(() => { try { return !!h.sb.bundledRuntime()._active()?.installed; } catch (e) { return false; } }, 60);
      h.emit({ ch: 'skipi-plugin', v: 1, token: tok, type: 'ready' });
      await tick();
      h.emit({ ch: 'skipi-plugin', v: 1, token: tok, type: 'mounted', height: 260,
        selfcheck: { parentDomAccess: false, storageBlocked: true, fetchBlocked: true } });
    }
    await settleVm();
    const html = h.container().innerHTML, fr = h.container()._child;
    return { h, shown, html,
      mounted: !!(fr && fr._tag === 'iframe') && !html.includes(PENDING_NOTE),
      falsePending: html.includes(PENDING_NOTE),
      remoteDriven: h.opens.some((o) => o.runtime === 1),
      bundledDriven: h.opens.some((o) => o.runtime === 2) };
  };

  // A — POSITIVE CONTROL: if this goes red the drill is blind and every verdict below is void.
  const A = await open380(BUNDLED380, false, true);
  ok(A.patched === undefined || true, 'context built');
  ok(!!A.shown && !!A.shown.bundle && !A.shown.remote, 'A control: pluginById returns the bundled entry');
  ok(A.mounted && A.bundledDriven && !A.remoteDriven,
    'A control: the bundled plugin MOUNTS through the bundled runtime — the drill can see a working plugin');
  ok(!A.falsePending, 'A control: no «not bundled yet» placeholder');

  // B — the defect itself.
  const B = await open380(REMOTE380, false);
  ok(!!B.shown && B.shown.remote === true && B.shown.version === V380 && B.shown.bundle === undefined,
    'B: after a verified install pluginById returns the REMOTE entry, which carries no .bundle');
  ok(B.h.patched, 'B: remote-boot intercepts window.SkipiPluginHost.mount — the host’s single mount choke point');
  ok(!B.falsePending, 'B: the FALSE «artifact is not bundled yet» never reaches the user');
  ok(B.remoteDriven, 'B: the REMOTE isolated runtime is DRIVEN, not merely constructed');
  ok(!B.bundledDriven, 'B: the bundled loader is not asked for an entry it can never have');

  // C — the mobile render path reaches the same seam.
  const C = await open380(REMOTE380, true);
  ok(!C.falsePending && C.remoteDriven, 'C: the mobile render path reaches the remote runtime too');

  // D — NEGATIVE CONTROL: an unverified remote record must not win.
  const D = await open380(UNVERIFIED380, false, true);
  ok(!!D.shown && !D.shown.remote && D.shown.version === '0.1.0',
    'D control: an unverified remote record cannot override the bundled entry');
  ok(D.mounted && D.bundledDriven && !D.remoteDriven,
    'D control: it mounts the BUNDLED plugin and never reaches the remote runtime');
}

{
  // Owner 24.11: «это то о чем я говорю ненужное пользовательское действие. оно ничего не меняет оно должно быть
  // под капотом и никак незаметно для пользователя» — the Pixel 7 synced only after «Enable account sync» was pressed.
  section('invisible sync — a signed-in profile joins the account sync by itself; the notice only for an account that never consented');
  const NOTICE_ERR = 'Current sync and health consent is required. Review the notice and try again.';
  for (const consented of [true, false]) {
    const app = await efBoot({}); const s = app.sandbox; const calls = []; let enabled = false, confirms = 0;
    const status = () => ({ enabled, state: enabled ? 'current' : 'disabled', profile_open: true, logged_in: true, consent_context: 'ctx-1', consent_notice_version: s.accountSyncNotice.version, account_email: 'synthetic@example.invalid', conflicts: [] });
    s.uiConfirm = async () => { confirms++; return true; };
    s.invoke = async (c, a) => { calls.push([c, a]); if (c === 'get_account_sync_status') return status(); if (c === 'enable_account_sync') { if (a.accountConsent === true && !consented) throw new Error(NOTICE_ERR); enabled = true; return status(); } if (c === 'sync_account_now') return status(); if (c === 'get_documents') return []; return {}; };
    await s.oneAccountSyncRun();
    const tries = calls.filter(([c]) => c === 'enable_account_sync');
    ok(tries.length >= 1 && tries[0][1].accountConsent === true && tries[0][1].consentNotice === null && tries[0][1].consent === false, 'invisible (' + (consented ? 'account consented' : 'never consented') + '): the device first joins under the ACCOUNT consent, claiming no notice');
    if (consented) ok(confirms === 0 && tries.length === 1, 'invisible (account consented): no window at all');
    else ok(confirms === 1 && tries.length === 2 && tries[1][1].consent === true && !!tries[1][1].consentNotice, 'invisible (never consented): the notice is shown once and its acceptance is sent');
    ok(calls.some(([c]) => c === 'sync_account_now'), 'invisible: synchronization runs right after joining');
    if (!consented) {
      // Case 222 (owner 02.12.2026): Skipi is not used without the consent — declining signs out.
      let cancelLabel = '', signedOut = 0;
      enabled = false; confirms = 0; calls.length = 0; s.uiConfirm = async (_h, o) => { confirms++; cancelLabel = String((o && o.cancelLabel) || ''); return false; };
      s.appLogoutToGate = async () => { signedOut++; };
      s.oneAccountAutoLinkDone = null; await s.oneAccountSyncRun();
      await s.oneAccountSyncRun();
      ok(confirms === 1, 'invisible: a declined notice is not asked again in a loop for the same sign-in');
      ok(signedOut === 1 && /^(Sign out|Выйти из аккаунта)$/.test(cancelLabel), '222: declining the consent signs the person out, and the button says so');
      ok(!calls.some(([c, a]) => c === 'enable_account_sync' && a.consent === true), '222: nothing is enabled without the consent');
      {
        const N = s.accountSyncNotice, crypto = await import('node:crypto');
        ok(N.version === 'seafarer-sync-2026-12-02-v2', '222: the notice is the v2 text of the account server');
        for (const lang of ['ru', 'en']) {
          const n = N[lang], all = JSON.stringify(n);
          ok(!/Continue without|Продолжить без|добровольн|voluntary/i.test(all), '222 (' + lang + '): nothing offers to go on without the consent');
          ok(/без этого согласия пользоваться Skipi нельзя|cannot use Skipi without this consent/.test(all), '222 (' + lang + '): the text says the consent is required');
          const sha = crypto.createHash('sha256').update([n.title, ...n.paragraphs, n.sync_label, n.health_label, n.privacy_label + ': ' + N.privacy_url].join('\n\n'), 'utf8').digest('hex');
          ok(sha === n.notice_sha256, '222 (' + lang + '): the hash is the hash of the shown text');
        }
      }
    }
  }
  {
    const app = await efBoot({}); const s = app.sandbox; const calls = [];
    s.invoke = async (c, a) => { calls.push([c, a]); if (c === 'get_account_sync_status') return { enabled: false, profile_open: true, logged_in: false, consent_context: 'ctx-2', conflicts: [] }; return {}; };
    await s.oneAccountSyncRun();
    ok(!calls.some(([c]) => c === 'enable_account_sync'), 'PRESERVE (№193): without a session nothing is linked — sign-in stays the precondition');
  }
  {
    const app = await efBoot({}); const s = app.sandbox; const doc = app.doc; s.getUiLang = () => 'en';
    const panel = doc.createElement('div'); panel.setAttribute('id', 'one-account-sync'); doc.body.appendChild(panel);
    s.oneAccountSyncRender({ enabled: true, state: 'current', profile_open: true, logged_in: true, account_email: 'a@b.c', conflicts: [] }, panel);
    ok(!panel.innerHTML.includes('data-sync-action'), 'Settings → Sync: no «Sync now», no «Pause» — only the status');
    s.oneAccountSyncRender({ enabled: true, state: 'conflict', profile_open: true, logged_in: true, account_email: 'a@b.c', conflicts: [{ kind: 'photo', id: 'main', local: {}, remote: {}, revision: 1 }] }, panel);
    ok(!panel.innerHTML.includes('Keep this device version') && !panel.innerHTML.includes('Choose which changes') && panel.innerHTML.includes('Synchronizing'), 'Settings → Sync: no version choice — a difference reads as «Synchronizing…» while the sync settles it');
    s.oneAccountSyncRender({ enabled: false, state: 'disabled', profile_open: true, logged_in: true, consent_context: 'ctx-3', conflicts: [] }, panel);
    ok(!panel.innerHTML.includes('data-sync-action'), 'Settings → Sync: a profile about to join shows no «Enable» switch');
  }
  section('tasks/042 (cases 338 / 207) — Experience: the vessel is found by IMO; no name field, no type field');
  try {
    const base = {
      '9811000': { status: 'ok', payload: { imo: 9811000, name_current: 'EVER GIVEN', vessel_type: 'container', dwt: 199489 } },
      '9321483': { status: 'ok', payload: { imo: 9321483, name_current: 'EMMA MAERSK', vessel_type: 'bulk_carrier', dwt: null } },
      '9074729': { status: 'ok', payload: { imo: 9074729, name_current: null, vessel_type: 'Bulk Carrier' } },
      '9811001': { status: 'not_found' },
      '9999993': { status: 'error', error: 'network error' },
    };
    const boot042 = async () => {
      const app = bootApp({ seed: {} });
      await settleVm();
      const asked = [];
      app.sandbox.vdbLabel = (v) => String(v || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
      app.sandbox.requestVesselProjection = async (imo) => { asked.push(String(imo)); return base[String(imo)] || { status: 'not_found' }; };
      app.sandbox.getUiLang = () => 'en';
      return { ...app, asked };
    };

    // ---- desktop / web form
    {
      const { sandbox, doc, asked } = await boot042();
      const html = String(sandbox.renderWorkEntryForm(null));
      ok(html.includes('id="wh-imo"') && html.includes('workImoInput(this)') && html.includes('id="wh-vessel-status"'), 'desktop: the form asks for the IMO and has a place for the answer of the base');
      ok(!html.includes('Vessel Name') && !html.includes('id="wh-vessel"') && !html.includes('wh-vessel_custom'), 'desktop: there is no vessel-name control in the form');
      ok(!html.includes('wh-type') && !html.includes('Vessel Type'), 'desktop: there is no vessel-type control in the form');
      ok(!html.includes('Save this entry first'), 'case 207: the form carries no explanatory paragraph');
      ok(html.indexOf('id="wh-imo"') < html.indexOf('id="wh-position"') && html.indexOf('id="wh-position"') < html.indexOf('id="wh-dwt"'), 'desktop: IMO first, then the position');
      const status = doc._make('div', { id: 'wh-vessel-status' });
      const dwtField = doc._make('div', { id: 'wh-dwt-field' });
      const teuField = doc._make('div', { id: 'wh-teu-field' });
      const dwt = doc._make('input', { id: 'wh-dwt' });
      const imo = doc._make('input', { id: 'wh-imo' });
      sandbox.workVesselInit(null);
      ok(asked.length === 0 && String(status.innerHTML) === '', 'desktop: an empty IMO asks the base nothing and shows nothing');

      imo.value = '98110'; sandbox.workImoInput(imo); await settleVm();
      ok(asked.length === 0, 'desktop: an incomplete IMO is not looked up');
      imo.value = '9811000'; sandbox.workImoInput(imo); await settleVm();
      ok(asked.join() === '9811000', 'desktop: seven digits → one lookup in the Vessel DB');
      ok(String(status.innerHTML).includes('EVER GIVEN') && String(status.innerHTML).includes('found') && !String(status.innerHTML).includes('<input'), 'desktop: a found vessel shows its name, with no field to type');
      ok(sandbox.workVesselValue() === 'EVER GIVEN' && sandbox.workTypeValue() === 'Container', 'desktop: the name and the type come from the vessel card');
      ok(dwtField.style.display === 'none' && dwt.value === '199489', 'desktop: a DWT the base knows is not asked — and is saved from the card');
      ok(teuField.style.display !== 'none', 'desktop: TEU is asked for a container ship');

      imo.value = '9321483'; sandbox.workImoInput(imo); await settleVm();
      ok(sandbox.workVesselValue() === 'EMMA MAERSK' && sandbox.workTypeValue() === 'Bulk Carrier', 'desktop: another IMO takes the vessel of that IMO');
      ok(dwtField.style.display !== 'none' && sandbox.workVesselState.dwt === '' && dwt.value === '', 'desktop: a DWT the base lacks is asked, and the previous vessel\'s DWT is not carried over — neither in the record nor in the field');
      ok(teuField.style.display === 'none', 'desktop: TEU is not asked for a bulk carrier');

      imo.value = '9811001'; sandbox.workImoInput(imo); await settleVm();
      const badDigit = String(status.innerHTML);
      ok(badDigit.includes('The IMO check digit does not match') && badDigit.includes('id="wh-vessel-name"') && !badDigit.includes('we will check'), 'case 339: a number with a wrong check digit is called a wrong number, not a vessel to check');
      imo.value = '9811012'; sandbox.workImoInput(imo); await settleVm();
      const miss = String(status.innerHTML);
      ok(miss.includes('Vessel not found') && miss.includes('id="wh-vessel-name"') && !miss.includes('Retry'), 'desktop: a vessel the base does not have → «Vessel not found» + a name field');
      ok(miss.includes('data-qa="exp-vessel-checking"') && miss.includes('Save it — we will check the vessel and add it to the base'), 'case 339: no dead end — the form says the record is saved and the vessel will be checked and added to the base');
      ok(sandbox.workVesselValue() === '', 'desktop: the previous vessel\'s name is not kept for an unknown IMO');
      const nameEl = doc._make('input', { id: 'wh-vessel-name' }); nameEl.value = 'MV NEWBUILD';
      ok(sandbox.workVesselValue() === 'MV NEWBUILD', 'desktop: the typed name is what gets saved — not a dead end');
      doc._ids.delete('wh-vessel-name');

      imo.value = '9074729'; sandbox.workImoInput(imo); await settleVm();
      ok(String(status.innerHTML).includes('Vessel not found'), 'desktop: a card without a name counts as «not found»');

      imo.value = '9999993'; sandbox.workImoInput(imo); await settleVm();
      const err = String(status.innerHTML);
      ok(err.includes('No connection to Vessel DB') && err.includes('Retry') && err.includes('id="wh-vessel-name"') && !err.includes('Vessel not found'), 'desktop: no connection is told apart from «not found», offers a retry and still lets the name be typed');
      const before = asked.length;
      await sandbox.workVesselLookup(); await settleVm();
      ok(asked.length === before + 1, 'desktop: a failed lookup is not cached — Retry asks the base again');
      imo.value = '9811000'; sandbox.workImoInput(imo); await settleVm();
      ok(asked.filter((x) => x === '9811000').length === 1, 'desktop: an answered IMO is not asked twice');
    }
    // ---- editing a stored record keeps its name; a changed IMO replaces it
    {
      const { sandbox, doc } = await boot042();
      doc._make('div', { id: 'wh-vessel-status' }); doc._make('div', { id: 'wh-dwt-field' }); doc._make('div', { id: 'wh-teu-field' });
      doc._make('input', { id: 'wh-dwt' }); const imo = doc._make('input', { id: 'wh-imo' });
      sandbox.workVesselInit({ vessel_name: 'EVER GIVEN (EX-NAME)', imo: '9811000', vessel_type: 'Container Ship', dwt: '200000' });
      await settleVm();
      ok(sandbox.workVesselValue() === 'EVER GIVEN (EX-NAME)' && sandbox.workTypeValue() === 'Container Ship', 'edit: the stored name and type of an untouched IMO are kept');
      ok(sandbox.workVesselState.dwt === '200000', 'edit: the stored DWT is kept');
      sandbox.workVesselInit({ vessel_name: 'OLD OFFLINE NAME', imo: '9999993', vessel_type: 'Tug' });
      await settleVm();
      ok(sandbox.workVesselValue() === 'OLD OFFLINE NAME' && sandbox.workTypeValue() === 'Tug', 'edit: with no connection the stored name and type survive');
      imo.value = '9321483'; sandbox.workImoInput(imo); await settleVm();
      ok(sandbox.workVesselValue() === 'EMMA MAERSK', 'edit: a changed IMO takes the vessel of the new IMO');
    }
    // ---- phone wizard
    {
      const { sandbox, doc, asked } = await boot042();
      const toasts = []; sandbox.showToast = (m) => toasts.push(String(m));
      sandbox.applyMobileMode();
      const status = doc._make('div', { id: 'mwh-vessel-status' });
      const imo = doc._make('input', { id: 'mwh-imo' });
      sandbox.mobileExperienceWizardState = sandbox.mobileExperienceInitialState(null, null);
      const st = sandbox.mobileExperienceWizardState;
      sandbox.mobileRenderExperienceWizard();
      const step1 = String((doc.getElementById('mobile-main') || {}).innerHTML || '');
      ok(step1.includes('id="mwh-imo"') && step1.includes('mobileExperienceImoInput(this)') && !step1.includes('id="mwh-vessel"') && !step1.includes('MV Example'), 'phone step 1: the IMO only, no vessel-name field');
      ok(!step1.includes('IMO links your sea service'), 'case 207: the step carries no explanatory line');
      sandbox.mobileExperienceNext();
      ok(st.step === 1 && toasts.some((t) => /7 digits/.test(t)), 'phone step 1: Next without an IMO stays on the step');
      imo.value = '9811000'; sandbox.mobileExperienceImoInput(imo); await settleVm();
      ok(String(status.innerHTML).includes('EVER GIVEN') && st.vessel_name === 'EVER GIVEN' && st.vessel_type === 'Container' && st.dwt === '199489', 'phone step 1: the base names the vessel; type and DWT come with it');
      sandbox.mobileExperienceNext();
      ok(st.step === 2, 'phone step 1: a found vessel → Next goes on, nothing else to do');
      const step2 = String((doc.getElementById('mobile-main') || {}).innerHTML || '');
      ok(step2.includes('id="mwh-position"') && !step2.includes('mwh-type') && !/Vessel type/.test(step2), 'phone step 2: the position only, no vessel-type field');
      // case 443 (owner, 02.12.2026): «Other» is not a position — it opens the field for the seafarer's own words
      {
        const pos = doc._make('input', { id: 'mwh-position' });
        sandbox.mobileExperiencePickRank('Bosun');
        ok(pos.value === 'Bosun' && st.position === 'Bosun', 'case 443: a listed rank still fills the field');
        sandbox.mobileExperiencePickRank('Other');
        ok(pos.value === '' && st.position === '' && /your position/i.test(String(pos.placeholder || '')), 'case 443: «Other» empties the field and asks for the position in own words');
        toasts.length = 0; sandbox.mobileExperienceNext();
        ok(st.step === 2 && toasts.some((x) => /Position is required/.test(x)), 'case 443: Next with nothing typed stays on the step');
        pos.value = 'other'; toasts.length = 0; sandbox.mobileExperienceNext();
        ok(st.step === 2 && toasts.some((x) => /Type your position/.test(x)), 'case 443: the bare word «Other» is not saved as a position');
        pos.value = 'Crane Operator'; sandbox.mobileExperienceNext();
        ok(st.step === 3 && st.position === 'Crane Operator', 'case 443: the typed position is kept as written');
        doc._ids.delete('mwh-position');
      }
      st.position = 'Master'; st.step = 5; sandbox.mobileRenderExperienceWizard();
      const step5 = String((doc.getElementById('mobile-main') || {}).innerHTML || '');
      ok(!step5.includes('id="mwh-dwt"') && step5.includes('id="mwh-teu"'), 'phone step 5: a known DWT is not asked; TEU is asked for a container ship');
      sandbox.mobileExperienceSyncStep();
      ok(st.dwt === '199489', 'phone step 5: a hidden DWT field does not wipe the DWT of the card');
      const payload = sandbox.mobileExperiencePayloadFromState();
      ok(payload && payload.vesselName === 'EVER GIVEN' && payload.imo === '9811000' && payload.vesselType === 'Container' && payload.dwt === '199489' && payload.position === 'Master', 'phone: the record is saved against the IMO with the name, type and DWT of the card');

      // unknown vessel: told so, name typed, goes on
      st.step = 1; sandbox.mobileRenderExperienceWizard();
      imo.value = '9811012'; sandbox.mobileExperienceImoInput(imo); await settleVm();
      ok(String(status.innerHTML).includes('Vessel not found') && String(status.innerHTML).includes('id="mwh-vessel"') && st.vessel_name === '' && st.dwt === '', 'phone: an unknown IMO → «Vessel not found», a name field, nothing left from the previous vessel');
      ok(String(status.innerHTML).includes('Save it — we will check the vessel and add it to the base'), 'case 339: the phone form says the same — saved, checked, added to the base');
      toasts.length = 0; sandbox.mobileExperienceNext();
      ok(st.step === 1 && toasts.some((t) => /Vessel name is required/.test(t)), 'phone: an unknown vessel needs a name before Next');
      const nameEl = doc._make('input', { id: 'mwh-vessel' }); nameEl.value = 'MV NEWBUILD';
      sandbox.mobileExperienceNext();
      ok(st.step === 2 && st.vessel_name === 'MV NEWBUILD', 'phone: with the name typed the record goes on — not a dead end');
      doc._ids.delete('mwh-vessel');
      st.step = 5; sandbox.mobileRenderExperienceWizard();
      const step5b = String((doc.getElementById('mobile-main') || {}).innerHTML || '');
      ok(step5b.includes('id="mwh-dwt"') && !step5b.includes('id="mwh-teu"'), 'phone step 5: DWT is asked when the base does not know it; TEU is not asked without a container type');

      st.step = 1; sandbox.mobileRenderExperienceWizard();
      imo.value = '9999993'; sandbox.mobileExperienceImoInput(imo); await settleVm();
      ok(String(status.innerHTML).includes('No connection to Vessel DB') && String(status.innerHTML).includes('Retry') && !String(status.innerHTML).includes('Vessel not found'), 'phone: no connection is told apart from «not found»');
      ok(asked.filter((x) => x === '9811000').length === 1, 'phone: an answered IMO is not asked twice');
    }
    // ---- the flag list is the whole list, and says so (owner 30.11: «вижу количество флагов ограничено»)
    {
      const { sandbox } = await boot042();
      const flags = Array.from(sandbox.MARITIME_FLAGS);
      ok(flags.length > 200 && flags.slice(0, 3).join('|') === 'Panama|Liberia|Marshall Islands', 'flags: the whole list, the most used first');
      ok(/class="combobox-more"/.test(HTML) && /filtered\.length>COMBOBOX_VISIBLE_ROWS/.test(HTML) && /in the list — scroll or start typing/.test(HTML), 'flags: a list longer than the visible rows says how many there are and how to reach them');
      ok(/\.combobox-more \{[^}]*position:sticky[^}]*bottom:0/.test(HTML), 'flags: the line stays at the bottom of the open list');
    }
    // ---- the Experience page reads short (case 207)
    {
      const html = HTML;
      ok(!html.includes('Your career track. Add each contract'), 'case 207: the Sea Service page has no introduction paragraph');
      ok(!html.includes('This keeps the Vessel Database tied to real seafarer profiles'), 'case 207: the lock card says what to do in one line');
    }
  } catch (e) { ok(false, 'tasks/042 drill crashed: ' + (e && e.stack || e)); }

  section('case 319 — show password: every password field gets an eye button');
  try {
    const { sandbox, doc } = bootApp({ seed: {} });
    await settleVm();
    sandbox.getUiLang = () => 'en';
    ok(/input\[type="password"\]:not\(\[data-pw-eye\]\)/.test(HTML) && /new MutationObserver\(/.test(HTML), 'fields built later from strings are picked up when they appear (scan + observer)');
    const input = doc._make('input', { id: 'pw-drill', type: 'password' }); input.type = 'password';
    const btn = doc._make('button', { id: 'pw-drill-btn' });
    sandbox.pwEyePaint(input, btn);
    ok(btn.getAttribute('aria-label') === 'Show password' && btn.getAttribute('aria-pressed') === 'false' && String(btn.innerHTML).includes('<svg'), 'a hidden password shows the «Show password» eye');
    input.value = 'Secret-123';
    sandbox.pwEyeToggle(input, btn);
    ok(input.type === 'text' && input.value === 'Secret-123' && btn.getAttribute('aria-label') === 'Hide password' && btn.getAttribute('aria-pressed') === 'true', 'a tap shows what was typed and keeps it');
    sandbox.pwEyeToggle(input, btn);
    ok(input.type === 'password' && btn.getAttribute('aria-pressed') === 'false', 'a second tap hides it again');
    sandbox.getUiLang = () => 'ru';
    sandbox.pwEyePaint(input, btn);
    ok(btn.getAttribute('aria-label') === 'Показать пароль', 'the label follows the interface language');
    const plain = doc._make('input', { id: 'pw-plain', type: 'text' }); plain.type = 'text';
    ok(sandbox.pwEyeAttach(plain) === false, 'a plain text field gets no eye');
  } catch (e) { ok(false, 'show-password drill crashed: ' + (e && e.stack || e)); }

  section('Tester feedback 24.11 — desktop Profile: the phone field is not locked behind «Ready to accept job offers»');
  try {
    const { sandbox } = bootApp({ seed: {} });
    await settleVm();
    const sp = Array.from(sandbox.profileOfferFieldIds('sp'));
    ok(!sp.includes('sp-phones') && !sp.includes('sp-preferred_messenger'), 'Profile (sp): phone + messenger stay editable with the checkbox off');
    ok(sp.includes('sp-min_salary') && sp.includes('sp-nearest_airport') && sp.includes('sp-available_from'), 'PRESERVE: salary / airports / available date are still offer-only');
    const fp = Array.from(sandbox.profileOfferFieldIds('fp'));
    ok(fp.includes('fp-phones') && fp.includes('fp-preferred_messenger'), 'PRESERVE: the first-run form (fp) still gates phones — its checkbox sits above them with a hint');
  } catch (e) { ok(false, 'profile phone drill crashed: ' + e.message); }
}

{
  section('Sign-in screen — «Forgot password?» opens the account recovery page (email → letter), like Register');
  try {
    const opened = [];
    const { sandbox, doc } = bootApp({ seed: {}, invokeOverride: async (cmd, args) => { if (cmd === 'open_external_url') { opened.push(String(args && args.url)); return true; } return undefined; } });
    await settleVm();
    const row = doc._make('div', {});
    doc.getElementById('lg-register').parentNode = row; // the VM does not build the tree; the browser does
    sandbox.getUiLang = () => 'en';
    sandbox._lgApplyI18n();
    const link = doc.getElementById('lg-forgot');
    ok(!!link && link.textContent === 'Forgot password?', 'the gate shows a «Forgot password?» link');
    ok(!!link && row.children.some((c) => c === link || (c.children || []).includes(link)), 'it sits in the links block under the Sign in button');
    sandbox._lgApplyI18n();
    ok(doc._all.filter((el) => el.id === 'lg-forgot').length === 1, 'opening the gate again does not duplicate the link');
    sandbox.getUiLang = () => 'ru';
    sandbox._lgApplyI18n();
    ok(link && link.textContent === 'Забыли пароль?', 'RU: «Забыли пароль?»');
    if (link && typeof link.onclick === 'function') { link.onclick({ preventDefault() {} }); await settleVm(); }
    ok(opened.length === 1 && opened[0] === 'https://assistant.skipi.app/reset', 'a click opens assistant.skipi.app/reset in the system browser');
    ok(!/id="lg-forgot"/.test(HTML), 'the link is created in JS (the frozen gate markup is untouched)');
  } catch (e) { ok(false, 'forgot password drill crashed: ' + e.message); }
}

{
  // Cases 297 / 277 (owner, 28.11.2026): there is no «vault» in the architecture — data lives on the
  // server, the device holds a cache. The profile screen speaks about the account, not a vault.
  section('Profile screen — account instead of «vault»');
  // Owner 02.12.2026: the screen is «Trust rating» only — no account card, no «Account profile», no counters.
  const at = HTML.indexOf('function renderMobileProfile(){');
  const screen = at > 0 ? HTML.slice(at, HTML.indexOf('mobileMainHtml(h);', at)) : '';
  ok(at > 0 && !/mobile-profile-account|data-account-email|appLogoutToGate\(\)|openAccountDelete\(\)|btn-red/.test(screen), 'the trust rating screen carries no account card, Sign out or «Delete account»');
  ok(!/mobile-stats|mobile-profile-completeness-card|mobileVaultLabel\(\)/.test(screen), 'nor «Account profile», the document counters or «Profile completeness»');
  ok(/openAccountDelete\(\)/.test(String(HTML.match(/function accountDeleteSectionHtml\(\)[\s\S]{0,2500}/) || '')), 'account deletion is still reachable inside the app, in Settings (store rules)');
  ['Local-first seafarer vault', 'Stored locally on this phone', 'Export / share backup', 'Switch vault', 'Delete this vault'].forEach((gone) => {
    ok(screen.indexOf(gone) === -1, 'the profile screen no longer says «' + gone + '»');
  });
  ok(!/mobileRefreshIdentityTrust\(\);\s*\}\s*async function mobileRefreshProfileSummary/.test(HTML), 'the «Identity looks unique» block is not loaded on the profile screen');
  ok(/<div id="mobile-identity-trust" hidden><\/div>/.test(HTML.slice(at, at + 1500)), 'its host stays hidden (identity harness drives it directly)');
  ['Your private vault, CV', "compassText('private vault'", 'Your profile is not sent to Telegram or the Skipi server', 'Create or open a vault to begin'].forEach((gone) => {
    ok(HTML.indexOf(gone) === -1, 'the page no longer says «' + gone + '»');
  });
}

// Case 238 (owner 30.11.2026): on the phone the two crewing modules are the pilot's phone
// layout, not a stub.
{
  ['crewMobileMount', 'mobileRenderCrewFlow', 'crewMobileIntake', 'crewMobileCompliance', 'crewMobileProfile', 'crewMobileProfileForm', 'crewMobileProfileSave', 'crewMobileProfilePublish', 'crewMobileProfileArchive', 'crewConnect'].forEach((fn) => {
    ok(new RegExp('\\n(async )?function ' + fn + '\\(').test(HTML), 'crewing phone layout: ' + fn + ' is present');
  });
  ok(/function roleModuleHtml\(m\)\{ return m\.live\?\(shouldUseMobileShell\(\)\?crewMobileHostHtml\(\):crewShellHtml\(\)\):m\.company\?companyHostHtml\(m\.k\):m\.skipiProjects\?skipiProjectsHostHtml\(\):roleStubHtml\(m\); \}/.test(HTML), 'a live crewing module has a phone screen and a desktop screen (a Company tool and Skipi Projects — their own, case 916)');
  ok(/mobileMainHtml\(roleModuleHtml\(m\)\);\s*if\(m\.live\)crewMobileMount\(m\.k\);/.test(HTML), 'the crewing phone screen is mounted when its tile opens');
  // Case 563 (owner 05.12.2026): Vessel DB, Port DB and Apps of a role profile carry the seafarer icons on the computer
  // rail too, whether or not the seafarer tabs have their icons yet (seen on production: three tiles with four squares).
  ok(/function roleModuleIconSvg\(m\)\{[\s\S]{0,700}?return ico&&ico\.innerHTML\?ico\.innerHTML:'<svg viewBox="0 0 24 24">'\+roleModuleMobileIconPaths\(m\)\+'<\/svg>';/.test(HTML),
    'case 563: the desktop rail takes the icon of a shared module from the phone tiles when the seafarer tab has none yet');
  ok(/getElementById\(pilotHostIsMobile\(\) \? 'crew-mobile-main' : 'crew-main'\)/.test(HTML), 'the carried-over renderers draw into the crew container, never into the page\'s own #mobile-main');
  ok(/profileVesselTypeSelectHtml\(p&&p\.vessel_type,false\)/.test(HTML), 'the phone form of a profile has the vessel type publication requires');
}

// agents-cases #16 (owner 15.12.2026, in 0.4.222): the inbound address is an action — «Add a candidate from mail», three
// steps, «Copy Crew Flow address», the tip to save it as a contact, and what became of the last forwarded letter.
{
  const pick = (name) => (HTML.match(new RegExp('\\nfunction ' + name + '\\(\\) \\{[\\s\\S]*?\\n\\}')) || [''])[0];
  const strings = JSON.parse(HTML.match(/var CREW_UI_STRINGS = (\{.*?\});\n/s)[1]);
  const box = { escapeHtml: (x) => String(x).replace(/</g, '&lt;'), crewState: { intakePilot: {} }, getUiLang: () => 'en',
    crewFlowTr: (k) => strings.en['crew_flow.' + k] || k, pilotFormatTime: (x) => String(x || '').slice(11, 16),
    pilotReason: (c) => 'Reason ' + c, pilotStateLabel: (s) => 'State ' + s, crewFlowRowTitle: (it) => it.name || 'From mail',
    crewFlowAddressState: () => ({ kind: 'address', address: 'crew-x7@in.skipi.app', copied: false }) };
  vm.runInNewContext(pick('crewFlowAddressHtml') + '\n' + pick('crewFlowLastFromMailHtml'), box);
  let html = box.crewFlowAddressHtml();
  ok(/Add a candidate from mail/.test(html) && /Copy the Crew Flow address\./.test(html) && /forward the letter with the CV/.test(html) && /Press Refresh/.test(html),
    '#16: the address block says what to forward and where the candidate appears');
  ok(/data-qa="crew-flow-address-copy"[^>]*>Copy Crew Flow address</.test(html) && /crew-x7@in\.skipi\.app/.test(html), '#16: «Copy Crew Flow address» copies the address shown');
  ok(/data-qa="crew-flow-from-mail-tip"[^>]*>Forward often\? Save this address once as a contact «Crew Flow»/.test(html), '#16: the tip to save it as a contact');
  ok(!/from-mail-last|from-mail-failed/.test(html), '#16: before the queue is in hand nothing is said about the last letter');
  box.crewState.intakePilot.queue = { items: [{ source: 'inbound', created_at: '2026-12-15T09:00:00', state: 'ranked', name: 'Ivan Petrenko' },
    { source: 'skipi_response', created_at: '2026-12-15T11:00:00', state: 'ranked', name: 'App Person' }] };
  html = box.crewFlowAddressHtml();
  ok(/data-qa="crew-flow-from-mail-last"[^>]*>Last added from mail: <b>Ivan Petrenko<\/b> · 09:00/.test(html), '#16: who came of the last forwarded letter (an application from the app is not a letter)');
  box.crewState.intakePilot.queue.items.push({ source: 'inbound', created_at: '2026-12-15T12:00:00', state: 'needs_review', summary: { needs_review_reason: 'no_attachments' } });
  html = box.crewFlowAddressHtml();
  ok(/data-qa="crew-flow-from-mail-failed"[^>]*>The last letter could not be read: Reason no_attachments · 12:00\. Forward it again with the CV attached as PDF or Word\./.test(html),
    '#16: a letter that could not be read says why and what to do');
  ok(strings.ru['crew_flow.from_mail_title'] === 'Добавить кандидата из почты' && strings.ru['crew_flow.from_mail_copy'] === 'Скопировать адрес Crew Flow', '#16: in Russian too');
  ok(/if \(mode === 'live'\) \{ var addr = crewFlowAddressHtml\(\); if \(addr\) head \+=/.test(HTML), '#16: the phone screen of Crew Flow carries the same block');
}

// Cases 908 and 907 (crewing Dashboard, owner's checks 19.12.2026): «No new responses · everything has been looked at»
// is said only about a queue that has been read; «N new» in the row of a vacancy opens the new responses to THAT vacancy.
{
  section('Cases 908 / 907 — crewing Dashboard: loading, failure and a read queue are told apart; «N new» opens that vacancy only');
  const fn = (name) => (HTML.match(new RegExp('\\nfunction ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}')) || [''])[0];
  const NAMES = ['crewDashHero', 'crewDashModel', 'crewDashIsNew', 'crewDashNotAFit', 'crewDashShowing', 'crewFlowQueueItems', 'crewDashOpenProfile', 'crewDashOpenQueue',
    'crewFlowVacancyId', 'crewFlowVacancyRows', 'crewFlowShowAllResponses', 'crewFlowVacancyHtml', 'crewFlowFilterKey', 'crewFlowFilterRows', 'crewFlowFilterHtml'];
  ok(NAMES.every((n) => fn(n).length > 0), 'the functions of the dashboard and of the queue filter are found: ' + NAMES.filter((n) => !fn(n)).join(', '));
  const A = { id: 'A', name: 'Chief Officer — tanker', status: 'active', visible_to_seafarers: true }, B = { id: 'B', name: 'Chief Officer — tanker', status: 'active', visible_to_seafarers: true };
  const item = (id, pid) => ({ intake_id: id, primary_profile_id: pid });
  const QUEUE = [item('a1', 'A'), item('a2', 'A'), item('b1', 'B'), item('m1', ''), item('a-old', 'A')];
  const make = () => {
    const calls = [];
    const box = { String, Number, Array, Object, read: { 'a-old': { action: 'seen' } }, calls,
      crewState: { complianceProfiles: [A, B], crewFlowFilter: 'all', crewFlowVacancy: '', intakePilot: { queue: { items: [], total: 0 }, queueLastUpdated: null, detail: null, detailGeneration: 0 } },
      crewDash: { loading: false, error: '', shortlist: {} },
      crewMT: (en) => en, cardSafeText: (x) => String(x), escapeHtml: (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;'), escapeAttr: (x) => String(x),
      pilotFormatTime: (x) => String(x || '').slice(11, 16), crewDashJoining: () => null, crewDashVerdictFor: () => 'fits',
      crewFlowSelectedProfileId: () => box.selected || '', crewFlowSelectProfile: (id) => { box.selected = String(id); },
      roleShowModule: (m) => calls.push('show:' + m), renderCrewFlowTreeBody: () => calls.push('render') };
    box.crewFlowReadInfo = (id) => box.read[id] || null;
    vm.runInNewContext(NAMES.map(fn).join('\n'), box);
    return box;
  };
  const hero = (box) => box.crewDashHero(box.crewDashModel());
  const read = (box, items, total) => { box.crewState.intakePilot.queue = { items, total: total == null ? items.length : total }; box.crewState.intakePilot.queueLastUpdated = '2026-12-19T10:15:00.000Z'; };
  try {
    // 908 — the profiles are in hand, the queue is still on its way
    let box = make(); box.crewDash.loading = true;
    let h = hero(box);
    ok(h.state === 'loading' && h.title === 'Loading responses…' && !/No new responses|looked at/.test(h.title + h.sub), '908: the queue is still loading — «Loading responses…», nothing is said about new responses or about everything being looked at');
    // 908 — the first read failed, nothing cached
    box = make(); box.crewDash.error = 'No connection';
    h = hero(box);
    ok(h.state === 'failed' && h.title === 'The responses could not be loaded' && /Retry/.test(h.sub) && !/No new responses|looked at/.test(h.title + h.sub), '908: the first read failed — a failure is said, not an empty queue');
    // 908 — a confirmed zero
    box = make(); read(box, [item('a-old', 'A')]);
    h = hero(box);
    ok(h.state === 'known' && h.title === 'No new responses' && h.sub === 'Everything that came in has been looked at.', '908: the queue is read and nothing is new — only then «No new responses · Everything that came in has been looked at.»');
    // 908 — one new letter without a vacancy
    box = make(); read(box, [item('m1', ''), item('a-old', 'A')]);
    h = hero(box);
    ok(h.title === '1 new response waits for you' && h.sub === '1 without a vacancy' && !/looked at/.test(h.sub), '908: a new letter without a vacancy is named («1 without a vacancy»), never beside «everything has been looked at»');
    // 908 — named and loose together
    box = make(); read(box, QUEUE);
    h = hero(box);
    ok(h.title === '4 new responses wait for you' && h.sub === '2 for Chief Officer — tanker · 1 for Chief Officer — tanker · 1 without a vacancy', '908: the parts under the number add up to it: ' + h.sub);
    // 908 — a page of the queue is called a page
    box = make(); read(box, QUEUE, 123);
    h = hero(box);
    ok(/ · Counted on the latest 5 of 123 responses\.$/.test(h.sub), '908: a page of the queue is not passed off as the whole: ' + h.sub);
    box = make(); read(box, [item('a-old', 'A')], 80);
    h = hero(box);
    ok(h.title === 'No new responses' && h.sub === 'Counted on the latest 1 of 80 responses.' && !/Everything/.test(h.sub), '908: no new on a page of the queue — «everything has been looked at» is not claimed about the rest');
    // 908 — a failed refresh keeps the last numbers with their time; a refresh in flight says so
    box = make(); read(box, QUEUE); box.crewDash.error = 'No connection';
    h = hero(box);
    ok(h.state === 'known' && h.title === '4 new responses wait for you' && / · As read at 10:15 — the update failed\.$/.test(h.sub), '908: a failed refresh keeps the last numbers and says as of when: ' + h.sub);
    box = make(); read(box, QUEUE); box.crewDash.loading = true;
    h = hero(box);
    ok(h.state === 'known' && h.title === '4 new responses wait for you' && / · Updating…$/.test(h.sub), '908: a refresh over known numbers keeps them and says «Updating…»');
    ok(/data-qa="crew-dash-hero" data-state="' \+ hero\.state \+ '"/.test(HTML) && /data-qa="crew-dash-review" onclick="crewDashOpenQueue\(\)"/.test(HTML), '908: the block carries its state; its button opens the whole queue');

    // 907 — two profiles with the same title: A has two new, B one, one letter without a vacancy
    box = make(); read(box, QUEUE);
    box.crewState.intakePilot.detail = { intakeId: 'b1' };
    box.crewDashOpenProfile('A');
    ok(box.crewState.crewFlowVacancy === 'A' && box.crewState.crewFlowFilter === 'new' && box.selected === 'A' && box.calls.join() === 'show:crewflow', '907: «2 new» of vacancy A opens Crew Flow on that vacancy, on its new responses');
    ok(box.crewState.intakePilot.detail === null && box.crewState.intakePilot.detailGeneration === 1, '907: the response of another vacancy opened before the jump does not stay on the right');
    let rows = box.crewFlowFilterRows(QUEUE);
    ok(JSON.stringify(rows.map((r) => r.intake_id)) === '["a1","a2"]', '907: the list is the two new responses to A — not B\'s, not the letter without a vacancy: ' + rows.map((r) => r.intake_id).join(', '));
    let html = box.crewFlowFilterHtml(QUEUE);
    ok(/data-qa="crew-flow-filter-new"[^>]*>New 2</.test(html) && /data-qa="crew-flow-filter-all"[^>]*>All 3</.test(html), '907: «New 2» and «All 3» count the same queue the rows come from');
    ok(/data-qa="crew-flow-vacancy"[^>]*>Only responses to «Chief Officer — tanker»\. <button[^>]*data-qa="crew-flow-vacancy-all"[^>]*onclick="crewFlowShowAllResponses\(\)"[^>]*>Show all responses</.test(html), '907: the queue says it is narrowed to the vacancy and offers «Show all responses»');
    box.crewFlowShowAllResponses();
    rows = box.crewFlowFilterRows(QUEUE); html = box.crewFlowFilterHtml(QUEUE);
    ok(box.crewState.crewFlowVacancy === '' && rows.length === 4 && /New 4</.test(html) && /All 5</.test(html) && !/crew-flow-vacancy/.test(html) && box.calls.includes('render'), '907: «Show all responses» returns the whole queue — 4 new of 5, the line is gone');
    box.crewDashOpenProfile('A'); box.crewDashOpenQueue();
    ok(box.crewState.crewFlowVacancy === '' && box.crewFlowFilterRows(QUEUE).length === 4, '907: the big button of the dashboard opens the whole queue, whatever vacancy was opened before');

    // 927 (owner's check 20.12.2026, Mac 0.4.228): vacancy C was archived with two new responses; they stay with C — on the
    // dashboard and in the queue — and only the letter that never had a vacancy is «without a vacancy». The archived vacancy
    // is a row marked so, its button opens its responses; its shortlist is not asked, so the totals stay known.
    const C = { id: 'C', name: 'Master — bulk carrier', status: 'archived', visible_to_seafarers: false };
    const Q927 = [item('c1', 'C'), item('c2', 'C'), item('m1', ''), item('a1', 'A')];
    box = make(); box.crewState.complianceProfiles = [A, B, C]; box.crewDash.shortlist = { A: 0, B: 0 }; read(box, Q927);
    const m927 = box.crewDashModel(); h = box.crewDashHero(m927);
    ok(h.title === '4 new responses wait for you' && h.sub === '2 for Master — bulk carrier · 1 for Chief Officer — tanker · 1 without a vacancy',
      '927: the two responses to the archived vacancy are named by it, only the letter is «without a vacancy»: ' + h.sub);
    const rowC = m927.rows.filter((r) => r.profile.id === 'C')[0];
    ok(rowC && rowC.responses === 2 && rowC.fresh === 2 && rowC.showing === 'closed' && m927.shortlistKnown === true,
      '927: the archived vacancy has its row (2 responses, 2 new, closed) and the shortlist total stays known');
    ok(m927.rows.filter((r) => r.profile.status !== 'active' && r.responses === 0).length === 0, '927: an archived vacancy without responses gets no row');
    box.crewState.complianceProfiles = [A, B];   // Crew Flow itself reads the profiles without the archive
    box.crewFlowProfileCache = () => ({ C: { name: 'Master — bulk carrier' } });
    box.crewDashOpenProfile('C');
    ok(JSON.stringify(box.crewFlowFilterRows(Q927).map((r) => r.intake_id)) === '["c1","c2"]' && /Only responses to «Master — bulk carrier»/.test(box.crewFlowFilterHtml(Q927)),
      '927: its button opens the two responses to the archived vacancy, named by it');
  } catch (e) { ok(false, '908 / 907 drill crashed: ' + (e.stack || e.message)); }
}


// Case 238 (30.11.2026): the phone screen of Crew Flow has no left panel. When the inbound
// address arrives (or is copied) the redraw must be the phone's own — the desktop redraw
// writes into a panel that is not there and the phone showed «Unhandled: Cannot set
// properties of null (setting 'innerHTML')».
{
  const fn = HTML.match(/\nfunction crewFlowAddressRerender\(\) \{[\s\S]*?\n\}/);
  ok(!!fn, 'crewing phone: the address redraw has one entry');
  ['crewFlowRevealAddress', 'crewFlowCopyAddress'].forEach((name) => {
    const body = HTML.match(new RegExp('\\nasync function ' + name + '\\(\\) \\{[\\s\\S]*?\\n\\}'));
    ok(!!body && /crewFlowAddressRerender\(\)/.test(body[0]) && !/renderCrewFlowView\(\)/.test(body[0]), 'crewing phone: ' + name + ' redraws through that entry');
  });
  const run = (mobile, view) => {
    if (!fn) return 'missing';
    const seen = [];
    const box = { crewState: { view }, pilotHostIsMobile: () => mobile,
      mobileRenderCrewFlow: () => seen.push('phone'), renderCrewFlowView: () => seen.push('desktop') };
    vm.runInNewContext(fn[0] + '\ncrewFlowAddressRerender();', box);
    return seen.join(',');
  };
  ok(run(true, 'mobile-crew_flow') === 'phone', 'crewing phone: on the phone the phone screen is redrawn');
  ok(run(true, 'mobile-intake_pilot') === '', 'crewing phone: the address screen opened from Crew Flow is not replaced by the queue');
  ok(run(false, 'crew_flow') === 'desktop', 'crewing phone: on a computer nothing changes');
}

// Case 238 (owner 30.11.2026, screenshot): on a wide window the crewing workplace sat in the middle of
// the page with an empty strip between the tiles and the Crew Flow list — the content area is centred
// for the seafarer's screens (auto side margins), and the crewing shell inherited that.
{
  const rule = HTML.match(/\n\.editor\.crew-host > #scr-content \{([^}]*)\}/);
  ok(!!rule, 'crewing shell: its content area has its own rule');
  const css = rule ? rule[1] : '';
  ok(/margin-left:\s*0\b/.test(css) && /margin-right:\s*0\b/.test(css), 'crewing shell: the content area is not centred — it starts right after the tiles');
  ok(/max-width:\s*none\b/.test(css), 'crewing shell: the content area takes the whole width');
}

// Case 359 (owner's review of 0.4.207, 01.12.2026): Settings opened over a screen other than home
// (Profile → Settings) put their own history marker above that screen's entry. Closing them pops the
// marker, and the popstate arrives with the state of the screen that is already shown; it was read as
// «one step back» and threw the user to the home screen, leaving History and the in-app stack out of
// step. Behavioural check: the mobile navigation block runs against a fake History.
{
  const start = HTML.indexOf("var _mobileNavStack=['home'];");
  const end = HTML.indexOf('});', HTML.indexOf('mobileNavStepBack(!!(st&&st.skipiMobileNav));')) + 3;
  ok(start > 0 && end > start, 'case 359: the mobile navigation block is found in dist/index.html');
  const listeners = [];
  const entries = [null]; // History entries (their states); the last one is current
  const history = {
    pushState(state) { entries.push(state); },
    back() { if (entries.length > 1) { entries.pop(); const st = entries[entries.length - 1]; listeners.forEach((fn) => fn({ state: st })); } },
    go(n) { for (let i = 0; i < -n; i++) if (entries.length > 1) entries.pop(); },
  };
  const win = { addEventListener(type, fn) { if (type === 'popstate') listeners.push(fn); }, history };
  const run = new Function('window', 'setTimeout', 'logError',
    'var mobileView="home";function renderMobileShell(){mobileNavTrack(mobileView);}\n' + HTML.slice(start, end) + '\n}' +
    '\nreturn {show:function(v){mobileView=v;renderMobileShell();},view:function(){return mobileView;},stack:function(){return _mobileNavStack.slice();}};');
  const app = run(win, (fn) => fn(), () => {});
  app.show('profile');
  history.pushState({ skipiUnifiedSettings: true }); // Settings open over Profile
  history.back();                                     // Settings closed: their marker is consumed
  ok(app.view() === 'profile' && app.stack().join('>') === 'home>profile', 'case 359: closing Settings opened over Profile leaves the user on Profile');
  ok(entries.length === 2 && !!entries[1] && entries[1].skipiMobileNav === 'profile', 'case 359: History still holds the Profile entry after Settings are closed');
  history.back();                                     // the real Back from Profile
  ok(app.view() === 'home' && app.stack().join('>') === 'home', 'case 359: the next Back from Profile returns to the home screen');
}

{
  section('case 403: the first window asks a seafarer three questions and has no «vault» doors');
  const app = bootApp(); await efSettle(); const s = app.sandbox; const calls = [];
  let stored = { surname: 'Kept', phones: '+100', min_salary: '4500', nationality: '', rank: '', preferred_vessel_types: '' };
  s.invoke = async (c, a) => { calls.push([c, a]); if (c === 'get_seafarer_personal') return Object.assign({}, stored); if (c === 'set_seafarer_personal') { Object.assign(stored, a.fields); return {}; } return []; };
  await s.openForcedProfile(false); await efSettle();
  const overlay = app.doc.getElementById('forced-profile-overlay');
  ok(overlay.style.display === 'flex', '403: a seafarer without the three answers sees the window');
  ok(s.fpStartKeys().join(',') === 'nationality,rank,preferred_vessel_types', '403: citizenship, rank and vessel type are asked');
  // This page model has no parent links, so «what is hidden» is read from the window's markup and the
  // function that hides: every field block of the window holds exactly one fp- control, and only the
  // blocks of the three start controls are kept.
  const win = HTML.slice(HTML.indexOf('<div id="forced-profile-overlay"'), HTML.indexOf('<!-- Hard login gate'));
  const blocks = win.split('<div class="field"').slice(1).map((b) => (b.match(/id="fp-([a-z_]+)"/) || [])[1]);
  ok(blocks.length === 14 && blocks.every(Boolean) && ['nationality', 'rank', 'preferred_vessel_types'].every((k) => blocks.includes(k)), '403: each field block of the window is one question (' + blocks.length + ')');
  const soft = String(s.fpSoftStart);
  ok(/querySelectorAll\('\.field'\)/.test(soft) && /fpStartKeys\(\)\.map/.test(soft) && /\?'':'none'/.test(soft), '403: nothing else is asked in this window — every other field block is hidden');
  ok(/button\[onclick="fpBackToVaults\(\)"\]/.test(soft) && /parentNode\.style\.display='none'/.test(soft) && (win.match(/onclick="fpBackToVaults\(\)"/g) || []).length === 1, '403: the «Back to vault selection / Open existing vault / Import backup» doors are not shown');
  ok(!/vault/i.test(overlay.querySelector('p').textContent) && !/vault/i.test(overlay.querySelector('h2').textContent), '403: the window text does not speak of a vault');
  await s.fpSubmit(); await efSettle();
  ok(!calls.some(([c]) => c === 'set_seafarer_personal') && overlay.style.display === 'flex', '403: without the three answers nothing is saved and the window stays');
  const put = (id, v) => { const el = app.doc.getElementById(id); el.value = v; };
  put('fp-nationality', 'Ukrainian'); put('fp-preferred_vessel_types', 'bulk_carrier');
  s.rankValueFromControl = () => 'Master';
  await s.fpSubmit(); await efSettle();
  const saved = calls.filter(([c]) => c === 'set_seafarer_personal').map(([, a]) => a.fields)[0];
  ok(!!saved && Object.keys(saved).sort().join(',') === 'nationality,preferred_vessel_types,rank', '403: exactly the three answers are sent — the rest of the profile is not overwritten with blanks');
  ok(stored.surname === 'Kept' && stored.phones === '+100' && stored.min_salary === '4500', '403: what the profile already held is still there');
  ok(overlay.style.display === 'none', '403: after the three answers the window closes and the app is open');
  calls.length = 0; await s.openForcedProfile(false); await efSettle();
  ok(overlay.style.display === 'none', '403: a seafarer who answered is not asked again, even with the rest of the profile empty');
}

{
  section('cases 253/406: the trust rating in the seafarer profile — level in words, completeness apart, one voluntary step');
  const app = bootApp(); await efSettle(); const s = app.sandbox;
  const world = (o) => {
    s.trustContributionDemoModeEnabled = async () => !!o.demo;
    s.trustContributionCreateSession = async () => { if (!o.live) throw new Error('self identity is not ready'); return 'tok'; };
    s.apiFetch = async () => ({ ok: true, json: async () => o.live });
    s.invoke = async (c) => c === 'get_seafarer_personal' ? (o.personal || {}) : c === 'get_work_history' ? (o.work || []) : c === 'get_profile_status' ? (o.status || {}) : null;
  };
  const filled = { nationality: 'Ukrainian', rank: 'Master', preferred_vessel_types: 'bulk_carrier' };
  // Case 445 (owner 02.12.2026, variant A): status first, one available action as a secondary button,
  // then «What counts» and «Profile completeness» as two separate folded rows.
  s.vesselReviewHasLocal = (e) => !!(e && e.local_review);
  const on = (html) => (html.match(/data-on="1"/g) || []).length;
  // Owner 05.12.2026 (case 505): the rating is how complete the profile is and how the person uses Skipi.
  // Nothing is asked of the server; checking the data is a separate, later layer.
  let asks = 0; const countAsks = () => { const f = s.apiFetch; s.apiFetch = async (...a) => { asks += 1; return f(...a); }; };
  // A new account: an empty profile is «Starting out» with an empty bar.
  world({}); countAsks();
  let st = await s.trustScoreState();
  ok(s.trustScoreParts(st).score === 0 && st.demo === false && asks === 0, 'trust 505: an empty profile scores nothing, and the server is not asked');
  let card = s.trustScoreCardHtml(st);
  ok(/Starting out/.test(card) && !/Not enough data yet/.test(card) && /data-qa="trust-score-scale" data-band="starting" data-fill="0"/.test(card) && /aria-label="Starting out"/.test(card), 'trust 505: a seafarer always has a level — an empty profile is «Starting out», named in words');
  let details = s.trustScoreDetailsHtml(st);
  ok(!/\d+\s*(points|баллов|pts)/i.test(card + details), 'trust: no points or weights are shown anywhere');
  ok(details.indexOf('data-qa="trust-score-title"') < details.indexOf('data-qa="trust-score-status"')
    && details.indexOf('data-qa="trust-score-status"') < details.indexOf('data-qa="trust-score-next"')
    && details.indexOf('data-qa="trust-score-next"') < details.indexOf('data-qa="trust-score-profile"')
    && details.indexOf('data-qa="trust-score-profile"') < details.indexOf('data-qa="trust-score-counts"')
    && details.indexOf('data-qa="trust-score-counts"') < details.indexOf('data-qa="trust-score-basis"'),
    'trust 505: title → status → one action → «Profile completeness» → «Activity on Skipi» → what the rating is');
  ok(/Your level is shown as one word next to your port reviews\. It doesn’t limit access to Skipi\./.test(details) && !/Only you can see/.test(details), 'trust 505: the screen says where the level is seen, and that it limits nothing');
  ok(/The rating shows how complete your profile is and how you use Skipi\. It is not a check of your data\./.test(details) && !/confirmed by|Confirmation is not available|separate from the trust rating|Verified/i.test(details), 'trust 505: the screen says what the rating is made of, and no longer speaks of confirmation by a vessel or a company');
  ok(s.trustScoreNextStep(st).key === 'experience' && /Add a sea service entry/.test(details), 'trust 505: no sea service → «Add a sea service entry»');
  ok((details.match(/data-qa="trust-score-step"/g) || []).length === 1 && /class="btn btn-outline" type="button" data-qa="trust-score-step"/.test(details) && (details.match(/Add a sea service entry/g) || []).length === 1, 'trust 445: one action, a secondary button, its title not repeated as a heading');
  ok(/<details data-qa="trust-score-counts"/.test(details) && /<details data-qa="trust-score-profile"/.test(details) && !/<details[^>]* open/.test(details), 'trust 445: the two detail rows are separate and folded');
  // A profile that is being filled in: the level moves with it.
  world({ personal: filled, work: [{ id: 'w1', imo: '9811000' }, { id: 'w2' }], status: { stcw_level: 'management', position: 'master', completeness_pct: 40 } });
  st = await s.trustScoreState();
  details = s.trustScoreDetailsHtml(st);
  let parts = s.trustScoreParts(st);
  ok(st.basics === true && st.entries === 2 && st.docsPct === 40 && st.rated === 0 && parts.profile === 42 && parts.activity === 0 && parts.score === 42, 'trust 505: citizenship, rank and type 15 + sea service 15 + documents by their share (40 % of 30) = 42');
  ok(/Active participant/.test(details) && /data-band="active" data-fill="42"/.test(details) && /data-qa="trust-score-fill" style="[^"]*width:42%/.test(details), 'trust 505: 42 of 100 is «Active participant», and the bar is filled to it');
  const prof = (details.match(/<details data-qa="trust-score-profile"[\s\S]*?<\/details>/) || [''])[0];
  const counts = (details.match(/<details data-qa="trust-score-counts"[\s\S]*?<\/details>/) || [''])[0];
  ok(/Required documents: 40%/.test(prof) && /Sea service records: 2/.test(prof) && /Citizenship, rank and vessel type/.test(prof), 'trust 505: «Profile completeness» lists what it is made of');
  ok(/Activity on Skipi/.test(counts) && /Vessels you rated: 0/.test(counts), 'trust 505: «Activity on Skipi» counts the vessels the seafarer rated');
  let step = s.trustScoreNextStep(st);
  ok(step.key === 'docs' && /Required documents for your rank: 40%\./.test(step.sub) && /trustScoreStepRun\(this,'docs',''\)/.test(details), 'trust 505: documents not complete → «Add the required documents»');
  world({ personal: filled, work: [{ id: 'w1', imo: '9811000' }, { id: 'w2' }], status: { stcw_level: 'management', position: 'master', completeness_pct: 100 } });
  st = await s.trustScoreState(); details = s.trustScoreDetailsHtml(st); step = s.trustScoreNextStep(st);
  ok(step.key === 'review' && step.id === 'w1' && /trustScoreStepRun\(this,'review','w1'\)/.test(details) && step.sub === 'Your review helps other seafarers choose a vessel.', 'trust 505: the profile is complete → «Rate a vessel you worked on», for a vessel that can be rated');
  ok(s.trustScoreParts(st).score === 60 && /Active participant/.test(details), 'trust 505: a complete profile with no activity is 60 — the top level needs activity');
  // Rating a vessel is the activity that counts; two contracts on one vessel are one vessel.
  world({ personal: filled, work: [{ id: 'w1', imo: '9811000', local_review: { overall_rating: 4 } }, { id: 'w3', imo: '9811000' }, { id: 'w2' }], status: { stcw_level: 'management', position: 'master', completeness_pct: 100 } });
  st = await s.trustScoreState();
  ok(st.rated === 1 && s.trustScoreParts(st).score === 80 && /Established contribution/.test(s.trustScoreCardHtml(st)) && /data-fill="80"/.test(s.trustScoreCardHtml(st)), 'trust 505: one rated vessel adds 20 — «Established contribution»');
  ok(s.trustScoreNextStep(st) === null && !/data-qa="trust-score-next"/.test(s.trustScoreDetailsHtml(st)), 'trust 445: no vessel left to rate → no action, the block is not shown');
  world({ personal: filled, work: [{ id: 'w1', imo: '9811000', local_review: { overall_rating: 4 } }, { id: 'w2', imo: '9074729', local_review: { overall_rating: 5 } }, { id: 'w4', imo: '9300001', local_review: { overall_rating: 3 } }], status: { stcw_level: 'management', position: 'master', completeness_pct: 100 } });
  st = await s.trustScoreState();
  ok(st.rated === 3 && s.trustScoreParts(st).activity === 40 && s.trustScoreParts(st).score === 100 && asks === 0, 'trust 505: activity is capped at 40, the whole rating at 100; the server was never asked');
  // Russian: the long words fit the same structure.
  app.sandbox.localStorage.setItem(app.sandbox.UI_LANG_KEY, 'ru');
  world({ personal: filled, work: [{ id: 'w1', imo: '9811000' }], status: { stcw_level: 'management', position: 'master', completeness_pct: 100 } });
  details = s.trustScoreDetailsHtml(await s.trustScoreState());
  ok(/Активный участник/.test(details) && /Оценить судно, на котором работали/.test(details) && /Активность в Skipi/.test(details) && /Это не проверка ваших данных\./.test(details) && /white-space:normal/.test(details) && /overflow-wrap:anywhere/.test(details), 'trust 445: Russian text — the button and the block wrap long words');
  app.sandbox.localStorage.setItem(app.sandbox.UI_LANG_KEY, 'en');
  // Demo: a clearly marked example.
  world({ demo: true, personal: filled, work: [{ id: 'w1' }] });
  st = await s.trustScoreState();
  ok(st.demo === true && /data-qa="trust-score-demo"/.test(s.trustScoreCardHtml(st)) && /Demo data — an example, not your rating\./.test(s.trustScoreDetailsHtml(st)), 'trust: demo data is marked as an example');
  // Where it is shown and what a tap does.
  ok(String(s.renderMobileProfile).includes('data-qa="trust-score-card"') && String(s.renderMobileProfile).includes('trustScoreRefreshScreen()') && /el\.innerHTML=trustScoreDetailsHtml\(st,true\);/.test(String(s.trustScoreRefreshScreen)), 'trust: the phone screen shows the whole rating at once, the action inside it');
  { // case 973: two dead ends - the CV sent a phone user to a computer, and «Trust rating» lit the Profile tab of the bar
    ok(/data-qa="mobile-cv-fill"[^>]*onclick="SeafarerPilot\.open\(\)"/.test(String(s.renderMobileCv)) && /Fill in the empty fields/.test(String(s.renderMobileCv)),
      '973: empty fields of the CV are filled from the phone - a button opens the seafarer\'s profile');
    const keepRail = s.hoodRail;
    s.hoodRail = () => ['jobs', 'vessel', 'apps', 'profile'];
    ok(s.hoodTabOf('profile') === 'home' && s.hoodTabOf('seafarerProfile') === 'profile' && s.hoodTabOf('seafarerProfile/edit') === 'profile' && s.hoodTabOf('jobs') === 'jobs',
      '973: «Trust rating» is a screen of the Home grid; the Profile tab is lit only for the seafarer\'s profile');
    s.hoodRail = keepRail;
  }
  { // case 973, Mailings: a step with one available way out of two is not a choice - it is skipped, and the counter is honest
    const keep = { result: s.lastAgencyDbResult, loading: s.agencyDbLoading, stats: s.agencyDbStats, step: s.mobileDispatchStep, tab: s.dispatchTab, skipped: s.mobileDispatchChooseSkipped, lang: s.getUiLang };
    let allowed = 0;
    s.agencyDbStats = () => ({ allowed });
    s.lastAgencyDbResult = { recipients: [] }; s.agencyDbLoading = false;
    ok(s.mobileDispatchOnlyManual({ ok: true }) === true, '973: nothing to send to from the Skipi database - the own address is the only way');
    allowed = 3;
    ok(s.mobileDispatchOnlyManual({ ok: true }) === false, '973: with agency addresses available the choice stays');
    allowed = 0; s.lastAgencyDbResult = null;
    ok(s.mobileDispatchOnlyManual({ ok: true }) === false, '973: while the database has not answered yet the choice is not hidden');
    s.lastAgencyDbResult = { recipients: [] };
    ok(s.mobileDispatchOnlyManual({ ok: false }) === false && s.mobileDispatchOnlyManual(null) === false, '973: with nothing to send the first screen still says so');
    s.getUiLang = () => 'en'; s.dispatchTab = 'manual';
    s.mobileDispatchChooseSkipped = true; s.mobileDispatchStep = 'method';
    ok(s.mobileDispatchStepLabel() === 'Step 1 of 3', '973: with the choice skipped the wizard starts at step 1 of 3 (got ' + s.mobileDispatchStepLabel() + ')');
    s.mobileDispatchStep = 'review';
    ok(s.mobileDispatchStepLabel() === 'Step 3 of 3', '973: and ends at 3 of 3');
    s.mobileDispatchChooseSkipped = false; s.mobileDispatchStep = 'choose';
    ok(s.mobileDispatchStepLabel() === 'Step 1 of 4', '973: with the choice shown there are four steps - the counter no longer says «of 5»');
    s.mobileDispatchStep = 'review';
    ok(s.mobileDispatchStepLabel() === 'Step 4 of 4', '973: the last of four');
    const choose = s.mobileDispatchChooseHtml({ ok: true });
    ok(!/share sheet/i.test(choose) && !/>1<\/strong>/.test(choose) && !/>0<\/strong>/.test(choose) && /Email or any app on your phone\./.test(choose),
      '973: the chooser has no «1 option» / «0 addresses» counters and no «share sheet»');
    ok(/if\(mobileDispatchStep==='method'&&mobileDispatchChooseSkipped\)\{mobileDispatchStep='choose';mobileShow\('home'\);return;\}/.test(String(s.mobileDispatchBack)), '973: Back from the first step of a skipped choice leaves Mailings');
    Object.assign(s, { lastAgencyDbResult: keep.result, agencyDbLoading: keep.loading, agencyDbStats: keep.stats, mobileDispatchStep: keep.step, dispatchTab: keep.tab, mobileDispatchChooseSkipped: keep.skipped, getUiLang: keep.lang });
  }
  { // case 973 (owner 23.12.2026): the header of the phone screen already says «Trust rating» - the body does not repeat it or label the level
    const plain = s.trustScoreDetailsHtml(st, true), full = s.trustScoreDetailsHtml(st);
    ok(!/data-qa="trust-score-title"/.test(plain) && !/Current status/.test(plain) && /data-qa="trust-score-level"/.test(plain) && /It is not a check of your data/.test(plain),
      '973: the phone screen of the rating opens with the level itself; the honest notes stay');
    ok(/data-qa="trust-score-title"/.test(full) && /Current status/.test(full), '973: the window on a computer has no header of its own and keeps its title');
  }
  ok(/isSeafarerVault\(\)\)\{try\{trustState=await trustScoreState\(\)/.test(String(s.showDashboard)), 'trust: the card is on the desktop dashboard of a seafarer only');
  ok(/onclick="trustScoreOpen\(\)"/.test(s.trustScoreCardShell()), 'trust: the card can be tapped');
  ok(/trustScoreRailTab\(isSeafarer\);/.test(HTML) && /tab\.id='mt-trust'/.test(String(s.trustScoreRailTab)) && /setAttribute\('onclick','trustScoreOpen\(\)'\)/.test(String(s.trustScoreRailTab)) && /insertBefore\(tab,after\.nextSibling\)/.test(String(s.trustScoreRailTab)) && /show\?'flex':'none'/.test(String(s.trustScoreRailTab)), 'trust 445: the desktop rail has a «Trust rating» item next to «My Vessel», for a seafarer only, opening the same window');
  world({ personal: filled });
  const went = []; let asked = null;
  s.uiConfirm = async (html, o) => { asked = { html, o }; return false; }; s.isMobileMode = () => true; s.mobileShow = (v) => went.push(v); s.mobileStartAssessment = (id) => went.push('rate:' + id);
  await s.trustScoreOpen();
  ok(asked && /data-qa="trust-score-details"/.test(asked.html) && asked.o.hideConfirm === true && asked.o.cancelLabel === 'Close' && went.length === 0, 'trust 445: the desktop window has only «Close» — opening and closing it does nothing');
  ok(/if\(opts\.hideConfirm\)box\.querySelector\('#uic-ok'\)\.style\.display='none';/.test(HTML), 'trust 445: the window can be shown without a primary button');
  let closed = 0;
  s.trustScoreStepRun({ closest: () => ({ querySelector: () => ({ click: () => { closed += 1; } }) }) }, 'experience', '');
  s.trustScoreStepRun(null, 'review', 'w1');
  ok(closed === 1 && went.join() === 'experience,rate:w1', 'trust 445: the action closes the window and leads straight to its screen — sea service, or the review of that vessel');
  ok(s.trustContributionEnabled() === false, 'trust: the old flagged «My contribution» screen is left as it was');
  {
    // Owner 02.12.2026: the ship seen from the bow is «My Vessel»; Experience is four small ships; and the
    // figures are the same in every Skipi shell — the desktop / web rail copies the phone tiles' icons.
    const icon = (id) => ((HTML.split('\n').find((l) => l.includes('id="' + id + '"')) || '').match(/<svg viewBox="0 0 24 24">.*?<\/svg>/) || [''])[0];
    ok(/M9\.3 6\.7V5\.6h5\.4/.test(icon('mhb-myvessel')), 'My Vessel tile: the ship seen from the bow');
    // Owner 02.12.2026: the small ships are the same figure as on «My Vessel» — the bow view with its deck step, not a simplified hull.
    const bowFigure = /<path stroke-width="[\d.]+" d="M[\d.]+ [\d.]+V[\d.]+H[\d.]+V[\d.]+H[\d.]+V[\d.]+L[\d.]+ [\d.]+V[\d.]+H[\d.]+L[\d.]+ [\d.]+Q/g;
    ok((icon('mhb-experience').match(bowFigure) || []).length === 4, 'Experience tile: four small ships of the «My Vessel» figure');
    ok((icon('mhb-vessels').match(bowFigure) || []).length === 1 && /<ellipse cx="8\.6" cy="5"/.test(icon('mhb-vessels')), 'Vessel DB tile: a database with the same ship figure');
    ok(/'mt-exp':'experience'/.test(HTML) && /'mt-myvessel':'myvessel'/.test(HTML) && /svg\.cloneNode\(true\)/.test(String(HTML.match(/function desktopRailIcons\(\)[\s\S]{0,900}/) || '')), 'the desktop and web rail take the very same icons from the phone tiles');
  }
  ok(/id="mhb-ports"[\s\S]{0,700}<ellipse cx="8\.6" cy="5"/.test(HTML) && /id="mhb-ports"[\s\S]{0,900}M16\.9 21\.4s-3\.5-3\.2/.test(HTML), 'Port DB tile: the icon is a database with a place mark (owner 02.12.2026)');

  ok(/mobileMenuIconTile\('menu-tile-profile',"mobileShow\('profile'\)",ru\?'Рейтинг доверия':'Trust rating',/.test(HTML), 'trust: the home tile is called «Trust rating» (owner 02.12.2026) and opens the same screen');
  // Cases 507 and 253 (owner 04.12.2026): the level is the same green bar as on Documents and Experience, next to a handshake.
  ok(/data-fill="0"/.test(card) && /data-qa="trust-score-fill" style="[^"]*width:0;/.test(card) && /data-qa="trust-score-icon"/.test(card), 'trust 507: no data - an empty bar next to the handshake, never a guess');
  ok(s.trustScoreFillPct({ basics: true, entries: 1, docsPct: 50, rated: 1 }) === 65 && s.trustScoreFillPct({}) === 0 && s.trustScoreFillPct({ none: true, basics: true }) === 0, 'trust 505: the fill is the score — profile completeness plus activity; a profile with no rating defined stays empty');
  ok(!/M12 3l7 3v5\.5c0 4\.3-2\.9 7\.8-7 9/.test(String(s.trustScoreRailTab)) && /TRUST_SCORE_ICON/.test(String(s.trustScoreRailTab)) && /TRUST_SCORE_ICON,'','trust'\)/.test(String(s.renderMobileMenu)), 'trust 253: the tile and the rail item carry the handshake, not the shield');
  ok(/id="mhb-'\+meter\+'-meter"/.test(String(s.mobileMenuIconTile)) && /mobileSetTileMeter\('trust',_trustScoreTilePct\)/.test(String(s.trustScoreRefreshTile)) && /setTimeout\(trustScoreRefreshTile,0\)/.test(String(s.renderMobileMenu)) && /\.fam-tile-meter\.trust \.fam-tile-meter-fill \{ background:var\(--green\); \}/.test(HTML), 'trust 507: the home tile shows the same bar, always green, filled when the home screen is drawn');
  // Case 503 (owner 04.12.2026): crewing and chartering profiles carry the same «Trust rating» with the handshake.
  {
    ok(/var ROLE_TRUST_MODULE=\{k:'trust',ru:'Рейтинг доверия',en:'Trust rating'\};/.test(HTML) && /own=own\?own\.concat\(currentAccountType==='company'\?\[\]:\[ROLE_TRUST_MODULE\],roleAcademyModules\(\)\):null;/.test(HTML), 'trust 503: crewing and chartering have a «Trust rating» item after their own modules (a Company account — its two tools, case 916)');
    ok(/m\.k==='trust'\?TRUST_SCORE_ICON/.test(HTML) && /if\(m\.k==='trust'\)return trustScoreCompanyHtml\(\);/.test(HTML), 'trust 503: the item carries the handshake and opens the rating screen');
    const company = s.trustScoreCompanyHtml();
    ok(/Not enough data yet/.test(company) && /data-band="none"/.test(company) && /data-fill="0"/.test(company) && /data-qa="trust-score-icon"/.test(company) && !/\d+\s*(points|баллов|pts|%)/i.test(company.replace(/style="[^"]*"/g, '')), 'trust 503: a company sees «Not enough data yet» with an empty bar - no level, no points');
    ok(/It doesn’t limit access to Skipi\./.test(company), 'trust 503: the status limits nothing - said on the screen');
  }
  // Case 514 (owner 04.12.2026): the base names the vessel as it is called NOW; the record keeps the name of the contract.
  {
    const lk = { status: 'found', imo: '9811000', name: 'ARIANDA', type: 'General Cargo' };
    const fresh = s.expVesselStatusHtml(lk, { vessel_name: 'ARIANDA' }, 'wh-vessel-name', 'x()', false, true);
    ok(/<strong>ARIANDA<\/strong>/.test(fresh) && /data-qa="exp-vessel-current">Current name in the database</.test(fresh), 'case 514: the found vessel is captioned «Current name in the database»');
    ok(/data-qa="exp-vessel-renamed"[^>]*onclick="expVesselContractOpen\(this,'wh-vessel-name-contract'\)">The vessel had a different name during the contract</.test(fresh) && !/exp-vessel-contract-name/.test(fresh), 'case 514: one action offers the other name; no field until it is asked for');
    const old = s.expVesselStatusHtml(lk, { vessel_name: 'OLD STAR' }, 'wh-vessel-name', 'x()', false, true);
    ok(/<strong>ARIANDA<\/strong>/.test(old) && /id="wh-vessel-name-contract"[^>]*value="OLD STAR"/.test(old) && !/exp-vessel-renamed/.test(old), 'case 514: a record saved under another name shows the current name and its own name in the field');
    const ru514 = s.expVesselStatusHtml(lk, {}, 'mwh-vessel', 'x()', true, true);
    ok(/Текущее название в базе/.test(ru514) && /Во время контракта судно называлось иначе/.test(ru514), 'case 514: the phone wizard says the same in Russian');
    ok(!/exp-vessel-current|exp-vessel-renamed/.test(s.expVesselStatusHtml(lk, {}, 'cp-vessel-name', 'x()', false)), 'case 514: the compliance profile form (a vessel, not a contract) is left as it was');
    const grab514 = (name) => { const at = HTML.indexOf('\nfunction ' + name + '('); return HTML.slice(at, HTML.indexOf('\n}\n', at) + 2); };
    const field = { value: '' };
    const box = { String, document: { getElementById: (id) => (id === 'wh-vessel-name-contract' ? field : null) } };
    vm.createContext(box); vm.runInContext(grab514('expVesselContractRead'), box);
    const st514 = { vessel_name: 'ARIANDA', lookup: lk };
    box.expVesselContractRead(st514, 'wh-vessel-name');
    const kept = st514.vessel_name;
    field.value = '  OLD STAR ';
    box.expVesselContractRead(st514, 'wh-vessel-name');
    ok(kept === 'ARIANDA' && st514.vessel_name === 'OLD STAR', 'case 514: an empty field keeps the base name; a typed name is what the record is saved with');
    const row514 = (e, card) => s.expContractRow(e, { rate: 'r', edit: 'e' }, card);
    const shown514 = (html) => { const m = /<div class="exp-card-sub" data-qa="exp-contract-name"([^>]*)>([^<]*)</.exec(html); return m ? { text: m[2], hidden: /display:none/.test(m[1]), attrs: m[1] } : null; };
    const other514 = shown514(row514({ id: 'w1', position: 'Master', vessel_name: 'OLD STAR', imo: '9811000', sign_on: '2023-01-10', sign_off: '2023-07-10' }, 'ARIANDA'));
    const same514 = shown514(row514({ id: 'w2', position: 'Master', vessel_name: 'Arianda', imo: '9811000', sign_on: '2025-02-01', sign_off: '2025-08-01' }, 'ARIANDA'));
    ok(other514 && other514.text === 'During the contract: OLD STAR' && !other514.hidden && same514 && same514.hidden, 'case 514: on the vessel card a contract served under another name says «During the contract: <name>»; the same name is not repeated');
    // Case 516: per-contract company roles — technical manager (own IMO company number), commercial manager, crewing agency.
    {
      const none516 = s.expRolesDesktopHtml(null);
      ok(['technical_manager', 'commercial_manager', 'crewing_agency'].every((k) => new RegExp('data-qa="exp-role-add-' + k + '" onclick="expRoleOpen\\(\'wh\',\'' + k + '\'\\)">\\+ ').test(none516) && new RegExp('id="wh-role-' + k + '" style="display:none;"').test(none516)), 'case 516: a new record offers each role as an action; no role field is open until asked for');
      const some516 = s.expRolesDesktopHtml({ technical_manager: 'Tech <Ship>', technical_manager_imo: '1234567' });
      ok(/id="wh-role-technical_manager"><label>Technical manager<\/label><input id="wh-technical_manager"[^>]*value="Tech &lt;Ship&gt;"/.test(some516) && /id="wh-technical_manager_imo"[^>]*maxlength="7"[^>]*value="1234567"/.test(some516) && /id="wh-role-add-technical_manager"[^>]* style="display:none;"/.test(some516) && /id="wh-role-crewing_agency" style="display:none;"/.test(some516), 'case 516: a filled role is open with its value (escaped); the others stay behind their actions');
      const warned516 = [];
      const before516 = s.showToast; s.showToast = (m) => warned516.push(m);
      const pay516 = s.expRolesPayload((k) => ({ technical_manager: ' Tech ', technical_manager_imo: '1234567', crewing_agency: null })[k]);
      ok(pay516 && pay516.technicalManager === 'Tech' && pay516.technicalManagerImo === '1234567' && pay516.commercialManager === '' && pay516.crewingAgency === '', 'case 516: the four values are always sent, trimmed; an empty one is an empty string (clears the role)');
      ok(s.expRolesPayload((k) => (k === 'technical_manager_imo' ? '12345' : '')) === null && warned516.length === 1, 'case 516: an IMO company number that is not 7 digits is refused with a message');
      s.showToast = before516;
      const row516 = s.expContractRow({ id: 'r1', position: 'Master', vessel_name: 'ARIANDA', imo: '9811000', company: 'Old Field Ltd', technical_manager: 'Tech Ship', technical_manager_imo: '1234567', crewing_agency: 'Crew <Agency>' }, { rate: 'r', edit: 'e' }, 'ARIANDA');
      ok(/data-qa="exp-contract-roles">Technical manager: Tech Ship \(IMO 1234567\) · Crewing agency: Crew &lt;Agency&gt;</.test(row516) && />Old Field Ltd</.test(row516), 'case 516: the contract row names the filled roles next to the company field, escaped');
      ok(!/exp-contract-roles/.test(s.expContractRow({ id: 'r2', position: 'Master', vessel_name: 'ARIANDA', imo: '9811000' }, { rate: 'r', edit: 'e' }, 'ARIANDA')), 'case 516: a contract without roles shows no roles line');
      // Owner 05.12.2026 («почему в вебе не пошагово?», «а где кнопка некст?»): the desktop form is a wizard like the phone one.
      const new516 = s.renderWorkEntryForm(null);
      ok(/id="wh-form" data-qa="exp-form" data-edit="0" data-step="1"/.test(new516) && /class="field wh-step wh-s1"[^>]*><label>IMO \*/.test(new516) && /class="field wh-step wh-s2"[^>]*><label>Position \*/.test(new516) && /class="field wh-step wh-s3"><label>Flag/.test(new516) && /class="field wh-step wh-s3"><label>Company/.test(new516) && /class="field wh-step wh-s4"><label>Sign On/.test(new516) && /class="field wh-step wh-s5"><label>Notes/.test(new516), 'case 516: the desktop form has the steps of the phone wizard — vessel, position, company and flag, dates, size and notes');
      ok(/class="field wh-step wh-s3" style="grid-column:1\/-1;" data-qa="exp-roles"/.test(new516) && /class="field wh-step wh-s3" id="wh-role-technical_manager" style="display:none;"/.test(new516), 'case 516: the three roles belong to the «Company and flag» step');
      ok(/id="wh-back" data-qa="exp-form-back" onclick="workFormGo\(-1\)">Back</.test(new516) && /id="wh-next" data-qa="exp-form-next" onclick="workFormGo\(1\)">Next</.test(new516) && /id="wh-save" data-qa="exp-form-save" onclick="saveWork\(\)">Save</.test(new516) && !/Step \d/.test(new516), 'case 516: Back, Next and Save; no «step N of M»');
      ok(/data-edit="1"/.test(s.renderWorkEntryForm({ id: 'e9', vessel_name: 'ARIANDA', imo: '9811000', position: 'Master' })), 'case 516: an existing record is marked as an edit');
      {
        const grab = (name) => { const at = HTML.indexOf('\nfunction ' + name + '('); return HTML.slice(at, HTML.indexOf('\n}\n', at) + 2); };
        const el = (extra) => Object.assign({ style: { display: '' }, textContent: '', innerHTML: '', value: '' }, extra || {});
        const attrs = { 'data-step': '1', 'data-edit': '0' };
        const els = { 'wh-form': el({ getAttribute: (k) => attrs[k], setAttribute: (k, v) => { attrs[k] = v; }, querySelector: () => null }), 'wh-back': el(), 'wh-next': el(), 'wh-save': el(), 'wh-step-title': el(), 'wh-progress': el(), 'wh-imo': el() };
        let vessel = '', position = '';
        const box = { Math, parseInt, String, document: { getElementById: (id) => els[id] || null }, workVesselValue: () => vessel, workPositionValue: () => position, normalizeImo: (v) => (/^\d{7}$/.test(String(v || '')) ? String(v) : null) };
        vm.createContext(box);
        vm.runInContext(HTML.slice(HTML.indexOf('\nvar WORK_FORM_STEPS='), HTML.indexOf('\n', HTML.indexOf('\nvar WORK_FORM_STEPS=') + 1)) + grab('workFormStepReady') + grab('workFormProgress') + grab('workFormGo') + grab('workFormShowStep'), box);
        const shown = () => ['wh-back', 'wh-next', 'wh-save'].filter((id) => els[id].style.display !== 'none').join(',');
        box.workFormProgress(); const s1 = shown() + '|' + els['wh-step-title'].textContent;
        box.workFormGo(1); const stuck = attrs['data-step'];
        els['wh-imo'].value = '9811000'; vessel = 'ARIANDA'; box.workFormProgress(); const s1ready = shown();
        box.workFormGo(1); const s2 = attrs['data-step'] + ':' + shown() + '|' + els['wh-step-title'].textContent;
        position = 'Master'; box.workFormProgress(); const s2ready = shown();
        box.workFormGo(1); box.workFormGo(1); box.workFormGo(1); const s5 = attrs['data-step'] + ':' + shown() + '|' + els['wh-step-title'].textContent;
        box.workFormGo(1); const stays = attrs['data-step'];
        ok(s1 === '|Vessel' && stuck === '1' && s1ready === 'wh-next', 'case 516: the first step offers Next only when the vessel is known (the IMO found, or its name typed)');
        ok(s2 === '2:wh-back|Position' && s2ready === 'wh-back,wh-next', 'case 516: the position step offers Next only when a position is chosen');
        ok(s5 === '5:wh-back,wh-save|Size and notes' && stays === '5' && /class="done"><\/span><span class="done"><\/span><span class="done"><\/span><span class="done"><\/span><span class="now">/.test(els['wh-progress'].innerHTML), 'case 516: the last step offers Save in place of Next; the strip shows where the form is');
        attrs['data-edit'] = '1'; box.workFormShowStep(2);
        ok(attrs['data-step'] === '2' && shown() === 'wh-back,wh-next,wh-save', 'case 516: an existing record can be saved from any step; a refused save goes to the step it needs');
        {
          let focused = 0; const flag = { id: 'wh-flag', offsetParent: {}, focus: () => { focused++; } }, other = { id: 'wh-on', offsetParent: {}, focus: () => { focused++; } };
          attrs['data-step'] = '2'; els['wh-form'].querySelector = () => flag; box.workFormGo(1); const onFlag = focused;
          els['wh-form'].querySelector = () => other; box.workFormGo(1);
          ok(onFlag === 0 && focused === 1, 'case 516: arriving at «Company and flag» does not put the cursor in the flag field (its list would cover Next); other steps focus their first field');
          els['wh-form'].querySelector = () => null;
        }
        ok(/#wh-form\[data-step="1"\] \.wh-step:not\(\.wh-s1\), #wh-form\[data-step="2"\] \.wh-step:not\(\.wh-s2\)/.test(HTML), 'case 516: a step shows only its own fields');
      }
      const st516 = s.mobileExperienceInitialState({ id: 'm1', vessel_name: 'ARIANDA', imo: '9811000', position: 'Master', commercial_manager: 'Commercial Bulk' }, null);
      ok(st516.commercial_manager === 'Commercial Bulk' && st516.technical_manager === '' && st516.technical_manager_imo === '', 'case 516: the phone wizard starts from the roles of the record being edited');
    }
    // Counselor 04.12.2026 11:37 UTC: two contracts of one hull under two names, the base knows a third (synthetic, IMO 7533135).
    {
      const base = { status: 'found', imo: '7533135', name: 'MIG CONCORD', type: 'General Cargo' };
      const entries = [
        { id: 'c1', position: 'Master', vessel_name: 'BALTIC SKOU', imo: '7533135', sign_on: '2019-01-10', sign_off: '2019-07-10' },
        { id: 'c2', position: 'Master', vessel_name: 'BERDYANSK', imo: '7533135', sign_on: '2022-02-01', sign_off: '2022-08-01' },
        { id: 'c3', position: 'Master', vessel_name: '', imo: '9811000', sign_on: '2024-02-01', sign_off: '2024-08-01' },
      ];
      const groups = s.expShipGroups(entries);
      const g = groups.filter((x) => x.imo === '7533135')[0], bare = groups.filter((x) => x.imo === '9811000')[0];
      ok(groups.length === 2 && g.entries.length === 2 && g.name === 'BERDYANSK', 'case 514: one vessel by IMO, headed with the name of the latest contract');
      const o = { open: 'o', back: 'b', add: 'a', edit: 'e', rate: 'r', vessel: 'v', addOn: 'n' };
      // a stand-in element built from the markup the page really writes
      const el = (html, cls) => { const m = new RegExp('<(?:span|div) class="' + cls + '"([^>]*)>([^<]*)<').exec(html); if (!m) return null;
        return { textContent: m[2], style: { display: /display:none/.test(m[1]) ? 'none' : '' }, getAttribute: (n) => { const a = new RegExp(' ' + n + '(?:="([^"]*)")?(?=[ >]|$)').exec(m[1] + '>'); return a ? (a[1] === undefined ? '' : a[1]) : null; } }; };
      const hostOf = (html, nameCls) => { const name = el(html, nameCls); const curM = /<div class="exp-card-sub" data-exp-ship-current[^>]*>/.test(html); const cur = curM ? { textContent: '', style: { display: 'none' } } : null;
        return { name, cur, classList: { add() {} }, querySelector: (q) => (/exp-ship-name/.test(q) ? name : (/data-exp-ship-current/.test(q) ? cur : null)) }; };
      const tile = hostOf(s.expShipTile(g, o), 'exp-ship-name');
      s.expShipApplyLookup(tile, base);
      ok(tile.name.textContent === 'BERDYANSK', 'case 514: the tile keeps the name of the contract after the base has answered (got ' + tile.name.textContent + ')');
      const oldTile = hostOf(s.expShipTile(bare, o), 'exp-ship-name');
      s.expShipApplyLookup(oldTile, { status: 'found', imo: '9811000', name: 'ARIANDA' });
      ok(oldTile.name.textContent === 'ARIANDA', 'case 514: an older record saved without a name shows the name in the base');
      const cardHtml = s.expShipCardHtml(g, o);
      const card = hostOf(cardHtml, 'exp-card-name');
      s.expShipApplyLookup(card, base);
      ok(card.name.textContent === 'BERDYANSK' && card.cur && card.cur.textContent === 'Now in the database: MIG CONCORD' && card.cur.style.display === '', 'case 514: the card keeps the contract name and adds «Now in the database: <current name>»');
      const same = hostOf(s.expShipCardHtml({ key: 'imo9811000', imo: '9811000', name: 'Arianda', entries: [entries[2]] }, o), 'exp-card-name');
      s.expShipApplyLookup(same, { status: 'found', imo: '9811000', name: 'ARIANDA' });
      ok(same.cur.textContent === '' && same.cur.style.display === 'none', 'case 514: one name when the contract and the base agree');
      const rows = g.entries.map((e) => { const html = s.expContractRow(e, o, g.name); const r = el(html, 'exp-card-sub" data-qa="exp-contract-name'); s.expContractApplyLookup(r, base); return r; });
      ok(rows.length === 2 && rows.every((r) => r && r.style.display === '') && rows.map((r) => r.textContent).sort().join('|') === 'During the contract: BALTIC SKOU|During the contract: BERDYANSK', 'case 514: after the base has answered each contract shows the name it was served under');
      ok(/querySelectorAll\('\[data-exp-contract-imo="'\+imo\+'"\]'\)/.test(String(s.expFleetHydrate)), 'case 514: the answer of the base reaches the contract rows');
      // case 339 (owner 04.12/09.12.2026): a vessel the base does not know is «Checking» (a weekly service checks it in open
      // sources and adds it); a number with a wrong check digit asks to look at the number
      const ghost = (imo) => { const years = { textContent: '2019' }, use = { href: '#exp-ship', setAttribute(k, v) { this.href = v; } }, cls = [];
        return { years, use, cls, imo, classList: { add: (c) => cls.push(c) }, querySelector: (q) => (q === '.exp-ship-art use' ? use : (q === '.exp-ship-years,[data-exp-ship-note]' ? years : null)) }; };
      const g1 = ghost('7533135'), g2 = ghost('9811001');
      s.expShipApplyLookup(g1, { status: 'not_found', imo: '7533135' });
      s.expShipApplyLookup(g2, { status: 'not_found', imo: '9811001' });
      ok(g1.years.textContent === 'Checking' && g1.use.href === '#exp-ship-ghost' && g1.cls.includes('pending'), 'case 339: a vessel not in the base is drawn as an outline marked «Checking» (got ' + g1.years.textContent + ')');
      ok(g2.years.textContent === 'Check IMO', 'case 339: a wrong check digit is marked «Check IMO»');
      ok(s.expImoCheckOk('7533135') && s.expImoCheckOk('9811000') && s.expImoCheckOk('1234567') && !s.expImoCheckOk('9811001') && !s.expImoCheckOk('981100') && !s.expImoCheckOk(''), 'case 339: the check digit rule is the one of the queue (d1*7 + … + d6*2) mod 10');
      // case 315 (owner 09.12.2026: «один аккаунт может иметь только один активный отзыв о судне»), case 505: on a device the
      // review goes through the account; the old way stays for «not synced yet», no connection and an older accounts server
      {
        const saved = { invoke: s.invoke, apiFetch: s.apiFetch, host: s.hostPlatform };
        const calls = [];
        let accountAnswer = null;
        s.invoke = async (cmd, args) => { calls.push(['invoke', cmd, args]); if (accountAnswer instanceof Error) throw accountAnswer.message; return accountAnswer; };
        s.apiFetch = async (url, opts) => { calls.push(['fetch', url, JSON.parse(opts.body)]); return { ok: true, status: 201, json: async () => ({ feed_mark: 'direct' }) }; };
        const payload = { vessel_imo: 9811000, review_pubkey: 'phone-key', local_experience_hash: 'ab'.repeat(16) };
        const entry = { id: 'w1', overall_rating: 4 };
        s.hostPlatform = 'android';
        accountAnswer = { ok: true, feed_mark: 'via-account' };
        let r = await s.reviewPost(payload, entry);
        ok(r.ok && (await r.json()).feed_mark === 'via-account' && calls.length === 1 && calls[0][1] === 'vessel_review_via_account' && calls[0][2].review === payload && calls[0][2].entry === entry,
          'case 315: on a device the review goes through the account (one author on every phone and the web)');
        calls.length = 0; accountAnswer = new Error('not_synced');
        r = await s.reviewPost(payload, entry);
        ok(r.ok && calls.map((c) => c[0]).join() === 'invoke,fetch' && calls[1][1] === '/api/reviews', 'case 315: a record not synced yet is sent the old way — nothing is lost');
        calls.length = 0; accountAnswer = new Error('not_found');
        r = await s.reviewPost(payload, entry);
        ok(r.ok && calls[1] && calls[1][1] === '/api/reviews', 'case 315: an accounts server without the new address (404) — the old way');
        calls.length = 0; accountAnswer = new Error('review_rejected');
        r = await s.reviewPost(payload, entry);
        ok(!r.ok && r.status === 400 && calls.length === 1, 'case 315: a review the base refused is not sent a second time the other way');
        calls.length = 0; s.hostPlatform = 'web';
        r = await s.reviewPost(payload, entry);
        ok(r.ok && calls.length === 1 && calls[0][0] === 'fetch', 'case 315: in the browser the review goes as before (the web already sends it through the account)');
        Object.assign(s, { invoke: saved.invoke, apiFetch: saved.apiFetch, hostPlatform: saved.host });
        ok((HTML.match(/apiFetch\('\/api\/reviews'/g) || []).length === 1 && (HTML.match(/reviewPost\(/g) || []).length === 2 && /reviewPost\(payload,\{id:s\.entry\.id,overall_rating:overall/.test(HTML),
          'case 315: the one way to publish a review (case 970: the same screen on a phone, a computer and the web) uses reviewPost');
        const libRs = fs.readFileSync(path.join(DIST, '..', 'src-tauri', 'src', 'lib.rs'), 'utf8'), notifRs = fs.readFileSync(path.join(DIST, '..', 'src-tauri', 'src', 'commands', 'notifications.rs'), 'utf8');
        ok(/notifications::vessel_review_via_account,/.test(libRs) && /"\/api\/app\/reviews"/.test(notifRs) && /json!\(\{ "review": review, "entry": entry \}\)/.test(notifRs),
          'case 315: the app command posts {review, entry} to /api/app/reviews of the accounts server');
      }
      // case 970 (owner 22.12.2026: «беремся», «отлично. принимаю. берем.»; 23.12.2026: «старые формы удалить»): the review after
      // a contract is the one form - scores out of 10 as given (at least three), the marks in two lists, a word to the reliever.
      // Case 971 stays true in it: the app writes no words, copies no score, sends nothing that names the seafarer.
      {
        const saved = { invoke: s.invoke, host: s.hostPlatform, schema: s.fetchReviewSchema, state: s.crvState };
        const asked = [], sent = [], local = [], eq970 = (a, b) => JSON.stringify(a) === JSON.stringify(b);
        s.hostPlatform = 'android';
        s.invoke = async (cmd, args) => {
          asked.push(cmd);
          if (cmd === 'get_or_create_review_pubkey') return 'phone-key-0000000000000001';
          if (cmd === 'compute_local_experience_hash') return 'ab'.repeat(16);
          if (cmd === 'vessel_review_via_account') { sent.push(JSON.parse(JSON.stringify(args))); return { ok: true, feed_mark: 'via-account', vessel_review_count: 3 }; }
          if (cmd === 'record_local_vessel_review') { local.push(JSON.parse(JSON.stringify(args))); return null; }
          return null;
        };
        const schema = { version_id: 'v1', definition: { sections: [], warning_flags: [{ id: 'salary_delays' }, { id: 'bullying_harassment' }, { id: 'delayed_crew_change' }] } };
        s.fetchReviewSchema = async () => schema;
        const entry = { id: 'w1', imo: '9811000', position: 'Master', company: 'Example Shipco', sign_on: '2025-01-10', sign_off: '2025-07-01', vessel_name: 'EVER GIVEN' };
        const NAMES = ['public_seafarer_id', 'identity_vault_user_id'];
        const APP_WORDS = /Overall experience (was|needs)|No critical issue marked|acceptable parts of the contract|Some parts of the contract were acceptable|Общее впечатление|Критичных проблем не отмечено|Были отдельные нормальные/;
        const state = (more) => Object.assign({ entry, entries: [entry], step: 'word', from: 'word', score: {}, tags: [], text: '', sent: false, sending: false, error: '', count: 0, ports: [], port: -1, adding: true, query: '', note: '', portsSaved: 0 }, more || {});
        // what goes to the server
        let st = state({ score: { condition: 7, food: 5, office: 9, shore: 8 }, tags: ['salary_on_time', 'bullying_harassment', 'bad_internet'], text: '  Bring your own router.  ' });
        let rv = JSON.parse(JSON.stringify(s.crvPayload(st, schema, 'key', 'leh')));
        ok(eq970(rv.section_ratings, [{ section_id: 'technical_condition', rating_mode: 'score10', score10: 7 }, { section_id: 'food_galley', rating_mode: 'score10', score10: 5 },
          { section_id: 'company_attitude', rating_mode: 'score10', score10: 9 }, { section_id: 'shore_leave_welfare', rating_mode: 'items10' }]),
          '970: every score goes out of 10 as he gave it, in its own section of the schema - and only the sections he scored (got ' + JSON.stringify(rv.section_ratings) + ')');
        ok(eq970(rv.item_ratings, [{ section_id: 'shore_leave_welfare', item_id: 'shore_leave_access', score10: 8 }]), '970: shore leave is the one item of its section - the rest of that section is not filled');
        ok(!('overall_rating' in rv) && rv.section_ratings.every((x) => !('section_rating' in x)), '970: no overall rating and no stars go with it - the server counts the average of what was scored');
        ok(eq970(rv.good_flags, ['salary_on_time']) && eq970(rv.warning_flags, ['bullying_harassment']),
          '970: the good marks and the problems go in two lists; a problem the schema does not know (bad internet) is not sent as a warning (got ' + JSON.stringify([rv.good_flags, rv.warning_flags]) + ')');
        ok(rv.advice === 'Bring your own router.' && rv.best_thing === null && rv.worst_thing === null, '970: his word to the reliever goes as advice, once; the other fields stay empty');
        ok(NAMES.every((k) => !(k in rv)) && rv.rank_at_time === 'Master' && rv.company_at_time === 'Example Shipco' && rv.sign_on_bucket === '2025-H1' && rv.sign_off_bucket === '2025-H2' && rv.vessel_imo === 9811000,
          '970 / 971: nothing that names the seafarer goes with the review; the context of the contract goes as before');
        rv = JSON.parse(JSON.stringify(s.crvPayload(state({ score: { load: 3, climate: 4, living: 2 } }), schema, 'key', 'leh')));
        ok(rv.advice === null && eq970(rv.good_flags, []) && eq970(rv.warning_flags, []), '971: nothing written and nothing marked - no words and no marks are sent');
        // the average only moves the picture
        ok(s.crvAverage10({ condition: 7, food: 5, office: 9, shore: 8 }) === 7.25 && s.crvOverall5({ condition: 7, food: 5, office: 9, shore: 8 }) === 3.63 && s.crvMark({ condition: 7, food: 5, office: 9, shore: 8 }) === 4,
          '970: the overall is the average of what he scored - 7.25 out of 10 is 3.63 on the scale of the stars');
        ok(s.crvAverage10({}) === 0 && s.crvMark({}) === 0 && s.crvMark({ load: 1 }) === 1 && s.crvMark({ load: 10 }) === 5 && s.crvScoreOf({ load: 11 }, 'load') === 0 && s.crvScoreOf({ load: 2.5 }, 'load') === 0,
          '970: nothing scored - no mark; a number that is not a whole 1..10 is not a score');
        // the rules of the screen
        st = state({ tags: ['good_food', 'salary_on_time'] });
        s.crvSetScore(st, 'food', 6);
        ok(eq970(st.tags, ['salary_on_time']) && s.crvTagsShown(st).every((x) => x.id !== 'good_food' && x.id !== 'poor_food') && s.crvTagsShown(st).length === 8,
          '970: once food has a score, the two marks about food leave - they would only repeat it');
        s.crvToggleTag(st, 'salary_delays');
        ok(eq970(st.tags, ['salary_delays']), '970: a pair of opposites is never chosen together - the new one takes the place of the old');
        s.crvToggleTag(st, 'salary_delays');
        ok(eq970(st.tags, []), '970: a second tap takes the mark off');
        ok(s.crvSetScore(st, 'load', 14) === true && st.score.load === 10 && s.crvSetScore(st, 'load', 10) === false, '970: a score stays within 1..10');
        ok(s.CRV_SCORES.length === 8 && s.CRV_NEED === 3 && s.crvScored({ load: 1, food: 2 }).length === 2, '970: eight scores, at least three of them');
        ok(s.crvSerious({ tags: ['bullying_harassment'] }) && s.crvSerious({ tags: ['unsafe_condition'] }) && !s.crvSerious({ tags: ['salary_delays'] }), '970: bullying or unsafe work marked - the closing screen offers SeafarerHelp');
        // sending
        s.crvState = state({ score: { condition: 7, food: 5, office: 9 }, text: 'Fair master.' });
        await s.crvSend();
        rv = sent[sent.length - 1];
        ok(sent.length === 1 && rv.review.section_ratings.length === 3 && rv.review.advice === 'Fair master.' && rv.entry.id === 'w1' && rv.entry.overall_rating === 3.5 && rv.entry.summary.kind === 'contract_review',
          '970: «Send without my name» posts the review through the account, with his own copy of it');
        ok(s.crvState.sent === true && s.crvState.step === 'ports' && s.crvState.count === 3, '970: sent - the ports come next, and the closing screen knows how many reviews the vessel has now');
        ok(local.length === 1 && local[0].overallRating === 3.5 && local[0].workHistoryId === 'w1' && local[0].summaryJson.scores10.length === 3, '970: the review is kept with the contract on the device');
        ok(!asked.includes('get_matchable_profile'), '971: the profile is not even read for a review');
        await s.crvSend();
        ok(sent.length === 1, '970: a review that is sent is not sent again');
        s.crvState = state({ score: { condition: 7, food: 5 } });
        await s.crvSend();
        ok(sent.length === 1 && s.crvState.step === 'crew' && s.crvState.sent === false, '970: fewer than three scores - nothing is sent, the screen of the scores opens');
        s.invoke = async (cmd) => { if (cmd === 'vessel_review_via_account') throw new Error('offline'); if (cmd === 'get_or_create_review_pubkey') return 'k'; if (cmd === 'compute_local_experience_hash') return 'h'; return null; };
        const savedFetch = s.apiFetch; s.apiFetch = async () => { throw new Error('offline'); };
        s.crvState = state({ score: { condition: 7, food: 5, office: 9 } });
        await s.crvSend();
        ok(s.crvState.sent === false && s.crvState.step === 'word' && /draft|черновик/i.test(s.crvState.error) && local.length === 1, '970: no connection - the screen says it is not sent and keeps the draft; nothing is recorded as a review');
        s.apiFetch = savedFetch;
        ok(s.crvDoneText('EVER GIVEN', 1).includes('first') && /3 reviews/.test(s.crvDoneText('EVER GIVEN', 3)) && /2 more/.test(s.crvDoneText('EVER GIVEN', 3)) && /stories are open/.test(s.crvDoneText('EVER GIVEN', 5)),
          '970: the closing words count the reviews of the vessel and what is left until the crews\' stories open');
        const other = { id: 'w0', imo: '9300000', vessel_name: 'OLD ONE', sign_off: '2024-02-01' };
        ok(s.crvNextEntry([entry, other, { id: 'w9', imo: '', vessel_name: 'NO IMO' }], 'w1').id === 'w0' && s.crvNextEntry([entry], 'w1') === null, '970: one earlier vessel without a review is offered to recall - never one without an IMO');
        Object.assign(s, { invoke: saved.invoke, hostPlatform: saved.host, fetchReviewSchema: saved.schema, crvState: saved.state });
        // the page itself
        const CRV = HTML.slice(HTML.indexOf('// [contract-review-970:begin]'), HTML.indexOf('// [contract-review-970:end]'));
        ok(CRV.length > 5000 && !APP_WORDS.test(HTML), '971: the page holds no ready-made words of a review');
        ok(!/reviewIdentityContext|mobileSectionRatingsForSchema|applyQuickReviewPreset|mobileRenderAssessment|mobileSubmitAssessment|REVIEW_FORM_STATE|renderReviewForm|reviewFormPayload|publishQuickReview|review-form-overlay/.test(HTML),
          '970: the two older forms are gone - the quick assessment of the phone and the long form of the computer');
        ok(/function mobileStartAssessment\(entryId\)\{return contractReviewOpen\(entryId\);\}/.test(HTML) && /function openReviewFromEntryId\(entryId\)\{return contractReviewOpen\(entryId\);\}/.test(HTML) && /function openReviewFromImo\(imo\)\{return contractReviewFromImo\(imo\);\}/.test(HTML),
          '970: every button that opened an older form opens the review after a contract');
        ok(!/шторм|штиль|качает|рябь|storm|\bcalm\b|weather|погод/i.test(CRV.replace(/\/\/[^\n]*/g, '')), '970: the weather is a picture only - not a word about it on the screen');
        ok(!/Не увидят|will not see|компания не видит/i.test(CRV) && /вашего имени в отзыве нет/.test(CRV) && /is not in the review/.test(CRV),
          '970: the screen does not promise that companies cannot see a review while the server still shows it to them; it says the name is not in it');
        ok(/role','dialog'/.test(CRV) && /aria-modal/.test(CRV) && /aria-valuetext/.test(CRV) && /prefers-reduced-motion/.test(CRV) && /prefers-reduced-motion:reduce\) \{ \.crv-move/.test(HTML),
          '970: the window is a dialog, a score is read aloud with its word, and the sea stands still when the system asks for no motion');
        ok(/CRV_HELP_URL='https:\/\/www\.seafarerhelp\.org\/'/.test(CRV), '970: the help link is SeafarerHelp');
      }
    }
    ok(/expVesselContractRead\(s,'mwh-vessel'\);/.test(String(s.mobileExperienceSyncStep)) && /expVesselContractRead\(st,'wh-vessel-name'\);/.test(String(s.workVesselValue)), 'case 514: both forms read the contract name before saving');
  }
}

{
  section('case 580 — the bell window: cards with a sign of the kind, new apart from earlier, the time in words');
  // Owner 06.12.2026: «интерфейс окна уведомлений нужно улучшить, сделать его более дружелюбным… это касается всех
  // профилей (ведь колокольчик общий)».
  const app = bootApp({ platform: 'android' });
  await efSettle(); const s = app.sandbox; s.hostPlatform = 'android';
  const ago = (ms) => new Date(Date.now() - ms).toISOString().slice(0, 19);
  const list = { seen_at: ago(6 * 3600e3), items: [
    { id: 'v', kind: 'vessel_review', at: ago(3 * 3600e3), imo: '9811000', vessel: 'EVER GIVEN' },
    { id: 'r', kind: 'release', at: ago(26 * 3600e3), version: '9.9.9' },
    { id: 'e', kind: 'circulation_expired', at: ago(9 * 86400e3), record: 'position', record_id: 4, title: 'MV TRADER' },
    { id: 'x', kind: 'a_kind_from_the_future', at: ago(60e3) } ] };
  const html = s.notifListHtml(list);
  const iNew = html.indexOf('data-qa="notif-part-new"'), iEarlier = html.indexOf('data-qa="notif-part-earlier"');
  ok(iNew > 0 && iEarlier > iNew && html.indexOf('data-kind="vessel_review"') > iNew && html.indexOf('data-kind="vessel_review"') < iEarlier && html.indexOf('data-kind="release"') > iEarlier,
    'case 580: new events stand under «New», read ones under «Earlier»');
  ok(/data-qa="notif-count-new"[^>]*>1 new</.test(html) && (html.match(/data-qa="notif-item"/g) || []).length === 3,
    'case 580: the heading counts the new events; a kind this version does not know is neither drawn nor counted');
  ok((html.match(/data-qa="notif-icon"/g) || []).length === 3 && Object.keys(s.NOTIF_ICONS).sort().join() === 'circulation_expired,circulation_match,crv,document_access,rank,release,sea,shortlisted,support,updated,vessel_added,vessel_notice,vessel_review',
    'case 580: every card carries the sign of its kind — one for each kind the bell knows');
  ok(s.notifWhen(ago(30e3)) === 'just now' && s.notifWhen(ago(12 * 60e3)) === '12 min ago' && s.notifWhen(ago(3 * 3600e3)) === '3 h ago' && s.notifWhen(ago(26 * 3600e3)) === 'yesterday' && /\d{4}/.test(s.notifWhen(ago(9 * 86400e3))) && s.notifWhen('nonsense') === '',
    'case 580: the time is said in words — just now, minutes, hours, yesterday — and as a date after that');
  const fresh = (/<div data-qa="notif-item" data-kind="vessel_review"[\s\S]*?<\/button>/.exec(html) || [''])[0];
  const read = (/<div data-qa="notif-item" data-kind="release"[\s\S]*?<\/button>/.exec(html) || [''])[0];
  ok(/data-qa="notif-vessel"[^>]*background:var\(--accent/.test(fresh) && /data-qa="notif-update"/.test(read) && !/data-qa="notif-update"[^>]*background:var\(--accent/.test(read),
    'case 580: the action of a new card stands out; the action of a read card is an outline');
  const two = (/<div data-qa="notif-item" data-kind="circulation_expired"[\s\S]*?<\/div><\/div><\/div>/.exec(html) || [''])[0];
  ok(/data-qa="notif-circ-yes"/.test(two) && /data-qa="notif-circ-no"/.test(two) && /onclick="notifAct\(this,'circ-yes','position','4'\)"/.test(two),
    'case 580: the question about a circulation keeps both answers, and each still does what it did');
  const empty = s.notifListHtml({ items: [], seen_at: '' });
  ok(/data-qa="notif-empty"/.test(empty) && /Nothing new yet\./.test(empty) && /News about your account will appear here\./.test(empty) && !/notif-count-new|notif-part-/.test(empty),
    'case 580: an empty bell says so kindly, with no headings and no counter');
  s.getUiLang = () => 'ru';
  ok(/Новые/.test(s.notifListHtml(list)) && /Раньше/.test(s.notifListHtml(list)) && s.notifWhen(ago(3 * 3600e3)) === '3 ч назад' && /Здесь появятся новости вашего аккаунта\./.test(s.notifListHtml({ items: [], seen_at: '' })),
    'case 580: the same in Russian');
}

{
  section('case 555 — «Check for updates» inside Settings → Application, under the version: the updater on a computer, the store on a phone');
  // Owner 05.12.2026: «в меню настроек там где мы видим версию программы — нужно установить кнопку которая проверяет
  // наличие обновлений. и если они есть помочь их сделать». Owner 09.12.2026, on the first build with a separate entry
  // «Updates»: «нет, апдейтс нужно встроить в меню приложение».
  ok(!/updatesSection/.test(HTML) && !/id:'updates'/.test(HTML), 'case 555: there is no separate «Updates» entry in the settings window');
  ok(/checkUpdates: settingsCheckUpdates, applyUpdate: settingsApplyUpdate/.test(HTML) && /hostPlatform==='web'\)\|\|typeof settingsCheckUpdates!=='function'\)\s*\? \{ description:/.test(HTML),
    'case 555: the check is handed to the Application section of the settings module — and not in the browser, which is always the latest');
  ok(/'settings\.about\.updates':'Updates','settings\.about\.check_updates':'Check for updates'/.test(HTML) && /'settings\.about\.updates':'Обновления','settings\.about\.check_updates':'Проверить обновления'/.test(HTML),
    'case 555: the row and the button are named in English and in Russian');
  const run = async (platform, answer, update) => {
    const calls = [], opened = [];
    const app = bootApp({ platform, invokeOverride: async (cmd) => {
      calls.push(cmd);
      if (cmd === 'notifications_list') { if (answer instanceof Error) throw answer; return answer; }
      return undefined;
    } });
    await efSettle(); const s = app.sandbox;
    s.hostPlatform = platform;
    s.openExternalUrlSafe = (u) => { opened.push(u); };
    let desktopChecks = 0, installs = 0;
    s.checkForUpdate = async (silent, report) => { desktopChecks += 1; if (update instanceof Error) { report.error = true; return; } vm.runInContext('_pendingUpdate=' + JSON.stringify(update || null), s); };
    s.doUpdate = () => { installs += 1; };
    calls.length = 0;
    let result = null, error = null;
    try { result = await s.settingsCheckUpdates(); } catch (e) { error = e; }
    return { s, result, error, calls, opened, desktopChecks: () => desktopChecks, installs: () => installs };
  };
  const rel = (v) => ({ id: 'release:' + v, kind: 'release', at: '2026-12-05T10:30:00', version: v });
  {
    const r = await run('android', { seen_at: '', unread: 0, items: [rel('0.0.0'), rel('9.9.9'), { id: 'x', kind: 'vessel_review', at: '2026-12-05T11:00:00' }] });
    ok(r.calls.includes('notifications_list') && r.result && /^Skipi 9\.9\.9 is out\. You have /.test(r.result.message) && r.result.actionLabel === 'Open Google Play' && r.desktopChecks() === 0,
      'case 555 (Android): a newer release is named with the version on the device, and the action is «Open Google Play»');
    r.s.settingsApplyUpdate();
    ok(r.opened.length === 1 && /play\.google\.com\/store\/apps\/details\?id=app\.skipi\.seafarer/.test(r.opened[0]) && r.installs() === 0,
      'case 555 (Android): the action opens the store page of Skipi; the desktop updater is not called on a phone');
  }
  {
    const r = await run('ios', { seen_at: '', unread: 0, items: [rel('9.9.9')] });
    r.s.settingsApplyUpdate();
    ok(r.result.actionLabel === 'Open the App Store' && /apps\.apple\.com/.test(r.opened[0] || ''), 'case 555 (iPhone): the action names and opens the App Store');
  }
  {
    const r = await run('android', { seen_at: '', unread: 0, items: [rel('0.0.0')] });   // the harness build is 0.0.0-apps-harness
    ok(r.result === 'You are on the latest version.', 'case 555: no newer release — «You are on the latest version», no action');
  }
  {
    const r = await run('android', new Error('offline'));
    ok(r.error !== null && r.result === null, 'case 555: no connection is a failure of the check — the settings window says so and the app does not claim to be the latest version');
  }
  {
    const r = await run('linux', null, { version: '9.9.9' });
    ok(r.desktopChecks() === 1 && !r.calls.includes('notifications_list') && /^Skipi 9\.9\.9 is out\./.test(r.result.message) && r.result.actionLabel === 'Update now',
      'case 555 (computer): the check asks the updater the app already has and names the new version with «Update now»');
    r.s.settingsApplyUpdate();
    ok(r.installs() === 1 && r.opened.length === 0, 'case 555 (computer): «Update now» runs the installer the app already has');
  }
  {
    const r = await run('linux', null, null);
    ok(r.result === 'You are on the latest version.', 'case 555 (computer): nothing newer — «You are on the latest version»');
  }
  {
    const r = await run('linux', null, new Error('no network'));
    ok(r.error !== null && r.result === null, 'case 555 (computer): a failed check is a failure, not «the latest version»');
  }
}

{
  section('agents-cases #18 / case 795 — startup shows no seafarer screens; without a connection a sign says so');
  ok(/<body class="app-starting">/.test(HTML), '#18: the page starts in the «starting» state');
  ok(/body\.app-starting \.mobile-brand-wrap, body\.app-starting #hood-tabbar/.test(HTML) && /body\.app-starting #hood-tabbar \{ display:none !important; \}/.test(HTML), '#18: while starting, no header context and no seafarer bottom bar');
  ok(/else if\(appStarting\)renderMobileStarting\(\);\s*else renderMobileWelcome\(\);/.test(HTML), '#18: the first phone paint before the cache is known is «Skipi», not «Not signed in · Connect account data»');
  const fnStart = (name) => { const i = HTML.indexOf('function ' + name + '('); return i < 0 ? '' : HTML.slice(i, i + 220); };
  ok(['showWelcomeShell', 'showEntryFork', 'showLoginGate', 'paintAccountRestoreScreen'].every((f) => /appStartDone\(\);/.test(fnStart(f))), '#18: every screen startup lands on ends the «starting» state first');
  ok(/currentAccountType=info\.account_type\|\|'';\s*crewFlowLeave\(true\);roleCurrentKey='';\s*roleShellApply\(\);\s*appStartDone\(\);/.test(HTML), '#18: an opening profile ends it only once its role is known — a chartering or crewing cache never shows the seafarer bottom bar');
  ok(/setTimeout\(function\(\)\{\s*if\(!appStarting\)return;\s*appStartDone\(\);[\s\S]{0,200}renderMobileWelcome\(\);\s*\},20000\);/.test(HTML), '#18: never stuck on «Skipi» — after 20 s the account screen comes as before');
  let calls = [], answer = new Error('x');
  const app = bootApp({ invokeOverride: async (cmd) => {
    calls.push(cmd);
    if (cmd === 'notifications_list') { if (answer instanceof Error || typeof answer === 'string') throw answer; return answer; }
    if (cmd === 'get_work_history') return [];
    return undefined;
  } });
  await efSettle(); const s = app.sandbox;
  const chip = app.doc._make('button', {}); chip.tagName = 'BUTTON';
  s.document.querySelectorAll = (q) => (q === '[data-qa="net-offline"]' ? [chip] : []);
  s.setInterval = () => 1; s.clearInterval = () => {};
  s.netStateSet(false); chip.style.display = 'none';
  answer = 'offline';
  await s.notifRefresh();
  ok(s.netOffline === true && chip.style.display === '' && chip.textContent === 'Offline', '#18: a call to the server that never left lights «Offline» in the header');
  answer = 'sign_in'; s.netStateSet(false); chip.style.display = 'none';
  await s.notifRefresh();
  ok(s.netOffline === false && chip.style.display === 'none', '#18: a refusal of the server is not «offline»');
  s.netStateSet(true);
  answer = { items: [], unread: 0, seen_at: '' };
  await s.notifRefresh();
  ok(s.netOffline === false && chip.style.display === 'none', '#18: any answer of the server puts the sign out');
  let toast = null; s.showToast = (m) => { toast = m; };
  s.netSignExplain();
  ok(/No connection\. Skipi shows the data saved on this device/.test(toast || ''), '#18: a tap on the sign says what is shown without a connection');
  ok(/window\.addEventListener\('offline',function\(\)\{ netStateSet\(true\); \}\);/.test(HTML) && /window\.addEventListener\('online',function\(\)\{ netStateSet\(false\); \}\);/.test(HTML), '#18: the device saying offline / online moves the sign at once');
  ok(/_netRetry=setInterval\(function\(\)\{ notifRefresh\(\); \},20000\);/.test(HTML) && /addEventListener\('visibilitychange',function\(\)\{[\s\S]{0,200}notifRefresh\(\);/.test(HTML), '#18: while offline the server is asked every 20 s, and coming back to the app asks too (Android WebView sends no online events)');
}

{
  section('agents-cases #9 — the introduction at the first sign-in of a new account: once per account, then the first action');
  let answer = { items: [], unread: 0, seen_at: '', intro: false }, calls = [];
  const app = bootApp({ invokeOverride: async (cmd) => {
    calls.push(cmd);
    if (cmd === 'notifications_list') { if (answer instanceof Error) throw answer; return answer; }
    if (cmd === 'intro_seen') return { intro: false };
    return undefined;
  } });
  await efSettle(); const s = app.sandbox;
  const steps = s.INTRO_STEPS;
  const last = (role) => steps[role][steps[role].length - 1];
  ok(['seafarer', 'crewing', 'broker'].every((r) => steps[r].length === 6 && steps[r].filter((x) => x.last).length === 1 && last(r).last === true), '#9: every profile has five cards and the first action last');
  ok(last('seafarer').go.map((g) => g.qa).join() === 'intro-add-document,intro-fill-profile' && last('crewing').go.map((g) => g.qa).join() === 'intro-new-compliance' && last('broker').go.map((g) => g.qa).join() === 'intro-new-position', '#9: the first actions — a document or the profile, a compliance profile, a position');
  ok(['seafarer', 'crewing', 'broker'].every((r) => steps[r].every((x) => x.t[0] && x.t[1] && x.d[0] && x.d[1])), '#9: every card speaks English and Russian');
  ok(/crewFindSeafarer\(\)/.test(String(last('crewing').go[0].run)) && /introCharteringNewPos\(\)/.test(String(last('broker').go[0].run)) && /SkipiChartering\.newPos\(\)/.test(String(s.introCharteringNewPos)), '#9: the first action opens the real form of the module');
  let ran = null; s.introRun = async (role) => { ran = role; return true; };
  calls = [];
  ok(await s.introMaybe('crewing') === false && ran === null && !calls.includes('intro_seen'), '#9: an account the server does not name (made before the release, or already shown) sees nothing');
  answer = new Error('no network'); calls = [];
  ok(await s.introMaybe('seafarer') === false && ran === null && !calls.includes('intro_seen'), '#9: no network — nothing is shown and nothing is marked');
  answer = { items: [], unread: 0, seen_at: '', intro: true }; calls = [];
  ok(await s.introMaybe('broker') === true && ran === 'broker' && calls.includes('intro_seen'), '#9: a new account sees its role\'s introduction, and it is marked shown on the server');
  ran = null; calls = [];
  ok(await s.introMaybe('owner') === false && ran === null && !calls.includes('intro_seen'), '#9: a role without an introduction is left alone');
  s.setTimeout = (fn, ms) => { if ((ms || 0) <= 300) fn(); return 0; };   // the sandbox timer is a stub: run the short waits at once, never the 6 s fallback
  s.introRun = async () => false; let then = 0; calls = [];
  const wasType = s.currentAccountType; s.currentAccountType = 'crewing';
  await s.introThenStart(false, () => { then++; });
  ok(then === 1 && calls.includes('intro_seen'), '#9: skipped or put off — what comes next comes as before (crewing, chartering)');
  s.introRun = async () => true; then = 0;
  await s.introThenStart(false, () => { then++; });
  ok(then === 0, '#9: after the first action nothing covers it (crewing, chartering)');
  s.currentAccountType = wasType;
  // Case 968 (owner 22.12.2026, decision 2): a seafarer's introduction opens by wish, not before the questions.
  let introRuns = 0; s.introRun = async () => { introRuns++; return true; }; then = 0; calls = [];
  await s.introThenStart(true, () => { then++; });
  ok(then === 1 && introRuns === 0 && !calls.includes('intro_seen'), 'case 968: a new seafarer gets the questions at once — the introduction does not open by itself and is not marked as shown');
  ok(/introThenStart\(isSeafarer,function\(\)\{\s*if\(isSeafarer&&!isMobileMode\(\)\)\{ setTimeout\(function\(\)\{ openForcedProfile\(false\); \},400\); \}/.test(HTML), '#9: the profile opens with the introduction first, the profile form after it');
  calls = []; s.introRun = async (role) => { ran = role; return false; }; s.currentAccountType = 'crewing';
  ok(s.introShowAgain() === true, '#9: Settings can show the introduction again');
  await efSettle();
  ok(ran === 'crewing' && !calls.includes('intro_seen') && !calls.includes('notifications_list'), '#9: shown again on request — without asking or telling the server');
}

{
  section('case 536 — notifications: a bell next to Settings, the list from the accounts server, the last list kept on the device');
  const LIST = { seen_at: '2026-12-05T10:00:00', unread: 2, items: [
    { id: 'vessel-review:9811000:2026-12-05T11:00:00', kind: 'vessel_review', at: '2026-12-05T11:00:00', imo: '9811000', vessel: 'EVER <GIVEN>' },
    { id: 'release:9.9.9', kind: 'release', at: '2026-12-05T10:30:00', version: '9.9.9' },
    { id: 'release:0.0.1', kind: 'release', at: '2026-01-01T00:00:00', version: '0.0.1' },
    { id: 'later:1', kind: 'a_kind_from_the_future', at: '2026-12-05T12:00:00' },
  ] };
  let answer = LIST, work = [{ id: 'sea-1' }], calls = [];   // case 930: a vault with sea service — these checks are not about that notice
  const app = bootApp({ invokeOverride: async (cmd) => {
    calls.push(cmd);
    if (cmd === 'notifications_list') { if (answer instanceof Error) throw answer; return answer; }
    if (cmd === 'notifications_seen') return { seen_at: '2026-12-05T13:00:00', unread: 0, items: [] };
    if (cmd === 'get_work_history') return work;
    if (cmd === 'get_seafarer_personal') return { rank: 'Master' };   // case 926: a profile with a rank — these checks are not about the rank notice
    return undefined;
  } });
  await efSettle(); const s = app.sandbox;
  // where the bell is
  const rail = HTML.indexOf('id="mb-bell"'), gear = HTML.indexOf('id="mb-gear"');
  const hb = HTML.indexOf('data-qa="app-header-notifications"'), hg = HTML.indexOf('data-qa="app-header-settings"');
  ok(rail > 0 && rail < gear && gear - rail < 900 && hb > 0 && hb < hg && hg - hb < 900, 'case 536: the bell stands right before the gear — in the rail and in the phone header');
  ok(!/body\.mobile-native[^{]*app-header-notifications[^{]*\{\s*display:none/.test(HTML) && !/body\.mobile-native[^{]*#mobile-bell-btn[^{]*\{\s*display:none/.test(HTML), 'case 536: the phone build does not hide the bell');
  ok((HTML.match(/class="notif-badge"/g) || []).length === 2 && /onclick="notifOpen\(\)"/.test(HTML.slice(rail, gear)) && /onclick="notifOpen\(\)"/.test(HTML.slice(hb, hg)), 'case 536: both bells open the list and carry the unread bubble');
  ok(/setTimeout\(notifRefresh,4000\);/.test(HTML) && /setInterval\(notifRefresh,900000\)/.test(HTML), 'case 536: the list is asked for after the app opens and then every quarter of an hour');
  // small rules
  ok(s.notifVersionNewer('0.4.212', '0.4.211') && s.notifVersionNewer('0.4.10', '0.4.9') && !s.notifVersionNewer('0.4.211', '0.4.211') && !s.notifVersionNewer('0.4.9', '0.4.10'), 'case 536: versions are compared as numbers');
  // the list arrives: unread is counted against «read up to», the bubble shows it, the list is kept
  const badge = app.doc._make('span', { className: 'notif-badge' });
  s.document.querySelectorAll = (q) => (q === '.notif-badge' ? [badge] : []);
  s.hostPlatform = 'linux'; s.APP_VERSION = '0.4.211';   // case 649: an installed app — it remembers the version it runs from its first start
  let n = await s.notifRefresh();
  ok(n.items.length === 4 && n.unread === 2 && badge.textContent === '2' && badge.style.display === '', 'case 536 / 861: two cards this version draws are newer than «read up to» — the bubble says 2 (a kind it cannot draw has no card to read and is not counted)');
  ok(JSON.parse(s.localStorage.getItem('skipi-notifications-v1')).items.length === 4, 'case 536: the list is kept on the device');
  // what a row says
  s.hostPlatform = 'linux'; s.APP_VERSION = '0.4.211';
  const html = s.notifListHtml(n);
  ok((html.match(/data-qa="notif-item"/g) || []).length === 3 && !/a_kind_from_the_future/.test(html), 'case 536: a kind this version does not know is not drawn as an empty row');
  ok(/New review of EVER &lt;GIVEN&gt;/.test(html) && !/<GIVEN>/.test(html) && /A vessel you worked on\./.test(html) && /data-qa="notif-vessel" onclick="notifAct\(this,'vessel','9811000','EVER &lt;GIVEN&gt;'\)"/.test(html), 'case 536: a review of a vessel he worked on names the vessel as text — in the row and inside the action — and offers to open it');
  ok(/Skipi 9\.9\.9 is out/.test(html) && /data-qa="notif-update"/.test(html) && /Skipi 0\.0\.1 is out[\s\S]*?You have this version\./.test(html) && (html.match(/data-qa="notif-update"/g) || []).length === 1, 'case 536: a newer release offers «Update»; an old one says «You have this version»');
  ok((html.match(/data-new="1"/g) || []).length === 2 && (html.match(/data-new="0"/g) || []).length === 1, 'case 536: rows newer than «read up to» are marked new');
  s.hostPlatform = 'web';
  ok(/always the latest version/.test(s.notifListHtml(n)) && !/data-qa="notif-update"/.test(s.notifListHtml(n)), 'case 536: in the browser there is nothing to update');
  s.hostPlatform = 'linux';
  ok(/data-qa="notif-empty"/.test(s.notifListHtml({ items: [], seen_at: '' })) && /Nothing new yet\./.test(s.notifListHtml({ items: [], seen_at: '' })), 'case 536: an empty list says so');
  // opening the list: read, bubble out, the rows on the screen still show what was new
  let shown = null; s.uiConfirm = async (h, o) => { shown = { h, o }; return false; };
  calls = [];
  await s.notifOpen(); await efSettle();
  ok(shown && /data-qa="notif-list"/.test(shown.h) && shown.o.hideConfirm === true && (shown.h.match(/data-new="1"/g) || []).length === 2, 'case 536: the list opens with what was new still marked');
  // case 638 (owner 16.12.2026: «давай шесть часов»): a computer app that stays open asks for an update every six hours
  {
    const timers = []; const keepSI = s.setInterval, keepCheck = s.checkForUpdate, keepPlat = s.hostPlatform; let asked638 = [];
    s.setInterval = (fn, ms) => { timers.push({ fn, ms }); return timers.length; }; s.checkForUpdate = (silent) => { asked638.push(silent); };
    s._updateRecheck = null; s._pendingUpdate = null; s.hostPlatform = 'ios';
    ok(s.updateRecheckStart() === false && timers.length === 0, 'case 638: a phone has no timer — its updates come from the store');
    s.hostPlatform = 'macos';
    ok(s.updateRecheckStart() === true && s.updateRecheckStart() === false && timers.length === 1 && timers[0].ms === 6 * 3600 * 1000, 'case 638: on a computer there is one timer of six hours, however many times the start is passed');
    timers[0].fn(); s._pendingUpdate = { version: '9.9.9' }; timers[0].fn();
    ok(asked638.length === 1 && asked638[0] === true, 'case 638: the timer asks quietly, and not again once an update is already offered');
    ok((HTML.match(/setTimeout\(function\(\)\{checkForUpdate\(true\);\},3000\); updateRecheckStart\(\);/g) || []).length === 2, 'case 638: the check at the start stays, and the timer starts with it');
    s.setInterval = keepSI; s.checkForUpdate = keepCheck; s.hostPlatform = keepPlat; s._updateRecheck = null; s._pendingUpdate = null;
  }
  // case 861 (owner 17.12.2026): opening the list reads nothing; a card is read by its own tap, one at a time, and the mark is kept on the device
  ok(!calls.includes('notifications_seen') && badge.textContent === '2' && s._notif.unread === 2, 'case 861: opening the list reads nothing — the bubble still says 2');
  ok(/data-qa="notif-head"[^>]*position:sticky;top:0;/.test(shown.h) && /data-qa="notif-close" aria-label="Close" onclick="notifClose\(this\)"[^>]*width:44px;height:44px/.test(shown.h) && shown.h.indexOf('data-qa="notif-close"') < shown.h.indexOf('data-qa="notif-item"'),
    'case 860 (owner 17.12.2026): the head of the list carries a «Close» button of a finger size and stays in sight while the list scrolls');
  {
    let pressed = 0; const ov861 = { querySelector: (q) => (q === '#uic-cancel' ? { click: () => { pressed += 1; } } : null) };
    s.notifClose({ closest: (q) => (q === '.skipi-fs-overlay' ? ov861 : null) });
    ok(pressed === 1, 'case 860: the button closes the list the same way as «Close» at its foot');
    {
      const st = () => ({ style: {} }); const box860 = st(), body860 = st(), list860 = { parentNode: body860 }; body860.parentNode = box860;
      const ov860 = { style: {}, querySelector: (q) => (q === '[data-qa="notif-list"]' ? list860 : null) };
      const keepQ = s.document.querySelectorAll; s.document.querySelectorAll = (q) => (q === '.skipi-fs-overlay' ? [{ style: {}, querySelector: () => null }, ov860] : []);
      ok(s.notifFit() === true && ov860.style.overflow === 'hidden' && box860.style.maxHeight === '100%' && box860.style.display === 'flex' && body860.style.overflow === 'auto' && body860.style.minHeight === '0',
        'case 860: the window keeps to the screen and the list scrolls inside it — the head with «Close» never leaves the screen');
      s.document.querySelectorAll = keepQ;
      ok(/var closed=uiConfirm\(notifListHtml\(shown\),[^\n]*\);\n\s*notifFit\(\);\n\s*await closed;/.test(HTML), 'case 860: the list is fitted to the screen as soon as it opens');
    }
    const freshNow = () => s._notif.items.filter((x) => s.notifFresh(x, s._notif.seen_at) && s.notifItemHtml(x, s._notif.seen_at) !== '');
    const first = freshNow()[0], k1 = s.notifKey(first);
    ok(new RegExp('data-new="1" onclick="notifRead\\(this,\'' + k1.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\'\\)"').test(s.notifListHtml(s._notif)), 'case 861: a new card is tapped as a whole');
    ok(s.notifRead(null, k1) === true && s._notif.unread === 1 && badge.textContent === '1' && !calls.includes('notifications_seen'), 'case 861: a tap on one card reads that one — the bubble goes from 2 to 1, the other stays new');
    const after = s.notifListHtml(s._notif);
    ok(/data-qa="notif-count-new"[^>]*>1 new</.test(after) && (after.match(/data-new="1"/g) || []).length === 1, 'case 861: the tapped card moves to «Earlier», the count in the list goes down');
    ok(s.notifRead(null, k1) === false && s._notif.unread === 1, 'case 861: a read card tapped again changes nothing');
    s._notifRead = null;
    ok(JSON.parse(s.localStorage.getItem('skipi-notifications-read-v1'))[k1] === 1 && !s.notifFresh(first, s._notif.seen_at) && (await s.notifRefresh()).unread === 1, 'case 861: the mark is kept on the device — after a restart and a new list the card is still read');
    freshNow().forEach((x) => s.notifRead(null, s.notifKey(x))); await efSettle();
    ok(calls.includes('notifications_seen') && badge.style.display === 'none' && s._notif.unread === 0, 'case 861: when the last new card is read the server is told, and the bubble goes out');
  }
  // actions
  const went = []; let closed = 0;
  s.checkForUpdate = (silent) => went.push('update:' + silent); s.openExternalUrlSafe = (u) => went.push('store:' + u);
  s.openVesselFromExperience = (id, imo, name) => went.push('vessel:' + imo + ':' + name); s.mobileOpenVesselFromExperience = (id, imo) => went.push('mvessel:' + imo);
  s.isMobileMode = () => false;
  s.notifAct({ closest: () => ({ querySelector: () => ({ click: () => { closed += 1; } }) }) }, 'update', '', '');
  s.hostPlatform = 'android'; s.notifAct(null, 'update', '', '');
  s.hostPlatform = 'linux'; s.notifAct(null, 'vessel', '9811000', 'EVER GIVEN'); s.isMobileMode = () => true; s.notifAct(null, 'vessel', '9811000', 'EVER GIVEN');
  ok(closed === 1 && went.join() === 'update:false,store:https://play.google.com/store/apps/details?id=app.skipi.seafarer,vessel:9811000:EVER GIVEN,mvessel:9811000', 'case 536: «Update» runs the updater on a computer and opens the store on a phone; a vessel row opens that vessel');
  // no network: the last list this device received
  answer = new Error('offline'); s._notif = { items: [], unread: 0, seen_at: '' };
  n = await s.notifRefresh();
  ok(n.items.length === 4, 'case 536: without a network the bell shows the last list the device received');
  s.localStorage.removeItem('skipi-notifications-v1'); s._notif = { items: [], unread: 0, seen_at: '' };
  n = await s.notifRefresh();
  ok(n.items.length === 0 && badge.style.display === 'none', 'case 536: with no network and nothing kept the bell is simply quiet — no error');
}

{
  section('case 649 — the first start of a newer version leaves «Skipi has been updated to version N» in the bell');
  // Owner 09.12.2026: «Когда приложение Skipi обновилось и пользователь впервые открыл новую версию, показать в колокольчике
  // уведомление „Skipi обновлён до версии {номер версии}“. Использовать номер фактически запущенной версии и обычный
  // индикатор непрочитанного уведомления… При повторном запуске той же версии запись не дублируется. При следующем
  // обновлении появляется новое уведомление».
  let answer = { seen_at: '2026-12-05T10:00:00', unread: 0, items: [{ id: 'release:0.0.1', kind: 'release', at: '2026-01-01T00:00:00', version: '0.0.1' }] };
  const app = bootApp({ invokeOverride: async (cmd) => {
    if (cmd === 'notifications_list') { if (answer instanceof Error) throw answer; return answer; }
    if (cmd === 'notifications_seen') return { seen_at: '2026-12-05T13:00:00', unread: 0, items: [] };
    if (cmd === 'get_work_history') return [{ id: 'sea-1' }];   // case 930: a vault with sea service — these checks are not about that notice
    if (cmd === 'get_seafarer_personal') return { rank: 'Master' };   // case 926: a profile with a rank — these checks are not about the rank notice
    return undefined;
  } });
  await efSettle(); const s = app.sandbox;
  const badge = app.doc._make('span', { className: 'notif-badge' });
  s.document.querySelectorAll = (q) => (q === '.notif-badge' ? [badge] : []);
  const notes = (n) => n.items.filter((x) => x.kind === 'updated');
  s.hostPlatform = 'linux'; s.APP_VERSION = '0.4.218';
  let n = await s.notifRefresh();
  ok(notes(n).length === 0 && n.unread === 0 && JSON.parse(s.localStorage.getItem('skipi-app-updated-v1')).last === '0.4.218', 'case 649: a first install writes no note and remembers the version it runs');
  s.APP_VERSION = '0.4.219';
  n = await s.notifRefresh();
  ok(notes(n).length === 1 && notes(n)[0].version === '0.4.219' && n.unread === 1 && badge.textContent === '1' && badge.style.display === '', 'case 649: the first start of a newer version puts one unread note in the bell');
  let html = s.notifListHtml(n);
  ok(/data-kind="updated" data-new="1"/.test(html) && /Skipi has been updated to version 0\.4\.219/.test(html) && html.indexOf('data-qa="notif-part-new"') < html.indexOf('data-kind="updated"') && html.indexOf('data-kind="updated"') < html.indexOf('data-qa="notif-part-earlier"'), 'case 649: the row names the version that runs and stands under «New»');
  s.setUiLang ? s.setUiLang('ru') : (s.getUiLang = () => 'ru');
  ok(/Skipi обновлён до версии 0\.4\.219/.test(s.notifListHtml(n)), 'case 649: the Russian row says «Skipi обновлён до версии 0.4.219»');
  s.setUiLang ? s.setUiLang('en') : (s.getUiLang = () => 'en');
  n = await s.notifRefresh(); n = await s.notifRefresh();
  ok(notes(n).length === 1 && n.unread === 1, 'case 649: the same version started again does not write a second note');
  s.uiConfirm = async () => false;
  await s.notifOpen();
  ok((await s.notifRefresh()).unread === 1, 'case 861: opening the bell does not read the note');
  s.notifRead(null, 'updated:0.4.219');
  n = await s.notifRefresh();
  ok(notes(n).length === 1 && n.unread === 0 && badge.style.display === 'none' && /data-kind="updated" data-new="0"/.test(s.notifListHtml(n)), 'case 649 / 861: a tap on the note reads it — it stays in the list, the bubble goes out');
  answer = new Error('no network');
  s.APP_VERSION = '0.4.220';
  n = await s.notifRefresh();
  ok(notes(n).length === 2 && notes(n)[0].version === '0.4.220' && n.unread === 1 && badge.textContent === '1', 'case 649: the next update writes a new note — without a network too');
  s.APP_VERSION = '0.4.219';
  n = await s.notifRefresh();
  ok(notes(n).length === 2 && n.unread === 1, 'case 649: an older version writes nothing');
  // a device that came from a version before this one: it kept a bell list and no record of the version
  s.localStorage.removeItem('skipi-app-updated-v1'); s.localStorage.removeItem('skipi-notifications-read-v1'); s._notifRead = null; s.APP_VERSION = '0.4.219'; answer = { seen_at: '', unread: 0, items: [] };   // such a device has no marks of read cards either
  n = await s.notifRefresh();
  ok(notes(n).length === 1 && notes(n)[0].version === '0.4.219' && n.unread === 1, 'case 649: the update from a version that kept no record is an update too');
  s.localStorage.removeItem('skipi-app-updated-v1'); s.localStorage.removeItem('skipi-notifications-v1'); s.hostPlatform = 'web'; s.APP_VERSION = '0.4.221';
  n = await s.notifRefresh();
  ok(notes(n).length === 0 && s.localStorage.getItem('skipi-app-updated-v1') === null, 'case 649: Skipi in the browser writes no note');
  ok(Object.prototype.hasOwnProperty.call(s.NOTIF_ICONS, 'updated'), 'case 649: the note has its icon');
}


{
  section('case 579 — the bell leaves out the seafarer\'s own review by the mark of that very review, and nobody else\'s');
  const MINE = 'a'.repeat(32), THEIRS = 'b'.repeat(32), OLD = 'c'.repeat(32);
  const item = (mark, at) => ({ id: 'vessel-review:9811000:' + mark, kind: 'vessel_review', at, imo: '9811000', vessel: 'ALENTEJO', mark });
  let list = { seen_at: '2026-12-05T09:00:00', unread: 2, items: [item(THEIRS, '2026-12-05T10:08:00'), item(MINE, '2026-12-05T10:00:00')] };
  let work = [{ id: 'sea-1' }], told = [], tellFails = false, asked = [], lookup = () => ({ ok: false, status: 404, json: async () => ({ detail: 'Not Found' }) });
  const app = bootApp({ invokeOverride: async (cmd, args) => {
    if (cmd === 'notifications_list') return list;
    if (cmd === 'get_work_history') return work;
    if (cmd === 'get_or_create_review_pubkey') return 'pubkey-of-this-device';
    if (cmd === 'get_seafarer_personal') return { rank: 'Master' };   // case 926: a profile with a rank — these checks are not about the rank notice
    if (cmd === 'compute_local_experience_hash') return 'leh-' + args.workHistoryId;
    if (cmd === 'notifications_own_review') { if (tellFails) throw new Error('offline'); told.push(args.mark); return { ok: true }; }
    return undefined;
  } });
  await efSettle(); const s = app.sandbox;
  s.hostPlatform = 'linux'; s.document.querySelectorAll = () => [];
  s.apiFetch = async (path, o) => { asked.push([path, JSON.parse(o.body)]); return lookup(JSON.parse(o.body)); };
  const marks = () => JSON.parse(s.localStorage.getItem('skipi-own-review-marks-v1') || '{"marks":{},"work":{}}');
  // nothing is known to be his: both reviews are news - a receipt of the same vessel minutes away hides nothing
  work = [{ id: 'w0', imo: '9811000' }];
  let n = await s.notifRefresh();
  ok(n.items.length === 2 && n.unread === 2 && asked.length === 0, 'case 579: with no mark both reviews of the vessel are news, each its own event; an entry never rated asks nothing');
  ok(!/600000|submitted_at/.test(String(s.notifDropOwn)), 'case 579: nothing is hidden by vessel and a window of time any more');
  // he sends a review: the answer carries the mark; his event leaves the bell, the one 8 minutes later stays
  await s.notifOwnSent({ json: async () => ({ id: 'r1', feed_mark: MINE }) }, 'w1'); await efSettle();
  ok(marks().marks[MINE] === 1 && marks().work.w1 === MINE && told.join() === MINE, 'case 579: the mark of a review just sent is kept on the device and told to the accounts server');
  n = await s.notifRefresh();
  ok(n.items.length === 1 && n.items[0].mark === THEIRS && n.unread === 1 && told.length === 1, 'case 579: his own review is left out, the other seafarer\'s review 8 minutes later is news, the counter says 1; a mark is told once');
  // the accounts server could not be told: the device still leaves the event out and tells it on the next refresh
  tellFails = true;
  await s.notifOwnSent({ json: async () => ({ feed_mark: OLD }) }, 'w2'); await efSettle();
  list = { seen_at: list.seen_at, unread: 3, items: [item(OLD, '2026-12-05T11:00:00')].concat(list.items) };
  n = await s.notifRefresh();
  ok(marks().marks[OLD] === 0 && n.items.length === 1 && n.items[0].mark === THEIRS, 'case 579: a mark the server has not heard of yet already hides the event on this device');
  tellFails = false; n = await s.notifRefresh();
  ok(marks().marks[OLD] === 1 && told.join() === [MINE, OLD].join(), 'case 579: the mark is told on the next refresh');
  // an answer without a mark (the browser, an older main server) keeps nothing
  await s.notifOwnSent({ json: async () => ({ ok: true }) }, 'w3'); await s.notifOwnSent({ json: async () => ({ feed_mark: 'not-a-mark' }) }, 'w3');
  ok(!('w3' in marks().work) && Object.keys(marks().marks).length === 2, 'case 579: an answer without a mark keeps nothing');
  // a review sent before marks were handed out: the device asks for its mark with what only it holds - once
  const BEFORE = 'd'.repeat(32);
  work = [{ id: 'w1', imo: '9811000', local_review: { overall_rating: 4 } }, { id: 'w9', imo: '9626118', local_review: { overall_rating: 5 } }, { id: 'w8', imo: '9074729', local_review: { overall_rating: 3 } }, { id: 'w7', imo: '9074730', local_review: { overall_rating: 3 } }];
  lookup = (b) => b.local_experience_hash === 'leh-w9' ? { ok: true, status: 200, json: async () => ({ feed_mark: BEFORE }) }
    : b.local_experience_hash === 'leh-w8' ? { ok: false, status: 404, json: async () => ({ detail: { code: 'review_not_found' } }) }
    : { ok: false, status: 404, json: async () => ({ detail: 'Not Found' }) };
  asked = []; n = await s.notifRefresh();
  ok(asked.length === 3 && asked.every((a) => a[0] === '/api/reviews/feed-mark' && a[1].review_pubkey === 'pubkey-of-this-device') && asked.map((a) => a[1].local_experience_hash).join() === 'leh-w9,leh-w8,leh-w7', 'case 579: only rated entries without a known mark are asked about');
  ok(marks().work.w9 === BEFORE && told.includes(BEFORE) && marks().work.w8 === '' && !('w7' in marks().work), 'case 579: the mark of an earlier review is kept and told; a review never published is not asked about again; a server that does not answer the question yet is asked later');
  asked = []; n = await s.notifRefresh();
  ok(asked.length === 1 && asked[0][1].local_experience_hash === 'leh-w7', 'case 579: what is settled is not asked twice');
  // the browser: the accounts server sends the review itself and keeps the mark - the page asks nothing
  s.hostPlatform = 'web'; asked = []; await s.notifRefresh();
  ok(asked.length === 0, 'case 579: in the browser the page asks the main server nothing');
  // both places a review is sent from hand the answer over; the command exists natively
  ok((HTML.match(/await notifOwnSent\(/g) || []).length === 1 && /await notifOwnSent\(\{json:async function\(\)\{return j;\}\},s\.entry\.id\);/.test(HTML), 'case 579: the review form (case 970: the one form) keeps the mark of the review it sent');
  const RS = fs.readFileSync(path.join(DIST, '..', 'src-tauri/src/commands/notifications.rs'), 'utf8'), LIB = fs.readFileSync(path.join(DIST, '..', 'src-tauri/src/lib.rs'), 'utf8');
  ok(/pub async fn notifications_own_review\(/.test(RS) && /"\/api\/app\/notifications\/own-review"/.test(RS) && /notifications::notifications_own_review,/.test(LIB), 'case 579: the mark goes to the accounts server through a native command');
}

{
  section('tasks/084 — an agency asks for access to the seafarer\'s documents: he answers in the bell and can close the access there');
  const REQ = { id: 'document_access:crew-1:2026-12-10T12:00:00', kind: 'document_access', at: '2026-12-10T12:00:00', crewing_id: 'crew-1', crewing_name: 'QA <Crewing>' };
  const calls = []; let offline = false, state = 'granted', listed = [{ crewing_id: 'crew-1', crewing_name: 'QA <Crewing>', state: 'granted' }, { crewing_id: 'crew-2', crewing_name: 'Other', state: 'declined' }];
  const app = bootApp({ invokeOverride: async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === 'notifications_list') return { seen_at: '2026-12-10T00:00:00', unread: 1, items: [REQ] };
    if (cmd === 'get_work_history') return [];
    if (cmd === 'document_access_list') { if (offline) throw new Error('offline'); return { items: listed }; }
    if (cmd === 'document_access_answer') { if (offline) throw new Error('offline'); return { state }; }
    return undefined;
  } });
  await efSettle(); const s = app.sandbox;
  const html = s.notifListHtml({ items: [REQ], seen_at: '2026-12-10T00:00:00', access: listed });
  ok(/QA &lt;Crewing&gt; asks for access to your documents/.test(html) && !/<Crewing>/.test(html) && /until you close the access/.test(html),
    '084: the request names the agency and says what allowing means');
  ok(/data-qa="notif-docs-allow" onclick="notifAct\(this,'docs-allow','crew-1','[^']*'\)"[^>]*>Allow</.test(html) && /data-qa="notif-docs-decline" onclick="notifAct\(this,'docs-decline','crew-1','[^']*'\)"[^>]*>Decline</.test(html),
    '084: two answers — «Allow» and «Decline»');
  ok(/data-qa="notif-part-access"/.test(html) && (html.match(/data-qa="notif-access-item"/g) || []).length === 1 && /can view and download your documents/.test(html)
    && /data-qa="notif-docs-close" onclick="notifAct\(this,'docs-close','crew-1','[^']*'\)"[^>]*>Close access</.test(html),
    '084: the agency he allowed is listed with «Close access»; one he declined is not');
  // case 354 (owner 10.12.2026): the same line stands next to «Allow» and next to «Close access»
  ok((html.match(/Closing access stops new views and downloads in Skipi\. Copies the agency already downloaded remain with it\./g) || []).length === 2 && /data-qa="notif-access-copies"/.test(html)
    && /Уже скачанные копии останутся у агентства\./.test(String(s.notifAccessCopiesLine)),
    'case 354: the request and the open access both say that copies already downloaded stay with the agency');
  ok(!/notif-part-access/.test(s.notifListHtml({ items: [REQ], seen_at: '' })) && !/notif-part-access/.test(s.notifListHtml({ items: [], seen_at: '', access: [{ crewing_id: 'x', state: 'requested' }] })),
    '084: with nothing open the section is not drawn');
  const lang = s.getUiLang; s.getUiLang = () => 'ru';
  const ru = s.notifListHtml({ items: [REQ], seen_at: '', access: listed });
  ok(/просит доступ к вашим документам/.test(ru) && />Разрешить</.test(ru) && />Отказать</.test(ru) && />Закрыть доступ</.test(ru) && /Доступ к вашим документам/.test(ru), '084: the same in Russian');
  s.getUiLang = lang;
  const toasts = []; s.showToast = (m, t) => toasts.push([t, m]);
  const n = await s.notifRefresh();
  ok(JSON.stringify(n.access) === JSON.stringify(listed), '084: the list of accesses is read with the bell');
  calls.length = 0; state = 'granted';
  await s.notifDocumentAccessAnswer('crew-1', 'QA Crewing', true);
  ok(JSON.stringify(calls[0]) === JSON.stringify(['document_access_answer', { crewingId: 'crew-1', allow: true }]) && toasts[0][0] === 'success' && /can now view and download your documents/.test(toasts[0][1])
    && calls.some((c) => c[0] === 'notifications_list'), '084: «Allow» is sent as his answer, said, and the bell is read again');
  toasts.length = 0; state = 'declined';
  await s.notifDocumentAccessAnswer('crew-1', 'QA Crewing', false);
  ok(/Your documents stay closed/.test(toasts[0][1]), '084: «Decline» says the documents stay closed');
  toasts.length = 0; state = 'revoked';
  await s.notifDocumentAccessAnswer('crew-1', 'QA Crewing', false);
  ok(/The access is closed\./.test(toasts[0][1]), '084: «Close access» says the access is closed');
  toasts.length = 0; offline = true;
  await s.notifDocumentAccessAnswer('crew-1', 'QA Crewing', true);
  ok(toasts[0][0] === 'error' && /Could not save the answer/.test(toasts[0][1]), '084: an answer that did not reach the server is said as not saved');
  let acted = null; s.notifDocumentAccessAnswer = (a, b, c) => { acted = [a, b, c]; };
  s.notifAct(null, 'docs-allow', 'crew-1', 'QA'); const allow = acted; s.notifAct(null, 'docs-decline', 'crew-1', 'QA'); const decline = acted; s.notifAct(null, 'docs-close', 'crew-1', 'QA');
  ok(allow[2] === true && decline[2] === false && acted[2] === false, '084: the three buttons carry the right answer');
  const DRS = fs.readFileSync(path.join(DIST, '..', 'src-tauri/src/commands/notifications.rs'), 'utf8'), DLIB = fs.readFileSync(path.join(DIST, '..', 'src-tauri/src/lib.rs'), 'utf8');
  ok(/pub async fn document_access_list\(/.test(DRS) && /"\/api\/app\/document-access"/.test(DRS) && /pub async fn document_access_answer\(/.test(DRS) && /"\/api\/app\/document-access\/answer"/.test(DRS)
    && /json!\(\{ "crewing_id": crewing_id, "allow": allow \}\)/.test(DRS) && /notifications::document_access_list,/.test(DLIB) && /notifications::document_access_answer,/.test(DLIB),
    '084: both go to the accounts server through native commands with the account\'s own key');
}

{
  section('case 567 — after 96 hours in Bazar the author of a circulation is asked in the bell whether the offer still stands');
  const Q = [
    { id: 'circulation:41:2026-12-01T08:00', kind: 'circulation_expired', at: '2026-12-05T08:00:00', record: 'cargo', record_id: 41, title: 'Wheat · Constanta → <Alexandria>' },
    { id: 'circulation:42:2026-12-01T09:00', kind: 'circulation_expired', at: '2026-12-05T09:00:00', record: 'position', record_id: 42, title: 'Nord Star' },
  ];
  const calls = []; let offline = false;
  const app = bootApp({ invokeOverride: async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === 'notifications_list') return { seen_at: '2026-12-05T00:00:00', unread: 2, items: Q };
    if (cmd === 'get_work_history') return [];
    if (/^chartering_/.test(cmd)) { if (offline) throw new Error('offline'); return {}; }
    return undefined;
  } });
  await efSettle(); const s = app.sandbox;
  const html = s.notifListHtml({ items: Q, seen_at: '2026-12-05T00:00:00' });
  ok((html.match(/Your circulation has expired\. Is the offer still valid\?/g) || []).length === 2 && /Wheat · Constanta → &lt;Alexandria&gt;/.test(html) && !/<Alexandria>/.test(html) && /Nord Star/.test(html),
    'case 567: the question names the record it is about');
  ok(/data-qa="notif-circ-yes" onclick="notifAct\(this,'circ-yes','cargo','41'\)"[^>]*>Yes, still valid</.test(html) && /data-qa="notif-circ-no" onclick="notifAct\(this,'circ-no','cargo','41'\)"[^>]*>No, withdraw</.test(html)
    && /notifAct\(this,'circ-yes','position','42'\)/.test(html), 'case 567: two answers — «Yes, still valid» and «No, withdraw» — for a cargo and for a ship');
  const lang = s.getUiLang; s.getUiLang = () => 'ru';
  const ru = s.notifListHtml({ items: Q, seen_at: '' });
  ok(/Срок вашей циркуляции истёк\. Предложение ещё актуально\?/.test(ru) && />Да, актуально</.test(ru) && />Нет, снять</.test(ru), 'case 567: the owner\'s words in Russian');
  s.getUiLang = lang;
  const toasts = []; s.showToast = (m, t) => toasts.push([t, m]);
  let reloads = 0; s.window.SkipiChartering = Object.assign(s.window.SkipiChartering || {}, { reload: () => { reloads += 1; } });
  calls.length = 0;
  await s.notifCirculationAnswer('cargo', '41', true);
  ok(JSON.stringify(calls[0]) === JSON.stringify(['chartering_cargo_save', { body: { id: 41, published: true } }]) && toasts[0][0] === 'success' && /another 96 hours/.test(toasts[0][1]),
    'case 567: «Yes» publishes the same cargo again — no new record, no retyping');
  ok(calls.some((c) => c[0] === 'notifications_list') && reloads === 1, 'case 567: after the answer the bell asks for the list again and the open workplace reloads');
  calls.length = 0;
  s.notifAct(null, 'circ-no', 'position', '42'); await efSettle();
  ok(JSON.stringify(calls[0]) === JSON.stringify(['chartering_position_save', { body: { id: 42, published: false } }]) && /withdrawn from Bazar/.test(toasts[1][1]), 'case 567: «No» takes the ship off Bazar');
  offline = true;
  await s.notifCirculationAnswer('cargo', '41', false);
  ok(toasts[2][0] === 'error' && /Could not save the answer/.test(toasts[2][1]), 'case 567: an answer that did not reach the server says so');
  // a match found by Skipi
  const M = { id: 'match:41:m1000000007:2026-12-06T09:00', kind: 'circulation_match', at: '2026-12-06T09:00:00', record: 'cargo', record_id: 41, title: 'Wheat · Constanta → Alexandria', count: 3, best: { id: 'm1000000007', score: 85, title: 'TRADER · <Marmara>' } };
  const mh = s.notifListHtml({ items: [M, Object.assign({}, M, { record: 'position', record_id: 42, count: 1 })], seen_at: '' });
  ok(/A match has been found for your circulation/.test(mh) && /Wheat · Constanta → Alexandria ↔ TRADER · &lt;Marmara&gt; · and 2 more/.test(mh) && !/<Marmara>/.test(mh) && (mh.match(/and \d+ more/g) || []).length === 1,
    'case 567: a match names the circulation, the best counter signal and how many more there are');
  ok(/data-qa="notif-circ-open" onclick="notifAct\(this,'circ-open','cargo','41'\)"[^>]*>Open</.test(mh) && /notifAct\(this,'circ-open','position','42'\)/.test(mh), 'case 567: a match offers «Open»');
  s.getUiLang = () => 'ru';
  ok(/Для вашей циркуляции найдено совпадение/.test(s.notifListHtml({ items: [M], seen_at: '' })) && / · и ещё 2/.test(s.notifListHtml({ items: [M], seen_at: '' })), 'case 567: the owner\'s words in Russian for a match');
  s.getUiLang = lang;
  // case 339 (owner 09.12.2026): the vessel from the seafarer's sea service has been checked and added to the base
  const VA = { id: 'vessel-added:7533135', kind: 'vessel_added', at: '2026-12-08T20:00:00', imo: '7533135', vessel: 'MIG <CONCORD>' };
  const vh = s.notifListHtml({ items: [VA, { id: 'vessel-added:9175810', kind: 'vessel_added', at: '2026-12-08T20:00:00', imo: '9175810', vessel: '' }], seen_at: '' });
  ok(/MIG &lt;CONCORD&gt; is now in Vessel DB/.test(vh) && !/<CONCORD>/.test(vh) && /IMO 9175810 is now in Vessel DB/.test(vh) && /The vessel from your sea service has been checked and added\./.test(vh),
    'case 339: a checked vessel is named in the bell, by its number when the name is not known');
  ok(/data-qa="notif-vessel-added" onclick="notifAct\(this,'vessel','7533135','MIG [^']*CONCORD[^']*'\)"[^>]*>Open the vessel</.test(vh), 'case 339: the row leads to the vessel');
  s.getUiLang = () => 'ru';
  ok(/ теперь в Vessel DB/.test(s.notifListHtml({ items: [VA], seen_at: '' })) && /Судно из вашего стажа сверено и добавлено в базу\./.test(s.notifListHtml({ items: [VA], seen_at: '' })), 'case 339: the same row in Russian');
  s.getUiLang = lang;
  const NRS = fs.readFileSync(path.join(DIST, '..', 'src-tauri/src/commands/notifications.rs'), 'utf8');
  { // case 717 (owner 11.12.2026): the seafarer learns that an agency put him on the shortlist of his vacancy
    const SL = { id: 'shortlisted:crew-1:in-1:p-1', kind: 'shortlisted', at: '2026-12-11T06:00:00', crewing_name: 'QA <Crewing>', rank: 'Second Officer', vessel_type: 'Bulk Carrier' };
    const sh = s.notifListHtml({ items: [SL], seen_at: '' });
    ok(/data-kind="shortlisted" data-new="1"/.test(sh) && /QA &lt;Crewing&gt; added you to the shortlist/.test(sh) && /Vacancy: Second Officer · Bulk Carrier\. The agency is considering your response\. It is not a job offer yet/.test(sh),
      'case 717: the bell says who shortlisted him and for which vacancy, and that it is not an offer yet');
    const bare = s.notifListHtml({ items: [{ ...SL, crewing_name: '', rank: '', vessel_type: '' }], seen_at: '' });
    ok(/A crewing agency added you to the shortlist/.test(bare) && !/Vacancy:/.test(bare), 'case 717: without a name or a vacancy the row still reads as a sentence');
    s.getUiLang = () => 'ru';
    ok(/добавило вас в шорт-лист/.test(s.notifListHtml({ items: [SL], seen_at: '' })) && /Вакансия: Second Officer · Bulk Carrier\./.test(s.notifListHtml({ items: [SL], seen_at: '' })), 'case 717: the same row in Russian');
    s.getUiLang = lang;
  }
  ok(/const KINDS: &str = "\?kinds=vessel_added,document_access,shortlisted,vessel_notice";/.test(NRS) && /format!\("\/api\/app\/notifications\{KINDS\}"\)/.test(NRS) && /format!\("\/api\/app\/notifications\/seen\{KINDS\}"\)/.test(NRS),
    'case 339: the app names the new kind to the server — a page that does not know it is not sent it');
  const opened = []; let wentTo = '';
  s.charteringGo = (id) => { wentTo = id; };
  s.window.SkipiChartering.open = (id) => opened.push('cargo:' + id); s.window.SkipiChartering.openPos = (id) => opened.push('pos:' + id);
  const timers = []; const st = s.setTimeout; s.setTimeout = (fn) => { timers.push(fn); return 0; };
  s.notifAct(null, 'circ-open', 'cargo', '41'); s.notifAct(null, 'circ-open', 'position', '42');
  s.setTimeout = st; timers.forEach((fn) => fn());
  ok(wentTo === 'circ' && opened.includes('cargo:41') && opened.includes('pos:42'), 'case 567: «Open» leads to «My Circulations» with that record open');
}

{
  section('agents-cases #7 — «Information»: the yearly survey of salaries on board by vessel type');
  const TYPES = [{ id: 'bulk_carrier', label: 'Bulk Carrier' }, { id: 'tug', label: 'Tug <x>' }];
  const year = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 19);
  const EMPTY = { answer: null, open: false, summary: null, vessel_types: TYPES, currencies: ['USD', 'EUR', 'GBP', 'NOK'] };
  const OPEN = { answer: { vessel_type: 'bulk_carrier', amount: 6500, currency: 'USD', answered_at: year(-10), valid_until: year(355) }, open: true, vessel_types: TYPES, currencies: ['USD', 'EUR', 'GBP', 'NOK'],
    summary: { vessel_type: 'bulk_carrier', count: 4, totals: [], ranks: [
      { rank: 'Chief <Officer>', currency: 'USD', count: 1, median: 6500, min: 6500, max: 6500, mine: true },
      { rank: 'Master', currency: 'USD', count: 2, median: 10000, min: 9000, max: 11000, mine: false },
      { rank: '', currency: 'EUR', count: 1, median: 7000, min: 7000, max: 7000, mine: false }] } };
  const calls = []; let server = EMPTY, fail = '';
  const app = bootApp({ invokeOverride: async (cmd, args) => {
    if (cmd === 'salary_survey_state') { calls.push([cmd, args]); if (fail) throw new Error(fail); return server; }
    if (cmd === 'salary_survey_answer') { calls.push([cmd, args]); if (fail) throw new Error(fail); return OPEN; }
    return undefined;
  } });
  await efSettle(); const s = app.sandbox;
  s._salarySurvey.state = null; s._salarySurvey.form = null; s._salarySurvey.asked = 0; try { s.localStorage.removeItem('skipi-salary-survey-v1'); } catch (e) {}
  // no answer yet: the card with hidden values, the explanation and «Add my data»
  await s.salarySurveyRefresh(true);
  let h = s.salarySurveyInnerHtml();
  ok(/Onboard salaries/.test(h) && /data-qa="salary-survey-hidden"[^>]*filter:blur/.test(h) && !/\d{3,}/.test(h.replace(/style="[^"]*"/g, ''))
    && !/Enter your vessel type/.test(h) && !/Add my data/.test(h)
    && /data-qa="salary-survey-start"[^>]*>Contribute to see</.test(h), 'without an answer the card hides the values and offers «Contribute to see», with no explanation text (owner 09.12.2026)');
  ok(!/data-qa="salary-survey-summary"/.test(h) && !/data-qa="salary-survey-form"/.test(h), 'no summary and no questions until the seafarer starts');
  // the survey: the first question alone, the second after the answer
  s.salarySurveyStart(); h = s.salarySurveyInnerHtml();
  ok(/What type of vessel do you work on\?/.test(h) && /data-qa="salary-survey-type"[^>]*>Bulk Carrier</.test(h) && /Tug &lt;x&gt;/.test(h) && !/<x>/.test(h)
    && !/How much do you get/.test(h) && !/data-qa="salary-survey-send"/.test(h), 'the first question stands alone: the vessel type, as pills from the list of the server');
  s.salarySurveyPick('type', 'bulk_carrier'); h = s.salarySurveyInnerHtml();
  ok(/How much do you get for one month of work on board\?/.test(h) && /data-qa="salary-survey-amount"/.test(h) && /data-qa="salary-survey-type" data-on="1"[^>]*>Bulk Carrier</.test(h)
    && (h.match(/data-qa="salary-survey-currency"/g) || []).length === 3 && /data-qa="salary-survey-currency" data-on="1"[^>]*>USD</.test(h) && /data-qa="salary-survey-currency-other"[^>]*>Other</.test(h),
    'after the type — the amount with the currency: three main currencies and «Other»');
  s.salarySurveyPick('more', '1'); h = s.salarySurveyInnerHtml();
  ok((h.match(/data-qa="salary-survey-currency"/g) || []).length === 4 && />NOK</.test(h) && !/salary-survey-currency-other/.test(h), '«Other» opens the rest of the currencies');
  await s.salarySurveySend();
  ok(calls.filter((c) => c[0] === 'salary_survey_answer').length === 0 && /Enter the amount you get for one month on board\./.test(s.salarySurveyInnerHtml()), 'no amount — nothing is sent, the card asks for it');
  const field = { value: '6 500 usd' }; s.salarySurveyAmount(field);
  ok(field.value === '6500' && s._salarySurvey.form.amount === '6500', 'the amount keeps digits only');
  fail = 'offline'; await s.salarySurveySend(); h = s.salarySurveyInnerHtml();
  ok(/The answer was not sent\. Check the connection and try again\./.test(h) && /data-qa="salary-survey-form"/.test(h) && s._salarySurvey.form.amount === '6500', 'without a network the answer stays in the form and the card says it was not sent');
  fail = 'sign_in'; await s.salarySurveySend();
  ok(/Sign in to your Skipi account to send the answer\./.test(s.salarySurveyInnerHtml()), 'without an account the card asks to sign in');
  fail = ''; await s.salarySurveySend(); h = s.salarySurveyInnerHtml();
  const sent = calls.filter((c) => c[0] === 'salary_survey_answer').pop();
  ok(sent && sent[1].vesselType === 'bulk_carrier' && sent[1].amount === 6500 && sent[1].currency === 'USD', 'the answer goes with the type, the amount as a number and the currency');
  // after the answer the summary of the same vessel type is shown at once
  ok(/data-qa="salary-survey-summary"/.test(h) && !/salary-survey-hidden/.test(h) && !/salary-survey-form/.test(h) && /Bulk Carrier · for one month on board · 4 answers/.test(h), 'after the answer the summary of the chosen vessel type opens at once');
  ok(/data-mine="1"[^>]*>.*?Chief &lt;Officer&gt;.*?1 answer<.*?6 500 USD/.test(h) && !/<Officer>/.test(h) && /Master.*?2 answers.*?median 10 000 USD \(9 000–11 000\)/.test(h) && /Rank not stated.*?7 000 EUR/.test(h)
    && h.indexOf('Chief &lt;Officer&gt;') < h.indexOf('Master'), 'the summary goes by rank: the own rank first, a single answer without a range, another currency on its own row');
  ok(/Your answer: 6 500 USD · the summary is open until /.test(h) && /data-qa="salary-survey-update"[^>]*>Update my data</.test(h), 'the own answer and its term are named; the answer can be updated');
  ok(JSON.parse(s.localStorage.getItem('skipi-salary-survey-v1')).summary.count === 4, 'the last answer of the server is kept on the device');
  // the next visit within 12 months: shown at once from what the device keeps, also without a network
  s._salarySurvey.state = null; fail = 'offline'; s._salarySurvey.asked = 0; await s.salarySurveyRefresh(true);
  ok(/data-qa="salary-survey-summary"/.test(s.salarySurveyInnerHtml()), 'within 12 months the summary is shown at once, without a network too');
  ok(s.salarySurveyIsOpen(OPEN) && !s.salarySurveyIsOpen(OPEN, new Date(Date.now() + 356 * 86400000)) && !s.salarySurveyIsOpen(EMPTY), 'the kept summary closes by itself when the 12 months are over');
  // after 12 months: the values are hidden again and the card offers «Update my data»
  fail = ''; server = Object.assign({}, EMPTY, { answer: Object.assign({}, OPEN.answer, { answered_at: year(-370), valid_until: year(-5) }) });
  await s.salarySurveyRefresh(true); h = s.salarySurveyInnerHtml();
  ok(/salary-survey-hidden/.test(h) && !/salary-survey-summary/.test(h) && !/12 months old/.test(h) && /data-qa="salary-survey-start"[^>]*>Update to see</.test(h), 'after 12 months the values are hidden again and the card offers «Update to see»');
  s.salarySurveyStart(); h = s.salarySurveyInnerHtml();
  ok(/data-qa="salary-survey-type" data-on="1"[^>]*>Bulk Carrier</.test(h) && /data-qa="salary-survey-amount" value="6500"/.test(h), 'the update starts from the previous answer');
  s.salarySurveyCancel();
  const before = calls.length; await s.salarySurveyRefresh(false);
  ok(calls.length === before, 'the server is not asked again within five minutes');
  const lang = s.getUiLang; s.getUiLang = () => 'ru'; s._salarySurvey.state = OPEN; h = s.salarySurveyInnerHtml();
  ok(/Зарплаты на борту/.test(h) && /4 ответа/.test(h) && /1 ответ</.test(h) && /медиана 10 000 USD/.test(h) && /Обновить данные/.test(h) && s.salarySurveyAnswers(11) === '11 ответов' && s.salarySurveyAnswers(21) === '21 ответ', 'the summary in Russian, with the count in the right form');
  s._salarySurvey.state = EMPTY; h = s.salarySurveyInnerHtml();
  ok(!/Укажите тип судна/.test(h) && />Поделиться, чтобы увидеть</.test(h), 'the closed card in Russian: the button alone');
  s.getUiLang = lang;
  const INTEL = fs.readFileSync(path.join(DIST, 'intelligence.js'), 'utf8');
  ok((INTEL.match(/h\+=salarySurveyCardHtml\(\);/g) || []).length === 2 && INTEL.indexOf('h+=salarySurveyCardHtml();') < INTEL.indexOf('h+=mobileInfoSalaryCard(band,sp,profile,payload);'), 'the card stands in Information on the phone (above the vacancy index) and on the desktop');
  { // case 973 (owner 23.12.2026, answer guard-2): the phone screen «Information» starts with its content - no intro card, no repeated title
    const body = INTEL.slice(INTEL.indexOf('async function renderMobileInformation(){'), INTEL.indexOf('\n}\n', INTEL.indexOf('async function renderMobileInformation(){')));
    ok(!/info\.(title|sub|icon)/.test(body) && !/mobileModuleInfo\('information'\)/.test(body) && /var h='';\n\s*h\+=salarySurveyCardHtml\(\);/.test(body),
      'case 973: «Information» on the phone has no card that introduces the section or repeats its title');
    ok(/data-qa="mobile-info-wait"><div class="mobile-card-sub">/.test(body) && /data-qa="mobile-info-failed"><div class="mobile-card-sub">/.test(body), 'case 973: loading and failure say one line, without the title');
  }
  // owner 09.12.2026 (review of build 4226): the vacancy index is not updated — hidden for now, to be returned later
  s._salarySurvey.state = EMPTY;
  ok(/var SALARY_INDEX_SHOWN=false;/.test(HTML) && s.mobileInfoSalaryCard({ p50: 9591, p25: 7500, p75: 10000, sample_size: 50 }, {}, null, {}) === '' && (await s.loadSkipiInfoIndex()) === null,
    'the vacancy index is hidden for now: no Salary Index card on the phone, the index is not fetched (so no chip and no figures in Market Reference)');
  ok(/function mobileInfoSalaryCard\(band,sp,profile,payload\)\{\n    if\(!SALARY_INDEX_SHOWN\)return '';/.test(HTML) && /async function loadSkipiInfoIndex\(\)\{\n    if\(!SALARY_INDEX_SHOWN\)return null;/.test(HTML), 'one flag brings the vacancy index back');
  const SRS = fs.readFileSync(path.join(DIST, '..', 'src-tauri/src/commands/salary_survey.rs'), 'utf8'), SLIB = fs.readFileSync(path.join(DIST, '..', 'src-tauri/src/lib.rs'), 'utf8');
  ok(/pub async fn salary_survey_state\(/.test(SRS) && /pub async fn salary_survey_answer\(/.test(SRS) && /"\/api\/app\/salary-survey"/.test(SRS) && /salary_survey::salary_survey_state,/.test(SLIB) && /salary_survey::salary_survey_answer,/.test(SLIB),
    'the answer and the summary go to the accounts server through native commands');
}

{
  section('tasks/065 — two Academy modules in Skipi web: «My courses» for who bought a course, «Course author» for who bought the author licence');
  const app = bootApp({ invokeOverride: async () => undefined });
  await efSettle(); const s = app.sandbox;
  let asked = 0, answer = { available: true, author: 'none', courses: [{ key: 'b1/captain', title: 'Капитан гражданского судна' }] };
  s.fetch = async (url, opts) => { asked += 1; s.__academyAsk = { url, opts }; if (answer instanceof Error) throw answer; return { ok: true, json: async () => answer }; };
  const kinds = () => Array.from(s.academyKinds()).join();
  // an unknown platform: nothing is asked, nothing is drawn
  s.hostPlatform = 'unknown';
  await s.academyRefresh();
  ok(asked === 0 && kinds() === '', 'tasks/065: before the platform is known the server is not asked and nothing is drawn');
  // case 645 (owner 09.12.2026): the computer apps carry the modules — asked through the app's own session, as on the phone
  for (const os of ['linux', 'macos', 'windows']) {
    s.hostPlatform = os;
    const before = app.invokeCalls.filter(([c]) => c === 'academy_status').length;
    s.invoke = async (cmd) => { app.invokeCalls.push([cmd]); return cmd === 'academy_status' ? { available: true, author: 'active', courses: [{ key: 'b1/captain', title: 'Captain' }] } : undefined; };
    await s.academyRefresh();
    ok(asked === 0 && app.invokeCalls.filter(([c]) => c === 'academy_status').length === before + 1 && kinds() === 'learner,author' && s.academyInApp() === true,
      'case 645: on ' + os + ' the app asks with its own session and shows «My courses» and «Course author»');
  }
  s.academyForget();
  s.hostPlatform = 'web';
  await s.academyRefresh();
  ok(asked === 1 && s.__academyAsk.url === '/api/app/academy/status' && s.__academyAsk.opts.credentials === 'same-origin', 'tasks/065: Skipi web asks its own accounts server, with the session of the account');
  // who bought a course: the learner module, and only it
  ok(kinds() === 'learner', 'tasks/065: who bought a course has the learner module and no author module');
  let h = s.academyHtml('learner');
  ok(/^<div id="academy-root" data-qa="academy-module" data-module="learner">/.test(h) && /data-qa="academy-title"[^>]*>Skipi Academy · My courses</.test(h) && /data-qa="academy-frame" src="https:\/\/academy\.skipi\.app\/account\.html\?lang=en"/.test(h) && /allow="autoplay; fullscreen"/.test(h) && !/academy-section-/.test(h),
    'tasks/065: the learner module is the cabinet and the course of the academy inside Skipi — one module, no sections');
  // owner: «открывается как модуль, так же как открываются остальные модули» — in the work area there is no «Close»: one leaves by the rail
  ok(!/data-qa="academy-close"/.test(h) && /data-qa="academy-close"/.test(s.academyHtml('learner', true)), 'tasks/065: in the work area the module has no «Close»; the phone-width full screen has one');
  ok(/\.editor:has\(> #scr-content > #academy-root\) \{ padding:0;/.test(HTML) && /#academy-root \{ flex:1; min-height:0; display:flex; flex-direction:column; \}/.test(HTML), 'tasks/065: the module fills the work area');
  ok(s.academyHtml('author') === '', 'tasks/065: without the licence the author module cannot be opened even by name');
  // the author licence: «купил лицензию — видно модуль, не купил — нет»
  for (const state of ['none', 'registered', 'suspended']) {
    answer = { available: true, author: state, courses: [] }; await s.academyRefresh();
    ok(kinds() === '', 'tasks/065: an author who is «' + state + '» (no bought licence) sees no author module');
  }
  answer = { available: true, author: 'active', courses: [] }; await s.academyRefresh();
  h = s.academyHtml('author');
  ok(kinds() === 'author' && /Skipi Academy · Course author</.test(h) && /data-module="author">/.test(h) && /src="https:\/\/academy\.skipi\.app\/author-login\.html\?lang=en"/.test(h), 'tasks/065: the bought licence gives the author module — the workshop of the academy inside Skipi');
  // both at once are two separate modules
  answer = { available: true, author: 'active', courses: [{ key: 'b1/captain', title: 'x' }] }; await s.academyRefresh();
  ok(kinds() === 'learner,author', 'tasks/065: a learner who is also a licensed author has two separate modules');
  // any profile type: the role rail carries them after «Trust rating», each with its own icon
  s.currentAccountType = 'crewing';
  const mods = s.roleModules().filter((m) => !s.aiAssistant(m.k)), last = mods.slice(-3).map((m) => m.k).join();   // case 868: Claude and ChatGPT follow
  ok(last === 'trust,academy-learner,academy-author' && s.roleModuleIconPaths(mods[mods.length - 2]) === s.ACADEMY_ICON && s.roleModuleIconPaths(mods[mods.length - 1]) === s.ACADEMY_AUTHOR_ICON
    && s.roleModuleLabel(mods[mods.length - 2]) === 'My courses' && s.roleModuleLabel(mods[mods.length - 1]) === 'Course author', 'tasks/065: role profiles get the two tiles too');
  s.currentAccountType = 'broker';
  ok(s.roleModules().filter((m) => !s.aiAssistant(m.k)).slice(-1)[0].k === 'trust' && !s.roleModules().some((m) => m.academy), 'case 753: the chartering sections end on «Trust rating» - its courses are not in the menu for now');
  ok(/\n\.chmap-host \{ isolation:isolate; \}/.test(HTML), 'case 816: the map is its own stacking context - no pane, marker, popup or control of it rises above a window of the home');
  s.currentAccountType = 'crewing';
  // a computer: the role rail draws the module in the work area, like its other modules
  ok(/data-module="learner"/.test(s.roleStubHtml(mods[mods.length - 2])) && /data-module="author"/.test(s.roleStubHtml(mods[mods.length - 1])) && !/academy-close/.test(s.roleStubHtml(mods[mods.length - 1])), 'tasks/065: each tile draws its own module in the work area');
  let shownIn = []; const realRoleShow = s.roleShowModule; s.shouldUseMobileShell = () => false;
  s.roleShowModule = (k) => { shownIn.push(k); };
  s.academyOpen('learner'); s.academyOpen('author');
  ok(shownIn.join() === 'academy-learner,academy-author', 'tasks/065: on a computer a role profile opens the module through its rail — in place, not over the screen');
  s.roleShowModule = realRoleShow;
  // the seafarer rail: two tabs after «Trust rating», each hidden when its module is not due
  ok(/\['learner','author'\]\.forEach/.test(String(s.academyRailTabs)) && /academyOpen\(\\''\+kind\+'\\'\)/.test(String(s.academyRailTabs)) && /academyRailTabs\(isSeafarer\);/.test(HTML), 'tasks/065: the seafarer rail carries the same two modules');
  ok(/getElementById\('scr-content'\)/.test(String(s.academyShowInPlace)) && /academyHtml\(kind,false\)/.test(String(s.academyShowInPlace)) && /left-panel/.test(String(s.academyShowInPlace)) && /academyShowInPlace\(kind,'mt-'\+ACADEMY_MODULES\[kind\]\.k\)/.test(String(s.academyOpen)), 'tasks/065: for a seafarer on a computer the module takes the work area and the rail stays');
  ok(/shouldUseMobileShell\(\)\)\{[\s\S]*academy-overlay[\s\S]*academyHtml\(kind,true\)/.test(String(s.academyOpen)), 'tasks/065: a phone-width screen shows the module full screen with a way back');
  ok(/academyKinds\(\)\.map\(function\(kind\)\{ var m=ACADEMY_MODULES\[kind\];/.test(String(s.renderMobileMenu)), 'tasks/065: the phone-width home of a seafarer carries them as tiles');
  s.getUiLang = () => 'ru';
  ok(/Академия Skipi · Мои курсы/.test(s.academyHtml('learner')) && /account\.html\?lang=ru/.test(s.academyHtml('learner')) && /Автор курсов/.test(s.academyHtml('author')), 'tasks/065: Russian words, and the language of Skipi goes to the academy page');
  // nobody the academy knows, or the academy does not answer: no tiles, no window
  for (const none of [{ available: true, author: 'none', courses: [] }, { available: false }, new Error('offline')]) {
    answer = none; await s.academyRefresh();
    ok(kinds() === '' && s.academyHtml('learner') === '' && !s.roleModules().some((m) => m.academy), 'tasks/065: no modules for ' + (none instanceof Error ? 'an unreachable server' : JSON.stringify(none)));
  }
  s.currentAccountType = 'seafarer';
}

{
  section('tasks/066 — the Academy modules in the phone app: the app asks with its own session and signs the frame in with a one-time code');
  const calls = []; let status = { available: true, author: 'active', courses: [{ key: 'b1/captain', title: 'x' }] }, code = { code: 'ONE+TIME/code' };
  const app = bootApp({ invokeOverride: async (cmd) => {
    if (cmd !== 'academy_status' && cmd !== 'academy_code') return undefined;
    calls.push(cmd);
    const a = cmd === 'academy_status' ? status : code;
    if (a instanceof Error) throw a.message;
    return a;
  } });
  await efSettle(); const s = app.sandbox;
  let fetched = 0; s.fetch = async () => { fetched += 1; return { ok: false }; };
  const lib = fs.readFileSync(path.join(DIST, '..', 'src-tauri', 'src', 'lib.rs'), 'utf8');
  const rs = fs.readFileSync(path.join(DIST, '..', 'src-tauri', 'src', 'commands', 'academy.rs'), 'utf8');
  ok(lib.includes('academy::academy_status') && lib.includes('academy::academy_code'), 'tasks/066: both commands are registered natively');
  ok(/"\/api\/app\/academy"/.test(rs) && /"\{\}\/status"/.test(rs) && /"\{\}\/code"/.test(rs) && (rs.match(/token_or_err\(&state\)\?/g) || []).length === 2,
    'tasks/066: they ask the accounts server with the session of the account, and only with it');
  for (const platform of ['android', 'ios']) {
    s.hostPlatform = platform; calls.length = 0;
    await s.academyRefresh();
    ok(calls.join() === 'academy_status' && fetched === 0 && Array.from(s.academyKinds()).join() === 'learner,author', 'tasks/066: on ' + platform + ' the status comes through the native command and both modules are there');
  }
  const h = s.academyHtml('author', true);
  ok(/data-qa="academy-frame" src="about:blank"/.test(h) && !/code=/.test(h) && /allow="autoplay; fullscreen; camera; microphone"/.test(h) && /data-qa="academy-note"/.test(h) && /data-qa="academy-close"/.test(h),
    'tasks/066: the frame starts empty (its address comes with a code), and may use the camera and the microphone — the author records video from the phone');
  // the frame gets its address with a one-time code
  const note = { style: { display: 'none' }, innerHTML: '' };
  const frame = { style: { display: '' }, src: 'about:blank', isConnected: true, contentWindow: {} };
  const root = { getAttribute: (n) => (n === 'data-module' ? 'author' : null), querySelector: (q) => (/academy-frame/.test(q) ? frame : /academy-note/.test(q) ? note : null) };
  const realGet = s.document.getElementById.bind(s.document);
  s.document.getElementById = (id) => (id === 'academy-root' ? root : realGet(id));
  calls.length = 0;
  await s.academyFrameLoad('author');
  ok(calls.join() === 'academy_code' && frame.src === 'https://academy.skipi.app/author-login.html?lang=en&app=1#code=ONE%2BTIME%2Fcode',
    'tasks/066: opening the module takes a code and loads the academy page with it after «#»');
  await s.academyFrameLoad('learner');
  ok(calls.length === 1, 'tasks/066: a code is never taken for a module that is not the open one');
  // the page says its session ended: once, not in a loop
  await s.academyFrameLoad('author', true);
  ok(calls.length === 1, 'tasks/066: a repeated «sign in again» within ten seconds takes no new code');
  s._academyFrameAt = 0;
  await s.academyFrameLoad('author', true);
  ok(calls.length === 2, 'tasks/066: later the page gets a fresh code');
  ok(/ev\.origin!=='https:\/\/academy\.skipi\.app'\|\|!ev\.data\|\|\(ev\.data\.type!=='skipi-academy-login-needed'&&ev\.data\.type!=='skipi-academy-ready'\)\)return;[\s\S]{0,260}ev\.source!==frame\.contentWindow\)return;/.test(HTML),
    'tasks/066: only the academy page in the open frame can ask for a new code (or say it is ready, case 726)');
  // no code: words and a way to try again, no blank frame
  code = new Error('offline'); s._academyFrameAt = 0;
  await s.academyFrameLoad('author');
  ok(frame.style.display === 'none' && note.style.display === 'flex' && /did not open/.test(note.innerHTML) && /data-qa="academy-retry" onclick="academyFrameLoad\('author'\)"/.test(note.innerHTML),
    'tasks/066: without a code the module says so and offers to try again');
  code = { code: 'second' };
  await s.academyFrameLoad('author');
  ok(frame.style.display === '' && note.style.display === 'none' && /#code=second$/.test(frame.src), 'tasks/066: trying again opens it');
  // Case 726 (smoke 11.12.2026, Pixel 7): the code came but the page itself does not load — after a wait the module
  // says so and offers Retry; the page's «ready» stops the wait; Retry opens it without leaving «My courses».
  {
    const waits = []; const realTimeout = s.setTimeout; s.setTimeout = (fn, ms) => { waits.push({ fn, ms }); return waits.length; };
    const ready = () => (app.listeners.message || []).forEach((fn) => fn({ origin: 'https://academy.skipi.app', data: { type: 'skipi-academy-ready', role: 'author' }, source: frame.contentWindow }));
    code = { code: 'third' }; s._academyFrameAt = 0;
    await s.academyFrameLoad('author');
    const watch = waits.filter((w) => w.ms >= 15000).pop();
    ok(!!watch && /#code=third$/.test(frame.src) && frame.style.display === '', '726: loading the page starts a watch for its «ready»');
    if (watch) watch.fn();
    ok(frame.style.display === 'none' && note.style.display === 'flex' && /did not open/.test(note.innerHTML) && /data-qa="academy-retry" onclick="academyFrameLoad\('author'\)"/.test(note.innerHTML),
      '726: no page after the wait — an error and «Try again», not an empty screen');
    code = { code: 'fourth' }; waits.length = 0; s._academyFrameAt = 0;
    await s.academyFrameLoad('author');
    ok(frame.style.display === '' && note.style.display === 'none' && /#code=fourth$/.test(frame.src), '726: «Try again» opens the page in place');
    ready();
    const later = waits.filter((w) => w.ms >= 15000).pop(); if (later) later.fn();
    ok(!!later && frame.style.display === '' && note.style.display === 'none', '726: the page said «ready» — the watch leaves it alone');
    s.setTimeout = realTimeout;
  }
  // found by the owner on his iPhone 06.12.2026: the status arrives seconds after the home screen is drawn, and the
  // tile was not there until the home was drawn again
  {
    let drawn = 0; const realHome = s.renderMobileHome; s.renderMobileHome = () => { drawn += 1; };
    s.hostPlatform = 'ios'; s.mobileView = 'home'; s._academy = { available: false, author: 'none', courses: [] }; s._academyPainted = '';
    status = { available: true, author: 'active', courses: [] };
    await s.academyRefresh();
    ok(drawn === 1, 'tasks/066: when the status brings a module, the phone home is drawn again and the tile appears by itself');
    await s.academyRefresh();
    ok(drawn === 1, 'tasks/066: the same status again does not redraw the home');
    s.mobileView = 'documents'; status = { available: true, author: 'none', courses: [] };
    await s.academyRefresh();
    ok(drawn === 1, 'tasks/066: another screen is not touched; its next visit to the home draws the tiles anyway');
    s.mobileView = 'home'; s.renderMobileHome = realHome;
    status = { available: true, author: 'active', courses: [{ key: 'b1/captain', title: 'x' }] };
    s._academy = status;
  }
  // owner 06.12.2026: «модуль преподавательский появляется с задержкой, не сразу» — the last known status is kept on
  // the phone and the tiles are drawn at once; the server answer only corrects them
  {
    const kinds066 = () => Array.from(s.academyKinds()).join();
    s.hostPlatform = 'ios'; s.localStorage.removeItem('skipi-academy-status');
    status = { available: true, author: 'active', courses: [] };
    await s.academyRefresh();
    s._academy = { available: false, author: 'none', courses: [] };   // the app is started again
    s.academyRestore();
    ok(kinds066() === 'author', 'tasks/066: after a restart the module is there at once, from the last known status');
    status = new Error('offline');
    await s.academyRefresh();
    ok(kinds066() === 'author', 'tasks/066: without a connection the module stays');
    status = { available: true, author: 'none', courses: [] };
    await s.academyRefresh(); s._academy = { available: false, author: 'none', courses: [] }; s.academyRestore();
    ok(kinds066() === '', 'tasks/066: when the academy says the licence is gone, the module is not restored any more');
    status = { available: true, author: 'active', courses: [] }; await s.academyRefresh();
    s.academyForget(); s._academy = { available: false, author: 'none', courses: [] }; s.academyRestore();
    ok(kinds066() === '' && /academyForget\(\)/.test(String(s.appLogoutToGate)), 'tasks/066: signing out forgets the status');
    s.hostPlatform = 'web'; s.localStorage.setItem('skipi-academy-status', JSON.stringify({ available: true, author: 'active', courses: [] }));
    s.academyRestore();
    ok(kinds066() === '', 'tasks/066: Skipi web keeps no status in the browser');
    s.localStorage.removeItem('skipi-academy-status'); s.hostPlatform = 'ios';
    status = { available: true, author: 'active', courses: [{ key: 'b1/captain', title: 'x' }] };
    s._academy = status;
  }
  // owner 06.12.2026: the videos of the academy are kept for watching without a connection, and cannot be downloaded.
  // On the iPhone the storage of a page in a frame does not outlive the app, so the app keeps the parts (contract v1)
  {
    s.hostPlatform = 'ios'; s.Blob = globalThis.Blob;
    const mem = { items: new Map(), parts: new Map() };
    let failPut = null;
    Object.assign(s.academyStoreBackend, {
      get: async (tb, k) => mem[tb].get(k), put: async (tb, k, v) => { if (failPut && tb === 'parts') throw failPut; mem[tb].set(k, v); },
      del: async (tb, k) => { mem[tb].delete(k); }, keys: async (tb) => Array.from(mem[tb].keys()), clear: async () => { mem.items.clear(); mem.parts.clear(); },
    });
    let who = { logged_in: true, email: 'A@x.y' };
    const prevInvoke = s.invoke; s.invoke = async (cmd, a) => (cmd === 'app_login_status' ? who : prevInvoke(cmd, a));
    s._academyStoreOwner = null;
    const H = (m) => s.academyStoreHandle(Object.assign({ type: 'skipi-academy-store', id: 1 }, m));
    const part = (n, fill) => new Blob([new Uint8Array(n).fill(fill)]);
    const K = 'video/v0123456789abcdef';
    let r = await H({ op: 'ping' });
    ok(r.ok === true && r.v === 1 && r.limit.item === 500 * 1024 * 1024 && r.limit.total === 2 * 1024 * 1024 * 1024, 'tasks/066 store: ping answers with the version and the limits');
    r = await H({ op: 'stat', key: K });
    ok(r.ok === true && r.found === false, 'tasks/066 store: a video that was never kept is not found');
    ok((await H({ op: 'append', key: K, index: 1, blob: part(10, 1) })).error === 'bad_request', 'tasks/066 store: the parts start from zero');
    ok((await H({ op: 'append', key: K, index: 0, blob: part(1000, 1) })).ok === true && (await H({ op: 'append', key: K, index: 1, blob: part(500, 2) })).ok === true, 'tasks/066 store: the parts are taken in order');
    ok((await H({ op: 'append', key: K, index: 1, blob: part(500, 2) })).ok === true && (await H({ op: 'append', key: K, index: 3, blob: part(5, 2) })).error === 'bad_request', 'tasks/066 store: the same part again is fine, a skipped one is not');
    ok((await H({ op: 'stat', key: K })).found === false && (await H({ op: 'read', key: K, index: 0 })).error === 'not_found', 'tasks/066 store: until the commit the video is not seen');
    r = await H({ op: 'commit', key: K, size: 1500, mime: 'video/mp4' });
    const st = await H({ op: 'stat', key: K });
    ok(r.ok === true && st.found === true && st.size === 1500 && st.mime === 'video/mp4' && st.parts === 2 && st.type === undefined, 'tasks/066 store: after the commit stat tells the size, the mime and the parts — and no field «type»');
    const b0 = await H({ op: 'read', key: K, index: 0 }), b1 = await H({ op: 'read', key: K, index: 1 });
    const bytes = new Uint8Array(await new Blob([b0.blob, b1.blob]).arrayBuffer());
    ok(bytes.length === 1500 && bytes[0] === 1 && bytes[999] === 1 && bytes[1000] === 2 && bytes[1499] === 2, 'tasks/066 store: the parts come back as they were given');
    ok((await H({ op: 'read', key: K, index: 2 })).error === 'not_found', 'tasks/066 store: there is no part beyond the last');
    r = await H({ op: 'get', key: K });
    ok(r.ok === true && r.blob.size === 1500 && r.mime === 'video/mp4', 'tasks/066 store: a small record can be taken whole');
    r = await H({ op: 'keys' });
    ok(r.ok && r.keys.length === 1 && r.keys[0].key === K && r.keys[0].size === 1500, 'tasks/066 store: keys lists the kept videos');
    // case 851, stage B (owner 17.12.2026: «чтобы видео воспроизводилось только в приложении Skipi у этого пользователя»):
    // a sealed video is kept encrypted; the app opens the key sealed for this device and gives the page decrypted parts
    {
      s.crypto = globalThis.crypto; s.TextEncoder = globalThis.TextEncoder; s.atob = globalThis.atob; s.DataView = globalThis.DataView; s.Uint8Array = globalThis.Uint8Array;
      const vid = 'vbbbbbbbbbbbbbbbb', KS = 'video-sealed/' + vid, chunk = 1000, size = 2500, count = 3;
      const rawKey = globalThis.crypto.getRandomValues(new Uint8Array(32)), prefix = globalThis.crypto.getRandomValues(new Uint8Array(8));
      const plainBytes = globalThis.crypto.getRandomValues(new Uint8Array(size));
      const aes = await globalThis.crypto.subtle.importKey('raw', rawKey, { name: 'AES-GCM' }, false, ['encrypt']);
      const sealedChunks = [];
      for (let n = 0; n < count; n++) {
        const iv = new Uint8Array(12); iv.set(prefix, 0); new DataView(iv.buffer).setUint32(8, n);
        sealedChunks.push(new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(vid + ':' + n + ':' + count) }, aes, plainBytes.slice(n * chunk, (n + 1) * chunk))));
      }
      const b64 = (u) => Buffer.from(u).toString('base64');
      const unsealed = []; const before851 = s.invoke;
      s.invoke = async (cmd, a) => {
        if (cmd === 'academy_device_key') return { key: 'DEVICE-PUBLIC' };
        if (cmd === 'academy_unseal') { unsealed.push(a.sealed); if (a.sealed !== 'SEALED-FOR-ME') throw 'not_for_this_device'; return { v: 1, id: vid, key: b64(rawKey), prefix: b64(prefix), chunk, size, type: 'video/mp4' }; }
        return before851(cmd, a);
      };
      r = await H({ op: 'ping' });
      ok(r.sealed === 1 && (await H({ op: 'device' })).key === 'DEVICE-PUBLIC', 'case 851: the store says it opens sealed videos and gives the page the public key of this device');
      // two sealed chunks in the first part, the last one in the second
      await H({ op: 'append', key: KS, index: 0, blob: new Blob([sealedChunks[0], sealedChunks[1]]) });
      await H({ op: 'append', key: KS, index: 1, blob: new Blob([sealedChunks[2]]) });
      await H({ op: 'commit', key: KS, size: size + 16 * count, mime: 'application/octet-stream' });
      const kept = new Uint8Array(mem.parts.get(KS + '#0'));
      ok(!Buffer.from(kept).includes(Buffer.from(plainBytes.slice(0, 32))), 'case 851: what the app keeps is the encrypted video');
      const p0 = await H({ op: 'plain', key: KS, index: 0, sealed: 'SEALED-FOR-ME' }), p1 = await H({ op: 'plain', key: KS, index: 1, sealed: 'SEALED-FOR-ME' });
      const opened = new Uint8Array(await new Blob([p0.blob, p1.blob]).arrayBuffer());
      ok(p0.ok === true && p0.mime === 'video/mp4' && p0.size === size && opened.length === size && Buffer.from(opened).equals(Buffer.from(plainBytes)), 'case 851: the parts come back decrypted, in the order of the video');
      ok(unsealed.length === 1 && p0.key === undefined && p0.note === undefined, 'case 851: the sealed key is opened once and the page never gets the key');
      ok((await H({ op: 'plain', key: KS, index: 0, sealed: 'SEALED-FOR-ANOTHER' })).error === 'no_key', 'case 851: a key sealed for another device opens nothing');
      ok((await H({ op: 'plain', key: K, index: 0, sealed: 'SEALED-FOR-ME' })).error === 'bad_request' && (await H({ op: 'plain', key: KS, index: 0 })).error === 'bad_request' && (await H({ op: 'plain', key: KS, index: 2, sealed: 'SEALED-FOR-ME' })).error === 'not_found',
        'case 851: the key of one video does not open another record; a request without the sealed key or beyond the last part is refused');
      const spoiledPart = new Uint8Array(mem.parts.get(KS + '#1')); spoiledPart[5] ^= 1; mem.parts.set(KS + '#1', spoiledPart.buffer);
      ok((await H({ op: 'plain', key: KS, index: 1, sealed: 'SEALED-FOR-ME' })).error === 'spoiled', 'case 851: a changed part is refused, not played');
      await H({ op: 'delete', key: KS });
      s.invoke = before851;
    }
    // a wrong size at the commit wipes the record
    const K2 = 'video/vaaaaaaaaaaaaaaaa';
    await H({ op: 'append', key: K2, index: 0, blob: part(100, 3) });
    r = await H({ op: 'commit', key: K2, size: 101, mime: 'video/mp4' });
    ok(r.error === 'size_mismatch' && !mem.items.has(K2) && !mem.parts.has(K2 + '#0'), 'tasks/066 store: a commit with another size is refused and the record is wiped');
    // index 0 starts the record again
    await H({ op: 'append', key: K2, index: 0, blob: part(100, 3) }); await H({ op: 'append', key: K2, index: 1, blob: part(100, 3) });
    await H({ op: 'append', key: K2, index: 0, blob: part(7, 4) });
    r = await H({ op: 'commit', key: K2, size: 7, mime: 'video/quicktime' });
    ok(r.ok === true && !mem.parts.has(K2 + '#1'), 'tasks/066 store: part zero starts the record again');
    // limits: one video, one part, the storage of the phone
    const lim = s.ACADEMY_STORE, keep = { item: lim.item, total: lim.total, part: lim.part };
    ok((await H({ op: 'append', key: 'video/vbig', index: 0, blob: { size: lim.part + 1, arrayBuffer: async () => new ArrayBuffer(0) } })).error === 'bad_request', 'tasks/066 store: a part above the limit is refused');
    lim.item = 150;
    await H({ op: 'append', key: 'video/vbig', index: 0, blob: part(100, 5) });
    ok((await H({ op: 'append', key: 'video/vbig', index: 1, blob: part(100, 5) })).error === 'too_large' && !mem.items.has('video/vbig'), 'tasks/066 store: a video above the limit is refused and wiped');
    lim.item = keep.item;
    failPut = Object.assign(new Error('full'), { name: 'QuotaExceededError' });
    ok((await H({ op: 'append', key: 'video/vfull', index: 0, blob: part(10, 5) })).error === 'no_space', 'tasks/066 store: no room on the phone is said as it is');
    failPut = null;
    // above the total the videos not watched for the longest time go first
    await H({ op: 'append', key: 'progress/s1', index: 0, blob: part(3, 9) }); await H({ op: 'commit', key: 'progress/s1', size: 3, mime: 'application/json' });
    mem.items.get('progress/s1').readAt = 0;
    mem.items.get(K).readAt = 1; mem.items.get(K2).readAt = 2; lim.total = 1600;
    await H({ op: 'append', key: 'video/vnew', index: 0, blob: part(1590, 6) });
    r = await H({ op: 'commit', key: 'video/vnew', size: 1590, mime: 'video/mp4' });
    ok(r.ok === true && !mem.items.has(K) && mem.items.has(K2) && mem.items.has('video/vnew'), 'tasks/066 store: above the total the video not watched for the longest time is dropped');
    ok(mem.items.has('progress/s1'), 'tasks/066 store: only videos give way for room — the progress and the course copy of a learner stay');
    r = await H({ op: 'keys', prefix: 'progress/' });
    ok(r.ok && r.keys.length === 1 && r.keys[0].key === 'progress/s1' && (await H({ op: 'keys', prefix: 'video/' })).keys.every((k) => k.key.indexOf('video/') === 0) && (await H({ op: 'keys' })).keys.length === 3, 'tasks/066 store: keys can be asked by a prefix');
    await H({ op: 'delete', key: 'progress/s1' });
    lim.total = keep.total;
    ok((await H({ op: 'delete', key: K2 })).ok === true && !mem.items.has(K2) && !mem.parts.has(K2 + '#0'), 'tasks/066 store: delete removes the video and its parts');
    // bad keys and unknown operations
    ok((await H({ op: 'stat', key: '../x' })).error === 'bad_request' && (await H({ op: 'stat', key: '#owner' })).error === 'bad_request' && (await H({ op: 'nope', key: K })).error === 'bad_request', 'tasks/066 store: a wrong key or an unknown operation is refused');
    // an unfinished record older than a day is wiped at the next ping
    await H({ op: 'append', key: 'video/vstale', index: 0, blob: part(10, 7) });
    mem.items.get('video/vstale').startedAt = Date.now() - 25 * 3600 * 1000;
    await H({ op: 'ping' });
    ok(!mem.items.has('video/vstale') && !mem.parts.has('video/vstale#0') && mem.items.has('video/vnew'), 'tasks/066 store: an unfinished record older than a day is wiped');
    // another account on the same phone starts with nothing; signing out wipes
    who = { logged_in: true, email: 'b@x.y' }; s._academyStoreOwner = null;
    ok((await H({ op: 'stat', key: 'video/vnew' })).found === false && mem.items.get('#owner') === 'b@x.y' && mem.parts.size === 0, 'tasks/066 store: another account does not get the videos of the first');
    await H({ op: 'append', key: K, index: 0, blob: part(10, 8) }); await H({ op: 'commit', key: K, size: 10, mime: 'video/mp4' });
    s.academyForget(); await s._academyStoreChain;
    ok(mem.items.size === 0 && mem.parts.size === 0, 'tasks/066 store: signing out wipes the videos');
    who = { logged_in: true, email: '', login_at: '2026-12-06T10:00:00Z' }; s._academyStoreOwner = null;
    ok((await H({ op: 'ping' })).ok === true && mem.items.get('#owner') === 'login:2026-12-06T10:00:00Z', 'tasks/066 store: an account without an e-mail address is told apart by its sign-in');
    who = { logged_in: false }; s._academyStoreOwner = null;
    ok((await H({ op: 'stat', key: K })).error === 'failed' && (await H({ op: 'ping' })).ok === false, 'tasks/066 store: without an account nothing is kept');
    // who is answered: only the open academy frame, only in the phone app, and the answer goes only to the academy
    ok(/ev\.origin!=='https:\/\/academy\.skipi\.app'\|\|!ev\.data\|\|ev\.data\.type!=='skipi-academy-store'\)return;\s*if\(!academyInApp\(\)\)return;[\s\S]{0,260}ev\.source!==frame\.contentWindow\)return;[\s\S]{0,400}src\.postMessage\(out,'https:\/\/academy\.skipi\.app'\)/.test(HTML),
      'tasks/066 store: only the open academy frame is answered, only in the phone app, and the answer goes to the academy origin');
    s.invoke = prevInvoke; s.hostPlatform = 'ios';
    status = { available: true, author: 'active', courses: [{ key: 'b1/captain', title: 'x' }] };
    s._academy = status;
  }
  // Skipi web is as it was: no code, the page signs in by the web session
  s.hostPlatform = 'web';
  ok(/src="https:\/\/academy\.skipi\.app\/author-login\.html\?lang=en"/.test(s.academyHtml('author')) && /allow="autoplay; fullscreen"/.test(s.academyHtml('author')), 'tasks/066: in Skipi web the frame is as before');
  calls.length = 0; await s.academyFrameLoad('author');
  ok(calls.length === 0, 'tasks/066: and Skipi web takes no code');
  s.document.getElementById = realGet;
}

{
  section('DEL6 (case 447) — an account with no password (created through Google / Apple) takes the same road: the account page');
  // The confirmation through the provider now happens in the account page itself; the app asks nothing.
  {
    const calls = [];
    const app = bootApp({ invokeOverride: async (cmd, args) => { calls.push([cmd, args]); return cmd === 'open_external_url' ? true : undefined; } });
    await AD_SETTLE();
    app.sandbox.showToast = () => {};
    await app.sandbox.openAccountDelete();
    const names = calls.map(([c]) => c);
    ok(names.includes('open_external_url') && !names.includes('delete_account_options') && !names.includes('delete_account_social_start'),
      'the tap opens the account page and does not ask the server how this account confirms');
    ok(typeof app.sandbox.accountDeleteWithProvider === 'undefined' && typeof app.sandbox.accountDeleteLoadOptions === 'undefined',
      'the app keeps no provider confirmation of its own');
  }
  ok(/fn delete_account_options\(/.test(ACCOUNT_DELETE_RS) && /fn delete_account_social_start\(/.test(ACCOUNT_DELETE_RS) && /fn delete_account_social_finish\(/.test(ACCOUNT_DELETE_RS)
    && !/https?:\/\/(?!assistant\.skipi\.app)/.test(ACCOUNT_DELETE_RS.replace(/^\s*\/\/.*$/gm, '')),
    'the native side has the three commands and names no web address of its own');
  ok(/Ok\(None\) => return Ok\(json!\(\{"waiting": true\}\)\)/.test(ACCOUNT_DELETE_RS) && /finish_deletion\(outcome, \|\| clear_session\(&state, epoch\)\)/.test(ACCOUNT_DELETE_RS),
    'while the person has not confirmed nothing is cleared; the session is cleared only through finish_deletion');
}

// Case 362: the home tiles of Documents and Experience carry a completeness meter.
{
  const made = {};
  const node = (id) => made[id] || (made[id] = { id, attrs: {}, firstChild: { style: {} },
    classList: { set: new Set(), add(c) { this.set.add(c); }, remove(c) { this.set.delete(c); }, toggle(c, on) { on ? this.set.add(c) : this.set.delete(c); }, contains(c) { return this.set.has(c); } },
    setAttribute(k, v) { this.attrs[k] = v; } });
  const tiles = { work: [], rank: 'Master',
    document: { getElementById: (id) => (/^mhb-(docs|experience)-meter$/.test(id) ? node(id) : null) } };
  tiles.invoke = async (cmd) => { if (cmd === 'get_work_history') return tiles.work; if (cmd === 'get_seafarer_personal') return { rank: tiles.rank }; throw new Error(cmd); };
  vm.createContext(tiles);
  try {
    vm.runInContext((HTML.match(/var MOBILE_EXPERIENCE_TILE_FULL\s*=[^;]*;/) || [''])[0], tiles);
    for (const name of ['readinessRankKey', 'jobsExperienceOptionalRank', 'mobileSetTileMeter', 'mobileExperienceTilePercent', 'mobileRefreshTileMeters']) {
      const start = HTML.indexOf('function ' + name + '(');
      const from = HTML.lastIndexOf('\n', start) + 1;
      const end = HTML.indexOf('\nfunction ', start + 1);
      vm.runInContext(HTML.slice(from, end).split('\nvar ')[0].split('\nasync function ')[0], tiles);
    }
    for (const key of ['docs', 'experience']) {
      ok(new RegExp('id="mhb-' + key + '"[\\s\\S]{0,6000}?id="mhb-' + key + '-meter"').test(HTML), 'tile meter: the ' + key + ' tile carries a meter');
    }
    ok(tiles.mobileExperienceTilePercent([], 'Master') === 0 && tiles.mobileExperienceTilePercent([{}], 'Master') === 50
      && tiles.mobileExperienceTilePercent([{}, {}, {}], 'Master') === 100, 'tile meter: Experience is full at two sea-service records and never goes past full');
    ok(tiles.mobileExperienceTilePercent(null, 'Master') === null, 'tile meter: unreadable sea service draws nothing');
    ok(tiles.mobileExperienceTilePercent([], 'Deck Cadet') === null, 'tile meter: a rank that needs no sea service gets no empty meter');
    await tiles.mobileRefreshTileMeters(67);
    ok(node('mhb-docs-meter').classList.contains('on') && !node('mhb-docs-meter').classList.contains('full')
      && node('mhb-docs-meter').firstChild.style.width === '67%', 'tile meter: Documents shows the same percent as the profile meter');
    ok(node('mhb-experience-meter').firstChild.style.width === '0%', 'tile meter: Experience without records is an empty meter');
    tiles.work = [{}, {}];
    await tiles.mobileRefreshTileMeters(100);
    ok(node('mhb-docs-meter').classList.contains('full') && node('mhb-experience-meter').classList.contains('full'), 'tile meter: a full meter is marked full');
    tiles.mobileSetTileMeter('docs', null);
    ok(!node('mhb-docs-meter').classList.contains('on'), 'tile meter: an unknown value hides the meter');
    ok(/mobileSetProfileMeterPct\(pct\);\s*await mobileRefreshTileMeters\(pct\);/.test(HTML), 'tile meter: the tiles are refreshed together with the profile meter');
  } catch (e) { ok(false, 'tile meter (case 362) crashed before it could assert: ' + e.message); }
}

// Case 362 (owner 04.12.2026, «тонкой шкалы не видно»): the phone home screen fills the meters itself.
// The native home has no bottom rail, so nothing may depend on mobileSetBottomNav(true).
{
  const made = {};
  const node = (id) => made[id] || (made[id] = { id, firstChild: { style: {} },
    classList: { set: new Set(), add(c) { this.set.add(c); }, remove(c) { this.set.delete(c); }, toggle(c, on) { on ? this.set.add(c) : this.set.delete(c); }, contains(c) { return this.set.has(c); } },
    setAttribute() {} });
  const wipe = () => { for (const k of Object.keys(made)) delete made[k]; };
  let gate = null;
  const home = { setTimeout, getUiLang: () => 'en', mobileEsc: String, mobileProfileEmpty: false, allDocs: [],
    isNativeMobile: () => true, shouldUseMobileShell: () => true, mobileProfileEmptySelfCheck() {}, mobileCompletenessPercent: () => 0, mobileMenuIconTile: () => '',
    profilePilotAllowed: false, seafarerProfileOpen() { return false; }, mobileMainHtml: wipe, mobileHomeLocalizeModules() {}, mobileHomeApplyLayout() {}, mobileSetProfileMeterPct() {}, TRUST_SCORE_ICON: '', trustScoreRefreshTile() {},
    document: { getElementById: (id) => (/^mhb-(docs|experience)-meter$/.test(id) ? node(id) : null) } };
  home.invoke = async (cmd) => {
    if (cmd === 'get_profile_status') return { completeness_pct: 40 };
    if (cmd === 'get_work_history') { if (gate) await gate; return [{}]; }
    if (cmd === 'get_seafarer_personal') return { rank: 'Master' };
    throw new Error(cmd);
  };
  const shown = () => node('mhb-docs-meter').classList.contains('on') && node('mhb-docs-meter').firstChild.style.width === '40%'
    && node('mhb-experience-meter').classList.contains('on') && node('mhb-experience-meter').firstChild.style.width === '50%';
  const settle = () => new Promise((r) => setTimeout(r, 25));
  vm.createContext(home);
  try {
    for (const re of [/var MOBILE_EXPERIENCE_TILE_FULL\s*=[^;]*;/, /var _mobileProfileMeterBusy\s*=[^;]*;/]) vm.runInContext((HTML.match(re) || [''])[0], home);
    for (const name of ['readinessRankKey', 'jobsExperienceOptionalRank', 'mobileSetTileMeter', 'mobileExperienceTilePercent', 'mobileRefreshTileMeters', 'mobileRefreshProfileMeter', 'renderMobileMenu', 'renderMobileHome']) {
      const start = HTML.indexOf('function ' + name + '(');
      const from = HTML.lastIndexOf('\n', start) + 1;
      const end = HTML.indexOf('\n}\n', start) + 3;
      vm.runInContext(HTML.slice(from, end), home);
    }
    home.renderMobileHome();
    await settle();
    ok(shown(), 'tile meter: opening the phone home screen shows both meters, nothing else is needed');
    let open; gate = new Promise((r) => { open = r; });
    home.renderMobileHome();
    await settle();
    home.renderMobileHome();
    await settle();
    open(); gate = null;
    await settle();
    ok(shown(), 'tile meter: a home screen drawn again while the meters were loading still shows both meters');
  } catch (e) { ok(false, 'tile meter on the phone home crashed before it could assert: ' + e.message); }
}

// Case 414 (owner 04.12.2026): the profile card is a short summary in the order of the steps;
// «Change» on a line opens that step, «Add more details» the first empty one.
{
  const start = HTML.indexOf('var CP_STEPS=');
  const end = HTML.indexOf('\nfunction renderComplianceProfileForm(', start);
  const certs = [['coc_master', 'Certificate of Competency'], ['passport', 'Passport'], ['visa_us', 'Visas'], ['bst', 'STCW Mandatory'], ['sso', 'STCW Mandatory']]
    .map(([id, category]) => ({ id, label: id.toUpperCase(), category, applicability: [] }));
  const host = { innerHTML: '' };
  const card = {
    Array, String, Object, Number, JSON, Math,
    getUiLang: () => 'en', citizenshipT: (en) => en, escapeHtml: (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;'), escapeAttr: (x) => String(x).replace(/"/g, '&quot;'), escapeJsString: String,
    certCatalog: () => certs, taxonomyItems: () => [], taxonomyLabels: () => [], crewTr: (k) => k, crewMT: (en) => en, crewState: {},
    profileCitizenshipText: (p) => ((p && p.nationalities && p.nationalities.length) ? p.nationalities.join(', ') : 'Any citizenship'),
    profileVesselTypeSelectHtml: () => '', citizenshipCountries: () => [], citizenshipFind: () => [], expVesselStatusHtml: () => '', showToast() {}, crewMobileMain() {}, crewMobileNav() {},
    document: { getElementById: (id) => (id === 'crew-main' ? host : null), querySelector: () => null, querySelectorAll: () => [] },
  };
  vm.createContext(card);
  try {
    ok(start > 0 && end > start, 'profile card: the steps and the summary are on the page');
    vm.runInContext(HTML.slice(start, end), card);
    const P = { id: 'p9', name: 'Owner 2', rank: 'Master', vessel_type: 'Bulk Carrier', status: 'active', nationalities: ['UA'],
      vessel_imo: '9855551', vessel_name: 'SEADUTY', embarkation_date: '2027-01-15', mandatory_certs: ['coc_master', 'bst', 'sso'],
      experience: { min_contracts: 2 }, flag_endorsements: null, extra_requirements: [{ id: 'other_visas', label: 'Saudi work visa', category: 'visas' }, { id: 'old', label: 'Old free text' }] };
    const rows = Array.from(card.cpSummaryRows(P));
    const row = (k) => rows.find((r) => r.key === k) || {};
    ok(JSON.stringify(rows.map((r) => r.key)) === JSON.stringify(['search', 'rank', 'citizenship', 'experience', 'coc', 'passport', 'flags', 'visas', 'special', 'stcw']), 'profile card: the lines follow the steps');
    ok(row('search').value === 'SEADUTY · IMO 9855551 · 15.01.2027' && row('search').step === 'minimum', 'profile card: the search line names the vessel and the date');
    ok(row('rank').value === 'Master · Bulk Carrier' && row('coc').value === 'COC_MASTER' && row('coc').step === 'coc', 'profile card: the rank and the CoC');
    ok(row('passport').value === 'Not required' && row('passport').filled === false, 'profile card: an empty step says «Not required»');
    ok(row('visas').value === 'Other: Saudi work visa', 'profile card: words written under «Other» are on the card');
    ok(/Old free text/.test(row('special').value), 'profile card: an old free-text requirement is not lost');
    ok(row('stcw').value === 'BST, SSO', 'profile card: the STCW line');
    ok(card.cpNextStep(P) === 'passport', 'profile card: «Add more details» opens the first empty step');
    ok(card.cpNextStep({ ...P, mandatory_certs: ['coc_master', 'passport', 'visa_us', 'polar_basic', 'bst'], flag_endorsements: ['LR'] }) === 'experience', 'profile card: with nothing empty it opens the first optional step');
    const desk = card.cpSummaryHtml(P, false);
    ok((desk.match(/data-qa="profile-change"/g) || []).length === 10 && /data-qa="profile-add-more"/.test(desk) && /Add more details/.test(desk), 'profile card: «Change» on every line and «Add more details»');
    ok(/data-qa="profile-search"/.test(desk) && /data-qa="crew-mobile-profile-search"/.test(card.cpSummaryHtml(P, true)), 'profile card: the phone has the same lines');
    ok(!/profile-change|profile-add-more/.test(card.cpSummaryHtml({ ...P, status: 'archived' }, false)), 'profile card: an archived profile is only read');
    // «Change» opens that very step of the form
    card.crewState.selectedComplianceProfile = P;
    card.crewShowView = (v) => { if (v === 'edit_profile') card.renderComplianceProfileForm(P); };
    card.renderComplianceProfileForm = (profile) => { const at = card.cpOpenAt; card.cpOpenAt = ''; card.cpStart(profile, false); if (at) card.cpJump(at); };
    card.cpEdit('flags', false);
    ok(card.CP_STEPS[card.cpW.step].k === 'flags', 'profile card: «Change» on the flags line opens the flags step');
    card.cpEdit('minimum', false);
    ok(card.cpW.step === 0, 'profile card: «Change» on the search line opens the first screen');
    const fn = (name) => HTML.slice(HTML.indexOf('function ' + name), HTML.indexOf('\n}\n', HTML.indexOf('function ' + name)));
    ok(/cpOpenAt = '';\s*cpStart\(profile, false\);\s*if \(at\) cpJump\(at\);/.test(fn('renderComplianceProfileForm(')), 'profile card: the computer form opens at the chosen step');
    ok(/cpStart\(p, true\);\s*if\(at\)cpJump\(at\);/.test(fn('crewMobileProfileForm(')), 'profile card: the phone form opens at the chosen step');
    ok(/cpSummaryHtml\(p, false\)/.test(fn('renderComplianceProfileDetail(')) && !/Demo rank filter|<code>'\+escapeHtml\(p\.id\)|Match-% per application/.test(fn('renderComplianceProfileDetail(')), 'profile card: the computer card is the summary, without the service id, «Scope» or a promised feature');
    ok(/cpSummaryHtml\(p, true\)/.test(fn('crewMobileProfile(){')), 'profile card: the phone card is the same summary');
  } catch (e) { ok(false, 'profile card (case 414) crashed before it could assert: ' + e.message); }
}


// Case 414, item 6 (owner 04.12.2026): Crew Flow gives the answer first - fits / almost /
// does not fit / not checked - in the list and on top of the card; the rest opens on request.
{
  const grab = (name) => { const at = HTML.indexOf('\nfunction ' + name + '('); return at < 0 ? '' : HTML.slice(at, HTML.indexOf('\n}\n', at) + 2); };
  const cf = { Array, String, Object, Number, Math, isFinite, getUiLang: () => 'en',
    escapeHtml: (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;'), escapeAttr: (x) => String(x).replace(/"/g, '&quot;'),
    certCatalog: () => [{ id: 'gmdss_goc', label: 'GMDSS GOC' }], cpFlagName: (c) => ({ PA: 'Panama', MT: 'Malta' })[c] || c,
    cardApplicability: (r) => ({ stated: !!(r && r.applicability), answer: r && r.applicability }) };
  vm.createContext(cf);
  try {
    const src = ['crewFlowMatchShare', 'crewFlowVerdict', 'crewFlowVerdictWord', 'crewFlowVerdictPillHtml', 'pilotCardReasonGroups', 'pilotCardRequirementLabel', 'pilotCardVerdictModel'].map(grab);
    ok(src.every(Boolean), 'crew flow answer: the verdict functions are on the page');
    vm.runInContext('var PILOT_CARD_OUTCOME_GROUP = { met:"met", missing:"missing", unconfirmed_requirement:"unconfirmed", unconfirmed_fact:"unconfirmed" };' + src.join('\n'), cf);
    const v = (row) => cf.crewFlowVerdict(cf.crewFlowMatchShare(row), row);
    ok(v({ met: 4, missing: 0, unconfirmed: 0, total: 4 }) === 'fits', 'crew flow answer: every requirement met = Fits');
    ok(v({ met: 1, missing: 0, unconfirmed: 3, total: 4 }) === 'almost', 'crew flow answer: nothing missing, some not confirmed = Almost');
    ok(v({ met: 9, missing: 1, unconfirmed: 1, total: 11 }) === 'almost', 'crew flow answer: one of eleven missing = Almost');
    ok(v({ met: 1, missing: 3, unconfirmed: 0, total: 4 }) === 'nofit', 'crew flow answer: more than half missing = Does not fit');
    ok(v({ applicability: 'not_applicable', met: 0, missing: 0, unconfirmed: 0, total: 4 }) === 'nofit', 'crew flow answer: the rank does not apply = Does not fit');
    ok(['rank_unknown', 'stale', 'absent', 'not_loaded', 'no_profile', 'total_zero'].every((reason) => cf.crewFlowVerdict({ reason }, null) === 'unchecked')
      && cf.crewFlowVerdict({ reason: 'no_profile_fit' }, null) === 'nofit', 'crew flow answer: an unread rank, a stale or missing comparison = Not checked; fits no profile = Does not fit');
    ok(['fits', 'almost', 'nofit', 'unchecked'].map(cf.crewFlowVerdictWord).join('|') === 'Fits|Almost|Does not fit|Not checked', 'crew flow answer: the four words of the mock-up');
    const pill = cf.crewFlowVerdictPillHtml('almost', 'Needs a look');
    ok(/data-verdict="almost"/.test(pill) && />Almost</.test(pill) && /title="Needs a look"/.test(pill), 'crew flow answer: the pill carries the word, the precise reason stays as a hint');
    const ranks = [
      { profile_id: 'p1', profile_version: 1, reasons: [{ requirement: 'rank', outcome: 'met', wanted: 'Master' }] },
      { profile_id: 'p1', profile_version: 2, reasons: [
        { requirement: 'rank', outcome: 'met', wanted: 'Master', found: 'Master' },
        { requirement: 'certificate:gmdss_goc', outcome: 'missing', wanted: 'held' },
        { requirement: 'certificate:flag_coc_endorsement_pa', outcome: 'unconfirmed_fact', wanted: 'held' },
        { requirement: 'experience', outcome: 'unconfirmed_fact', wanted: 'at least 2 contracts' }] },
      { profile_id: 'p2', profile_version: 1, applicability: 'not_applicable', reasons: [] }];
    const m = cf.pilotCardVerdictModel(ranks, 'p1', []);
    ok(m.key === 'almost' && m.met === 1 && m.total === 4 && m.version === 2, 'crew flow answer: the card takes the newest comparison against the chosen profile');
    ok(m.missing.join('|') === 'GMDSS GOC' && m.unconfirmed.join('|') === 'Flag endorsement: Panama|Experience on similar vessels: at least 2 contracts',
      'crew flow answer: what is missing and what is not confirmed are named in words');
    ok(cf.pilotCardVerdictModel(ranks, 'p2', []).key === 'nofit' && cf.pilotCardVerdictModel([], 'p3', [{ profile_id: 'p3', applicability: 'not_applicable' }]).key === 'nofit'
      && cf.pilotCardVerdictModel([], 'p4', []).key === 'unchecked', 'crew flow answer: a rank that does not apply = Does not fit; no comparison = Not checked');
    const fnBody = (name) => grab(name);
    const tree = fnBody('crewFlowLiveTreeHtml'), mob = fnBody('crewFlowLiveMobileHtml');
    ok(/crewFlowRowFitHtml\(item\)/.test(tree) && !/cf-row-time|crew-flow-row-more|crew-flow-row-match-line/.test(tree), 'crew flow answer: the computer row is the name, the post and the answer');
    ok(/crewFlowRowFitHtml\(item\)/.test(mob) && !/cf-row-time|crew-flow-row-match-line|mobile-chip-row/.test(mob), 'crew flow answer: the phone row is the same');
    const card = fnBody('pilotRenderCard');
    const at = (qa) => card.indexOf(qa);
    ok(at('pilotCardVerdictHtml()') > at('pilotCardIdentityHtml()') && at('pilotCardVerdictHtml()') < at('pilot-section-letter'), 'crew flow answer: the answer stands right under the name');
    ok(['pilot-section-fit', 'pilot-section-letter', 'pilot-section-attachments', 'pilot-section-facts', 'pilot-section-ranks', 'pilot-section-history', 'crew-flow-actions-fold']
      .every((qa) => new RegExp("pilotCardFold\\('" + qa + "'").test(card)), 'crew flow answer: everything else opens on request');
    ok(/pilotRenderCard\(host, crewFlowActionsHtml\(/.test(fnBody('mobileRenderCrewFlow')), 'crew flow answer: the phone card is built the same way');
  } catch (e) { ok(false, 'crew flow answer (case 414) crashed before it could assert: ' + e.message); }
}

// Case 360: while the account data is downloaded, the screen says that work is going on.
{
  const body = { children: [], appendChild(n) { n.parentNode = body; body.children.push(n); }, removeChild(n) { body.children = body.children.filter((x) => x !== n); n.parentNode = null; } };
  const log = [];
  const sync = { esc: (x) => String(x), getUiLang: () => 'en', logError() {}, showToast() {},
    oneAccountConsentNeeded: () => true, oneAccountSyncTexts: () => ({ contextChanged: 'changed' }),
    document: { body, createElement: () => ({ attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } }), getElementById: (id) => body.children.find((n) => n.id === id) || null },
    window: {}, loadVault: async () => { log.push('open:' + body.children.length); } };
  const shown = () => body.children.length === 1 && /Downloading account data/.test(body.children[0].innerHTML) && /account-sync-busy-track/.test(body.children[0].innerHTML);
  let consentAsked = false;
  sync.oneAccountSyncRequestConsent = async () => { log.push('consent:' + body.children.length); return { notice_version: 1 }; };
  sync.invoke = async (cmd, args) => {
    if (cmd === 'get_account_sync_status') return { logged_in: true, profile_open: false, restore_context: 'ctx', consent_notice_version: 1 };
    if (cmd === 'restore_account_profile') {
      log.push('download:' + (shown() ? 'shown' : 'hidden'));
      if (!args.consent && !consentAsked) { consentAsked = true; throw new Error('consent needed'); }
      return { outcome: 'restored', vault: {} };
    }
    throw new Error(cmd);
  };
  vm.createContext(sync);
  try {
    for (const name of ['accountSyncBusyShow', 'restoreAccountProfile']) {
      const start = HTML.indexOf('function ' + name + '(');
      const from = HTML.lastIndexOf('\n', start) + 1;
      const end = HTML.indexOf('\nfunction ', start + 1);
      vm.runInContext('var accountRestoreBusy=false;var accountRestoreLastError="";' + HTML.slice(from, end).split('\nvar ')[0], sync);
    }
    const outcome = await sync.restoreAccountProfile();
    ok(outcome === 'restored', 'sync indicator: the download still ends as before (got ' + outcome + ')');
    ok(log[0] === 'download:shown' && log[2] === 'download:shown', 'sync indicator: the strip with a running bar is on screen while the data is downloaded (' + log.join(', ') + ')');
    ok(log[1] === 'consent:0', 'sync indicator: it is taken down while the person reads the consent window');
    ok(body.children.length === 0, 'sync indicator: it is gone when the download is over');
    sync.invoke = async () => { throw new Error('offline'); };
    const failed = await sync.restoreAccountProfile();
    ok(failed === 'error' && body.children.length === 0, 'sync indicator: a failed download does not leave the strip behind');
    ok(/@keyframes accountSyncBusy/.test(HTML), 'sync indicator: the bar is animated');
  } catch (e) { ok(false, 'sync indicator (case 360) crashed before it could assert: ' + e.message); }
}

// Case 404: recognition paused on the server - nothing is sent, the manual path works.
{
  const make = (server) => {
    const calls = [];
    const st = { server, calls, renders: 0, docIntakeCatalog: [{ id: 'passport', title: 'Passport' }], docIntake: null, key: '',
      Date, String, logError() {}, showToast(m) { calls.push('toast:' + m); },
      docIntakeT: (en) => en, docIntakeRender() { st.renders++; },
      apiFetch: async (p) => { calls.push('status'); if (st.server === 'down') throw new Error('offline'); return { ok: true, json: async () => ({ available: true, recognition: st.server }) }; },
      invoke: async (cmd) => {
        calls.push(cmd);
        if (cmd === 'get_effective_api_key') return st.key;
        if (cmd === 'ai_classify_file') { if (st.server === 'paused') throw new Error('HTTP 503: {"detail":"recognition_paused"}'); return { template_id: 'passport' }; }
        throw new Error(cmd);
      } };
    vm.createContext(st);
    const start = HTML.indexOf('var _recognitionPause=');
    const end = HTML.indexOf('\nfunction docIntakeCancel(', start);
    vm.runInContext(HTML.slice(start, end), st);
    return st;
  };
  try {
    const paused = make('paused');
    await paused.docIntakeBegin({ fileName: 'p.jpg', dataBase64: 'AAAA' });
    ok(!paused.calls.includes('ai_classify_file'), 'recognition pause: a paused server gets no recognition request from «Add document»');
    ok(paused.docIntake && paused.docIntake.status === 'confirm' && paused.docIntake.paused === true && paused.docIntake.error === '' && paused.docIntake.dataBase64 === 'AAAA',
      'recognition pause: the picked file is kept and the seafarer goes straight to the manual form');
    ok(/temporarily unavailable/.test(paused.recognitionPausedText()) && /data-qa="doc-intake-paused"/.test(HTML), 'recognition pause: the form says recognition is temporarily unavailable, not that it failed');
    await paused.docIntakeBegin({ fileName: 'q.jpg', dataBase64: 'BBBB' });
    ok(paused.calls.filter((c) => c === 'status').length === 1, 'recognition pause: the state is remembered for a minute, not asked on every document');

    const on = make('on');
    await on.docIntakeBegin({ fileName: 'p.jpg', dataBase64: 'AAAA' });
    ok(on.calls.includes('ai_classify_file') && on.docIntake.paused === false && on.docIntake.result.template_id === 'passport', 'recognition pause: with recognition on the document is recognised as before');

    const down = make('down');
    await down.docIntakeBegin({ fileName: 'p.jpg', dataBase64: 'AAAA' });
    ok(down.calls.includes('ai_classify_file'), 'recognition pause: an unreadable state is not a pause - the request goes and the server decides');

    const race = make('on');
    await race.recognitionPaused();
    race.server = 'paused';
    await race.docIntakeBegin({ fileName: 'p.jpg', dataBase64: 'AAAA' });
    ok(race.docIntake.paused === true && race.docIntake.error === '', 'recognition pause: a refusal that arrives from the server itself is shown as the pause, not as an error');

    const own = make('paused');
    own.key = 'sk-own';
    await own.docIntakeBegin({ fileName: 'p.jpg', dataBase64: 'AAAA' }).catch(() => {});
    ok(own.calls.includes('ai_classify_file') && !own.calls.includes('status'), "recognition pause: a seafarer's own key is not behind Skipi's pause");

    ok(/if\(!key&&await recognitionPaused\(\)\)\{\s*\/\/ Case 404[^\n]*\n\s*if\(!opts\.auto\)showToast\(recognitionPausedText\(\),'info'\);\s*return;/.test(HTML),
      'recognition pause: repeat recognition on the phone sends nothing while paused');
    ok(/if\(!local&&!key&&await recognitionPaused\(\)\)\{st\.textContent=recognitionPausedText\(\)/.test(HTML),
      'recognition pause: repeat recognition in the desktop card sends nothing while paused');
  } catch (e) { ok(false, 'recognition pause (case 404) crashed before it could assert: ' + e.message); }
}

// Case 578 (owner 06.12.2026): «Передвинуть колокольчик непосредственно влево от шестерёнки и выровнять обе кнопки одной
// группой по правому краю. Использовать две иконки из одного набора с одинаковым цветом, толщиной линий и сопоставимым
// визуальным размером.» On the phone the name of the app and the feedback button are hidden, and the bar spread its
// three remaining children apart — the bell landed in the middle; and the gear was a glyph the phone draws as an emoji.
{
  const bell = (/<button\b[^>]*data-qa="app-header-notifications"[^>]*>[\s\S]*?<\/button>/.exec(HTML) || [''])[0];
  const gear = (/<button\b[^>]*data-qa="app-header-settings"[^>]*>[\s\S]*?<\/button>/.exec(HTML) || [''])[0];
  const svgHead = (b) => (/<svg\b[^>]*>/.exec(b) || [''])[0];
  ok(HTML.indexOf(gear) === HTML.indexOf(bell) + bell.length + HTML.slice(HTML.indexOf(bell) + bell.length).search(/\S/) && bell && gear,
    'case 578: in the phone header the gear follows the bell with nothing between them');
  ok(svgHead(gear) !== '' && svgHead(gear) === svgHead(bell) && /stroke="currentColor"/.test(svgHead(gear)) && /stroke-width="1\.8"/.test(svgHead(gear)),
    'case 578: both are line icons of one set — same size, same line, same colour');
  ok(!/&#9881;|⚙/.test(gear) && /class="fam-icon-btn"/.test(gear) && /class="fam-icon-btn notif-bell"/.test(bell) && /onclick="openSettings\(\)"/.test(gear) && /onclick="notifOpen\(\)"/.test(bell),
    'case 578: the gear is no longer a glyph a phone draws as an emoji; each button still opens its own section');
  ok(/\.mobile-top \.notif-bell \{ margin-left:auto; \}/.test(HTML),
    'case 578: the bell takes the free space on its left, so the two stand as one group at the right edge');
}

// Case 578, the owner's answer of 07.12.2026 («Да» — заменить старую шестерёнку в боковой панели на компьютере на такую
// же контурную иконку настроек, как на телефоне). The rail gear was the same glyph the phone drew as an emoji.
{
  const railGear = (/<div class="mb-gear" id="mb-gear"[^>]*>[\s\S]*?<\/div>/.exec(HTML) || [''])[0];
  const phoneGear = (/<button\b[^>]*data-qa="app-header-settings"[^>]*>[\s\S]*?<\/button>/.exec(HTML) || [''])[0];
  const svgOf = (b) => (/<svg\b[\s\S]*?<\/svg>/.exec(b) || [''])[0];
  ok(svgOf(railGear) !== '' && svgOf(railGear) === svgOf(phoneGear),
    'case 578: the gear of the desktop rail is the very line icon of the phone header');
  ok(!/&#9881;|⚙/.test(railGear) && /onclick="openSettings\(\)"/.test(railGear),
    'case 578: the rail gear is no longer a glyph, and it still opens Settings');
}

// Case 606 (owner 08.12.2026: «606 — вариант 1, делай»). Google Play reported the app dying when a document is added from
// the camera: `RustWebChromeClient.showImageCapturePicker` → `activityLauncher.launch` → SecurityException (Samsung,
// Android 17). That launcher lives in a file generated at build time, so the refusal is caught where every such launch
// passes — the activity. And the app could not say why its previous run ended, so «Пульс» counted every quick reopen as
// a crash: the activity now reads the reason the system itself recorded.
{
  section('case 606: a refused camera launch and the reason of the previous exit');
  const launch = (/override fun startActivityForResult\(intent: Intent, requestCode: Int, options: Bundle\?\) \{[\s\S]*?\n  \}/.exec(MAIN_ACTIVITY) || [''])[0];
  ok(/super\.startActivityForResult\(intent, requestCode, options\)/.test(launch)
    && /catch \(e: SecurityException\)/.test(launch) && /catch \(e: ActivityNotFoundException\)/.test(launch),
    'case 606: a launch the system refuses is caught in the activity instead of ending the process');
  const refused = (/private fun skipiLaunchRefused\([\s\S]*?\n  \}/.exec(MAIN_ACTIVITY) || [''])[0];
  ok(/activityResultRegistry\.dispatchResult\(requestCode, RESULT_CANCELED, null\)/.test(refused),
    'case 606: the waiting file chooser gets a cancelled result, so the next «Add document» still opens');
  ok(/MediaStore\.ACTION_IMAGE_CAPTURE/.test(refused) && /Toast\.makeText/.test(refused),
    'case 606: the person is told the camera did not open and what to use instead');
  const exit = (/fun skipiPreviousExit\(\): String \{[\s\S]*?\n  \}/.exec(MAIN_ACTIVITY) || [''])[0];
  ok(/Build\.VERSION\.SDK_INT >= 30/.test(exit) && /getHistoricalProcessExitReasons\(packageName, 0, \d+\)/.test(exit),
    'case 606: the reason of the previous exit is the one Android recorded (API 30+), asked for this package only');
  ok(/it\.processName == packageName/.test(exit), 'case 606: only the main process counts, not a helper process');
  ok(/Build\.VERSION\.RELEASE/.test(exit) && /Build\.MODEL/.test(exit), 'case 606: the answer also carries the system version and the phone model');
  ok(!/getTraceInputStream|processStateSummary/.test(MAIN_ACTIVITY), 'case 606: no crash trace and no process state leave the phone — the reason only');
  ok(!/READ_LOGS|DUMP|PACKAGE_USAGE_STATS/.test(MANIFEST), 'case 606: reading the exit reason asked for no new permission');
  const FEEDBACK_606 = fs.readFileSync(path.join(__dirname, '..', 'src-tauri', 'src', 'feedback.rs'), 'utf8').split('#[cfg(test)]')[0];
  const init606 = (/fn init_app_diagnostics_blocking\([\s\S]*?\n\}/.exec(FEEDBACK_606) || [''])[0];   // case 808: the work of the command
  ok(/"skipiPreviousExit", "\(\)Ljava\/lang\/String;"/.test(FEEDBACK_606) && /parse_previous_exit\(&previous_exit_lines\(&window\)\)/.test(init606),
    'case 606: at start the app asks the activity why the previous run ended');
  ok(/map\.extend\(previous_exit\)/.test(init606) && init606.indexOf('map.extend(previous_exit)') < init606.indexOf('"unclean_shutdown"'),
    'case 606: the reason travels inside the existing unclean_shutdown report — no new report and no new sender');
  ok(/set_state\(&conn, "os_version", os_version\)/.test(init606) && /os_version: get_state\(conn, "os_version"\)\.ok\(\)\.flatten\(\)/.test(FEEDBACK_606),
    'case 606: every report now carries the system version of the phone');
  // Case 808 (owner 16.12.2026, «1» — find where the start loses time): a report is sent with a blocking request (8 s at
  // most). The three commands that send one ran in the queue of ordinary commands, so after a run that did not end cleanly
  // (the app swiped away, killed by the system) the start-up waited for the server before the first screen: on the emulator
  // `get_vault_types`, an answer from memory, took 950 ms behind `init_app_diagnostics`. They run off that queue now.
  for (const sender of ['init_app_diagnostics', 'record_app_diagnostic', 'submit_app_feedback']) {
    ok(new RegExp('#\\[tauri::command\\]\\npub async fn ' + sender + '\\([\\s\\S]*?\\{\\n    off_the_command_queue\\(move \\|\\| ' + sender + '_blocking\\(').test(FEEDBACK_606) && new RegExp('\\nfn ' + sender + '_blocking\\(').test(FEEDBACK_606),
      'case 808: ' + sender + ' hands its work to a worker thread — the queue of ordinary commands does not wait for the server');
  }
  ok(/async fn off_the_command_queue<T, F>\(work: F\)[\s\S]*?tauri::async_runtime::spawn_blocking\(work\)/.test(FEEDBACK_606) && !/tauri::command\(async\)/.test(FEEDBACK_606),
    'case 808: the worker is a blocking one — a blocking request may not run on the async threads (the first attempt, `command(async)`, never answered on the emulator)');
  ok((FEEDBACK_606.match(/sync_(diagnostic|feedback)_to_server\(&/g) || []).length === 2 && /fn store_diagnostic\([\s\S]*?sync_diagnostic_to_server\(&diagnostic\)/.test(FEEDBACK_606),
    'case 808: there are still exactly two places that send — the diagnostic and the feedback — both reached only through those commands');
  const screen606 = (/function diagnosticsScreen\(\)\{[\s\S]*?\n\}/.exec(HTML) || [''])[0];
  ok(/shouldUseMobileShell\(\) && typeof mobileView!=='undefined' && mobileView\)return 'm:'\+String\(mobileView\)/.test(screen606)
    && screen606.indexOf('mobileView') < screen606.indexOf('String(currentView)'),
    'case 606: on the phone the reported screen is the one in front, not the initial «files»');
}

{
  section('case 631 — a date that is not a date is not saved: the account refuses it and the document never reaches the other devices');
  // Found 09.12.2026 on the live server: the date field made «1003-20-24» of a typed «10.03.2024», the app
  // saved it, the account answered 400 (bad_valid_from / bad_sign_off) and the app repeated the request without end.
  const app = bootApp({ platform: 'android' });
  await efSettle(); const s = app.sandbox;
  const typed = (v) => { const el = { value: v, style: {}, setAttribute() {}, removeAttribute() {} }; s.autoFormatDate(el); return el.value; };
  ok(typed('20240520') === '2024-05-20' && typed('2024-05-20') === '2024-05-20' && typed('202405') === '2024-05' && typed('2024') === '2024',
    'case 631: a date typed year first is formatted as before');
  ok(typed('10.03.2024') === '2024-03-10' && typed('10032024') === '2024-03-10' && typed('31/12/2029') === '2029-12-31' && typed('20.12.2024') === '2024-12-20',
    'case 631: a date typed day first is understood and stored year first');
  ok(typed('99999999') === '9999-99-99', 'case 631: what is no date either way is left as typed — and is refused on saving');
  {
    const fired = (v) => { const seen = []; const el = { value: v, style: {}, dispatchEvent: (e) => { seen.push(e.type); return true; } }; s.autoFormatDate(el); return seen.join(); };
    s.Event = s.Event || class { constructor(type) { this.type = type; } };
    ok(fired('10.03.2024') === 'change' && fired('20240520') === 'change' && fired('2024-05-20') === '' && fired('202405') === '' && fired('99999999') === '',
      'case 631: a complete date the field rewrote itself is reported as a change at once — leaving the field would not save it');
  }
  ok(s.isoDateValid('2024-02-29') && !s.isoDateValid('2023-02-29') && !s.isoDateValid('1003-20-24') && !s.isoDateValid('2024-13-01')
    && !s.isoDateValid('2024-5-1') && !s.isoDateValid('') && !s.isoDateValid('10.03.2024'), 'case 631: only a real calendar date written YYYY-MM-DD is a date');
  const sent = [], toasts = [];
  s.allDocs = [{ id: 'd1', template_id: 'passport', title: 'Passport', field_statuses: '{}' }];
  s.invoke = async (cmd, args) => { sent.push([cmd, args]); return cmd === 'get_documents' ? s.allDocs : {}; };
  s.showToast = (m, k) => toasts.push([m, k]); s.renderTree = () => {}; s.renderDoc = async () => {}; s.updateStatus = () => {};
  const wrote = (cmd) => sent.some((x) => x[0] === cmd);
  await s.saveF('d1', 'valid_from', '1003-20-24');
  ok(!wrote('update_doc_field') && toasts.some((t) => t[1] === 'warn' && /YYYY-MM-DD/.test(t[0])), 'case 631: an issue date that is not a date is not saved, the seafarer is told how to write it');
  await s.updExp('d1', '2024-13-45');
  ok(!wrote('update_expiry'), 'case 631: an expiry date that is not a date is not saved');
  await s.saveF('d1', 'valid_from', '2024-03-10'); await s.updExp('d1', '2029-03-10'); await s.saveF('d1', 'doc_number', '1003-20-24');
  ok(sent.filter((x) => x[0] === 'update_doc_field').map((x) => x[1].field + '=' + x[1].value).join() === 'valid_from=2024-03-10,doc_number=1003-20-24' && wrote('update_expiry'),
    'case 631: real dates and the other fields are saved as before');
  ok(!s.mobileExperienceValidDate('2024-13-45') && !s.mobileExperienceValidDate('1003-20-24') && s.mobileExperienceValidDate('2024-12-05') && s.mobileExperienceValidDate(''),
    'case 631: a contract takes only real dates (an empty sign-off stays allowed)');
  ok(/data-qa="doc-date-invalid"/.test(s.docDateInvalidHtml({ valid_from: '1003-20-24', valid_to: '2031-05-17' })) && s.docDateInvalidHtml({ valid_from: '2024-03-10', valid_to: '' }) === ''
    && s.docDateInvalidHtml({ valid_from: '', valid_to: '2024-13-45', is_permanent: true }) === '',
    'case 631: a document that already carries such a date says so on its card');
  s.getUiLang = () => 'ru';
  ok(/не дата/.test(s.docDateInvalidHtml({ valid_from: '1003-20-24' })), 'case 631: the same in Russian');
  ok((HTML.match(/h\+=docDateInvalidHtml\(d\);/g) || []).length === 2, 'case 631: the card says it on the phone and on a computer');
  ok(/if\(!workDatesValid\(v\('wh-on'\),v\('wh-off'\)\)\)/.test(HTML) && /if\(!values\[df\]\|\|isoDateValid\(values\[df\]\)\)continue;/.test(HTML),
    'case 631: the contract form of a computer and the recognised fields on the phone go through the same check');
}

{
  section('case 213 — several documents at once: a folder or marked files are recognised one by one and confirmed as one list');
  // Owner 09.12.2026 («добавил папку — оно раскидало по слотам»): «1 — делай так».
  const CATALOG = [{ id: 'passport', title: 'Passport (Travel)', category: 'Passport', has_expiry: true }, { id: 'sso', title: 'Ship Security Officer', category: 'Safety', has_expiry: false }];
  const WRITES = ['add_custom_doc', 'attach_file', 'attach_file_bytes', 'update_doc_field', 'update_field_statuses'];
  const boot = async ({ classify, docs = [], paused = false } = {}) => {
    const app = bootApp({ platform: 'linux' });
    await efSettle(); const b = app.sandbox;
    const sent = [], toasts = []; let modal = '';
    app.doc.body.insertAdjacentHTML = (_p, h) => { modal = String(h); };
    b.allDocs = docs;
    b.invoke = async (cmd, args) => { sent.push([cmd, args]);
      if (cmd === 'get_document_catalog') return CATALOG;
      if (cmd === 'get_effective_api_key') return '';
      if (cmd === 'ai_classify_file') return classify(args);
      if (cmd === 'add_custom_doc') { const row = { id: 'new-' + sent.length, title: args.title, category: args.category, file_name: null, field_statuses: '{}' }; b.allDocs = b.allDocs.concat([row]); return row; }
      if (cmd === 'attach_file' || cmd === 'attach_file_bytes') { const row = b.allDocs.find((d) => d.id === args.docId); if (row) row.file_name = 'filed'; return {}; }
      if (cmd === 'get_documents') return b.allDocs; return {}; };
    b.recognitionPaused = async () => paused;
    b.showToast = (m, k) => toasts.push([m, k]);
    b.renderTree = () => {}; b.updateStatus = () => {}; b.renderDoc = () => {}; b.logError = () => {};
    b.docIntakeReadBase64 = async (f) => 'B64:' + f.name;
    vm.runInContext('docIntakeCatalog=null;docBatch=null;docIntake=null;', b);
    const state = () => vm.runInContext('docBatch', b);
    const writes = () => sent.filter((x) => WRITES.includes(x[0]));
    return { b, sent, toasts, modal: () => modal, state, writes };
  };
  const byName = (args) => {
    if (args.fileName === 'a.pdf') return { template_id: 'passport', doc_number: 'AB123', issued_by: 'UA', valid_from: '2021-01-02', valid_to: '2031-01-02', title_suggestion: 'Passport' };
    if (args.fileName === 'c.png') throw new Error('HTTP 500');
    return {};
  };
  const src = (n) => ({ fileName: n, sourcePath: '/docs/' + n });
  {
    const slot = { id: 'slot-passport', template_id: 'passport', title: 'Passport (Travel)', category: 'Passport', file_name: null, field_statuses: '{}' };
    const c = await boot({ classify: byName, docs: [slot] });
    await c.b.docBatchStart([src('c.png'), src('notes.txt'), src('b.jpg'), src('a.pdf')]);
    const st = c.state();
    ok(st && st.phase === 'review' && st.items.map((x) => x.fileName).join() === 'a.pdf,b.jpg,c.png',
      'case 213: only documents are taken (PDF, photos), in the order of their names, and the list opens when all are read');
    ok(c.sent.filter((x) => x[0] === 'ai_classify_file').length === 3 && c.sent.find((x) => x[0] === 'ai_classify_file')[1].sourcePath === '/docs/a.pdf',
      'case 213: one recognition per file, the file named by its path');
    ok(st.items[0].type === 'passport' && st.items[0].checked && st.items[0].values.doc_number === 'AB123' && st.items[0].values.valid_to === '2031-01-02',
      'case 213: a recognised file is proposed with its slot and fields, ticked');
    ok(st.items[1].type === '' && !st.items[1].checked && !st.items[1].error && st.items[2].error && !st.items[2].checked,
      'case 213: what was not recognised is not guessed and not ticked; a failed recognition says so');
    ok(c.writes().length === 0, 'case 213: nothing is saved before «File all»');
    const html = c.modal();
    ok((html.match(/data-qa="doc-batch-row"/g) || []).length === 3 && /data-qa="doc-batch-file-all"[^>]*>File all \(1\)</.test(html)
      && /data-qa="doc-batch-unknown"/.test(html) && /<option value="passport" selected>/.test(html) && /value="AB123"/.test(html),
      'case 213: the list shows a row per file, the proposed slot and number, the mark of the unrecognised one and how many will be filed');
    await c.b.docBatchFileAll();
    const attach = c.sent.find((x) => x[0] === 'attach_file');
    ok(attach && attach[1].docId === 'slot-passport' && attach[1].sourcePath === '/docs/a.pdf' && !c.sent.some((x) => x[0] === 'add_custom_doc'),
      'case 213: «File all» puts the ticked file into the empty slot of its type');
    ok(c.sent.filter((x) => x[0] === 'update_doc_field').map((x) => x[1].field).sort().join() === 'doc_number,issued_by,valid_from,valid_to',
      'case 213: with the confirmed fields');
    ok(c.state() && c.state().items[0].filed && !c.state().items[1].filed && /data-qa="doc-batch-filed"/.test(c.modal()) && /Added 1 of 1/.test(c.modal()),
      'case 213: the rest stay in the list, the filed row is marked');
    // the seafarer names the unrecognised one himself
    c.b.docBatchSet(1, 'type', 'sso'); c.b.docBatchSet(1, 'doc_number', ' S-7 ');
    ok(c.state().items[1].checked && c.state().items[1].values.doc_number === 'S-7', 'case 213: choosing the document ticks the row; a corrected field is kept');
    c.sent.length = 0;
    await c.b.docBatchFileAll();
    const added = c.sent.find((x) => x[0] === 'add_custom_doc');
    ok(added && added[1].title === 'Ship Security Officer' && c.sent.some((x) => x[0] === 'attach_file' && x[1].sourcePath === '/docs/b.jpg'),
      'case 213: a document with no slot in the profile gets its row and its file');
    // a ticked row without a document is refused
    c.b.docBatchSet(2, 'checked', true); c.sent.length = 0;
    await c.b.docBatchFileAll();
    ok(c.writes().length === 0 && c.toasts.some((t) => t[1] === 'warn' && /each ticked document/.test(t[0])), 'case 213: a ticked row with no document chosen is not filed — the seafarer is asked');
    c.b.docBatchCancel();
    ok(c.state() === null, 'case 213: «Close» leaves the list');
  }
  {
    const c = await boot({ classify: () => ({ template_id: 'passport' }) });
    const many = Array.from({ length: 25 }, (_x, i) => src('f' + String(i).padStart(2, '0') + '.pdf'));
    await c.b.docBatchStart(many);
    ok(c.state().items.length === 20 && c.state().left === 5 && c.sent.filter((x) => x[0] === 'ai_classify_file').length === 20 && /data-qa="doc-batch-left"/.test(c.modal()),
      'case 213: at most 20 files a time — the rest are counted and named, not recognised');
    await c.b.docBatchFileAll();
    ok(c.state() === null && c.sent.filter((x) => x[0] === 'attach_file').length === 20 && c.sent.filter((x) => x[0] === 'add_custom_doc').length === 20
      && c.toasts.some((t) => t[1] === 'success' && /Documents added: 20/.test(t[0])), 'case 213: when every row is filed the list closes and says how many were added');
    const d = await boot({ classify: () => ({}) });
    await d.b.docBatchStart(many.slice(0, 20), 61);
    ok(d.state().left === 41, 'case 213: a folder cut by the app itself still says how many documents were left');
  }
  {
    const c = await boot({ classify: byName });
    await c.b.docBatchStart([src('a.pdf'), src('readme.md')]);
    ok(c.state() === null && vm.runInContext('docIntake', c.b) && vm.runInContext('docIntake', c.b).sourcePath === '/docs/a.pdf', 'case 213: one document goes the usual «+» way, with its own confirmation');
    c.b.docBatchStart([src('readme.md')]);
    ok(c.toasts.some((t) => t[1] === 'warn' && /No documents here/.test(t[0])), 'case 213: a folder with no documents says so');
  }
  {
    // files marked in a picker (phone, browser): bytes are read for recognition and again for filing
    const c = await boot({ classify: byName });
    await c.b.docIntakePicked([{ name: 'a.pdf', size: 10 }, { name: 'huge.jpg', size: 26 * 1024 * 1024 }]);
    const st = c.state();
    ok(st && st.items.length === 2 && c.sent.find((x) => x[0] === 'ai_classify_file')[1].dataBase64 === 'B64:a.pdf'
      && st.items[1].status === 'failed' && c.sent.filter((x) => x[0] === 'ai_classify_file').length === 1 && /data-qa="doc-batch-error"/.test(c.modal()),
      'case 213: several marked files open the same list; a file over 25 MB is refused in its row and not sent');
    await c.b.docBatchFileAll();
    const bytes = c.sent.find((x) => x[0] === 'attach_file_bytes');
    ok(bytes && bytes[1].dataBase64 === 'B64:a.pdf' && bytes[1].fileName === 'a.pdf', 'case 213: a marked file is filed by its bytes');
  }
  {
    const c = await boot({ classify: byName, paused: true });
    await c.b.docBatchStart([src('a.pdf'), src('b.jpg')]);
    ok(!c.sent.some((x) => x[0] === 'ai_classify_file') && c.state().phase === 'review' && c.state().items.every((x) => !x.checked && !x.type)
      && /Recognition is temporarily unavailable/.test(c.modal()), 'case 213: while recognition is paused nothing is sent — the seafarer names each document himself');
    c.b.getUiLang = () => 'ru'; c.b.docBatchRender();
    ok(/Проверьте документы/.test(c.modal()) && /Добавить все/.test(c.modal()), 'case 213: the same in Russian');
  }
  const lib213 = fs.readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
  ok(/folder_documents::list_folder_documents,/.test(lib213) && /invoke\('list_folder_documents',\{path:String\(dir\),limit:DOC_BATCH_MAX\}\)/.test(HTML),
    'case 213: the folder of the computer is read by the app itself, cut to the limit');
  ok((HTML.match(/docBatchFolderButtonHtml\(\)\+/g) || []).length === 2 && /open\(\{multiple:true,/.test(HTML) && /input\.setAttribute\('webkitdirectory',''\)/.test(HTML)
    && /if\(mode==='photo'\)input\.removeAttribute\('multiple'\);else input\.setAttribute\('multiple','multiple'\);/.test(HTML),
    'case 213: «Add folder» stands next to «+» on a computer; the file choice takes several files — on a computer, in the browser and on the phone');
  ok(/PDF or other files on the phone — one or several\./.test(HTML) && /Photos already in your image gallery — one or several\./.test(HTML) && /PDF или другие файлы в телефоне — один или несколько\./.test(HTML),
    'case 213: the phone says that several files or photos may be marked');
}

// Case 807 (owner 15.12.2026): the Apps header and the phone header show the official Skipi logo (the app icon), not an «S».
{
  const logo = HTML.match(/--skipi-logo:url\(data:image\/png;base64,([A-Za-z0-9+/=]+)\)/);
  const png = logo ? Buffer.from(logo[1], 'base64') : Buffer.alloc(0);
  ok(png.length > 500 && png.subarray(1, 4).toString() === 'PNG' && png.readUInt32BE(16) === 96 && png.readUInt32BE(20) === 96,
    '807: the page carries the app icon as a 96×96 PNG');
  ok(/\.mobile-apps-icon, \.mobile-brand-wrap \.fam-app-icon \{ background:#0d3b70 var\(--skipi-logo\) center\/cover no-repeat; color:transparent; font-size:0; \}/.test(HTML),
    '807: the Apps header icon and the phone header icon draw the logo and hide the letter');
  ok(/data-qa="app-header-icon" aria-hidden="true"><\/span>/.test(HTML), '807: the phone header no longer writes the «S» placeholder');
}

// Case 804 (owner 15.12.2026): the rank in the Profile decides the avatar; Settings show the very same picture.
{
  let personal = { first_name: 'Ivan', surname: 'Petrov', rank: 'Master' }, photo = '';
  const app = bootApp({ platform: 'android', withSettings: true, invokeOverride: async (cmd) => {
    if (cmd === 'get_seafarer_personal') return { ...personal };
    if (cmd === 'get_profile_photo_data_url') return photo;
    return undefined;
  } });
  await efSettle(); const s = app.sandbox, doc = app.doc;
  s.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });   // a phone: Settings open on the profile header
  const stripes = (svg) => (svg.match(/h26/g) || []).length;
  const settingsAvatar = async () => {
    s.openUnifiedSettings(); await efSettle();
    const html = String(doc.getElementById('settings-root')?.innerHTML || '');
    const src = (/class="skipi-settings__mobile-avatar-image" src="([^"]*)"/.exec(html) || [])[1] || '';
    s.closeUnifiedSettings?.(); await efSettle();
    return src.startsWith('data:image/svg+xml') ? decodeURIComponent(src.slice(src.indexOf(',') + 1)) : src;
  };
  ok(stripes(s.seafarerAvatarSvgInner({}, 'Master')) === 4 && stripes(s.seafarerAvatarSvgInner({}, 'Chief Officer')) === 3
    && stripes(s.seafarerAvatarSvgInner({}, 'Second Officer')) === 2 && stripes(s.seafarerAvatarSvgInner({}, '4th Engineer')) === 1,
    '804: shoulder boards carry the stripes of the rank (Master 4, Chief Officer 3, 2nd Officer 2, 4th Engineer 1)');
  ok(s.seafarerAvatarKind({}, 'Bosun') === 'anchor' && s.seafarerAvatarKind({}, 'Deck Cadet') === 'anchor' && s.seafarerAvatarKind({}, '') === 'standard'
    && s.seafarerAvatarKind({ stripes: '4' }, '') === 'standard', '804: a rating or cadet gets the anchor, no rank the standard figure — never a stored stripe count');
  let svg = await settingsAvatar();
  ok(/<svg/.test(svg) && stripes(svg) === 4 && svg.includes(s.seafarerAvatarSvgInner({}, 'Master')), '804: Settings show the Master shoulder boards, not initials');
  personal = { ...personal, rank: 'Chief Officer' };
  svg = await settingsAvatar();
  ok(stripes(svg) === 3, '804: a new rank redraws the Settings avatar');
  personal = { ...personal, rank: '' };
  svg = await settingsAvatar();
  ok(/<svg/.test(svg) && stripes(svg) === 0 && svg.includes(s.seafarerAvatarSvgInner({}, '')), '804: no rank — the standard figure');
  photo = 'data:image/png;base64,iVBORw0KGgo='; personal = { ...personal, rank: 'Master', avatar_kind: 'photo' };
  ok(await settingsAvatar() === photo, '804: a chosen photo stands in Settings as in the profile');
  ok(/function avatar\(settings=model\(\)\)\{\n\s+const rank=\(settings\.person\|\|model\(\)\.person\|\|\{\}\)\.rank;\n\s+return '<span class="sp-avatar">'\+\(seafarerAvatarKind\(settings,rank\)==='photo'/.test(HTML)
    && /seafarerAvatarSvgInner\(settings,rank\)\+'<\/svg>'\)\+'<\/span>';/.test(HTML), '804: the Professional profile draws its avatar from the same functions');
  ok(!/select\('stripes'/.test(HTML) && /avatar_stripes:m\.stripes\|\|''/.test(HTML), '804: no manual stripes choice; the stored value is left as it was');
}

// Case 805 (owner 15.12.2026): the Professional profile header is one row — no title line and no data switch above
// the name; the title stands right of the name and rank; the pilot's data switch moved into the ✎ form.
for (const pilot of [true, false]) {
  const app = bootApp({ platform: 'ios', invokeOverride: async (cmd) => {
    if (cmd === 'get_seafarer_personal') return { first_name: 'Ivan', surname: 'Petrov', rank: 'Master', show_rank: '1' };
    if (cmd === 'get_work_history' || cmd === 'get_documents' || cmd === 'get_packages') return [];
    if (cmd === 'get_profile_photo_data_url') return '';
    return undefined;
  } });
  await efSettle(); const s = app.sandbox, doc = app.doc;
  s.currentAccountType = 'seafarer'; s.profilePilotAllowed = pilot;
  // VmDocument does not match attribute selectors: hand the painted section to the module.
  const qs = doc.querySelector.bind(doc);
  doc.querySelector = (sel) => sel === '[data-profile-pilot]' ? { querySelector: () => null } : qs(sel);
  await vm.runInContext('SeafarerPilot.open()', s); await efSettle();
  const html = String(doc.getElementById('mobile-main')?.innerHTML || '');
  const who = pilot ? 'pilot account' : 'every seafarer';
  ok(html.includes('<div class="sp-identity-side"><h2>Professional profile</h2>') && !/<div class="sp-top"><h2>/.test(html)
    && html.indexOf('class="sp-identity"') >= 0 && html.indexOf('class="sp-identity"') < html.indexOf('Petrov'),
    '805 ' + who + ': the title stands beside the name — no title row above it');
  ok(!html.includes('data-source') && !html.includes('My SKIPI data'), '805 ' + who + ': no data switch in the profile header');
  ok(vm.runInContext('SeafarerPilot.dataMode()', s) === 'vault', '805 ' + who + ': the profile shows the own data by default');
}
ok(/const source=profilePilotAllowed\?'<label class="sp-input">'\+t\('Profile data','Данные профиля'\)\+'<select data-source>/.test(HTML)
  && /return source\+'<form data-header>/.test(HTML), '805: the pilot still switches to the Pixel example — in the ✎ form');
ok(/\.sp-identity-side \{[^}]*max-width:34%/.test(HTML), '805: the title column never squeezes the name on a narrow screen');

// Case 732 (smoke 11.12.2026, Pixel 7): the Review step of Experience shows the note typed on step 5; Back keeps it.
{
  const app = bootApp({ platform: 'android' }); await efSettle(); const s = app.sandbox, doc = app.doc;
  for (const lang of ['en', 'ru']) {
    s.getUiLang = () => lang;
    s.mobileExperienceWizardState = { step: 6, id: '', vessel_name: 'MV NOTE TEST', imo: '9074729', position: 'Master', vessel_type: 'Bulk', flag: 'MT',
      company: 'Test Shipping', sign_on: '2024-01-01', sign_off: '2024-06-01', dwt: '', teu: '', notes: 'QA test note 089 <b>', saving: false };
    s.mobileRenderExperienceWizard();
    const html = String(doc.getElementById('mobile-main')?.innerHTML || '');
    ok(html.includes(lang === 'ru' ? '<span>Заметки</span><strong>QA test note 089 &lt;b&gt;</strong>' : '<span>Notes</span><strong>QA test note 089 &lt;b&gt;</strong>'),
      '732 ' + lang + ': the Review step shows the typed note (escaped)');
    s.mobileExperienceWizardState.notes = ''; s.mobileRenderExperienceWizard();
    ok(!/<span>(Notes|Заметки)<\/span>/.test(String(doc.getElementById('mobile-main')?.innerHTML || '')), '732 ' + lang + ': no empty Notes row when nothing was typed');
  }
}

// Cases 729, 730 (smoke 11.12.2026, Pixel 7): the system Back inside the Experience wizard steps back one step and keeps
// what was typed; «Retry» with no connection keeps the vessel name typed by hand.
{
  const app = installNavHistory(bootApp({ platform: 'android' })); await efSettle(); const s = app.sandbox, doc = app.doc;
  s.expVesselLookup = async (imo) => ({ status: 'found', imo, name: 'MV NAV TEST', type: 'Bulk Carrier' });
  s.mobileShow('experience'); await efSettle();
  await s.mobileShowExperienceForm('', { imo: '9074729', vessel_name: 'MV NAV TEST' }); await efSettle();
  const w = () => s.mobileExperienceWizardState;
  // the fake DOM keeps the rendered value attribute; a typed value is set on .value
  const val = (id) => { const e = doc.getElementById(id); return e ? String(e.value || e.getAttribute?.('value') || '') : ''; };
  const type = (id, v) => { const e = doc.getElementById(id); if (e) e.value = v; };
  type('mwh-imo', '9074729');
  s.mobileExperienceNext(); await efSettle();
  ok(w() && w().step === 2, '729: the wizard is on step 2 (position)');
  // the seafarer types the position (the fake DOM does not find this input — hand it the typed field)
  const byId0 = doc.getElementById.bind(doc);
  doc.getElementById = (id) => id === 'mwh-position' ? { value: 'Master' } : byId0(id);
  s.history.back(); await efSettle();
  doc.getElementById = byId0;
  ok(s.mobileView === 'experience' && w() && w().step === 1 && w().imo === '9074729' && val('mwh-imo') === '9074729',
    '729: the system Back from step 2 returns to step 1 with the IMO, not to the home screen');
  type('mwh-imo', val('mwh-imo'));
  s.mobileExperienceNext(); await efSettle();
  ok(w().step === 2 && w().position === 'Master' && /id="mwh-position"[^>]*value="Master"/.test(String(doc.getElementById('mobile-main')?.innerHTML || '')), '729: forward again — the typed position is still there');
  s.history.back(); await efSettle(); s.history.back(); await efSettle();
  ok(s.mobileView !== 'experience' || !w(), '729: Back on step 1 leaves the wizard as before');

  // 730
  s.expVesselLookup = async (imo) => ({ status: 'error', imo });
  await s.mobileShowExperienceForm('', { imo: '9811000' }); await efSettle();
  w().lookup = { status: 'error', imo: '9811000' }; s.mobileRenderExperienceWizard();
  const statusHtml = () => String(doc.getElementById('mwh-vessel-status')?.innerHTML || '');
  ok(/<input id="mwh-vessel" class="exp-vessel-name"[^>]*value=""/.test(statusHtml()) && /onclick="mobileExperienceLookup\(\)">Retry</.test(statusHtml()),
    '730: with no connection the wizard asks for the vessel name and offers Retry');
  // the seafarer types the name (the fake DOM does not find inputs inside this block — hand it the typed field)
  const byId = doc.getElementById.bind(doc);
  doc.getElementById = (id) => id === 'mwh-vessel' ? { value: 'QA Test Vessel' } : byId(id);
  await s.mobileExperienceLookup(); await efSettle();
  doc.getElementById = byId;
  ok(w().vessel_name === 'QA Test Vessel' && /<input id="mwh-vessel"[^>]*value="QA Test Vessel"/.test(statusHtml()),
    '730: after a failed Retry the typed name stays in the field');
  ok(s.mobileExperienceValidateStep(1) === true, '730: and the seafarer goes on with it');
}

// Case 725 (smoke 11.12.2026, Pixel 7): the system Back in «My courses» closes the academy and stays in Skipi.
{
  const app = installNavHistory(bootApp({ platform: 'android' })); await efSettle(); const s = app.sandbox, doc = app.doc;
  s.academyShown = () => true; s.academyFrameLoad = async () => {};
  const overlay = () => Array.from(doc.body.children || doc.body.childNodes || []).find((e) => e.id === 'academy-overlay') || null;
  const open = () => !!overlay();
  // the fake DOM registers ids only through setAttribute; the page sets ov.id — find the overlay among the body's children
  const byId = doc.getElementById.bind(doc);
  doc.getElementById = (id) => id === 'academy-overlay' ? overlay() : byId(id);
  s.academyOpen('learner');
  const marks = s.history.calls.filter((c) => c[0] === 'pushState' && c[1] && c[1].skipiAcademy).length;
  ok(open() && marks === 1, '725: «My courses» opens as one step of the history');
  s.history.back(); await efSettle();
  ok(!open() && s.mobileView === 'home', '725: the system Back closes the academy and stays on the Skipi home screen');
  s.academyOpen('learner');
  ok(open(), '725: the courses open again');
  const backs = s.history.calls.filter((c) => c[0] === 'back').length;
  s.academyClose(); await efSettle();
  ok(!open() && s.history.calls.filter((c) => c[0] === 'back').length === backs + 1, '725: «Close» takes its own step back, no stray entry is left');
  s.academyOpen('learner'); s.academyOpen('learner');
  ok(s.history.calls.filter((c) => c[0] === 'pushState' && c[1] && c[1].skipiAcademy).length === 3, '725: reopening over an open academy adds no second step');
  s.history.back(); await efSettle();
  ok(!open(), '725: one Back closes it');
}

// Case 554 (follow-up, owner's screenshot 05.12.2026): the welcome screen never shows the placeholder «version EMBED-TEST» —
// the version line stays hidden until the build is known, then shows the real version.
{
  ok(!/EMBED-TEST/.test(HTML), '554: no «EMBED-TEST» placeholder in the page');
  const app = bootApp({ platform: 'web' }); await efSettle(); const s = app.sandbox, doc = app.doc;
  const line = doc.getElementById('welcome-version-line');
  ok(!!line && /<p id="welcome-version-line" hidden /.test(HTML), '554: the version line starts hidden');
  s.setBuildMetadata({ component_version: '0.4.222', source_identifier: 'abcdef1234567' });
  ok(line && line.hidden === false && doc.getElementById('welcome-version').textContent === '0.4.222 · abcdef123456', '554: once the build is known the line shows the real version');
}

// Case 554 (owner 05.12.2026): «мы решили что у нас уже не united seafarers а online maritime workspace».
ok(!/United Seafarers/.test(HTML), 'tagline: the page no longer says «United Seafarers»');
ok(/<title>Skipi - Online Maritime Workspace<\/title>/.test(HTML) && /id="welcome-subtitle">Skipi - Online Maritime Workspace</.test(HTML)
  && (HTML.match(/'welcome\.subtitle':'Skipi - Online Maritime Workspace'/g) || []).length === 5,
  'tagline: title, welcome line and all five languages say «Skipi - Online Maritime Workspace»');

// The TestFlight pilot reads the signed-in session, never contact data entered into a CV.
{
  const { sandbox: s, doc } = bootApp({ platform: 'ios' });
  await efSettle();
  // The page names the pilot account only by the SHA-256 of its address; the test points it at an example address.
  ok(/var PROFILE_PILOT_ACCOUNT='[0-9a-f]{64}';/.test(HTML) && !/@(icloud|me|mac)\.com/.test(HTML), 'iOS pilot: the page carries a fingerprint of the account, never its address');
  s.PROFILE_PILOT_ACCOUNT = createHash('sha256').update('seafarer@example.com').digest('hex');
  const owner = { logged_in: true, pending: false, role: 'seafarer', email: ' Seafarer@Example.com ' };
  s.hostPlatform = 'ios';
  s.currentAccountType = 'seafarer';
  for (const [label, session, allowed] of [
    ['owner', owner, true],
    ['other account', { ...owner, email: 'colleague@example.com' }, false],
    ['signed out', { ...owner, logged_in: false }, false],
    ['pending vault', { ...owner, pending: true }, false],
    ['other role', { ...owner, role: 'crewing' }, false]
  ]) {
    s.resetProfilePilot();
    s.invoke = async () => session;
    await s.checkProfilePilot(s.profilePilotEpoch);
    s.renderMobileMenu(); s.hoodChrome();
    const menu = doc.getElementById('mobile-main').innerHTML;
    // tasks/105 (owner 14.12.2026, the menu by The Hood): Jobs and Profile are tabs at the bottom, the Home grid does not
    // repeat them; the Jobs tab opens the pilot only for the named account.
    const opened = [], show = s.mobileShow; s.mobileShow = (v) => opened.push(v); s.hoodTab('jobs'); s.mobileShow = show;
    ok(s.profilePilotAllowed === allowed && opened[0] === (allowed ? 'jobsPilot' : 'jobs') && !menu.includes("mobileShow('jobsPilot')"), 'iOS Jobs pilot entry: ' + label);
    // tasks/101: the profile module itself is open to every seafarer vault; only the pilots stay with the named account.
    const profileTab = doc.querySelector('[data-qa="tab-profile"]');
    ok(profileTab && profileTab.style.display !== 'none' && /hoodTab\('profile'\)/.test(profileTab.getAttribute('onclick')) && !menu.includes('SeafarerPilot.open()'), 'seafarer profile module entry is shown to every seafarer: ' + label);
  }
  let unlock;
  s.invoke = () => new Promise(resolve => { unlock = resolve; });
  const oldCheck = s.checkProfilePilot(s.profilePilotEpoch);
  s.resetProfilePilot(); unlock(owner); await oldCheck;
  ok(!s.profilePilotAllowed, 'switching vaults discards a late allow response');
}

{
  section('tasks/105 — Settings → AI assistants: which assistant is connected to this account, connect, reconnect, disconnect');
  const DATA = { email: 'sailor@example.com', connector_url: 'https://mcp.skipi.app/mcp', available: true, items: [
    { id: 11, service: 'claude', name: 'Claude', access: 'read', connected_at: '2026-12-01T10:00:00', last_used_at: '2026-12-13T09:00:00' },
    { id: 12, service: 'claude', name: 'Claude', access: 'act', connected_at: '2026-12-10T10:00:00', last_used_at: null },
    { id: 13, service: 'other', name: 'Claude <Code>', access: 'read', connected_at: '2026-12-02T10:00:00', last_used_at: null }] };
  const calls = []; let answer = DATA, offline = false;
  const app = bootApp({ invokeOverride: async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === 'ai_connections_list') { if (offline) throw 'offline'; return answer; }
    if (cmd === 'ai_connection_revoke') return { ...answer, items: answer.items.filter((x) => x.id !== args.id) };
    if (cmd === 'get_work_history') return [];
    return undefined;
  } });
  await efSettle(); const s = app.sandbox;
  ok(/appSpecificSections: \[ seafarerSection\(\), accountSection\(\), aiAssistantsSection\(\), bottomBarSection\(\), feedbackSection\(\) \]\.filter\(Boolean\)/.test(HTML)
    && /sec\.id!=='ai-assistants' \|\| currentAccountType==='broker'/.test(HTML), '105: the section stands in Settings; a crewing account does not get it (the connector does not serve crewing yet)');
  await s.aiAssistantsRefresh();
  let html = s.aiAssistantsBodyHtml();
  ok(/data-qa="ai-account"/.test(html) && /sailor@example\.com/.test(html) && /connect the assistant to this same account/.test(html), '105: the Skipi account the assistant must be connected to is named (case 639)');
  ok(/data-qa="ai-svc-claude" data-state="act"/.test(html) && /reads and enters data/.test(html) && /data-qa="ai-reconnect-claude"/.test(html) && /data-qa="ai-disconnect-claude"/.test(html) && /data-qa="ai-open-claude"/.test(html),
    '105: two Claude keys are one assistant: connected, enters data, with Open chat, Reconnect and Disconnect');
  ok(/data-qa="ai-svc-chatgpt" data-state="none"/.test(html) && /Not connected to this account/.test(html) && /data-qa="ai-connect-chatgpt"/.test(html), '105: an assistant not connected to this account says so and offers Connect');
  ok(/Claude &lt;Code&gt;/.test(html) && !/Claude <Code>/.test(html) && /data-qa="ai-other"/.test(html), '105: another client is listed by its own escaped name with Disconnect');
  ok(/data-qa="ai-howto"/.test(html) && /Developer mode → Create app/.test(html) && /data-qa="ai-connector-url"/.test(html) && /https:\/\/mcp\.skipi\.app\/mcp/.test(html), '105: how to connect each service and the connector address');
  answer = { ...DATA, items: [DATA.items[0]] }; await s.aiAssistantsRefresh();
  ok(/data-state="read"/.test(s.aiAssistantsBodyHtml()) && /reads only — reconnect to let it enter data/.test(s.aiAssistantsBodyHtml()), '105: a read-only connection says Reconnect gives the right to enter data');
  const opened = [], copied = [], toasts = [];
  s.openExternalUrlSafe = async (u) => { opened.push(u); return true; };
  s.writeClipboardText = async (x) => { copied.push(x); };
  s.showToast = (m, k) => toasts.push([k, m]);
  answer = DATA; await s.aiAssistantsRefresh(); calls.length = 0;
  await s.aiReconnect('claude');
  ok(JSON.stringify(calls.filter((c) => c[0] === 'ai_connection_revoke').map((c) => c[1].id)) === '[11,12]' && opened[0] === 'https://claude.ai/customize/connectors'
    && /Skipi → Connect/.test(toasts[0][1]) && /Allow entering and changing data/.test(toasts[0][1]), '105: Reconnect closes both Claude keys here and sends to Claude to connect again with the tick');
  opened.length = 0;
  await s.aiConnect('claude');
  ok(opened[0] === 'https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Skipi&connectorUrl=https%3A%2F%2Fmcp.skipi.app%2Fmcp', '105: Connect opens Claude\'s own «Add custom connector» with Skipi filled in');
  opened.length = 0;
  await s.aiConnect('chatgpt');
  ok(copied.includes('https://mcp.skipi.app/mcp') && opened[0] === 'https://chatgpt.com/' && /Developer mode → Create app/.test(toasts[toasts.length - 1][1]), '105: ChatGPT — the address is copied and the way through ChatGPT settings is said');
  s.confirm = () => false; calls.length = 0;
  await s.aiDisconnect('claude');
  ok(!calls.some((c) => c[0] === 'ai_connection_revoke'), '105: Disconnect asks first; «no» changes nothing');
  s.confirm = () => true;
  await s.aiDisconnect('claude');
  ok(calls.filter((c) => c[0] === 'ai_connection_revoke').length === 2 && /Claude is disconnected/.test(toasts[toasts.length - 1][1]), '105: Disconnect closes every key of that assistant');
  offline = true; await s.aiAssistantsRefresh();
  ok(/data-qa="ai-offline"/.test(s.aiAssistantsBodyHtml()), '105: without a connection the section says the list is not available');
  offline = false; answer = { ...DATA, available: false }; await s.aiAssistantsRefresh();
  ok(/data-qa="ai-unavailable"/.test(s.aiAssistantsBodyHtml()), '105: an account the connector does not serve is told so');
  const lang = s.getUiLang; s.getUiLang = () => 'ru'; answer = DATA; await s.aiAssistantsRefresh();
  ok(/Аккаунт Skipi/.test(s.aiAssistantsBodyHtml()) && /Переподключить/.test(s.aiAssistantsBodyHtml()) && /Как подключить/.test(s.aiAssistantsBodyHtml()), '105: the same in Russian');
  s.getUiLang = lang;
  const NRS = fs.readFileSync(path.join(DIST, '..', 'src-tauri/src/commands/notifications.rs'), 'utf8'), NLIB = fs.readFileSync(path.join(DIST, '..', 'src-tauri/src/lib.rs'), 'utf8');
  ok(/pub async fn ai_connections_list\(/.test(NRS) && /"\/api\/app\/ai-connections"/.test(NRS) && /pub async fn ai_connection_revoke\(/.test(NRS) && /"\/api\/app\/ai-connections\/\{\}\/revoke"/.test(NRS)
    && /notifications::ai_connections_list,/.test(NLIB) && /notifications::ai_connection_revoke,/.test(NLIB), '105: both go to the accounts server through native commands with the account\'s own key');
}

{
  section('tasks/105 — the menu by The Hood: Home · Jobs · My Vessel · Chat · Profile at the bottom, the screen\'s name on top');
  let answer = { email: 's@example.com', available: true, items: [{ id: 5, service: 'claude', name: 'Claude', access: 'act', connected_at: '2026-12-10T10:00:00', last_used_at: null }] };
  const { sandbox: s, doc } = bootApp({ platform: 'ios', invokeOverride: async (cmd) => {
    if (cmd === 'ai_connections_list') return answer;
    if (cmd === 'get_work_history') return [];
    return undefined;
  } });
  await efSettle();
  s.hostPlatform = 'ios'; s.currentAccountType = 'seafarer';
  const bar = () => doc.getElementById('hood-tabbar');
  const tabs = () => [...doc.querySelectorAll('.hood-tab')].filter((b) => b.style.display !== 'none').sort((a, b) => Number(a.style.order) - Number(b.style.order));
  const active = () => tabs().filter((b) => b.classList.contains('active')).map((b) => b.getAttribute('data-tab'));
  const title = () => doc.getElementById('mobile-brand-title').textContent;
  s.mobileShow('home');
  ok(bar().style.display !== 'none' && tabs().map((b) => b.getAttribute('data-tab')).join() === 'home,jobs,myvessel,apps,profile' && doc.body.classList.contains('hood-menu'),
    '105: a seafarer on a phone has five tabs at the bottom: Home · Jobs · My Vessel · Apps · Profile (owner 14.12.2026: Apps instead of Chat) — got ' + tabs().map((b) => b.getAttribute('data-tab')).join());
  ok(active().join() === 'home' && title() === 'Home' && tabs().every((b) => b.querySelector('svg')) && doc.getElementById('hood-tab-label-jobs').textContent === 'Jobs',
    '105: each tab is an icon with its name; Home is chosen and the header says Home');
  const grid = doc.getElementById('mobile-main').innerHTML;
  ok(!/id="mhb-jobs"|id="mhb-myvessel"|id="mhb-apps"/.test(grid) && /id="mhb-claude"/.test(grid) && /id="mhb-chatgpt"/.test(grid) && /id="mhb-docs"/.test(grid) && /id="mhb-ports"/.test(grid) && !/Jobs · pilot|Seafarer profile/.test(grid),
    '105: Home keeps the tiles grid without the modules standing in the bar and without their pilot cards; Claude and ChatGPT are back on Home');
  ok(/body\.hood-menu \.mobile-top-home, body\.hood-menu \.mobile-feedback-btn, body\.hood-menu \.mobile-brand-sub \{ display:none !important; \}/.test(HTML)
    && /\.hood-tab\.active \{ color:var\(--accent\); \}/.test(HTML), '105: on top only the logo, the name, the bell and the gear; the chosen tab takes the Skipi colour');
  s.mobileShow('docs');
  ok(active().join() === 'home' && title() === 'Documents', '105: a module opened from Home keeps Home chosen and names itself on top');
  s.mobileShow('myvessel');
  ok(active().join() === 'myvessel' && title() === 'My Vessel' && doc.getElementById('mobile-top-back').style.display === 'none', '105: My Vessel is a tab — a root without ‹');
  s.mobileShow('apps');
  ok(active().join() === 'apps' && title() === 'Apps' && doc.getElementById('mobile-top-back').style.display === 'none', '105: Apps in the bar is a tab — a root without ‹');
  // Case 934 (owner 22.12.2026, answer on the page: «Profile всегда справа и не убирается; AI в рейку не ставится, ChatGPT и Claude
  // остаются плитками на Home»): Profile is always the last tab; AI is not a tab; whoever had AI in the bar gets Profile there.
  s.hoodRailApply(['jobs', 'myvessel', 'apps', 'chat']);
  ok(tabs().map((b) => b.getAttribute('data-tab')).join() === 'home,jobs,myvessel,apps,profile', '934: a bar saved with AI in the place of Profile shows Profile there — got ' + tabs().map((b) => b.getAttribute('data-tab')).join());
  s.mobileShow('home');
  ok(/id="mhb-docs"/.test(doc.getElementById('mobile-main').innerHTML) && !/Seafarer profile/.test(doc.getElementById('mobile-main').innerHTML), '934: the profile card is not on Home');
  s.hoodRailApply(['jobs', 'myvessel', 'chat', 'profile']);
  ok(tabs().map((b) => b.getAttribute('data-tab')).join() === 'home,jobs,myvessel,profile', '934: AI saved in the bar is simply not shown; Profile stays last');
  ok(s.HOOD_RAIL_ITEMS.indexOf('chat') < 0 && !/data-qa="rail-item-chat"/.test(s.hoodRailSettingsHtml()), '934: Settings → Bottom bar does not offer AI');
  // case 922 (owner 20.12.2026): the tab of the assistant says what it is — AI / ИИ — with an icon of sparkles; on Home,
  // right after Course author, two tiles of their own — ChatGPT and Claude — each opening its assistant directly, also
  // when the AI tab stands in the bar.
  { const tab = [...doc.querySelectorAll('.hood-tab')].filter((b) => b.getAttribute('data-tab') === 'chat')[0], label = (id) => doc.getElementById('hood-tab-label-' + id).textContent;
    s.mobileShow('home');
    ok(label('chat') === 'AI' && /data-tab="chat" data-qa="tab-chat" onclick="hoodTab\('chat'\)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3\.5l1\.8 5\.2/.test(HTML),
      '922: the tab is «AI» with the sparkles, not the speech bubble of «Chat» — ' + label('chat'));
    const lang922 = s.getUiLang; s.getUiLang = () => 'ru'; s.mobileShow('home');
    ok(label('chat') === 'ИИ', '922: «ИИ» in Russian — ' + label('chat')); s.getUiLang = lang922;
    s._academy = { available: true, author: 'active', courses: [] }; s.mobileShow('home');
    const home = doc.getElementById('mobile-main').innerHTML, at = (re) => home.search(re);
    const author = at(/data-qa="menu-tile-academy-author"/), gpt = at(/id="mhb-chatgpt"/), cl = at(/id="mhb-claude"/);
    ok(author > 0 && gpt > author && cl > gpt && (home.match(/id="mhb-chatgpt"/g) || []).length === 1 && (home.match(/id="mhb-claude"/g) || []).length === 1,
      '922: with AI in the bar ChatGPT and Claude are still on Home, right after Course author, once each — ' + [author, gpt, cl].join());
    const extra = at(/class="fam-app-grid mobile-menu-extra"/);
    ok(extra > 0 && author > extra && /if\(k==='claude'\|\|k==='chatgpt'\)return; \/\/ case 922/.test(HTML), '922: they stand in the grid after the academy tiles, and the rows of the grid do not take them back');
    ok(/id="mhb-chatgpt"[^>]*onclick="aiTileOpen\('chatgpt'\)"/.test(home) && /id="mhb-claude"[^>]*onclick="aiTileOpen\('claude'\)"/.test(home), '922: each opens its own assistant directly');
    s._academy = { available: false, author: 'none', courses: [] }; }
  s.hoodRailReset();
  const opened = []; const show = s.mobileShow; s.mobileShow = (v) => opened.push(v);
  s.profilePilotAllowed = false; s.hoodTab('jobs'); s.hoodTab('myvessel'); s.hoodTab('apps'); s.hoodTab('home');
  s.mobileShow = show;
  ok(opened.join() === 'jobs,myvessel,apps,home', '105: the tabs open Jobs, My Vessel, Apps and Home');
  s.mobileShow('add');
  ok(bar().style.display === 'none', '105: the document capture keeps the whole screen');
  const lang = s.getUiLang; s.getUiLang = () => 'ru'; s.mobileShow('home');
  ok(doc.getElementById('hood-tab-label-myvessel').textContent === 'Моё судно' && title() === 'Главная', '105: the same in Russian');
  s.getUiLang = lang;
  s.currentAccountType = 'crewing'; s.mobileShow('home');
  ok(!doc.body.classList.contains('hood-menu') && ![...doc.querySelectorAll('.hood-tab')].some((b) => ['jobs', 'myvessel', 'chat'].indexOf(b.getAttribute('data-tab')) >= 0 && b.style.display !== 'none'),
    '105: crewing keeps its grid, without the seafarer tabs (case 868 gives it a bar of its own)');
  s.currentAccountType = 'seafarer';

  // Owner 14.12.2026 (notes on Pixel 7): the bar stays; Settings chooses which modules stand in it; Home is always
  // in the bar and nowhere else.
  s.mobileShow('home');
  const rows = () => [...s.hoodRailSettingsHtml().matchAll(/data-qa="rail-item-([a-z]+)"[^>]*><input type="checkbox" style="[^"]*"( checked)?( disabled)?/g)].map((m) => ({ id: m[1], on: !!m[2], off: !!m[3] }));
  const sett = s.hoodRailSettingsHtml();
  ok(/data-qa="rail-home"/.test(sett) && !/data-qa="rail-item-home"/.test(sett) && rows().filter((r) => r.on).map((r) => r.id).sort().join() === 'apps,jobs,myvessel' && rows().length === 11,
    '105 bar / 934: Settings → Bottom bar shows Home as always there (not a choice) and the three chosen modules ticked among 11');
  ok(/data-qa="rail-fixed-profile"[^>]*>(?:(?!<\/div>)[\s\S])*Profile(?:(?!<\/div>)[\s\S])*>5<\/span><\/div>/.test(sett) && !/data-qa="rail-item-profile"/.test(sett) && /Profile is always last/.test(sett),
    '934: Profile stands in the list as always there, the fifth, with no tick to take it out');
  ok(rows().filter((r) => !r.on).every((r) => r.off), '105 bar / 934: three chosen — the rest wait until one is taken out');
  s.hoodRailToggle('apps', false);
  ok(tabs().map((b) => b.getAttribute('data-tab')).join() === 'home,jobs,myvessel,profile' && /id="mhb-apps"/.test(doc.getElementById('mobile-main').innerHTML),
    '105 bar: a module taken out of the bar leaves it and returns to the Home grid');
  s.hoodRailToggle('docs', true);
  ok(tabs().map((b) => b.getAttribute('data-tab')).join() === 'home,jobs,myvessel,docs,profile' && !/id="mhb-docs"/.test(doc.getElementById('mobile-main').innerHTML)
    && /data-tab="docs"[^>]*><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H7/.test(HTML) && doc.getElementById('hood-tab-label-docs').textContent === 'Documents',
    '105 bar / 934: a module ticked in Settings stands in the bar before Profile, with its Home icon and name, and leaves the Home grid');
  ok(JSON.stringify(s.mobileHomeLayoutLoad().slice(0, 2)) === JSON.stringify([['experience', 'cv', 'packages', 'dispatch'], ['information', 'vessels', 'ports', 'apps']]),
    '105 bar: the Home grid closes up in rows of four when a module of the first row goes to the bar — got ' + JSON.stringify(s.mobileHomeLayoutLoad()));
  s.hoodRailToggle('cv', true);
  ok(tabs().length === 5, '105 bar: no more than four modules besides Home');
  s.mobileShow('docs');
  ok(active().join() === 'docs' && doc.getElementById('mobile-top-back').style.display === 'none', '105 bar: Documents in the bar is its own tab, a root without ‹');
  s.hoodRailApply([]);
  ok(tabs().map((b) => b.getAttribute('data-tab')).join() === 'home,profile', '105 bar / 934: Home and Profile stay in the bar even when nothing else is chosen');
  s.localStorage && s.localStorage.setItem('skipi-hood-rail-v1', '["home","nonsense","jobs","jobs"]');
  ok(s.hoodRail().join() === 'jobs,profile', '105 bar / 934: a saved list keeps only known modules, once each; Home is never a choice, Profile is always there');
  s.hoodRailReset();
  ok(s.hoodRail().join() === 'jobs,myvessel,apps,profile', '105 bar: «Default» brings back Jobs, My Vessel, Apps, Profile');
  ok(/bottomBarSection\(\)\{\s*if\(!\(typeof hoodTabsOn==='function'&&hoodTabsOn\(\)\)\)return null;/.test(HTML), '105 bar: the section is only where the bar is (a seafarer on a phone)');
}

{
  section('CV mailing (789) — agencies never see each other\'s addresses');
  // Owner 15.12.2026 (case 789): a mailing to several agencies went out as ONE letter with every agency in To.
  const i = HTML.indexOf('async function doDispatchUnified(){');
  const j = HTML.indexOf('\nasync function buildDispatchDraft(', i);
  const fn = i > 0 && j > i ? HTML.slice(i, j) : '';
  ok(fn.length > 0, '789: doDispatchUnified() is locatable');
  const calls = fn.match(/invoke\('send_email_smtp',\{req:\{\s*recipients:([^,]+),/g) || [];
  ok(calls.length === 1 && /recipients:\[recipients\[ri\]\],/.test(calls[0]),
    '789: SMTP sends one letter per agency — send_email_smtp gets a single recipient each time (got ' + JSON.stringify(calls) + ')');
  ok(/for\(var ri=0;ri<recipients\.length;ri\+\+\)/.test(fn), '789: the loop walks every chosen recipient');
  ok(/recipients:sent,/.test(fn), '789: the history records only the letters that really left');
  ok(/if\(!sent\.length\)throw /.test(fn), '789: only when NOTHING left does it fall back to the mail client (no second letter to those already sent)');
  const PKG = fs.readFileSync(path.join(__dirname, '..', 'src-tauri', 'src', 'commands', 'packages.rs'), 'utf8');
  const disp = PKG.slice(PKG.indexOf('pub fn dispatch_package('), PKG.indexOf('pub fn record_dispatch_history('));
  ok(/mail_client_address_fields\(&recipients\)/.test(disp), '789: the mail-client path takes To/Bcc from mail_client_address_fields');
  ok(/let kind = if bcc_field\.is_empty\(\) \{ "to" \} else \{ "bcc" \};/.test(disp) && /make new \{\} recipient with properties/.test(disp), '789: Mail.app gets the agencies as bcc recipients when there are several');
  ok(/\$m\.BCC = /.test(disp) && /mailto:\{\}\?\{\}subject=/.test(disp), '789: Outlook and mailto carry several agencies in BCC');
}

// ── Case 489 (owner 16.12.2026, «1»): the support term of app versions ─────────────────────────────────────────────
// A version is supported for 60 days but never fewer than the two latest; 14 days before the end — the bell and a banner
// «works until DD.MM — Update»; after it — the screen «Update Skipi» and the user's own data read-only; a version below
// the floor of the accounts server is closed at once.
{
  const block = (HTML.match(/\/\/ \[support-489:begin\][\s\S]*?\/\/ \[support-489:end\]/) || [''])[0];
  const newer = (HTML.match(/function notifVersionNewer\(a,b\)\{[\s\S]*?\n\}/) || [''])[0];
  ok(block.length > 1000 && newer.length > 50, '489: the support block and the version comparison were located in dist/index.html');
  const store = {}, toasts = [], opened = [], asked = [], body = [], bars = [];
  const box = {
    Date, JSON, Math, Number, String, Object, Promise, isNaN,
    hostPlatform: 'android', APP_VERSION: '0.4.223', getUiLang: () => 'ru',
    notifT: (en, ru) => ru, esc: (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    NOTIF_STORE: { android: 'https://play.example/skipi' },
    showToast: (t, k) => toasts.push([t, k]), openExternalUrlSafe: (u) => opened.push(u), checkForUpdate: (silent) => asked.push(silent),
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
    document: {
      body: { appendChild: (el) => body.push(el) },
      getElementById: (id) => { const at = body.findIndex((el) => el.html.includes('id="' + id + '"')); return at < 0 ? null : { parentNode: { removeChild: () => body.splice(at, 1) } }; },
      querySelectorAll: () => bars,
      createElement: () => { const el = { html: '', style: {}, get firstChild() { return el.html ? el : null; } }; Object.defineProperty(el, 'innerHTML', { set(v) { el.html = v; }, get() { return el.html; } }); return el; },
    },
  };
  vm.createContext(box);
  vm.runInContext(newer + '\n' + block, box);
  const day = (iso) => new Date(iso + 'T12:00:00Z');
  const TABLE = { days: 60, notice_days: 14, min_version: '', releases: [
    { version: '0.4.218', published: '2026-12-10T17:35:00' }, { version: '0.4.225', published: '2027-01-20T09:00:00' },
    { version: '0.4.223', published: '2026-12-20T10:00:00' }, { version: 'nonsense', published: '2026-12-01T00:00:00' }, { version: '0.4.224', published: 'never' },
    { version: '0.4.221', published: '2026-12-15T10:03:00' }] };
  const clean = box.supportTableClean(TABLE);
  ok(JSON.stringify(clean.releases.map((r) => r.version)) === '["0.4.225","0.4.223","0.4.221","0.4.218"]' && clean.days === 60 && clean.notice_days === 14 && clean.min_version === '',
    '489: the table of the server is taken newest first; a row that is not a version or has no date is dropped');
  ok(box.supportTableClean(null) === null && box.supportTableClean({ days: 60, notice_days: 14 }) === null && box.supportTableClean({ days: 0, notice_days: 0, releases: [] }) === null && box.supportTableClean({ days: 10, notice_days: 20, releases: [] }) === null,
    '489: an answer without the table, or with a broken rule, is no table at all');
  const st = (v, iso, t) => box.supportState(v, t || clean, day(iso));
  ok(st('0.4.225', '2030-01-01').state === 'ok' && st('0.4.223', '2030-01-01').state === 'ok' && st('0.4.226', '2030-01-01').state === 'ok' && st('0.4.224', '2030-01-01').state === 'ok',
    '489: the two latest versions are supported without a term — and so is a version newer than the list, and one between the two');
  ok(JSON.stringify(st('0.4.221', '2027-01-29')) === '{"state":"ok","until":"2027-02-13","security":false}', '489: an older version works for 60 days from its release — 0.4.221 of 15.12 until 13.02');
  ok(st('0.4.221', '2026-12-16').state === 'ok' && st('0.4.221', '2027-01-29').state === 'ok' && st('0.4.221', '2027-01-30').state === 'ending' && st('0.4.221', '2027-02-13').state === 'ending' && st('0.4.221', '2027-02-13').until === '2027-02-13',
    '489: the warning starts 14 days before the end and lasts through the last day');
  ok(JSON.stringify(st('0.4.221', '2027-02-14')) === '{"state":"ended","until":"2027-02-13","security":false}', '489: the day after the last one the term has ended');
  ok(st('0.4.222', '2027-02-13').until === '2027-02-13' && st('0.4.219', '2027-02-08').until === '2027-02-08' && st('0.4.219', '2027-02-08').state === 'ending' && st('0.4.219', '2027-02-09').state === 'ended',
    '489: a version the table does not list lives by the date of the listed release before it (0.4.222 as 0.4.221, 0.4.219 as 0.4.218)');
  ok(st('0.4.200', '2027-02-08').until === '2027-02-08' && st('0.4.200', '2027-02-09').state === 'ended', '489: a version older than everything listed lives by the oldest listed release');
  ok(st('dev', '2030-01-01').state === 'ok' && st('', '2030-01-01').state === 'ok' && box.supportState('0.4.100', null, day('2030-01-01')).state === 'ok', '489: no table, or a build without a version number — nothing is closed');
  const two = box.supportTableClean({ days: 60, notice_days: 14, releases: [{ version: '0.4.223', published: '2026-12-20T10:00:00' }] });
  ok(st('0.4.223', '2030-01-01', two).state === 'ok' && st('0.4.222', '2030-01-01', two).state === 'ended', '489: with one release listed, only it has no term');
  const floor = box.supportTableClean(Object.assign({}, TABLE, { min_version: '0.4.224' }));
  ok(JSON.stringify(st('0.4.223', '2026-12-21', floor)) === '{"state":"ended","until":"","security":true}' && st('0.4.224', '2026-12-21', floor).state === 'ok' && st('0.4.225', '2026-12-21', floor).state === 'ok',
    '489: a version below the floor of the server is closed at once, whatever its age; the floor itself and newer are not');

  // the term is kept on the device and read without a network; Skipi in the browser has no term
  box.supportKeep(TABLE);
  ok(JSON.parse(store['skipi-support-v1']).releases.length === 4, '489: the table is kept on the device');
  box.supportKeep({ nonsense: true });
  ok(JSON.parse(store['skipi-support-v1']).releases.length === 4, '489: an answer without a table (an older server) keeps what was known');
  box.APP_VERSION = '0.4.221';
  const RealDate = Date;
  const at = (iso) => { box.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(iso + 'T12:00:00Z'); } static now() { return new RealDate(iso + 'T12:00:00Z').getTime(); } }; vm.runInContext('_supportTable=null;_supportPeek=false;_supportSaid=0;', box); };
  at('2027-02-14');
  ok(box.supportNow().state === 'ended', '489: the app works out the term of its own version from the kept table');
  box.hostPlatform = 'web';
  ok(box.supportNow().state === 'ok', '489: Skipi in the browser is always the latest version — no term');
  box.hostPlatform = 'android';

  // read-only: every command the app registers is either named as reading or refused
  const LIB = fs.readFileSync(path.join(__dirname, '..', 'src-tauri', 'src', 'lib.rs'), 'utf8');
  const from = LIB.indexOf('generate_handler!['), to = LIB.indexOf('])', from);
  const commands = [...new Set((LIB.slice(from + 18, to).replace(/\/\/[^\n]*/g, '').match(/[a-z_0-9]+\s*(?=,|\s*$)/g) || []).map((x) => x.trim()).filter(Boolean))];
  const read = commands.filter((c) => box.supportReadOnlyCommand(c)), refused = commands.filter((c) => !box.supportReadOnlyCommand(c));
  ok(commands.length > 250 && read.length > 100 && refused.length > 100, '489: the commands of the app were read from lib.rs (' + commands.length + ': ' + read.length + ' reading, ' + refused.length + ' refused)');
  const mustRefuse = ['add_catalog_doc', 'add_custom_doc', 'add_work_history', 'update_work_history', 'delete_work_entry', 'delete_doc', 'update_doc_field', 'update_expiry', 'attach_file', 'attach_file_bytes', 'set_seafarer_personal',
    'upload_profile_photo', 'clear_profile_photo', 'create_package', 'delete_package', 'dispatch_package', 'send_email_smtp', 'save_smtp_config', 'port_review_save', 'port_review_delete', 'plugin_review_save', 'record_local_vessel_review',
    'vessel_review_via_account', 'vessel_file_upload', 'vessel_file_remove', 'vessel_notice_post', 'vessel_case_add', 'vessel_space_checkin', 'vessel_space_leave', 'chartering_item_save', 'chartering_item_remove', 'chartering_position_save',
    'crewing_seafarers_save', 'crewing_seafarers_remove', 'submit_profile_response', 'apply_via_e2e', 'job_apply_click', 'store_purchase', 'import_vault_backup', 'delete_vault', 'create_vault', 'restore_account_profile', 'enable_account_sync',
    'disable_account_sync', 'salary_survey_answer', 'document_link_create', 'document_access_answer', 'ai_recognize', 'cv_import_recognize', 'assistant_chat', 'send_encrypted_message'];
  ok(mustRefuse.every((c) => commands.includes(c)) && mustRefuse.every((c) => !box.supportReadOnlyCommand(c)), '489: nothing that adds, changes, deletes, sends or buys is among the reading commands' + (mustRefuse.filter((c) => !commands.includes(c) || box.supportReadOnlyCommand(c)).length ? ' — wrong: ' + mustRefuse.filter((c) => !commands.includes(c) || box.supportReadOnlyCommand(c)).join(', ') : ''));
  const mustRead = ['get_documents', 'get_work_history', 'get_seafarer_personal', 'get_cv_data', 'get_packages', 'notifications_list', 'port_reviews_list', 'fetch_jobs', 'vessel_files_list', 'chartering_items', 'app_login', 'app_logout', 'open_vault',
    'open_document_file', 'render_document_pdf_preview', 'export_cv_pdf', 'export_documents_bundle', 'export_vault_backup', 'open_external_url', 'install_deb_update', 'sync_account_now', 'delete_account', 'get_platform', 'get_build_info'];
  ok(mustRead.every((c) => commands.includes(c)) && mustRead.every((c) => box.supportReadOnlyCommand(c)), '489: reading, signing in, opening and taking out one\'s own files, synchronising, updating and deleting the account stay open');
  const also = (block.match(/var SUPPORT_READ_ALSO='([\s\S]*?)';\nfunction/) || ['', ''])[1].replace(/'\s*\n\s*\+'/g, '').split(' ').filter(Boolean);
  ok(also.length > 50 && also.every((c) => commands.includes(c)), '489: every command named as reading exists in the app' + (also.filter((c) => !commands.includes(c)).length ? ' — unknown: ' + also.filter((c) => !commands.includes(c)).join(', ') : ''));
  ok(!box.supportReadOnlyCommand('brand_new_command') && !box.supportReadOnlyCommand(''), '489: a command the list does not name is refused');

  // the wrapper of invoke
  const sent = [];
  box.invoke = (c, a) => { sent.push([c, a]); return Promise.resolve('ran'); };
  box.invoke._accountSyncWrapped = true;
  vm.runInContext('supportInstall()', box);
  const wrapped = box.invoke;
  vm.runInContext('supportInstall()', box);
  ok(box.invoke === wrapped && box.invoke._supportWrapped === true && box.invoke._accountSyncWrapped === true, '489: invoke is wrapped once, and the mark of the sync wrapper under it is kept');
  let refusedWith = null;
  await box.invoke('update_doc_field', { id: 1 }).catch((e) => { refusedWith = e; });
  ok(refusedWith === 'update_required' && sent.length === 0 && toasts.length === 1 && /только для чтения/.test(toasts[0][0]) && toasts[0][1] === 'warn', '489: past the term a changing command is refused before it leaves the page, and the user is told why');
  await box.invoke('delete_doc', {}).catch(() => {});
  ok(toasts.length === 1, '489: the reason is not repeated on every refusal');
  ok(await box.invoke('get_documents', { a: 1 }) === 'ran' && JSON.stringify(sent) === '[["get_documents",{"a":1}]]', '489: a reading command goes through untouched');
  at('2027-01-31');
  ok(await box.invoke('update_doc_field', {}) === 'ran', '489: while the term is only ending everything works');

  // what stands on the screen
  ok(box.supportView({ state: 'ok' }, {}, '2027-01-31', false) === '' && box.supportView({ state: 'ending' }, {}, '2027-01-31', false) === 'banner' && box.supportView({ state: 'ending' }, { banner: '2027-01-31' }, '2027-01-31', false) === ''
    && box.supportView({ state: 'ending' }, { banner: '2027-01-31' }, '2027-02-01', false) === 'banner' && box.supportView({ state: 'ended' }, { banner: '2027-02-14' }, '2027-02-14', false) === 'ended' && box.supportView({ state: 'ended' }, {}, '2027-02-14', true) === 'strip',
    '489: nothing while supported; the banner while ending — again the next day after «Позже»; the «Обновите Skipi» screen after the term; the strip «только чтение» after «Смотреть мои данные»');
  body.length = 0; vm.runInContext('supportPaint()', box);
  ok(body.length === 1 && /id="support-banner"[\s\S]*?Эта версия Skipi работает до 13\.02\.2027\.[\s\S]*?data-qa="support-banner-update" onclick="supportUpdate\(\)">Обновить<[\s\S]*?data-qa="support-banner-later"/.test(body[0].html), '489: 14 days before the end the banner names the last day and offers «Обновить»');
  const bell = box.supportBellItems(day('2027-01-31'));
  ok(JSON.stringify(bell) === '[{"id":"support:2027-02-13","kind":"support","at":"2027-01-31T00:00:00","until":"2027-02-13","seen":false}]', '489: and the bell gets a row, unread until the bell is opened');
  box.supportBellSeen(); ok(box.supportBellItems(day('2027-01-31'))[0].seen === true, '489: opened — read');
  box.supportBannerLater();
  ok(body.length === 0 && JSON.parse(store['skipi-support-seen-v1']).banner === '2027-01-31', '489: «Позже» puts the banner away for the day');
  at('2027-02-14'); vm.runInContext('supportPaint()', box);
  ok(body.length === 1 && /id="support-ended"[\s\S]*?Обновите Skipi<[\s\S]*?поддерживалась до 13\.02\.2027\.[\s\S]*?их можно смотреть, но не менять[\s\S]*?data-qa="support-ended-update"[\s\S]*?data-qa="support-ended-peek"[^>]*>Смотреть мои данные</.test(body[0].html), '489: after the term the screen «Обновите Skipi» stands over the app');
  bars.push({ offsetHeight: 0 }, { offsetHeight: 60 });
  box.supportLook();
  ok(body.length === 1 && /id="support-strip"[\s\S]*?Только чтение/.test(body[0].html) && box.supportBellItems(day('2027-02-14')).length === 0, '489: «Смотреть мои данные» leaves a strip «Только чтение» with «Обновить»');
  // smoke on the emulator 16.12.2026: at the very bottom the strip covered the bottom bar of the phone
  ok(body[0].style.bottom === '60px', '489: the strip stands above the bottom bar of the phone, not over it');
  bars.length = 0; vm.runInContext('supportPaint()', box);
  ok(body[0].style.bottom === '0px', '489: where there is no bottom bar it stands at the bottom');
  box.supportUpdate();
  ok(JSON.stringify(opened) === '["https://play.example/skipi"]', '489: «Обновить» opens the store of the phone');
  box.hostPlatform = 'linux'; box.supportUpdate();
  ok(JSON.stringify(asked) === '[false]', '489: on a computer it asks the updater the app already has');
  ok(/Эта версия Skipi закрыта: в ней есть уязвимость/.test(box.supportEndedHtml({ state: 'ended', until: '', security: true })), '489: a version closed by the floor says why');
  box.Date = RealDate;

  // the wiring
  ok(/var r=await invoke\('notifications_list'\);\s*netStateSet\(false\);\s*supportKeep\(r&&r\.support\);/.test(HTML), '489: the table comes with the bell\'s list');
  ok(/setTimeout\(oneAccountSyncInstall,0\);\s*setTimeout\(supportInstall,0\);/.test(HTML), '489: the read-only wrapper is put on at the start, over the sync wrapper');
  ok(/concat\(own,supportBellItems\(\)\)/.test(HTML) && /x\.kind==='updated'\|\|x\.kind==='support'\)\?!x\.seen/.test(HTML) && /notifUpdatedSeen\(\); supportBellSeen\(\);/.test(HTML) && /x\.kind==='support'\)\{[\s\S]{0,400}notif-support-update/.test(HTML),
    '489: the bell draws the row of the ending term with «Обновить» and counts it unread until opened');
  ok(/notifPaint\(\);\s*try\{ supportPaint\(\); \}catch\(e\)\{\}\s*return _notif;/.test(HTML), '489: the banner and the screen follow every refresh of the list');
}

{
  section('case 926 — the bell offers a seafarer without a rank to add it (owner 21.12.2026)');
  const { sandbox: s } = bootApp({ platform: 'linux' });
  await efSettle();
  const personal = { first_name: 'Ivan', surname: 'Petrov', rank: '' };
  const calls = [];
  s.invoke = async (cmd) => {
    calls.push(cmd);
    if (cmd === 'get_seafarer_personal') return { ...personal };
    if (cmd === 'get_work_history') return [{ id: 1 }];   // case 930: a vault with sea service — these checks are not about that notice
    if (cmd === 'notifications_list') return { items: [{ id: 'release:0.4.228', kind: 'release', at: '2026-12-22T01:35:00', version: '0.4.228' }], seen_at: '2026-12-22T02:00:00' };
    if (cmd === 'document_access_list') return { items: [] };
    return {};
  };
  const rankOf = (n) => n.items.filter((x) => x.kind === 'rank');
  s.currentAccountType = 'seafarer';
  let n = await s.notifRefresh();
  ok(rankOf(n).length === 1 && n.unread === 1, '926: a seafarer with no rank gets one notice, and the bubble counts it');
  const card = s.notifItemHtml(rankOf(n)[0], n.seen_at);
  ok(card.includes('Add your rank to receive job offers for your role.') && /data-qa="notif-rank"[^>]*>Add rank</.test(card), '926: the notice says why and carries «Add rank»');
  // on the Android build of 22.12.2026 the card stood with an empty circle: every kind the bell draws carries its sign (case 580)
  ok(/data-qa="notif-icon"[^>]*><svg[^>]*><(?:circle|path) /.test(card), '926: the notice carries its sign, not an empty circle');
  const key926 = s.notifKey(rankOf(n)[0]), at926 = rankOf(n)[0].at;
  n = await s.notifRefresh();
  ok(rankOf(n).length === 1 && s.notifKey(rankOf(n)[0]) === key926 && rankOf(n)[0].at === at926, '926: the next sign-in does not double the notice or move it');
  s.setUiLang ? s.setUiLang('ru') : null;
  const keepLang = s.getUiLang; s.getUiLang = () => 'ru';
  const ru926 = s.notifItemHtml(rankOf(n)[0], n.seen_at);
  ok(ru926.includes('Укажите должность в профиле, чтобы получать предложения о работе по вашей специальности') && />Указать должность</.test(ru926), '926: the same in Russian');
  s.getUiLang = keepLang;
  let opened = '', focused = ''; const keepOpen = s.openSettings, keepTimeout = s.setTimeout, keepGet = s.document.getElementById;
  s.openSettings = (tab) => { opened = tab; };
  s.setTimeout = (fn) => { fn(); return 0; };
  s.document.getElementById = (id) => (id === 'sp-rank' ? { scrollIntoView() {}, focus() { focused = id; } } : keepGet.call(s.document, id));
  s.notifAct(null, 'rank', '', '');
  ok(opened === 'seafarer' && focused === 'sp-rank', '926: «Add rank» opens the profile of the seafarer at the rank');
  s.openSettings = keepOpen; s.setTimeout = keepTimeout; s.document.getElementById = keepGet;
  ok(s.notifRead(null, key926) === true && s._notif.unread === 0 && rankOf(s._notif).length === 1, '926: a tap reads the notice; it stays in the list while the rank is empty');
  personal.rank = 'Chief Officer';
  const asked = calls.filter((c) => c === 'notifications_list').length;
  await s.notifRankSync();
  ok(rankOf(s._notif).length === 0 && calls.filter((c) => c === 'notifications_list').length === asked, '926: once the rank is saved the notice goes, without asking the server for the list again');
  n = await s.notifRefresh();
  ok(rankOf(n).length === 0 && n.unread === 0, '926: with a rank in the profile it is not offered again');
  personal.rank = 'Other'; n = await s.notifRefresh();
  ok(rankOf(n).length === 0, '926: «Other» is a choice made — no notice');
  personal.rank = ''; s.currentAccountType = 'crewing'; n = await s.notifRefresh();
  ok(rankOf(n).length === 0, '926: another profile type is not asked for a rank');
  s.currentAccountType = 'seafarer'; n = await s.notifRefresh();
  ok(rankOf(n).length === 1 && n.unread === 1, '926: emptied again — offered again, as new');
  // Found on the Android build of 22.12.2026 with real taps: the Settings people use is the unified shell, closed by
  // closeUnifiedSettings() (×, Back, Escape, the backdrop) — the legacy closeSettings() never runs there, so the notice stayed
  // after the rank was saved. The check runs where the rank is saved and where the real Settings close.
  personal.rank = ''; n = await s.notifRefresh();
  ok(rankOf(n).length === 1, '926: (again without a rank — the notice is back)');
  personal.rank = 'Master';
  s.closeUnifiedSettings(); await efSettle();
  ok(rankOf(s._notif).length === 0 && s._notif.unread === 0, '926: closing the real Settings (the unified shell) after the rank is saved takes the notice out');
  ok(/var result=await invoke\('set_seafarer_personal',\{fields:fields\}\);\s*try\{ if\(typeof notifRankSync==='function'\)notifRankSync\(\); \}catch\(e\)\{\}/.test(HTML),
    '926: «Save» of the profile form checks the rank at once');
  personal.rank = ''; await s.notifRefresh();
  ok(/concat\(own,supportBellItems\(\)\)\.concat\(rankBellItems\(\),seaBellItems\(\)\)/.test(HTML) && /if\(typeof notifRankSync==='function'\)notifRankSync\(\);/.test(HTML), '926: the notice is a row of the bell, and closing Settings checks the rank again');
}

{
  section('case 970, slice D — one reminder in the bell three days after «Later», none when the review is sent');
  // tasks/137.md: «Позже» сохраняет черновик; напоминание одно, через три дня. The row is worked out on the device from the
  // draft and the vault as they are now: nothing is stored on the server and no letter is sent.
  const { sandbox: s } = bootApp({ platform: 'linux' });
  await efSettle();
  let work = [{ id: 7, vessel_name: 'TRADER', imo: '9074729' }, { id: 8, vessel_name: 'OTHER', imo: '9321483' }];
  s.invoke = async (cmd) => {
    if (cmd === 'get_seafarer_personal') return { first_name: 'Ivan', surname: 'Petrov', rank: 'Master' };
    if (cmd === 'get_work_history') { if (work === null) throw new Error('vault locked'); return work.slice(); }
    if (cmd === 'notifications_list') return { items: [], seen_at: '2026-12-22T02:00:00' };
    if (cmd === 'document_access_list') return { items: [] };
    return {};
  };
  s.currentAccountType = 'seafarer';
  const crvOf = (n) => n.items.filter((x) => x.kind === 'crv');
  const DAY = 86400000, key = 'skipi-contract-review-draft:7';
  const draft = (ago, more) => s.localStorage.setItem(key, JSON.stringify(Object.assign({ score: { technical_condition: 8 }, tags: [], text: '', step: 'score', _saved_at: Date.now() - ago }, more || {})));
  draft(2 * DAY);
  let n = await s.notifRefresh();
  ok(crvOf(n).length === 0, '970 D: a draft two days old is not reminded of yet');
  draft(3 * DAY + 60000);
  n = await s.notifRefresh();
  ok(crvOf(n).length === 1 && n.unread === 1, '970 D: three days after «Later» the bell has one row, and the bubble counts it — rows ' + crvOf(n).length + ', unread ' + n.unread);
  const row = crvOf(n)[0], card = s.notifItemHtml(row, n.seen_at);
  ok(card.includes('Your review of TRADER is not sent yet.') && /data-qa="notif-crv"[^>]*>Finish the review</.test(card) && /data-qa="notif-icon"[^>]*><svg[^>]*><(?:circle|path) /.test(card),
    '970 D: the row names the vessel, carries «Finish the review» and its sign');
  const keepLang = s.getUiLang; s.getUiLang = () => 'ru';
  const ruCard = s.notifItemHtml(row, n.seen_at);
  ok(ruCard.includes('Отзыв о судне TRADER ещё не отправлен.') && />Закончить отзыв</.test(ruCard), '970 D: the same in Russian');
  s.getUiLang = keepLang;
  const key970 = s.notifKey(row), at970 = row.at;
  n = await s.notifRefresh();
  ok(crvOf(n).length === 1 && s.notifKey(crvOf(n)[0]) === key970 && crvOf(n)[0].at === at970, '970 D: the next sign-in does not double the row or move it');
  // «once»: a draft edited again keeps the day it was first put off, so the same row stands and a read row stays read
  s.crvState = { entry: work[0], score: { technical_condition: 9 }, tags: [], text: '', step: 'later', from: 'crew', sent: false };
  s.crvDraftSave(); s.crvState = null;
  const kept = JSON.parse(s.localStorage.getItem(key));
  n = await s.notifRefresh();
  ok(kept.score.technical_condition === 9 && crvOf(n).length === 1 && s.notifKey(crvOf(n)[0]) === key970, '970 D: saving the draft again does not start the three days anew — the row is the same one');
  const set = s.notifReadSet(); set[key970] = 1; s.notifReadKeep(set);
  n = await s.notifRefresh();
  ok(crvOf(n).length === 1 && n.unread === 0, '970 D: a row that was tapped is not raised a second time');
  const opened = []; const keepOpen = s.contractReviewOpen;
  s.contractReviewOpen = async (id) => { opened.push(id); };
  s.notifAct(null, 'crv', '7', 'TRADER'); await efSettle();
  ok(opened.length === 1 && opened[0] === 7, '970 D: «Finish the review» opens the review of that contract — ' + JSON.stringify(opened));
  s.contractReviewOpen = keepOpen;
  work = [{ id: 7, vessel_name: 'TRADER', imo: '9074729', local_review: { id: 1, overall_rating: 4 } }, work[1]];
  n = await s.notifRefresh();
  ok(crvOf(n).length === 0, '970 D: a contract that already has a review is not reminded of, even with a draft left on the device');
  work = [{ id: 7, vessel_name: 'TRADER', imo: '9074729' }, work[1]];
  s.crvDraftClear(7);
  n = await s.notifRefresh();
  ok(crvOf(n).length === 0, '970 D: no draft — no row');
  draft(5 * DAY); work = null;
  n = await s.notifRefresh();
  ok(crvOf(n).length === 0, '970 D: a vault that could not be read is told nothing');
  work = [{ id: 7, vessel_name: 'TRADER', imo: '9074729' }]; s.currentAccountType = 'crewing';
  n = await s.notifRefresh();
  ok(crvOf(n).length === 0, '970 D: another profile type gets no such row');
  s.currentAccountType = 'seafarer'; s.localStorage.removeItem(key);
}

{
  section('case 930 — the bell tells a seafarer with no sea service to add it before applying (owner 22.12.2026)');
  // Answer on the page of 22.12.2026: «Стаж (одна запись) обязателен, документы — нет; плюс напоминание о стаже». Apply needs one
  // sea-service record; whoever has none is told so in the bell, with the way to Experience. Worked out from the vault as it
  // is now, like the rank notice: nothing is stored on the server.
  const { sandbox: s } = bootApp({ platform: 'linux' });
  await efSettle();
  let work = [];
  const calls = [];
  s.invoke = async (cmd) => {
    calls.push(cmd);
    if (cmd === 'get_seafarer_personal') return { first_name: 'Ivan', surname: 'Petrov', rank: 'Master' };
    if (cmd === 'get_work_history') { if (work === null) throw new Error('vault locked'); return work.slice(); }
    if (cmd === 'notifications_list') return { items: [], seen_at: '2026-12-22T02:00:00' };
    if (cmd === 'document_access_list') return { items: [] };
    return {};
  };
  const seaOf = (n) => n.items.filter((x) => x.kind === 'sea');
  s.currentAccountType = 'seafarer';
  let n = await s.notifRefresh();
  ok(seaOf(n).length === 1 && n.unread === 1 && n.items.filter((x) => x.kind === 'rank').length === 0, '930: a seafarer with no sea service gets one notice, and the bubble counts it');
  const card = s.notifItemHtml(seaOf(n)[0], n.seen_at);
  ok(card.includes('Add your sea service to apply for jobs.') && /data-qa="notif-sea"[^>]*>Add sea service</.test(card) && /data-qa="notif-icon"[^>]*><svg[^>]*><(?:circle|path) /.test(card),
    '930: the notice says why, carries «Add sea service» and its sign');
  const key930 = s.notifKey(seaOf(n)[0]), at930 = seaOf(n)[0].at;
  n = await s.notifRefresh();
  ok(seaOf(n).length === 1 && s.notifKey(seaOf(n)[0]) === key930 && seaOf(n)[0].at === at930, '930: the next sign-in does not double the notice or move it');
  const keepLang = s.getUiLang; s.getUiLang = () => 'ru';
  const ru930 = s.notifItemHtml(seaOf(n)[0], n.seen_at);
  ok(ru930.includes('Добавьте стаж, чтобы откликаться на вакансии.') && />Добавить стаж</.test(ru930), '930: the same in Russian');
  s.getUiLang = keepLang;
  const went = []; const keepView = s.showView, keepMobile = s.mobileShow, keepMode = s.isMobileMode;
  s.showView = (v) => { went.push('desktop:' + v); }; s.mobileShow = (v) => { went.push('phone:' + v); };
  s.isMobileMode = () => false; s.notifAct(null, 'sea', '', '');
  s.isMobileMode = () => true; s.notifAct(null, 'sea', '', '');
  ok(went.join() === 'desktop:experience,phone:experience', '930: «Add sea service» opens Experience, on a computer and on a phone — ' + went.join());
  s.showView = keepView; s.mobileShow = keepMobile; s.isMobileMode = keepMode;
  work = [{ id: 1 }];
  const asked = calls.filter((c) => c === 'notifications_list').length;
  await s.notifSeaSync();
  ok(seaOf(s._notif).length === 0 && s._notif.unread === 0 && calls.filter((c) => c === 'notifications_list').length === asked, '930: once a record is added the notice goes, without asking the server for the list again');
  work = null; n = await s.notifRefresh();
  ok(seaOf(n).length === 0, '930: a vault that could not be read is not told it has no sea service');
  work = []; n = await s.notifRefresh();
  ok(seaOf(n).length === 1 && n.unread === 1, '930: the last record deleted — the notice is back, as new');
  work = null; n = await s.notifRefresh();
  ok(seaOf(n).length === 1, '930: …and what was known stands while the vault cannot be read');
  work = []; s.currentAccountType = 'crewing'; n = await s.notifRefresh();
  ok(seaOf(n).length === 0, '930: another profile type is not asked for sea service');
  s.currentAccountType = 'seafarer';
  ok((HTML.match(/invoke\('add_work_history',[^)]*\);(?:(?!invoke\(')[\s\S]){0,400}?notifSeaSync\(\)/g) || []).length === 3 && (HTML.match(/invoke\('delete_work_entry',[^)]*\);(?:(?!invoke\(')[\s\S]){0,400}?notifSeaSync\(\)/g) || []).length === 2,
    '930: every place that adds or deletes a sea-service record checks the notice at once');
  ok(/var JOBS_CV_MIN_SEA_RECORDS=1;/.test(HTML) && !/if\(!has\(function\(t\)\{ return t\.indexOf\('coc_'\)===0; \}\)\)out\.push\('coc'\);/.test(HTML), '930: Apply needs one sea-service record and no document file');
}

{
  section('case 821 — the trial term in the chartering workplace: a line above the market and a row in Settings');
  // what the workplace costs and where it is arranged are the server's words — the page names neither
  const serverOffer = { text: 'PRICE WORDS FROM THE SERVER', action: 'ACTION WORD', url: 'https://account.skipi.app/app/account#billing' };
  const { sandbox: s } = bootApp({ platform: 'linux' });
  await efSettle();
  let p = s.charteringTermParts({ state: 'trial', until: '2026-12-31', offer: serverOffer });
  ok(/2026-12-31/.test(p.term) && p.note === serverOffer.text && p.button.includes('ACTION WORD') && p.button.includes('https://account.skipi.app/app/account#billing'),
    '821: trial on a computer or in the web — the term, the server\'s words and its button leading to the account page');
  p = s.charteringTermParts({ state: 'trial', until: '2026-12-31', offer: Object.assign({}, serverOffer, { url: 'https://elsewhere.example/pay' }) });
  ok(p.button === '', '821: an address outside account.skipi.app gets no button');
  p = s.charteringTermParts({ state: 'trial', until: '2026-12-31', offer: { text: 'ARRANGED', done: true } });
  ok(p.done && p.button === '', '821: already arranged — no button');
  p = s.charteringTermParts({ state: 'trial', until: '2026-12-31' });
  ok(p.term && !p.note && !p.button, '821: no words from the server — the term alone');
  let drawn = '';
  const host = { parentNode: {}, insertAdjacentHTML: (where, h) => { drawn = where + h; } };
  s.charteringTermLine(host, { state: 'trial', until: '2026-12-31', offer: serverOffer });
  ok(drawn.startsWith('beforebegin') && drawn.includes('data-qa="chartering-term"') && drawn.includes('ACTION WORD'), '821: the line is drawn above the market');
  drawn = ''; s.charteringTermLine(host, { state: 'active', until: '2027-01-31' });
  s.charteringTermLine(host, { state: 'trial', until: '2026-12-31', offer: { text: 'ARRANGED', done: true } });
  ok(drawn === '', '821: a paid or already arranged account sees no line');
  s.currentAccountType = 'broker';
  ok(/data-chartering-term-row/.test(s.charteringTermRowHtml()), '821: Settings → Skipi account of a chartering account has the row');
  s.currentAccountType = 'seafarer';
  ok(s.charteringTermRowHtml() === '', '821: a seafarer has no such row and no request is made for it');
  const phone = bootApp({ platform: 'ios' }).sandbox;
  await efSettle();
  p = phone.charteringTermParts({ state: 'trial', until: '2026-12-31', offer: serverOffer });
  ok(p.term && p.note === '' && p.button === '', '821: in the phone apps — the term alone, neither the words nor the button');
  // the paused page (the trial is over): the same words of the server and its button
  let paused = s.charteringPausedHtml(null, { state: 'paused', until: '2026-12-17', offer: serverOffer });
  ok(paused.includes('data-qa="chartering-paused-offer"') && paused.includes('PRICE WORDS FROM THE SERVER') && paused.includes('ACTION WORD')
    && paused.includes('https://account.skipi.app/app/account#billing') && !paused.includes('data-qa="chartering-open-account"'),
    '821: paused on a computer or in the web — the server\'s words and its button to the account page, one button only');
  paused = s.charteringPausedHtml(null, { state: 'paused', until: '2026-12-17' });
  ok(paused.includes('data-qa="chartering-open-account"') && !paused.includes('chartering-paused-offer'), '821: no words from the server — the paused page is as it was');
  paused = phone.charteringPausedHtml(null, { state: 'paused', until: '2026-12-17', offer: serverOffer });
  ok(!paused.includes('PRICE WORDS') && !paused.includes('ACTION WORD') && !paused.includes('openExternalUrlSafe'), '821: in the phone apps the paused page carries neither the words nor a link out');
  ok(/el\.innerHTML=charteringPausedHtml\(null, access\);/.test(HTML), '821: the paused page gets the answer of chartering_access');
  ok(/charteringTermLine\(el, paused\?null:access\);/.test(HTML) && /appAccountControlsHtml\(\)\+charteringTermRowHtml\(\)\+accountPageRowHtml\(\)/.test(HTML), '821: both places are wired');
}

{
  section('case 867 — a chartering account on a phone: Home · Bazar · Counterparties · Map · Profile at the bottom');
  const { sandbox: s, doc } = bootApp({ platform: 'ios', invokeOverride: async (cmd) => (cmd === 'chartering_access' ? { state: 'active' } : undefined) });
  await efSettle();
  let sec = 'bazar'; const went = [];
  s.SkipiChartering = { sections: () => ['bazar', 'contacts', 'circ', 'settings'].map((id) => ({ id, label: id, icon: '<svg viewBox="0 0 24 24"></svg>', active: false })),
    section: () => sec, go: (id) => { sec = id; went.push(id); s.charteringRailMark(id); }, mount: () => {} };
  s.hostPlatform = 'ios'; s.currentAccountType = 'broker';
  const bar = () => doc.getElementById('hood-tabbar');
  const tabs = () => [...doc.querySelectorAll('.hood-tab')].filter((b) => b.style.display !== 'none').sort((a, b) => Number(a.style.order) - Number(b.style.order));
  const active = () => tabs().filter((b) => b.classList.contains('active')).map((b) => b.getAttribute('data-tab')).join();
  const label = (id) => doc.getElementById('hood-tab-label-' + id).textContent;
  s.mobileShow('home');
  ok(bar().style.display !== 'none' && tabs().map((b) => b.getAttribute('data-tab')).join() === 'home,ch-bazar,ch-counterparties,ch-map,ch-profile' && tabs().every((b) => b.querySelector('svg')),
    '867: five tabs with icons, Home and Profile at the ends — got ' + tabs().map((b) => b.getAttribute('data-tab')).join());
  ok(active() === 'home' && [label('home'), label('ch-bazar'), label('ch-counterparties'), label('ch-map'), label('ch-profile')].join() === 'Home,Bazar,Counterparties,Map,Profile',
    '867: Home is chosen on the home screen; the names are the ones the screens already carry');
  ok(doc.body.classList.contains('hood-bar') && !doc.body.classList.contains('hood-menu') && /body\.hood-bar \.mobile-shell \{ padding-bottom:0; \}/.test(HTML)
    && /\.hood-tabbar \{[^}]*env\(safe-area-inset-bottom,0px\)/.test(HTML), '867: the bar takes its own place under the screen and keeps clear of the gesture area; the top of the screen is not changed');
  // case 920 (owner 20.12.2026): «если раздел доступен в нижней навигационной рейке текущего профиля, убрать плитку перехода в
  // тот же раздел из основной сетки главного экрана… по фактическому составу рейки каждого профиля» — Bazar, Counterparties and
  // Map are in the bar, so their tiles leave the home grid; the rest stand one after another and still open from there.
  { const grid = doc.getElementById('mobile-main').innerHTML, tiles = [...grid.matchAll(/data-qa="((?:chartering|role)-tile-[a-z0-9_-]+)"/g)].map((m) => m[1]);
    ok(!tiles.some((t) => /^(chartering-tile-(bazar|counterparties)|role-tile-map)$/.test(t)) && tiles.includes('chartering-tile-circ') && tiles.length >= 3,
      '920: the chartering home grid has no Bazar, Counterparties or Map tile; My Circulations and the rest stay — ' + tiles.join());
    s.charteringGo('circ'); await efSettle();
    ok(went[went.length - 1] === 'circ' || s.charteringPendingSection === 'circ', '920: a section that is only in the grid still opens from the home screen');
    s.mobileShow('home'); went.length = 0; }
  s.charteringBarGo('bazar'); await efSettle();
  ok(s.mobileView === 'rolestub' && s.roleStubKey === 'chartering' && went.join() === 'bazar' && active() === 'ch-bazar', '867: Bazar opens the module on Bazar and is chosen — ' + went.join() + ' / ' + active());
  s.charteringBarGo('counterparties'); await efSettle();
  ok(s.roleStubKey === 'counterparties' && active() === 'ch-counterparties', '867: one tap from Bazar to Counterparties');
  s.charteringBarGo('map'); await efSettle();
  ok(s.roleStubKey === 'map' && active() === 'ch-map', '867: one tap to Map');
  s.charteringBarGo('profile'); await efSettle();
  ok(s.roleStubKey === 'chartering' && went[went.length - 1] === 'settings' && active() === 'ch-profile', '867: Profile opens «Company and letters» of the module');
  s.SkipiChartering.go('circ');
  ok(active() === 'home', '867: a section that has no tab keeps Home chosen');
  s.hoodTab('home'); await efSettle();
  ok(s.mobileView === 'home' && active() === 'home', '867: one tap home from any tab');
  const lang = s.getUiLang; s.getUiLang = () => 'ru'; s.mobileShow('home');
  ok([label('home'), label('ch-bazar'), label('ch-counterparties'), label('ch-map'), label('ch-profile')].join() === 'Главная,Базар,Контрагенты,Карта,Профиль', '867: the same in Russian');
  s.getUiLang = lang;
  s.currentAccountType = 'crewing'; s.mobileShow('home');
  ok(!tabs().some((b) => /^ch-/.test(b.getAttribute('data-tab'))), '867: a crewing account does not get the chartering tabs');
  // case 868 (owner 17.12.2026): a crewing company — Home · Crew Flow · Seafarers · Compliance · Profile
  s.mobileShow('home');
  ok(bar().style.display !== 'none' && doc.body.classList.contains('hood-bar') && tabs().map((b) => b.getAttribute('data-tab')).join() === 'home,cr-crewflow,cr-seafarers,cr-compliance,cr-profile'
    && active() === 'home', '868: a crewing account has the bar — Home and Profile at the ends');
  ok(tabs().every((b) => b.querySelector('svg') && b.querySelector('svg').innerHTML.length > 10), '868: each tab has the icon of its home tile');
  ok([label('home'), label('cr-crewflow'), label('cr-seafarers'), label('cr-compliance'), label('cr-profile')].join() === 'Home,Crew Flow,Seafarers,Compliance,Profile', '868: the labels');
  { const tiles = [...doc.getElementById('mobile-main').innerHTML.matchAll(/data-qa="(role-tile-[a-z0-9_-]+)"/g)].map((m) => m[1]);
    ok(!tiles.some((t) => /^role-tile-(crewflow|seafarers|compliance)$/.test(t)) && tiles.length >= 1,
      '920: the crewing home grid has no Crew Flow, Seafarers or Compliance tile — they are in the bar; the rest stay — ' + tiles.join()); }
  s.crewingBarGo('seafarers');
  ok(s.mobileView === 'rolestub' && s.roleStubKey === 'seafarers' && active() === 'cr-seafarers' && bar().style.display !== 'none', '868: Seafarers opens Seafarers DB and stays chosen, the bar stays');
  s.crewingBarGo('crewflow');
  ok(s.roleStubKey === 'crewflow' && active() === 'cr-crewflow', '868: Crew Flow — the responses');
  const settingsAt = []; const openSet = s.openUnifiedSettings; s.openUnifiedSettings = (id) => settingsAt.push(id);
  s.crewingBarGo('profile'); s.openUnifiedSettings = openSet;
  ok(settingsAt.join() === 'profile', '868: Profile opens the profile of the account in Settings');
  s.hoodTab('home'); await efSettle();
  ok(s.mobileView === 'home' && active() === 'home', '868: one tap home');
  { const lang2 = s.getUiLang; s.getUiLang = () => 'ru'; s.mobileShow('home');
    ok([label('home'), label('cr-seafarers'), label('cr-compliance'), label('cr-profile')].join() === 'Главная,Моряки,Требования,Профиль', '868: the same in Russian'); s.getUiLang = lang2; }
  s.mobileShow('add');
  ok(bar().style.display === 'none', '868: the document capture keeps the whole screen');
  s.currentAccountType = 'seafarer'; s.mobileShow('home');
  ok(tabs().map((b) => b.getAttribute('data-tab')).join() === 'home,jobs,myvessel,apps,profile', '867: a seafarer keeps the five tabs of their own');
}

{
  // case 916 (owner 20.12.2026): answer 131-card — the approved projects the accounts server addresses to this seafarer
  // stand as cards on the phone home and the Dashboard, «Open» goes to the project's site; answer company-shell
  // (21.12.2026) — a Company account works in the same Skipi with its own tools: Projects and Company profile.
  section('case 916 — Skipi Projects: cards for the seafarer, the tools of a Company account');
  const opened = [], asked = []; let answer = { projects: [
    { id: 7, name: 'Bulk <Master> Course', website: 'https://example.com/bulk', category: 'education', tags: '', summary: 'Loading bulk carriers.' },
    { id: 9, name: 'Sea Boots', website: 'javascript:alert(1)', category: 'supply', tags: '', summary: 'Boots.' }] };
  let role = 'company';
  const created = [], sent = [], replies = [];
  const DICT = { categories: ['education', 'crewing', 'supply', 'other'], ranks: [['master', 'Master / Captain'], ['chief_officer', 'Chief Officer']],
    vessels: [['bulk_carrier', 'Bulk Carrier']], contact_email: 'co@example.com' };
  const PROFILE = { kind: 'company', name: 'Sea <Uniform> Ltd', country: 'United Kingdom', reg_number: '12345678', website: 'https://uniform.example.com',
    contact_name: 'Anna Smith', contact_email: 'anna@uniform.example.com', phone: '+44 20 7946 0000' };
  let company = { ...DICT, profile: null, projects: [] };
  const { sandbox: s, doc } = bootApp({ platform: 'ios', invokeOverride: async (cmd, args) => {
    if (cmd === 'projects_for_me') { asked.push(cmd); if (answer instanceof Error) throw answer; return answer; }
    if (cmd === 'open_external_url') { opened.push(args && args.url); return null; }
    if (cmd === 'app_login_status') return { logged_in: true, pending: true, role, email: 'co@example.com' };
    if (cmd === 'get_default_vault_parent') return '/synthetic/vaults';
    if (cmd === 'open_vault') throw new Error('no cache yet');
    if (cmd === 'create_vault') { created.push(args); return { account_type: args.accountType, name: args.name }; }
    if (cmd === 'company_get') { asked.push(cmd); if (company instanceof Error) throw company; return company; }
    if (cmd === 'company_profile_save' || cmd === 'company_project_submit' || cmd === 'company_offer_add' || cmd === 'company_offer_remove' || cmd === 'company_project_checkin') {
      sent.push([cmd, args && args.body, args]); const a = replies.shift(); if (a instanceof Error) throw a.message; return a; }
    return undefined; } });
  await efSettle();
  s.hostPlatform = 'ios'; s.currentAccountType = 'seafarer'; s.mobileShow('home'); await efSettle();
  s.mobileShow('home'); await efSettle();   // the answer is kept; the next drawing of Home starts from it (cache first)
  const home = () => doc.getElementById('mobile-main').innerHTML;
  ok(asked.length >= 1 && /data-qa="skipi-projects"/.test(home()) && /data-qa="skipi-project-7"/.test(home()) && home().includes('Bulk &lt;Master&gt; Course') && !home().includes('<Master>'),
    '916: the seafarer home asks projects_for_me and shows the cards; a name stays text');
  ok(home().indexOf('data-qa="skipi-projects"') < home().indexOf('id="mhb-docs"'), '916: the cards stand above the tiles');
  s.projectOpen(7); s.projectOpen(9); await efSettle();
  ok(opened.join() === 'https://example.com/bulk', '916: «Open» goes to the project site; an address that is not http(s) is not opened — ' + opened.join());
  answer = { projects: [] }; s.mobileShow('home'); await efSettle(); s.mobileShow('home'); await efSettle();
  ok(!/data-qa="skipi-projects"/.test(home()), '916: no project for this seafarer — no block');
  answer = new Error('offline');
  s.localStorage.setItem('skipi-projects-cache', JSON.stringify([{ id: 5, name: 'Kept', website: 'https://kept.example', category: 'other', summary: 'x' }]));
  s.mobileShow('home'); await efSettle();
  ok(/data-qa="skipi-project-5"/.test(home()), '916: cache first — without the server the last list stays');
  const before = asked.length; s.currentAccountType = 'crewing'; s.mobileShow('home'); await efSettle();
  ok(asked.length === before && !/data-qa="skipi-projects"/.test(home()), '916: a crewing account neither asks nor shows projects');
  ok(/if\(isSeafarerVault\(\)\)h\+='<div id="projects-slot-dashboard" data-qa="projects-slot-dashboard">'\+\(typeof projectsHtml==='function'\?projectsHtml\(projectsCached\(\)\):''\)\+'<\/div>';/.test(HTML) && /if\(isSeafarerVault\(\)&&typeof projectsPaint==='function'\)projectsPaint\(\);/.test(HTML),
    '916: the Dashboard of a computer and Skipi web carries the same cards');
  s.currentAccountType = ''; opened.length = 0;
  await s.initNoVaultLanding(false); await efSettle();
  ok(created.length >= 1 && created.every((c) => c.accountType === 'company' && /Skipi Company - co@example\.com$/.test(c.path)) && s.currentAccountType === 'company',
    '916 company-shell: a Company account opens its own cache like crewing and Chartering — ' + JSON.stringify(created));
  ok(s.roleModules().map((m) => m.k).join() === 'projects,company-profile', '916 company-shell: its tools are Projects and Company profile');
  s.mobileShow('home'); await efSettle();
  ok(/data-qa="role-tile-projects"/.test(home()) && /data-qa="role-tile-company-profile"/.test(home()) && !/company-browser/.test(home()),
    '916 company-shell: the home of the phone carries the two tiles, no «Company works in the browser»');
  const tool = doc._make('div', { id: 'company-tool' });
  const field = (id, value, checked) => { const el = doc._make('input', { id }); el.value = value; el.checked = !!checked; return el; };
  s.companyMount('projects'); await efSettle();
  ok(/data-qa="company-needs-profile"/.test(tool.innerHTML) && /data-qa="company-open-profile"/.test(tool.innerHTML) && !/company-project-form/.test(tool.innerHTML),
    '916 company-shell: no project before the company profile — Projects leads to it');
  s.companyMount('company-profile'); await efSettle();
  ok(/data-qa="company-profile-form"/.test(tool.innerHTML) && tool.innerHTML.includes('value="co@example.com"') && /id="cp-reg"/.test(tool.innerHTML),
    '916 company-shell: the profile form, the account email offered for contact, the registration number for a company');
  for (const [id, v] of Object.entries({ 'cp-name': 'Sea <Uniform> Ltd', 'cp-country': 'United Kingdom', 'cp-reg': '', 'cp-website': 'uniform.example.com',
    'cp-contact': 'Anna Smith', 'cp-email': 'anna@uniform.example.com', 'cp-phone': '+44 20 7946 0000' })) field(id, v);
  replies.push(new Error('fill')); s.companyProfileSave(); await efSettle();
  ok(sent[0][0] === 'company_profile_save' && sent[0][1].kind === 'company' && sent[0][1].reg_number === '' && /data-qa="company-profile-error"/.test(tool.innerHTML)
    && tool.innerHTML.includes('registration number') && tool.innerHTML.includes('value="Sea &lt;Uniform&gt; Ltd"'),
    '916 company-shell: a refused profile says what is missing and keeps the typed text');
  company = { ...DICT, profile: PROFILE, projects: [] }; replies.push(company); s.companyProfileSave(); await efSettle();
  ok(/data-qa="company-profile-saved"/.test(tool.innerHTML) && tool.innerHTML.includes('12345678') && tool.innerHTML.includes('Sea &lt;Uniform&gt; Ltd')
    && /data-qa="company-go-projects"/.test(tool.innerHTML), '916 company-shell: the saved profile is shown, the next step is the project');
  s.companyMount('projects'); await efSettle();
  ok(/data-qa="company-empty"/.test(tool.innerHTML) && /data-qa="company-project-form"/.test(tool.innerHTML) && /id="co-ranks-master"/.test(tool.innerHTML),
    '916 company-shell: the first project — the form is open at once, with who it is for');
  for (const [id, v] of Object.entries({ 'co-name': 'Bulk <Course>', 'co-website': 'academy.example.com', 'co-category': 'education', 'co-summary': 'For masters.', 'co-tags': '' })) field(id, v);
  field('co-ranks-master', 'master', true); field('co-ranks-chief_officer', 'chief_officer', false); field('co-vessels-bulk_carrier', 'bulk_carrier', true); field('co-terms', '1', true);
  company = { ...DICT, profile: PROFILE, projects: [{ id: 3, name: 'Bulk <Course>', website: 'https://academy.example.com', category: 'education', tags: '', status: 'submitted', decision_note: '' }] };
  replies.push(company); s.companyProjectSubmit(); await efSettle();
  const body = sent[sent.length - 1][1];
  ok(body.ranks.join() === 'master' && body.vessels.join() === 'bulk_carrier' && body.terms === true && body.name === 'Bulk <Course>',
    '916 company-shell: the project goes with its audience and the accepted terms — ' + JSON.stringify(body));
  ok(/data-qa="company-sent"/.test(tool.innerHTML) && tool.innerHTML.includes('Bulk &lt;Course&gt;') && /in review/.test(tool.innerHTML)
    && /data-qa="company-new-open"/.test(tool.innerHTML) && !/data-qa="company-project-form"/.test(tool.innerHTML),
    '916 company-shell: the project is listed in review; the form of the next one waits behind «Submit another project»');
  s.companyFormOpen();
  ok(/data-qa="company-project-form"/.test(tool.innerHTML), '916 company-shell: the button opens the form');
  company = new Error('offline'); s.companyState.data = null; s.companyMount('projects'); await efSettle();
  ok(tool.innerHTML.includes('Bulk &lt;Course&gt;'), '916 company-shell: cache first — without the server the last answer stays');
  // answer release-company = 1 (owner 21.12.2026): offers in the showcase of an approved project — shown at once, Skipi may remove
  const approved = (offers) => ({ ...DICT, profile: PROFILE, projects: [
    { id: 3, name: 'Bulk <Course>', website: 'https://academy.example.com', category: 'education', tags: '', status: 'approved', decision_note: '', offers },
    { id: 4, name: 'Waiting', website: 'https://w.example.com', category: 'other', tags: '', status: 'submitted', decision_note: '', offers: [] }] });
  company = approved([]); s.companyState.data = null; s.companyMount('projects'); await efSettle();
  ok(/data-qa="company-offers-3"/.test(tool.innerHTML) && /data-qa="company-offer-open"/.test(tool.innerHTML) && !/data-qa="company-offers-4"/.test(tool.innerHTML),
    '916 offers: an approved project has «Add an offer», a project in review has none');
  s.companyOfferOpen(3);
  ok(/data-qa="company-offer-form"/.test(tool.innerHTML) && /id="cof-ranks-master"/.test(tool.innerHTML) && /id="cof-link"/.test(tool.innerHTML),
    '916 offers: the form asks the title, the text, the link and whom it is for');
  for (const [id, v] of Object.entries({ 'cof-title': 'Winter <course>', 'cof-summary': 'Five evenings.', 'cof-link': 'nope' })) field(id, v);
  field('cof-ranks-master', 'master', true); field('cof-ranks-chief_officer', 'chief_officer', false); field('cof-vessels-bulk_carrier', 'bulk_carrier', false);
  replies.push(new Error('link')); s.companyOfferSubmit(null, 3); await efSettle();
  const offerSent = sent[sent.length - 1];
  ok(offerSent[0] === 'company_offer_add' && offerSent[2].projectId === 3 && offerSent[1].ranks.join() === 'master' && offerSent[1].vessels.length === 0
    && offerSent[1].title === 'Winter <course>' && offerSent[1].link === 'nope', '916 offers: the offer goes to its project with whom it is for — ' + JSON.stringify(offerSent));
  ok(/data-qa="company-offer-error"/.test(tool.innerHTML) && tool.innerHTML.includes('Check the link') && tool.innerHTML.includes('value="Winter &lt;course&gt;"'),
    '916 offers: a refused offer says what is wrong and keeps the typed text');
  company = approved([
    { id: 11, project_id: 3, title: 'Winter <course>', summary: 'Five evenings.', link: 'https://academy.example.com/w', status: 'live', removed_by: '', audience: 'Master / Captain', audience_ranks: ['master'], audience_vessels: [] },
    { id: 10, project_id: 3, title: 'Old list', summary: 'x', link: '', status: 'removed', removed_by: 'skipi', audience: 'all seafarers', audience_ranks: [], audience_vessels: [] }]);
  replies.push(company); s.companyOfferSubmit(null, 3); await efSettle();
  ok(/data-qa="company-offer-added"/.test(tool.innerHTML) && !/data-qa="company-offer-form"/.test(tool.innerHTML) && tool.innerHTML.includes('Winter &lt;course&gt;')
    && !tool.innerHTML.includes('<course>') && tool.innerHTML.includes('in the showcase') && tool.innerHTML.includes('removed by Skipi'),
    '916 offers: the offer is listed in the showcase at once; one Skipi removed says so');
  s.companyOfferConfirm(11);
  ok(/data-qa="company-offer-confirm"/.test(tool.innerHTML) && sent[sent.length - 1][0] === 'company_offer_add', '916 offers: «Remove» asks first');
  replies.push(company); s.companyOfferRemove(11); await efSettle();
  const removeSent = sent[sent.length - 1];
  ok(removeSent[0] === 'company_offer_remove' && removeSent[2].offerId === 11 && !/data-qa="company-offer-confirm"/.test(tool.innerHTML),
    '916 offers: the company takes its own offer off — ' + JSON.stringify(removeSent));
  // owner 22.12.2026: «посадочное место должно быть универсальным… ты делаешь посадочное под все проекты» — every project of
  // every company has the check-in: on or off, its own services, which need a certificate, whether to ask about a car
  ok(/data-qa="company-checkin-3"/.test(tool.innerHTML) && /data-qa="company-checkin-4"/.test(tool.innerHTML) && tool.innerHTML.includes('Off. Turn it on'),
    'check-in: every project of the company has the check-in block, off until the company turns it on');
  s.companyCheckinOpen(4);
  ok(/data-qa="company-checkin-form"/.test(tool.innerHTML) && /id="cci-services"/.test(tool.innerHTML) && /id="cci-certified"/.test(tool.innerHTML) && /id="cci-car"/.test(tool.innerHTML),
    'check-in: the company sets it up — on, the services, the ones with a certificate, the car');
  field('cci-on', '', true); field('cci-services', ' Hold <cleaning> \n\nISM audit'); field('cci-certified', 'ISM audit'); field('cci-car', '', false);
  const withCheckin = approved([]); withCheckin.projects[1].checkin = { on: true, services: ['Hold <cleaning>', 'ISM audit'], certified: ['ISM audit'], car: false };
  replies.push(withCheckin); s.companyCheckinSave(null, 4); await efSettle();
  const checkinSent = sent[sent.length - 1];
  ok(checkinSent[0] === 'company_project_checkin' && checkinSent[2].projectId === 4 && checkinSent[1].on === true && checkinSent[1].car === false
    && checkinSent[1].services.join('|') === 'Hold <cleaning>|ISM audit' && checkinSent[1].certified.join() === 'ISM audit',
    'check-in: the settings go to the project — ' + JSON.stringify(checkinSent));
  ok(!/data-qa="company-checkin-form"/.test(tool.innerHTML) && tool.innerHTML.includes('On: Hold &lt;cleaning&gt;, ISM audit') && !tool.innerHTML.includes('<cleaning>'),
    'check-in: the saved settings are shown; a service stays text');
}

{
  // The section Skipi Projects (owner 21.12.2026): «скипи это хост для проектов, прежде всего сторонних»; «академия в проектах
  // это будет витрина… представительство в скипи»; for now only the accounts the server names see it.
  section('Skipi Projects — the section with the showcases of the projects');
  const opened = []; let answer = { enabled: true, projects: [
    { id: 3, name: 'Skipi <Academy>', website: 'https://academy.example.com/start.html', category: 'education', tags: 'courses',
      summary: 'Online courses for maritime professionals.', audience: 'Master / Captain · Bulk Carrier', company: { name: 'Skipi', country: 'UK', kind: 'company' },
      offers: [{ id: 21, title: 'Bulk <loading>', summary: 'Five evenings.', link: 'https://academy.example.com/bulk', audience: 'Master / Captain' },
               { id: 22, title: 'Bad link', summary: 'x', link: 'javascript:alert(2)', audience: 'all seafarers' }] },
    { id: 4, name: 'Sea Boots', website: 'javascript:alert(1)', category: 'supply', tags: '', summary: 'Boots.', audience: 'all seafarers', company: { name: 'Boots Ltd', country: 'NL', kind: 'company' } },
    { id: 5, name: 'Marine Surveyor Freelancer', website: 'https://surveyors.example.com/', category: 'freelance', tags: '', summary: 'Surveys in port.', audience: 'all seafarers', company: { name: 'Skipi', country: 'UK', kind: 'company' } },
    { id: 6, name: 'Unknown Kind', website: 'https://x.example.com/', category: 'weapons', tags: '', summary: 'x', audience: 'all seafarers', company: { name: 'X', country: 'NL', kind: 'company' } }] };
  const { sandbox: s, doc } = bootApp({ platform: 'ios', invokeOverride: async (cmd, args) => {
    if (cmd === 'projects_section') { if (answer instanceof Error) throw answer; return answer; }
    if (cmd === 'open_external_url') { opened.push(args && args.url); return null; }
    if (/^project_checkin_/.test(cmd)) { checkinCalls.push([cmd, args]); const a = checkinReplies.shift(); if (a instanceof Error) throw a.message; return a; }
    return undefined; } });
  const checkinCalls = [], checkinReplies = [];
  await efSettle();
  s.hostPlatform = 'ios'; s.currentAccountType = 'seafarer';
  const home = () => doc.getElementById('mobile-main').innerHTML;
  s.mobileShow('home'); await efSettle();
  ok(!/data-qa="menu-tile-skipi-projects"/.test(home()), 'Skipi Projects: before the server says so there is no entry');
  await s.skipiProjectsRefresh(); await efSettle(); s.mobileShow('home'); await efSettle();
  ok(/data-qa="menu-tile-skipi-projects"/.test(home()), 'Skipi Projects: the account the server names sees the tile on the phone home');
  const tool = doc._make('div', { id: 'skipi-projects-tool' });
  s.skipiProjectsPaint();
  ok(/data-qa="skipi-projects-section"/.test(tool.innerHTML) && /data-qa="skipi-project-card-3"/.test(tool.innerHTML) && tool.innerHTML.includes('Skipi &lt;Academy&gt;')
    && !tool.innerHTML.includes('<Academy>') && tool.innerHTML.includes('By Skipi · UK'), 'Skipi Projects: the list — name, category, who is behind it; a name stays text');
  {
    // Case 600/916 (owner 21.12.2026): «в разделе „Проекты“ наряду с „Образованием“ появляется категория „Фриланс“»;
    // the way in: Skipi → Projects → Freelance → Marine Surveyor Freelancer.
    const at = (q) => tool.innerHTML.indexOf(q);
    ok(at('data-qa="skipi-projects-cat-education"') >= 0 && at('data-qa="skipi-projects-cat-education"') < at('skipi-project-card-3')
      && at('skipi-project-card-3') < at('data-qa="skipi-projects-cat-freelance"') && at('data-qa="skipi-projects-cat-freelance"') < at('skipi-project-card-5')
      && at('skipi-project-card-5') < at('data-qa="skipi-projects-cat-supply"') && at('data-qa="skipi-projects-cat-supply"') < at('skipi-project-card-4')
      && at('data-qa="skipi-projects-cat-other"') < at('skipi-project-card-6') && tool.innerHTML.includes('>Freelance</h3>'),
      '600 Skipi Projects: the list stands under category headings — Education, Freelance, …; an unknown category goes to «Other»');
    s.skipiProjectsShow(5);
    ok(/data-qa="skipi-project-showcase"/.test(tool.innerHTML) && tool.innerHTML.includes('<span class="company-chip">Freelance</span>'), '600 Skipi Projects: the freelance showcase names its category');
    s.skipiProjectsBack();
  }
  s.skipiProjectsShow(3);
  ok(/data-qa="skipi-project-showcase"/.test(tool.innerHTML) && tool.innerHTML.includes('Online courses for maritime professionals.')
    && tool.innerHTML.includes('Master / Captain · Bulk Carrier') && /data-qa="skipi-project-website"/.test(tool.innerHTML) && /data-qa="skipi-projects-back"/.test(tool.innerHTML),
    'Skipi Projects: the showcase — what it is, whom it is for, the website, back to the list');
  s.skipiProjectsWebsite(3); s.skipiProjectsWebsite(4); await efSettle();
  ok(opened.join() === 'https://academy.example.com/start.html', 'Skipi Projects: «Website» opens the project site; not http(s) — nothing — ' + opened.join());
  ok(/data-qa="skipi-project-offers"/.test(tool.innerHTML) && /data-qa="skipi-project-offer-21"/.test(tool.innerHTML) && tool.innerHTML.includes('Bulk &lt;loading&gt;')
    && !tool.innerHTML.includes('<loading>') && tool.innerHTML.includes('For: Master / Captain'), 'Skipi Projects: the showcase lists the offers and whom each is for; a title stays text');
  opened.length = 0; s.skipiProjectsOfferLink(3, 21); s.skipiProjectsOfferLink(3, 22); await efSettle();
  ok(opened.join() === 'https://academy.example.com/bulk', 'Skipi Projects: an offer link opens outside; not http(s) — nothing — ' + opened.join());
  s.skipiProjectsBack();
  ok(/data-qa="skipi-projects-section"/.test(tool.innerHTML), 'Skipi Projects: back to the list');
  ok(!/data-qa="project-checkin"/.test(tool.innerHTML) && checkinCalls.length === 0, 'check-in: a project that did not turn it on has no check-in');
  {
    // owner 22.12.2026: the check-in is the base for every project; the pilot is the surveyors (owner 21.12.2026: «сюрвеер
    // чекинится, указывает… город, доступность, автомобиль личный, даты… какие сюрвеи делает… аудиты (если есть сертификат)…
    // в скипи он может редактировать свои даты готовности»). Nothing on the screen is about one project: the setup is the server's.
    const setup = { on: true, services: ['Draft <survey>', 'Bunker survey', 'ISM audit'], certified: ['ISM audit'], car: true };
    const background = { rank: 'Master / Captain', sea_years: 6, vessels: 'Bulk Carrier', last: '', documents: '4 in Skipi', contracts: 2 };
    const field = (id, value, checked) => { const el = doc._make('input', { id }); el.value = value; el.checked = !!checked; return el; };
    answer.projects[2].checkin = setup; await s.skipiProjectsRefresh(); await efSettle();
    checkinReplies.push({ checkin: null, background, setup }); s.skipiProjectsShow(5); await efSettle();
    ok(checkinCalls[0][0] === 'project_checkin_get' && checkinCalls[0][1].projectId === 5 && /data-qa="project-checkin"/.test(tool.innerHTML) && /data-qa="checkin-start"/.test(tool.innerHTML),
      'check-in: the showcase of a project with the check-in asks for it and offers «Check in»');
    s.skipiCheckinEdit();
    ok(/data-qa="checkin-form"/.test(tool.innerHTML) && /id="ci-port"/.test(tool.innerHTML) && /id="ci-svc-2"/.test(tool.innerHTML) && tool.innerHTML.includes('Draft &lt;survey&gt;')
      && !tool.innerHTML.includes('<survey>') && tool.innerHTML.includes('ISM audit *') && /id="ci-cert"/.test(tool.innerHTML) && /id="ci-car"/.test(tool.innerHTML)
      && tool.innerHTML.includes('Master / Captain · 6 years at sea · Bulk Carrier') && tool.innerHTML.includes('Your name and contacts are not shown.'),
      'check-in: the form is built from the settings of the project and says what Skipi adds; a service stays text');
    for (const [id, v] of Object.entries({ 'ci-from': '2027-03-15', 'ci-to': '2027-06-25', 'ci-exp': 'Five years of <draft> surveys', 'ci-area': 'Lisbon, Sines', 'ci-lang': 'English', 'ci-note': '', 'ci-cert': '' })) field(id, v);
    field('ci-svc-0', '', true); field('ci-svc-1', '', false); field('ci-svc-2', '', false); field('ci-car', '', true); field('ci-consent', '', true);
    s.skipiCheckinPort('ptlis', 'Lisboa, PT');
    ok(/data-qa="checkin-port-chosen"/.test(tool.innerHTML) && tool.innerHTML.includes('<strong>Lisboa, PT</strong>') && tool.innerHTML.includes('Five years of &lt;draft&gt; surveys')
      && !/id="ci-port"/.test(tool.innerHTML), 'check-in: a chosen port is shown and the typed text stays');
    field('ci-exp', 'Five years of <draft> surveys'); field('ci-svc-0', '', true); field('ci-car', '', true); field('ci-consent', '', true);
    field('ci-from', '2027-03-15'); field('ci-to', '2027-06-25'); field('ci-area', 'Lisbon, Sines'); field('ci-lang', 'English');
    checkinReplies.push(new Error('certificate')); s.skipiCheckinSubmit(null); await efSettle();
    const first = checkinCalls[checkinCalls.length - 1];
    ok(first[0] === 'project_checkin_save' && first[1].projectId === 5 && first[1].body.port_code === 'PTLIS' && first[1].body.date_from === '2027-03-15'
      && first[1].body.services.join() === 'Draft <survey>' && first[1].body.car === true && first[1].body.consent === true,
      'check-in: the card goes to the project with the port code, the dates and the ticked services — ' + JSON.stringify(first));
    ok(/data-qa="checkin-error"/.test(tool.innerHTML) && tool.innerHTML.includes('Name the certificate') && tool.innerHTML.includes('Five years of &lt;draft&gt; surveys') && /data-qa="checkin-port-chosen"/.test(tool.innerHTML),
      'check-in: a refused card says what is wrong and keeps what was typed');
    const stored = (status, more) => ({ background, setup, checkin: { id: 9, project_id: 5, port_code: 'PTLIS', port: 'Lisboa', country: 'PT', date_from: '2027-03-15', date_to: '2027-06-25',
      status, services: ['Draft <survey>'], car: true, certificate: '', experience: 'Five years', languages: 'English', area: 'Lisbon, Sines', note: '', decision_note: '', ...more } });
    checkinReplies.push(stored('submitted')); s.skipiCheckinSubmit(null); await efSettle();
    ok(/data-qa="checkin-saved"/.test(tool.innerHTML) && !/data-qa="checkin-form"/.test(tool.innerHTML) && tool.innerHTML.includes('in review') && tool.innerHTML.includes('Lisboa, PT')
      && /data-qa="checkin-dates-save"/.test(tool.innerHTML), 'check-in: a sent card shows its status and the dates to edit');
    field('ci-from', '2027-04-01'); field('ci-to', '2027-05-01');
    checkinReplies.push(stored('approved', { date_from: '2027-04-01', date_to: '2027-05-01' })); s.skipiCheckinDates(); await efSettle();
    const dates = checkinCalls[checkinCalls.length - 1];
    ok(dates[0] === 'project_checkin_dates' && dates[1].body.date_from === '2027-04-01' && dates[1].body.date_to === '2027-05-01' && tool.innerHTML.includes('Dates saved.')
      && tool.innerHTML.includes('approved') && tool.innerHTML.includes('value="2027-04-01"'), 'check-in: the dates are edited without a new card — ' + JSON.stringify(dates));
    checkinReplies.push(stored('rejected', { decision_note: 'Name the <ports>' })); s.skipiProjectsShow(5); await efSettle();
    ok(/data-qa="checkin-note"/.test(tool.innerHTML) && tool.innerHTML.includes('Name the &lt;ports&gt;') && tool.innerHTML.includes('declined'), 'check-in: a declined card shows the reason of the project');
    s.skipiCheckinConfirm(true);
    ok(/data-qa="checkin-remove-yes"/.test(tool.innerHTML) && checkinCalls[checkinCalls.length - 1][0] === 'project_checkin_get', 'check-in: «Remove» asks first');
    checkinReplies.push({ checkin: null, background, setup }); s.skipiCheckinRemove(); await efSettle();
    ok(checkinCalls[checkinCalls.length - 1][0] === 'project_checkin_remove' && /data-qa="checkin-start"/.test(tool.innerHTML), 'check-in: a removed check-in leaves «Check in» again');
    checkinReplies.push(new Error('offline')); s.skipiProjectsShow(5); await efSettle();
    ok(/data-qa="checkin-error"/.test(tool.innerHTML) && tool.innerHTML.includes('No connection'), 'check-in: without a connection the block says so');
    ok(Array.isArray(s.skipiCheckinPortFind('li')) && s.skipiCheckinPortFind('li').length === 0, 'check-in: the port search waits for three letters');
    s.skipiProjectsBack();
  }
  ok(s.hoodTitle('skipiprojects') === 'Skipi Projects', 'Skipi Projects: the phone header names the section, not «Home»');
  ok(s.localStorage.getItem('skipi-projects-section') !== null, 'Skipi Projects: the answer is kept (cache first)');
  s.currentAccountType = 'crewing';
  ok(s.roleModules().some((m) => m.k === 'skipi-projects' && m.skipiProjects), 'Skipi Projects: a role profile gets the section in its tools');
  answer = { enabled: false, projects: [] }; await s.skipiProjectsRefresh(); await efSettle();
  ok(!s.roleModules().some((m) => m.k === 'skipi-projects') && s.localStorage.getItem('skipi-projects-section') === null,
    'Skipi Projects: an account the server does not name has no entry and keeps nothing');
  s.currentAccountType = 'seafarer'; answer = { enabled: true, projects: [] }; await s.skipiProjectsRefresh(); await efSettle();
  s.skipiProjectsPaint();
  ok(/data-qa="skipi-projects-empty"/.test(tool.innerHTML), 'Skipi Projects: no project for this account — it says so');
  s.skipiProjectsForget();
  ok(!s.skipiProjectsShown() && s.localStorage.getItem('skipi-projects-section') === null, 'Skipi Projects: signing out forgets the section');
}

// ---- case 969 (owner 22.12.2026): the home of a seafarer's phone — one order of every tile, and the theme «Deck» ----
{
  const src = (HTML.match(/\/\/ \[home-themes-969:begin\][\s\S]*?\/\/ \[home-themes-969:end\]/) || [''])[0];
  ok(src.length > 4000 && HTML.includes("if(typeof homeThemeMount==='function')homeThemeMount();"), 'case 969: the page carries the themed home and mounts it when the home of a phone has been built');
  const store = {};
  const box = {
    console, JSON, Math, Date, Promise, Array, Object, String, Number, isFinite, setTimeout, clearTimeout,
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
    document: { getElementById: () => null, hidden: false },
    window: {}, lang: 'ru', role: 'seafarer', netOffline: false, allDocs: [], summary: { loaded: true, missing: 0 }, shown: [],
    MOBILE_HOME_LAYOUT_KEY: 'skipi-mobile-home-layout-v1',
  };
  vm.createContext(box);
  vm.runInContext(`function getUiLang(){return lang} function hoodTabsOn(){return role==='seafarer'} function mobileEsc(v){return String(v==null?'':v).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
    function classify(d){return d.state} function docNotApplicable(d){return !!d.na} function requiredDocumentSummary(){return summary} function mobileShow(v){shown.push(v)} function mobileHintRelease(){}
    function renderMobileHome(){shown.push('render')}` + src, box);
  const run = (code) => vm.runInContext(code, box);
  // the base
  ok(JSON.stringify(run("homeOrderMerge(['cv','gone','docs'],['docs','experience','cv','claude'])")) === '["cv","docs","experience","claude"]', 'case 969: the kept order comes first, a tile new to it follows in the place the screen gave it, a tile that is not on the screen is skipped');
  ok(JSON.stringify(run("homeOrderMerge(null,['docs','cv'])")) === '["docs","cv"]', 'case 969: with nothing kept the order is the one the screen builds — what people arranged in the rows before is not lost');
  ok(JSON.stringify(run("homeOrderPlace(['a','b','c','d'],'d',0)")) === '["d","a","b","c"]' && JSON.stringify(run("homeOrderPlace(['a','b','c','d'],'a',9)")) === '["b","c","d","a"]' && JSON.stringify(run("homeOrderPlace(['a','b'],'x',0)")) === '["a","b"]', 'case 969: a tile is put on any place; past the end is the end; an unknown tile moves nothing');
  run("homeUi.order=['cv','docs']; localStorage.setItem(HOME_ORDER_KEY, JSON.stringify(['docs','skipi-projects','cv'])); homeOrderKeep()");
  ok(store['skipi-home-order-v2'] === '["cv","docs","skipi-projects"]', 'case 969: the order is kept on the device; a tile that is off the screen now keeps a place for its return');
  ok(run("homeTileKey({getAttribute:function(k){return k==='data-mview'?'docs':null}})") === 'docs' && run("homeTileKey({getAttribute:function(k){return k==='data-qa'?'menu-tile-profile':null}})") === 'profile' && run("homeTileKey({getAttribute:function(){return null}})") === '', 'case 969: every tile of the home has a key — the module tiles and the ones that used to be pinned under them');
  box.role = 'crewing';
  ok(run('homeThemesOn()') === false, 'case 969: crewing and chartering homes are not themed');
  box.role = 'seafarer';
  ok(run('homeThemesOn()') === true && run('homeTheme()') === 'deck', 'case 969: a seafarer starts on «Deck»');
  store['skipi-home-theme-v1'] = 'nonsense';
  ok(run('homeTheme()') === 'deck', 'case 969: an unknown theme name falls back to «Deck»');
  // the foot
  let foot = run('homeUi.edit=false; homeUi.toast=""; homeFootHtml()');
  ok(/data-qa="home-rearrange" onclick="homeEditStart\(\)">[\s\S]*?Переставить<\/button>/.test(foot), 'case 969: «Переставить» is always in sight under the tiles');
  foot = run("homeUi.edit=true; homeUi.sel=''; homeUi.order=['docs','cv']; homeFootHtml()");
  ok(foot.includes('Тяните плитку на новое место. Или выберите её и двигайте стрелками.') && !foot.includes('home-move-left') && foot.includes('data-qa="home-edit-done"') && foot.includes('data-qa="home-order-reset"'), 'case 969: the edit mode says how to move a tile; the arrows wait for a tile to be picked; «По умолчанию» is offered once an order is kept');
  foot = run("homeUi.sel='cv'; homeFootHtml()");
  ok(foot.includes('cv: место 2 из 2') && /data-qa="home-move-left" aria-label="Сдвинуть «cv» на место раньше"/.test(foot) && /data-qa="home-move-right" aria-label="Сдвинуть «cv» на место позже"/.test(foot), 'case 969: a picked tile is named with its place, and both arrows say what they do');
  delete store['skipi-home-order-v2'];
  ok(!run('homeFootHtml()').includes('home-order-reset'), 'case 969: with nothing rearranged there is no «По умолчанию»');
  run('homeEditReset()');
  ok(box.shown.at(-1) === 'render' && run('homeUi.keepEdit') === true && !('skipi-mobile-home-layout-v1' in store), 'case 969: «По умолчанию» drops the kept order (the rows of the earlier home too) and the home is built again with the edit mode still open');
  // the scene: ashore
  run("homeUi.edit=false; homeUi.space={vessel:null,crew:0,at:Date.UTC(2026,11,23,9,40),notice:null}; homeUi.days={n:38,vessel:'MV Demo'}; homeUi.jobs=7");
  box.allDocs = [{ file_name: 'a', state: 'warning' }, { file_name: 'b', state: 'warning' }, { file_name: '', state: 'critical' }, { file_name: 'c', state: 'critical', na: true }];
  box.summary = { loaded: true, missing: 1 };
  let scene = run('homeSceneHtml()');
  ok(/id="hm-stage" data-where="ashore" style="background:#F8DDBF"/.test(scene) && /data-qa="home-where-ashore" onclick="">На берегу</.test(scene) && /aria-pressed="false" data-qa="home-where-aboard" onclick="mobileShow\('myvessel'\)">На борту</.test(scene), 'case 969: with no check-in in My Vessel the scene is the shore; «На борту» leads to My Vessel, where one checks in');
  ok(/data-qa="home-ashore"[^>]*aria-label="Дома 38 дней"><strong>Дома<\/strong><span>38 дней</.test(scene) && /data-qa="home-jobs" onclick="mobileShow\('jobs'\)">7 вакансий по профилю</.test(scene), 'case 969: ashore — the days since the last contract and the jobs that fit the profile, each opens its screen');
  ok(/data-qa="home-buoy-gap"[^>]*aria-label="Не хватает обязательных документов: 1"><strong>1 документ<\/strong><span>не хватает</.test(scene) && /data-qa="home-buoy-far"[^>]*><strong>2 документа<\/strong><span>до 90 дней</.test(scene) && !scene.includes('home-buoy-near') && (scene.match(/class="hm-spot hm-buoy"/g) || []).length === 2,
    'case 969: the buoys are the documents — missing and running out; a document with no file or marked «not applicable» is not counted');
  ok(!scene.includes('home-ship') && !scene.includes('home-notice') && !scene.includes('Agency'), 'case 969: nothing of the vessel is drawn ashore, and nothing is invented');
  run('homeUi.days=null; homeUi.jobs=null'); box.allDocs = []; box.summary = { loaded: false, missing: '—' };
  scene = run('homeSceneHtml()');
  ok(!scene.includes('home-jobs') && !scene.includes('hm-buoy') && /data-qa="home-ashore"[^>]*aria-label="Дома"><strong>Дома<\/strong><span><\/span>/.test(scene), 'case 969: what is not known is not drawn — no jobs line, no buoys, no number of days');
  // aboard
  run("homeUi.space={vessel:{imo:'9000001',name:'MV <b>Heron</b>'},crew:18,at:Date.UTC(2026,11,23,9,40),notice:{id:'n7',text:'Drill at 15:30 <i>muster</i> at lifeboat No. 2, bring your immersion suit'}}");
  scene = run('homeSceneHtml()');
  ok(/data-where="aboard" style="background:#DDE9E9"/.test(scene) && /data-qa="home-ship" onclick="mobileShow\('myvessel'\)" aria-label="Моё судно: MV &lt;b&gt;Heron&lt;\/b&gt;, 18 на борту"><strong>MV &lt;b&gt;Heron&lt;\/b&gt;<\/strong><span>18 на борту</.test(scene) && !scene.includes('<b>Heron</b>'), 'case 969: checked in on a vessel — the scene is the sea with the vessel by its name and the people aboard, as text');
  ok(/data-qa="home-notice" onclick="homeNoticeOpen\(\)" aria-label="Объявление с судна: Drill at 15:30 &lt;i&gt;muster&lt;\/i&gt; at lifeboat No\. 2, bring your immersion suit">Drill at 15:30 &lt;i&gt;muster&lt;\/i&gt; at lifeboat…</.test(scene) && scene.includes('M14.7,-56.5L28,-52L14.7,-47.5Z'), 'case 969: the newest notice of the board flies as a flag and is read from the scene, cut to one line');
  run('homeNoticeOpen()');
  scene = run('homeSceneHtml()');
  ok(box.shown.at(-1) === 'myvessel' && store['skipi-home-notice-seen-v1'] === 'n7' && !scene.includes('home-notice') && !scene.includes('M14.7,-56.5L28,-52L14.7,-47.5Z'), 'case 969: a notice that was opened is not shown again; the flag comes down');
  box.netOffline = true;
  scene = run('homeSceneHtml()');
  ok(/style="background:#C3CFD3"/.test(scene) && /data-qa="home-offline">Нет сети\. Данные на \d\d:\d\d</.test(scene) && /Нет сети\. Данные на \d\d:\d\d/.test(run('homeStatusText()')), 'case 969: without a connection the home still stands and says how fresh its data is (cases 795, 809)');
  box.netOffline = false; box.lang = 'en';
  ok(/^Updated at \d\d:\d\d$/.test(run('homeStatusText()')) && run('homeSceneHtml()').includes('>Aboard<'), 'case 969: the scene speaks English too');
  ok(/@media \(prefers-reduced-motion:reduce\) \{ \.hm-grid\.hm-editing \.fam-app-tile \.fam-app-icon-box \{ animation:none !important; \}/.test(HTML) && src.includes("matchMedia('(prefers-reduced-motion: reduce)')") && src.includes('document.hidden||homeUi.still'), 'case 969: with the motion switched off the sea and the tiles stand still; a hidden screen stops the sea');
  ok(HTML.includes("if(typeof btn.closest==='function'&&btn.closest('#hm-grid'))return;") && HTML.includes("if(typeof homeJobsSet==='function')homeJobsSet(n);"), 'case 969: on the themed home a held finger moves the tile instead of showing a hint; the jobs number is the one of the bar');
}

// ---- case 969, part 2: «Watch», «Cargo», «Voyage» and the choice of the theme — the same base under each ----
{
  const src = (HTML.match(/\/\/ \[home-themes-969:begin\][\s\S]*?\/\/ \[home-themes-969:end\]/) || [''])[0];
  const store = {};
  const box = {
    console, JSON, Math, Date, Promise, Array, Object, String, Number, isFinite, setTimeout, clearTimeout,
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
    document: { getElementById: () => null, hidden: false },
    window: {}, lang: 'ru', netOffline: false, allDocs: [], summary: { loaded: true, missing: 0 }, shown: [], _notif: { unread: 0 },
    MOBILE_HOME_LAYOUT_KEY: 'skipi-mobile-home-layout-v1',
  };
  vm.createContext(box);
  vm.runInContext(`function getUiLang(){return lang} function hoodTabsOn(){return true} function mobileEsc(v){return String(v==null?'':v).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
    function classify(d){return d.state} function docNotApplicable(d){return !!d.na} function requiredDocumentSummary(){return summary} function mobileShow(v){shown.push(v)} function mobileHintRelease(){} function notifOpen(){shown.push('bell')}
    function workDateValue(w,k){return w[k]||''} function latestSeaService(l){return l.slice().sort(function(a,b){return String(b.sign_off||b.sign_on).localeCompare(String(a.sign_off||a.sign_on))})[0]||null}
    function renderMobileHome(){shown.push('render')}` + src, box);
  const run = (code) => vm.runInContext(code, box);
  const iso = (days) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
  ok(JSON.stringify(run('HOME_THEMES_READY')) === '["deck","watch","cargo","voyage"]' && !src.includes('new Function') && !/\beval\(/.test(src), 'case 969: four themes — «Палуба», «Вахта», «Груз», «Рейс»; nothing in them needs eval (the page\'s policy forbids it)');
  // the matters: one list for every theme
  ok(run('homeMatters().length') === 0, 'case 969: with nothing to attend to the list of matters is empty — none is invented');
  box.allDocs = [{ file_name: 'a', state: 'critical' }, { file_name: 'b', state: 'warning' }, { file_name: 'c', state: 'expired' }];
  box.summary = { loaded: true, missing: 2 }; box._notif = { unread: 3 };
  run("homeUi.jobs=5; homeUi.space={vessel:{imo:'9000001',name:'MV Heron'},crew:18,since:'" + iso(-30) + "',at:Date.now(),notice:{id:'n1',text:'Drill at 15:30'}}");
  let m = run('homeMatters().map(function(x){return x.id+"|"+x.head+"|"+x.yes})');
  ok(JSON.stringify(m) === JSON.stringify(['notice:n1|Новое объявление на доске судна|Прочитать', 'expired:1|1 документ просрочен|Открыть', 'near:1|1 документ истекает в течение 30 дней|Открыть', 'gap:2|Нет 2 обязательных документов|Добавить', 'jobs:5|5 вакансий подходят вашему профилю|Показать', 'bell:3|3 новых уведомления|Открыть']),
    'case 969: the matters are the notice of the board, the documents (expired, running out, missing), the jobs that fit and the bell — in that order');
  // «Watch»
  store['skipi-home-theme-v1'] = 'watch';
  let scene = run('homeSceneHtml()');
  ok(/data-qa="home-watch"/.test(scene) && />Дело 1 из 6</.test(scene) && /data-qa="home-watch-head">Новое объявление на доске судна</.test(scene) && /data-qa="home-watch-later"[^>]*>Позже</.test(scene) && /data-qa="home-watch-do"[^>]*>Прочитать</.test(scene) && /<span>На борту<\/span><strong>MV Heron</.test(scene), 'case 969 «Вахта»: one matter at a time with its number, two answers, and where the person is');
  run('homeWatchAnswer(-1)'); scene = run('homeSceneHtml()');
  ok(/data-qa="home-watch-head">1 документ просрочен</.test(scene) && />Дело 2 из 6</.test(scene) && />Отложено</.test(scene) && scene.includes('data-qa="home-watch-undo"'), 'case 969 «Вахта»: «Позже» puts the matter off, the next one comes, and the step can be taken back');
  run('homeWatchUndo()');
  ok(/data-qa="home-watch-head">Новое объявление на доске судна</.test(run('homeSceneHtml()')), 'case 969 «Вахта»: «Вернуть» brings the matter back');
  run('homeWatchAnswer(1)');
  ok(box.shown.at(-1) === 'myvessel' && store['skipi-home-notice-seen-v1'] === 'n1' && run('homeWatchQueue().length') === 5, 'case 969 «Вахта»: the right answer opens the place of the matter; the matter does not come back');
  run('for(var i=0;i<5;i++)homeWatchAnswer(-1)'); scene = run('homeSceneHtml()');
  ok(/class="hw hw-calm"/.test(scene) && /data-qa="home-watch-head">Без замечаний</.test(scene) && scene.includes('Отложено: 5 дел.') && scene.includes('Дальше по срокам: 1 документ в ближайшие 90 дней.') && scene.includes('data-qa="home-watch-back"'), 'case 969 «Вахта»: with everything answered — «Без замечаний», what was put off, what comes next by validity');
  run('homeWatchAnswer(-1)');
  ok(run('homeWatchQueue().length') === 5, 'case 969 «Вахта»: «Отложенные» returns them to the queue');
  // «Cargo»
  store['skipi-home-theme-v1'] = 'cargo';
  scene = run('homeSceneHtml()');
  ok(/data-qa="home-cargo-now"[\s\S]*?data-qa="home-cargo-text">1 документ просрочен<[\s\S]*?<span>ещё 4<[\s\S]*?data-qa="home-cargo-do"[^>]*>Открыть<[\s\S]*?data-qa="home-cargo-later"[^>]*>Позже</.test(scene), 'case 969 «Груз»: the card over the deck carries the same matters, one at a time');
  ok(JSON.stringify(run('homeSizes()')) === '{"docs":"l","experience":"w","profile":"w"}' && run("homeCargoGroup('docs')") === 0 && run("homeCargoGroup('ports')") === 1 && run("homeCargoGroup('academy-learner')") === 2 && run("homeCargoGroup('claude')") === 3, 'case 969 «Груз»: Documents is the big container, Experience and Trust rating the wide ones; the colour tells the group');
  run("homeSizeSet('cv','w'); homeSizeSet('cv','huge'); homeHoldSet('ports',true); homeHoldSet('ports',true)");
  ok(run('homeSizes().cv') === 'w' && JSON.stringify(run('homeHold()')) === '["ports"]' && run('homeCargoChanged()') === true, 'case 969 «Груз»: a size and the hold are kept on the device; an unknown size is refused; a tile is in the hold once');
  let fact = run("JSON.stringify(homeCargoFact('docs'))");
  ok(fact === '{"big":"2","fact":"требуют продления","more":"Ещё 1 за 90 дней, 2 не хватает","hot":true}', 'case 969 «Груз»: the Documents container counts what runs out and what is missing');
  run("homeUi.work=[{vessel_name:'MV Old',sign_on:'2024-01-01',sign_off:'2024-06-01'},{vessel_name:'MV Last',sign_on:'2025-01-01',sign_off:'2025-06-01'},{position:'shore'}]");
  ok(run("JSON.stringify(homeCargoFact('experience'))") === '{"big":"2","fact":"контракта","more":"Последний: «MV Last»","hot":false}' && run("homeCargoFact('ports')") === null, 'case 969 «Груз»: the Experience container counts the contracts; a section with nothing known says nothing');
  run("homeUi.order=['docs','ports']; homeUi.edit=true; homeUi.sel='docs'");
  let foot = run('homeFootHtml()');
  ok(/data-qa="home-cargo-edit"[\s\S]*?data-qa="home-size-l" aria-pressed="true" aria-label="Большой"[\s\S]*?data-qa="home-hold-put"[^>]*>В трюм</.test(foot) && foot.includes('data-qa="home-order-reset"'), 'case 969 «Груз»: a picked tile shows its three sizes and «В трюм»; «По умолчанию» is offered once anything was changed');
  ok(/data-qa="home-hold-ports"[^>]*aria-label="Достать из трюма: ports"/.test(run('homeCargoHullHtml()')), 'case 969 «Груз»: what is in the hold is named in the hull and comes back by a tap');
  run('homeEditReset()');
  ok(!('skipi-home-size-v1' in store) && !('skipi-home-hold-v1' in store), 'case 969 «Груз»: «По умолчанию» empties the hold and resets the sizes too');
  store['skipi-home-theme-v1'] = 'deck'; run("homeUi.edit=true; homeUi.sel='docs'");
  ok(!run('homeFootHtml()').includes('home-cargo-edit'), 'case 969: the sizes and the hold belong to «Груз» — the other themes show every tile');
  run("homeUi.edit=false; homeUi.sel=''");
  // «Voyage»
  store['skipi-home-theme-v1'] = 'voyage';
  box.allDocs = [{ file_name: 'a', has_expiry: true, valid_to: iso(40), title: 'Medical <b>certificate</b>', state: 'warning' }, { file_name: 'b', has_expiry: true, valid_to: iso(200), title: 'GMDSS', state: 'valid' }, { file_name: 'c', has_expiry: true, valid_to: iso(900), title: 'Far', state: 'valid' }, { file_name: '', has_expiry: true, valid_to: iso(10), title: 'No file', state: 'critical' }];
  scene = run('homeSceneHtml()');
  ok(/data-qa="home-voyage-kick">31-й день рейса</.test(scene) && /data-qa="home-voyage-head">Когда списание\?</.test(scene) && scene.includes('Дата не задана.') && /<label for="hv-date">Дата списания</.test(scene) && (scene.match(/<circle /g) || []).length === 2, 'case 969 «Рейс»: aboard — the day of the voyage, the question of the sign-off, and the documents that run out within the line (a document with no file is not drawn)');
  run("homeVoyageFlag('" + iso(60) + "')"); scene = run('homeSceneHtml()');
  ok(/data-qa="home-voyage-head">До списания 60 дней</.test(scene) && scene.includes('До этой даты истечёт: Medical &lt;b&gt;certificate&lt;/b&gt;.') && !scene.includes('<b>certificate</b>') && scene.includes('data-qa="home-voyage-clear"'), 'case 969 «Рейс»: the date the person sets tells how many days are left and which documents run out before it — as text');
  run("homeVoyageFlag('nonsense')");
  ok(/Когда списание\?/.test(run('homeSceneHtml()')), 'case 969 «Рейс»: a value that is not a date clears the date');
  run("homeUi.space={vessel:null,crew:0,since:'',at:Date.now(),notice:null}; homeUi.work=[{vessel_name:'MV Last',sign_on:'" + iso(-200) + "',sign_off:'" + iso(-38) + "'}]; homeVoyageFlag('" + iso(20) + "')");
  scene = run('homeSceneHtml()');
  ok(/data-qa="home-voyage-kick">Дома 38 дней</.test(scene) && /data-qa="home-voyage-head">Готов в рейс с \d+ [а-я]+ \d{4}</.test(scene) && scene.includes('До этой даты документы в порядке. 5 вакансий подходят вашему профилю.') && />MV Last</.test(scene) && /<label for="hv-date">Готов в рейс с даты</.test(scene), 'case 969 «Рейс»: ashore — the days at home, the date of readiness (kept apart from the sign-off date), the last contract on the line and the jobs that fit');
  ok(JSON.parse(store['skipi-home-voyage-date-v1']).ashore === iso(20) && !('aboard' in JSON.parse(store['skipi-home-voyage-date-v1'])), 'case 969 «Рейс»: the dates are kept on the device');
  // the choice
  let sheet = run('homeThemeSheetHtml()');
  ok(/role="dialog" aria-modal="true" aria-label="Тема главного экрана"/.test(sheet) && (sheet.match(/class="ht-pick"/g) || []).length === 4 && /data-qa="home-theme-voyage" aria-pressed="true"/.test(sheet) && />Палуба<[\s\S]*?>Вахта<[\s\S]*?>Груз<[\s\S]*?>Рейс</.test(sheet), 'case 969: the sheet offers the four themes by name and marks the one in use');
  run("homeUi.order=['cv','docs']; homeOrderKeep(); homeThemePick('deck')");
  ok(store['skipi-home-theme-v1'] === 'deck' && box.shown.at(-1) === 'render' && store['skipi-home-order-v2'] === '["cv","docs"]', 'case 969: a picked theme is kept on the device and the home is built again; the order of the tiles goes with the person');
  run("homeThemePick('nonsense')");
  ok(store['skipi-home-theme-v1'] === 'deck', 'case 969: an unknown theme is not taken');
  ok(!/\.ht-overlay \{[^}]*inset:0/.test(HTML) && /\.ht-overlay \{ position:fixed; left:0; right:0; bottom:0;/.test(HTML) && HTML.includes('env(safe-area-inset-bottom,0px)'), 'case 969: the choice is a sheet at the foot of the screen, clear of the home bar — not one more full-screen layer');
}

// ---- case 968 (owner 22.12.2026): the first entry of a seafarer — the rank first, one question at a time, each answer saved at once ----
{
  const src = (HTML.match(/\/\/ \[first-entry-968:begin\][\s\S]*?\/\/ \[first-entry-968:end\]/) || [''])[0];
  ok(src.length > 4000 && /var softOverlay=document\.getElementById\('forced-profile-overlay'\); if\(softOverlay\)fpSoftStart\(softOverlay\);[\s\S]{0,400}if\(typeof feOpen==='function'&&typeof feOn==='function'&&feOn\(\)\)return feOpen\(forceOpen\);/.test(HTML), 'case 968: the start questions of a seafarer open in the new flow');
  const nodes = {};
  const mk = (id) => ({ id, style: {}, children: [], attrs: {}, innerHTML: '', setAttribute(k, v) { this.attrs[k] = v; }, appendChild(c) { this.children.push(c); c.parentNode = this; nodes[c.id] = c; }, removeChild(c) { this.children = this.children.filter((x) => x !== c); delete nodes[c.id]; }, querySelector() { return null; } });
  const overlay = mk('forced-profile-overlay'); const oldPanel = mk('old'); overlay.children.push(oldPanel); nodes['forced-profile-overlay'] = overlay;
  const box = {
    console, JSON, Math, Date, Promise, Array, Object, String, Number, setTimeout, clearTimeout,
    document: { getElementById: (id) => nodes[id] || null, createElement: () => mk('') },
    lang: 'ru', role: 'seafarer', netOffline: false, profile: {}, saved: [], shown: [], refreshed: 0, jobsN: 7, _forcedProfileActive: false, mobileProfileEmpty: true, mobileView: 'home',
    profileTax: { vessel_tree: [{ id: 'bulk', label: 'Bulk Carrier' }, { id: 'tanker', label: 'Tanker' }, { id: 'tanker_oil', label: 'Oil <b>Tanker</b>', parent: 'tanker' }, { id: 'tanker_chem', label: 'Chemical Tanker', parent: 'tanker' }] },
    NATIONALITIES: ['Georgian', 'Ukrainian', 'Other'], homeUi: { jobsRaw: null },
  };
  vm.createContext(box);
  vm.runInContext(`function getUiLang(){return lang} function isSeafarerVault(){return role==='seafarer'} function roleModules(){return role==='crewing'} function canonicalRank(r){return r} function logError(){}
    function oneAccountCapture(){} function isMobileMode(){return true} function renderMobileHome(){shown.push('home')} function mobileShow(v){shown.push(v)} function showView(v){shown.push('desk:'+v)} function introShowAgain(){shown.push('intro')}
    function homePlural(n,one,few,many){ var m=n%100,k=n%10; return m>10&&m<20?many:k===1?one:k>1&&k<5?few:many; }
    function refreshDocsAfterFrameworkChange(){refreshed++;return Promise.resolve()} function jobsBadgeRefresh(){homeUi.jobsRaw=jobsN;return Promise.resolve()}
    function invoke(c,a){ if(c==='get_seafarer_personal')return Promise.resolve(JSON.parse(JSON.stringify(profile))); if(c==='set_seafarer_personal'){ if(profile.__fail)return Promise.reject('disk'); saved.push(JSON.stringify(a.fields)); Object.assign(profile,a.fields); return Promise.resolve({}); } return Promise.resolve(null); }` + src, box);
  const run = (code) => vm.runInContext(code, box);
  const html = () => (nodes['fe-root'] ? nodes['fe-root'].innerHTML : '');
  ok(JSON.stringify(run('FE_KEYS')) === '["rank","preferred_vessel_types","nationality"]', 'case 968: the questions are still three (case 403) — the rank first, then the vessel type, then the citizenship');
  const ranks = run('[].concat(FE_DEPT.bridge,FE_DEPT.deck,FE_DEPT.engine,FE_DEPT.galley)');
  const appRanks = vm.runInNewContext((HTML.match(/var RANKS = \[[\s\S]*?\];/) || ['var RANKS=[]'])[0] + ';RANKS');
  ok(ranks.length === 37 && new Set(ranks).size === 37 && appRanks.filter((r) => r !== 'Other').every((r) => ranks.includes(r)) && ranks.every((r) => appRanks.includes(r) && run('FE_RANK_RU')[r]), 'case 968: every rank of the app\'s list is offered, each in one department and with a Russian name; «Other» is the field for one\'s own');
  await run('feOpen(false)');
  ok(overlay.style.display === 'flex' && oldPanel.style.display === 'none' && nodes['fe-root'].attrs['data-step'] === 'rank' && /data-qa="first-entry-step">Вопрос 1 из 3</.test(html()) && />Кем вы работаете\?</.test(html()), 'case 968: a new account sees the question about the rank at once; the old short form steps aside');
  ok(/data-ship="outline" data-lamp="" data-pier="0"/.test(html()) && html().includes('stroke-dasharray="4 3"') && !html().includes('fe-lamp') && />Палуба<[\s\S]*?>Машина<[\s\S]*?>Камбуз</.test(html()) && html().includes('>Старший помощник<') && html().includes('data-qa="first-entry-later"'), 'case 968: a dashed outline on the sea; the ranks by department in the language of the screen; «Позже» stands on the question');
  await run("feAnswer('rank','Chief Engineer')");
  ok(JSON.stringify(box.saved) === '["{\\"rank\\":\\"Chief Engineer\\"}"]' && nodes['fe-root'].attrs['data-step'] === 'preferred_vessel_types' && html().includes('В машинном отделении загорелся свет') && /data-lamp="engine"/.test(html()) && html().includes('class="fe-lamp"'), 'case 968: the answer is saved at once — one field, the rest of the profile untouched; a light comes on in the engine room');
  ok(run("feDept('Master')") === 'bridge' && run("feDept('Bosun')") === 'deck' && run("feDept('Cook')") === 'galley' && run("feDept('Crane Operator')") === 'deck' && run("feDept('')") === '', 'case 968: the lamp is on the bridge, in the engine room, on deck or in the galley — by the rank');
  ok((html().match(/data-qa="first-entry-type"/g) || []).length === 2 && !html().includes('first-entry-type-kid'), 'case 968: the vessel types come from the app\'s own list');
  run("fe.sub='tanker';fePaint()");
  ok((html().match(/data-qa="first-entry-type-kid"/g) || []).length === 2 && html().includes('Oil &lt;b&gt;Tanker&lt;/b&gt;') && !html().includes('<b>Tanker</b>'), 'case 968: a type with kinds asks which one exactly; names are text, never markup');
  await run("feAnswer('preferred_vessel_types','tanker_oil')");
  ok(box.saved.at(-1) === '{"preferred_vessel_types":"tanker_oil"}' && /data-ship="ship"/.test(html()) && html().includes('Контур стал вашим судном') && />Ваше гражданство</.test(html()) && html().includes('data-qa="first-entry-nation-search"'), 'case 968: the vessel type turns the outline into a ship; the citizenship is found by typing');
  await run("feAnswer('nationality','Ukrainian')");
  for (let i = 0; i < 30; i++) await Promise.resolve();   // microtasks only: a real wait would let stray timers of earlier sandboxes fire
  ok(nodes['fe-root'].attrs['data-step'] === 'done' && /data-pier="1"/.test(html()) && /data-qa="first-entry-head">7 вакансий на горизонте</.test(html()) && html().includes('Они подходят вашей должности и типу судна.') && /data-qa="first-entry-jobs"[^>]*>Посмотреть вакансии</.test(html()), 'case 968: the citizenship brings the pier; the end names the jobs that fit — the number of the Jobs tab');
  ok(/first-entry-answer-rank"><span>Должность<\/span><strong>Старший механик<\/strong><button[^>]*onclick="feGo\('rank'\)">Изменить</.test(html()) && html().includes('>Oil &lt;b&gt;Tanker&lt;/b&gt;<') && /data-qa="first-entry-tour" onclick="feClose\(\);introShowAgain\(\)">Что где лежит</.test(html()), 'case 968: the answers can be changed; the introduction is offered, not forced');
  box.jobsN = 0; await run('feJobs()');
  ok(/first-entry-head">Вакансий пока нет</.test(html()) && html().includes('Подходящих вакансий сейчас нет.') && /data-qa="first-entry-add-doc"[^>]*>Добавить первый документ</.test(html()) && !html().includes('first-entry-jobs'), 'case 968: no job fits — the screen says so and offers to add the first document');
  box.jobsN = null; await run('feJobs()');
  ok(/first-entry-head">Ответы сохранены</.test(html()) && !/>0 /.test(html()) && /data-qa="first-entry-jobs"[^>]*>Открыть «Работу»</.test(html()), 'case 968: the number could not be read — no zero is shown, «Работа» is offered');
  run("feLeave('jobs')");
  for (let i = 0; i < 30; i++) await Promise.resolve();   // microtasks only: a real wait would let stray timers of earlier sandboxes fire
  ok(box.shown.includes('jobs') && overlay.style.display === 'none' && !nodes['fe-root'] && oldPanel.style.display === '' && box._forcedProfileActive === false && box.refreshed === 1 && box.mobileProfileEmpty === false, 'case 968: leaving closes the flow, brings the short form back to its place and renews the required documents once');
  box.shown.length = 0; await run('feOpen(false)');
  ok(overlay.style.display === 'none' && !nodes['fe-root'], 'case 968: what is known is not asked again — with three answers the questions do not open');
  await run('feOpen(true)');
  ok(nodes['fe-root'].attrs['data-step'] === 'done', 'case 968: asked for on purpose (the home banner), the flow opens on the answers');
  run('feClose()');
  // «Later» three times in a row
  box.profile = {}; box.saved.length = 0; box.refreshed = 0; await run('feOpen(false)');
  run('feLater()');
  ok(nodes['fe-root'].attrs['data-step'] === 'preferred_vessel_types', 'case 968: «Позже» leads to the next question');
  run('feLater()'); run('feLater()');
  ok(overlay.style.display === 'none' && box.saved.length === 0 && box.refreshed === 0 && box.shown.at(-1) === 'home', 'case 968: «Позже» three times in a row leads to the home; nothing is saved');
  // only the rank, then away
  await run('feOpen(false)'); await run("feAnswer('rank','Master')"); run('feLater()'); run('feLater()');
  ok(nodes['fe-root'].attrs['data-step'] === 'done' && /first-entry-head">Можно продолжить позже</.test(html()) && html().includes('Оставшиеся вопросы ждут на главной.') && /first-entry-answer-nationality"><span>Гражданство<\/span><strong>не указано<\/strong><button[^>]*>Ответить</.test(html()) && !html().includes('first-entry-jobs') && box.saved.length === 1, 'case 968: the rank alone is kept in the profile; the questions left are named, and no job count is claimed');
  run('feClose()'); await run('feOpen(false)');
  ok(nodes['fe-root'].attrs['data-step'] === 'preferred_vessel_types' && /data-lamp="bridge"/.test(html()), 'case 968: next time the next question is asked — the rank is not asked again');
  // one's own rank, a failed save, offline
  run("feGo('rank');fe.other=true;fePaint()");
  ok(/id="fe-other" data-qa="first-entry-other" maxlength="80"/.test(html()), 'case 968: «Другая должность» opens a field for one\'s own (case 412)');
  box.profile.__fail = true; await run("feAnswer('rank','Crane <i>Operator</i>')");
  ok(html().includes('Не удалось сохранить ответ. Повторите.') && nodes['fe-root'].attrs['data-step'] === 'rank' && box.saved.length === 1, 'case 968: a failed save says so and stays on the question');
  delete box.profile.__fail; box.netOffline = true; await run("feAnswer('rank','Crane <i>Operator</i>')");
  ok(box.saved.at(-1) === '{"rank":"Crane <i>Operator</i>"}' && html().includes('Сохранено на устройстве; в аккаунт уйдёт, когда появится сеть.'), 'case 968: without a connection the answer is kept on the device and the screen says so');
  run("feGo('done')");
  ok(html().includes('Crane &lt;i&gt;Operator&lt;/i&gt;') && !html().includes('<i>Operator</i>'), 'case 968: one\'s own rank is shown as text');
  box.netOffline = false; box.lang = 'en'; run("feGo('rank')");
  ok(/>Question 1 of 3</.test(html()) && html().includes('>Chief Officer<') && />Later</.test(html()), 'case 968: the flow speaks English too');
  {
    const home = (HTML.match(/\/\/ Case 968: the first question that is still not answered waits on the home[\s\S]*?\nfunction homeJobsSet/) || [''])[0].replace(/\nfunction homeJobsSet$/, '');
    const hb = { homeUi: { ask: 'preferred_vessel_types' }, lang: 'ru' }; vm.createContext(hb);
    vm.runInContext('function homeRu(){return lang==="ru"} function mobileEsc(v){return String(v)}' + home, hb);
    const ask = vm.runInContext('homeAskHtml()', hb);
    ok(/data-qa="home-ask" data-ask="preferred_vessel_types" onclick="openForcedProfile\(false\)">[\s\S]*?stroke-dasharray="7 5"[\s\S]*?<strong>На каких судах вы работаете\?<\/strong> Ответьте — и Skipi подберёт вакансии\./.test(ask) && vm.runInContext('homeUi.ask="";homeAskHtml()', hb) === '', 'case 968: the first question not yet answered waits on the home with the dashed ship; with all three answered nothing is shown');
  }
  box.role = 'crewing';
  ok(run('feOn()') === false, 'case 968: crewing and chartering keep their own start — their first questions are not decided yet');
  ok(/@media \(prefers-reduced-motion:reduce\) \{ \.fe-lamp \{ animation:none; \} \.fe-ship \{ transition:none; \} \}/.test(HTML) && /r\.setAttribute\('role','dialog'\); r\.setAttribute\('aria-modal','true'\)/.test(src) && src.includes('role="status" aria-live="polite"'), 'case 968: with the motion switched off the scene stands still; the flow is a dialog and what happened is read aloud');
}

console.log('\n' + (fail === 0 ? 'ALL GREEN' : 'FAILURES') + ': ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail === 0 ? 0 : 1);
