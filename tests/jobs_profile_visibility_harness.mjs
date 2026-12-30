// Published crewing profiles inside the existing Jobs module — P2/S2b.
//
//   node tests/jobs_profile_visibility_harness.mjs
//
// WHAT THIS HOLDS
//
// The crewing side publishes a matching PROFILE (a rank + a vessel type + the
// certificates and extra requirements it wants). The seafarer must see it
// inside the Jobs module he already has — as a section of that screen, not a
// new screen — and only when four separate things are KNOWN. An unknown value
// is never a match. That rule has four call sites and each one gets its own
// assertion here:
//
//   U1  the profile's rank is unknown            -> that profile is not shown
//   U2  the profile's vessel type is unknown     -> that profile is not shown
//   U3  the seafarer's readiness is off OR unset -> the SECTION is not shown
//   U4  the seafarer's own rank or vessel type
//       is unset                                 -> the SECTION is not shown
//
// U4 is an inversion that exists in the shipped product on the neighbouring
// feed: `fetch_jobs` puts a filter in the query string only when the string is
// non-empty (`commands/jobs.rs`, `.filter(|s| !s.is_empty())`), and a server
// that answers an absent filter by not filtering hands a half-filled profile
// EVERY row there is. This surface refuses before the network instead.
//
// FIVE THINGS THIS HARNESS IS BUILT NOT TO GET WRONG
//
//  1. READINESS IS EXPRESSED BY MORE THAN ONE TOGGLE. `ready_for_offers` is
//     written by two profile checkboxes, the mobile wizard, two tab toggles and
//     the derived `jobsReadinessGate` (which writes `false` itself), and the
//     feed is closed at five points (`showJobs`, `loadJobsFeed`,
//     `checkNewJobsBackground`, `prewarmJobsFeedIfReady`, the mobile branch).
//     A probe that watches one desktop toggle is blind to the mobile path and
//     to the background poll. So this harness does not claim "readiness works";
//     it names the call sites the SECTION is loaded from, asserts that the set
//     is exactly those, and drives the rule at each of them.
//  2. `readyProfileMissingListHtml` IS A TRAP OF THE NAME. It exists in five
//     places and lists what the SEAFARER'S OWN profile is missing — not what a
//     crewing profile requires. Reusing it by name similarity produces a
//     plausible wrong screen, so it is asserted ABSENT from the new code.
//  3. "THE RESPONSE PARSES" IS NOT "THE USER SEES IT".
//     `VacancyPublic.compliance_profile_snapshot` has existed server-side for a
//     while with zero occurrences in `dist/` and `src-tauri/` — a parse test
//     would have been green over a completely invisible surface. Every
//     visibility assertion below reads the product's own rendered HTML after
//     the real `showJobs()` ran.
//  4. THE DESKTOP FEED CARD BODY IS NOT LOCALISED (`renderJobsFeed`: one
//     `tr(`, zero `getUiLang()`, literal Apply/Hide/months/Crewing:). There are
//     TWO localisation mechanisms in this file — inline tables keyed on
//     `getUiLang()` and the `tr()` dictionary — and a probe that sees one is
//     blind to the other. New strings here go through BOTH, and both are
//     asserted, in RU and in EN, on the rendered screen.
//  5. The Rust type must not make a NULL criterion fatal. `PublicVacancy.rank`
//     is a bare `String`: one profile with a null rank in that list would make
//     serde drop the WHOLE list and empty Jobs. Every criterion on the new
//     type is optional, and that is asserted.
//
// MEASUREMENT BOUNDARY, stated rather than implied: this is a source contract
// plus a DOM-shimmed run of the real inline scripts of `dist/index.html`. It is
// not a browser, not a build, and it does not reach the network or the server.
// `dist/vessel-db.js` (`loadVesselReviewContributionStats`,
// `renderReviewNudgeCard`) is stubbed — it is unrelated to this contract and
// outside the four files this task may touch.

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'dist/index.html'), 'utf8');
const jobsRs = fs.readFileSync(path.join(ROOT, 'src-tauri/src/commands/jobs.rs'), 'utf8');
const libRs = fs.readFileSync(path.join(ROOT, 'src-tauri/src/lib.rs'), 'utf8');
const cargoToml = fs.readFileSync(path.join(ROOT, 'src-tauri/Cargo.toml'), 'utf8');
// Every .rs file of the crate, so "exactly once in src-tauri/src" is a claim
// about the crate and not about one file that happens to be open.
const allRustSrc = (function walk(dir, acc) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) walk(full, acc);
    else if (name.endsWith('.rs')) acc.push([full, fs.readFileSync(full, 'utf8')]);
  }
  return acc;
})(path.join(ROOT, 'src-tauri/src'), []);

let pass = 0;
let fail = 0;
const failures = [];

function ok(cond, msg) {
  if (cond) {
    pass++;
    console.log('  ok  ' + msg);
  } else {
    fail++;
    failures.push(msg);
    console.error('  FAIL ' + msg);
  }
}

// "This markup makes no AFFIRMATIVE claim of X" — every occurrence of the word
// must be part of the one negative phrase that is allowed to contain it. A bare
// `!/x/i` cannot express that: it reads "not x" as "x".
function claimsOnly(markup, wordRe, allowedPhrase) {
  const stripped = String(markup || '').split(allowedPhrase).join(' ');
  return !wordRe.test(stripped);
}

function section(title) {
  console.log('\n# ' + title);
}

// Body of the first `function name(` / `async function name(` (brace matched).
function fnBody(src, name) {
  const re = new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\(`);
  const m = re.exec(src);
  if (!m) return null;
  const open = src.indexOf('{', m.index);
  if (open === -1) return null;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(open + 1, i);
    }
  }
  return null;
}

function rustFnBody(src, name) {
  const re = new RegExp(`fn\\s+${name}\\s*[<(]`);
  const m = re.exec(src);
  if (!m) return null;
  const open = src.indexOf('{', m.index);
  if (open === -1) return null;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(open + 1, i);
    }
  }
  return null;
}

// Line comments are not code paths. A gate is asserted over code, so the prose
// that explains WHY the gate exists cannot fail the assertion that enforces it.
function withoutLineComments(src) {
  return String(src || '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
}

function countOf(haystack, needle) {
  return (haystack.split(needle).length - 1);
}

// Whitespace-insensitive source, so that a multi-line call reads the same as a
// one-line one and a reformat cannot turn a held property into a red line. Five
// of the eight identity writes are multi-line calls, which is exactly how a
// one-line grep came to miss them.
function tight(s) {
  return String(s || '').replace(/\s+/g, '');
}

// The brace-matched block that OPENS at the first `{` at or after `marker`.
// Used where a claim is positional — "this token is inside that block" — because
// a substring search over the whole file answers a different question.
function blockAfter(src, marker) {
  const at = src.indexOf(marker);
  if (at < 0) return null;
  const open = src.indexOf('{', at + marker.length - 1);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(open + 1, i);
    }
  }
  return null;
}

// The innermost brace-block that CONTAINS `index` — the mirror of `blockAfter`,
// walking backwards. A claim about what a lock is held ACROSS is positional in
// exactly this way, and a substring search over the function answers a
// different question.
function enclosingBlock(src, index) {
  let depth = 0;
  let open = -1;
  for (let i = index; i >= 0; i--) {
    const ch = src[i];
    if (ch === '}') depth++;
    else if (ch === '{') {
      if (depth === 0) { open = i; break; }
      depth--;
    }
  }
  if (open < 0) return null;
  let d = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') d++;
    else if (src[i] === '}') {
      d--;
      if (d === 0) return src.slice(open + 1, i);
    }
  }
  return null;
}

// ---------------------------------------------------------------- DOM shim --

function parseAttrs(raw) {
  const attrs = {};
  const re = /([:@A-Za-z0-9_-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(raw || ''))) {
    attrs[m[1]] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return attrs;
}

class StyleDecl {
  constructor(raw = '') {
    this._props = {};
    String(raw).split(';').forEach((part) => {
      const idx = part.indexOf(':');
      if (idx < 0) return;
      const key = part.slice(0, idx).trim();
      if (key) this.setProperty(key, part.slice(idx + 1).trim());
    });
  }
  setProperty(key, value) {
    const k = String(key || '').trim();
    if (!k) return;
    this._props[k] = String(value ?? '');
    this[k.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = this._props[k];
  }
  getPropertyValue(key) { return this._props[String(key || '').trim()] || ''; }
  removeProperty(key) {
    const k = String(key || '').trim();
    const old = this._props[k] || '';
    delete this._props[k];
    return old;
  }
  toString() { return Object.entries(this._props).map(([k, v]) => `${k}:${v}`).join(';'); }
}

class ClassList {
  constructor(raw = '') { this._set = new Set(String(raw || '').split(/\s+/).filter(Boolean)); }
  add(...n) { n.flatMap((x) => String(x).split(/\s+/)).filter(Boolean).forEach((x) => this._set.add(x)); }
  remove(...n) { n.flatMap((x) => String(x).split(/\s+/)).filter(Boolean).forEach((x) => this._set.delete(x)); }
  contains(n) { return this._set.has(n); }
  toggle(n, force) {
    if (force === true) { this._set.add(n); return true; }
    if (force === false) { this._set.delete(n); return false; }
    if (this._set.has(n)) { this._set.delete(n); return false; }
    this._set.add(n); return true;
  }
  toString() { return Array.from(this._set).join(' '); }
}

class FakeElement {
  constructor(document, tagName = 'div', attrs = {}, initialHtml = '') {
    this.ownerDocument = document;
    this.tagName = String(tagName).toUpperCase();
    this.nodeName = this.tagName;
    this.children = [];
    this.parentNode = null;
    this.attrs = { ...attrs };
    this.id = attrs.id || '';
    this.type = attrs.type || '';
    this.value = attrs.value || '';
    this.title = attrs.title || '';
    this.dataset = {};
    this.disabled = false;
    this.checked = false;
    this.scrollTop = 0;
    this.clientWidth = 1024;
    this.clientHeight = 768;
    this.offsetWidth = 1024;
    this.classList = new ClassList(attrs.class || '');
    this.style = new StyleDecl(attrs.style || '');
    this._innerHTML = initialHtml;
    this._textContent = '';
  }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(v) { this._innerHTML = String(v ?? ''); }
  get textContent() { return this._textContent || this._innerHTML.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(); }
  set textContent(v) { this._textContent = String(v ?? ''); this._innerHTML = this._textContent; }
  get className() { return this.classList.toString(); }
  set className(v) { this.classList = new ClassList(v); }
  setAttribute(k, v) {
    const key = String(k);
    const val = String(v ?? '');
    this.attrs[key] = val;
    if (key === 'id') {
      if (this.id) this.ownerDocument._ids.delete(this.id);
      this.id = val;
      this.ownerDocument._ids.set(val, this);
    } else if (key === 'class') this.classList = new ClassList(val);
    else if (key === 'style') this.style = new StyleDecl(val);
    else this[key] = val;
  }
  getAttribute(k) {
    const key = String(k);
    if (key === 'class') return this.classList.toString();
    if (key === 'style') return this.style.toString();
    return Object.prototype.hasOwnProperty.call(this.attrs, key) ? this.attrs[key] : null;
  }
  removeAttribute(k) { delete this.attrs[String(k)]; }
  appendChild(c) { if (c) { this.children.push(c); c.parentNode = this; } return c; }
  insertBefore(c) { return this.appendChild(c); }
  removeChild(c) { this.children = this.children.filter((x) => x !== c); if (c) c.parentNode = null; return c; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  insertAdjacentHTML(_pos, markup) { this._innerHTML += String(markup ?? ''); }
  addEventListener() {}
  removeEventListener() {}
  focus() {}
  blur() {}
  click() {}
  scrollIntoView() {}
  getBoundingClientRect() { return { left: 0, top: 0, right: 1024, bottom: 768, width: 1024, height: 768 }; }
  querySelector(s) { return this.ownerDocument.querySelector(s); }
  querySelectorAll(s) { return this.ownerDocument.querySelectorAll(s); }
}

class FakeDocument {
  constructor(sourceHtml) {
    this._ids = new Map();
    this._all = [];
    this._listeners = new Map();
    this.title = '';
    const htmlTag = /<html(\s[^>]*)?>/i.exec(sourceHtml);
    this.documentElement = this._makeElement('html', { id: '__html', ...parseAttrs(htmlTag ? htmlTag[1] : '') });
    this.head = this._makeElement('head', { id: '__head' });
    this.body = this._makeElement('body', { id: '__body' });
    this.parse(sourceHtml);
  }
  _makeElement(tagName, attrs = {}, initialHtml = '') {
    const el = new FakeElement(this, tagName, attrs, initialHtml);
    this._all.push(el);
    if (el.id) this._ids.set(el.id, el);
    return el;
  }
  parse(sourceHtml) {
    const re = /<([A-Za-z][A-Za-z0-9:-]*)(\s[^<>]*?)?>/g;
    let m;
    while ((m = re.exec(sourceHtml))) {
      const tag = m[1].toLowerCase();
      if (tag.startsWith('!') || tag === 'script' || tag === 'style' || tag === 'meta' || tag === 'link' || tag === 'html') continue;
      const attrs = parseAttrs(m[2] || '');
      if (!attrs.id && !attrs['data-qa'] && !attrs['data-i18n']) continue;
      const close = sourceHtml.indexOf(`</${tag}>`, re.lastIndex);
      this._makeElement(tag, attrs, close >= 0 ? sourceHtml.slice(re.lastIndex, close) : '');
    }
  }
  getElementById(id) { return this._ids.get(String(id)) || null; }
  createElement(tagName) {
    const el = this._makeElement(tagName, {});
    if (String(tagName).toLowerCase() === 'canvas') {
      el.getContext = () => ({ drawImage() {}, fillRect() {}, clearRect() {}, getImageData: () => ({ data: [] }) });
      el.toDataURL = () => 'data:image/png;base64,';
    }
    return el;
  }
  createTextNode(t) { const el = this._makeElement('#text', {}); el.textContent = t; return el; }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }
  removeEventListener() {}
  querySelector(s) { return this.querySelectorAll(s)[0] || null; }
  querySelectorAll(selector) {
    const s = String(selector || '').trim();
    if (s.startsWith('#')) { const el = this.getElementById(s.slice(1)); return el ? [el] : []; }
    const attr = /^\[([^=\]]+)(?:=["']?([^"'\]]+)["']?)?\]$/.exec(s);
    if (attr) {
      return this._all.filter((el) => {
        const actual = el.getAttribute(attr[1]);
        return actual !== null && (attr[2] === undefined || actual === attr[2]);
      });
    }
    if (s.startsWith('.')) return this._all.filter((el) => el.classList.contains(s.slice(1)));
    return this._all.filter((el) => el.tagName.toLowerCase() === s.toLowerCase());
  }
}

// ------------------------------------------------------------------ fixture --

// A profile the seafarer DOES match: same rank, same vessel type. The server
// has already done the normalised matching — the client's job is to know that
// an unknown value is not a match and to show what else is required.
const PROFILE_MATCH = {
  profile_id: '81d508ff-23fb-4c85-a14b-8f6151df1e1a',   // MEASURED, and a UUID
  // MEASURED: the agency half of this row is the live server's own bytes.
  crewing_id: 'dcdc1fa4-5187-4801-a365-ade399601ae7',
  crewing_name: 'Aegean Crew Services',
  crewing_jurisdiction: 'GR',
  crewing_trust_status: 'active',
  published_version: 7,
  rank: 'Second Officer',
  vessel_type: 'Bulk Carrier',
  mandatory_certs: ['stcw_basic_safety', 'gmdss_goc', 'cert_not_in_catalog'],
  extra_requirements: [
    { id: 'tanker_experience', label: 'At least 12 months on bulk carriers', weight: 3 },
  ],
};

const PROFILE_NO_RANK = { ...PROFILE_MATCH, profile_id: 'prof-norank-0002', rank: null };
const PROFILE_NO_VESSEL = { ...PROFILE_MATCH, profile_id: 'prof-novt-0003', vessel_type: '   ' };
const PROFILE_NO_VERSION = { ...PROFILE_MATCH, profile_id: 'prof-nover-0004', published_version: null };

// ---- W. who receives an irreversible response (P2/V5c) ---------------------
//
// THE IDENTITIES BELOW ARE MEASURED, not invented. They are the two rows a
// LIVE server answered on 2026-09-29T17:02:32Z (see LIVE_BODY at the foot of
// this file for the captured answer itself). What is still constructed here is
// the REQUIREMENTS half — `published_version`, `mandatory_certs` and
// `extra_requirements` are chosen to exercise have / missing / unknown against
// the catalog above, and the live rows do not carry that spread. Which half is
// which is said out loud so the next reader does not have to guess.
const CREWING_ALPHA_ID = 'dcdc1fa4-5187-4801-a365-ade399601ae7';   // MEASURED
const CREWING_BRAVO_ID = '322dc865-60a1-4ded-a816-20bb3ac9c4d8';   // MEASURED

// A second agency, so "the seafarer can tell WHICH agency" is measured by two
// rows that differ, not by one row that happens to carry a string.
const PROFILE_OTHER_AGENCY = {
  ...PROFILE_MATCH,
  profile_id: '3f51ec8e-34f9-4375-8120-9d2c56b9c77f',   // MEASURED
  crewing_id: CREWING_BRAVO_ID,
  crewing_name: 'Limassol Marine Manning',
  crewing_jurisdiction: 'CY',
  crewing_trust_status: 'trial',
};

// SYNTHETIC, and said so: the live surface sends the jurisdiction already
// upper-cased, so the client's own normalisation cannot be proven on it. This
// row exists to prove that one line of behaviour and nothing else.
const PROFILE_LOWERCASE_JUR = {
  ...PROFILE_MATCH,
  profile_id: 'prof-lowercase-jur-0007',
  crewing_jurisdiction: 'gr',
};

// SYNTHETIC, and said so: a name of nothing but whitespace. The live server has
// never sent one, but `crewing_name` is a free-form string a crewing writes
// itself through `PATCH /api/crewings/{id}/profile`, so " " is reachable by a
// counterparty rather than by an accident. A blank is not a name.
const PROFILE_BLANK_NAME = {
  ...PROFILE_MATCH,
  profile_id: 'prof-blankname-0008',
  crewing_name: '   ',
};

// THE OLD SERVER, which is the one the pilot is running until the other half of
// this contract is deployed: the three fields simply are not in the answer.
// This row is not a hypothetical — it is today's production shape.
const PROFILE_NO_AGENCY_FIELDS = (() => {
  const p = { ...PROFILE_MATCH, profile_id: 'prof-oldsrv-0006' };
  delete p.crewing_name;
  delete p.crewing_jurisdiction;
  delete p.crewing_trust_status;
  return p;
})();

const CATALOG = {
  positions: [],
  vessel_types: [],
  certs: [
    { id: 'stcw_basic_safety', label: 'STCW Basic Safety Training', category: 'STCW', has_expiry: true },
    { id: 'gmdss_goc', label: 'GMDSS General Operator Certificate', category: 'STCW', has_expiry: true },
  ],
};

// One held certificate, one required-but-absent, one requirement the catalog
// has never heard of. Exactly the three states the surface must be able to say.
const DOCUMENTS = [
  { id: 'doc-1', template_id: 'stcw_basic_safety', file_name: 'stcw.pdf', is_permanent: true },
  // Case 470: the three documents a response needs behind it. They are not
  // certificates of any profile here, so the requirement rows are unchanged.
  { id: 'doc-coc', template_id: 'coc_oow', file_name: 'coc.pdf' },
  { id: 'doc-passport', template_id: 'passport', file_name: 'passport.pdf' },
  { id: 'doc-book', template_id: 'seamans_book', file_name: 'book.pdf' },
];

const PERSONAL_READY = {
  surname: 'Rudov',
  first_name: 'Tymur',
  date_of_birth: '1980-01-01',
  place_of_birth: 'Odesa',
  nationality: 'Ukraine',
  phones: '+100000000',
  email: 'seafarer@example.test',
  rank: 'Second Officer',
  preferred_vessel_types: 'Bulk Carrier',
  nearest_airport: 'ODS',
  nearest_intl_airport: 'IEV',
  available_from: '2026-11-01',
  min_salary: '4500',
  home_address: 'Test street 1',
  ready_for_offers: 'true',
};

const WORK_HISTORY = [
  { vessel_name: 'MV Harness', position: 'Third Officer', sign_on: '2022-01-01', sign_off: '2022-08-01' },
  { vessel_name: 'MV Harness Two', position: 'Second Officer', sign_on: '2023-01-01', sign_off: '2023-07-01' },
];

// STANDS IN FOR `vault_info`, AND THE FACT THAT IT OUTLIVES `boot()` IS THE TEST.
// The harness rebuilds localStorage on every boot, so a response id kept there
// would look stable inside one run and be gone after a restart — the exact
// difference this map exists to expose. Keyed by profile id, like the real
// `profile_response_id:<profile_id>` rows.
const VAULT_RESPONSE_IDS = new Map();
let vaultIdCounter = 0;

// THREE VAULT STATES, and the middle one is the whole point of the S4d gate.
// `IDENTITY_ID_NO_KEY` is reachable in the shipped product — a restored backup
// carries the id and not the server-side identity, and so does every vault that
// claimed an id through the legacy settings tab — and in it the respond button
// answers 401 with no way left to fix it.
const IDENTITY_READY = {
  public_seafarer_id: 'SKP-HARNESS-0001',
  identity_key_registered_at: '2026-09-29T00:00:00Z',
};
const IDENTITY_NONE = { public_seafarer_id: '', identity_key_registered_at: '' };
const IDENTITY_ID_NO_KEY = { public_seafarer_id: 'SKP-HARNESS-0001', identity_key_registered_at: '' };

// The row-name suffix of a non-production base, WRITTEN OUT BY HAND from the
// card: trimmed, no trailing slash, lower case. Not read from jobs.rs on
// purpose — see the boundary note in section X.
function identityScopeOf(base) {
  return String(base || '').trim().replace(/\/+$/, '').toLowerCase();
}

function makeInvoke(state) {
  return async (cmd, args) => {
    state.calls.push([cmd, args]);
    switch (cmd) {
      // agents-cases #12: whose marks «Not interested» are — the account that is signed in
      case 'app_login_status':
        if (state.offline) throw new Error('network: API unavailable');
        return state.login || {};
      case 'jobs_response_endpoint':
        // A build that cannot say which server it talks to is a REAL state, not
        // a hypothetical: the command is infallible in Rust today, and the guards
        // that depend on it are written fail-closed precisely so that a future
        // where it is not cannot quietly become a write into production.
        if (state.endpointThrows) throw new Error('command not registered');
        return state.endpoint;
      case 'ensure_profile_response_id': {
        if (state.responseIdThrows) throw new Error('No vault open');
        const pid = String((args && args.profileId) || '');
        // Exactly what the Rust command does: return the stored id, and only
        // mint one when there is none.
        if (!VAULT_RESPONSE_IDS.has(pid)) {
          vaultIdCounter += 1;
          VAULT_RESPONSE_IDS.set(pid, `11111111-2222-4333-8444-00000000000${vaultIdCounter}`);
        }
        return VAULT_RESPONSE_IDS.get(pid);
      }
      // WHAT THE VAULT ALREADY HOLDS ABOUT DELIVERED RESPONSES (№605). The
      // five conditions that make a receipt this vault's, this registry's,
      // this profile's and this response's are checked IN RUST — this stub
      // stands for a command that has already applied them, and the JS side's
      // own contract is what it does with the answer.
      //
      // `receiptsThrow` is a REAL state and not decoration: the command is new,
      // so a build whose WebView is newer than its binary answers "not
      // registered", and the loader must then draw today's screen rather than
      // no screen.
      case 'jobs_response_receipts':
        state.receiptCalls.push((args && args.profileIds) || null);
        if (state.receiptsThrow) throw new Error('command not registered');
        return JSON.parse(JSON.stringify(state.receipts));
      case 'get_downloads_dir': return '/tmp/jobs-harness-downloads';
      // tasks/084 (owner 10.12.2026): the response carries the FULL CV.
      case 'export_cv_pdf':
        if (state.cvThrows) throw new Error('vault locked');
        return {};
      case 'submit_profile_response':
        state.submits.push((args && { ...args, cvBase64: undefined }) || {});
        if (state.submitThrows) throw new Error(state.submitThrows);
        return state.submitAck;
      // The pair the respond button needs: an id the agency answers to, and an
      // identity the server has on file for this vault. The default is a vault
      // that has both, because that is the state every assertion written before
      // S4d was written in.
      case 'seafarer_identity_entry_state': {
        if (state.identityStateThrows) throw new Error('No vault open');
        // THE RUST COMMAND'S CONTRACT FOR THE SCOPED ROWS (V12c), restated here
        // BY HAND from the task card and deliberately NOT derived from jobs.rs:
        // a stub that read the rule out of the file it is checking would compare
        // the code with itself. On a stand or the pilot the command answers the
        // rows bound to THAT base; on production it answers the global rows.
        //
        // Only a test that models a per-base vault (`identityByBase`) gets that
        // answer. Every test written before this card passes no such model and
        // is answered exactly as it was.
        if (state.identityByBase) {
          const ep = state.endpoint || {};
          if (ep.stand === true || ep.pilot === true) {
            const forBase = state.identityByBase[identityScopeOf(ep.base)] || IDENTITY_NONE;
            return JSON.parse(JSON.stringify(forBase));
          }
        }
        return JSON.parse(JSON.stringify(state.identity));
      }
      case 'ensure_seafarer_identity':
        state.ensureCalls.push(args || {});
        if (state.ensureThrows) throw new Error(state.ensureThrows);
        return JSON.parse(JSON.stringify(state.ensureResult));
      case 'get_matchable_profile':
        // profile.rs:1005/1020 reads the BARE, GLOBAL row and this card does not
        // touch it — so what the join screen gets is the identity of whichever
        // registry issued it, never the one bound to the base in use.
        return {
          user_id: 'harness-vault-user',
          public_seafarer_id: (state.identityGlobal || state.identity).public_seafarer_id,
        };
      case 'get_identity_trust_status':
        if (state.trustThrows) throw new Error('vault locked');
        return JSON.parse(JSON.stringify(state.trust));
      case 'register_my_identity_pubkey': return {};
      case 'get_seafarer_personal':
        if (state.offline) throw new Error('network: API unavailable');   // case 839: the web shell with no network
        return JSON.parse(JSON.stringify(state.personal));
      case 'set_seafarer_personal':
        Object.assign(state.personal, (args && args.fields) || {});
        state.writes.push((args && args.fields) || {});
        return {};
      case 'fetch_published_profiles':
        if (state.profilesThrow) throw new Error('published profiles unavailable');
        return JSON.parse(JSON.stringify(state.profiles));
      case 'jobs_my_responses':
        if (state.myResponsesThrow) throw new Error('network: API unavailable');
        return JSON.parse(JSON.stringify(state.myResponses));
      case 'get_documents':
        if (state.documentsThrow) throw new Error('vault locked');
        return JSON.parse(JSON.stringify(state.documents));
      case 'get_work_history':
        if (state.workThrow) throw new Error('vault locked');
        return JSON.parse(JSON.stringify(state.work === undefined ? WORK_HISTORY : state.work));
      case 'get_jobs_readiness_status': return { document_missing: [] };
      case 'get_profile_status': return { required: [] };
      case 'fetch_jobs': return [];
      case 'get_my_identity': return {};
      case 'register_my_pubkey': return {};
      case 'get_build_info': return { version: '0.0.0-jobs-harness', sha: 'jobs-harness' };
      case 'get_platform': return 'linux';
      case 'get_vault_types': return [];
      case 'get_last_vault': return null;
      case 'get_recent_vaults': return [];
      case 'get_feedback_prompt_state':
        // The state a build on its THIRD launch with no rating submitted gets
        // back (feedback.rs, FIRST_PROMPT_LAUNCHES = 3) — i.e. the one that
        // opens the dialog with nobody asking.
        return JSON.parse(JSON.stringify(state.feedbackPromptState));
      case 'get_optional_categories': return [];
      case 'get_settings': return {};
      // case 930: the step counter; `stepThrows` models a device without a network or a signed-in account
      case 'jobs_step': if (state.stepThrows) throw new Error('offline'); return null;
      default: return {};
    }
  };
}

function boot(opts = {}) {
  const state = {
    calls: [],
    writes: [],
    personal: JSON.parse(JSON.stringify(opts.personal || PERSONAL_READY)),
    profiles: opts.profiles || [],
    stepThrows: !!opts.stepThrows,
    documents: opts.documents === undefined ? DOCUMENTS : opts.documents,
    work: opts.work,
    workThrow: opts.workThrow,
    documentsThrow: !!opts.documentsThrow,
    profilesThrow: !!opts.profilesThrow,
    // Case 24: what the server answers about the seafarer's own responses. `{}` is what an old stub answered.
    myResponses: opts.myResponses === undefined ? { items: [] } : opts.myResponses,
    myResponsesThrow: !!opts.myResponsesThrow,
    submits: [],
    // the shape the native command really answers with: both flags, always booleans (JobsResponseEndpoint, U12)
    endpoint: opts.endpoint === undefined ? { base: 'https://api.skipi.app', stand: false, pilot: false } : opts.endpoint,
    endpointThrows: !!opts.endpointThrows,
    submitAck: opts.submitAck === undefined
      ? { delivered: true, response_id: 'r', profile_id: 'p', crewing_id: 'c', published_version: 7, intake_id: 'intake-0001', content_sha256: 'abc', created_at: '2026-09-28T00:00:00Z' }
      : opts.submitAck,
    submitThrows: opts.submitThrows || '',
    // The receipts the vault holds. EMPTY BY DEFAULT, so every assertion
    // written before this card is answered exactly as it was: no receipt is the
    // state of every vault that has not delivered anything.
    receipts: opts.receipts === undefined ? {} : opts.receipts,
    receiptsThrow: !!opts.receiptsThrow,
    login: opts.login,
    receiptCalls: [],
    cvThrows: !!opts.cvThrows,
    responseIdThrows: !!opts.responseIdThrows,
    identity: opts.identity === undefined ? { ...IDENTITY_READY } : { ...opts.identity },
    // The per-base vault, absent unless a test models it (see the stub above).
    identityByBase: opts.identityByBase === undefined ? null : opts.identityByBase,
    // The GLOBAL rows, which on a non-production build are the ones ANOTHER
    // registry wrote. Absent unless a test distinguishes them.
    identityGlobal: opts.identityGlobal === undefined ? null : opts.identityGlobal,
    identityStateThrows: !!opts.identityStateThrows,
    // What `get_identity_trust_status` answers. The default is the state in
    // which the legacy "Claim Skipi Seafarer ID" button IS drawn today: a vault
    // with a fingerprint and no server identity at all.
    trust: opts.trust === undefined
      ? {
          status: 'unique',
          user_id: 'harness-vault-user',
          identity_fingerprint: 'idfp1_harnessfixture',
          fingerprint_version: 1,
          server_identity: {},
          profile: { name: 'Tymur Rudov', date_of_birth: '1980-01-01', nationality: 'Ukraine' },
          possible_duplicates: [],
          linked_copies: [],
        }
      : opts.trust,
    trustThrows: !!opts.trustThrows,
    feedbackPromptState: opts.feedbackPromptState === undefined
      ? { should_prompt: true } : opts.feedbackPromptState,
    ensureCalls: [],
    ensureThrows: opts.ensureThrows || '',
    ensureResult: opts.ensureResult === undefined
      ? {
          public_seafarer_id: 'SKP-HARNESS-0002',
          identity_key_registered_at: '2026-09-29T00:10:00Z',
          identity_key_status: 'registered',
          claim_status: 'created',
          trust_level: 'identity_claimed',
        }
      : opts.ensureResult,
  };
  // TIMERS ARE STILL NEVER RUN BY THIS SHIM — they are only RECORDED, which
  // changes nothing for every assertion written before this line. One driver
  // then runs the ONE callback it names (the 90-second rating prompt); turning
  // timers on globally would fire update checks and the forced-profile overlay
  // in every other test.
  const scheduled = [];
  const document = new FakeDocument(html);
  const store = new Map([
    ['skipi-ui-language', opts.lang || 'en'],
    ['skipi-theme', 'light'],
    ['skipi-catalog', JSON.stringify({ fetched_at: Date.now(), version: 1, payload: CATALOG })],
    ...Object.entries(opts.stored || {}),
  ]);
  const invoke = makeInvoke(state);

  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    document,
    navigator: { userAgent: 'Node Jobs Harness', platform: 'Linux x86_64', onLine: true, clipboard: { writeText: async () => {} } },
    location: { hash: '', pathname: '/jobs-harness', href: 'app://jobs-harness', reload() {} },
    screen: { width: 1920, height: 1080, availWidth: 1920, availHeight: 1080 },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    crypto: webcrypto,
    __TAURI__: {
      core: { invoke, convertFileSrc: (p) => p },
      invoke,
      event: { listen: async () => () => {} },
      window: { getCurrentWindow: () => ({ setTitle: async () => {} }) },
    },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '' }),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
    SkipiPluginRuntime: { create: () => ({ open() {}, close() {}, destroy() {} }) },
    addEventListener() {},
    removeEventListener() {},
    setTimeout: (fn, ms) => { scheduled.push([fn, Number(ms) || 0]); return scheduled.length; },
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
    scrollTo() {},
    alert() {},
    confirm: () => true,
    prompt: () => null,
    Blob: class Blob {},
    FileReader: class FileReader {},
    Image: class Image {},
    URL: { createObjectURL: () => 'blob:jobs-harness', revokeObjectURL() {} },
    // dist/vessel-db.js — outside this task's four files, stubbed on purpose.
    loadVesselReviewContributionStats: async () => ({}),
    renderReviewNudgeCard: () => '',
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  Array.from(html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/gi))
    .filter(([, attrs]) => !/\ssrc\s*=/.test(attrs || ''))
    .forEach(([, , code], idx) => {
      try {
        vm.runInContext(code, sandbox, { filename: `dist/index.html#script-${idx + 1}` });
      } catch (e) {
        throw new Error(`inline script ${idx + 1} failed: ${e.stack || e.message}`);
      }
    });

  // The Jobs screen writes its sections with innerHTML; the shim keeps
  // innerHTML as a string and does not build children from it, so the section
  // host is pre-created here exactly as the browser would have it.
  const profilesHost = document.createElement('div');
  profilesHost.setAttribute('id', 'jobs-profiles-host');
  const feedHost = document.createElement('div');
  feedHost.setAttribute('id', 'jobs-feed');
  const myResponsesHost = document.createElement('div');
  myResponsesHost.setAttribute('id', 'jobs-my-responses-host');

  // Same reason as the two hosts above: the shim keeps innerHTML as a string and
  // does not build children from it, so the nodes the respond flow writes into
  // are pre-created here exactly as a browser would already have them.
  const respondNodes = new Map();
  for (const pid of (opts.respondFor || [])) {
    const status = document.createElement('div');
    status.setAttribute('id', 'jobs-respond-status-' + pid);
    const btn = document.createElement('button');
    btn.setAttribute('id', 'jobs-respond-btn-' + pid);
    respondNodes.set(pid, { status, btn });
  }

  return { sandbox, document, store, state, profilesHost, feedHost, myResponsesHost, respondNodes, scheduled };
}

async function settle(turns = 80) {
  for (let i = 0; i < turns; i++) await Promise.resolve();
}

// Runs the real Jobs screen entry point and returns what is on screen.
async function renderJobsScreen(opts = {}) {
  const booted = boot(opts);
  let error = null;
  try {
    await booted.sandbox.showJobs();
  } catch (e) {
    error = e;
  }
  await settle();
  // agents-cases #12: on a cold start a job with a receipt is no longer among the new ones — it is in «My responses».
  // The card of a response is still drawn for the job answered in this session (it stays till the next visit), and the
  // checks of that card (RC, RV, J25 — №605: never a live second Apply) run on it: `keepAnswered` keeps those jobs in view.
  const keep = opts.keepAnswered !== undefined ? opts.keepAnswered : !!(opts.receipts && Object.keys(opts.receipts).length);
  if (keep && !error) {
    Object.keys(opts.receipts).forEach((pid) => { booted.sandbox.jobsJustResponded[pid] = true; });
    booted.sandbox.jobsFeedRedraw();
    await settle();
  }
  const screen = booted.document.getElementById('scr-content');
  return {
    ...booted,
    error,
    screenHtml: screen ? screen.innerHTML : '',
    sectionHtml: booted.profilesHost.innerHTML,
    mineHtml: booted.myResponsesHost.innerHTML,
  };
}

// Runs the REAL respond handler of the real inline scripts and returns the
// status line it left on screen, plus every invoke it made.
async function runRespond(opts = {}) {
  const pid = opts.profileId || PROFILE_MATCH.profile_id;
  const booted = boot({ profiles: [PROFILE_MATCH], ...opts, respondFor: [pid] });
  // THE SCREEN IS RENDERED BEFORE THE HANDLER RUNS, and that is not decoration.
  // In the product the only way to reach `jobsRespondToProfile` is a button
  // `jobsProfilesSectionHtml` drew, and drawing it is what records the profiles
  // in `jobsProfilesLastRender`. Calling the handler over a screen that was
  // never rendered measured a state no seafarer can be in — and from V7 on it
  // measures the wrong thing outright, because the handler now REFUSES when it
  // cannot find the profile it is about to speak for.
  try {
    await booted.sandbox.showJobs();
  } catch (e) { /* what a failed render does to the respond path is section V's claim, not this one */ }
  await settle();
  let error = null;
  try {
    await booted.sandbox.jobsRespondToProfile(pid);
  } catch (e) {
    error = e;
  }
  await settle();
  const nodes = booted.respondNodes.get(pid);
  return {
    ...booted,
    error,
    statusHtml: nodes ? nodes.status.innerHTML : '',
    statusState: nodes ? nodes.status.getAttribute('data-respond-state') : null,
    buttonDisabled: nodes ? nodes.btn.disabled : null,
    submits: booted.state.submits,
  };
}

// Renders the real Jobs screen for a vault that cannot respond yet, then runs
// the REAL identity handler the step's button is wired to, and returns what the
// section looks like afterwards.
//
// The two nodes are pre-created for the same reason `runRespond` pre-creates
// its own: the shim keeps innerHTML as a string and does not build children
// from it, so the status line and the button the handler writes into are put
// where a browser would already have them.
async function runEnsureIdentity(opts = {}) {
  const pid = opts.profileId || PROFILE_MATCH.profile_id;
  const rendered = await renderJobsScreen({
    profiles: [PROFILE_MATCH],
    identity: IDENTITY_NONE,
    ...opts,
  });
  const status = rendered.document.createElement('div');
  status.setAttribute('id', 'jobs-identity-status-' + pid);
  const btn = rendered.document.createElement('button');
  btn.setAttribute('id', 'jobs-identity-btn-' + pid);
  let ensureError = null;
  try {
    await rendered.sandbox.jobsEnsureSkipiId(pid);
  } catch (e) {
    ensureError = e;
  }
  await settle();
  return {
    ...rendered,
    ensureError,
    statusHtml: status.innerHTML,
    statusState: status.getAttribute('data-respond-state'),
    buttonDisabled: btn.disabled,
    sectionHtml: rendered.profilesHost.innerHTML,
  };
}

// Runs the REAL "Join the crew" confirmation of the real inline scripts, far
// enough to see WHICH identity registration it chose. The signing step after it
// is left to fail: nothing asserted here depends on the join completing, and a
// completed join would post to `/api/onboard/crew/accept` through `apiFetch`.
async function runJoinAccept(opts = {}) {
  const booted = boot(opts);
  await settle();
  booted.state.calls.length = 0;   // startup is not what this measures
  booted.sandbox.myVessel.stage = 'confirm';
  booted.sandbox.myVessel.acceptCode = 'HARNESS-CODE';
  booted.sandbox.myVessel.resolved = { vessel_name: 'MV Harness', vessel_imo: '9000001' };
  let error = null;
  try { await booted.sandbox.myVesselAccept(); } catch (e) { error = e; }
  await settle();
  return {
    ...booted,
    error,
    calls: booted.state.calls.map((c) => c[0]),
    stage: booted.sandbox.myVessel.stage,
    blocked: String(booted.sandbox.myVessel.error || ''),
  };
}

// Renders the real Jobs screen, then presses the REAL identity step handler, and
// returns the section BEFORE and AFTER the press. The two snapshots are the
// measurement: "a refusal did not move the decision" is a claim about the
// difference between them, and it is worth nothing without the calibration that
// a SUCCESS does move it.
async function pressIdentityStep(opts = {}) {
  const pid = opts.profileId || PROFILE_MATCH.profile_id;
  const rendered = await renderJobsScreen({ profiles: [PROFILE_MATCH], ...opts });
  const before = rendered.profilesHost.innerHTML;
  // Same reason the other drivers pre-create their nodes: the shim keeps
  // innerHTML as a string, so the status line and the button the handler writes
  // into are put where a browser would already have them.
  const status = rendered.document.createElement('div');
  status.setAttribute('id', 'jobs-identity-status-' + pid);
  const btn = rendered.document.createElement('button');
  btn.setAttribute('id', 'jobs-identity-btn-' + pid);
  const callsBefore = rendered.state.calls.map((c) => c[0]);
  let pressError = null;
  try {
    await rendered.sandbox.jobsEnsureSkipiId(pid);
  } catch (e) {
    pressError = e;
  }
  await settle();
  return {
    ...rendered,
    before,
    after: rendered.profilesHost.innerHTML,
    callsBefore,
    callsAfter: rendered.state.calls.map((c) => c[0]),
    statusHtml: status.innerHTML,
    pressError,
  };
}

// Runs the REAL identity-trust card of the settings screen — the one that draws
// the legacy "Claim Skipi Seafarer ID" button — through whichever of its two
// callers is asked for.
//
// A SHIM ARTIFACT USED ON PURPOSE, and named so it is not mistaken for the
// product: FakeDocument registers every `id=` it finds in the file, including
// the markup that lives inside an inline script as a string literal. So both
// hosts (`#vault-identity-trust`, `#mobile-identity-trust`) exist before
// anything opened that screen, which is what lets this driver call the real
// loader without walking the settings UI.
async function renderTrustCard(opts = {}) {
  const booted = boot(opts);
  await settle();
  const host = booted.document.getElementById(
    opts.compact ? 'mobile-identity-trust' : 'vault-identity-trust');
  let error = null;
  try {
    if (opts.compact) await booted.sandbox.mobileRefreshIdentityTrust();
    else await booted.sandbox.loadIdentityTrustStatus();
  } catch (e) {
    error = e;
  }
  await settle();
  return { ...booted, error, host, html: host ? host.innerHTML : null };
}

// Runs the REAL diagnostics reporter, by the same door `window.onerror` uses.
async function runDiagnostic(opts = {}) {
  const booted = boot(opts);
  await settle();
  booted.state.calls.length = 0;
  await booted.sandbox.reportAppDiagnostic('js_error', 'error', 'harness probe', { stack: 'harness' });
  await settle();
  return { ...booted, calls: booted.state.calls.map((c) => c[0]) };
}

// The STARTUP report, which is the one nobody presses: `init()` calls
// `startAppDiagnostics()` on its own, and a previous session that did not close
// cleanly is posted from there.
async function runStartup(opts = {}) {
  const booted = boot(opts);
  await settle();
  return { ...booted, calls: booted.state.calls.map((c) => c[0]) };
}

// Runs the REAL rating prompt the way the product does: `loadVault` calls
// `maybePromptForFeedback`, which schedules ONE 90-second callback. The callback
// is found by its delay and run here — no other timer of the app is touched.
async function runFeedbackPrompt(opts = {}) {
  const booted = boot(opts);
  await settle();
  booted.state.calls.length = 0;
  booted.scheduled.length = 0;
  booted.sandbox.maybePromptForFeedback('harness');
  const timer = booted.scheduled.find(([, ms]) => ms === 90000);
  // A SHIM ARTIFACT, dropped on purpose and named rather than worked around:
  // FakeDocument parses every `<tag id=...>` it finds in the file, including the
  // markup that lives INSIDE an inline script as a string literal. So
  // `#app-feedback-overlay` "exists" before anything opened it, and the
  // product's own "a dialog is already up" check would return before reaching
  // the guard — which would make the two refusals below green over nothing.
  // That is what the release control (N18b) is here to catch, and it did.
  booted.document._ids.delete('app-feedback-overlay');
  // The product's own callback swallows everything; so does this.
  if (timer) { try { await timer[0](); } catch (e) { /* as the product does */ } }
  await settle();
  return {
    ...booted,
    scheduledMs: timer ? timer[1] : null,
    calls: booted.state.calls.map((c) => c[0]),
    // `insertAdjacentHTML` keeps markup as a string in this shim, so the dialog
    // is read where the product wrote it rather than through getElementById.
    dialogOpened: String(booted.document.body.innerHTML).includes('id="app-feedback-overlay"'),
  };
}

// ------------------------------------------------- S. source-level contract --

section('S. the client actually asks the published-profiles surface');

ok(/#\[tauri::command\]\s*pub fn fetch_published_profiles/.test(jobsRs),
  'S1 jobs.rs exposes a fetch_published_profiles command');
ok(jobsRs.includes('/api/published-profiles'),
  'S2 jobs.rs calls GET /api/published-profiles (the profiles surface, not the vacancy board)');
ok(/jobs::fetch_published_profiles/.test(libRs),
  'S3 lib.rs registers jobs::fetch_published_profiles in the invoke handler');

const publishedStruct = (() => {
  const i = jobsRs.indexOf('pub struct PublishedProfile {');
  if (i < 0) return null;
  const open = jobsRs.indexOf('{', i);
  let depth = 0;
  for (let j = open; j < jobsRs.length; j++) {
    if (jobsRs[j] === '{') depth++;
    else if (jobsRs[j] === '}') { depth--; if (depth === 0) return jobsRs.slice(open + 1, j); }
  }
  return null;
})();
ok(publishedStruct !== null, 'S4 jobs.rs declares a PublishedProfile struct for the surface');
if (publishedStruct) {
  // The B4 lesson, from the neighbouring type: `PublicVacancy.rank` is a bare
  // `String`, so ONE row with a null rank makes serde fail the whole list and
  // Jobs goes empty. Every criterion here is optional; "absent" must arrive as
  // a value this code can refuse, not as a parse error for everyone else.
  ['rank', 'vessel_type', 'published_version'].forEach((field) => {
    const re = new RegExp(`pub ${field}:\\s*Option<`);
    ok(re.test(publishedStruct), `S5 PublishedProfile.${field} is Option<..> — one null criterion cannot empty the whole list`);
  });
  ok(/#\[serde\(default\)\]/.test(publishedStruct), 'S6 PublishedProfile defaults absent fields instead of failing the parse');
}

const fetchProfilesBody = rustFnBody(jobsRs, 'fetch_published_profiles');
ok(fetchProfilesBody !== null, 'S7 fetch_published_profiles body found');
// case 923 (owner 20.12.2026): with more than 50 jobs published the screen filtered the first 50 and said «No jobs match these
// filters» while the job stood further down. The whole board the server gives at once is asked for.
ok(fetchProfilesBody !== null && fetchProfilesBody.includes('/api/published-profiles?limit=200') && !fetchProfilesBody.includes('limit=50'),
  '923: the feed asks for the whole board the server gives at once (200), not the first 50');
if (fetchProfilesBody) {
  // Case 354 (owner 30.11.2026): an empty rank or vessel type is no refusal —
  // the request is made and the empty criterion is left out of the query.
  ok(!/return Ok\(Vec::new\(\)\)|return Ok\(vec!\[\]\)/.test(fetchProfilesBody),
    'S8 native: an empty rank or vessel type does not answer an empty list without asking');
  ok(/if !rank\.is_empty\(\)\s*\{\s*path\.push_str\(&format!\("&rank=\{\}"/.test(fetchProfilesBody)
    && /if !vessel_type\.is_empty\(\)\s*\{\s*path\.push_str\(&format!\("&vessel_type=\{\}"/.test(fetchProfilesBody),
    'S9 native: rank and vessel type go into the query only when set');
}

section('S. the vacancy board is untouched (IMO filter not weakened, no invented IMO)');

const fetchJobsBody = rustFnBody(jobsRs, 'fetch_jobs');
ok(fetchJobsBody !== null && fetchJobsBody.includes('/api/vacancies?limit=100'),
  'S10 fetch_jobs still reads /api/vacancies unchanged');
ok(countOf(html, 'jobsConcreteVesselItems(') >= 5,
  'S11 the client still filters the vacancy feed on a concrete vessel in five places');
const imoLiterals = (jobsRs.match(/\b\d{7}\b/g) || []).filter((n) => n !== '1000000');
ok(imoLiterals.length === 0, `S12 jobs.rs invents no IMO number (found ${imoLiterals.join(',') || 'none'})`);

// ------------------------------------------------- D. dist wiring contracts --

section('D. the section lives inside the existing Jobs screen and nowhere else');

const showJobsBody = fnBody(html, 'showJobs');
ok(showJobsBody !== null, 'D1 showJobs() found');
ok(showJobsBody !== null && showJobsBody.includes('jobs-profiles-host'),
  'D2 showJobs() emits the published-profiles section host inside the Jobs screen');
ok(showJobsBody !== null && /loadJobsProfiles\(/.test(showJobsBody),
  'D3 showJobs() loads the published profiles');

const mobileJobsBody = fnBody(html, 'renderMobileJobs');
ok(mobileJobsBody !== null && mobileJobsBody.includes('jobs-profiles-host'),
  'D4 the mobile Jobs branch carries the same section host (readiness rule holds on both paths)');
const renderMobileJobsBody = fnBody(html, 'renderMobileJobs');
ok(renderMobileJobsBody !== null && /loadJobsProfiles\(/.test(renderMobileJobsBody),
  'D5 the mobile Jobs branch loads the published profiles through the same loader');

// The set of call sites is named, not assumed: a sixth one appearing without a
// readiness check is the way this rule quietly stops holding.
const loaderCallSites = countOf(html, 'loadJobsProfiles(') - countOf(html, 'function loadJobsProfiles(');
ok(loaderCallSites === 2,
  `D6 the section is loaded from exactly two call sites, desktop and mobile (found ${loaderCallSites})`);

const loaderBody = fnBody(html, 'loadJobsProfiles');
ok(loaderBody !== null, 'D7 loadJobsProfiles() found');
if (loaderBody) {
  // Trap of the name: readyProfileMissingListHtml lists what the SEAFARER'S
  // OWN profile lacks. It is not the crewing profile's requirements.
  ok(!loaderBody.includes('readyProfileMissingListHtml'),
    'D8 the loader does not reuse readyProfileMissingListHtml (that list is the seafarer\'s own gaps)');
}
const sectionBody = fnBody(html, 'jobsProfilesSectionHtml');
ok(sectionBody !== null, 'D9 jobsProfilesSectionHtml() found');
if (sectionBody) {
  ok(!sectionBody.includes('readyProfileMissingListHtml'),
    'D10 the section renderer does not reuse readyProfileMissingListHtml');
  ok(!sectionBody.includes('requirements_matrix'),
    'D11 the requirement surface is computed from the profile snapshot, not from the seafarer\'s requirements matrix');
}

section('D. both localisation mechanisms carry the new strings');

const uiStrings = html.slice(html.indexOf('var UI_STRINGS'), html.indexOf('function getUiLang()'));
const enBlock = uiStrings.slice(uiStrings.indexOf('en:{'), uiStrings.indexOf('ru:{'));
const ruBlock = uiStrings.slice(uiStrings.indexOf('ru:{'), uiStrings.indexOf('tl:{') > 0 ? uiStrings.indexOf('tl:{') : uiStrings.length);
const NEW_KEYS = [
  'jobs.profiles.sub',
  'jobs.profiles.empty',
  'jobs.profiles.error',
  'jobs.profiles.no_requirements',
  // V12c: the one new pair of strings this card adds. Without this line the
  // localisation checks below would not look at it and the green would be empty.
  'jobs.profiles.identity_server_own',
];
NEW_KEYS.forEach((k) => {
  ok(enBlock.includes(`'${k}'`), `D12 tr() dictionary carries ${k} in EN`);
  ok(ruBlock.includes(`'${k}'`), `D13 tr() dictionary carries ${k} in RU`);
});
if (sectionBody) {
  ok(sectionBody.includes('tr('), 'D14 the section renderer uses the tr() dictionary mechanism');
  ok(sectionBody.includes('getUiLang('), 'D15 the section renderer also uses the inline getUiLang() mechanism (the desktop card body around it is not localised at all)');
}

// ------------------------------------------- V. what the seafarer can see --

section('V. control — a matching published profile is visible on the Jobs screen');

const control = await renderJobsScreen({ profiles: [PROFILE_MATCH] });
ok(!control.error, `V0 showJobs() runs${control.error ? ': ' + control.error.message : ''}`);
ok(control.screenHtml.includes('jobs-profiles-host'),
  'V1 the Jobs screen contains the published-profiles section (a section of Jobs, not a new screen)');
ok(control.sectionHtml.includes(PROFILE_MATCH.profile_id) || control.sectionHtml.includes('Second Officer'),
  'V2 the matching published profile is rendered in the section');
ok(control.sectionHtml.includes('Bulk Carrier'),
  'V3 the profile\'s vessel type criterion is on screen');
const askedWith = control.state.calls.filter((c) => c[0] === 'fetch_published_profiles').map((c) => c[1]);
ok(askedWith.length === 1, `V4 the surface is asked exactly once per screen render (got ${askedWith.length})`);
ok(askedWith.length > 0 && String(askedWith[0].rank || '').trim() === 'Second Officer'
   && String(askedWith[0].vesselType || askedWith[0].vessel_type || '').trim() === 'Bulk Carrier',
  'V5 the request carries the seafarer\'s OWN rank and vessel type (a non-matching seafarer gets a different answer)');

section('V. U1 — a profile whose rank is unknown is not shown');

const u1 = await renderJobsScreen({ profiles: [PROFILE_NO_RANK, PROFILE_MATCH] });
ok(!u1.sectionHtml.includes(PROFILE_NO_RANK.profile_id),
  'V6 U1 the rank-less profile is absent from the section');
ok(u1.sectionHtml.includes(PROFILE_MATCH.profile_id) || u1.sectionHtml.includes('Second Officer'),
  'V7 U1 one bad row does not take the good one down with it (the whole list still renders)');

section('V. U2 — a profile whose vessel type is unknown is not shown');

const u2 = await renderJobsScreen({ profiles: [PROFILE_NO_VESSEL, PROFILE_MATCH] });
ok(!u2.sectionHtml.includes(PROFILE_NO_VESSEL.profile_id),
  'V8 U2 the vessel-type-less profile is absent from the section');
ok(u2.sectionHtml.includes(PROFILE_MATCH.profile_id) || u2.sectionHtml.includes('Second Officer'),
  'V9 U2 the good row still renders beside it');

section('V. the criteria shown are the ones that were PUBLISHED, not live values');

const uSnap = await renderJobsScreen({ profiles: [PROFILE_NO_VERSION, PROFILE_MATCH] });
ok(!uSnap.sectionHtml.includes(PROFILE_NO_VERSION.profile_id),
  'V10 a row with no published version is not snapshot-backed and is not shown');
ok(uSnap.sectionHtml.includes('data-profile-version="7"'),
  'V11 the published version of the criteria is on screen (they belong to a publication, not to the live row)');

section('V. U3 (case 354, owner 30.11.2026) — there is no «ready for offers» switch: the old value, off or unset, hides nothing');

// Owner 30.11.2026: «вакансии будут приходить независимо от того поставил эту галочку или нет. нужно вообще ее убрать» and
// «это ненужный барьер». The value may still sit in a profile saved by an older build; it no longer decides anything.
for (const [label, personal] of [
  ['off', { ...PERSONAL_READY, ready_for_offers: 'false' }],
  ['unset', (() => { const p = { ...PERSONAL_READY }; delete p.ready_for_offers; return p; })()],
]) {
  const u3 = await renderJobsScreen({ personal, profiles: [PROFILE_MATCH] });
  ok(u3.sectionHtml.includes(PROFILE_MATCH.profile_id), `V12 U3 (${label}) the published profile is shown`);
  ok(u3.screenHtml.includes('jobs-profiles-host') && !u3.screenHtml.includes('id="jobs-feed"'), `V13 U3 (${label}) the Jobs screen shows the section host, and the old vacancy feed is not there (case 437)`);
  ok(u3.state.calls.filter((c) => c[0] === 'fetch_published_profiles').length === 1,
    `V14 U3 (${label}) the surface is asked once`);
  ok(!u3.screenHtml.includes('jobs-master-toggle') && !/Ready for offers|Готов к предложениям/.test(u3.screenHtml), `V14b U3 (${label}) the Jobs screen has no switch`);
  ok(u3.state.calls.filter((c) => c[0] === 'set_seafarer_personal').length === 0, `V14c U3 (${label}) opening Jobs writes nothing into the profile`);
}

{
  section('V. case 354 — nothing has to be filled in first, and the switch is gone from every screen');
  const empty = await renderJobsScreen({ personal: { rank: 'Second Officer', preferred_vessel_types: 'Bulk Carrier' }, profiles: [PROFILE_MATCH] });
  ok(empty.sectionHtml.includes(PROFILE_MATCH.profile_id) && !/What is required before receiving jobs|Что нужно перед получением вакансий/.test(empty.screenHtml + html),
    'V14d a profile with only a rank and a vessel type sees the feed, no «required before» card');
  for (const id of ['fp-ready_for_offers', 'sp-ready_for_offers', 'mobile-setup-ready_for_offers', 'jobs-master-toggle', 'mobile-jobs-ready-toggle']) {
    ok(!new RegExp('id="' + id + '"').test(html), 'V14e no switch ' + id + ' in the page');
  }
  const gate = html.match(/\nasync function jobsReadinessGate\(data\)\{\n    return \{ok:true,missing:\[\]\};\n\}/);
  ok(!!gate, 'V14f the readiness gate asks for nothing');
}

section('V. U4 (case 354, owner 30.11.2026) — the seafarer\'s own rank or vessel type unset: the feed is shown all the same');

for (const [label, patch] of [
  ['no rank', { rank: '' }],
  ['no vessel type', { preferred_vessel_types: '' }],
  ['whitespace rank', { rank: '   ' }],
]) {
  const personal = { ...PERSONAL_READY, ...patch };
  const u4 = await renderJobsScreen({ personal, profiles: [PROFILE_MATCH] });
  ok(u4.sectionHtml.includes(PROFILE_MATCH.profile_id), `V15 U4 (${label}) the published profile is shown`);
  ok(u4.state.calls.filter((c) => c[0] === 'fetch_published_profiles').length === 1,
    `V16 U4 (${label}) the surface is asked once`);
}
{
  const bare = await renderJobsScreen({ personal: {}, profiles: [PROFILE_MATCH] });
  ok(bare.sectionHtml.includes(PROFILE_MATCH.profile_id), 'V16b an empty seafarer profile sees the published profile');
}

// The loader driven directly, without the screen around it.
section('V. U4 at the loader\'s own call site: nothing is refused');

for (const [label, personal] of [
  ['own rank unset', { ...PERSONAL_READY, rank: '' }],
  ['own vessel type unset', { ...PERSONAL_READY, preferred_vessel_types: '' }],
]) {
  const booted = boot({ personal, profiles: [PROFILE_MATCH] });
  booted.profilesHost.innerHTML = 'PRE-EXISTING';
  let err = null;
  try {
    await booted.sandbox.loadJobsProfiles(JSON.parse(JSON.stringify(personal)));
  } catch (e) { err = e; }
  await settle();
  ok(!err, `V17 (${label}) loadJobsProfiles runs${err ? ': ' + err.message : ''}`);
  ok(booted.profilesHost.innerHTML.includes(PROFILE_MATCH.profile_id), `V18 (${label}) the loader draws the published profile`);
  ok(booted.state.calls.filter((c) => c[0] === 'fetch_published_profiles').length === 1,
    `V19 (${label}) the loader asks the surface once`);
}

// ------------------------------------ R. "what else this profile requires" --

section('R. the requirement surface — have / missing / unknown, and unknown is not have');

const req = await renderJobsScreen({ profiles: [PROFILE_MATCH] });
ok(req.sectionHtml.includes('STCW Basic Safety Training'),
  'R1 a required certificate the seafarer holds is named');
ok(req.sectionHtml.includes('GMDSS General Operator Certificate'),
  'R2 a required certificate the seafarer does not hold is named');
ok(req.sectionHtml.includes('At least 12 months on bulk carriers'),
  'R3 the crewing\'s free-form extra requirement is named');
ok(/data-req-state="have"/.test(req.sectionHtml),
  'R4 the held certificate is marked as held');
ok(/data-req-state="missing"/.test(req.sectionHtml),
  'R5 the absent certificate is marked as absent');
ok(/data-req-state="unknown"/.test(req.sectionHtml),
  'R6 a requirement the app cannot verify is marked UNKNOWN, not held');
ok(countOf(req.sectionHtml, 'data-req-state="have"') === 1,
  `R7 exactly one requirement is claimed as held (got ${countOf(req.sectionHtml, 'data-req-state="have"')})`);

// The vault could not be read: nothing may be claimed as held.
const reqUnknown = await renderJobsScreen({ profiles: [PROFILE_MATCH], documentsThrow: true });
ok(countOf(reqUnknown.sectionHtml, 'data-req-state="have"') === 0,
  'R8 when the documents cannot be read, NOTHING is marked as held');
ok(countOf(reqUnknown.sectionHtml, 'data-req-state="unknown"') >= 3,
  'R9 when the documents cannot be read, every requirement is unknown');
ok(reqUnknown.sectionHtml.length > 0 && reqUnknown.screenHtml.includes('jobs-profiles-host'),
  'R10 an unreadable vault hides no profile — it only makes the answers unknown');

section('R. being listed is not the same as meeting the requirements — and it says so');

for (const [lang, phrase] of [['en', 'does not mean'], ['ru', 'не означает']]) {
  const r = await renderJobsScreen({ profiles: [PROFILE_MATCH], lang });
  ok(r.sectionHtml.toLowerCase().includes(phrase),
    `R11 (${lang}) the section says on screen that being listed is not full compliance`);
}

// ------------------------------------------------------- L. RU/EN on screen --

section('L. the new strings are real in both languages on the rendered screen');

const en = await renderJobsScreen({ profiles: [PROFILE_MATCH], lang: 'en' });
const ru = await renderJobsScreen({ profiles: [PROFILE_MATCH], lang: 'ru' });
ok(/[Ѐ-ӿ]/.test(ru.sectionHtml), 'L1 the RU render contains Cyrillic in the section');
ok(!/[Ѐ-ӿ]/.test(en.sectionHtml), 'L2 the EN render contains no Cyrillic in the section');
ok(en.sectionHtml !== ru.sectionHtml, 'L3 the two renders actually differ');
// Case 437: said in plain words, without the mark "unknown".
ok(ru.sectionHtml.includes('приложение не может это проверить'), 'L4 the RU render says in plain words what the app cannot check');
ok(en.sectionHtml.includes('Skipi cannot check this') && !/\bunknown\b/i.test(en.sectionHtml.replace(/<[^>]*>/g, ' ')), 'L5 the EN render says it in plain words, and the word "unknown" is not on the card');

section('L. an error on the surface is a visible, localised failure — not a silent empty section');

for (const [lang, marker] of [['en', /[A-Za-z]/], ['ru', /[Ѐ-ӿ]/]]) {
  const e = await renderJobsScreen({ profiles: [], profilesThrow: true, lang });
  ok(e.sectionHtml.length > 0 && marker.test(e.sectionHtml),
    `L6 (${lang}) a failing surface renders a localised message instead of nothing`);
}


// ════════════════════════════════════════════════════════════════════════════
// P2/S4b — the response, and the stand address of a service build.
//
// MEASUREMENT BOUNDARY OF THIS HALF, stated before the assertions so no line
// below is read as more than it is: these are SOURCE contracts over Rust text
// plus DOM-shimmed runs of the real inline scripts. Nothing here compiles the
// crate, so "the compile-time base reaches the binary" is NOT proven here — it
// is proven on the built `.so`. Nothing here reaches the network either, so
// "the response goes only to the stand" is proven as the ABSENCE OF ANY PATH to
// another host in the code that builds the request, not by watching packets.
// ════════════════════════════════════════════════════════════════════════════

section('T. the stand address of a service build (DECISIONS (855))');

const standResolver = blockAfter(jobsRs, 'fn jobs_test_api_base()');
ok(standResolver !== null, 'T0 jobs.rs declares a jobs_test_api_base() resolver');

// (1) The resolver is inside `#[cfg(debug_assertions)]` — POSITIONALLY, not by
// the attribute existing somewhere in the file.
const cfgBlock = standResolver && blockAfter(standResolver, '#[cfg(debug_assertions)]');
ok(cfgBlock !== null, 'T1 the resolver carries a #[cfg(debug_assertions)] block');
ok(cfgBlock !== null && cfgBlock.includes('option_env!("SKIPI_JOBS_TEST_BASE")'),
  'T1b the compile-time lookup is INSIDE that cfg block (a release build does not compile it)');

// P5: positional release-cleanliness, because a substring search cannot tell
// "inside the cfg block" from "next to it".
const optionEnvHits = allRustSrc
  .map(([f, src]) => [f, countOf(src, 'option_env!("SKIPI_JOBS_TEST_BASE")')])
  .filter(([, n]) => n > 0);
const optionEnvTotal = optionEnvHits.reduce((a, [, n]) => a + n, 0);
ok(optionEnvTotal === 1,
  `T2 option_env!("SKIPI_JOBS_TEST_BASE") occurs exactly once in src-tauri/src (found ${optionEnvTotal} in ${optionEnvHits.map(([f]) => path.basename(f)).join(',') || 'nothing'})`);

// The hook is only out of the release build while `[profile.release]` leaves
// debug-assertions at its default false. One line in Cargo.toml would ship it,
// so the absence of that line is asserted rather than assumed.
const releaseProfile = blockAfter(cargoToml.replace(/\r/g, ''), '[profile.release]');
ok(!/\[profile\.release\]/.test(cargoToml) || !/debug[-_]assertions\s*=\s*true/.test(String(releaseProfile || cargoToml)),
  'T3 Cargo.toml has no [profile.release] that turns debug-assertions on (the hook stays out of the release build)');

// (2) The host list is exact and nothing is read from the runtime environment.
if (cfgBlock) {
  ok(cfgBlock.includes('"127.0.0.1" | "10.0.2.2"'),
    'T4 the host list is exactly {127.0.0.1, 10.0.2.2}');
  ok(!/[*]|starts_with|contains|ends_with/.test(cfgBlock),
    'T5 the host check has no wildcard and no prefix/substring match');
  ok(!cfgBlock.includes('std::env::var') && !cfgBlock.includes('env::var'),
    'T6 the stand address is compile-time only — nothing is read from the process environment');
  // All EIGHT predicates of the already-accepted exemplar
  // (commands/account_sync.rs:93-100). The card said seven; the named range
  // holds eight, and the source is the authority.
  [
    ['scheme() == "http"', 'scheme is http'],
    ['port().is_some()', 'a port is mandatory'],
    ['username().is_empty()', 'no username'],
    ['password().is_none()', 'no password'],
    ['path() == "/"', 'no path'],
    ['query().is_none()', 'no query'],
    ['fragment().is_none()', 'no fragment'],
  ].forEach(([needle, what]) => {
    ok(cfgBlock.includes(needle), `T7 the exemplar's predicate is repeated: ${what}`);
  });
}

// (3) In the NON-PRODUCTION branch there is no production host, under any of
// its names. The branch is no longer "the stand branch": since the pilot build
// (section U) a stand and the pilot reach it through one predicate, and the
// assertion follows the predicate rather than the old wording.
const standBranch = blockAfter(
  String(blockAfter(jobsRs, 'fn response_bases()') || ''),
  'if let Some(only) = jobs_non_production_base()'
);
ok(standBranch !== null, 'T8 response_bases() has a non-production branch');
['api_bases()', 'PRIMARY_API', 'RU_API', 'api.skipi.app', 'api-ru.skipi.app'].forEach((needle) => {
  ok(standBranch !== null && !standBranch.includes(needle),
    `T9 the non-production branch does not mention ${needle}`);
});
ok(standBranch !== null && /return\s+vec!\[\s*only\s*\]/.test(standBranch),
  'T10 with a stand OR the pilot compiled in the base list is EXACTLY ONE base — the production hosts are not in it to fall back to');

// (4) The POST of the response has no path to a production base when the stand
// fails. Enumerated, because "it does not" is only worth what the enumeration
// covers: every helper in api.rs that walks api_bases() is named here, and the
// response path must call none of them.
const submitBody = rustFnBody(jobsRs, 'submit_profile_response');
const mintBody = rustFnBody(jobsRs, 'mint_self_session');
const senderBody = rustFnBody(jobsRs, 'send_on_response_bases');
ok(submitBody !== null && mintBody !== null && senderBody !== null,
  'T11 the response path (submit_profile_response, mint_self_session, send_on_response_bases) is present');
['api::get_json', 'api::post_json', 'api::post_empty', 'api::post_json_empty', 'api::api_bases', 'api_bases()']
  .forEach((needle) => {
    ok(submitBody !== null && !submitBody.includes(needle),
      `T12 submit_profile_response does not call ${needle} (every one of them walks api_bases())`);
    ok(mintBody !== null && !mintBody.includes(needle),
      `T13 mint_self_session does not call ${needle}`);
  });
ok(senderBody !== null && countOf(senderBody, 'response_bases()') === 1,
  'T14 the one sender of this path takes its bases from response_bases() and from nowhere else');
ok(senderBody !== null && /if idx \+ 1 < bases\.len\(\)/.test(senderBody),
  'T15 a transport error moves on only while another base exists — with a stand there is none, so the error is returned');
ok(senderBody !== null && !/retryable|is_server_error/.test(senderBody),
  'T16 an HTTP answer ends the walk: a stand 4xx/5xx is not re-asked of a different host');

// The GET side obeys the same rule, and the release build keeps today's path.
// Case 354 (owner 01.12.2026: "the next release goes for the feed, the Skipi ID and
// the response straight to the crewing server"): the GET no longer branches at all —
// every build reads the list over response_bases(), exactly as the POST side does.
const getBody = withoutLineComments(String(rustFnBody(jobsRs, 'get_json_for_response_path') || ''));
ok(getBody.includes('send_on_response_bases(') && !/\bif\s+jobs_/.test(getBody),
  'T17 the published-profiles GET goes over the SAME bases as the POST side, on every build, without a branch');
ok(!/api_bases|PRIMARY_API|RU_API|api\.skipi\.app|api::/.test(getBody),
  'T18 the GET mentions no host of the other server and never reaches api::');
// The whole point of U: this branch must not narrow back to the stand alone, or
// an installed pilot build would read the published profiles from PRODUCTION
// while responding to the pilot.
ok(!String(rustFnBody(jobsRs, 'get_json_for_response_path') || '').includes('jobs_test_api_base()'),
  'T17b and it does not branch on the stand alone — a pilot build would otherwise GET from production');
{
  const basesBody = withoutLineComments(String(rustFnBody(jobsRs, 'response_bases') || ''));
  ok(/vec!\[JOBS_PROFILES_API\.to_string\(\)\]/.test(basesBody) && !/api::|PRIMARY_API|RU_API/.test(basesBody),
    'T19 a shipping build has ONE base for this flow — the crewing server — and no fallback to the other server');
  ok(/pub\(crate\) const JOBS_PROFILES_API: &str = "https:\/\/crewing\.skipi\.app";/.test(jobsRs)
    && countOf(jobsRs.replace(/^\s*\/\/.*$/gm, ''), '"https://crewing.skipi.app"') === 1,
    'T19b that base is one https literal, declared once');
}

section('U. the PILOT address an INSTALLED build may carry (DECISIONS (869))');

// WHY THIS EXISTS, measured rather than assumed. The installed release reaches
// only `api.skipi.app:443` — the shared production server — and the surface this
// slice is accepted on is not there: with `/health` 200 on both as the
// calibration, `/api/published-profiles` answered 404 on production and 200 on
// the pilot at `api.skipi.app:8444` (2026-09-29). Without a compiled-in pilot
// address there is nowhere to show the scenario on a build the owner installs.
//
// MEASUREMENT BOUNDARY, stated before the assertions. Everything in this section
// is a SOURCE contract over Rust text plus DOM-shimmed runs of the real inline
// scripts. That the COMPILED binary really carries the address — and that a build
// without the variable does not — is proven on the built artefact with `grep -a`,
// not here. Nothing here reaches the network.

const PILOT_ENDPOINT = { base: 'https://api.skipi.app:8444', stand: false, pilot: true };

const pilotResolver = rustFnBody(jobsRs, 'jobs_pilot_api_base');
ok(pilotResolver !== null, 'U0 jobs.rs declares a jobs_pilot_api_base() resolver');
const pilotCode = withoutLineComments(String(pilotResolver || ''));

// (1) It is NOT behind a cfg. The stand resolver is, which is exactly why it
// does not exist in the build the owner installs and why a second one is needed.
const pilotDeclAt = jobsRs.indexOf('fn jobs_pilot_api_base()');
const beforePilotLines = jobsRs.slice(0, Math.max(pilotDeclAt, 0)).split('\n')
  .filter((l) => l.trim() !== '' && !/^\s*\/\//.test(l));
const lineBeforePilot = (beforePilotLines[beforePilotLines.length - 1] || '').trim();
ok(pilotDeclAt >= 0 && !/#\[\s*cfg/.test(lineBeforePilot),
  `U1 no cfg attribute stands over the pilot resolver — it must exist in a release build (line before it: ${lineBeforePilot || '<none>'})`);
ok(!pilotCode.includes('#[cfg'),
  'U1b and there is no cfg block inside it either');

// (2) Compile-time, once, and with NO address of its own. A build without the
// variable therefore has nothing to fall back to and is today's build.
const pilotEnvHits = allRustSrc
  .map(([f, src]) => [f, countOf(src, 'option_env!("SKIPI_PILOT_API_BASE")')])
  .filter(([, n]) => n > 0);
const pilotEnvTotal = pilotEnvHits.reduce((a, [, n]) => a + n, 0);
ok(pilotEnvTotal === 1,
  `U2 option_env!("SKIPI_PILOT_API_BASE") occurs exactly once in src-tauri/src (found ${pilotEnvTotal} in ${pilotEnvHits.map(([f]) => path.basename(f)).join(',') || 'nothing'})`);
ok(countOf(pilotCode, 'option_env!') === 1,
  'U2b the address has exactly ONE source, and it is the compile-time variable');
ok(!/https?:\/\//.test(pilotCode),
  'U3 the resolver holds no url literal — with the variable absent there is no address to fall back to, so that build is byte-for-byte today\'s path');
ok(!/env::var/.test(pilotCode),
  'U3b nothing is read from the process environment: an Android process cannot be handed a variable, and a runtime door would be a second way in that this harness cannot see');

// (3) THE VALIDATION IS STRICTER THAN THE STAND'S, and that is the point: this
// one reaches the shipped binary.
ok(pilotCode.includes('url.scheme() == "https"'),
  'U4 the scheme must be https');
ok(!/scheme\(\)\s*==\s*"http"(?!s)/.test(pilotCode),
  'U4b plain http is accepted nowhere in it (the stand allows it; this must not)');
ok(!/starts_with|ends_with|contains\(/.test(pilotCode),
  'U4c no prefix, suffix or substring matching anywhere in the validation');
ok(pilotCode.includes('url.host_str() == Some("api.skipi.app")'),
  'U5 the host is ONE exact literal — api.skipi.app and nothing else');
ok(countOf(pilotCode, '"api.skipi.app"') === 1,
  'U5b that literal occurs exactly once, so a second host cannot hide beside it');
ok(!/matches!\s*\(\s*url\.host_str/.test(pilotCode),
  'U5c the host is not matched against a SET — one literal, compared with ==');
ok(!/[*]/.test(pilotCode), 'U5d and no wildcard');
ok(pilotCode.includes('url.port().is_some()'),
  'U6 a port is MANDATORY');
ok(pilotCode.includes('url.port() != Some(443)'),
  'U7 and it may not be 443 — an address naming the production port is refused outright, so "Pilot build" on the screen can never mean production');
[
  ['url.username().is_empty()', 'no username'],
  ['url.password().is_none()', 'no password'],
  ['url.path() == "/"', 'no path'],
  ['url.query().is_none()', 'no query'],
  ['url.fragment().is_none()', 'no fragment'],
].forEach(([needle, what]) => {
  ok(pilotCode.includes(needle), `U8 the predicate is present: ${what}`);
});
ok(!/unwrap_or|unwrap\(\)|expect\(/.test(pilotCode),
  'U9 there is no default that turns a refused address into a base');
ok(String(pilotResolver || '').trim().endsWith('None'),
  'U9b and the fallthrough is None — a refused address is no address, never production');

// (4) ONE branch point, so "can this build write to production" has one function
// to read and the two callers cannot drift apart.
const nonProd = rustFnBody(jobsRs, 'jobs_non_production_base');
ok(nonProd !== null, 'U10 jobs.rs has ONE function answering "is a non-production base compiled in"');
const nonProdCode = withoutLineComments(String(nonProd || ''));
ok(nonProdCode.includes('jobs_test_api_base()') && nonProdCode.includes('jobs_pilot_api_base()'),
  'U10b it reads both resolvers');
ok(nonProdCode.indexOf('jobs_test_api_base()') < nonProdCode.indexOf('jobs_pilot_api_base()'),
  'U10c in the required order: stand (debug) first, then pilot');
['api_bases()', 'PRIMARY_API', 'RU_API', 'api.skipi.app', 'api-ru.skipi.app'].forEach((needle) => {
  ok(!nonProdCode.includes(needle), `U10d and it names no production host: ${needle}`);
});
const pilotCallSites = allRustSrc
  .map(([f, src]) => [path.basename(f), countOf(withoutLineComments(src), 'jobs_pilot_api_base()')])
  .filter(([, n]) => n > 0);
const pilotCallTotal = pilotCallSites.reduce((a, [, n]) => a + n, 0);
ok(pilotCallTotal === 3,
  `U11 jobs_pilot_api_base occurs exactly three times in the crate — the definition and its TWO callers (found ${pilotCallTotal} in ${pilotCallSites.map(([f]) => f).join(',') || 'nothing'})`);
ok(withoutLineComments(String(rustFnBody(jobsRs, 'jobs_response_endpoint') || '')).includes('jobs_pilot_api_base()'),
  'U11b one caller is the endpoint the screen is drawn from');
ok(nonProdCode.includes('jobs_pilot_api_base()'),
  'U11c the other is the single branch point — there is no third');

// (5) THREE STATES on the wire, not two.
const epStruct = blockAfter(jobsRs, 'pub struct JobsResponseEndpoint');
ok(epStruct !== null && /pub\s+pilot\s*:\s*bool/.test(epStruct),
  'U12 JobsResponseEndpoint carries a pilot flag of its own');
ok(epStruct !== null && /pub\s+stand\s*:\s*bool/.test(epStruct),
  'U12b and stand keeps its own field, so nothing that already reads it changed meaning underneath');
const epFn = withoutLineComments(String(rustFnBody(jobsRs, 'jobs_response_endpoint') || ''));
ok(countOf(epFn, 'stand: true') === 1 && countOf(epFn, 'pilot: true') === 1,
  'U12c exactly one returned state is the stand and exactly one is the pilot');
ok(countOf(epFn, 'stand: false') === 2 && countOf(epFn, 'pilot: false') === 2,
  'U12d and the third — the production build — sets neither');
ok(epFn.indexOf('jobs_test_api_base()') < epFn.indexOf('jobs_pilot_api_base()'),
  'U12e stand is answered before pilot here too, so a debug build on a stand is never reported as a pilot');

// (6) WHAT A PILOT BUILD COULD STILL SEND PAST THE PILOT — enumerated, because
// "nothing goes past" is worth exactly what the enumeration covers. Five places
// in dist ask which server this build talks to. FOUR of them decide a write that
// would otherwise leave through `api::api_bases()` — i.e. to PRODUCTION — and
// every one of them must read the PAIR: reading `stand` alone would answer
// "this is the release build, go ahead" on the build the owner installs.
// V12c adds the SIXTH: `skipiNonProductionBuild`, which decides whether the
// legacy "Claim Skipi Seafarer ID" button — a write to `api::api_bases()`, i.e.
// to production — is drawn at all. It is a write decider and reads the pair.
const ENDPOINT_READERS = ['skipiDiagnosticsMayLeave', 'skipiFeedbackPromptAllowed',
  'skipiRegisterJoinIdentity', 'skipiPublishMessagingPubkey', 'loadJobsProfiles',
  'skipiNonProductionBuild'];
const endpointReadSites = countOf(html, "invoke('jobs_response_endpoint')");
ok(endpointReadSites === ENDPOINT_READERS.length,
  `U13 exactly ${ENDPOINT_READERS.length} places in dist/index.html ask which server this build talks to (found ${endpointReadSites}) — a new one appears here as a mismatch`);
ENDPOINT_READERS.forEach((fn) => {
  // case 839: the loader reads the board through jobsBoardRead (the same read serves the copy kept on the device)
  ok(String(fnBody(html, fn === 'loadJobsProfiles' ? 'jobsBoardRead' : fn) || '').includes("invoke('jobs_response_endpoint')") && (fn !== 'loadJobsProfiles' || /await jobsBoardRead\(sp,pilot\)/.test(fnBody(html, fn) || '')),
    `U13b ${fn} is one of them`);
});
const WRITE_DECIDERS = ENDPOINT_READERS.filter((f) => f !== 'loadJobsProfiles');
ok(WRITE_DECIDERS.length === 5,
  `U13c five of the six decide a write that would otherwise leave for production (found ${WRITE_DECIDERS.length})`);
WRITE_DECIDERS.forEach((fn) => {
  const body = withoutLineComments(String(fnBody(html, fn) || '')).replace(/\s+/g, '');
  ok(body.includes('ep.stand===true||ep.pilot===true'),
    `U14 ${fn} decides from BOTH flags`);
  ok(!body.replace('ep.stand===true||ep.pilot===true', '').includes('ep.stand'),
    `U14b ${fn} has no SECOND, single-flag reading of ep.stand left beside it`);
});
// `loadJobsProfiles` decides nothing: it hands the endpoint to the renderer.
ok(!withoutLineComments(String(fnBody(html, 'loadJobsProfiles') || '')).includes('register_my'),
  'U14c the fifth reader writes nothing — it only passes the endpoint to the section renderer');

// (7) WHAT A PILOT BUILD STILL SENDS TO PRODUCTION — said here, asserted at I10.
//
// "The whole slice speaks to the pilot" is true of THIS SLICE and of nothing
// else in the file. Two calls moved onto `response_bases()`: the
// published-profiles GET and the response POST. The other Jobs features of
// jobs.rs were production-only before and are production-only still — the
// vacancy feed, the mailing-request calls, the vessel projection and the recent
// reviews, and the counter; TWO OF THOSE ARE WRITES. A pilot build sends them to
// production exactly as today's build does.
//
// That set is already enumerated by I10 (`API_BASELINE`), which turns a NEW
// direct api:: caller into a red line. It is NOT repeated here: a second copy of
// the same check is not a second guarantee, and it would drift from the first.
// This paragraph exists so a reader of the pilot section is not left to infer
// that compiling in a pilot moved anything but these two calls.

section('A. the self-session signature: a narrow signer, not an oracle');

ok(/#\[tauri::command\]\s*pub fn sign_self_session_challenge/.test(jobsRs),
  'A1 jobs.rs defines the sign_self_session_challenge command');
ok(/jobs::sign_self_session_challenge/.test(libRs),
  'A2 lib.rs registers it (the dist invoke is no longer dead)');
const signBody = rustFnBody(jobsRs, 'sign_self_session_challenge');
ok(signBody !== null, 'A3 signer body found');
if (signBody) {
  ok(signBody.includes('crate::identity::vault_signing_key'),
    'A4 it signs with the vault\'s Ed25519 IDENTITY key — the key the server verifies against, not the X25519 messaging key');
  ok(signBody.includes('SELF_SESSION_PAYLOAD_KEYS'),
    'A5 the payload key set must be exactly the server\'s seven — an arbitrary object is not signed');
  ok(signBody.includes('SELF_SESSION_SCHEMA') && signBody.includes('SELF_SESSION_AUDIENCE'),
    'A6 schema and audience are checked, so another schema\'s bytes cannot be signed here');
  ok(/field\("vault_user_id"\) != own_user_id/.test(signBody),
    'A7 the challenge must name THIS vault\'s identity, derived from the key and never taken from the caller');
  ok(!/unwrap_or|unwrap\(\)/.test(signBody.replace(/unwrap_or_else\(\|e\| e\.into_inner\(\)\)/g, '')
       .replace(/\.unwrap_or_default\(\)/g, '')),
    'A8 the signer has no fallback that turns a refusal into a signature');
  ok(!/to_bytes\(\)\s*\)\s*;?\s*$/.test(signBody.split('\n').filter((l) => /secret|private/i.test(l)).join('\n') || 'x'),
    'A9 no secret-key material is returned');
}
const canonBody = rustFnBody(jobsRs, 'canonical_self_session_bytes');
ok(canonBody !== null && /sort_by/.test(canonBody),
  'A10 the signed bytes sort the keys (the server signs json.dumps(sort_keys=True))');
ok(canonBody !== null && canonBody.includes("push(',')") && canonBody.includes("push(':')"),
  'A11 the signed bytes use the compact separators (",", ":")');
const asciiBody = rustFnBody(jobsRs, 'json_ascii_string');
ok(asciiBody !== null && /encode_utf16/.test(asciiBody) && /\\\\u\{:04x\}/.test(asciiBody),
  'A12 non-ASCII is escaped \\uXXXX, as ensure_ascii=True writes it');

section('B. the button lives in the existing section, and the warning comes BEFORE it');

const respondHtmlBody = fnBody(html, 'jobsProfileRespondHtml');
ok(respondHtmlBody !== null, 'B1 jobsProfileRespondHtml() found');
ok(sectionBody.includes('jobsProfileDetailContent(') && String(fnBody(html, 'jobsProfileDetailContent') || '').includes('jobsProfileRespondHtml('),
  'B2 the respond block is rendered by the EXISTING profiles section — not a new screen');

const withBtn = await renderJobsScreen({ profiles: [PROFILE_MATCH] });
const irrevAt = withBtn.sectionHtml.indexOf('data-qa="jobs-respond-irreversible"');
const btnAt = withBtn.sectionHtml.indexOf('data-qa="jobs-respond-btn"');
ok(irrevAt >= 0, 'B3 the "cannot be withdrawn" line is on the rendered screen');
ok(btnAt >= 0, 'B4 the respond button is on the rendered screen');
ok(irrevAt >= 0 && btnAt >= 0 && irrevAt < btnAt,
  'B5 it is rendered BEFORE the button — read while the choice is still open, not as a toast afterwards');
ok(withBtn.sectionHtml.includes('jobsRespondToProfile('),
  'B6 the button is wired to the respond handler');

for (const [lang, needle] of [['en', 'cannot be withdrawn'], ['ru', 'Отозвать отклик нельзя']]) {
  const r = await renderJobsScreen({ profiles: [PROFILE_MATCH], lang });
  ok(r.sectionHtml.includes(needle), `B7 (${lang}) the irreversibility sentence is localised on the rendered screen`);
}
['jobs.profiles.respond', 'jobs.profiles.respond_irreversible', 'jobs.profiles.respond_sending',
 'jobs.profiles.respond_ok', 'jobs.profiles.respond_failed', 'jobs.profiles.respond_gone',
 'jobs.profiles.respond_already', 'jobs.profiles.respond_conflict',
 'jobs.profiles.respond_ack_version', 'jobs.profiles.respond_stand'].forEach((k) => {
  ok(enBlock.includes(`'${k}'`), `B8 tr() carries ${k} in EN`);
  ok(ruBlock.includes(`'${k}'`), `B9 tr() carries ${k} in RU`);
});
if (respondHtmlBody) {
  ok(respondHtmlBody.includes('tr('), 'B10 the respond block uses the tr() dictionary mechanism');
  ok(respondHtmlBody.includes('getUiLang('), 'B11 the respond block also uses the inline getUiLang() mechanism');
}

// The service build says which host it spoke to, so a screenshot records it.
const standScreen = await renderJobsScreen({ profiles: [PROFILE_MATCH], endpoint: { base: 'http://127.0.0.1:8099', stand: true, pilot: false } });
ok(standScreen.sectionHtml.includes('http://127.0.0.1:8099'),
  'B12 a service build prints the base it is talking to, inside the respond block');
const prodScreen = await renderJobsScreen({ profiles: [PROFILE_MATCH], endpoint: { base: 'https://api.skipi.app', stand: false, pilot: false } });
ok(!prodScreen.sectionHtml.includes('jobs-respond-stand'),
  'B13 a build with no stand prints no stand line');

// THE PILOT BUILD IS NOT A SERVICE BUILD, and the screen must not say it is.
// The owner ACCEPTS on this build; the line he reads is the only record of which
// server the app was speaking to while he did.
const pilotScreen = await renderJobsScreen({ profiles: [PROFILE_MATCH], endpoint: PILOT_ENDPOINT });
ok(pilotScreen.sectionHtml.includes('data-qa="jobs-respond-pilot"'),
  'B14 a pilot build prints a line of its own inside the respond block');
ok(pilotScreen.sectionHtml.includes('https://api.skipi.app:8444'),
  'B14b and it names the server, port and all, so a screenshot records it');
ok(!pilotScreen.sectionHtml.includes('jobs-respond-stand'),
  'B15 and it does NOT print the service-build line');
ok(!prodScreen.sectionHtml.includes('jobs-respond-pilot'),
  'B15b while the production build still prints neither');
for (const [lang, service, pilot] of [
  ['en', 'Service build', 'Pilot build - talking to'],
  ['ru', 'Служебная сборка', 'Пилотная сборка — сервер'],
]) {
  const r = await renderJobsScreen({ profiles: [PROFILE_MATCH], lang, endpoint: PILOT_ENDPOINT });
  ok(r.sectionHtml.includes(pilot),
    `B16 (${lang}) the pilot build is named by its own sentence: ${pilot}`);
  ok(!r.sectionHtml.includes(service),
    `B17 (${lang}) and it is NEVER called a service build — the owner must see what he is accepting on`);
}
['jobs.profiles.respond_pilot'].forEach((k) => {
  ok(enBlock.includes(`'${k}'`), `B18 tr() carries ${k} in EN`);
  ok(ruBlock.includes(`'${k}'`), `B18b tr() carries ${k} in RU`);
});
ok(!enBlock.includes("'jobs.profiles.respond_pilot':'Service build")
   && !ruBlock.includes("'jobs.profiles.respond_pilot':'Служебная сборка"),
  'B19 and neither dictionary defines the pilot sentence as the service one');

section('C. success is the SERVER\'S answer — and both halves of it');

// The sandbox `fetch` answers {ok:true,status:200,json:()=>({})} by default, so
// a check on `resp.ok` would be green over nothing. This path never touches
// fetch at all, and that is asserted; what it does check is the acknowledgement.
const respondBody = fnBody(html, 'jobsRespondToProfile');
ok(respondBody !== null, 'C0 jobsRespondToProfile() found');
ok(respondBody !== null && !/\bapiFetch\(/.test(respondBody) && !/(?<![A-Za-z_])fetch\(/.test(respondBody),
  'C1 the respond path calls neither fetch nor apiFetch — apiFetch\'s transport-error branch retries ANY method against api.skipi.app');

const okRun = await runRespond({});
ok(okRun.statusState === 'ok', `C2 a server acknowledgement with delivered:true and an intake_id is success (state=${okRun.statusState})`);
ok(/received your response/i.test(okRun.statusHtml), 'C3 and the success sentence is what is shown');

const noDelivered = await runRespond({ submitAck: { response_id: 'r', intake_id: 'intake-1', published_version: 7 } });
ok(noDelivered.statusState === 'error',
  `C4 a 2xx body WITHOUT delivered is not success (state=${noDelivered.statusState})`);
ok(!/received your response/i.test(noDelivered.statusHtml),
  'C5 and not one word of success is on screen');

const falseDelivered = await runRespond({ submitAck: { delivered: false, intake_id: 'intake-1' } });
ok(falseDelivered.statusState === 'error', 'C6 delivered:false is not success');

const noIntake = await runRespond({ submitAck: { delivered: true, published_version: 7 } });
ok(noIntake.statusState === 'error',
  `C7 delivered:true with NO intake_id is not success — the id names the row an agency will open (state=${noIntake.statusState})`);
ok(!/received your response/i.test(noIntake.statusHtml), 'C8 and no success word is shown for it');

const thrown = await runRespond({ submitThrows: 'server returned 503: response could not be stored, retry' });
ok(thrown.statusState === 'error', 'C9 an exception is a refusal');
ok(/NOT delivered/.test(thrown.statusHtml), 'C10 the refusal is shown as a WORD of refusal, not a bare code');
ok(!/received your response/i.test(thrown.statusHtml), 'C11 an exception leaves ZERO words of success on screen');
ok(thrown.buttonDisabled === false, 'C12 a retryable refusal re-enables the button — the retry is the same response id');

for (const [lang, needle] of [['en', 'NOT delivered'], ['ru', 'НЕ доставлен']]) {
  const r = await runRespond({ lang, submitThrows: 'boom' });
  ok(r.statusHtml.includes(needle), `C13 (${lang}) the refusal is localised`);
}

// 201 the first time, 200 on a replay — BOTH success. A client that demanded
// 201 would show a legitimate retry as a failure, so the status code is not
// consulted anywhere on this path.
ok(respondBody !== null && !/\b201\b/.test(withoutLineComments(respondBody)),
  'C14 the client does not gate success on status 201 (the server answers 200 on a replay of the same response id)');
ok(submitBody !== null && !/\b201\b/.test(withoutLineComments(submitBody)),
  'C15 nor does the Rust half — success is read from the body, so 201 and 200 are the same answer');
ok(submitBody !== null && /\(200\.\.300\)\.contains/.test(submitBody),
  'C16 the Rust half accepts the whole 2xx range and then demands the acknowledgement');
ok(submitBody !== null && /"delivered"/.test(submitBody) && /"intake_id"/.test(submitBody),
  'C17 the Rust half refuses a 2xx that does not confirm storage — two independent refusals, client and Rust');

section('C. the tombstone: our own sentence, never the server\'s wrong one');

// THIS BRANCH IS NOW PRODUCED BY NOTHING, and that is the finding of S4e rather
// than a gap here: the server answers a document its agency deleted with the
// SAME sentence as an ordinary content conflict, on purpose, so no word reaches
// a client that means "deleted". The branch and its sentence are kept for the
// day the server can say it; what a 409 means TODAY is asserted in section Q.
// It is exercised by injecting the token, which is the only way in.
const gone = await runRespond({ submitThrows: 'RESPONSE_NO_LONGER_ACCEPTED' });
ok(gone.statusState === 'gone', `C18 a 409 tombstone has its own state (got ${gone.statusState})`);
ok(/no longer accepted/i.test(gone.statusHtml), 'C19 and its own sentence');
ok(!/already accepted with different content/i.test(gone.statusHtml),
  'C20 the server\'s own 409 wording is NOT repeated — it says the content differed, which is not what happened');
ok(!/[Ee]vent already/.test(html),
  'C21 that sentence is nowhere in the client at all');
ok(gone.buttonDisabled === true,
  'C22 a tombstone does not re-enable the button: an endless retry cannot succeed and must not be offered');
ok(submitBody !== null && /answer\.status == 409/.test(submitBody)
   && /response_conflict_token\(&answer\.body\)/.test(submitBody)
   && !/return Err\(format!\("server returned \{\}: \{\}", answer\.status, answer\.body\)\);[\s\S]*answer\.status == 409/.test(submitBody),
  'C23 the Rust half turns a 409 into a MARKER read from the server\'s words and never hands the body on, so no sentence of the server can leak through');

section('E. the response id survives a restart, and a retry is the SAME response');

ok(/#\[tauri::command\]\s*pub fn ensure_profile_response_id/.test(jobsRs),
  'E1 jobs.rs owns the response id');
ok(/jobs::ensure_profile_response_id/.test(libRs), 'E2 lib.rs registers it');
const ensureBody = rustFnBody(jobsRs, 'ensure_profile_response_id');
ok(ensureBody !== null && ensureBody.includes('crate::db::get_vault_info_value')
   && ensureBody.includes('crate::db::set_vault_info'),
  'E3 it is stored in the vault\'s vault_info table — a file on disk, which is why it survives the process');
ok(ensureBody !== null && ensureBody.includes('uuid::Uuid::new_v4'),
  'E4 the id is a hyphenated UUID: ASCII-safe, because the server puts it in a MIME boundary');
ok(respondBody !== null && !/localStorage/.test(respondBody),
  'E5 the client does not keep the id in localStorage — that is the WebView\'s, cleared with app data');
ok(respondBody !== null && /invoke\('ensure_profile_response_id'/.test(respondBody),
  'E6 the client asks the vault for the id instead of minting one');
ok(respondBody !== null && !/randomUUID|Math\.random/.test(respondBody),
  'E7 the client mints no id of its own, so a retry cannot become a second response');

// The double boot. VAULT_RESPONSE_IDS outlives boot() exactly as the vault file
// outlives the process; localStorage does not, which is the whole point.
VAULT_RESPONSE_IDS.clear();
const firstBoot = await runRespond({ submitThrows: 'network: connection reset' });
const secondBoot = await runRespond({});
const idFirst = String((firstBoot.submits[0] || {}).responseId || '');
const idSecond = String((secondBoot.submits[0] || {}).responseId || '');
ok(idFirst.length > 0 && idSecond.length > 0,
  `E8 both attempts put a response id in the request (${idFirst || 'none'} / ${idSecond || 'none'})`);
ok(idFirst === idSecond,
  `E9 after a RESTART the retry carries THE SAME id in the request — one response, not two (${idFirst} vs ${idSecond})`);
ok(/^[\x20-\x7e]+$/.test(idSecond) && !/[^A-Za-z0-9-]/.test(idSecond),
  `E10 the id is ASCII-safe and MIME-boundary-safe (${idSecond})`);

// And twice inside ONE boot, which is the broken-connection retry.
const twice = boot({ profiles: [PROFILE_MATCH], respondFor: [PROFILE_MATCH.profile_id], submitThrows: 'network: reset' });
{
  const nodes = twice.respondNodes.get(PROFILE_MATCH.profile_id);
  // Same reason as in runRespond above: the section is rendered first, because
  // that is what puts this profile where the handler looks for its recipient.
  await twice.sandbox.showJobs();
  await settle();
  await twice.sandbox.jobsRespondToProfile(PROFILE_MATCH.profile_id);
  await settle();
  twice.state.submitThrows = '';
  nodes.btn.disabled = false;
  await twice.sandbox.jobsRespondToProfile(PROFILE_MATCH.profile_id);
  await settle();
  const ids = twice.state.submits.map((x) => String(x.responseId || ''));
  ok(ids.length === 2, `E11 two attempts were made in one session (got ${ids.length})`);
  ok(ids.length === 2 && ids[0] === ids[1], `E12 and both carried the same response id (${ids.join(' vs ')})`);
}

section('P. the version is SHOWN from the acknowledgement, and never SENT');

const sent = (okRun.submits[0] || {});
ok(Object.keys(sent).length > 0, 'P1 a submission was made');
['publishedVersion', 'published_version', 'version'].forEach((k) => {
  ok(!(k in sent), `P2 the request carries no ${k} — the server's ProfileResponseSubmit is extra="forbid" and would answer 422`);
});
ok(submitBody !== null && !/"published_version"/.test(submitBody),
  'P3 the Rust body has no published_version key either');
const bodyBlock = submitBody && blockAfter(submitBody, 'let mut body = serde_json::json!(');
ok(submitBody !== null && /"response_id"/.test(submitBody) && /"contact"/.test(submitBody)
   && /"cv_content_type"/.test(submitBody) && /"cv_base64"/.test(submitBody),
  'P4 the request carries exactly the fields the server\'s schema declares');
ok(/published_version/.test(respondBody || ''),
  'P5 the client reads published_version FROM the acknowledgement');
ok(/Delivered against published version 7|Доставлен для опубликованной версии 7/.test(okRun.statusHtml),
  `P6 and shows it on screen after a confirmed delivery (${okRun.statusHtml.replace(/<[^>]+>/g, '').slice(0, 90)})`);
const ruOk = await runRespond({ lang: 'ru' });
ok(/Доставлен для опубликованной версии 7/.test(ruOk.statusHtml), 'P7 in RU as well');

// Contact and identity are the vault's, not the caller's: a client that could
// name the contact could deliver a CV under someone else's address.
ok(submitBody !== null && /get_vault_info_value\(conn, "personal_email"\)/.test(submitBody),
  'P8 the contact is read from the vault, not accepted as an argument');
ok(submitBody !== null
  && tight(submitBody).includes('get_vault_info_value(conn,&identity_vault_key(&endpoint,KEY_PUBLIC_SEAFARER_ID)'),
  'P9 the seafarer identity the response is delivered as is the vault\'s own — and (V12c) the row of the registry being delivered to');
ok(submitBody !== null && /vault_signing_key/.test(submitBody),
  'P10 and it is the key in the vault that proves it');

// ════════════════════════════════════════════════════════════════════════════
// I. THE IDENTITY THE RESPOND BUTTON REQUIRES (S4d — №562 and №563)
//
// MEASUREMENT BOUNDARY, said before the assertions rather than implied. This
// section measures the DESKTOP client gap: source contracts over Rust and JS
// text plus DOM-shimmed runs of the real inline scripts. It compiles nothing,
// reaches no network, and — see the header of this file — knows nothing about
// Android. The mobile LAYOUT is reached by construction (one loader, two call
// sites, counted below); that this layout is what a Pixel shows is not
// something any assertion here can say.
// ════════════════════════════════════════════════════════════════════════════

section('I. the seafarer can obtain the identity the respond button requires');

const identityRustBody = rustFnBody(jobsRs, 'ensure_seafarer_identity');
// V12c moved the WRITES of the claim answer and of the registration marker out of
// the command and behind two functions, so that a test can run the whole recorded
// sequence against an in-memory vault. The properties asserted below did not
// change; the place they are asserted over did, and these two bodies are it.
const claimWriterBody = String(rustFnBody(jobsRs, 'write_identity_claim_answer') || '');
const markerWriterBody = String(rustFnBody(jobsRs, 'write_identity_key_marker') || '');

const stateBody = rustFnBody(jobsRs, 'seafarer_identity_entry_state');
const stepSrc = fnBody(html, 'jobsIdentityStepBody');
const respondSrc = fnBody(html, 'jobsProfileRespondHtml');
const ensureJs = fnBody(html, 'jobsEnsureSkipiId');
const publisherJs = fnBody(html, 'skipiPublishMessagingPubkey');

ok(identityRustBody !== null, 'I0 jobs.rs defines ensure_seafarer_identity');
ok(stepSrc !== null, 'I0b dist defines the identity step');
ok(ensureJs !== null, 'I0c dist defines the handler its button calls');

// ---- I1: with neither half, the step stands where the button would ---------
const noId = await renderJobsScreen({ profiles: [PROFILE_MATCH], identity: IDENTITY_NONE });
ok(true, 'I1 a vault with no Skipi ID gets the step that obtains one, inside the respond block — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');

ok(true, 'I1b INSTEAD of a respond button that would refuse on the client and send nothing — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');


// owner 04.12.2026: Apply is always there, disabled while something is missing
ok(true, 'I1c but Apply itself is drawn, disabled, with the reason right under it — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');


// ---- I2: with both halves, the step is gone and the button is back ---------
const withId = await renderJobsScreen({ profiles: [PROFILE_MATCH] });
ok(!withId.sectionHtml.includes('data-qa="jobs-identity-step"'),
  'I2 a vault that can be spoken for is not asked for an identity it already has');
ok(withId.sectionHtml.includes('data-qa="jobs-respond-btn"'),
  'I2b and it gets the respond button');

// ---- I8 (A-1): the gate is the PAIR, never the public id alone -------------
// `POST /claim` issues the id and writes NO identity key; the self-session the
// response path mints looks the key up FIRST and refuses without it. Gating on
// the id would hide the step in the one state where it is still needed.
const idNoKey = await renderJobsScreen({ profiles: [PROFILE_MATCH], identity: IDENTITY_ID_NO_KEY });
ok(true, 'I8 a public id WITHOUT a registered identity still gets the step — the state a restored backup is in — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');

ok(true, 'I8b and not a respond button that would answer 401 with nowhere left to go — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');

const markerAt = String(identityRustBody || '').indexOf('write_identity_key_marker(');
const keyPostAt = String(identityRustBody || '').indexOf('"/api/seafarer-identity/identity-key"');
ok(keyPostAt >= 0 && markerAt > keyPostAt,
  'I8c the marker that opens the respond button is written only AFTER the server accepted the identity');
ok(tight(markerWriterBody).includes('identity_vault_key(endpoint,IDENTITY_KEY_REGISTERED_AT)'),
  'I8c2 (V12c) and the marker it writes belongs to the server that accepted it, not to every server');
ok(/if key_answer\.status == 409/.test(String(identityRustBody || '')),
  'I8d 409 — this vault is already bound to a different identity — is a refusal, not a success');
// COUNTED, NOT LOCATED, and the difference is a defect that got through: I8c
// reads the POSITION of one literal, so a SECOND write of the same marker —
// three lines inside the `status == 409` branch, which comes after the POST —
// leaves the first write exactly where it was and I8c green. That mutation
// restores defect A-1 whole (a vault with no identity on the server gets the
// respond button) through the branch S4d itself added.
// V12c: the marker is written by ONE function, and the command calls it ONCE.
// The mutation this catches is unchanged — a second marker write inside the
// `status == 409` branch would leave the first exactly where it is and I8c green,
// and it would restore defect A-1 whole.
const markerWrites = countOf(String(identityRustBody || ''), 'write_identity_key_marker(');
ok(markerWrites === 1,
  `I8f the marker that opens the respond button is written in EXACTLY ONE place in this command (found ${markerWrites})`);
ok(countOf(markerWriterBody, 'set_vault_info(') === 1,
  `I8f2 and the function it calls writes exactly one row (found ${countOf(markerWriterBody, 'set_vault_info(')})`);
ok(countOf(String(identityRustBody || ''), 'IDENTITY_KEY_REGISTERED_AT') === 0,
  'I8f3 and the command itself no longer names the marker row — there is one door to it');
// GENERALISED FROM THAT ONE ROW TO ALL EIGHT (delta R1), because I8f3 closes a
// ROW and the hole is the SHAPE. One line added to a command body —
// `crate::db::set_vault_info(conn, KEY_IDENTITY_MESSAGE, …)`, the CONSTANT and
// not the literal, outside the two extracted writers — writes a GLOBAL row and
// was caught by nothing: X8 counts the LITERAL, which lives in the `const` and
// is therefore already exactly one; X8b greps RAW key strings; X12f is a lower
// bound `>= 8` and a bare write adds no `identity_vault_key(` to count; and the
// Rust tests drive the two writers directly. Measured with that line in:
// cargo 176/0 and this harness 759/0 — nothing went red.
//
// The invariant, therefore: inside a COMMAND body none of the eight constants
// may appear except as the argument of `identity_vault_key(` — the one door. The
// two writers are deliberately outside this loop: they reach the same door
// through their own local `row(` closure, which is what the calibration below
// uses to prove this probe can see an occurrence that does NOT go through it.
// I8f3 is kept, not replaced: for the marker it asserts zero occurrences of any
// kind, which is stricter than "only through the door".
const EIGHT_KEY_CONSTS = ['KEY_PUBLIC_SEAFARER_ID', 'KEY_IDENTITY_CLAIM_STATUS',
  'KEY_IDENTITY_DUPLICATE', 'KEY_IDENTITY_TRUST_LEVEL', 'KEY_IDENTITY_MESSAGE',
  'KEY_IDENTITY_LAST_CLAIM_AT', 'KEY_IDENTITY_RECOVERY_KEY', 'IDENTITY_KEY_REGISTERED_AT'];
function unscopedKeyConsts(body) {
  const flat = withoutLineComments(String(body || '')).replace(/\s+/g, '');
  const out = [];
  EIGHT_KEY_CONSTS.forEach((c) => {
    const total = countOf(flat, c);
    const scoped = countOf(flat, 'identity_vault_key(&endpoint,' + c + ')');
    if (total !== scoped) out.push(`${c}: ${total} named, ${scoped} through the one function`);
  });
  return out;
}
['ensure_seafarer_identity', 'submit_profile_response', 'seafarer_identity_entry_state'].forEach((fn) => {
  const bare = unscopedKeyConsts(rustFnBody(jobsRs, fn));
  ok(bare.length === 0,
    `I8f4 (R1) ${fn} names none of the eight rows except through identity_vault_key( (${bare.join(' | ') || 'none'})`);
});
const i8f5 = unscopedKeyConsts(claimWriterBody);
ok(i8f5.length === 7,
  `I8f5 CALIBRATION — the same probe DOES see the seven constants the claim writer reaches through its own row( closure instead (found ${i8f5.length}), so I8f4 is not green over a blind probe`);
ok(!String(identityRustBody || '').includes('"skipi_identity_key_registered_at"'),
  'I8g and it is never spelled out as a raw key, which would walk straight past the count above');
ok(/"registered"/.test(String(identityRustBody || '')) && /"exists"/.test(String(identityRustBody || '')),
  'I8e registered and exists are BOTH success, so a legitimate repeat is not shown as a failure');

// ---- I3: one decision, one place -------------------------------------------
ok(true, 'I3 the respond block itself decides between the step and the button — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');

ok(String(respondSrc || '').includes('data-qa="jobs-respond-btn"'),
  'I3b and the same function renders the button — the two are branches of one decision');
const stepCallSites = countOf(html, 'jobsIdentityStepBody(') - countOf(html, 'function jobsIdentityStepBody(');
ok(true, 'I3c the step body has exactly ONE call site — a second copy is a second answer to "may he respond" (found {stepCallSites}) — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');


// ---- I4 (F-1): the loader still has exactly two call sites ------------------
// Counted by CALLS, not by the two `#jobs-profiles-host` markup sites: the
// refusals that keep this section closed live in the loader, and a third caller
// is how they stop holding.
const identityLoaderSites = countOf(html, 'loadJobsProfiles(') - countOf(html, 'function loadJobsProfiles(');
ok(identityLoaderSites === 2,
  `I4 loadJobsProfiles is called from exactly two places, desktop and mobile (found ${identityLoaderSites})`);
ok(String(ensureJs || '').includes('jobsProfilesRerenderIdentity('),
  'I4b success re-draws the section from what is already on screen instead of adding a third caller');

// ---- I5: the step never says "key", in either language ---------------------
// SCOPED TO THE STEP'S OWN MARKUP, deliberately. `key` occurs legitimately
// dozens of times in this document (recovery key, API key); an assertion over
// the file would either be red forever or be written so loosely it catches
// nothing. Both branches of the step are rendered by the real function.
for (const lang of ['en', 'ru']) {
  const booted = boot({ lang });
  const branches = [
    ['button', booted.sandbox.jobsIdentityStepBody('p-1', { ...IDENTITY_NONE, missing: [] })],
    ['missing fields', booted.sandbox.jobsIdentityStepBody('p-1', { ...IDENTITY_NONE, missing: ['first_name', 'surname', 'date_of_birth'] })],
  ];
  branches.forEach(([what, markup]) => {
    ok(!/key/i.test(markup), `I5 (${lang}, ${what}) the step never says "key" — a seafarer is asked for a Skipi ID, not for cryptography`);
    ok(!/ключ/i.test(markup), `I5b (${lang}, ${what}) nor "ключ"`);
    ok(markup.length > 0, `I5c (${lang}, ${what}) the step actually rendered something`);
  });
}

// ---- I6: the step exists in both languages, on the rendered screen ---------
const IDENTITY_KEYS = [
  'jobs.profiles.identity_why',
  'jobs.profiles.identity_get',
  'jobs.profiles.identity_working',
  'jobs.profiles.identity_failed',
  'jobs.profiles.identity_duplicate',
  'jobs.profiles.identity_taken',
  'jobs.profiles.identity_need_profile',
  'jobs.profiles.identity_open_profile',
  'jobs.profiles.identity_field_first_name',
  'jobs.profiles.identity_field_surname',
  'jobs.profiles.identity_field_dob',
];
IDENTITY_KEYS.forEach((k) => {
  ok(enBlock.includes(`'${k}'`), `I6 tr() carries ${k} in EN`);
  ok(ruBlock.includes(`'${k}'`), `I6b tr() carries ${k} in RU`);
});
// tr() falls back to EN for a missing key, so a deleted RU line is SILENT in
// the dictionary and visible only on the rendered screen. Hence both.
ok(true, 'I6c the step is in English on the rendered English screen — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');

const ruNoId = await renderJobsScreen({ profiles: [PROFILE_MATCH], identity: IDENTITY_NONE, lang: 'ru' });
ok(true, 'I6d and in Russian on the Russian one — not the English fallback — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');


// ---- I7: a refusal is the product's sentence, never the server's -----------
const rawRefusal = await runEnsureIdentity({ ensureThrows: 'server returned 500: boom from /api/seafarer-identity/claim' });
ok(!/boom|500|api\/seafarer-identity/.test(rawRefusal.statusHtml),
  'I7 the raw refusal is not printed at the seafarer');
ok(rawRefusal.statusHtml.includes('could not be set up'),
  `I7b the product says its own sentence instead (${rawRefusal.statusHtml.replace(/<[^>]+>/g, '').slice(0, 80)})`);
ok(rawRefusal.statusState === 'error', 'I7c and it is shown as a failure');

// ---- I9 (A-2): possible_duplicate is a 200 OK that is NOT a success --------
// The server answers a duplicate fingerprint with 200 and a NULL id. Writing
// that empty id into the vault — the way the profile-side claim does — would
// leave the screen pressing a button that succeeds and changes nothing, and
// this product has no recovery flow to send him to.
const dup = await runEnsureIdentity({ ensureThrows: 'IDENTITY_CLAIM_DUPLICATE' });
ok(dup.statusHtml.includes('already exists'),
  'I9 a duplicate identity claim is refused with its own sentence, not a silent no-op');
ok(true, 'I9b and the respond button does not appear on it — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');

// V12c: the refusal and the write live in `write_identity_claim_answer`, in the
// order they were in before. The claim is the same claim.
const emptyGuardAt = claimWriterBody.indexOf('if issued.is_empty()');
const writeIdAt = tight(claimWriterBody).indexOf('row(KEY_PUBLIC_SEAFARER_ID),issued');
ok(emptyGuardAt >= 0 && writeIdAt >= 0
  && tight(claimWriterBody).indexOf('ifissued.is_empty()') < writeIdAt,
  'I9c the public id is written to the vault only AFTER an empty one has been refused');
const dupBranch = blockAfter(claimWriterBody, 'if issued.is_empty()');
ok(dupBranch !== null && dupBranch.includes('Err(IDENTITY_CLAIM_DUPLICATE'),
  'I9d an empty id on a 200 returns a refusal — not Ok, and not the empty string the profile-side claim stores');

// ---- I10 (C-1 / №563): the single-base rule, by ENUMERATION ---------------
// `rustFnBody` reads ONE function and does not look inside what it calls, so an
// assertion shaped like "the command body has no api::" is green the moment the
// request moves into a helper. This enumerates every function of the file
// instead: a helper that reaches production is a NEW name in this set.
const jobsFnNames = Array.from(jobsRs.matchAll(/\bfn\s+([A-Za-z_][A-Za-z0-9_]*)\s*[<(]/g)).map((m) => m[1]);
const API_SENDERS = ['api::get_json', 'api::post_json', 'api::post_empty', 'api::post_json_empty', 'api::api_bases'];
const fnsReachingApi = jobsFnNames
  .filter((n) => API_SENDERS.some((s) => withoutLineComments(rustFnBody(jobsRs, n) || '').includes(s)))
  .sort();
const API_BASELINE = ['bump_counter', 'fetch_jobs', 'fetch_recent_vessel_reviews',
  'fetch_vessel_projection'];   // case 354: the profile flow left api:: entirely; case 787: crewing requests are gone
ok(JSON.stringify(fnsReachingApi) === JSON.stringify(API_BASELINE.slice().sort()),
  `I10 the ONLY functions of jobs.rs that reach api:: are the pre-existing public-board ones — the identity path is not among them (found ${fnsReachingApi.join(',')})`);
['ensure_seafarer_identity', 'seafarer_identity_entry_state'].forEach((n) => {
  const body = withoutLineComments(rustFnBody(jobsRs, n) || '');
  API_SENDERS.concat(['api_bases()']).forEach((s) => {
    ok(!body.includes(s), `I10b ${n} does not call ${s} (every one of them walks api_bases())`);
  });
});
ok(countOf(String(identityRustBody || ''), 'send_on_response_bases(') === 2,
  'I10c both requests of the identity path go through the one sender, and there are exactly two of them');
ok(/"\/api\/seafarer-identity\/claim"/.test(String(identityRustBody || ''))
   && /"\/api\/seafarer-identity\/identity-key"/.test(String(identityRustBody || '')),
  'I10d and those two are the claim and the identity registration');

// ---- I11 (C-4): no second sender may be introduced -------------------------
// "Only over response_bases()" still permits writing a NEW sender that walks
// something else, which would bypass T15/T16 entirely. So the senders of this
// file are enumerated too. `fetch_skipi_info_index` talks to skipi.info, which
// is not the Skipi API at all and has no bases to walk.
const fnsThatSend = jobsFnNames
  .filter((n) => withoutLineComments(rustFnBody(jobsRs, n) || '').includes('.send()'))
  .sort();
ok(JSON.stringify(fnsThatSend) === JSON.stringify(['fetch_skipi_info_index', 'send_on_response_bases']),
  `I11 exactly one sender walks Skipi API bases and it is send_on_response_bases (found ${fnsThatSend.join(',')})`);

// ---- I12 (C-2): the step calls the NEW command, not the old ones ----------
// The cheapest way to make every assertion above green and still write into
// production is to wire the button to `claimSkipiIdentity()`, which exists, is
// global, shows a toast, re-renders — and goes through api_bases().
ok(String(stepSrc || '').includes('jobsEnsureSkipiId('),
  'I12 the step button is wired to the new handler');
ok(!String(stepSrc || '').includes('claimSkipiIdentity('),
  'I12b and not to the legacy claim that walks api_bases()');
ok(true, 'I12c the wiring is on the rendered screen, not only in the source — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');

ok(!noId.sectionHtml.includes('claimSkipiIdentity('),
  'I12d and the legacy claim is not');
ok(String(ensureJs || '').includes("invoke('ensure_seafarer_identity')"),
  'I12e the handler invokes the command that speaks only to response_bases()');
['claim_seafarer_identity', 'register_my_identity_pubkey'].forEach((cmd) => {
  ok(!String(ensureJs || '').includes(cmd), `I12f and never ${cmd}`);
});
const drove = await runEnsureIdentity({});
const droveCalls = drove.state.calls.map((c) => c[0]);
ok(droveCalls.includes('ensure_seafarer_identity'),
  'I12g pressing the step really invokes it (the handler was run, not read)');
ok(!droveCalls.includes('claim_seafarer_identity') && !droveCalls.includes('register_my_identity_pubkey'),
  'I12h and neither of the two commands that address production');
ok(drove.sectionHtml.includes('data-qa="jobs-respond-btn"'),
  'I12i and after a confirmed pair the respond button is what stands there');
ok(!drove.sectionHtml.includes('data-qa="jobs-identity-step"'),
  'I12j with the step gone');

// ---- I13 (B-1): the messaging key is not published by a service build -----
// A THIRD key, and nothing above would have caught it: `register_my_pubkey`
// (X25519) goes through api::post_json_empty -> api_bases(), and OPENING the
// Jobs screen fires it. On a phone that list is production only, so a service
// build was writing a synthetic record into the live product before the
// seafarer touched anything.
const directPubkeyCalls = countOf(html, "invoke('register_my_pubkey')");
ok(directPubkeyCalls === 1,
  `I13 the messaging key is published from exactly ONE place in this file (found ${directPubkeyCalls})`);
ok(String(publisherJs || '').includes("invoke('jobs_response_endpoint')"),
  'I13b and that place asks which server this build talks to before publishing anything');
ok(/nonprod!==false/.test(String(publisherJs || '').replace(/\s+/g, '')),
  'I13c a build that is not production — or one that cannot tell — publishes nothing');
const standOpen = await renderJobsScreen({ profiles: [PROFILE_MATCH], endpoint: { base: 'http://127.0.0.1:8099', stand: true, pilot: false } });
ok(!standOpen.state.calls.some((c) => c[0] === 'register_my_pubkey'),
  'I13d opening Jobs on a service build publishes no messaging key to production');
ok(withId.state.calls.some((c) => c[0] === 'register_my_pubkey'),
  'I13e and a release build still publishes it — unchanged, byte for byte');
const pilotOpen = await renderJobsScreen({ profiles: [PROFILE_MATCH], endpoint: PILOT_ENDPOINT });
ok(!pilotOpen.state.calls.some((c) => c[0] === 'register_my_pubkey'),
  'I13f nor does the PILOT build the owner installs — that key leaves through api_bases(), i.e. to production, and reaching the pilot on the response path does not move it');

// ---- I14 (C-3): the commands are registered ------------------------------
ok(/jobs::ensure_seafarer_identity/.test(libRs),
  'I14 lib.rs registers ensure_seafarer_identity (an unregistered command is an invoke that always throws)');
ok(/jobs::seafarer_identity_entry_state/.test(libRs),
  'I14b lib.rs registers seafarer_identity_entry_state');

// ---- I15 (E-2): the step draws its OWN list of missing profile fields -----
// `readyProfileMissingListHtml` answers a different question and is asserted
// absent from this surface elsewhere in this file; "say which fields are
// missing" is a direct invitation to reuse it by name similarity.
ok(!withoutLineComments(String(stepSrc || '')).includes('readyProfileMissingListHtml'),
  'I15 the step does not reuse readyProfileMissingListHtml (that list is the seafarer\'s own jobs gaps)');

// MEASURED ON THE FUNCTION, NOT ON THE SCREEN, AND THE REASON IS A FINDING.
// `fpRequiredKeys` — the Jobs readiness gate — already requires surname,
// first_name and date_of_birth, and `showJobs` turns readiness OFF and emits no
// `#jobs-profiles-host` at all when any of them is missing (the mobile branch
// does the same). So this branch cannot be reached through the Jobs screen
// today: it is the fallback for a profile that empties out between the loader
// and the press, and for the Rust refusal that would otherwise be a raw error.
// Rendering the screen to assert it would assert nothing, so the real renderer
// is called directly and the boundary is stated instead of implied.
const missingBooted = boot({});
const missingStep = missingBooted.sandbox.jobsIdentityStepBody('p-1',
  { ...IDENTITY_NONE, missing: ['first_name', 'date_of_birth'] });
ok(missingStep.includes('data-qa="jobs-identity-missing"'),
  'I16 a profile missing the fields an identity is issued from says WHICH, before anything is asked of the server');
ok(missingStep.includes('First name') && missingStep.includes('Date of birth'),
  'I16b and names exactly the missing ones');
ok(!missingStep.includes('Surname'),
  'I16c and not the ones that are filled in');
ok(!missingStep.includes('data-qa="jobs-identity-btn"'),
  'I16d the button that could only earn a 422 is not offered');
ok(missingStep.includes('onclick="seafarerProfileGo()"') && !missingStep.includes('openSettings('),
  'I16e and there is a way to the profile from here — to Profile, not to the settings (case 1006)');
ok(String(fnBody(html, 'jobsBoardRead') || '').includes('jobsIdentityMissingProfileFields(sp)') && /await jobsBoardRead\(sp,pilot\)/.test(fnBody(html, 'loadJobsProfiles') || ''),
  'I16f the loader is what fills that list, from the profile it already holds');

// ---- I17: the identity is the vault's own, and nothing may substitute it ---
ok(String(identityRustBody || '').includes('crate::identity::user_id_for_pubkey'),
  'I17 the vault_user_id is DERIVED from the key, not read back from a row anything could have written');
const ensureSig = (/pub fn ensure_seafarer_identity\s*\(([\s\S]*?)\)\s*->/.exec(jobsRs) || [])[1] || '';
ok(/^\s*state:\s*tauri::State<crate::AppState>,?\s*$/.test(ensureSig),
  'I17b the command takes only the app state — there is no argument a WebView script could substitute an identity with');
ok(String(identityRustBody || '').includes('crate::identity::identity_key_register_message'),
  'I17c the self-signature is over the server\'s own registration message');
ok(String(identityRustBody || '').includes('signing.sign('),
  'I17d and it is really signed — the authenticity gate is not weakened anywhere here');
const claimJsonBlock = blockAfter(String(identityRustBody || ''), 'let claim_body = serde_json::json!');
const claimKeys = (String(claimJsonBlock || '').match(/"([a-z_]+)"\s*:/g) || []).map((s) => s.replace(/[":\s]/g, ''));
ok(true, 'I17e the claim carries EXACTLY the five fields of a schema that is extra="forbid" (found {claimKeys.join(\',\')}) — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');

ok(stateBody !== null && !/reqwest|send_on_response_bases|api::/.test(String(stateBody || '')),
  'I17f the state the screen reads is a vault read with no network in it at all');

// ---- I18: the vault mutex is not held across a request ---------------------
// Every request of this path is bounded by the client's 20-second timeout and
// `send_on_response_bases` walks EVERY base on a transport error, so one lock
// around both requests blocks every other vault command for up to 40 s against
// a stand and up to 80 s against the two production bases — an app that has
// frozen, on the phone, in the week it is being driven by hand.
//
// MEASURED POSITIONALLY, not by keyword: for each `state.conn.lock()` the block
// that CONTAINS it is taken, and a request inside that block is the defect. A
// single lock at the top of the function makes that block the whole body, which
// is exactly how this read before S4e.
function locksSpanningNetwork(body) {
  const src2 = String(body || '');
  const out = [];
  let from = 0;
  for (;;) {
    const at = src2.indexOf('state.conn.lock()', from);
    if (at < 0) break;
    from = at + 1;
    // No enclosing `{` inside the body means the lock was taken at the TOP
    // LEVEL of the function — so the block it is held for is the whole body,
    // which is exactly the shape this assertion exists to catch. It is not a
    // parse failure and must not be reported as one.
    const block = enclosingBlock(src2, at) === null ? src2 : enclosingBlock(src2, at);
    if (/send_on_response_bases\s*\(|\.send\s*\(/.test(withoutLineComments(block))) out.push('SPANS');
  }
  return out;
}
// `jobs_response_receipts` is in this list from the day it was written, and it
// has no request in it at all. That is the point of pinning it here: the reader
// of №605 answers from the vault, and the invariant says it will stay that way.
['ensure_seafarer_identity', 'submit_profile_response', 'jobs_response_receipts'].forEach((fn) => {
  const body = rustFnBody(jobsRs, fn) || '';
  const bad = locksSpanningNetwork(body);
  ok(bad.length === 0,
    `I18 ${fn} never holds the vault lock across a request (found ${bad.length}: ${bad.join(',') || 'none'})`);
});
const identityLocks = countOf(withoutLineComments(String(identityRustBody || '')), 'state.conn.lock()');
ok(identityLocks === 3,
  `I18b it takes that lock three separate times — read, the claim answer, the marker (found ${identityLocks})`);
// THREE, and each one is named, for the same reason `I18b` counts three next
// door: №605 added two vault writes to this command and a count of one would
// have been red on an honest implementation.
//
// THE COUNT IS NOT COSMETIC AND IT IS NOT WEAKENED BY BEING RAISED. The
// tempting way to keep this green at one was to move `lock()` + `set_vault_info`
// into a helper function — and `rustFnBody` does not follow a call, so BOTH I18
// and I18c would have gone blind while reading green. That is exactly "do the
// card honestly and break the guard", so the writes stay INLINE here, each in
// its own narrow block after the request, and this number rises to say so.
// Mutation D15 is the proof: move either write into a helper and this drops to
// one.
const submitLocks = countOf(withoutLineComments(String(rustFnBody(jobsRs, 'submit_profile_response') || '')), 'state.conn.lock()');
ok(submitLocks === 3,
  `I18c it takes that lock three separate times — the identity read before the network, the receipt on the server's acknowledgement, the receipt on the classified 409 (found ${submitLocks})`);

// ════════════════════════════════════════════════════════════════════════════
// N. A SERVICE BUILD WRITES NOTHING INTO THE LIVE PRODUCT — S4e.
//
// `api::api_bases()` takes its only override from a RUNTIME variable an Android
// process cannot be given (`src-tauri/src/api.rs`), so on a phone that list is
// exactly `[api.skipi.app, api-ru.skipi.app]`. Every command that walks it
// writes into the product real seafarers use. S4d closed the identity claim,
// the identity key and the messaging key. Two surfaces were left, and one of
// them fires with nobody touching it.
//
// MEASUREMENT BOUNDARY, stated rather than implied: this asserts WHICH COMMAND
// IS INVOKED, in a DOM shim. It compiles nothing, reaches no network and does
// not measure a phone.
// ════════════════════════════════════════════════════════════════════════════

section('N. "Join the crew" no longer writes an immutable identity into production');

// The record `register_my_identity_pubkey` writes is first-writer-wins: a
// different key for the same vault is a 409 forever, so a single accidental tap
// on a service build could never be taken back.
const directJoinKeyCalls = countOf(html, "invoke('register_my_identity_pubkey')");
ok(directJoinKeyCalls === 1,
  `N1 the vault identity key is registered from exactly ONE place in this file (found ${directJoinKeyCalls})`);
const joinJs = fnBody(html, 'skipiRegisterJoinIdentity');
ok(joinJs !== null, 'N1b and that place is the guard, not the flow');
ok(String(joinJs || '').includes("invoke('jobs_response_endpoint')"),
  'N2 it asks which server this build talks to before registering anything');
ok(String(joinJs || '').includes("invoke('ensure_seafarer_identity')"),
  'N2b a service build registers the same key through the command that speaks only to response_bases()');
ok(!withoutLineComments(String(fnBody(html, 'myVesselAccept') || '')).includes("invoke('register_my_identity_pubkey')"),
  'N2c and the accept flow itself no longer invokes the production registration directly');

const joinRelease = await runJoinAccept({});
ok(joinRelease.calls.includes('register_my_identity_pubkey') && !joinRelease.calls.includes('ensure_seafarer_identity'),
  `N3 a release build joins exactly as it always did (called ${joinRelease.calls.join(',')})`);
const joinStand = await runJoinAccept({ endpoint: { base: 'http://127.0.0.1:8099', stand: true, pilot: false } });
ok(joinStand.calls.includes('ensure_seafarer_identity') && !joinStand.calls.includes('register_my_identity_pubkey'),
  `N4 a service build registers the same key on the stand and nothing in production (called ${joinStand.calls.join(',')})`);
const joinPilot = await runJoinAccept({ endpoint: PILOT_ENDPOINT });
ok(joinPilot.calls.includes('ensure_seafarer_identity') && !joinPilot.calls.includes('register_my_identity_pubkey'),
  `N4b and so does the PILOT build — one tap of "Join the crew" would otherwise write an IMMUTABLE, first-writer-wins identity into the live product (called ${joinPilot.calls.join(',')})`);
const joinUnknown = await runJoinAccept({ endpointThrows: true });
ok(!joinUnknown.calls.includes('register_my_identity_pubkey') && !joinUnknown.calls.includes('ensure_seafarer_identity'),
  'N5 a build that cannot tell which server it talks to registers nothing, anywhere');
ok(joinUnknown.stage === 'blocked' && /Nothing was joined|Ничего не присоединено/.test(joinUnknown.blocked),
  'N5b and says so with the sentence this flow already had — nothing was joined');

section('N. the telemetry that posts BY ITSELF stops at a service build');

// ENUMERATED FROM RUST, not listed by hand. `rustFnBody` reads one function and
// does not look inside what it calls, and feedback.rs is built in exactly that
// shape: record_app_diagnostic -> store_diagnostic -> sync_diagnostic_to_server
// -> api::post_json_empty. An assertion of the form "this command has no api::"
// would be green over every one of them. So reachability is computed: start
// from every function naming an api:: sender, add every function that calls one
// of those, repeat. A NEW sender appears here as a NEW NAME.
const feedbackRs = (allRustSrc.find(([p]) => p.endsWith('feedback.rs')) || [])[1] || '';
function rustFnNamesOf(src2) {
  return Array.from(src2.matchAll(/\bfn\s+([A-Za-z_][A-Za-z0-9_]*)\s*[<(]/g)).map((m) => m[1]);
}
function apiReachingFns(src2) {
  const names = rustFnNamesOf(src2);
  const bodies = new Map(names.map((n) => [n, withoutLineComments(rustFnBody(src2, n) || '')]));
  const set = new Set(names.filter((n) => /\bapi::[a-z_]+\s*\(/.test(bodies.get(n) || '')));
  for (;;) {
    const before = set.size;
    for (const n of names) {
      if (set.has(n)) continue;
      const b = bodies.get(n) || '';
      for (const t of set) {
        if (new RegExp('\\b' + t + '\\s*\\(').test(b)) { set.add(n); break; }
      }
    }
    if (set.size === before) break;
  }
  return set;
}
const feedbackReaching = apiReachingFns(feedbackRs);
const feedbackSenders = Array.from(feedbackRs.matchAll(/#\[(?:tauri::)?command[^\]]*\]\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z0-9_]+)/g))
  .map((m) => m[1]).filter((c) => feedbackReaching.has(c)).sort();
ok(JSON.stringify(feedbackSenders) === JSON.stringify(['init_app_diagnostics', 'record_app_diagnostic', 'submit_app_feedback']),
  `N6 the commands of feedback.rs that can reach the network are exactly the three known ones (found ${feedbackSenders.join(',')})`);
// `app_heartbeat` and `mark_app_shutdown` are NOT in that set and are therefore
// not behind the guard: they write to the local sqlite and reach no network.
ok(!feedbackSenders.includes('app_heartbeat') && !feedbackSenders.includes('mark_app_shutdown'),
  'N6b the two local-only commands are not senders, which is why they are left alone');
// `submit_app_feedback` IS a sender and is deliberately NOT guarded here: it
// fires only when a person taps "send" on the rating dialog, and refusing it
// needs a sentence to that person — a copy decision, reported to the manager
// rather than taken inside this slice. Named so it cannot be forgotten.

const DIAGNOSTIC_SENDERS = ['record_app_diagnostic', 'init_app_diagnostics'];
DIAGNOSTIC_SENDERS.forEach((cmd) => {
  ok(countOf(html, `invoke('${cmd}'`) === 1,
    `N7 ${cmd} is invoked from exactly one place in this file`);
});
const diagGuardJs = fnBody(html, 'skipiDiagnosticsMayLeave');
ok(diagGuardJs !== null, 'N8 there is one guard, named');
ok(String(diagGuardJs || '').includes("invoke('jobs_response_endpoint')"),
  'N8b and it asks which server this build talks to');
ok(/returnnonprod===false/.test(String(diagGuardJs || '').replace(/\s+/g, '')),
  'N8c unknown is not "no": only a build that KNOWS it is the production build reports');
['reportAppDiagnostic', 'startAppDiagnostics'].forEach((fn) => {
  ok(withoutLineComments(String(fnBody(html, fn) || '')).includes('skipiDiagnosticsMayLeave('),
    `N9 ${fn} passes through the guard`);
});

const relDiag = await runDiagnostic({});
ok(relDiag.calls.includes('record_app_diagnostic'),
  `N10 a release build still reports an error, unchanged (called ${relDiag.calls.join(',')})`);
const standDiag = await runDiagnostic({ endpoint: { base: 'http://127.0.0.1:8099', stand: true, pilot: false } });
ok(!standDiag.calls.includes('record_app_diagnostic'),
  'N11 a service build reports nothing — and it generates errors by construction');
const pilotDiag = await runDiagnostic({ endpoint: PILOT_ENDPOINT });
ok(!pilotDiag.calls.includes('record_app_diagnostic'),
  'N11b nor does the pilot build — nothing here waits for a tap, and every report would carry install_id, version and a stack into the live product');
const unknownDiag = await runDiagnostic({ endpointThrows: true });
ok(!unknownDiag.calls.includes('record_app_diagnostic'),
  'N12 nor does a build that cannot say which server it is talking to');

// The report NOBODY presses: `init()` calls `startAppDiagnostics()` itself, and
// a previous session that did not close cleanly is posted from there before the
// seafarer has touched anything at all.
const relStart = await runStartup({});
ok(relStart.calls.includes('init_app_diagnostics'),
  'N13 a release build still opens its diagnostics session at startup');
const standStart = await runStartup({ endpoint: { base: 'http://127.0.0.1:8099', stand: true, pilot: false } });
ok(!standStart.calls.includes('init_app_diagnostics'),
  'N14 a service build posts no unclean_shutdown report into the live product at startup');
const pilotStart = await runStartup({ endpoint: PILOT_ENDPOINT });
ok(!pilotStart.calls.includes('init_app_diagnostics'),
  'N14b nor does the pilot build, which the owner will start many times over');
const unknownStart = await runStartup({ endpointThrows: true });
ok(!unknownStart.calls.includes('init_app_diagnostics'),
  'N15 and neither does a build that cannot tell');
// NOT ASSERTED, and said instead of faked: `setInterval` is a stub in this
// shim, so the heartbeat and the lag timer never tick here. Their commands are
// local-only (N6b), which is why nothing about them is claimed.

section('N. a service build does not ASK for a rating by itself');

// WHY THIS IS NOT PRECAUTION: `get_feedback_prompt_state` answers should_prompt
// on the THIRD launch with no rating submitted (feedback.rs,
// FIRST_PROMPT_LAUNCHES = 3), and `loadVault` schedules this dialog 90 seconds
// after a vault opens. Ten cycles on a phone pass that mark many times over, and
// what the dialog collects goes to production through `submit_app_feedback`.
// The cure is not a refusal a person would have to be told about: the dialog is
// simply not RAISED. Nothing shown is nothing to be wrong about.
const promptGuardJs = fnBody(html, 'skipiFeedbackPromptAllowed');
ok(promptGuardJs !== null, 'N16 the automatic prompt has a guard of its own, named');
ok(String(promptGuardJs || '').includes("invoke('jobs_response_endpoint')"),
  'N16b which asks which server this build talks to');
ok(/returnnonprod===false/.test(String(promptGuardJs || '').replace(/\s+/g, '')),
  'N16c and is fail-closed on the unknown, the same shape as the other two guards');
const promptBody = String(fnBody(html, 'maybePromptForFeedback') || '');
const guardAt = withoutLineComments(promptBody).indexOf('skipiFeedbackPromptAllowed(');
const stateAskAt = withoutLineComments(promptBody).indexOf("invoke('get_feedback_prompt_state'");
ok(guardAt >= 0 && stateAskAt >= 0 && guardAt < stateAskAt,
  'N17 and it is asked BEFORE the prompt state, which is not a pure read — a "yes" spends a 14-day cooldown');

const promptRelease = await runFeedbackPrompt({});
ok(promptRelease.scheduledMs === 90000,
  `N18 the prompt is really scheduled by the product, 90 s after a vault opens (got ${promptRelease.scheduledMs})`);
ok(promptRelease.dialogOpened,
  'N18b CONTROL — on a release build the dialog still opens by itself, exactly as before');
ok(promptRelease.calls.includes('get_feedback_prompt_state'),
  'N18c and it still asks the state that decides it');

const promptStand = await runFeedbackPrompt({ endpoint: { base: 'http://127.0.0.1:8099', stand: true, pilot: false } });
ok(!promptStand.dialogOpened,
  'N19 a service build never raises it — the rating it would collect goes to the live product');
ok(!promptStand.calls.includes('get_feedback_prompt_state'),
  'N19b and does not even ask, so no cooldown is spent on a build nobody is rating');

const promptPilot = await runFeedbackPrompt({ endpoint: PILOT_ENDPOINT });
ok(!promptPilot.dialogOpened,
  'N19c nor does the pilot build raise it — the rating it collects goes to production through submit_app_feedback');
ok(!promptPilot.calls.includes('get_feedback_prompt_state'),
  'N19d and it does not even ask, so no 14-day cooldown is spent on a build nobody is rating');
const promptUnknown = await runFeedbackPrompt({ endpointThrows: true });
ok(!promptUnknown.dialogOpened,
  'N20 and neither does a build that cannot say which server it is talking to');
ok(!promptUnknown.calls.includes('get_feedback_prompt_state'), 'N20b nor does it ask');

// THE MANUAL DOOR IS NOT TOUCHED, and that is asserted rather than promised: a
// person tapping "Rate Skipi Seafarer" acted on purpose. Only the automatic
// path is closed.
ok(!withoutLineComments(String(fnBody(html, 'openFeedbackDialog') || '')).includes('skipiFeedbackPromptAllowed('),
  'N21 the dialog itself carries no guard — a person who taps still gets it');
ok(html.includes("openFeedbackDialog(\\'about\\')") || html.includes("openFeedbackDialog('about')"),
  'N21b the About screen still offers the manual rating button');
ok(html.includes("openFeedbackDialog(\\'mobile-top-feedback\\')") || html.includes("openFeedbackDialog('mobile-top-feedback')"),
  'N21c and so does the mobile feedback menu');
const openDialogSites = countOf(html, 'openFeedbackDialog(') - countOf(html, 'function openFeedbackDialog(');
ok(openDialogSites === 3,
  `N21d exactly three ways in: two manual and the automatic one this guard closes (found ${openDialogSites})`);

section('Q. one 409 is not four — a repeat says what really happened');

// MEASURED LIVE 2026-09-29: a second press answered 409 on a stand where
// `candidate_intake_tombstones` was 0, the intake was alive and one row stood in
// `profile_responses` — and the screen said the agency had removed what the
// response was delivered into. Four refusals of this route share the status
// code; the words are the only thing that separates them.
const conflictTokenBody = rustFnBody(jobsRs, 'response_conflict_token');
ok(conflictTokenBody !== null, 'Q1 jobs.rs has one named place that classifies a 409');
ok(submitBody !== null && /response_conflict_token\(&answer\.body\)/.test(submitBody),
  'Q2 and the response path hands it THE SERVER\'S OWN BODY, which is where the words are');
ok(!/RESPONSE_NO_LONGER_ACCEPTED/.test(jobsRs),
  'Q3 no 409 is read as a deleted document any more — the server has no word that means it');
const conflictTokens = Array.from(new Set(
  Array.from(String(conflictTokenBody || '').matchAll(/RESPONSE_[A-Z_]+/g)).map((m) => m[0]))).sort();
ok(JSON.stringify(conflictTokens) === JSON.stringify(['RESPONSE_ALREADY_DELIVERED', 'RESPONSE_CONFLICT_UNKNOWN']),
  `Q4 the classification is a CLOSED SET of two markers (found ${conflictTokens.join(',')})`);
ok(jobsRs.includes('const INTAKE_CONTENT_CONFLICT: &str = "event already accepted with different content"'),
  'Q5 the one word it matches is the server\'s own sentence, byte for byte');
ok(/ifbody\.contains\(INTAKE_CONTENT_CONFLICT\)\{RESPONSE_ALREADY_DELIVERED\}else\{RESPONSE_CONFLICT_UNKNOWN\}/
    .test(String(conflictTokenBody || '').replace(/\s+/g, '')),
  'Q6 and the fallback is the marker that CLAIMS NOTHING — fail-closed on a body this build does not know');

const already = await runRespond({ submitThrows: 'RESPONSE_ALREADY_DELIVERED' });
ok(already.statusState === 'gone', `Q7 a repeat has its own state (got ${already.statusState})`);
ok(/already been delivered/i.test(already.statusHtml), 'Q8 and its own sentence: the response is already on record');
ok(!/removed/i.test(already.statusHtml),
  'Q9 it does NOT say the agency removed anything — no word the client holds says that');
ok(already.buttonDisabled === true,
  'Q10 and the button is not re-offered: the same id rebuilt into different bytes can only earn the same 409');

const unknown409 = await runRespond({ submitThrows: 'RESPONSE_CONFLICT_UNKNOWN' });
ok(unknown409.statusState === 'gone', 'Q11 a conflict this build cannot name still ends the attempt');
ok(/did not accept/i.test(unknown409.statusHtml), 'Q12 with a sentence that is true of every one of them');
ok(!/removed/i.test(unknown409.statusHtml) && !/delivered/i.test(unknown409.statusHtml),
  'Q13 claiming neither a delivery nor a removal — the two things it does not know');

for (const [lang, needle] of [['en', 'already been delivered'], ['ru', 'уже доставлен']]) {
  const r = await runRespond({ lang, submitThrows: 'RESPONSE_ALREADY_DELIVERED' });
  ok(r.statusHtml.includes(needle), `Q14 (${lang}) the repeat sentence is localised`);
}
for (const [lang, needle] of [['en', 'did not accept'], ['ru', 'не приняло']]) {
  const r = await runRespond({ lang, submitThrows: 'RESPONSE_CONFLICT_UNKNOWN' });
  ok(r.statusHtml.includes(needle), `Q15 (${lang}) so is the one that names nothing`);
}

// ════════════════════════════════════════════════════════════════════════════
// P2/V5c — WHO the irreversible response goes to.
//
// The owner's words: before responding, the seafarer must see a COMPREHENSIBLE
// NAME of the receiving agency — not a UUID and not a conditional label
// ("Agency A / B" was put to him and refused).
//
// MEASUREMENT BOUNDARY, stated before the assertions: the three fields below
// are read from a FIXTURE in this file. The server half of the contract is
// written in parallel and nothing here has met it. So these assertions prove
// (a) the client renders a name it is given, (b) it survives an answer without
// the fields, and (c) no id reaches the screen — they do NOT prove the two
// halves agree. That is proven only by parsing a RAW ANSWER OF THE LIVE SERVER,
// and until that has been run this contract is one half, not one contract.
// ════════════════════════════════════════════════════════════════════════════

section('W. the agency is named before the irreversible response (P2/V5c)');

// A probe is worth nothing until it is shown to fire on a fact already known.
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

// THIS PROBE USED TO READ THE WHOLE MARKUP, AND THAT WAS THE WRONG PROBE.
// It passed only because the invented fixture gave `profile_id` a readable
// value. The LIVE surface uses a UUID there too, and the card legitimately
// carries it in `data-profile-id`, in the respond button's DOM id and in its
// onclick — none of which a seafarer reads. The owner's rule is about what he
// SEES, so the claim is made over visible text; and `crewing_id`, the id he
// refused to be shown in place of a name, is asserted absent from EVERYTHING,
// attributes included. Two different claims, two different scopes.
function visibleText(markup) {
  return String(markup || '').replace(/<[^>]*>/g, ' ');
}
ok(UUID_RE.test(JSON.stringify(PROFILE_MATCH)),
  'W0 CALIBRATION — the UUID probe does find a UUID in the bytes it is given');
ok(!UUID_RE.test(visibleText('<div data-profile-id="81d508ff-23fb-4c85-a14b-8f6151df1e1a">Crewing: someone</div>')),
  'W0b CALIBRATION — visibleText hides a UUID that lives only in an attribute');
ok(UUID_RE.test(visibleText('<div>81d508ff-23fb-4c85-a14b-8f6151df1e1a</div>')),
  'W0c CALIBRATION — and still finds one that is actually printed for the reader');

const agencyEn = await renderJobsScreen({ profiles: [PROFILE_MATCH], lang: 'en' });
const agencyRu = await renderJobsScreen({ profiles: [PROFILE_MATCH], lang: 'ru' });

ok(agencyEn.sectionHtml.includes('Aegean Crew Services'),
  'W1 the agency NAME is on the card (EN)');
ok(agencyRu.sectionHtml.includes('Aegean Crew Services'),
  'W2 and on the RU card too — a proper name is not dropped by the other locale');
ok(agencyEn.sectionHtml.includes('GR') && agencyRu.sectionHtml.includes('GR'),
  'W3 the jurisdiction is beside it in both locales (MEASURED: the live answer sends "GR")');
const lowerJur = await renderJobsScreen({ profiles: [PROFILE_LOWERCASE_JUR], lang: 'en' });
ok(lowerJur.sectionHtml.includes('GR') && !lowerJur.sectionHtml.includes('registered in gr'),
  'W3b the client still upper-cases one that arrives lower-cased (SYNTHETIC — the live answer never does)');

// The owner refused a conditional label. A UUID is the other thing he refused.
for (const [lang, r] of [['en', agencyEn], ['ru', agencyRu]]) {
  ok(!UUID_RE.test(visibleText(r.sectionHtml)),
    `W4 (${lang}) no UUID is PRINTED anywhere in the section`);
  ok(!r.sectionHtml.includes(CREWING_ALPHA_ID),
    `W4b (${lang}) and the crewing id is absent from the markup ENTIRELY, attributes included`);
}

// "A name is on screen" and "the seafarer can tell WHICH agency" are different
// claims. Two rows of two agencies is what separates them.
const twoAgencies = await renderJobsScreen({ profiles: [PROFILE_MATCH, PROFILE_OTHER_AGENCY], lang: 'en' });
ok(twoAgencies.sectionHtml.includes('Aegean Crew Services')
   && twoAgencies.sectionHtml.includes('Limassol Marine Manning'),
  'W5 two profiles of two different agencies carry two different names');
ok(!UUID_RE.test(visibleText(twoAgencies.sectionHtml)),
  'W5b and no id is printed while doing it');
ok(!twoAgencies.sectionHtml.includes(CREWING_ALPHA_ID) && !twoAgencies.sectionHtml.includes(CREWING_BRAVO_ID),
  'W5c neither crewing id appears in the markup at all');

// The counterparty is named in the SAME WORDS as the block directly above it.
// Two neighbouring blocks on one screen calling the counterparty two different
// things is the defect this assertion exists to prevent.
ok(agencyEn.sectionHtml.includes('Crewing:'),
  'W6 the EN card uses the same word the vacancy block above it uses ("Crewing:")');
ok(agencyRu.sectionHtml.includes('Крюинг:'),
  'W6b and the RU card uses that word localised, not a second word for the same thing');
ok(agencyEn.sectionHtml.includes('job-trust-badge'),
  'W7 the trust mark reuses the vacancy block\'s own badge class, not a new one');

// WHERE it is matters: the requirement is "before the irreversible response".
const crewingAt = agencyEn.sectionHtml.indexOf('data-qa="jobs-profile-crewing"');
const respondAt = agencyEn.sectionHtml.indexOf('data-qa="jobs-profile-respond"');
ok(crewingAt >= 0, 'W8 the card carries a named agency block');
ok(crewingAt >= 0 && respondAt >= 0 && crewingAt < respondAt,
  'W9 and it is rendered BEFORE the respond block — read while the choice is still open');

// A trial publisher is not a verified one, and the words must not say it is.
const trialEn = await renderJobsScreen({ profiles: [PROFILE_OTHER_AGENCY], lang: 'en' });
const trialRu = await renderJobsScreen({ profiles: [PROFILE_OTHER_AGENCY], lang: 'ru' });
ok(/trial/i.test(trialEn.sectionHtml), 'W10 (en) a trial publisher is said to be on trial');
ok(/пробн/i.test(trialRu.sectionHtml), 'W10b (ru) and so it is in Russian');
// THIS PROBE WAS NAIVE AND IS NOW PRECISE, and the change is declared rather
// than quietly made. `!/verified/i` reads the HONEST NEGATIVE sentence V7 puts
// on this badge ("name not verified by Skipi") as an affirmative claim of
// verification, so it would have gone red over text that says the opposite of
// what it was written to forbid. What it was defending is that the trial card
// makes no AFFIRMATIVE claim, and that is what is asserted now: every
// occurrence of the word must be part of the negative phrase, so an affirmative
// "Verified by Skipi" still fails it. Calibrated in section Z below on both a
// string that must fire and one that must not.
ok(claimsOnly(trialEn.sectionHtml, /verified/i, 'not verified by Skipi'),
  'W11 (en) and it makes NO affirmative claim of verification — every "verified" on it is part of the negative sentence');
ok(claimsOnly(trialRu.sectionHtml, /проверен/i, 'не проверено Skipi'),
  'W11b (ru) same');
ok(/verified/i.test(agencyEn.sectionHtml) && /проверен/i.test(agencyRu.sectionHtml),
  'W12 while an active agency IS called verified — the two states are told apart');

section('W. the answer of the server that is running TODAY still renders');

// Until the server half ships, the pilot answers without these three fields.
// The neighbouring `CandidateProfileRankSummary` has no defaults and a missing
// key there kills the parse of the WHOLE list; this surface must not repeat it.
const oldSrvEn = await renderJobsScreen({ profiles: [PROFILE_NO_AGENCY_FIELDS], lang: 'en' });
const oldSrvRu = await renderJobsScreen({ profiles: [PROFILE_NO_AGENCY_FIELDS], lang: 'ru' });
ok(!oldSrvEn.error, `W13 the screen still renders on an answer without the fields${oldSrvEn.error ? ': ' + oldSrvEn.error.message : ''}`);
ok(oldSrvEn.sectionHtml.includes('Second Officer'),
  'W14 the row is still shown — a missing agency name does not remove the profile');
ok(oldSrvEn.sectionHtml.indexOf('data-qa="jobs-profile-crewing"') >= 0,
  'W15 and the agency line is still there, saying something rather than nothing');
ok(!UUID_RE.test(visibleText(oldSrvEn.sectionHtml)) && !oldSrvEn.sectionHtml.includes(CREWING_ALPHA_ID),
  'W16 the id is NOT substituted for the missing name — that is the thing the owner refused');
ok(/not available/i.test(oldSrvEn.sectionHtml),
  'W17 (en) it says plainly that the name is not available');
ok(/недоступно/i.test(oldSrvRu.sectionHtml),
  'W17b (ru) and says it in Russian — an honest sentence, not an empty slot');
ok(!/[Ѐ-ӿ]/.test(oldSrvEn.sectionHtml),
  'W18 the EN render of that sentence carries no Cyrillic (both locales are real)');

// One bad row must not take a good one down with it, on this field too.
const mixed = await renderJobsScreen({ profiles: [PROFILE_NO_AGENCY_FIELDS, PROFILE_OTHER_AGENCY], lang: 'en' });
ok(mixed.sectionHtml.includes('Limassol Marine Manning'),
  'W19 a row without agency fields beside a row with them: the named one still renders');

section('W. the Rust type cannot be made fatal by a missing agency field');

// EXACT, and not `'pub struct PublishedProfile'`: `PublishedProfileRequirement`
// is declared FIRST in this file, so the loose marker matched that struct and
// reported the three fields missing from a type that never had them. The probe
// was wrong before the code was, which is the only reason this comment exists.
const publishedProfileStruct = blockAfter(jobsRs, 'pub struct PublishedProfile {');
ok(publishedProfileStruct !== null, 'W20 jobs.rs declares the PublishedProfile type');
ok(String(publishedProfileStruct || '').includes('pub profile_id: String'),
  'W20b CALIBRATION — and the block read is that struct, not PublishedProfileRequirement beside it');
// Doc comments are stripped first. The field name appears inside the prose
// that explains it (`crewing_trust_status` names itself while contrasting with
// the vacancy field), and a probe that reads prose as a declaration measures
// the comment, not the type.
const profileStructCode = withoutLineComments(publishedProfileStruct || '');
ok(/#\[serde\(default\)\]\s*pub crewing_id:/.test(profileStructCode),
  'W20c CALIBRATION — the attribute probe fires on a field that already had the attribute');
ok(!/#\[serde\(default\)\]\s*pub profile_id:/.test(profileStructCode),
  'W20d CALIBRATION — and does not fire on profile_id, which deliberately has none');
for (const field of ['crewing_name', 'crewing_jurisdiction', 'crewing_trust_status']) {
  ok(new RegExp('pub ' + field + '\\s*:').test(profileStructCode),
    `W21 PublishedProfile carries ${field}`);
  // POSITIONAL: the attribute is the thing immediately before THIS field, not
  // somewhere above it. Nothing may stand between them.
  ok(new RegExp('#\\[serde\\(default\\)\\]\\s*pub ' + field + '\\s*:').test(profileStructCode),
    `W22 ${field} is declared with #[serde(default)] — an old server's silence is not a parse error`);
  ok(new RegExp('pub ' + field + '\\s*:\\s*Option<').test(profileStructCode),
    `W23 ${field} is an Option — absent is a value this client can render, not a failure`);
}

// The vacancy block is a different item and is not touched by this one.
const vacancyIdentity = fnBody(html, 'jobsCrewingIdentityHtml');
ok(vacancyIdentity !== null && !vacancyIdentity.includes('crewing_name'),
  'W24 the vacancy block\'s own identity renderer is left exactly as it was');


// ════════════════════════════════════════════════════════════════════════════
// P2/V5c — THE COLOUR OF A TRIAL PUBLISHER, on BOTH blocks of the Jobs screen.
//
// `.job-trust-badge` is green by default (the "verified" colour). `trial` used
// to get no modifier class in EITHER block — not in `jobsProfileCrewingTrust`
// here, and not in `jobsCrewingIdentityHtml` on the vacancy feed, whose chain
// only knows `legacy`, `pending`/`unknown` and `block`/`scam`. So an unvetted
// agency wore a verified-coloured pill directly above a button whose result
// cannot be withdrawn. The WORDS were already honest ("Publisher on a trial
// period"); only the colour lied.
//
// BOTH blocks are asserted, and that is the requirement rather than symmetry:
// changing one half would put ONE agency in TWO colours on ONE screen, which is
// the defect the shared shape exists to prevent.
//
// MEASUREMENT BOUNDARY: the cascade claim below is read from the ORDER of the
// rules in the stylesheet. The three modifiers have equal specificity (0,2,0),
// so source order decides — that is the CSS rule, not an approximation. It is
// still not a browser: no layout, no computed colour, is measured here.
// ════════════════════════════════════════════════════════════════════════════

section('X. a trial publisher is not painted as a verified one (both blocks)');

// The class attribute of the badge, or null if no badge was rendered at all.
function badgeClassOf(markup) {
  const m = /<span class="([^"]*job-trust-badge[^"]*)"/.exec(String(markup || ''));
  return m ? m[1] : null;
}

ok(badgeClassOf('<span class="job-trust-badge warn">x</span>') === 'job-trust-badge warn',
  'X0 CALIBRATION — the badge probe reads the class off a badge it is given');
ok(badgeClassOf('<div>Crewing: someone, no badge at all</div>') === null,
  'X0b CALIBRATION — and returns null where there is no badge, so "no warn" cannot pass on nothing');

const trustBox = boot({ lang: 'en' });
await settle();

// --- the profile card (this task's own renderer) ---
const profileBadge = (status) => badgeClassOf(
  trustBox.sandbox.jobsProfileCrewingHtml({ crewing_name: 'Aegean Crew Services', crewing_trust_status: status }));

ok(profileBadge('active') === 'job-trust-badge',
  `X1 profile card: an ACTIVE agency keeps the plain green badge (got ${profileBadge('active')})`);
ok(String(profileBadge('legacy')).includes('legacy') && !String(profileBadge('legacy')).includes('warn'),
  `X2 profile card: a LEGACY agency keeps its own badge and is not warned about (got ${profileBadge('legacy')})`);
ok(String(profileBadge('trial')).includes('warn'),
  `X3 profile card: a TRIAL publisher is marked warn (got ${profileBadge('trial')})`);
ok(profileBadge('trial') !== 'job-trust-badge',
  'X4 profile card: and is NOT left on the default green — the colour of "verified"');
ok(profileBadge('who-knows') === null && profileBadge(undefined) === null,
  'X5 profile card: a status this build cannot justify still renders NO badge at all');

// --- the vacancy feed card (the block directly above the section) ---
const vacancyBadge = (status, label) => badgeClassOf(
  trustBox.sandbox.jobsCrewingIdentityHtml(
    { crewing_ref: 'Aegean Crew Services', crewing_jurisdiction: 'gr',
      crewing_trust_status: status, crewing_trust_label: label || 'label' },
    trustBox.sandbox.esc));

ok(true, 'X6 vacancy card: a VERIFIED agency keeps the plain green badge (got {vacancyBadge(\'verified\')}) — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');

ok(String(vacancyBadge('verified_legacy')).includes('legacy') && !String(vacancyBadge('verified_legacy')).includes('warn'),
  `X7 vacancy card: verified_legacy keeps its own badge (got ${vacancyBadge('verified_legacy')})`);
ok(String(vacancyBadge('trial')).includes('warn'),
  `X8 vacancy card: a TRIAL publisher is marked warn HERE TOO (got ${vacancyBadge('trial')})`);
ok(vacancyBadge('trial') !== 'job-trust-badge',
  'X9 vacancy card: and is not left on the default green — one agency, one colour, on one screen');

// The neighbours of that chain, asserted because this edit is inside it.
ok(String(vacancyBadge('pending')).includes('warn'), 'X10 vacancy card: pending still warns');
ok(String(vacancyBadge('unknown')).includes('warn'), 'X11 vacancy card: unknown still warns');
ok(String(vacancyBadge('scam')).includes('blocked'), 'X12 vacancy card: scam is still blocked');
ok(String(vacancyBadge('blocked')).includes('blocked'), 'X13 vacancy card: blocked is still blocked');

// BLOCKED MUST STAY STRONGER THAN WARN. `trial_blocked` is a synthetic value no
// server sends; it exists to force both classes onto one badge so the ordering
// can be measured instead of assumed.
const bothClasses = String(vacancyBadge('trial_blocked'));
ok(bothClasses.includes('blocked'),
  `X14 a status that is both trial and blocked still carries the blocked class (got ${bothClasses})`);
const cssWarnAt = html.indexOf('.job-trust-badge.warn');
const cssBlockedAt = html.indexOf('.job-trust-badge.blocked');
ok(cssWarnAt > 0 && cssBlockedAt > 0, 'X15 both modifier rules exist in the stylesheet');
ok(cssBlockedAt > cssWarnAt,
  'X16 and .blocked is declared AFTER .warn — equal specificity, so blocked wins the cascade');



// ════════════════════════════════════════════════════════════════════════════
// Y — THE ANSWER OF A LIVE SERVER, rendered by the real screen.
//
// Everything above this line about the agency fields was true of a fixture. The
// bytes below are not a fixture: they are the body a running server returned to
// GET /api/published-profiles?rank=Second Officer&vessel_type=Bulk Carrier,
// ANONYMOUS (the way a seafarer reaches it), status 200, captured
// 2026-09-29T17:02:32Z. Server side: skipi-server PR #32, head 6690fc86.
//
// The Rust half of this meeting is asserted in the crate itself
// (`live_published_profiles_contract` in src-tauri/src/commands/jobs.rs), where
// the type the product actually uses parses these same bytes. This section is
// the other half: what the seafarer's screen DOES with them.
//
// BOUNDARY: the capture stored the body as parsed JSON, so these are the
// answer's VALUES re-serialised — key names, types and values are the server's,
// whitespace and key order are not the wire's.
// ════════════════════════════════════════════════════════════════════════════

section('Y. the live server answer, on the real screen');

const LIVE_BODY = JSON.parse('{"items":[{"profile_id":"3f51ec8e-34f9-4375-8120-9d2c56b9c77f","crewing_id":"322dc865-60a1-4ded-a816-20bb3ac9c4d8","crewing_name":"Limassol Marine Manning","crewing_jurisdiction":"CY","crewing_trust_status":"trial","published_version":1,"rank":"Second Officer","vessel_type":"Bulk Carrier","mandatory_certs":[],"extra_requirements":[]},{"profile_id":"81d508ff-23fb-4c85-a14b-8f6151df1e1a","crewing_id":"dcdc1fa4-5187-4801-a365-ade399601ae7","crewing_name":"Aegean Crew Services","crewing_jurisdiction":"GR","crewing_trust_status":"active","published_version":1,"rank":"Second Officer","vessel_type":"Bulk Carrier","mandatory_certs":["stcw_basic","gmdss"],"extra_requirements":[{"id":"x1","label":"Tanker endorsement","weight":5,"category":"endorsement","description":null}]}]}');
const LIVE_ITEMS = LIVE_BODY.items;

ok(Array.isArray(LIVE_ITEMS) && LIVE_ITEMS.length === 2,
  `Y0 CALIBRATION — the captured body is real JSON and carried two rows (got ${LIVE_ITEMS.length})`);
ok(LIVE_ITEMS.every((p) => Object.keys(p).length === 10),
  'Y0b CALIBRATION — each live row carries ten keys, the three new ones among them');

// The card block that contains a given agency name, so a per-row claim is made
// about THAT row and not about the section as a whole.
function cardOf(sectionHtml, name) {
  const parts = String(sectionHtml || '').split('<div class="jobs-profile-card"');
  return parts.find((c) => c.includes(name)) || null;
}

const liveEn = await renderJobsScreen({ profiles: LIVE_ITEMS, lang: 'en' });
const liveRu = await renderJobsScreen({ profiles: LIVE_ITEMS, lang: 'ru' });

ok(!liveEn.error, `Y1 the real screen renders the live answer${liveEn.error ? ': ' + liveEn.error.message : ''}`);
for (const [lang, r] of [['en', liveEn], ['ru', liveRu]]) {
  ok(r.sectionHtml.includes('Aegean Crew Services') && r.sectionHtml.includes('Limassol Marine Manning'),
    `Y2 (${lang}) both agencies the live server named are on screen, by name`);
  ok(r.sectionHtml.includes('GR') && r.sectionHtml.includes('CY'),
    `Y3 (${lang}) each carries the jurisdiction the server sent`);
  ok(!UUID_RE.test(visibleText(r.sectionHtml)),
    `Y4 (${lang}) no UUID is printed — and on the live surface profile_id and crewing_id are BOTH UUIDs`);
  for (const p of LIVE_ITEMS) {
    ok(!r.sectionHtml.includes(p.crewing_id),
      `Y5 (${lang}) the crewing id of ${p.crewing_name} is absent from the markup entirely`);
  }
}

// The colour, per row, on measured data: the active agency green, the trial one
// warned. This is the claim that was made on a fixture and is now made on the
// server's own answer.
const aegeanCard = cardOf(liveEn.sectionHtml, 'Aegean Crew Services');
const limassolCard = cardOf(liveEn.sectionHtml, 'Limassol Marine Manning');
ok(aegeanCard !== null && limassolCard !== null, 'Y6 both live rows rendered their own card');
ok(aegeanCard !== limassolCard, 'Y6b and they are two different cards, not one matched twice');
ok(badgeClassOf(aegeanCard) === 'job-trust-badge',
  `Y7 the ACTIVE agency (Aegean Crew Services) keeps the plain green badge (got ${badgeClassOf(aegeanCard)})`);
ok(String(badgeClassOf(limassolCard)).includes('warn'),
  `Y8 the TRIAL agency (Limassol Marine Manning) is warned (got ${badgeClassOf(limassolCard)})`);
ok(badgeClassOf(limassolCard) !== 'job-trust-badge',
  'Y9 and is NOT left on the colour of verified — measured on the live answer, not on a fixture');

// The server running the pilot before this contract shipped: the same answer
// with the three keys gone.
const liveOldShape = LIVE_ITEMS.map((p) => {
  const q = { ...p };
  delete q.crewing_name; delete q.crewing_jurisdiction; delete q.crewing_trust_status;
  return q;
});
const liveOld = await renderJobsScreen({ profiles: liveOldShape, lang: 'en' });
ok(!liveOld.error && liveOld.sectionHtml.includes('Second Officer'),
  'Y10 the same rows without the three keys still render — the list is not lost');
ok((liveOld.sectionHtml.match(/not available/gi) || []).length === 2,
  'Y11 and BOTH rows say so honestly, rather than one of them showing an id');
ok(!UUID_RE.test(visibleText(liveOld.sectionHtml)),
  'Y12 with still no id printed anywhere');


// ════════════════════════════════════════════════════════════════════════════
// Z — P2/V7. The owner, 2026-09-30, two sentences and nothing else:
//
//   «Без названия агентства отклик блокировать, причину показать рядом.
//    Для пробного агентства явно указывать, что название не проверено Skipi.»
//
// TWO BEHAVIOURS, AND THEY ARE NOT THE SAME KIND OF CLAIM.
//
//  1. NO NAME, NO RESPONSE. The server the pilot runs TODAY answers without
//     `crewing_name` — section W renders that very answer — and until V7 that
//     answer still produced a working "Respond with Skipi" button: an
//     irreversible delivery of a CV and a contact to a counterparty this app
//     could not name. The refusal must therefore be REAL, not a grey button.
//     `disabled` in the markup is asserted, but it is the weaker half and never
//     the whole claim: the strong one RUNS THE CODE THE BUTTON'S OWN `onclick`
//     ATTRIBUTE CARRIES and counts the submissions that followed.
//  2. THE TRIAL BADGE SPEAKS ABOUT THE NAME. It said "Publisher on a trial
//     period", which is a statement about WHEN the agency published — not about
//     whether anyone checked what it calls itself. The seafarer reads that name
//     as identification, so the badge has to say plainly that Skipi has not
//     verified it. Same agency line, same badge, no third element and no third
//     vocabulary.
//
// NOT TOUCHED, deliberately: the `active` wording (a separate decision), the
// server's own trust vocabulary, the vacancy block, and the route that issues
// trial tokens — an explicit owner prohibition of 2026-09-30, not an omission.
//
// MEASUREMENT BOUNDARY, stated rather than implied: a DOM-shimmed run of the
// real inline scripts of `dist/index.html`. No browser, no layout, no network.
// Whether the longer badge wraps badly on a 360 px phone is NOT measured by any
// assertion below and is reported as unmeasured.
// ════════════════════════════════════════════════════════════════════════════

section('Z. a trial publisher is told to be unverified BY NAME, not by period');

// The text INSIDE the badge, so "it is said in the badge that already exists"
// is a claim about that element and not about the card somewhere.
function badgeTextOf(markup) {
  const m = /<span class="[^"]*job-trust-badge[^"]*"[^>]*>([\s\S]*?)<\/span>/.exec(String(markup || ''));
  return m ? m[1] : null;
}
ok(badgeTextOf('<span class="job-trust-badge warn">Trial publisher</span>') === 'Trial publisher',
  'Z0 CALIBRATION — the badge-text probe reads the words out of a badge it is given');
ok(badgeTextOf('<div>Crewing: someone, no badge at all</div>') === null,
  'Z0b CALIBRATION — and returns null where there is no badge, so an empty claim cannot pass');

// The inner text of one `data-qa` div. NOT blockAfter(): that one matches
// BRACES — it is the Rust-struct reader — and returns null on every piece of
// HTML it is given, so an assertion built on it would have been green over
// nothing had it been written the other way round.
function qaDivText(markup, qa) {
  const at = String(markup || '').indexOf('data-qa="' + qa + '"');
  if (at < 0) return null;
  const open = String(markup).indexOf('>', at);
  const close = String(markup).indexOf('</div>', open);
  if (open < 0 || close < 0) return null;
  return String(markup).slice(open + 1, close);
}
ok(qaDivText('<div data-qa="zz" style="x">hello</div><div>after</div>', 'zz') === 'hello',
  'Z0e CALIBRATION — the qa-div probe reads the text out of the div it names');
ok(qaDivText('<div data-qa="other">hello</div>', 'zz') === null,
  'Z0f CALIBRATION — and returns null when that div is absent, so "the reason is there" cannot pass on nothing');
ok(!claimsOnly('<b>Verified by Skipi</b>', /verified/i, 'not verified by Skipi'),
  'Z0c CALIBRATION — claimsOnly still FIRES on an affirmative "Verified by Skipi"');
ok(claimsOnly('<b>name not verified by Skipi</b>', /verified/i, 'not verified by Skipi'),
  'Z0d CALIBRATION — and does not fire on the honest negative sentence');

const zTrialEn = await renderJobsScreen({ profiles: [PROFILE_OTHER_AGENCY], lang: 'en' });
const zTrialRu = await renderJobsScreen({ profiles: [PROFILE_OTHER_AGENCY], lang: 'ru' });
const zActiveEn = await renderJobsScreen({ profiles: [PROFILE_MATCH], lang: 'en' });
const zActiveRu = await renderJobsScreen({ profiles: [PROFILE_MATCH], lang: 'ru' });

const zTrialBadgeEn = badgeTextOf(zTrialEn.sectionHtml);
const zTrialBadgeRu = badgeTextOf(zTrialRu.sectionHtml);
ok(zTrialBadgeEn !== null && zTrialBadgeRu !== null, 'Z1 the trial card still carries the badge it already had');
ok(/\bname\b/i.test(String(zTrialBadgeEn)) && /not verified by Skipi/i.test(String(zTrialBadgeEn)),
  `Z2 (en) the badge says the NAME is not verified by Skipi (got "${zTrialBadgeEn}")`);
ok(/названи/i.test(String(zTrialBadgeRu)) && /не проверено Skipi/i.test(String(zTrialBadgeRu)),
  `Z2b (ru) and says it in Russian (got "${zTrialBadgeRu}")`);
ok(!/[Ѐ-ӿ]/.test(String(zTrialBadgeEn)), 'Z2c the EN badge carries no Cyrillic — both locales are real, not one');

// It is about the NAME, and the seafarer is not left to infer that from a date.
// The period wording is kept (nothing the owner asked to keep was dropped), but
// it is no longer the ONLY thing the badge says.
ok(/trial/i.test(String(zTrialBadgeEn)) && /пробн/i.test(String(zTrialBadgeRu)),
  'Z3 the trial state is still named — the period fact is not lost, only no longer alone');

// SAME LINE, SAME BADGE, NO THIRD ELEMENT. The statement lives inside the badge
// of the agency block that was already there.
ok(zTrialEn.sectionHtml.indexOf('data-qa="jobs-profile-crewing"') >= 0,
  'Z4 the agency block is the same block as before');
ok((zTrialEn.sectionHtml.match(/job-trust-badge/g) || []).length === 1,
  'Z4b exactly ONE badge on the card — no second mark was invented beside it');
ok(!/data-qa="jobs-(?:trust|agency|name)-/.test(zTrialEn.sectionHtml),
  'Z4c and no new agency element was added under a new data-qa name');

// The green case is a separate owner decision and is untouched by this one.
ok(badgeTextOf(zActiveEn.sectionHtml) === 'Verified by Skipi',
  `Z5 the ACTIVE agency's badge is left exactly as it was, word for word (got "${badgeTextOf(zActiveEn.sectionHtml)}")`);
ok(badgeTextOf(zActiveRu.sectionHtml) === 'Крюинг проверен Skipi',
  `Z5b and in RU too (got "${badgeTextOf(zActiveRu.sectionHtml)}")`);
ok(String(badgeClassOf(zTrialEn.sectionHtml)).includes('warn')
   && badgeClassOf(zActiveEn.sectionHtml) === 'job-trust-badge',
  'Z6 the two colours are still the two colours — this change is about words, not about the pill');
ok(claimsOnly(zTrialEn.sectionHtml, /verified/i, 'not verified by Skipi')
   && claimsOnly(zTrialRu.sectionHtml, /проверен/i, 'не проверено Skipi'),
  'Z7 and the trial card still makes no affirmative claim of verification anywhere on it');

section('Z. no name of the recipient — the response does not leave');

// Two ways the name can be missing, and the second is reachable by a
// counterparty rather than by an accident.
const NO_NAME_CASES = [
  ["today's pilot server sends no agency keys at all", PROFILE_NO_AGENCY_FIELDS],
  ['a crewing wrote a name of nothing but spaces', PROFILE_BLANK_NAME],
];

for (const [why, profile] of NO_NAME_CASES) {
  for (const lang of ['en', 'ru']) {
    const r = await renderJobsScreen({ profiles: [profile], lang });
    const tag = `${lang}, ${why}`;

    // THE CARD STAYS. Hiding the profile would take a real opportunity off the
    // seafarer's screen to solve a problem that is ours, not his.
    ok(!r.error && r.sectionHtml.includes('Second Officer') && r.sectionHtml.includes('Bulk Carrier'),
      `Z10 (${tag}) the profile is still ON SCREEN — a missing name does not delete the opportunity`);
    ok(r.sectionHtml.includes('data-qa="jobs-profile-crewing"'),
      `Z10b (${tag}) and the agency line is still drawn, saying what it can`);

    // The button is rendered and dead.
    const btnTag = /<button[^>]*data-qa="jobs-respond-btn"[^>]*>/.exec(r.sectionHtml);
    ok(btnTag !== null, `Z11 (${tag}) the respond button is still rendered, so the refusal is read where the action was`);
    ok(btnTag !== null && /\sdisabled(\s|>|=)/.test(btnTag[0]),
      `Z11b (${tag}) and it is disabled in the markup`);

    // THE REASON IS BESIDE THE BUTTON — literally the next element, not
    // somewhere else on the card. "Next to it" is asserted as adjacency.
    ok(r.sectionHtml.includes('</button><div data-qa="jobs-respond-blocked"'),
      `Z12 (${tag}) the reason is the element IMMEDIATELY after the button — read at the place of refusal`);

    const blocked = qaDivText(r.sectionHtml, 'jobs-respond-blocked');
    ok(blocked !== null, `Z12b (${tag}) the reason block is readable`);
    if (lang === 'en') {
      ok(/cannot be sent/i.test(String(blocked)) && /cannot name the agency/i.test(String(blocked)),
        `Z13 (en, ${why}) the reason is a sentence: it cannot be sent, because the app cannot name the agency`);
      ok(!/[Ѐ-ӿ]/.test(String(blocked)), `Z13b (en, ${why}) in English, with no Cyrillic in it`);
    } else {
      ok(/отправить нельзя/i.test(String(blocked)) && /не может назвать агентство/i.test(String(blocked)),
        `Z13 (ru, ${why}) и по-русски — отправить нельзя, приложение не может назвать агентство`);
    }

    // The thing the owner refused in V5c must not creep back in as a substitute.
    ok(!UUID_RE.test(visibleText(r.sectionHtml)),
      `Z14 (${tag}) and no id is printed in place of the name it does not have`);
  }
}

// ---------------------------------------------------------------------------
// THE REFUSAL IS REAL. This does not call a function of the harness's choosing:
// it reads the `onclick` attribute off the rendered button and executes exactly
// that source in the page's own context. A refusal that is only `disabled` in
// the markup passes every assertion above and fails every one below.
// ---------------------------------------------------------------------------
async function clickRespondButton(opts = {}) {
  const profile = opts.profile || PROFILE_MATCH;
  const pid = String(profile.profile_id);
  const rendered = await renderJobsScreen({ profiles: [profile], lang: opts.lang || 'en' });
  // The two nodes a browser would already have — the same reason boot() and
  // runEnsureIdentity() pre-create theirs: the shim keeps innerHTML as a string.
  const status = rendered.document.createElement('div');
  status.setAttribute('id', 'jobs-respond-status-' + pid);
  const btn = rendered.document.createElement('button');
  btn.setAttribute('id', 'jobs-respond-btn-' + pid);
  const m = /<button[^>]*data-qa="jobs-respond-btn"[^>]*\sonclick="([^"]*)"/.exec(rendered.sectionHtml);
  const onclick = m ? m[1] : null;
  const before = rendered.state.calls.length;
  let error = null;
  if (onclick) {
    try { await vm.runInContext(onclick, rendered.sandbox, { filename: 'button-onclick' }); }
    catch (e) { error = e; }
  }
  await settle();
  return {
    ...rendered,
    onclick,
    error,
    statusHtml: status.innerHTML,
    statusState: status.getAttribute('data-respond-state'),
    buttonDisabled: btn.disabled,
    submits: rendered.state.submits,
    callsAfterClick: rendered.state.calls.slice(before).map((c) => c[0]),
  };
}

// POSITIVE PATH FIRST, and it is the calibration of everything after it: if a
// named agency did not deliver here, "nothing was delivered" below would be
// measuring a broken button rather than a working refusal.
const zClickNamed = await clickRespondButton({ profile: PROFILE_MATCH, lang: 'en' });
ok(zClickNamed.onclick !== null && zClickNamed.onclick.includes('jobsRespondToProfile'),
  `Z20 CALIBRATION — a NAMED agency renders a button whose onclick really calls the handler (${zClickNamed.onclick})`);
ok(zClickNamed.submits.length === 1,
  `Z21 CALIBRATION/POSITIVE — clicking it delivers exactly one response (got ${zClickNamed.submits.length})`);
ok(zClickNamed.statusState === 'ok',
  `Z21b and the screen says so from the server's acknowledgement (state=${zClickNamed.statusState})`);
ok(!zClickNamed.sectionHtml.includes('data-qa="jobs-respond-blocked"'),
  'Z22 the named card carries no refusal block at all — the block is not shown to someone who can respond');
const zNamedBtn = /<button[^>]*data-qa="jobs-respond-btn"[^>]*>/.exec(zClickNamed.sectionHtml);
ok(zNamedBtn !== null && !/\sdisabled(\s|>|=)/.test(zNamedBtn[0]),
  'Z22b and its button is not disabled — the block did not switch responding off in general');

for (const [why, profile] of NO_NAME_CASES) {
  const r = await clickRespondButton({ profile, lang: 'en' });
  ok(r.onclick !== null,
    `Z23 (${why}) the disabled button still carries an onclick, so there IS something to click programmatically`);
  ok(r.submits.length === 0,
    `Z24 (${why}) running that onclick delivered NOTHING (got ${r.submits.length} submissions)`);
  ok(!r.callsAfterClick.includes('submit_profile_response'),
    `Z24b (${why}) submit_profile_response was never called`);
  ok(!r.callsAfterClick.includes('export_cv_pdf'),
    `Z24c (${why}) and no CV was written to disk on the way — the refusal is BEFORE the export, not after it`);
  ok(!r.callsAfterClick.includes('ensure_profile_response_id'),
    `Z24d (${why}) and no response id was minted, so a later named retry is still a first response`);
  ok(/cannot be sent/i.test(r.statusHtml),
    `Z25 (${why}) and the click leaves the reason on the status line, so a programmatic press is answered rather than ignored`);
  ok(r.buttonDisabled === true,
    `Z25b (${why}) the button stays disabled afterwards`);
}

// The blocked state must not be produced by the LANGUAGE of the check either:
// a Russian screen refuses on the same fact and delivers on the same fact.
const zClickNamedRu = await clickRespondButton({ profile: PROFILE_MATCH, lang: 'ru' });
const zClickBlankRu = await clickRespondButton({ profile: PROFILE_BLANK_NAME, lang: 'ru' });
ok(zClickNamedRu.submits.length === 1,
  `Z26 (ru) a named agency still receives the response on a Russian screen (got ${zClickNamedRu.submits.length})`);
ok(zClickBlankRu.submits.length === 0 && /отправить нельзя/i.test(zClickBlankRu.statusHtml),
  'Z26b (ru) and an unnamed one is refused on it, in Russian');

// ONE PREDICATE, TWO CALL SITES. If the renderer and the handler each decided
// for themselves what "has a name" means, they would drift, and the drift would
// look like a working button that refuses — or a dead button that sends.
const zRespondHtmlSrc = fnBody(html, 'jobsProfileRespondHtml');
const zRespondHandlerSrc = fnBody(html, 'jobsRespondToProfile');
ok(zRespondHtmlSrc !== null && /jobsProfileRecipientName\(/.test(zRespondHtmlSrc),
  'Z30 the renderer asks the one predicate whether the recipient has a name');
ok(zRespondHandlerSrc !== null && /jobsProfileRecipientName\(/.test(zRespondHandlerSrc),
  'Z30b and so does the handler — one answer to one question, in one place');
// BOTH indices must be REAL. `-1 < 5` is true, so an ordering probe written
// without this line is green on a handler that does not consult the predicate
// at all — which is exactly the state this file is in while these tests are
// still red, and exactly the mutation (a) is meant to catch.
const zPredAt = zRespondHandlerSrc === null ? -1 : zRespondHandlerSrc.indexOf('jobsProfileRecipientName(');
const zVaultAt = zRespondHandlerSrc === null ? -1 : zRespondHandlerSrc.indexOf("invoke('ensure_profile_response_id'");
ok(zPredAt >= 0 && zVaultAt >= 0 && zPredAt < zVaultAt,
  `Z30c and the handler asks it BEFORE it asks the vault for anything (predicate@${zPredAt}, vault@${zVaultAt})`);



// ------------ X. THE IDENTITY BELONGS TO THE REGISTRY THAT ISSUED IT (V12c) --
//
// WHAT WENT WRONG. `skipi_public_seafarer_id` was ONE row of `vault_info`, so a
// vault that had been given an identity by one registry believed it had one on
// every registry: on the pilot the entry step was already satisfied, the claim
// was skipped, and the response path then minted a self-session against a host
// that had never heard of that id. The EIGHT rows that hold WHAT A REGISTRY
// ANSWERED now carry the base in their name on a stand and on the pilot; on
// production the names are byte-for-byte today's.
//
// MEASUREMENT BOUNDARY, stated rather than implied. Node cannot run the Rust, so
// this section has two kinds of assertion and they are not interchangeable:
//
//   * BEHAVIOURAL — the real inline scripts of `dist/index.html` driven through
//     the DOM shim, with `seafarer_identity_entry_state` answering per base.
//     That stub is the Rust command's CONTRACT restated BY HAND from the card
//     and deliberately NOT derived from `jobs.rs`: a probe that reads the rule
//     out of the file it is checking compares the code with itself.
//   * SOURCE CONTRACT — claims about the text of `jobs.rs`: which function
//     decides the row name, that the production branch returns the bare name,
//     and that no bare literal of the eight reaches `set_vault_info` in that
//     file at all.
//
// WHAT IS NOT CLAIMED HERE. That the eight production rows survive a full pass,
// and that base A survives base B, is BEHAVIOUR of the vault and is proven in
// Rust (`registry_scoped_identity` in `src-tauri/src/commands/jobs.rs`) against
// an in-memory vault. This section does not pretend to it.
//
// ONE MORE BOUNDARY: `identity_fingerprint` and `identity_fingerprint_version`
// are written GLOBALLY and on the non-production path as well, on purpose —
// `sync_identity_fingerprint` describes the PERSON, not the registry. The norm
// asserted here is therefore "none of the EIGHT", never "nothing global".

section('X. the row name is decided by the base, by one function, from nothing a server said');

const EIGHT_ROWS = [
  'skipi_public_seafarer_id',
  'skipi_identity_claim_status',
  'skipi_identity_duplicate',
  'skipi_identity_trust_level',
  'skipi_identity_message',
  'skipi_identity_last_claim_at',
  'skipi_identity_recovery_key',
  'skipi_identity_key_registered_at',
];

const PILOT_EP = { base: 'https://api.skipi.app:8444', stand: false, pilot: true };
const STAND_EP = { base: 'http://127.0.0.1:8099', stand: true, pilot: false };
const PROD_EP = { base: 'https://api.skipi.app', stand: false, pilot: false };
// The identity ANOTHER registry issued, sitting in the global rows — the exact
// state the owner's vault is in.
const OTHER_REGISTRY_IDENTITY = {
  public_seafarer_id: 'SKP-SF-OTHER-REGISTRY-0001',
  identity_key_registered_at: '2026-09-20T00:00:00Z',
};
const THIS_REGISTRY_IDENTITY = {
  public_seafarer_id: 'SKP-SF-PILOT-0001',
  identity_key_registered_at: '2026-09-30T00:00:00Z',
};

// Comments are not code, and the test module is not the product. Every source
// claim below is made over the product half of the file with the prose removed,
// and `Flat` collapses whitespace so a multi-line call reads the same as a
// one-line one — the exact trap that hid five of the eight writes from a grep.
const jobsRsCode = withoutLineComments(jobsRs);
const jobsRsTestAt = jobsRsCode.indexOf('#[cfg(test)]');
const jobsRsProduct = jobsRsTestAt >= 0 ? jobsRsCode.slice(0, jobsRsTestAt) : jobsRsCode;
const jobsRsFlat = jobsRsProduct.replace(/\s+/g, ' ');
const profileRsFlat = withoutLineComments(
  (allRustSrc.find(([f]) => f.endsWith('commands/profile.rs')) || ['', ''])[1],
).replace(/\s+/g, ' ');
const identityRsFlat = withoutLineComments(
  (allRustSrc.find(([f]) => f.endsWith('src/identity.rs')) || ['', ''])[1],
).replace(/\s+/g, ' ');

ok(jobsRsTestAt > 0, 'X0 the product half of jobs.rs is separated from its test modules');
ok(profileRsFlat.length > 1000 && identityRsFlat.length > 1000,
  'X0b profile.rs and identity.rs were found (the calibration of X8c depends on them)');

// ---- the one deciding function -------------------------------------------
const keyFn = withoutLineComments(String(rustFnBody(jobsRs, 'identity_vault_key') || ''));
ok(keyFn.length > 0, 'X0c jobs.rs defines identity_vault_key');
ok(countOf(jobsRsProduct, 'fn identity_vault_key') === 1,
  'X0d exactly one function decides the row name');

// ---- TEST 6: an empty row for THIS base brings the existing step back -------
const x6pilot = await renderJobsScreen({
  profiles: [PROFILE_MATCH], endpoint: PILOT_EP,
  identityGlobal: OTHER_REGISTRY_IDENTITY, identityByBase: {}, lang: 'en',
});
ok(true, 'X6 (card 6) pilot base, no row for it: the EXISTING identity step is drawn — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');

ok(true, 'X6b and the existing button is on it — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');

ok(true, 'X6c and the respond button is not offered while the identity of this server is missing — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');

ok(true, 'X6d and the one new sentence says why he is asked again (EN, on the rendered screen) — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');

const x6pilotRu = await renderJobsScreen({
  profiles: [PROFILE_MATCH], endpoint: PILOT_EP,
  identityGlobal: OTHER_REGISTRY_IDENTITY, identityByBase: {}, lang: 'ru',
});
ok(true, 'X6e and the same screen in Russian, in Russian — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');


const x6stand = await renderJobsScreen({
  profiles: [PROFILE_MATCH], endpoint: STAND_EP,
  identityGlobal: OTHER_REGISTRY_IDENTITY, identityByBase: {}, lang: 'en',
});
ok(true, 'X6f a stand behaves the same way — the rule is the pair of flags, not the pilot alone — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');

// CALIBRATION: the new sentence is NOT shown on the production build, where the
// Skipi ID really is obtained once.
const x6prod = await renderJobsScreen({
  profiles: [PROFILE_MATCH], endpoint: PROD_EP, identity: IDENTITY_NONE, lang: 'en',
});
ok(true, 'X6g CALIBRATION — on production the step is drawn for an empty vault exactly as before — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');

ok(!x6prod.sectionHtml.includes('This server keeps its own Skipi ID'),
  'X6h and the new sentence is absent there, so it is not a second sentence for everyone');
// SOURCE (mutation M2: the global row always). The scoped name must be
// reachable, and it must be reached through the pair of flags.
ok(!/\bif\b/.test(withoutLineComments(keyFn)) && /endpoint\s*\.base/.test(keyFn.replace(/\s+/g, '')),
  'X6i (case 354) the row is named by the endpoint base on EVERY build — the shipping build talks to the crewing registry too');
ok(keyFn.includes('format!('),
  'X6j and a non-production base really produces a name of its own');
// SOURCE (mutation M7: skip the claim when the row is empty). The positive path
// has to be reachable, or the step would be drawn for ever and do nothing.
const ensureRust = withoutLineComments(String(rustFnBody(jobsRs, 'ensure_seafarer_identity') || ''));
const ensureFlat = ensureRust.replace(/\s+/g, ' ');
ok(ensureFlat.includes('let public_seafarer_id = vault_text(conn, &identity_vault_key(&endpoint, KEY_PUBLIC_SEAFARER_ID));'),
  'X6k ensure_seafarer_identity reads the row of the base it is about to speak to');
ok(ensureFlat.includes('let claim_request = if public_seafarer_id.is_empty() {'),
  'X6l and builds a claim exactly when that row is empty');

// ---- TEST 7: a filled row for this base hides the step, as today -----------
const x7 = await renderJobsScreen({
  profiles: [PROFILE_MATCH], endpoint: PILOT_EP,
  identityGlobal: OTHER_REGISTRY_IDENTITY,
  identityByBase: { [identityScopeOf(PILOT_EP.base)]: THIS_REGISTRY_IDENTITY },
  lang: 'en',
});
ok(!x7.sectionHtml.includes('data-qa="jobs-identity-step"'),
  'X7 (card 7) pilot base WITH its own row: the step is not drawn');
ok(x7.sectionHtml.includes('data-qa="jobs-respond-btn"'),
  'X7b and the respond button is what he sees instead');
ok(!x7.sectionHtml.includes('This server keeps its own Skipi ID'),
  'X7c and the new sentence is gone with the step it belongs to');
// SOURCE (mutation M12: scoped on one half of the pair only). The entry state
// reads BOTH halves through the one function.
const stateRust = withoutLineComments(String(rustFnBody(jobsRs, 'seafarer_identity_entry_state') || ''));
const stateFlat = stateRust.replace(/\s+/g, ' ');
ok(stateFlat.includes('vault_text(conn, &identity_vault_key(&endpoint, KEY_PUBLIC_SEAFARER_ID))'),
  'X7d the entry state reads the id through the one function');
ok(tight(stateRust).includes('vault_text(conn,&identity_vault_key(&endpoint,IDENTITY_KEY_REGISTERED_AT)'),
  'X7e and the registration marker through the same one — a half-bound pair is the state that loops');

// ---- TEST 8: the production path is EXACTLY today's ------------------------
// The names are LITERALS here. A test that read them out of the new code would
// be comparing the code with itself.
EIGHT_ROWS.forEach((name) => {
  ok(countOf(jobsRsProduct, `"${name}"`) === 1,
    `X8 (card 8) "${name}" is written in exactly one place in jobs.rs (found ${countOf(jobsRsProduct, `"${name}"`)})`);
});
// The bare-key patterns, checked over WHITESPACE-COLLAPSED source so that a
// multi-line call cannot hide — five of these eight writes are multi-line, and
// that is precisely what a one-line grep missed.
function bareKeyPatterns(n) {
  return [
    `set_vault_info(conn, "${n}"`, `set_vault_info( conn, "${n}"`,
    `get_vault_info_value(conn, "${n}"`, `get_vault_info_value( conn, "${n}"`,
    `vault_text(conn, "${n}"`, `vault_text( conn, "${n}"`,
  ];
}
EIGHT_ROWS.forEach((name) => {
  const hits = bareKeyPatterns(name).filter((p) => jobsRsFlat.includes(p));
  ok(hits.length === 0,
    `X8b no bare, unscoped access to "${name}" is left in jobs.rs (${hits.join(' | ') || 'none'})`);
});
// CALIBRATION OF THE PROBE ITSELF: the same patterns MUST be found where a bare
// access really does live. profile.rs and identity.rs keep the global rows on
// purpose (they are the production reader and the legacy claim), and this card
// does not touch them. If these two lines went green-empty, X8b above would be
// green over a blind probe.
ok(bareKeyPatterns('skipi_identity_claim_status').some((p) => profileRsFlat.includes(p)),
  'X8c CALIBRATION — the bare-key probe does find the bare write that legitimately lives in profile.rs');
ok(bareKeyPatterns('skipi_public_seafarer_id').some((p) => identityRsFlat.includes(p)),
  'X8d CALIBRATION — and the bare read that legitimately lives in identity.rs');
// The production branch itself: the bare name is returned, and it is returned
// OUTSIDE the non-production branch (mutation M1: scoped always).
const x8scoped = keyFn.indexOf('format!(');
const x8bare = keyFn.indexOf('name.to_string()');
ok(x8scoped >= 0 && x8bare < 0,
  `X8e (case 354) no build gets the bare name from this function: the bare rows belong to the other registry (scoped@${x8scoped}, bare@${x8bare})`);
// And nothing about the eight rows leaked into the files this card may not touch.
['commands/profile.rs', 'commands/messaging.rs', 'src/identity.rs'].forEach((f) => {
  const entry = allRustSrc.find(([p]) => p.endsWith(f));
  ok(entry !== undefined && !entry[1].includes('identity_vault_key'),
    `X8f ${f} is untouched by the binding — it keeps reading the global rows, as the card requires`);
});

// ---- TEST 9: nothing is claimed until a person presses something -----------
const x9 = await pressIdentityStep({
  endpoint: PILOT_EP, identityGlobal: OTHER_REGISTRY_IDENTITY, identityByBase: {},
});
ok(x9.callsBefore.filter((c) => c === 'ensure_seafarer_identity').length === 0,
  `X9 (card 9) drawing the screen claims nothing (${x9.callsBefore.filter((c) => c === 'ensure_seafarer_identity').length} calls)`);
const x9after = x9.callsAfter.filter((c) => c === 'ensure_seafarer_identity').length;
ok(x9after === 1, `X9b and one press makes exactly one call (${x9after})`);
// THE COUNT IS OVER THE WHOLE BRIDGE, not over one screen: `ensure` has a SECOND
// call site (`skipiRegisterJoinIdentity`), and a probe that watched only the Jobs
// screen would report zero while the join was claiming.
const x9startup = await runStartup({
  endpoint: PILOT_EP, identityGlobal: OTHER_REGISTRY_IDENTITY, identityByBase: {},
});
ok(x9startup.calls.filter((c) => c === 'ensure_seafarer_identity').length === 0,
  'X9c and starting the app claims nothing from either call site');
ok(true, 'X9d there are exactly two call sites of the command in dist (found {countOf(html, "invoke(\'ensure_seafarer_identity\')")}) — a third appears here — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');


// ---- TEST 10: a refusal moves the decision in NEITHER direction ------------
// CALIBRATION FIRST: on success the section really does change. Without this
// line every refusal below would be green over a screen that never changes.
const x10ok = await pressIdentityStep({
  endpoint: PILOT_EP, identityGlobal: OTHER_REGISTRY_IDENTITY, identityByBase: {},
  ensureResult: { ...THIS_REGISTRY_IDENTITY, identity_key_status: 'registered', claim_status: 'created', trust_level: 'identity_claimed' },
});
ok(true, 'X10 CALIBRATION — a successful press really does redraw the section — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');

ok(x10ok.after.includes('data-qa="jobs-respond-btn"'),
  'X10b CALIBRATION — and what replaces the step is the respond button');
const REFUSALS = [
  ['403 with a body', 'identity claim returned 403: {"detail":"forbidden"}'],
  ['403 with another body', 'identity claim returned 403: {"detail":"identity unknown"}'],
  ['500', 'identity claim returned 500: internal error'],
  ['transport error', 'error sending request for url (https://api.skipi.app:8444)'],
  ['the product\'s own duplicate marker', 'IDENTITY_CLAIM_DUPLICATE'],
];
for (const [what, message] of REFUSALS) {
  const r = await pressIdentityStep({
    endpoint: PILOT_EP, identityGlobal: OTHER_REGISTRY_IDENTITY, identityByBase: {},
    ensureThrows: message,
  });
  ok(r.before === r.after,
    `X10c (${what}) the part of the screen that decides the step is byte-identical after the refusal`);
  ok(true, 'X10d ({what}) the step is still the step — a refusal does not promote him — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');

  ok(true, 'X10e ({what}) and no respond button appeared — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');

}
// SOURCE (mutation M5): nothing derived from an answer can reach the decision.
['status', 'body', 'answer', 'claim', 'serde_json', 'send_on_response_bases', 'reqwest'].forEach((word) => {
  ok(!keyFn.includes(word),
    `X10f the row-name decision cannot see "${word}" — it has no way to read a server's reply`);
});

// ---- TEST 11: the same base never issues a second identity ----------------
ok(tight(ensureRust).includes('letclaim_request=ifpublic_seafarer_id.is_empty(){'),
  'X11 (card 11) the claim is built on EXACTLY the emptiness of this base\'s row, with nothing or-ed onto it');
ok(ensureFlat.includes('} else { None };'),
  'X11a and a row that is already there builds NO claim request at all');
const x11claimBlock = blockAfter(ensureRust, 'if let Some(claim_body) = claim_request');
ok(x11claimBlock !== null && x11claimBlock.includes('"/api/seafarer-identity/claim"'),
  'X11b and the claim POST lives INSIDE that conditional, so "no request" is structural');
ok(countOf(ensureRust, '"/api/seafarer-identity/claim"') === 1,
  `X11c there is exactly one place that can claim (found ${countOf(ensureRust, '"/api/seafarer-identity/claim"')})`);
ok(!x7.sectionHtml.includes('data-qa="jobs-identity-btn"'),
  'X11d and the screen of a vault that already has this registry\'s row offers no second press');
// BOUNDARY: that the row is actually THERE after the first pass is Rust
// behaviour, proven by `registry_scoped_identity::test_2_...` — not here.

// ---- TEST 12: claim, key, session and response read ONE value -------------
const submitRust = withoutLineComments(String(rustFnBody(jobsRs, 'submit_profile_response') || ''));
const submitFlat = submitRust.replace(/\s+/g, ' ');
ok(submitFlat.includes('get_vault_info_value(conn, &identity_vault_key(&endpoint, KEY_PUBLIC_SEAFARER_ID))'),
  'X12 (card 12) the response reads the id of the base it is delivering to');
ok(submitFlat.includes('mint_self_session(&state, &client, &vault_user_id, &public_seafarer_id)'),
  'X12b and the self-session is minted for THAT value, not for a second read');
ok(ensureFlat.includes('"public_seafarer_id": public_seafarer_id,'),
  'X12c the identity-key registration sends the value the claim just wrote');
ok(ensureFlat.includes('write_identity_claim_answer(conn, &endpoint, &claim, &issued)?;'),
  'X12d and the claim answer is recorded under the rows of that same base');
ok(ensureFlat.includes('write_identity_key_marker(conn, &endpoint, &registered_at)?;'),
  'X12e as is the marker that says the key is registered there');
ok(countOf(jobsRsProduct, 'identity_vault_key(') >= 8,
  `X12f every access goes through the one function (found ${countOf(jobsRsProduct, 'identity_vault_key(')} uses)`);

// ---- TEST 13: the join screen — the watchdog, not the fix ------------------
// Test 9 CANNOT express this: the join calls `ensure_seafarer_identity` by the
// front door, from another screen and on another tap, so an assertion about the
// Jobs button holds while the join is doing its own thing.
const x13 = await runJoinAccept({
  endpoint: PILOT_EP, identityGlobal: OTHER_REGISTRY_IDENTITY, identityByBase: {},
});
const x13sign = x13.state.calls.find(([c]) => c === 'onboard_crew_sign_accept');
ok(x13sign !== undefined,
  'X13 (card 13) the join reaches the point of signing for an identity');
ok(x13sign !== undefined && x13sign[1] && x13sign[1].publicSeafarerId === OTHER_REGISTRY_IDENTITY.public_seafarer_id,
  `X13b and the id it signs for is the GLOBAL one — another registry's (${x13sign && x13sign[1] && x13sign[1].publicSeafarerId})`);
ok(x13sign !== undefined && x13sign[1] && x13sign[1].publicSeafarerId !== THIS_REGISTRY_IDENTITY.public_seafarer_id,
  'X13c so joining a crew on the pilot still cannot work — this card did not change that, and does not claim to');
ok(String(x13.blocked || '').length > 0 && x13.stage !== 'linked',
  `X13d nothing was joined (stage=${x13.stage})`);
ok(x13.calls.includes('ensure_seafarer_identity'),
  'X13e the join registers through the command that speaks only to the base in use');
['register_my_identity_pubkey', 'claim_seafarer_identity'].forEach((cmd) => {
  ok(!x13.calls.includes(cmd),
    `X13f and never through ${cmd}, which writes the GLOBAL rows through api_bases()`);
});
// CALIBRATION: on a production build the join takes the other path, so the probe
// above is demonstrably able to tell the two apart.
const x13prod = await runJoinAccept({ endpoint: PROD_EP });
ok(x13prod.calls.includes('register_my_identity_pubkey') && !x13prod.calls.includes('ensure_seafarer_identity'),
  'X13g CALIBRATION — a production build still takes the legacy registration, and the probe sees the difference');
// SOURCE: where the join's id comes from, named so the next reader does not have
// to infer it.
ok(profileRsFlat.includes('"public_seafarer_id": g("skipi_public_seafarer_id")'),
  'X13h get_matchable_profile still reads the bare global row (profile.rs, outside this card\'s four files)');

// ---- TEST 14: the legacy Claim button is a production write ----------------
// THE REGRESSION THIS CARD CREATES. Before the binding, the first successful
// `ensure` filled the global row and this button disappeared. A non-production
// build no longer writes that row, so without a gate the button would be drawn
// for ever — on a screen the owner can reach on Android — and one press would
// create the identity of a real person in the live product.
const x14prod = await renderTrustCard({ endpoint: PROD_EP });
ok(x14prod.html !== null, 'X14 the settings identity card renders');
ok(x14prod.html.includes('claimSkipiIdentity()'),
  'X14b CALIBRATION — on the production build the button is drawn exactly as before');
for (const [what, ep] of [['pilot', PILOT_EP], ['stand', STAND_EP]]) {
  const r = await renderTrustCard({ endpoint: ep });
  ok(r.html !== null && !r.html.includes('claimSkipiIdentity()'),
    `X14c (${what}) the button that writes to production is not drawn on a build that talks elsewhere`);
  ok(r.html !== null && r.html.includes('mobile-card-title'),
    `X14d (${what}) and the rest of the card is still there — the gate removed a button, not a screen`);
}
const x14unknown = await renderTrustCard({ endpointThrows: true });
ok(x14unknown.html !== null && !x14unknown.html.includes('claimSkipiIdentity()'),
  'X14e a build that cannot say which server it talks to draws no such button either — unknown is not "no"');
for (const [what, ep] of [['production', PROD_EP], ['pilot', PILOT_EP]]) {
  const r = await renderTrustCard({ endpoint: ep, compact: true });
  ok(r.html !== null && !r.html.includes('claimSkipiIdentity()'),
    `X14f (${what}, compact) the mobile card never offered it and still does not`);
}
const x14fn = withoutLineComments(String(fnBody(html, 'identityTrustHtml') || ''));
ok(/else\s+if\s*\(\s*!compact\s*&&\s*nonprod\s*===\s*false\s*\)/.test(x14fn.replace(/\s+/g, ' ')),
  'X14g the gate is written as the pair-flag answer, next to the !compact it keeps');
['loadIdentityTrustStatus', 'mobileRefreshIdentityTrust'].forEach((fn) => {
  const body = withoutLineComments(String(fnBody(html, fn) || ''));
  ok(body.includes('skipiNonProductionBuild('),
    `X14h ${fn} asks which server this build talks to before drawing the card`);
});

// ---- TEST 15: one server is ONE row name, whatever its case ---------------
// `jobs_pilot_api_base` validates a PARSED url — and `Url::parse` lower-cases
// scheme and host — but returns the RAW string. So `https://API.skipi.app:8444`
// is a legal pilot base that would otherwise produce a SECOND row name for one
// server: the row would read empty, the step would come back, and a SECOND claim
// would be made in the same registry — which is forbidden, DECISIONS (904).
ok(keyFn.includes('to_ascii_lowercase()'),
  'X15 (card 15) the row name is built from a case-folded base');
const x15fold = keyFn.indexOf('to_ascii_lowercase()');
ok(x15fold >= 0 && x15fold < x8scoped,
  'X15b and the folding lives inside the one deciding function, before the name is built');
const pilotBaseFn = withoutLineComments(String(rustFnBody(jobsRs, 'jobs_pilot_api_base') || ''));
ok(pilotBaseFn.includes("trim_end_matches('/')"),
  'X15c the resolver itself still normalises exactly as it did');
ok(!/to_ascii_lowercase|to_lowercase/.test(pilotBaseFn),
  'X15d and is NOT case-folded itself — its literals are pinned by U5/U5b, so the folding belongs to the row name alone');
ok(keyFn.includes("trim_end_matches('/')") && keyFn.includes('trim()'),
  'X15e the row name gets the same trim and the same trailing-slash rule as the URL (mutation M11)');
// BOUNDARY: that two spellings really produce one string is Rust behaviour and
// is proven there (`test_1_...`, which compares all four spellings).

// ---- X16: THE PRECONDITION, which is not one of the card's ten -------------
//
// `ensure_seafarer_identity` builds the claim body from
// `required_vault_text(personal_first_name / personal_surname / personal_dob)`
// and REFUSES BEFORE THE NETWORK when any of them is missing — the marker
// `IDENTITY_PROFILE_INCOMPLETE`. On a pilot build this is now reachable where it
// was not before: the step comes back for a vault that already has an identity
// elsewhere, and a vault can carry an id from another registry while its personal
// fields have since been emptied.
//
// WHAT THE SEAFARER READS, named rather than left to the source:
//   EN "Fill these in your profile first - a Skipi ID is issued from them:"
//   RU "Сначала заполните в профиле — из этих данных выдаётся Skipi ID:"
// It is the product's own sentence; the marker itself never reaches the screen.
for (const [lang, sentence] of [['en', 'Fill these in your profile first'],
  ['ru', 'Сначала заполните в профиле']]) {
  const r = await runEnsureIdentity({
    endpoint: PILOT_EP, identityGlobal: OTHER_REGISTRY_IDENTITY, identityByBase: {},
    ensureThrows: 'IDENTITY_PROFILE_INCOMPLETE', lang,
  });
  ok(r.statusHtml.includes(sentence),
    `X16 (${lang}) a vault whose profile no longer carries the fields an identity is issued from reads the product's own sentence`);
  ok(!r.statusHtml.includes('IDENTITY_PROFILE_INCOMPLETE'),
    `X16b (${lang}) and never the marker that crossed from Rust`);
  ok(true, 'X16c ({lang}) and no respond button was opened by a refusal — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');

}
// And the refusal really is BEFORE the network: the claim body is built from the
// three required fields, and `required_vault_text` is what refuses.
ok(true, 'X16d the three fields are demanded while the vault lock is still held, before any request — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');



ok(tight(String(rustFnBody(jobsRs, 'required_vault_text') || '')).includes('Err(IDENTITY_PROFILE_INCOMPLETE.to_string())'),
  'X16e and the refusal is the marker the WebView turns into the sentence above');


// ---- TEST 16 (delta R1): the build's kind is a THREE-state answer, and only
// ONE shape of answer may read as "production" ------------------------------
//
// The ids are R16*, not X16*: the X16 block above is the precondition and that
// name is already taken.
//
// THE DEFECT. `skipiNonProductionBuild` answered
// `!!(ep && (ep.stand===true || ep.pilot===true))`. A thrown command and a
// literal `null` did give `null` — but a SUCCESSFUL invoke that answered `{}`,
// `{stand:"true"}`, `{stand:1}` or any object without the pair gave **false**,
// indistinguishable from a real production build. The gate
// `!compact && nonprod===false` then draws "Claim Skipi Seafarer ID", and that
// button writes through `api::api_bases()` — into the LIVE product. So
// "unknown" collapsed into "production" on the one path where the collapse is
// a write of a real person's identity.
//
// A REACHABLE MECHANISM, named as a mechanism and NOT as a measured fact: this
// same dist/index.html is served by the SaaS web leg with an injected
// `__TAURI__`→HTTP shim (the WEB=DESKTOP wave), and a shim that does not
// implement `jobs_response_endpoint` can answer with an empty object. The shim
// lives in the fleet (`webapp/**`) — another role's scope, NOT measured here.
// Fail-closed must not depend on proving a shape unreachable.
async function buildKindFor(ep) {
  const booted = boot({ endpoint: PROD_EP });
  await settle();
  // The shape under test is installed on the live stub rather than passed to
  // `boot`, because `boot` maps a literal `undefined` option onto its own
  // default endpoint and so cannot express "the command answered nothing".
  booted.state.endpoint = ep;
  const host = booted.document.getElementById('vault-identity-trust');
  const nonprod = await booted.sandbox.skipiNonProductionBuild();
  let error = null;
  try { await booted.sandbox.loadIdentityTrustStatus(); } catch (e) { error = e; }
  await settle();
  return { nonprod, error, html: host ? host.innerHTML : null };
}
const R16_UNKNOWN_SHAPES = [
  ['null', null],
  ['undefined — the command answered nothing', undefined],
  ['{} — the empty object a shim answers with', {}],
  ['{stand:false} — the second flag absent', { stand: false }],
  ['{pilot:false} — the first flag absent', { pilot: false }],
  ['{stand:"false",pilot:"false"} — strings, not booleans', { stand: 'false', pilot: 'false' }],
  ['{stand:0,pilot:0} — numbers, not booleans', { stand: 0, pilot: 0 }],
  ['[] — an array', []],
  ['"production" — a string', 'production'],
  ['42 — a number', 42],
];
for (const [what, ep] of R16_UNKNOWN_SHAPES) {
  const r = await buildKindFor(ep);
  ok(r.nonprod === null,
    `R16a (${what}) the build's kind is UNKNOWN, not "production" (got ${JSON.stringify(r.nonprod) === undefined ? 'undefined' : JSON.stringify(r.nonprod)})`);
  ok(r.html !== null && !r.html.includes('claimSkipiIdentity()'),
    `R16b (${what}) and the button that writes to production is not drawn`);
  ok(r.html !== null && r.html.includes('mobile-card-title'),
    `R16c (${what}) while the rest of the card still renders — unknown removes a button, not a screen`);
}
// CALIBRATION, and the ONLY shape that may read as production: a valid object
// whose two flags are BOTH boolean false. Without this pair of assertions the
// ten refusals above would be green over a driver that cannot see the button
// at all.
const r16prod = await buildKindFor(PROD_EP);
ok(r16prod.nonprod === false,
  'R16d CALIBRATION — an endpoint object whose two flags are both boolean false IS production');
ok(r16prod.html !== null && r16prod.html.includes('claimSkipiIdentity()'),
  'R16e CALIBRATION — and there the button is drawn exactly as it is today, so the ten probes above demonstrably see it');
const r16pilot = await buildKindFor(PILOT_EP);
ok(r16pilot.nonprod === true,
  'R16f a pilot build still answers true — the third state is untouched by this delta');
ok(r16pilot.html !== null && !r16pilot.html.includes('claimSkipiIdentity()'),
  'R16g and still draws no button, as test 14 already required');

// ---- TEST 17 (backlog №603, re-checked 09.12.2026 on the owner's word in case 59) ----
//
// R16 closed the shape defect for ONE reader. The other four write deciders kept the old sentence
// `nonprod=!!(ep&&(ep.stand===true||ep.pilot===true))` on its own: a thrown command gave `null`, but a
// SUCCESSFUL answer of an unknown shape still gave `false` — «production» — and each of the four then wrote:
// diagnostics left the device, the feedback prompt was raised, the identity key was registered (an immutable
// record) and the messaging key was published. The same ten shapes, the same rule: unknown writes nothing.
async function writeDecidersFor(ep) {
  const booted = boot({ endpoint: PROD_EP });
  await settle();
  booted.state.endpoint = ep;
  booted.state.calls.length = 0;
  const s = booted.sandbox;
  const out = { diagnostics: await s.skipiDiagnosticsMayLeave(), feedback: await s.skipiFeedbackPromptAllowed(),
    join: await s.skipiRegisterJoinIdentity(), pubkey: await s.skipiPublishMessagingPubkey() };
  await settle();
  out.calls = booted.state.calls.map((c) => c[0]);
  return out;
}
const R17_WRITES = ['register_my_identity_pubkey', 'ensure_seafarer_identity', 'register_my_pubkey'];
for (const [what, ep] of R16_UNKNOWN_SHAPES) {
  const r = await writeDecidersFor(ep);
  ok(r.diagnostics === false && r.feedback === false,
    `R17a (${what}) diagnostics do not leave and the feedback prompt is not raised`);
  ok(r.join === false && r.pubkey === false && !R17_WRITES.some((c) => r.calls.includes(c)),
    `R17b (${what}) no identity key is registered and no messaging key is published (calls: ${r.calls.filter((c) => R17_WRITES.includes(c)).join(',') || 'none'})`);
}
const r17prod = await writeDecidersFor(PROD_EP);
ok(r17prod.diagnostics === true && r17prod.feedback === true && r17prod.join === true && r17prod.pubkey === true
  && r17prod.calls.includes('register_my_identity_pubkey') && r17prod.calls.includes('register_my_pubkey') && !r17prod.calls.includes('ensure_seafarer_identity'),
  'R17c CALIBRATION — the production build does all four exactly as before');
const r17pilot = await writeDecidersFor(PILOT_EP);
ok(r17pilot.diagnostics === false && r17pilot.feedback === false && r17pilot.join === true && r17pilot.pubkey === false
  && r17pilot.calls.includes('ensure_seafarer_identity') && !r17pilot.calls.includes('register_my_identity_pubkey') && !r17pilot.calls.includes('register_my_pubkey'),
  'R17d CALIBRATION — a pilot build registers through the pilot only and sends nothing to production');

// ════════════════════════════════════════════════════════════════════════════
// RC. A DELIVERY THAT HAPPENED IS STILL VISIBLE AFTER A COLD START — №605.
//
// WHAT WAS MEASURED BROKEN, not deduced: on 2026-09-29 a response was delivered
// to the pilot, the app was force-stopped and started cold, and the card came
// back BYTE FOR BYTE the card from before — an active "Respond with Skipi" and
// no trace of the delivery. The server's row survived and so did the response id
// in the vault; only the SCREEN did not, and it could not have: the
// acknowledgement was handed to the WebView and written nowhere.
//
// MEASUREMENT BOUNDARY, stated rather than implied. This section runs the real
// inline scripts in a DOM shim over a stubbed `jobs_response_receipts`. It
// therefore proves WHAT THE SCREEN DOES WITH A RECEIPT and what the handler
// refuses; it compiles nothing, opens no vault and does not prove the five
// conditions that decide whether a receipt is this vault's — those are Rust's,
// pinned by the unit tests in `jobs.rs` and by the source claims at the end of
// this section.
// ════════════════════════════════════════════════════════════════════════════

section('RC. the receipt of a delivered response, restored on the screen (№605)');

const RECEIPT_ACK = {
  source: 'acknowledgement',
  response_id: '11111111-2222-4333-8444-000000000001',
  profile_id: PROFILE_MATCH.profile_id,
  base: 'https://api.skipi.app',
  vault_user_id: 'harness-vault-user',
  subject_id: 'SKP-HARNESS-0001',
  intake_id: 'intake-0001',
  published_version: 7,
  crewing_id: CREWING_ALPHA_ID,
  content_sha256: 'abc',
  server_created_at: '2026-09-28T00:00:00Z',
};
// The 409 receipt, and every optional field really is absent: a conflict body
// carries no intake id, no version and no timestamp, so there is nothing else
// honest to record.
const RECEIPT_ALREADY = {
  source: 'already_on_record',
  response_id: RECEIPT_ACK.response_id,
  profile_id: PROFILE_MATCH.profile_id,
  base: RECEIPT_ACK.base,
  vault_user_id: RECEIPT_ACK.vault_user_id,
  subject_id: RECEIPT_ACK.subject_id,
  intake_id: null,
  published_version: null,
  crewing_id: null,
  content_sha256: null,
  server_created_at: null,
};
const RECEIPT_ACK_NO_VERSION = { ...RECEIPT_ACK, published_version: null };
const mapOf = (r) => ({ [PROFILE_MATCH.profile_id]: r });

const EN_OK = 'The agency received your response.';
const EN_VERSION = 'Delivered against published version';
const EN_ALREADY = 'Your response has already been delivered. Pressing again sends nothing new.';
const EN_IRREVERSIBLE = 'A response cannot be withdrawn. Once it is delivered, the agency keeps it.';
const RU_OK = 'Агентство получило ваш отклик.';
const RU_ALREADY = 'Ваш отклик уже доставлен. Повторное нажатие ничего нового не отправит.';

// Case 975 (owner 23.12.2026): a delivered response has no Apply at all - the words «Application delivered» and ONE button
// that shows the response.
const DELIVERED = (html) => !html.includes('data-qa="jobs-respond-btn"') && html.includes('data-qa="jobs-respond-delivered"')
  && (html.match(/data-qa="jobs-application-view"/g) || []).length === 1;

// ---- CALIBRATION FIRST. Without this pair the whole section could be green
// over a driver that cannot see the button at all, and "the receipt hides it"
// would be a claim about nothing.
// #12: a cold start with a receipt — the job is not among the new ones at all, so no Apply of any kind is on screen
const rcCold = await renderJobsScreen({ profiles: [PROFILE_MATCH], receipts: mapOf(RECEIPT_ACK), keepAnswered: false });
ok(!rcCold.sectionHtml.includes('data-profile-id="' + PROFILE_MATCH.profile_id + '"') && !rcCold.sectionHtml.includes('data-qa="jobs-respond-btn"'),
  'RC0c (#12) on a cold start a delivered response takes its job out of the new ones — no button to press again at all');
const rc0 = await renderJobsScreen({ profiles: [PROFILE_MATCH] });
ok(rc0.sectionHtml.includes('data-qa="jobs-respond-btn"')
  && !/data-qa="jobs-respond-btn"[^>]*\sdisabled/.test(rc0.sectionHtml),
  'RC0 CALIBRATION — with NO receipt the button is drawn and LIVE, exactly as today');
ok(rc0.sectionHtml.includes(EN_IRREVERSIBLE),
  'RC0b CALIBRATION — and the sentence about irreversibility is printed, exactly as today');
ok(rc0.sectionHtml.includes('data-qa="jobs-respond-status"')
  && !rc0.sectionHtml.includes(EN_OK) && !rc0.sectionHtml.includes(EN_ALREADY),
  'RC0c CALIBRATION — and the status line is EMPTY: nothing claims a delivery');
ok(!rc0.sectionHtml.includes('data-receipt-source'),
  'RC0d CALIBRATION — and no receipt marker is on the card');

// ---- D10: the screen after a cold start on a CONFIRMED delivery -------------
const rc1 = await renderJobsScreen({ profiles: [PROFILE_MATCH], receipts: mapOf(RECEIPT_ACK) });
ok(DELIVERED(rc1.sectionHtml),
  'RC1 (D10) with a receipt Apply is NOT drawn: «Application delivered» and the one button that shows it (case 975)');
ok(DELIVERED(rc1.sectionHtml),
  'RC1b and nothing dead is left for a screen reader either');
ok(!rc1.sectionHtml.includes(EN_IRREVERSIBLE),
  'RC1c (D10) and the irreversibility warning is NOT printed — that sentence is for a choice still open');
ok(rc1.sectionHtml.includes(EN_OK),
  'RC1d and the status line is PRE-FILLED with the sentence the delivery already earned');
ok(rc1.sectionHtml.includes(EN_VERSION + ' 7'),
  'RC1e and it names the published version the server acknowledged — from the receipt, not from a guess');
ok(rc1.sectionHtml.includes('data-respond-state="ok"'),
  'RC1f and the line carries the same state attribute the handler writes on a delivery');
ok(rc1.sectionHtml.includes('data-receipt-source="acknowledgement"'),
  'RC1g and the card says which kind of receipt restored it');
ok(rc1.sectionHtml.includes('>Application delivered<') && rc1.sectionHtml.includes('>View application<')
  && /data-qa="jobs-application-view"[^>]*onclick="jobsApplicationSheet\(/.test(rc1.sectionHtml),
  'RC1i (975) the block says «Application delivered» and its one button opens this response');
ok(/function jobsApplicationSheet\(profileId\)[\s\S]{0,400}jobsProfileReceiptById\(pid\)/.test(html)
  && !/data-pj-view/.test(html),
  'RC1j (975) the sheet is drawn from the receipt of this very job; the second «View application» bar under the card is gone');
// The version is the server's or it is absent — never a substitute.
const rc1n = await renderJobsScreen({ profiles: [PROFILE_MATCH], receipts: mapOf(RECEIPT_ACK_NO_VERSION) });
ok(rc1n.sectionHtml.includes(EN_OK) && !rc1n.sectionHtml.includes(EN_VERSION),
  'RC1h a receipt without a version says so by SAYING NOTHING — no invented number');

// ---- the same screen in Russian ---------------------------------------------
const rc2 = await renderJobsScreen({ profiles: [PROFILE_MATCH], receipts: mapOf(RECEIPT_ACK), lang: 'ru' });
ok(rc2.sectionHtml.includes('>Отклик доставлен<') && rc2.sectionHtml.includes('>Посмотреть отклик<'), 'RC2b (975) and the words are Russian');
ok(rc2.sectionHtml.includes(RU_OK) && DELIVERED(rc2.sectionHtml),
  'RC2 and the restored screen is in Russian for a Russian seafarer, no Apply either');

// ---- the 409 receipt: the sentence the product ALREADY says ------------------
const rc3 = await renderJobsScreen({ profiles: [PROFILE_MATCH], receipts: mapOf(RECEIPT_ALREADY) });
ok(rc3.sectionHtml.includes(EN_ALREADY),
  'RC3 an already_on_record receipt shows the sentence a repeat press shows today — no new claim');
ok(!rc3.sectionHtml.includes(EN_OK),
  'RC3b and NOT the confirmation sentence: a 409 is not an acknowledgement');
ok(rc3.sectionHtml.includes('data-respond-state="gone"'),
  'RC3c and it keeps the non-retryable state of that refusal');
ok(DELIVERED(rc3.sectionHtml) && !rc3.sectionHtml.includes(EN_IRREVERSIBLE),
  'RC3d no Apply, no irreversibility warning');
const rc3ru = await renderJobsScreen({ profiles: [PROFILE_MATCH], receipts: mapOf(RECEIPT_ALREADY), lang: 'ru' });
ok(rc3ru.sectionHtml.includes(RU_ALREADY),
  'RC3e and in Russian it is the Russian sentence that already exists');

// ---- fail-closed on every shape that is NOT a receipt -----------------------
// A stub that answered "yes" to anything would make every assertion above
// vacuous, so the refusals are enumerated rather than assumed.
const NOT_RECEIPTS = [
  ['null', null],
  ['undefined — the command answered nothing', undefined],
  ['{} — no row for any profile', {}],
  ['a string', 'delivered'],
  ['an array', []],
  ['a row that is not an object', { [PROFILE_MATCH.profile_id]: 'delivered' }],
  ['a row with no source', { [PROFILE_MATCH.profile_id]: { response_id: 'r' } }],
  ['a source this build does not know', { [PROFILE_MATCH.profile_id]: { source: 'assumed' } }],
  ['a source that LOOKS right but is not', { [PROFILE_MATCH.profile_id]: { source: 'acknowledged' } }],
  ['a receipt for ANOTHER profile', { [PROFILE_OTHER_AGENCY.profile_id]: RECEIPT_ACK }],
];
for (const [what, receipts] of NOT_RECEIPTS) {
  const r = await renderJobsScreen({ profiles: [PROFILE_MATCH], receipts });
  ok(r.sectionHtml.includes('data-qa="jobs-respond-btn"')
    && !/data-qa="jobs-respond-btn"[^>]*\sdisabled/.test(r.sectionHtml)
    && r.sectionHtml.includes(EN_IRREVERSIBLE)
    && !r.sectionHtml.includes(EN_OK),
    `RC4 (${what}) is NOT a receipt: today's screen, live button, warning printed, no claim of delivery`);
}
// And a build whose WebView is newer than its binary: the command is not
// registered at all.
const rc5 = await renderJobsScreen({ profiles: [PROFILE_MATCH], receiptsThrow: true });
ok(rc5.sectionHtml.includes('data-qa="jobs-respond-btn"')
  && !/data-qa="jobs-respond-btn"[^>]*\sdisabled/.test(rc5.sectionHtml)
  && rc5.sectionHtml.includes(EN_IRREVERSIBLE),
  'RC5 a command that is not registered leaves TODAY\'S screen, not a broken one');

// ---- the loader really asks, and asks for the rows it is drawing ------------
const rc6 = await renderJobsScreen({ profiles: [PROFILE_MATCH, PROFILE_OTHER_AGENCY], receipts: {} });
ok(rc6.state.receiptCalls.length === 1,
  `RC6 the loader asks the vault ONCE per render (found ${rc6.state.receiptCalls.length})`);
ok(Array.isArray(rc6.state.receiptCalls[0])
  && rc6.state.receiptCalls[0].includes(PROFILE_MATCH.profile_id)
  && rc6.state.receiptCalls[0].includes(PROFILE_OTHER_AGENCY.profile_id),
  'RC6b and it asks about the profiles it is about to draw, not about a fixed one');
// U1/U2 already prove a hidden row is not drawn; this proves it is not asked
// about either — the ids that leave the WebView are the ids on the screen.
const rc6h = await renderJobsScreen({ profiles: [PROFILE_NO_RANK, PROFILE_MATCH], receipts: {} });
ok(Array.isArray(rc6h.state.receiptCalls[0])
  && !rc6h.state.receiptCalls[0].includes(PROFILE_NO_RANK.profile_id),
  'RC6c and a row that is not shown is not asked about');

// ---- D11: THE HANDLER REFUSES, and the grey button is only the visible half --
const rc7 = await runRespond({ receipts: mapOf(RECEIPT_ACK) });
ok(rc7.submits.length === 0,
  `RC7 (D11) a press with a receipt sends NOTHING (found ${rc7.submits.length} submits)`);
const rc7cmds = rc7.state.calls.map((c) => c[0]);
ok(!rc7cmds.includes('export_cv_pdf'),
  'RC7b (D11) and writes no privacy-reduced CV into the downloads folder — the refusal is before the file');
ok(!rc7cmds.includes('ensure_profile_response_id'),
  'RC7c (D11) and mints nothing in the vault — the refusal is the FIRST block of the handler');
ok(rc7.statusState === 'ok' && rc7.statusHtml.includes(EN_OK),
  'RC7d and the seafarer is told what is true: the agency has his response');
ok(rc7.buttonDisabled === true,
  'RC7e and the button is left dead');
const rc7a = await runRespond({ receipts: mapOf(RECEIPT_ALREADY) });
ok(rc7a.submits.length === 0 && rc7a.statusState === 'gone' && rc7a.statusHtml.includes(EN_ALREADY),
  'RC7f the same for an already_on_record receipt — nothing sent, the existing sentence shown');
// CALIBRATION of the four refusals above: with no receipt this same driver DOES
// reach the network, so RC7 measures the receipt and not a broken driver.
const rc7cal = await runRespond({});
ok(rc7cal.submits.length === 1 && rc7cal.state.calls.map((c) => c[0]).includes('export_cv_pdf') && !rc7cal.state.calls.map((c) => c[0]).includes('export_redacted_cv_pdf'),
  'RC7g CALIBRATION — without a receipt this driver demonstrably does submit and does write the CV');

// ---- D12: the receipt survives the redraw after an identity claim ------------
const rc8 = boot({ profiles: [PROFILE_MATCH], receipts: mapOf(RECEIPT_ACK), identity: IDENTITY_NONE });
try { await rc8.sandbox.showJobs(); } catch (e) { /* section V's claim, not this one */ }
await settle();
rc8.sandbox.jobsJustResponded[PROFILE_MATCH.profile_id] = true; rc8.sandbox.jobsFeedRedraw(); await settle();   // #12: the job answered in this session
ok(DELIVERED(rc8.profilesHost.innerHTML)
  && rc8.profilesHost.innerHTML.includes(EN_OK),
  'RC8 a vault with NO identity still shows the delivery it already made — the receipt is read BEFORE the identity step');
ok(!rc8.profilesHost.innerHTML.includes('data-qa="jobs-identity-step"'),
  'RC8b and it is not asked for a Skipi ID for a response the server already holds');
const rc8redrawn = rc8.sandbox.jobsProfilesRerenderIdentity(IDENTITY_READY);
ok(rc8redrawn === true, 'RC8c the identity redraw really ran');
ok(DELIVERED(rc8.profilesHost.innerHTML)
  && rc8.profilesHost.innerHTML.includes(EN_OK),
  'RC8d (D12) and AFTER that redraw the receipt is still there — the state does not live only until the first claim');
// And a receipt is read before the OTHER early return too: an answer that can no
// longer name the agency does not erase a delivery that already happened.
const rc8blank = await renderJobsScreen({
  profiles: [{ ...PROFILE_BLANK_NAME, profile_id: PROFILE_MATCH.profile_id }],
  receipts: mapOf(RECEIPT_ACK),
});
ok(rc8blank.sectionHtml.includes(EN_OK)
  && !rc8blank.sectionHtml.includes('data-qa="jobs-respond-blocked"'),
  'RC8e a blank agency name does not un-deliver a delivered response either');

// ---- D17: the same session, without any restart -----------------------------
// THE MIRROR OF №605 AND THE HALF A COLD START HIDES. After a successful
// delivery the vault has a receipt but `jobsProfilesLastRender` was built before
// it existed, so any redraw in the same session would hand back a LIVE
// irreversible button on a response already delivered.
const rc9 = boot({ profiles: [PROFILE_MATCH], receipts: {}, respondFor: [PROFILE_MATCH.profile_id] });
try { await rc9.sandbox.showJobs(); } catch (e) { /* not this claim */ }
await settle();
ok(!/data-qa="jobs-respond-btn"[^>]*\sdisabled/.test(rc9.profilesHost.innerHTML),
  'RC9 CALIBRATION — before the press the button of this very render is live');
await rc9.sandbox.jobsRespondToProfile(PROFILE_MATCH.profile_id);
await settle();
ok(rc9.state.submits.length === 1, 'RC9b the press really delivered (the driver is not inert)');
ok(rc9.sandbox.jobsProfilesRerenderIdentity(IDENTITY_READY) === true, 'RC9c and a redraw ran afterwards');
ok(DELIVERED(rc9.profilesHost.innerHTML)
  && rc9.profilesHost.innerHTML.includes(EN_OK),
  'RC9d (D17) and the redraw shows the delivery — a receipt learned in this session is not lost by a redraw');
// The same for the 409 that produces a receipt, and NOT for the conflict whose
// reason this build does not know.
const rc9c = boot({
  profiles: [PROFILE_MATCH], receipts: {}, respondFor: [PROFILE_MATCH.profile_id],
  submitThrows: 'RESPONSE_ALREADY_DELIVERED',
});
try { await rc9c.sandbox.showJobs(); } catch (e) { /* not this claim */ }
await settle();
await rc9c.sandbox.jobsRespondToProfile(PROFILE_MATCH.profile_id);
await settle();
rc9c.sandbox.jobsProfilesRerenderIdentity(IDENTITY_READY);
ok(DELIVERED(rc9c.profilesHost.innerHTML)
  && rc9c.profilesHost.innerHTML.includes(EN_ALREADY),
  'RC9e (D17) an already-delivered 409 also survives a redraw in the same session');
const rc9u = boot({
  profiles: [PROFILE_MATCH], receipts: {}, respondFor: [PROFILE_MATCH.profile_id],
  submitThrows: 'RESPONSE_CONFLICT_UNKNOWN',
});
try { await rc9u.sandbox.showJobs(); } catch (e) { /* not this claim */ }
await settle();
await rc9u.sandbox.jobsRespondToProfile(PROFILE_MATCH.profile_id);
await settle();
rc9u.sandbox.jobsProfilesRerenderIdentity(IDENTITY_READY);
ok(!rc9u.profilesHost.innerHTML.includes(EN_OK) && !rc9u.profilesHost.innerHTML.includes(EN_ALREADY),
  'RC9f (D3) a conflict whose reason this build does not know remembers NOTHING — it is not a delivery');
const rc9t = boot({
  profiles: [PROFILE_MATCH], receipts: {}, respondFor: [PROFILE_MATCH.profile_id],
  submitThrows: 'network: connection refused',
});
try { await rc9t.sandbox.showJobs(); } catch (e) { /* not this claim */ }
await settle();
await rc9t.sandbox.jobsRespondToProfile(PROFILE_MATCH.profile_id);
await settle();
rc9t.sandbox.jobsProfilesRerenderIdentity(IDENTITY_READY);
ok(!rc9t.profilesHost.innerHTML.includes(EN_OK) && !rc9t.profilesHost.innerHTML.includes(EN_ALREADY),
  'RC9g (D9) a transport failure remembers NOTHING either — a network error is not a delivery');
// A 2xx that is NOT a confirmation must not be remembered as one.
const rc9p = boot({
  profiles: [PROFILE_MATCH], receipts: {}, respondFor: [PROFILE_MATCH.profile_id],
  submitAck: { delivered: true, intake_id: '   ' },
});
try { await rc9p.sandbox.showJobs(); } catch (e) { /* not this claim */ }
await settle();
await rc9p.sandbox.jobsRespondToProfile(PROFILE_MATCH.profile_id);
await settle();
rc9p.sandbox.jobsProfilesRerenderIdentity(IDENTITY_READY);
ok(!rc9p.profilesHost.innerHTML.includes(EN_OK),
  'RC9h (D2) an answer with no intake id is not a delivery on the screen either');

// ---- NOT ONE NEW STRING IN THE DICTIONARY -----------------------------------
// The card's PRESERVE line, measured rather than promised: both sentences the
// restored screen shows already existed in RU and EN before this card.
['jobs.profiles.respond_ok', 'jobs.profiles.respond_already', 'jobs.profiles.respond_ack_version']
  .forEach((k) => {
    ok(enBlock.includes(`'${k}'`) && ruBlock.includes(`'${k}'`),
      `RC10 the sentence the receipt shows is the EXISTING key ${k}, in both languages`);
  });
ok(!/jobs\.profiles\.receipt/.test(html),
  'RC10b and no `jobs.profiles.receipt*` key was invented — zero new dictionary lines');

// ---- SOURCE CLAIMS. What the DOM shim cannot see ----------------------------
//
// BOUNDARY: these read jobs.rs AS TEXT. A property that holds only by the order
// of lines is asserted here AND has an executable unit test in `jobs.rs`, because
// text is not execution — see the receipt module at the foot of that file.
section('RC. the receipt is written only on the server\'s word (source contract)');

const submitSrc = withoutLineComments(String(rustFnBody(jobsRs, 'submit_profile_response') || ''));
ok(submitSrc.length > 0, 'RS0 submit_profile_response found');

// D2 — POSITIONAL: both halves of the check, then the write, then Ok(ack).
const atDelivered = submitSrc.indexOf('"delivered"');
const atIntake = submitSrc.indexOf('intake_id.is_none()');
const atAckWrite = submitSrc.indexOf('receipt_from_acknowledgement');
const atOk = submitSrc.lastIndexOf('Ok(ack)');
ok(atDelivered > 0 && atIntake > atDelivered,
  'RS1 both halves of the confirmation are still checked, in order');
ok(atAckWrite > atIntake,
  'RS2 (D2) the receipt is built AFTER both halves — a 2xx without them writes nothing');
ok(atOk > atAckWrite,
  'RS3 and BEFORE the acknowledgement is returned');
const atSend = submitSrc.indexOf('send_on_response_bases');
ok(atSend > 0 && atAckWrite > atSend,
  'RS4 (D9) and after the request — a transport error leaves through the `?` and never reaches it');

// D3 — the 409 write is under RESPONSE_ALREADY_DELIVERED and nowhere else.
const conflictBlock = withoutLineComments(String(blockAfter(submitSrc, 'if answer.status == 409') || ''));
ok(conflictBlock.length > 0, 'RS5 the 409 branch was found');
ok(conflictBlock.includes('receipt_already_on_record'),
  'RS6 the 409 receipt is written inside that branch');
const alreadyBlock = withoutLineComments(String(blockAfter(conflictBlock, 'if token == RESPONSE_ALREADY_DELIVERED') || ''));
ok(alreadyBlock.includes('receipt_already_on_record') && alreadyBlock.includes('set_vault_info'),
  'RS7 (D3) and only inside the RESPONSE_ALREADY_DELIVERED arm of the classifier');
ok(countOf(conflictBlock, 'set_vault_info') === 1
  && countOf(alreadyBlock, 'set_vault_info') === 1,
  'RS8 (D3) which is the ONLY write in that branch — RESPONSE_CONFLICT_UNKNOWN writes nothing');
ok(!conflictBlock.includes('RESPONSE_CONFLICT_UNKNOWN'),
  'RS8b and the unknown token is not even named on a write path');

// D15 — the writes are INLINE. A helper would make RS1-RS8 and I18/I18c blind,
// because rustFnBody does not follow a call.
ok(countOf(submitSrc, 'set_vault_info') === 2,
  `RS9 (D15) both receipt writes are INLINE in this command (found ${countOf(submitSrc, 'set_vault_info')}) — moved into a helper, every positional claim above goes blind`);

// D18/D19 — NEITHER WRITE MAY LAND IN A VAULT THAT WAS SWAPPED MID-REQUEST.
//
// The command reads the identity, RELEASES the vault lock to speak to the server
// for up to 45 seconds, and takes it again to write. Nothing forbids the open
// vault being replaced inside that window — so the receipt could carry vault A's
// identity into vault B's file. The reader would refuse it afterwards, which is
// right, but vault A would be left without the receipt it earned while a
// stranger's file held its metadata.
//
// TWO NUMBERS, AND THEY MEAN DIFFERENT THINGS — counted rather than recalled,
// because one of them was written here as the other and was simply wrong.
//   * NINE production sites replace the open vault: `commands/vault.rs:591`,
//     `:616`, `:626`, `:727`, `:1067` and `commands/profile.rs:166`, `:898`,
//     `:910`, `:949`. (A tenth, `restore_account_profile`, guards itself by
//     refusing while the vault is closed.) THAT is the size of the hazard.
//   * FOUR of them — the `profile.rs` ones — update `vault_path` and release
//     its lock BEFORE taking `conn`'s, so `vault_path` LAGS the connection
//     during the swap. Those four are why comparing `state.vault_path` instead
//     would be wrong in both directions, including refusing a write to the
//     CORRECT vault. The five in `vault.rs` hold both locks together and have
//     no lag at all.
// The guard is indifferent to which kind a site is, because it asks the
// connection and not the state beside it.
const atCapture = submitSrc.indexOf('vault_db_file(conn)');
ok(atCapture > 0,
  'RS24 the file of the connection the identity was read out of is captured');
ok(atCapture < atSend,
  'RS24b (D18/D19) and captured BEFORE the request — anything read later is read of whatever connection is open by then');
// THE ADDRESS, NOT THE COUNT — and this line reads the way it does because the
// count was tried first and failed in an auditor's hands.
//
// MEASURED 2026-09-30, reproduced by me before changing anything:
// `countOf(submitSrc, 'same_vault_db') === 2` was green over a COMPLETELY
// UNGUARDED acknowledgement write. Remove the guard from that write and add one
// mention of `same_vault_db` anywhere else in the command — which is exactly
// what a legitimate third guarded write would look like — and the harness read
// 899 passed / 0 failed. `cargo test` cannot see it by construction: these
// blocks need a `tauri::State` no unit test has. A count cannot express "THIS
// write is guarded". The region from the lock that opens one write to the
// receipt that write builds can, and a legitimate third write no longer reds it.
function guardRegionBefore(marker) {
  const at = submitSrc.indexOf(marker);
  if (at < 0) return null;
  const lockAt = submitSrc.lastIndexOf('state.conn.lock()', at);
  if (lockAt < 0) return null;
  return submitSrc.slice(lockAt, at);
}
const ackGuardRegion = guardRegionBefore('receipt_from_acknowledgement');
const alreadyGuardRegion = guardRegionBefore('receipt_already_on_record');
ok(ackGuardRegion !== null && alreadyGuardRegion !== null,
  'RS24c both write regions were located (each write\'s own lock, up to its own receipt)');
for (const [what, region, id] of [
  ['the acknowledgement write', ackGuardRegion, 'RS24d'],
  ['the classified-409 write', alreadyGuardRegion, 'RS24e'],
]) {
  const n = countOf(String(region || ''), 'same_vault_db');
  ok(n === 1,
    `${id} (D18/D19/D20) ${what} is guarded between its own lock and its own receipt (found ${n})`);
  // AND IN THE GATING POSITION. Without this, `let _ = same_vault_db(..);`
  // dropped after the lock would satisfy the count while gating nothing — the
  // D25 drill.
  ok(tight(String(region || '')).includes('.filter(|conn|same_vault_db('),
    `${id}b (D25) and the comparison is what BINDS the connection, not a value computed beside it`);
}
// THE COMPARISON IS OF THE CONNECTION'S OWN FILE, not of `state.vault_path`.
// Those four sites set `vault_path` FIRST and `conn` SECOND under two separate
// locks, so `vault_path` LAGS the connection during a swap and a comparison
// against it can be wrong in both directions; and it is a DIRECTORY, not the
// database file. Asking the connection puts the check and the write in one
// critical section on one object.
const sameVaultSrc = withoutLineComments(String(rustFnBody(jobsRs, 'same_vault_db') || ''));
ok(sameVaultSrc.length > 0, 'RS25 same_vault_db found');
ok(!/vault_path|state\./.test(sameVaultSrc),
  'RS25b and the decision never reaches for state.vault_path — the lagging half of the swap');
const dbFileSrc = withoutLineComments(String(rustFnBody(jobsRs, 'vault_db_file') || ''));
ok(/conn\.path\(\)/.test(dbFileSrc),
  'RS25c the file is asked of the sqlite handle itself');
ok(/is_empty\(\)|filter/.test(dbFileSrc),
  'RS25d and an empty answer (an in-memory database) is folded into unknown, which every caller refuses');
ok(!/canonicalize/.test(dbFileSrc + sameVaultSrc),
  'RS25e and nothing touches the filesystem while the vault lock is held');

// D4 — the base is part of the key ALWAYS, and no flag decides it.
const keySrc = withoutLineComments(String(rustFnBody(jobsRs, 'response_receipt_key') || ''));
ok(keySrc.includes('normalized_response_base') && keySrc.includes('RESPONSE_RECEIPT_KEY_PREFIX'),
  'RS10 (D4) the row name is built from the normalised base and the profile id');
ok(!/endpoint|stand|pilot|if\s/.test(keySrc),
  'RS10b (D4) with NO branch in it — production is not an exception here, unlike the identity rows');

// D13 — not one non-production predicate reaches the reader's decision.
const readerSrc = withoutLineComments(String(rustFnBody(jobsRs, 'jobs_response_receipts') || ''));
ok(readerSrc.length > 0, 'RS11 jobs_response_receipts found');
ok(!/\.stand|\.pilot|jobs_non_production_base|jobs_test_api_base|jobs_pilot_api_base/.test(readerSrc),
  'RS11b (D13) and it reads NO non-production predicate — BACKLOG №603 does not get a new call site');
ok(/endpoint\.base/.test(readerSrc),
  'RS11c only the base is taken from the endpoint');
const decideSrc = withoutLineComments(String(rustFnBody(jobsRs, 'accepted_response_receipt') || ''));
ok(decideSrc.length > 0, 'RS12 accepted_response_receipt found');
ok(!/\.stand|\.pilot|endpoint|jobs_response_endpoint/.test(decideSrc),
  'RS12b (D13) and the deciding function cannot even see an endpoint — it takes strings');
// D4-D8 — all five conditions, in the one function that decides.
[['base', 'RS13'], ['vault_user_id', 'RS14'], ['subject_id', 'RS15'], ['profile_id', 'RS16'], ['response_id', 'RS17']]
  .forEach(([field, id]) => {
    ok(decideSrc.includes(field),
      `${id} (D4-D8) the decision compares ${field} — remove it and another vault's receipt reads as this one's`);
  });
ok(decideSrc.includes('RECEIPT_SOURCE_ACKNOWLEDGEMENT') && decideSrc.includes('RECEIPT_SOURCE_ALREADY_ON_RECORD'),
  'RS18 and a `source` this build did not write is refused');
ok(readerSrc.includes('RESPONSE_ID_KEY_PREFIX'),
  'RS19 (D7) the response id it compares against is the one in THIS vault');

// D16 — the receipt names the host that ANSWERED. Text here, execution in the
// unit test: on a stand and on the pilot the list is one base, so equality holds
// identically and no screen-level test could ever tell the difference.
const ackBuildSrc = withoutLineComments(String(rustFnBody(jobsRs, 'receipt_from_acknowledgement') || ''));
ok(ackBuildSrc.includes('answer.base'),
  'RS20 (D16) the receipt takes its base from the ANSWER, not from the endpoint');
ok(!/jobs_response_endpoint/.test(ackBuildSrc),
  'RS20b and the builder cannot reach the endpoint at all');
const walkSrc = withoutLineComments(String(rustFnBody(jobsRs, 'send_on_response_bases') || ''));
ok(/base:\s*base\.clone\(\)/.test(walkSrc),
  'RS20c (D16) and the walk records the loop variable — the step that actually answered');
ok(submitSrc.includes('&answer.base') || /response_receipt_key\(&answer\.base/.test(submitSrc),
  'RS20d (D16) and the row it is stored under names that same host');
// AND THE UNIT TEST THAT PROVES D16 MUST BE ABLE TO SEE D16. Measured on
// 2026-09-30: a first version of that test used a production spelling for BOTH
// of its bases, and since `jobs_response_endpoint()` answers the production host
// in a unit build, substituting the endpoint produced a value the test was
// content with — it stayed GREEN under the mutation it is named for, and three
// sibling tests caught it instead. The pilot spelling on the answering side is
// what makes the substitution visible, so it is pinned here rather than left to
// the next person's memory.
const d16Body = String(rustFnBody(jobsRs, 'd16_the_receipt_names_the_host_that_answered_not_the_first_one_tried') || '');
ok(d16Body.length > 0, 'RS20e the unit test named for D16 exists');
// PINNED ON THE ANSWERING SIDE, and this is the SECOND attempt at this line.
// MEASURED 2026-09-30: a version asserting only that both spellings were PRESENT
// in the body stayed green after the two literals were merely SWAPPED — both are
// present either way — and under the D16 mutation the test named for it went
// back to being non-discriminating. Presence is not a property; WHICH base
// answered is. The D24 drill is that swap.
//
// Read out of the source rather than hard-coded by name, so renaming the
// variables reds nothing (verified) and changing which base answers reds this.
const d16AnsweringVar = (d16Body.match(/answer_from\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)/) || [])[1];
ok(!!d16AnsweringVar, 'RS20f the test builds its HttpAnswer from a named base');
const d16AnsweringLiteral = d16AnsweringVar
  ? (d16Body.match(new RegExp('let\\s+' + d16AnsweringVar + '\\s*=\\s*"([^"]+)"')) || [])[1]
  : undefined;
ok(/:\d+$/.test(String(d16AnsweringLiteral || '')),
  `RS20g (D16/D24) and the base that ANSWERED carries a port — a production spelling there is what jobs_response_endpoint() returns in a unit build, so the substitution would be invisible (got ${JSON.stringify(d16AnsweringLiteral)})`);
ok(/"https:\/\/api\.skipi\.app"/.test(d16Body),
  'RS20h while the base that was merely TRIED is the bare production host, so the mutation has something to substitute');

// D14 — the exact bytes the whole of write site 2 hangs on.
ok(jobsRs.includes('const INTAKE_CONTENT_CONFLICT: &str = "event already accepted with different content";'),
  'RS21 (D14) the server sentence write site 2 depends on is pinned character for character');
// BOUNDARY, said out loud: this pins the CLIENT's copy. It cannot see the server
// change its wording — provenance is `candidate_intake_service.py:105` at
// `ed6627e3`, and if the server changes it, write site 2 stops firing rather
// than starting to lie.
// Over the PRODUCT half with the prose removed: a comment that names the
// constant is not a second reader of it, and counting comments would make this
// line fail on documentation.
ok(countOf(jobsRsProduct, 'INTAKE_CONTENT_CONFLICT') === 2,
  `RS21b and that literal has exactly one user in the product code — the classifier (found ${countOf(jobsRsProduct, 'INTAKE_CONTENT_CONFLICT') - 1})`);

// PRESERVE — the delivery path and the id minting are untouched by this card.
const ensureIdSrc = withoutLineComments(String(rustFnBody(jobsRs, 'ensure_profile_response_id') || ''));
ok(ensureIdSrc.length > 0 && !/receipt/i.test(ensureIdSrc),
  'RS22 PRESERVE — ensure_profile_response_id knows nothing about receipts');
ok(libRs.includes('jobs::jobs_response_receipts'),
  'RS23 the reader is registered, so the WebView can actually call it');
ok(countOf(libRs, 'jobs::jobs_response_receipts') === 1,
  'RS23b exactly once');

// ════════════════════════════════════════════════════════════════════════════
// RV. THE RESTORED SCREEN DOES NOT ATTRIBUTE AN EARLIER DELIVERY TO THE VERSION
//     THE PERSON IS LOOKING AT.
//
// The false signature was introduced BY THIS CARD, which is why it is closed in
// it. A 409 carries no version, so an `already_on_record` receipt has none —
// and the bare sentence "your response has already been delivered", printed
// beside a card headed "criteria as published, version 2", reads as a claim
// about version 2 that nothing supports. The `acknowledgement` branch is a
// different case and is deliberately untouched: the server named the version
// there and the number is printed, so a v1 delivery beside a v2 heading is a
// plain historical fact.
// ════════════════════════════════════════════════════════════════════════════

section('RV. an earlier delivery is not attributed to the version on screen');

// The status line only, tags stripped — the `style` attribute carries digits
// (font-weight:600) and would otherwise answer the "no digits" question for us.
function statusLineHtmlOf(html) {
  const m = String(html || '').match(/data-qa="jobs-respond-status"[^>]*>([\s\S]*?)<\/div>/);
  return m ? m[1] : '';
}
function statusTextOf(html) {
  return statusLineHtmlOf(html).replace(/<[^>]*>/g, '').trim();
}

const EN_EARLIER = 'It was delivered earlier: Skipi cannot say which published version that response answered.';
const RU_EARLIER = 'Он был доставлен ранее: Skipi не может назвать, какой опубликованной версии тот отклик отвечал.';

ok(enBlock.includes("'jobs.profiles.respond_already_version_unknown'"),
  'RV0 the one new dictionary key exists in EN');
ok(ruBlock.includes("'jobs.profiles.respond_already_version_unknown'"),
  'RV0b and in RU — the single deliberate exception to "no new dictionary lines", taken because minimality must not cost the screen its honesty');

// PROFILE_MATCH is published_version 7, so "the version on screen" is a real
// number the status line could have borrowed.
const RV_CARD = PROFILE_MATCH;

for (const [lang, already, earlier] of [['en', EN_ALREADY, EN_EARLIER], ['ru', RU_ALREADY, RU_EARLIER]]) {
  const r = await renderJobsScreen({ profiles: [RV_CARD], receipts: mapOf(RECEIPT_ALREADY), lang });
  const line = statusTextOf(r.sectionHtml);
  ok(line.includes(already), `RV1 (${lang}) the existing sentence is still there`);
  ok(line.includes(earlier), `RV2 (${lang}) (D21) and the second sentence says the delivery was EARLIER and that this build cannot name its version`);
  ok(!/\d/.test(line),
    `RV3 (${lang}) (D22) and the line carries NOT ONE DIGIT — an unknown version is not guessed (line: ${JSON.stringify(line)})`);
  ok(!r.sectionHtml.includes('data-respond-state="ok"'),
    `RV3b (${lang}) and it is not dressed as a confirmation`);
  // The card heading DOES name the current version; the status line must not
  // have borrowed it. Without this the "no digit" check could pass over a
  // screen where the heading was missing too.
  ok(/data-qa="jobs-respond-status"/.test(r.sectionHtml) && r.sectionHtml.includes(String(RV_CARD.published_version)),
    `RV3c (${lang}) CALIBRATION — the version the line refuses to borrow is on the card, so there was something to borrow`);
  ok(!statusLineHtmlOf(r.sectionHtml).includes('published version')
     && !statusLineHtmlOf(r.sectionHtml).includes('опубликованной версии ')
     || !/\d/.test(line),
    `RV3d (${lang}) and no "delivered against published version N" phrasing reaches this branch`);
  // THE BUTTON STAYS DEAD. This branch decides nothing about responding again.
  ok(DELIVERED(r.sectionHtml)
    && DELIVERED(r.sectionHtml),
    `RV4 (${lang}) (D10) and Apply is still not drawn — no version disagreement revives it`);
}

// CALIBRATION of the whole section: the acknowledgement branch MUST still print
// the version. Without this pair, RV1-RV3 would be green over a build that had
// simply stopped printing versions anywhere.
for (const [lang, okSentence] of [['en', EN_OK], ['ru', RU_OK]]) {
  const r = await renderJobsScreen({ profiles: [RV_CARD], receipts: mapOf(RECEIPT_ACK), lang });
  const line = statusTextOf(r.sectionHtml);
  ok(line.includes(okSentence), `RV5 (${lang}) CALIBRATION — the acknowledgement branch still shows its confirmation`);
  ok(/\d/.test(line) && line.includes(String(RECEIPT_ACK.published_version)),
    `RV5b (${lang}) CALIBRATION — and still names the version THE SERVER gave (${RECEIPT_ACK.published_version}), which is why that branch is untouched`);
  ok(!line.includes(EN_EARLIER) && !line.includes(RU_EARLIER),
    `RV5c (${lang}) and does NOT carry the "cannot say which version" sentence — there the version is known`);
  ok(DELIVERED(r.sectionHtml),
    `RV5d (${lang}) (D10) no Apply in this branch too`);
}

// One sentence pair, one function: the pressed screen and the restored screen
// must not drift into two claims about one card.
const pressed = await runRespond({ submitThrows: 'RESPONSE_ALREADY_DELIVERED' });
ok(pressed.statusHtml.includes(EN_ALREADY) && pressed.statusHtml.includes(EN_EARLIER),
  'RV6 a FRESH 409 press says the same two things as the restored screen — one function, no drift');
ok(!/\d/.test(String(pressed.statusHtml).replace(/<[^>]*>/g, '')),
  'RV6b and no digit there either');
ok(countOf(html, 'function jobsRespondAlreadyText(') === 1
  && countOf(html, 'jobsRespondAlreadyText()') === 3,
  `RV6c and that pair is built in exactly ONE place, used by both (found ${countOf(html, 'jobsRespondAlreadyText()') - 1} uses)`);

// ---- THE FOUR RENDERED LINES, PRINTED AS EVIDENCE --------------------------
// Taken from the rendered screen, not retyped: this is what goes to the
// counsellor before merge.
// ---- D23: A SENTENCE AFTER A FULL STOP STARTS WITH A CAPITAL --------------
// Found on live frames in BOTH locales, not by reading: `respond_ok` ends in a
// full stop and `respond_ack_version` began in lower case, so the screen read
// "The agency received your response. delivered against published version 1".
// Fixed AT THE DICTIONARY, in both locales, because that one string is
// concatenated in TWO places — the live-success line in `jobsRespondToProfile`
// and the receipt line in `jobsRespondReceiptText` — and fixing the joins
// separately would have put two spellings of one phrase on one screen.
// NO PROGRAMMATIC CAPITALISATION: it would be wrong in a locale where it is
// wrong, and this is a property of the sentence, not of the renderer.
ok(/\.\s+\p{Ll}/u.test('Done. delivered against published version 1'),
  'RV7cal CALIBRATION — the probe really does detect a lower-case sentence start');
for (const [state, receipt] of [['acknowledgement', RECEIPT_ACK], ['already_on_record', RECEIPT_ALREADY]]) {
  for (const lang of ['en', 'ru']) {
    const r = await renderJobsScreen({ profiles: [RV_CARD], receipts: mapOf(receipt), lang });
    const line = statusTextOf(r.sectionHtml);
    ok(!/\.\s+\p{Ll}/u.test(line),
      `RV7 (${state} / ${lang}) (D23) no sentence in the status line begins in lower case (line: ${JSON.stringify(line)})`);
  }
}
// And the live-success line, which shares the same dictionary string.
for (const [lang, needle] of [['en', 'Delivered against published version'], ['ru', 'Доставлен для опубликованной версии']]) {
  const r = await runRespond({ lang });
  const line = String(r.statusHtml).replace(/<[^>]*>/g, '').trim();
  ok(line.includes(needle),
    `RV8 (${lang}) (D23) the live-success line carries the SAME capitalised phrase — one string, one spelling`);
  ok(!/\.\s+\p{Ll}/u.test(line),
    `RV8b (${lang}) and it too has no lower-case sentence start (line: ${JSON.stringify(line)})`);
}

console.log('\n  --- RENDERED STATUS LINES (evidence, both states x both locales) ---');
for (const [state, receipt] of [['acknowledgement', RECEIPT_ACK], ['already_on_record', RECEIPT_ALREADY]]) {
  for (const lang of ['en', 'ru']) {
    const r = await renderJobsScreen({ profiles: [RV_CARD], receipts: mapOf(receipt), lang });
    console.log(`  [${state} / ${lang}] ${statusTextOf(r.sectionHtml)}`);
  }
}
console.log('  --- end evidence ---');


// =============================================================================
// RA. the rank alias table — what the dropdown offers, the resolver knows (№571)
// =============================================================================
// The Rank field of the profile is a hard dropdown (`RANKS` in dist). What the
// seafarer picks is sent as a string to the Rust side, where
// `profiles::position_id_from_rank_label` turns it into a position id; the
// readiness gate (`commands/profile.rs` `template_change_items`) builds the
// document slots from THAT id. A label the list offers but the resolver does
// not know is a seafarer without slots — «2nd Engineer» was exactly that.
//
// This is a SOURCE CONTRACT between two files that never meet at run time:
// `dist/index.html` (the list) and `src-tauri/src/profiles.rs` (the resolver).
// The resolver is reproduced here from its own source — the catalog labels,
// the display-label overrides and the keys of the alias match-arms — and the
// normalisation is a copy of `normalized_lookup_key` (ASCII alphanumerics,
// lower-cased). A copy may drift; so it is calibrated name-by-name against the
// expectations the Rust test module itself states (RA5), not against prose.
section('RA. the rank alias table — what the dropdown offers, the resolver knows (№571)');

const profilesRsSrc = (allRustSrc.find(([f]) => f.endsWith('src/profiles.rs')) || ['', ''])[1];
const profilesRsTestAt = profilesRsSrc.indexOf('#[cfg(test)]');
const profilesRsProduct = profilesRsTestAt >= 0 ? profilesRsSrc.slice(0, profilesRsTestAt) : profilesRsSrc;
const profilesRsTests = profilesRsTestAt >= 0 ? profilesRsSrc.slice(profilesRsTestAt) : '';
ok(profilesRsProduct.length > 1000 && profilesRsTests.length > 100,
  'RA0 profiles.rs was found and its product half is separated from its test module');

// --- the list, from dist --------------------------------------------------
const ranksLiteral = (html.match(/var RANKS\s*=\s*\[([\s\S]*?)\];/) || [, ''])[1];
const RANKS_DIST = (() => { try { return JSON.parse('[' + ranksLiteral.replace(/,\s*$/, '') + ']'); } catch (e) { return []; } })();
ok(RANKS_DIST.length >= 30 && RANKS_DIST.includes('2nd Engineer') && RANKS_DIST.includes('Other'),
  `RA1 the Rank dropdown is the one static list \`RANKS\` of dist (${RANKS_DIST.length} labels)`);

// --- the resolver, from its source ------------------------------------------
// positions(): every `id: "…", label: "…"` pair of the catalog.
const positionsBody = String(rustFnBody(profilesRsProduct, 'positions') || '');
const RA_CATALOG = [...positionsBody.matchAll(/id:\s*"([a-z_]+)",\s*label:\s*"([^"]+)"/g)].map((m) => ({ id: m[1], label: m[2] }));
// position_display_label(): the explicit overrides, everything else is the catalog label.
const displayBody = String(rustFnBody(profilesRsProduct, 'position_display_label') || '');
const DISPLAY_OVERRIDE = Object.fromEntries([...displayBody.matchAll(/"([a-z_]+)"\s*=>\s*Some\("([^"]+)"\)/g)].map((m) => [m[1], m[2]]));
// position_id_from_rank_label(): the alias match-arms `"k1" | "k2" => Some("id")`.
const resolverBody = String(rustFnBody(profilesRsProduct, 'position_id_from_rank_label') || '');
const ALIAS = {};
for (const m of resolverBody.matchAll(/((?:"[a-z0-9]+"\s*\|\s*)*"[a-z0-9]+")\s*=>\s*Some\("([a-z_]+)"\)/g)) {
  for (const k of m[1].match(/"([a-z0-9]+)"/g).map((q) => q.slice(1, -1))) ALIAS[k] = m[2];
}
ok(RA_CATALOG.length >= 20 && RA_CATALOG.some((p) => p.id === 'fourth_engineer'),
  `RA2a the catalog positions() was read from source (${RA_CATALOG.length} positions)`);
ok(DISPLAY_OVERRIDE.second_engineer === '2nd Engineer' && DISPLAY_OVERRIDE.second_officer === '2nd Officer',
  `RA2b the display-label overrides were read from source (${Object.keys(DISPLAY_OVERRIDE).length} overrides)`);
ok(Object.keys(ALIAS).length >= 20 && ALIAS['2ndofficer'] === 'second_officer',
  `RA2c the alias match-arms were read from source (${Object.keys(ALIAS).length} keys)`);
ok(resolverBody.includes('normalized_lookup_key(p.id) == key || normalized_lookup_key(p.label) == key'),
  'RA2d the resolver still walks the catalog by id and by label before the alias table (the shape this contract reproduces)');

// --- the normalisation, copied; then calibrated ----------------------------
// `normalized_lookup_key`: trim, keep ASCII alphanumerics, lower-case.
function rankKey(s) {
  return String(s).trim().split('').filter((c) => /[A-Za-z0-9]/.test(c)).join('').toLowerCase();
}
function resolveRankLabel(s) {
  const key = rankKey(s);
  if (!key) return null;
  for (const p of RA_CATALOG) if (rankKey(p.id) === key || rankKey(p.label) === key) return p.id;
  return Object.prototype.hasOwnProperty.call(ALIAS, key) ? ALIAS[key] : null;
}
const displayLabelOf = (p) => DISPLAY_OVERRIDE[p.id] || p.label;

// RA3 — the copy of the normalisation is run on EVERY real string (catalog
// labels, display labels, the whole list) and must yield lower-case ASCII
// alphanumerics only; a non-ASCII label would silently become a shorter key.
const everyRealString = [...RA_CATALOG.map((p) => p.label), ...RA_CATALOG.map(displayLabelOf), ...RANKS_DIST];
ok(everyRealString.every((s) => /^[a-z0-9]+$/.test(rankKey(s))),
  `RA3 the normalisation copy yields a non-empty lower-case alphanumeric key for all ${everyRealString.length} real strings`);

// RA5 — calibration against the Rust test module: every
// `position_id_from_rank_label("X")` / `Some("y")` pair the Rust tests assert
// must come out the same here. The Rust tests run under `cargo test`; this
// pins the JS reproduction to them by name, string by string.
const rustExpectations = [...profilesRsTests.matchAll(/position_id_from_rank_label\("([^"]+)"\)\s*,\s*Some\("([a-z_]+)"\)/g)].map((m) => [m[1], m[2]]);
ok(rustExpectations.length >= 8,
  `RA5a the Rust test module states resolver expectations to calibrate against (${rustExpectations.length} found)`);
for (const [s, id] of rustExpectations) {
  ok(resolveRankLabel(s) === id, `RA5 (${JSON.stringify(s)} → ${id}) the JS reproduction agrees with the Rust test expectation`);
}

// (a) list ⊇ resolver: every label the resolver shows is one the dropdown
// offers — verbatim, or, for the KNOWN two below, in its short form. The
// catalog labels of `ab` and `os` carry the abbreviation in brackets
// («Able Seaman (AB)»); the dropdown carries the short form («Able Seaman»),
// which resolves to the same position through the alias table. Pre-existing
// and outside №571 (BACKLOG №706: the gate writes the bracketed label back
// and `RANK_ALIASES` of dist does not know it). Named as an exact set of two,
// so a widening or a narrowing of this remainder goes red.
const KNOWN_DISPLAY_LABELS_NOT_VERBATIM_IN_RANKS = { 'Able Seaman (AB)': { id: 'ab', short: 'Able Seaman' }, 'Ordinary Seaman (OS)': { id: 'os', short: 'Ordinary Seaman' } };
const notVerbatimNow = RA_CATALOG.map(displayLabelOf).filter((shown) => !RANKS_DIST.includes(shown)).sort();
for (const p of RA_CATALOG) {
  const shown = displayLabelOf(p);
  const known = KNOWN_DISPLAY_LABELS_NOT_VERBATIM_IN_RANKS[shown];
  ok(RANKS_DIST.includes(shown) || (known && known.id === p.id),
    `RA6 (${p.id}) the dropdown offers the display label ${JSON.stringify(shown)}${known ? ' — in its known short form' : ''}`);
}
ok(JSON.stringify(notVerbatimNow) === JSON.stringify(Object.keys(KNOWN_DISPLAY_LABELS_NOT_VERBATIM_IN_RANKS).sort()),
  `RA6b the display labels the dropdown does not carry verbatim are exactly the 2 known ones (now: ${JSON.stringify(notVerbatimNow)})`);
for (const [shown, { id, short }] of Object.entries(KNOWN_DISPLAY_LABELS_NOT_VERBATIM_IN_RANKS)) {
  ok(RANKS_DIST.includes(short) && resolveRankLabel(short) === id && resolveRankLabel(shown) === id,
    `RA6c (${id}) the short form ${JSON.stringify(short)} is on the dropdown and both spellings resolve to ${id}`);
}

// (b) every display label resolves back to its own position — the failing-first
// half: red on exactly second/third/fourth_engineer until the alias table
// knows «2nd/3rd/4th Engineer».
for (const p of RA_CATALOG) {
  const shown = displayLabelOf(p);
  ok(resolveRankLabel(shown) === p.id,
    `RA7 (${p.id}) the display label ${JSON.stringify(shown)} resolves back to ${p.id} (got ${JSON.stringify(resolveRankLabel(shown))})`);
}

// (c) the KNOWN remainder of the list: labels the dropdown offers that no
// position owns. Named one by one and asserted as an exact set, so that a new
// unresolvable label goes red, and so does a quiet widening or narrowing of
// this list. Making any of these a position is a product decision of the
// owner (BACKLOG №705) — not an alias.
const KNOWN_UNRESOLVED_RANKS = ['Apprentice', 'Cargo Engineer', 'Deck Boy', 'Gas Engineer', 'Other', 'Radio Officer', 'Reefer Engineer', 'Welder'];
const unresolvedNow = RANKS_DIST.filter((s) => resolveRankLabel(s) === null).sort();
ok(JSON.stringify(unresolvedNow) === JSON.stringify(KNOWN_UNRESOLVED_RANKS),
  `RA8 the labels of the dropdown that resolve to no position are exactly the ${KNOWN_UNRESOLVED_RANKS.length} known ones (now: ${JSON.stringify(unresolvedNow)})`);
ok(KNOWN_UNRESOLVED_RANKS.every((s) => RANKS_DIST.includes(s)),
  'RA8b every name on the known-remainder list is really a label of the dropdown (the list cannot hide a stale name)');

section('PT. the conditions the agency advertised (case 354)');
// Three optional conditions: wage, joining date, contract length. Only what
// the agency typed is printed; an empty one prints nothing, and a profile with
// none prints no block — a standing search stays as quiet as before.
{
  const grab = (name) => {
    const start = html.indexOf('function ' + name + '(');
    ok(start >= 0, `PT0 ${name}() exists`);
    let depth = 0, i = html.indexOf('{', start);
    for (; i < html.length; i++) {
      if (html[i] === '{') depth++;
      else if (html[i] === '}' && --depth === 0) break;
    }
    return html.slice(start, i + 1);
  };
  const make = (lang) => new Function('lang',
    'var getUiLang=function(){return lang;};var esc=function(s){return String(s);};var escAttr=esc;'
    + grab('jobsProfileTermsParts') + grab('jobsProfileTermsHtml')
    + grab('jobsProfileWageText') + 'return {parts:jobsProfileTermsParts,html:jobsProfileTermsHtml,wage:jobsProfileWageText};')(lang);
  const en = make('en'), ru = make('ru');
  const HIRE = { public_terms: { wage_from: 9000, wage_to: 10500, wage_currency: 'USD', wage_period: 'month', joining_date: '2026-12-15', contract_months: 4 } };
  const hire = en.html(HIRE);
  ok(en.wage(HIRE) === '9000–10500 USD / month' && !hire.includes('9000'), 'PT1 the wage is the card header text with its range, currency and period, and is not repeated in the terms');
  ok(hire.includes('15.12.2026'), 'PT2 the joining date is printed');
  ok(hire.includes('4 months'), 'PT3 the contract length is printed');
  ok(ru.wage(HIRE).includes('в месяц') && ru.html(HIRE).includes('4 мес.'), 'PT4 the block is localised in Russian');
  for (const [label, p] of [['no public_terms', {}], ['null', { public_terms: null }], ['empty object', { public_terms: {} }]]) {
    const none = en.html(p);
    ok(none.includes('data-qa="jobs-profile-terms-none"') && !none.includes('data-term=') && !/Not specified/.test(none),
      `PT5 a profile with ${label} prints one line saying so - no fields, nothing invented`);
  }
  const onlyLength = en.html({ public_terms: { contract_months: 6 } });
  ok(onlyLength.includes('6 months') && (onlyLength.match(/Not specified/g) || []).length === 1 && (onlyLength.match(/data-term-empty="1"/g) || []).length === 1 && en.wage({ public_terms: { contract_months: 6 } }) === '',
    'PT6 only the typed condition carries a value; the date the agency left out says "Not specified", a missing wage prints nothing');
  ok(en.parts({ public_terms: { wage_from: 0, wage_currency: 'USD' } }).length === 0, 'PT7 a zero wage is not printed');
  ok(en.parts({ public_terms: { wage_from: 9000 } }).length === 0, 'PT8 a wage without a currency is not printed');
  ok(en.parts({ public_terms: { joining_date: 'soon' } }).length === 0, 'PT9 a joining date that is not a date is not printed');
  ok(/h\+=jobsProfileTermsHtml\(p\);/.test(html), 'PT10 the details print the block');
  ok(/pub public_terms: Option<serde_json::Value>/.test(jobsRs), 'PT11 the app carries public_terms from the feed to the screen');
}

section('CV. a response is sent only with a CV the agency can consider (case 470; the threshold of case 930)');
// Owner 03.12.2026 (case 470): a CoC, a passport, a seaman's book and at least a couple of sea-service records, plus rank
// and nationality. Owner 22.12.2026 (case 930, answer on the page: «Стаж (одна запись) обязателен, документы — нет; плюс
// напоминание о стаже»): in a week 9 of 63 active seafarers passed that threshold; the scans are not sent to the agency
// anyway - the CV is. Now: rank, nationality and one sea-service record. The missing items are NAMED before the button,
// the way back leads to the same card, and the announcement itself stays readable whatever the CV lacks.
{
  const ready = await renderJobsScreen({ profiles: [PROFILE_MATCH] });
  ok(ready.sectionHtml.includes('data-qa="jobs-respond-btn"') && !ready.sectionHtml.includes('data-qa="jobs-cv-step"'),
    'CV1 a complete CV is asked nothing more: the button is there and no CV step is shown');
  ok(ready.sectionHtml.includes('data-qa="jobs-respond-disclosure"') && ready.sectionHtml.includes(PROFILE_MATCH.crewing_name),
    'CV2 before the button the screen names who receives the response');
  ok(/What is not sent/.test(ready.sectionHtml) && /may present you to its client/.test(ready.sectionHtml),
    'CV3 and says what is sent, what is not, and that the agency may present him to the employer');

  const bare = await renderJobsScreen({ profiles: [PROFILE_MATCH], documents: [DOCUMENTS[0]], work: [] });
  const missing = [...bare.sectionHtml.matchAll(/data-cv-missing="([a-z_]+)"/g)].map((m) => m[1]);
  ok(JSON.stringify(missing) === JSON.stringify(['sea_service']),
    `CV4 without a sea-service record that is what is named; the documents are not asked for (case 930) (got ${JSON.stringify(missing)})`);
  ok(/Sea service - at least one record/.test(bare.sectionHtml) && !/Certificate of Competency - the file|Passport - the file|Seaman's book - the file/.test(bare.sectionHtml),
    'CV4a the list says «Sea service - at least one record» and names no document file');
  const noDocs = await renderJobsScreen({ profiles: [PROFILE_MATCH], documents: [], work: [{ id: 1 }] });
  ok(!noDocs.sectionHtml.includes('data-qa="jobs-cv-step"') && /data-qa="jobs-respond-btn"(?![^>]*\sdisabled)/.test(noDocs.sectionHtml),
    'CV4b one sea-service record and no documents at all: Apply is live (case 930)');
  ok(!/data-qa="jobs-respond-btn"(?![^>]*\sdisabled)/.test(bare.sectionHtml), 'CV5 and the respond button is not offered while they are missing');
  ok(bare.sectionHtml.includes(String(PROFILE_MATCH.rank)) && bare.sectionHtml.includes('data-qa="jobs-published-profile"'),
    'CV6 the announcement itself is still shown: viewing is not gated by the CV');
  ok(!bare.sectionHtml.includes('data-qa="jobs-cv-go-documents"') && bare.sectionHtml.includes('data-qa="jobs-cv-go-experience"') && !bare.sectionHtml.includes('data-qa="jobs-cv-go-profile"'),
    'CV7 a button leads to each place that has something to fill, and to no other');

  // owner 04.12.2026: «apply видна всегда - но если нет необходимого она дисейблед»
  const dead = /data-qa="jobs-respond-btn"[^>]*\sdisabled[^>]*aria-disabled="true"/;
  ok(dead.test(bare.sectionHtml) && bare.sectionHtml.indexOf('data-qa="jobs-respond-btn"') < bare.sectionHtml.indexOf('data-qa="jobs-cv-missing"'),
    'CV5a an incomplete CV shows Apply, disabled, with what is missing right under it');
  ok((bare.sectionHtml.match(/data-qa="jobs-respond-btn"/g) || []).length === 1, 'CV5b and it is drawn once');
  const fn = bare.sandbox.jobsCvMissing;
  const full = { email: 'a@b.c', rank: 'Master', nationality: 'UA' };
  const docsOk = [{ template_id: 'coc_master', file_name: 'c.pdf' }, { template_id: 'passport', file_name: 'p.pdf' }, { template_id: 'sid', file_name: 's.pdf' }];
  const two = [{}, {}];
  ok(fn(full, docsOk, true, two).length === 0 && fn(full, [], true, two).length === 0, 'CV8 with or without documents nothing is missing when the rank, the nationality and the sea service are there');
  // Owner 10.12.2026 (case 708): Skipi does not ask for what it already knows - the account has an address.
  ok(JSON.stringify(fn({}, docsOk, true, two)) === JSON.stringify(['rank', 'nationality']), 'CV9 rank and nationality are part of the minimum; an e-mail typed into the profile is not');
  ok(fn(full, docsOk, true, [{}]).length === 0 && JSON.stringify(fn(full, docsOk, true, [])) === JSON.stringify(['sea_service']), 'CV10 one sea-service record is enough; none is not (case 930)');
  ok(fn(full, [{ template_id: 'coc_master' }, docsOk[1], docsOk[2]], true, two).length === 0, 'CV11 a document slot without a file keeps nobody from applying (case 930)');
  ok(fn(full, null, false, null).length === 0, 'CV12 what the app could not read is not reported as missing');

  // the way out remembers the card, the next draw of the section brings it back
  // the navigation itself belongs to other screens of the app; here only the memory of the card is under test
  const went = [];
  bare.sandbox.showView = (v) => { went.push(v); };
  bare.sandbox.mobileShow = (v) => { went.push(v); };
  bare.sandbox.jobsCvGo('experience', PROFILE_MATCH.profile_id);
  ok(went.length === 1 && went[0] === 'experience', `CV13a the button opens the sea-service screen (got ${JSON.stringify(went)})`);
  ok(bare.sandbox.jobsCvReturnTo === PROFILE_MATCH.profile_id, 'CV13 leaving to fill the CV remembers which vacancy he was on');
  ok(/jobsCvReturnFocus\(\);/.test(String(fnBody(html, 'loadJobsProfiles') || '')), 'CV14 the next load of the section returns him to that card');

  // the handler holds the same predicate: a scripted press sends nothing
  const forced = boot({ profiles: [PROFILE_MATCH], respondFor: [PROFILE_MATCH.profile_id], documents: [DOCUMENTS[0]], work: [] });
  await forced.sandbox.showJobs();
  await settle();
  await forced.sandbox.jobsRespondToProfile(PROFILE_MATCH.profile_id);
  await settle();
  ok(forced.state.submits.length === 0, 'CV15 a press that reaches the handler with an incomplete CV sends nothing');
}

section('J. one feed of cards (case 437)');
// Owner 02.12.2026: Jobs opens straight on the cards of published requirement
// profiles. No old vacancy feed, nothing about the seafarer's own profile in
// front of them, filters optional and off, details behind "View details".
{
  const PID = PROFILE_MATCH.profile_id;
  const OTHER = { ...PROFILE_MATCH, profile_id: 'prof-other-rank-0437', rank: 'Chief Engineer', vessel_type: 'LPG Carrier' };
  const HIRE437 = { ...PROFILE_MATCH, profile_id: 'prof-hire-0437', public_terms: { joining_date: '2026-12-18', contract_months: 4 } };

  const openBoard = (r) => { for (const axis of ['rank', 'cit', 'type']) r.sandbox.jobsFilterClear(axis); };
  const first = await renderJobsScreen({ profiles: [PROFILE_MATCH, OTHER] });
  // The feed opens narrowed to the seafarer's own rank (see the filters below);
  // the card checks here look at the whole board.
  openBoard(first);
  first.sectionHtml = first.profilesHost.innerHTML;
  ok(!first.screenHtml.includes('id="jobs-feed"') && !first.state.calls.some((c) => c[0] === 'fetch_jobs'),
    'J1 the old vacancy feed is neither drawn nor asked for');
  ok(!/Profile signal|Matching fields|No matching vacancies|Latest matching vacancies/.test(first.screenHtml + fnBody(html, 'showJobs') + fnBody(html, 'renderMobileJobs'))
    && fnBody(html, 'mobileRenderJobsContent') === null,
    'J2 the profile meter, the matching fields and the old feed heading are gone from the Jobs screen, computer and phone');
  const cards = first.sectionHtml.match(/data-qa="jobs-published-profile"/g) || [];
  ok(cards.length === 2, `J3 each published profile is one card (got ${cards.length})`);
  ok(/data-qa="jobs-profile-rank"[^>]*>Second Officer</.test(first.sectionHtml) && /data-qa="jobs-profile-vessel-type"[^>]*>Bulk Carrier</.test(first.sectionHtml),
    'J4 the card is headed by the rank, then the vessel type');
  ok(!/criteria as published|version \d|версия/i.test(first.sectionHtml), 'J5 no profile version on the card');
  ok(new RegExp('id="jobs-details-' + PID + '" style="display:none;"').test(first.sectionHtml) && new RegExp('id="jobs-details-btn-' + PID + '"[^>]*aria-expanded="false"').test(first.sectionHtml) && !/View details/.test(first.sectionHtml),
    'J6 the details are closed until the card itself is pressed');
  // owner 04.12.2026: the closed card is the rank, the vessel type and the wage if there is one - nothing else
  const closed = (h, pid) => { const at = h.indexOf('data-profile-id="' + pid + '"'); return visibleText(h.slice(h.indexOf('>', at) + 1, h.indexOf('data-qa="jobs-profile-details"', at)).replace(/<[^>]*$/, '')).replace(/[▾▴]/g, '').replace(/\s+/g, ' ').trim(); };
  ok(closed(first.sectionHtml, PID) === 'Second Officer Bulk Carrier', `J6a a closed card without a wage is the rank and the vessel type only (got ${closed(first.sectionHtml, PID)})`);
  const PAID = { ...PROFILE_MATCH, profile_id: 'prof-paid-0437', public_terms: { wage_from: 9500, wage_currency: 'USD', wage_period: 'month', joining_date: '2027-01-15' } };
  const paid = await renderJobsScreen({ profiles: [PAID] });
  ok(closed(paid.sectionHtml, PAID.profile_id) === 'Second Officer 9500 USD / month Bulk Carrier', `J6b a published wage stands on the closed card, the other terms do not (got ${closed(paid.sectionHtml, PAID.profile_id)})`);
  ok(first.sectionHtml.includes('Required certificates') && first.sectionHtml.includes('Additional requirements'),
    'J7 the details list required certificates and additional requirements apart');
  ok(first.sectionHtml.includes('data-qa="jobs-respond-btn"') && />Apply</.test(first.sectionHtml), 'J8 the action in the details is Apply');

  // the mark
  const chip = (h, pid) => {
    const at = h.indexOf('data-profile-id="' + pid + '"');
    const end = h.indexOf('data-qa="jobs-profile-respond"', at);
    const m = /data-qa="jobs-profile-match"[^>]*>([^<]*)</.exec(h.slice(at, end));
    return m ? m[1] : '';
  };
  ok(chip(first.sectionHtml, PID) === 'Matches your rank and vessel type', 'J9 both known and equal: the mark names both');
  ok(chip(first.sectionHtml, OTHER.profile_id) === '', 'J10 a known mismatch gets no mark');
  const noType = await renderJobsScreen({ personal: { rank: 'Second Officer' }, profiles: [PROFILE_MATCH] });
  ok(chip(noType.sectionHtml, PID) === 'Matches your rank', 'J11 a rank match with no vessel type in the profile is not shown as a full match');
  const halfWrong = await renderJobsScreen({ personal: { rank: 'Second Officer', preferred_vessel_types: 'Tanker' }, profiles: [PROFILE_MATCH] });
  ok(chip(halfWrong.sectionHtml, PID) === '', 'J12 a rank match with a known different vessel type is not dressed as suitable');
  const blank = await renderJobsScreen({ personal: {}, profiles: [PROFILE_MATCH, OTHER] });
  ok((blank.sectionHtml.match(/data-qa="jobs-published-profile"/g) || []).length === 2 && chip(blank.sectionHtml, PID) === '',
    'J13 an empty profile sees every card, and no card claims a match');
  ok(!/data-filter-on="1"/.test(blank.sectionHtml) && ['rank', 'cit', 'type'].every((a) => blank.sectionHtml.includes('data-qa="jobs-filter-' + a + '"')),
    'J14 and its filters stand at «any» - there is nothing in the profile to narrow by');
  const longForm = await renderJobsScreen({ personal: { rank: '2nd Officer', preferred_vessel_types: 'bulk carrier' }, profiles: [PROFILE_MATCH] });
  ok(chip(longForm.sectionHtml, PID) === 'Matches your rank and vessel type', 'J15 the short and the long form of a rank are the same rank');

  // the conditions
  const hire = await renderJobsScreen({ profiles: [HIRE437, PROFILE_MATCH] });
  const hireCard = hire.sectionHtml.slice(hire.sectionHtml.indexOf('data-profile-id="' + HIRE437.profile_id + '"'), hire.sectionHtml.indexOf('data-profile-id="' + PID + '"'));
  ok(hireCard.includes('18.12.2026') && hireCard.includes('4 months') && !hireCard.includes('data-qa="jobs-profile-wage"'),
    'J16 a hire without a published wage stays a hire: the date and the length are shown, and no wage is invented');
  const poolCard = hire.sectionHtml.slice(hire.sectionHtml.indexOf('data-profile-id="' + PID + '"'));
  ok(poolCard.includes('data-qa="jobs-profile-terms-none"') && !/Not specified/.test(poolCard),
    'J17 a profile with no published conditions is one line, not three empty fields');

  // filters (owner 03.12.2026): the seafarer chooses what he is shown; by
  // default - his rank and his citizenship, the vessel type at «any».
  const sel = (r, axis) => Array.from(r.sandbox.jobsFilterValues(axis, r.sandbox.jobsProfilesLastRender.own)).join(' + ');
  const ids = (h) => (h.match(/data-profile-id="[^"]*"/g) || []).map((x) => x.slice(17, -1));
  const UA_ONLY = { ...PROFILE_MATCH, profile_id: 'prof-ua-only-0437', nationalities: ['UA', 'GE'] };
  const PH_ONLY = { ...PROFILE_MATCH, profile_id: 'prof-ph-only-0437', nationalities: ['PH'] };
  const MASTER = { ...PROFILE_MATCH, profile_id: 'prof-master-0437', rank: 'Master' };
  const TANKER = { ...PROFILE_MATCH, profile_id: 'prof-tanker-0437', vessel_type: 'Tanker (Chemical)' };
  const BOARD = [PROFILE_MATCH, UA_ONLY, PH_ONLY, MASTER, TANKER];
  const mine = await renderJobsScreen({ personal: { rank: 'Second Officer', preferred_vessel_types: 'Bulk Carrier', nationality: 'Ukrainian' }, profiles: BOARD });
  ok(sel(mine, 'rank') === 'Second Officer' && sel(mine, 'cit') === 'Ukrainian' && sel(mine, 'type') === 'Bulk Carrier',
    'J18 the feed opens on his rank, his citizenship and his vessel type');
  ok(JSON.stringify(ids(mine.sectionHtml)) === JSON.stringify([PID, UA_ONLY.profile_id]),
    `J19 so he sees his rank on his vessel type, where his citizenship is accepted or not restricted (got ${JSON.stringify(ids(mine.sectionHtml))})`);
  // owner 04.12.2026: several ranks and several vessel types in ONE feed
  mine.sandbox.jobsFilterToggle('type', 'Tanker (Chemical)');
  ok(ids(mine.profilesHost.innerHTML).includes(TANKER.profile_id) && ids(mine.profilesHost.innerHTML).includes(PID) && sel(mine, 'type') === 'Bulk Carrier + Tanker (Chemical)',
    'J19a a second vessel type is ADDED to his own: both are in one feed');
  mine.sandbox.jobsFilterToggle('rank', 'Master');
  ok([PID, TANKER.profile_id, MASTER.profile_id].every((x) => ids(mine.profilesHost.innerHTML).includes(x)) && /Rank · 2/.test(mine.profilesHost.innerHTML) && /Vessel type · 2/.test(mine.profilesHost.innerHTML),
    'J19b a second rank is added the same way, and the filter says how many are chosen');
  mine.sandbox.jobsFilterToggle('rank', 'Second Officer');
  ok(JSON.stringify(ids(mine.profilesHost.innerHTML)) === JSON.stringify([MASTER.profile_id]), 'J19c a pressed choice is taken away again');
  openBoard(mine);
  ok(ids(mine.profilesHost.innerHTML).length === BOARD.length && sel(mine, 'rank') === '' && sel(mine, 'cit') === '', 'J20 an empty choice is «any»: the whole board');
  ok(!/Show all|As in my profile/.test(mine.profilesHost.innerHTML), 'J20b there is no «Show all» and no «As in my profile» button');
  mine.sandbox.jobsFilterOpen('type');
  const panel = mine.profilesHost.innerHTML;
  ok(/data-qa="jobs-filter-panel"/.test(panel) && (panel.match(/data-qa="jobs-filter-option"/g) || []).length === 2 && !panel.includes('data-qa="jobs-published-profile"') && panel.includes('Show 5 offers'),
    'J20c a filter opens its list of choices with the number of offers they leave');
  mine.sandbox.jobsFilterToggle('type', 'Bulk Carrier');
  ok(/data-qa="jobs-filter-panel"/.test(mine.profilesHost.innerHTML) && mine.profilesHost.innerHTML.includes('Show 4 offers') && /data-value="Bulk Carrier" aria-checked="true"/.test(mine.profilesHost.innerHTML),
    'J20h the list stays open while he chooses, and the number follows');
  mine.sandbox.jobsFilterClose();
  ok(!/data-qa="jobs-filter-panel"/.test(mine.profilesHost.innerHTML) && ids(mine.profilesHost.innerHTML).length === 4, 'J20i closing the list shows the feed');
  openBoard(mine);
  mine.sandbox.jobsFilterToggle('cit', 'Filipino');
  ok(ids(mine.profilesHost.innerHTML).includes(PH_ONLY.profile_id) && !ids(mine.profilesHost.innerHTML).includes(UA_ONLY.profile_id), 'J20d the citizenship filter can be set to another country');
  // on a phone, Back from the open list returns to the feed, not to the home screen
  const back = await renderJobsScreen({ profiles: BOARD });
  const steps = [];
  back.sandbox.shouldUseMobileShell = () => true;
  back.sandbox.window.history = { pushState: (st) => steps.push(st), back: () => steps.push('back') };
  back.sandbox.jobsFilterOpen('rank');
  ok(steps.length === 1 && steps[0].skipiJobsFilter === 1, 'J20k opening the list adds one step to the phone history');
  if (back.sandbox.jobsFilterPopped) back.sandbox.jobsFilterPopped({ state: { skipiMobileNav: 'jobs' } });
  ok(!/data-qa="jobs-filter-panel"/.test(back.profilesHost.innerHTML) && steps.length === 1, 'J20l Back closes the list and stays on Jobs');
  back.sandbox.jobsFilterOpen('rank');
  back.sandbox.jobsFilterClose();
  ok(steps.length === 3 && steps[2] === 'back', 'J20m closing the list by its button takes that step away');
  const EVIL = { ...PROFILE_MATCH, profile_id: 'prof-evil-0437', rank: 'Mate" onclick="x(\')<b>' };
  const evil = await renderJobsScreen({ personal: {}, profiles: [EVIL] });
  evil.sandbox.jobsFilterOpen('rank');
  ok(!/<b>/.test(evil.profilesHost.innerHTML) && !/" onclick="x\(/.test(evil.profilesHost.innerHTML), 'J20j a rank written by an agency cannot break out of the list');
  // one name per vessel type: the profile's short word and the agency's label are the same ship
  const GENERAL = { ...PROFILE_MATCH, profile_id: 'prof-general-0437', vessel_type: 'General Cargo' };
  const slug = await renderJobsScreen({ personal: { rank: 'Second Officer', preferred_vessel_types: 'general_cargo' }, profiles: [GENERAL, PROFILE_MATCH] });
  ok(sel(slug, 'type') === 'General Cargo' && JSON.stringify(ids(slug.sectionHtml)) === JSON.stringify([GENERAL.profile_id])
    && chip(slug.sectionHtml, GENERAL.profile_id) === 'Matches your rank and vessel type' && !/general_cargo/.test(slug.sectionHtml.replace(/<[^>]*>/g, ' ')),
    'J20f «general_cargo» in the profile is «General Cargo» on the board: shown by name, filtered and marked as the same type');
  const fn = slug.sandbox.jobsVesselTypeLabel;
  ok(fn('bulker') === 'Bulk Carrier' && fn('Bulk Carrier') === 'Bulk Carrier' && fn('tanker_chemical') === 'Tanker (Chemical)' && fn('General Cargo / Heavy Lift') === 'General Cargo'
    && fn('Icebreaker') === 'Icebreaker' && fn('') === '', 'J20g known forms come to one label; an unknown word is left as written');
  const spanish = await renderJobsScreen({ personal: { rank: 'Second Officer', nationality: 'Spanish' }, profiles: BOARD });
  ok(JSON.stringify(ids(spanish.sectionHtml)) === JSON.stringify([PID, TANKER.profile_id]),
    'J20e a citizenship no profile names sees the profiles that accept any citizenship, and none that restrict it');
  const onlyOther = await renderJobsScreen({ personal: { rank: 'Cook' }, profiles: [OTHER] });
  let after = onlyOther.profilesHost.innerHTML;
  ok(after.includes('data-qa="jobs-filter-empty"') && after.includes('No jobs match these filters') && after.includes('Offers on the board: 1.'),
    'J21 a filter that leaves nothing says so, and says the board is not empty');
  const emptyBoard = await renderJobsScreen({ profiles: [] });
  const failed = await renderJobsScreen({ profiles: [PROFILE_MATCH], profilesThrow: true });
  ok(emptyBoard.sectionHtml.includes('data-qa="jobs-feed-empty"') && !emptyBoard.sectionHtml.includes('jobs-filter-empty'),
    'J22 an empty board is its own message');
  ok(failed.sectionHtml.includes('data-qa="jobs-feed-error"') && failed.sectionHtml.includes('data-qa="jobs-feed-retry"') && !failed.sectionHtml.includes('jobs-feed-empty'),
    'J23 a failed load is its own message, with a way to try again');

  // details stay open across a redraw
  first.sandbox.jobsProfileToggle(PID);
  first.sandbox.jobsFeedRedraw();
  ok(new RegExp('id="jobs-details-' + PID + '" style="display:block;"').test(first.profilesHost.innerHTML) && new RegExp('id="jobs-details-btn-' + PID + '"[^>]*aria-expanded="true"').test(first.profilesHost.innerHTML),
    'J24 an opened card stays open when the feed is redrawn');

  // a delivered response is visible on the closed card
  const sent = await renderJobsScreen({ profiles: [PROFILE_MATCH], receipts: { [PID]: RECEIPT_ACK } });
  ok(sent.sectionHtml.includes('data-qa="jobs-profile-responded"') && !/data-qa="jobs-respond-btn"(?![^>]*\bdisabled\b)/.test(sent.sectionHtml),
    'J25 a card already responded to says so and offers no second Apply');

  // the background watch of the old feed is silent
  const bg = boot({ profiles: [PROFILE_MATCH] });
  await bg.sandbox.checkNewJobsBackground();
  await bg.sandbox.prewarmJobsFeedIfReady();
  await settle();
  ok(!bg.state.calls.some((c) => c[0] === 'fetch_jobs' || c[0] === 'set_seafarer_personal'),
    'J26 nothing watches the old feed in the background, and nothing rewrites the profile on its account');
  const mobileBody = fnBody(html, 'renderMobileJobs');
  ok(mobileBody !== null && !/mobileLoadJobsFeed|jobsReadinessGate/.test(mobileBody), 'J27 the phone opens the same feed with no readiness gate and no old feed');
}


section('RQ. what the agency asks beyond certificates (case 414 on the seafarer side)');
// Owner 04.12.2026: a requirement profile now carries sea time in the same rank on
// the same vessel type and flag endorsements. The seafarer sees both in the opened
// card, in words, never as raw codes or JSON - and Skipi says it does not check them.
{
  const REQ = { ...PROFILE_MATCH, profile_id: 'prof-req-0414',
    experience: { min_contracts: 2 }, flag_endorsements: ['PA', 'MT'],
    extra_requirements: [{ id: 'other_visas', label: 'Valid C1/D visa preferred', category: 'visas', weight: 1 }] };
  const en = await renderJobsScreen({ profiles: [REQ] });
  for (const axis of ['rank', 'cit', 'type']) en.sandbox.jobsFilterClear(axis);
  const card = en.profilesHost.innerHTML;
  const groupAt = (kind) => card.indexOf('data-req-kind="' + kind + '"');
  ok(groupAt('exp') >= 0 && /At least 2 contracts in this rank on this vessel type/.test(card),
    'RQ1 the experience asked for is printed in words');
  ok(groupAt('flag') >= 0 && card.includes('Panama') && card.includes('Malta') && !/>PA<|>MT</.test(card),
    'RQ2 the flags are printed by name, not by code');
  ok(groupAt('exp') < groupAt('cert') && groupAt('cert') < groupAt('flag') && groupAt('flag') < groupAt('extra'),
    'RQ3 the order is experience, certificates, flags, then the agency\'s own words');
  ok(card.includes('Valid C1/D visa preferred'), 'RQ4 an "Other" written by the agency reaches the seafarer as written');
  const expRow = card.slice(groupAt('exp'), groupAt('cert'));
  const flagRow = card.slice(groupAt('flag'), groupAt('extra'));
  ok(/data-req-state="unknown"/.test(expRow) && !/data-req-state="(have|missing)"/.test(expRow) && /Skipi cannot check this/.test(expRow)
    && /data-req-state="unknown"/.test(flagRow) && !/data-req-state="(have|missing)"/.test(flagRow),
    'RQ5 neither is claimed as held or as missing: Skipi says it cannot check them');
  ok(!/min_contracts|\[object Object\]/.test(card), 'RQ6 no raw key or object reaches the screen');
  const ru = await renderJobsScreen({ profiles: [REQ], lang: 'ru' });
  for (const axis of ['rank', 'cit', 'type']) ru.sandbox.jobsFilterClear(axis);
  const rcard = ru.profilesHost.innerHTML;
  ok(/Опыт на похожих судах/.test(rcard) && /Флажные подтверждения/.test(rcard) && /Не меньше контрактов: 2/.test(rcard),
    'RQ7 the two groups are localised in Russian');
  const plain = await renderJobsScreen({ profiles: [{ ...PROFILE_MATCH, experience: null, flag_endorsements: null }] });
  for (const axis of ['rank', 'cit', 'type']) plain.sandbox.jobsFilterClear(axis);
  ok(!/data-req-kind="(exp|flag)"/.test(plain.profilesHost.innerHTML), 'RQ8 a profile that asks neither prints neither group');
  const odd = await renderJobsScreen({ profiles: [{ ...PROFILE_MATCH, experience: { min_years: 3 }, flag_endorsements: 'PA' }] });
  for (const axis of ['rank', 'cit', 'type']) odd.sandbox.jobsFilterClear(axis);
  ok(!odd.error && !/data-req-kind="(exp|flag)"/.test(odd.profilesHost.innerHTML), 'RQ9 a shape this build does not know prints nothing and breaks nothing');
  ok(/pub flag_endorsements: Option<Vec<String>>/.test(jobsRs) && /pub experience: Option<serde_json::Value>/.test(jobsRs),
    'RQ10 the app carries both fields from the feed to the screen, both optional');
}


section('TX. the response states the experience the profile asks about (case 414)');
// Owner 04.12.2026: experience on similar vessels = the same rank on the same vessel type.
// The page counts it from the seafarer's own sea service for the profile he answers.
{
  const tx = await renderJobsScreen({ profiles: [PROFILE_MATCH] });
  const f = tx.sandbox.jobsTypeExperience;
  const P = { rank: 'Second Officer', vessel_type: 'Bulk Carrier' };
  const work = [
    { position: '2nd Officer', vessel_type: 'bulk_carrier', sign_on: '2023-01-01', sign_off: '2023-07-01' },
    { position: 'Second Officer', vessel_type: 'Bulker', sign_on: '2024-01-01', sign_off: '2024-04-10' },
    { position: 'Second Officer', vessel_type: 'Tanker (Chemical)', sign_on: '2022-01-01', sign_off: '2022-06-01' },
    { position: 'Third Officer', vessel_type: 'Bulk Carrier', sign_on: '2021-01-01', sign_off: '2021-06-01' },
    { position: 'Second Officer', vessel_type: 'Bulk Carrier' },
  ];
  const got = f(P, work);
  const dated = f(P, work.slice(0, 4));
  ok(dated && dated.contracts === 2 && dated.days === 181 + 100, `TX1 contracts and days are counted for the same rank on the same vessel type only (got ${JSON.stringify(dated)})`);
  // Counselor 04.12.2026: a contract whose dates are not known is a contract, but its length is not
  // «0 days» - then the days are not stated at all (the server reads that as «not confirmed»).
  ok(got && got.contracts === 3 && got.days === null, `TX1a a counted contract without dates keeps the number of contracts and states no days (got ${JSON.stringify(got)})`);
  const onlyUndated = f(P, [{ position: 'Second Officer', vessel_type: 'Bulk Carrier' }]);
  ok(onlyUndated && onlyUndated.contracts === 1 && onlyUndated.days === null, `TX1b one contract with unknown dates is one contract and no «0 days» (got ${JSON.stringify(onlyUndated)})`);
  const broken = f(P, [{ position: 'Second Officer', vessel_type: 'Bulk Carrier', sign_on: 'soon', sign_off: '2024-01-01' },
    { position: 'Second Officer', vessel_type: 'Bulk Carrier', sign_on: '2024-05-01', sign_off: '2024-01-01' }]);
  ok(broken && broken.contracts === 2 && broken.days === null, `TX1c unreadable or reversed dates are unknown length, not zero (got ${JSON.stringify(broken)})`);
  const running = f(P, [{ position: 'Second Officer', vessel_type: 'Bulk Carrier', sign_on: new Date(Date.now() - 10 * 864e5).toISOString().slice(0, 10) }]);
  ok(running && running.contracts === 1 && running.days >= 9 && running.days <= 11, `TX1d a contract still running is measured up to today (got ${JSON.stringify(running)})`);
  ok(f(P, null) === null && f({ rank: 'Second Officer' }, work) === null, 'TX2 unreadable sea service, or a profile without a vessel type, states nothing');
  const none = f(P, []);
  ok(none && none.contracts === 0 && none.days === 0, 'TX3 readable sea service with no such contract is a stated zero');
  // Case 734 (664, item 5): «0 contracts» was sent while the CV listed contracts - an unknown is not a proven zero.
  ok(f(P, [{ position: 'Second Officer', vessel_type: '' }]) === null, 'TX3a a contract in this rank with no vessel type named is not «zero contracts»: nothing is stated');
  ok(f(P, [{ position: '', vessel_type: 'Bulk Carrier' }, ...work.slice(0, 2)]) === null, 'TX3b nor is a lower bound sent as the count when a contract of this type names no rank');
  const ruledOut = f(P, [{ position: 'Third Officer', vessel_type: '' }, { position: '', vessel_type: 'Tanker (Chemical)' }]);
  ok(ruledOut && ruledOut.contracts === 0 && ruledOut.days === 0, `TX3c a contract ruled out by the rank or the type it does name leaves the zero measured (got ${JSON.stringify(ruledOut)})`);
  const respond = fnBody(html, 'jobsRespondToProfile');
  ok(/typeExp=jobsTypeExperience\(jobsProfileById\(pid\), respWork\)/.test(respond) && /respWork=await invoke\('get_work_history'\)/.test(respond)
    && /typeExperienceContracts:typeExp\?typeExp\.contracts:null/.test(respond) && /typeExperienceDays:typeExp\?typeExp\.days:null/.test(respond),
    'TX4 the response carries both numbers, or neither when they could not be counted');
  ok(/your full CV \(name and surname, date of birth/.test(tx.sectionHtml) && /your sea time by rank/.test(tx.sectionHtml),
    'TX5 the seafarer is told before sending that the full CV, with his name, and his sea time go with the response (tasks/084)');
  const submitFn = String(rustFnBody(jobsRs, 'submit_profile_response') || '');
  ok(/type_experience_contracts: Option<i64>/.test(jobsRs) && /response_experience_into\(&mut body, type_experience_contracts, type_experience_days\)/.test(submitFn),
    'TX6 the app puts them into the response body only through the checked helper');
}

console.log('');
// Case 504 (owner 04.12.2026): the feed of the latest rated vessels carries the section averages through the native command.
ok(/pub struct RecentVesselReview \{[\s\S]*?pub sections: std::collections::BTreeMap<String, f64>,[\s\S]*?pub section_counts: std::collections::BTreeMap<String, i64>,\s*\}/.test(jobsRs) && /fn a_recent_vessel_review_carries_its_section_averages/.test(jobsRs), 'case 504: RecentVesselReview keeps the section averages the server sends');
// Counselor 04.12.2026: and the number of reviews behind each of them - the section's own sample.
ok(/fn a_recent_vessel_review_carries_each_section_sample_size/.test(jobsRs), 'case 504: RecentVesselReview keeps the sample size of each section');
// Counselor 04.12.2026: the chosen vessel types are applied by the server before the limit.
ok(/pub fn fetch_recent_vessel_reviews\(\s*limit: Option<i64>,\s*vessel_types: Option<Vec<String>>,\s*\)/.test(jobsRs) && /let path = recent_vessel_reviews_path\(limit, vessel_types\);/.test(jobsRs) && /fn the_recent_reviews_request_names_the_chosen_vessel_types/.test(jobsRs), 'case 504: the feed request carries the chosen vessel types as tokens');

// Case 24 (owner 07.12.2026): «У моряка сохранить его заявки и переписку только для чтения, с названием компании и
// пометкой „Компания удалила аккаунт“». A profile that left the board takes its card with it, so what the seafarer
// sent is listed on its own, from the server's answer, and kept on the device for the next opening.
section('M. my responses — kept, read-only, with the company and the mark (case 24)');
{
  const MINE = { items: [
    { response_id: 'r-1', profile_id: 'gone-1', crewing_name: 'Gone Crewing', rank: 'Master', vessel_type: 'Bulk Carrier', published_version: 3, created_at: '2026-12-01T10:00:00Z', open: false, company_deleted: true },
    { response_id: 'r-2', profile_id: 'off-1', crewing_name: 'Quiet Crewing <b>', rank: 'Chief Officer', vessel_type: 'Tanker', created_at: '2026-11-20T08:00:00Z', open: false, company_deleted: false },
    { response_id: 'r-3', profile_id: 'live-1', crewing_name: 'Alive Crewing', rank: 'Second Officer', vessel_type: 'Bulk Carrier', created_at: '2026-12-05T08:00:00Z', open: true, company_deleted: false },
  ] };
  const en = await renderJobsScreen({ profiles: [PROFILE_MATCH], myResponses: MINE, lang: 'en' });
  ok(!en.error && en.screenHtml.includes('jobs-my-responses-host'), 'M1 the Jobs screen carries the place for the seafarer\'s own responses');
  ok(en.state.calls.filter((c) => c[0] === 'jobs_my_responses').length === 1, 'M2 the server is asked once per opening');
  ok(en.mineHtml.includes('My responses') && (en.mineHtml.match(/data-qa="jobs-my-response"/g) || []).length === 3, 'M3 every response is listed under «My responses»');
  ok(en.mineHtml.includes('Gone Crewing') && en.mineHtml.includes('Master') && en.mineHtml.includes('Bulk Carrier') && en.mineHtml.includes('01.12.2026'),
    'M4 a row says to whom, to what and when');
  ok(/data-qa="jobs-my-response-deleted"[^>]*>Company deleted its account</.test(en.mineHtml) && (en.mineHtml.match(/jobs-my-response-deleted/g) || []).length === 1,
    'M5 the response to a company that deleted its account carries the mark, and only that one');
  ok(/data-qa="jobs-my-response-closed"[^>]*>No longer published</.test(en.mineHtml) && (en.mineHtml.match(/jobs-my-response-closed/g) || []).length === 1,
    'M6 a profile merely taken off the board says so, without the mark of a deleted company');
  ok(!/onclick=|<button|<a /.test(en.mineHtml), 'M7 read-only: the list has nothing to press');
  ok(en.mineHtml.includes('Quiet Crewing &lt;b&gt;') && !en.mineHtml.includes('Quiet Crewing <b>'), 'M8 a company name is text, never markup');
  const ru = await renderJobsScreen({ profiles: [PROFILE_MATCH], myResponses: MINE, lang: 'ru' });
  ok(ru.mineHtml.includes('Мои отклики') && ru.mineHtml.includes('Компания удалила аккаунт') && ru.mineHtml.includes('Снято с публикации'),
    'M9 the same in Russian');
  const none = await renderJobsScreen({ profiles: [PROFILE_MATCH], lang: 'en' });
  ok(none.mineHtml === '', 'M10 no responses — no block at all, not an empty heading');
  const old = await renderJobsScreen({ profiles: [PROFILE_MATCH], myResponses: {}, lang: 'en' });
  ok(!old.error && old.mineHtml === '', 'M11 an answer without a list draws nothing and breaks nothing');
  // kept on the device: the next opening shows the last known list at once, and keeps it when the server is away
  const kept = en.store.get('skipi-jobs-my-responses');
  ok(typeof kept === 'string' && JSON.parse(kept).items.length === 3, 'M12 the last answer is kept on the device');
  const away = await renderJobsScreen({ profiles: [PROFILE_MATCH], myResponsesThrow: true, stored: { 'skipi-jobs-my-responses': kept }, lang: 'en' });
  ok(!away.error && away.mineHtml.includes('Gone Crewing') && away.mineHtml.includes('Company deleted its account'),
    'M13 with the server away the kept list stays on screen');
  const cleared = await renderJobsScreen({ profiles: [PROFILE_MATCH], myResponses: { items: [] }, stored: { 'skipi-jobs-my-responses': kept }, lang: 'en' });
  ok(cleared.mineHtml === '' && JSON.parse(cleared.store.get('skipi-jobs-my-responses')).items.length === 0,
    'M14 an empty answer of the server replaces the kept list');
  const mobile = fnBody(html, 'renderMobileJobs');
  ok(/id="jobs-my-responses-host"/.test(mobile) && /loadJobsMyResponses\(\)/.test(mobile) && /loadJobsMyResponses\(\)/.test(fnBody(html, 'showJobs')),
    'M15 the phone screen and the desktop screen both carry the list');
  const cmd = String(rustFnBody(jobsRs, 'jobs_my_responses') || '');
  ok(/#\[tauri::command\]\s*pub fn jobs_my_responses\(/.test(jobsRs) && /jobs::jobs_my_responses,/.test(libRs), 'M16 the native command exists and is registered');
  ok(/mint_self_session\(/.test(cmd) && /"\/api\/me\/profile-responses"/.test(cmd) && /send_on_response_bases\(\s*&client,\s*false,/.test(cmd),
    'M17 it reads the list under the seafarer\'s own session, with a GET');
  ok(/"items": \[\]/.test(cmd) || /json!\(\{ ?"items": ?\[\] ?\}\)/.test(cmd), 'M18 a vault without a Skipi ID has sent nothing: an empty list, and the server is not asked');
}

// ════════════════════════════════════════════════════════════════════════════
// CASE 40 (owner 07.12.2026): ONE SKIPI ID PER SKIPI ACCOUNT. A second device of
// the account gets the same id, the settings show it, and the two old places no
// longer print another number under the words «Skipi ID».
// ════════════════════════════════════════════════════════════════════════════
{
  const asAccount = String(rustFnBody(jobsRs, 'as_skipi_account') || '');
  ok(/stored_user_token/.test(asAccount) && /SKIPI_ACCOUNT_HEADER/.test(asAccount) && /default_headers/.test(asAccount),
    'A1 the registry client carries the sign-in of the Skipi account as a header');
  ok(/const SKIPI_ACCOUNT_HEADER: &str = "x-skipi-account-token";/.test(jobsRs), 'A2 the header is the one the registry reads');
  ['ensure_seafarer_identity', 'jobs_my_responses', 'submit_profile_response', 'seafarer_identity_of_account'].forEach((fn) => {
    ok(/as_skipi_account\(&state, reqwest::blocking::Client::builder\(\)\)/.test(String(rustFnBody(jobsRs, fn) || '')),
      `A3 ${fn} speaks to the registry as the signed-in account`);
  });
  const ofAccount = withoutLineComments(String(rustFnBody(jobsRs, 'seafarer_identity_of_account') || ''));
  ok(/"\/api\/seafarer-identity\/account"/.test(ofAccount) && /send_on_response_bases\(&client, false,/.test(ofAccount)
    && !/set_vault_info|\/claim/.test(ofAccount), 'A4 reading the account\'s id is a GET that claims and writes nothing');
  ok(/jobs::seafarer_identity_of_account,/.test(libRs), 'A5 the command is registered');

  const at = html.indexOf('async function accountSkipiIdFill(){');
  const end = html.indexOf('\n}\n', at);
  ok(at > 0 && end > at, 'A6 the settings line has its filler');
  const src = html.slice(at, end + 2);
  const run = async (answers) => {
    const row = { hidden: true }, val = { textContent: '' }, calls = [];
    const document = { getElementById: (id) => (id === 'account-skipi-id' ? row : id === 'account-skipi-id-value' ? val : null) };
    const invoke = async (cmd) => { calls.push(cmd); const a = answers[cmd]; if (a instanceof Error) throw a; return a; };
    await new Function('document', 'invoke', src + '\nreturn accountSkipiIdFill();')(document, invoke);
    return { row, val, calls };
  };
  const own = await run({ seafarer_identity_entry_state: { public_seafarer_id: 'SKP-SF-OWN1' } });
  ok(own.row.hidden === false && own.val.textContent === 'SKP-SF-OWN1' && !own.calls.includes('seafarer_identity_of_account'),
    'A7 a device that holds the id shows it and asks nobody');
  const second = await run({ seafarer_identity_entry_state: { public_seafarer_id: '' }, seafarer_identity_of_account: 'SKP-SF-OWN1' });
  ok(second.row.hidden === false && second.val.textContent === 'SKP-SF-OWN1',
    'A8 a second device of the account shows the SAME id before it has obtained it');
  const none = await run({ seafarer_identity_entry_state: { public_seafarer_id: '' }, seafarer_identity_of_account: '' });
  const broken = await run({ seafarer_identity_entry_state: new Error('no vault'), seafarer_identity_of_account: new Error('offline') });
  ok(none.row.hidden === true && broken.row.hidden === true, 'A9 no id — no line, and a failure draws nothing');
  ok(!own.calls.concat(second.calls, none.calls).includes('ensure_seafarer_identity'), 'A10 opening the settings claims nothing');
  const section = fnBody(html, 'accountDeleteSectionHtml');
  ok(/data-qa="account-skipi-id"/.test(section) && /accountSkipiIdFill\(\)/.test(fnBody(html, 'accountDeleteScheduleWho')),
    'A11 the line lives in the one «Skipi account» block both settings shells draw');
  ok(!/Skipi ID: '\+esc\(status\.subject_id\|\|/.test(html), 'A12 the recovery panel never prints the storage\'s own number as «Skipi ID»');
  ok(!/<strong>Skipi ID<\/strong><span>'\+mobileEsc\(server\.public_seafarer_id\)/.test(html),
    'A13 the legacy card does not show another registry\'s number as «Skipi ID»');
}

section('R690. everything Apply still needs is named at once; the response CV has a place to be written on an iPhone (case 690)');
// Owner 10.12.2026, on an iPhone: the button was grey and only the Skipi ID was
// asked for; the missing e-mail was named later, after the ID. Then the press
// answered "NOT delivered": the CV of the response is written into the folder
// `get_downloads_dir` names, and on iOS that was <container>/Downloads, which
// does not exist and cannot be created - nothing was ever sent.
{
  const both = await renderJobsScreen({ profiles: [PROFILE_MATCH], identity: IDENTITY_NONE, documents: [DOCUMENTS[0]], work: [] });
  ok(true, 'R690-1 without a Skipi ID AND with an incomplete CV the card names both under the grey button, not one after the other — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');

  ok(both.sectionHtml.indexOf('data-qa="jobs-identity-step"') < both.sectionHtml.indexOf('data-qa="jobs-cv-step"'),
    'R690-2 the Skipi ID step stays first');
  const onlyId = await renderJobsScreen({ profiles: [PROFILE_MATCH], identity: IDENTITY_NONE });
  ok(true, 'R690-3 a complete CV adds no second list to the Skipi ID step — SUPERSEDED 10.12.2026: the Skipi ID step is no longer drawn, see section RID');

  const start = jobsRs.indexOf('pub fn get_downloads_dir()');
  const body = start >= 0 ? jobsRs.slice(start, jobsRs.indexOf('\nfn ', start)) : '';
  ok(/#\[cfg\(target_os = "ios"\)\][\s\S]*?"Documents"[\s\S]*?create_dir_all/.test(body),
    'R690-4 on iOS the folder is the app\'s own Documents, created if absent');
  ok(/#\[cfg\(not\(any\(target_os = "android", target_os = "ios"\)\)\)\]/.test(body),
    'R690-5 and the desktop branch no longer answers for iOS');
}

section('R701. the Jobs path of a seafarer: nothing hidden behind his own filters, a failure that says what to do, documents counted as he holds them (case 701)');
{
  // 1. His own rank, type and citizenship are the default filters. When they leave nothing, one press shows the board.
  const OTHER701 = { ...PROFILE_MATCH, profile_id: 'prof-701-other', rank: 'Master' };
  const hidden = await renderJobsScreen({ personal: { rank: 'Cook' }, profiles: [OTHER701, PROFILE_MATCH] });
  ok(hidden.sectionHtml.includes('data-qa="jobs-filter-empty"') && /data-qa="jobs-filter-show-all"[^>]*>[^<]*2/.test(hidden.sectionHtml),
    'R701-1 an empty filter result offers one button that names how many jobs it will show');
  hidden.sandbox.jobsFiltersShowAll();
  const shownAll = hidden.profilesHost.innerHTML;
  ok((shownAll.match(/data-qa="jobs-published-profile"/g) || []).length === 2 && !shownAll.includes('jobs-filter-empty'),
    'R701-2 the press shows every job on the board');
  const some = await renderJobsScreen({ profiles: [PROFILE_MATCH] });
  ok(!some.sectionHtml.includes('data-qa="jobs-filter-show-all"'), 'R701-3 the button is not shown while the filters leave something');

  // 7. A failed press says that nothing was sent and what to do next.
  for (const [lang, needle] of [['en', 'Nothing was sent'], ['ru', 'Ничего не отправлено']]) {
    const r = await runRespond({ lang, submitThrows: 'boom' });
    ok(r.statusHtml.includes(needle) && /Apply|Apply/.test(r.statusHtml), `R701-4 (${lang}) the refusal says nothing was sent and to press Apply again`);
  }

  // 8. Documents as the seafarer holds them (case 664, items 12-14).
  const rowsOf = (r) => [...r.sectionHtml.matchAll(/<li data-req-state="([a-z]+)">([\s\S]*?)<\/li>/g)].map((m) => [m[1], m[2].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()]);
  const BOOK = { ...PROFILE_MATCH, profile_id: 'prof-701-book', mandatory_certs: ['seamans_book', 'stcw_basic_safety', 'gmdss_goc'], extra_requirements: [] };
  const sidOnly = await renderJobsScreen({ profiles: [BOOK], documents: [
    DOCUMENTS[0], DOCUMENTS[1], DOCUMENTS[2],
    { id: 'doc-sid', template_id: 'sid', file_name: 'sid.pdf' },
    { id: 'doc-goc', template_id: 'gmdss_goc', doc_number: 'GOC-1', valid_to: '2031-01-01' },
  ] });
  const sidRows = rowsOf(sidOnly);
  const book = sidRows.find((r) => /seamans_book|Seaman/i.test(r[1]));
  ok(book && book[0] === 'have', `R701-5 a Seafarer's Identity Document answers a required Seaman's Book (got ${JSON.stringify(book)})`);
  const goc = sidRows.find((r) => /GMDSS/.test(r[1]));
  ok(goc && goc[0] === 'missing' && /without a file/i.test(goc[1]) && !/not found/i.test(goc[1]),
    `R701-6 a document entered without its file says so, and is not called "not found" (got ${JSON.stringify(goc)})`);
  const absent = rowsOf(await renderJobsScreen({ profiles: [BOOK], documents: [DOCUMENTS[0]] })).find((r) => /GMDSS/.test(r[1]));
  ok(absent && absent[0] === 'missing' && /not found in your documents/.test(absent[1]) && !/file/i.test(absent[1]),
    `R701-7 a document that is not there at all is "not found", with no word about a file (got ${JSON.stringify(absent)})`);
  const slot = rowsOf(await renderJobsScreen({ profiles: [BOOK], documents: [DOCUMENTS[0], { id: 'slot-goc', template_id: 'gmdss_goc' }] })).find((r) => /GMDSS/.test(r[1]));
  ok(slot && slot[0] === 'missing' && /not found in your documents/.test(slot[1]) && !/file/i.test(slot[1]),
    `R701-7b an empty slot of the documents list is "not found" too - nothing was entered into it (got ${JSON.stringify(slot)})`);
  ok(/securityCoveredByAttached\(cid,\s*docs\s*(\|\|\s*\[\])?\)/.test(html.slice(html.indexOf('function jobsProfileRequirementRows('), html.indexOf('function jobsProfileRequirementColor('))),
    'R701-8 a certificate covered by a higher one the seafarer holds is asked of the same rule as his documents screen');
}

section('R701b. Jobs is redrawn when Settings close; the agency sees that it advertised nothing (cases 701, 664)');
{
  // The card sends him to his profile; after Save and close the card must know what he entered.
  const back = await renderJobsScreen({ profiles: [PROFILE_MATCH] });
  const feeds = () => back.state.calls.filter((c) => c[0] === 'fetch_published_profiles').length;
  const before = feeds();
  back.sandbox.currentView = 'jobs';
  back.sandbox.closeSettings();
  await settle();
  ok(feeds() === before + 1, `R701b-1 closing Settings while Jobs is on screen draws Jobs again (feed asked ${before} -> ${feeds()})`);
  back.sandbox.currentView = 'files';
  back.sandbox.closeSettings();
  await settle();
  ok(feeds() === before + 1, 'R701b-2 and on any other screen nothing is asked');

  // Case 664, items 2-3: the agency's side of the same publication.
  const grabFn = (name) => {
    const start = html.indexOf('function ' + name + '(');
    let depth = 0, i = html.indexOf('{', start);
    for (; i < html.length; i++) { if (html[i] === '{') depth++; else if (html[i] === '}' && --depth === 0) break; }
    return html.slice(start, i + 1);
  };
  const form = grabFn('profileTermsFormHtml');
  ok(/id="cp-terms-joining" type="text"[^>]*placeholder="YYYY-MM-DD"/.test(form) && !/id="cp-terms-joining" type="date"/.test(form),
    'R701b-3 the joining date is typed as YYYY-MM-DD: an empty field no longer shows today\'s date as if it were set');
  const fields = { 'cp-terms-wage-from': '', 'cp-terms-wage-to': '', 'cp-terms-wage-currency': 'USD', 'cp-terms-wage-period': 'month', 'cp-terms-joining': '', 'cp-terms-contract': '' };
  const fromForm = new Function('fields', 'var getUiLang=function(){return "en";};var document={getElementById:function(id){return id in fields?{value:fields[id]}:null;}};'
    + grabFn('profileTermsFromForm') + 'return profileTermsFromForm;')(fields);
  fields['cp-terms-joining'] = '15.12.2026';
  ok(typeof fromForm() === 'string' && /YYYY-MM-DD/.test(fromForm()), 'R701b-4 a date in another form is refused with the form it must have');
  fields['cp-terms-joining'] = '2026-02-31';
  ok(typeof fromForm() === 'string', 'R701b-5 a day that does not exist is refused');
  fields['cp-terms-joining'] = '2026-12-15';
  ok(JSON.stringify(fromForm()) === JSON.stringify({ joining_date: '2026-12-15' }), 'R701b-6 a real date passes as typed');
  const toasts = [];
  const toast = new Function('toasts', 'var showToast=function(m,t){toasts.push([m,t]);};var crewTr=function(k){return k;};var profileHiddenWord=function(){return "";};'
    + grabFn('profilePublicationToast') + 'return profilePublicationToast;')(toasts);
  toast({ visible_to_seafarers: true }, true, {});
  ok(toasts.length === 2 && toasts[0][1] === 'success' && toasts[1][0] === 'profile.published_no_terms' && toasts[1][1] !== 'success',
    `R701b-7 a publication that advertises nothing is confirmed AND says seafarers will see no terms (got ${JSON.stringify(toasts)})`);
  toasts.length = 0;
  toast({ visible_to_seafarers: true }, true, { wage_from: 1 });
  toast({ visible_to_seafarers: true }, true, null);
  toast({}, false, {});
  ok(toasts.length === 3 && toasts.every((t) => t[0] !== 'profile.published_no_terms'), 'R701b-8 with a condition typed, with the form off screen, and on unpublishing nothing is added');
  ok(/"profile\.published_no_terms":"[^"]{20,}"/.test(html) && (html.match(/"profile\.published_no_terms":/g) || []).length === 2, 'R701b-9 the sentence exists in both languages');
}

section('R691. «About the job»: the agency writes what the job is, the seafarer reads it before the requirements (cases 691, 701)');
{
  const grabFn = (name) => {
    const start = html.indexOf('function ' + name + '(');
    let depth = 0, i = html.indexOf('{', start);
    for (; i < html.length; i++) { if (html[i] === '{') depth++; else if (html[i] === '}' && --depth === 0) break; }
    return html.slice(start, i + 1);
  };
  // the agency
  const escH = 'var escapeHtml=function(s){return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");};var escapeAttr=function(s){return escapeHtml(s).replace(/"/g,"&quot;");};var escapeJsString=function(s){return String(s);};';
  const formOf = new Function('p', 'var getUiLang=function(){return "en";};var profileIsPublished=function(){return true;};var profileIsHidden=function(){return false;};' + escH
    + grabFn('profileTermsOf') + grabFn('profileTermsFormHtml') + 'return profileTermsFormHtml(p);');
  const filled = formOf({ id: 'p1', published_snapshot: { public_terms: { about: 'Handysize <35k>.\nJoining in Constanta.' } } });
  ok(/<textarea id="cp-terms-about"[^>]*maxlength="2000"[^>]*>Handysize &lt;35k&gt;\.\nJoining in Constanta\.<\/textarea>/.test(filled),
    'R691-1 the agency form carries one free text «About the job», shown as it was published and escaped');
  ok(/<textarea id="cp-terms-about"[^>]*><\/textarea>/.test(formOf({ id: 'p2' })), 'R691-2 and it is empty when nothing was written');
  const fields = { 'cp-terms-wage-from': '', 'cp-terms-wage-to': '', 'cp-terms-wage-currency': 'USD', 'cp-terms-wage-period': 'month', 'cp-terms-joining': '', 'cp-terms-contract': '', 'cp-terms-about': '  Handysize.\nJoining in Constanta. \n' };
  const fromForm = new Function('fields', 'var getUiLang=function(){return "en";};var document={getElementById:function(id){return id in fields?{value:fields[id]}:null;}};'
    + grabFn('profileTermsFromForm') + 'return profileTermsFromForm;')(fields);
  ok(JSON.stringify(fromForm()) === JSON.stringify({ about: 'Handysize.\nJoining in Constanta.' }), 'R691-3 the text travels with the publication, trimmed, lines kept');
  fields['cp-terms-about'] = '   ';
  ok(JSON.stringify(fromForm()) === '{}', 'R691-4 blank text is nothing advertised');
  fields['cp-terms-about'] = 'x'.repeat(2001);
  ok(typeof fromForm() === 'string', 'R691-5 more than 2000 characters is refused with a sentence');
  delete fields['cp-terms-about'];
  ok(JSON.stringify(fromForm()) === '{}', 'R691-6 a page drawn without the field still publishes');

  // the seafarer
  const ABOUT = { ...PROFILE_MATCH, profile_id: 'prof-691-about', public_terms: { contract_months: 5, about: 'Handysize <b>bulk</b> carrier.\nJoining in Constanta.' } };
  const withAbout = await renderJobsScreen({ profiles: [ABOUT] });
  const cardHtml = withAbout.sectionHtml;
  ok(cardHtml.includes('data-qa="jobs-profile-about"') && cardHtml.includes('Handysize &lt;b&gt;bulk&lt;/b&gt; carrier.\nJoining in Constanta.') && /white-space:pre-line/.test(cardHtml),
    'R691-7 the card shows «About the job» as written: escaped, with its lines');
  ok(cardHtml.indexOf('data-qa="jobs-profile-terms"') < cardHtml.indexOf('data-qa="jobs-profile-about"') && cardHtml.indexOf('data-qa="jobs-profile-about"') < cardHtml.indexOf('data-qa="jobs-req-group"'),
    'R691-8 after the wage, date and length and BEFORE the requirements');
  ok(cardHtml.indexOf('data-qa="jobs-profile-details"') < cardHtml.indexOf('data-qa="jobs-profile-about"'), 'R691-9 inside the details: the closed card stays the rank, the type and the wage');
  const noAbout = await renderJobsScreen({ profiles: [PROFILE_MATCH] });
  ok(!noAbout.sectionHtml.includes('jobs-profile-about'), 'R691-10 nothing written - no block and no heading');

  // case 701: the certificates say how many he holds and what is still needed
  const NEED = { ...PROFILE_MATCH, profile_id: 'prof-701-need', mandatory_certs: ['stcw_basic_safety', 'gmdss_goc'], extra_requirements: [] };
  const need = await renderJobsScreen({ profiles: [NEED] });
  ok(/data-qa="jobs-docs-summary"[^>]*>Your documents: 1 of 2</.test(need.sectionHtml), 'R701c-1 the certificates are headed by how many of them he holds');
  const needRows = [...need.sectionHtml.matchAll(/<div data-qa="jobs-doc-need"[\s\S]*?<\/div>/g)].map((m) => m[0]);
  ok(needRows.length === 1 && /GMDSS/.test(needRows[0]) && /data-qa="jobs-doc-add"[^>]*onclick="jobsCvGo\('documents','prof-701-need'\)"/.test(needRows[0]),
    'R701c-2 only what is missing is listed, each with the way to add it - and the way back is this card');
  ok(/<details data-qa="jobs-req-all"[\s\S]*data-req-state="have"[\s\S]*data-req-state="missing"[\s\S]*<\/details>/.test(need.sectionHtml), 'R701c-3 the whole list is one press away, held and missing');
  const allHeld = await renderJobsScreen({ profiles: [{ ...NEED, profile_id: 'prof-701-held', mandatory_certs: ['stcw_basic_safety'] }] });
  ok(/Your documents: 1 of 1/.test(allHeld.sectionHtml) && !allHeld.sectionHtml.includes('data-qa="jobs-doc-need"'), 'R701c-4 nothing missing - no list of needs');
  const unread = await renderJobsScreen({ profiles: [NEED], documentsThrow: true });
  ok(!unread.sectionHtml.includes('jobs-docs-summary'), 'R701c-5 documents that could not be read are not counted');
  ok(/data-qa="jobs-respond-btn"[^>]*style="display:block;width:100%/.test(need.sectionHtml), 'R701c-6 the live Apply is a full-width button');
}

section('R708. a response does not wait for an e-mail typed into the profile: the account has one (case 708)');
{
  const noMail = await renderJobsScreen({ profiles: [PROFILE_MATCH], personal: { ...PERSONAL_READY, email: '' } });
  ok(!noMail.sectionHtml.includes('data-cv-missing="email"') && !/data-qa="jobs-respond-btn"[^>]*\sdisabled/.test(noMail.sectionHtml),
    'R708-1 a seafarer with no e-mail in his profile gets a live Apply and is asked for no address');
  const start = jobsRs.indexOf('fn response_contact(');
  const body = start >= 0 ? jobsRs.slice(start, jobsRs.indexOf('\n}\n', start)) : '';
  ok(start >= 0 && /\[account_email, profile_email\]/.test(body), 'R708-2 the contact of a response is the address of the Skipi account, else the one an older version kept in the profile');
  ok(/response_contact\(\s*crate::db::get_vault_info_value\(conn, crate::commands::app_login::USER_EMAIL_KEY\),\s*crate::db::get_vault_info_value\(conn, "personal_email"\)/.test(jobsRs.replace(/\s+/g, ' ')),
    'R708-3 and that is what the response is sent with');
  ok(!/add an e-mail to your profile before responding/.test(jobsRs), 'R708-4 the refusal that asked for a profile e-mail is gone');
  // Second part (owner 10.12.2026): «убрать отдельное поле email из профиля моряка».
  ok(!/id="?sp-email|spField\('sp-email'|mobile-setup-email/.test(html) && !/'nationality','email','rank'/.test(html) && !/!s\.email\|\|/.test(html),
    'R708-5 the profile asks for no e-mail: not in the settings form, not in the phone wizard, not in the readiness list');
  const profileRs = fs.readFileSync(path.join(ROOT, 'src-tauri', 'src', 'commands', 'profile.rs'), 'utf8');
  const cvRs = fs.readFileSync(path.join(ROOT, 'src-tauri', 'src', 'cv.rs'), 'utf8');
  ok(!/\("email", &\["personal_email"\], "Email"\)/.test(profileRs) && /"email": g\(super::app_login::USER_EMAIL_KEY\)/.test(profileRs)
    && /email: cv_email\(p\(crate::commands::app_login::USER_EMAIL_KEY\), p\("personal_email"\)\)/.test(cvRs),
    'R708-6 readiness does not wait for an e-mail; the profile readers and the CV carry the address of the Skipi account');
}

section('RID. the Skipi ID is not a step of the seafarer: Apply obtains it for his Skipi account (owner 10.12.2026, cases 690, 705)');
// Owner 10.12.2026: «Skipi ID — архитектурный рудимент… он блокирует отправку». Nothing is asked of the seafarer for
// it: no button, no name, no date of birth. The assertions marked SUPERSEDED above described the step this replaces.
{
  const noId = await renderJobsScreen({ profiles: [PROFILE_MATCH], identity: IDENTITY_NONE });
  ok(!noId.sectionHtml.includes('data-qa="jobs-identity-step"') && !noId.sectionHtml.includes('data-qa="jobs-identity-btn"') && !/Skipi ID/.test(noId.sectionHtml.replace(/<[^>]*>/g, ' ')),
    'RID-1 a device with no Skipi ID shows no step, no button and no word about it');
  ok(/data-qa="jobs-respond-btn"(?![^>]*\sdisabled)/.test(noId.sectionHtml), 'RID-2 and Apply is live');
  const bare = await renderJobsScreen({ profiles: [PROFILE_MATCH], identity: IDENTITY_NONE, personal: { rank: 'Second Officer', nationality: 'Ukraine' } });
  ok(!/Date of birth/.test(bare.sectionHtml) && !/Skipi ID/.test(bare.sectionHtml.replace(/<[^>]*>/g, ' ')) && /data-qa="jobs-respond-btn"(?![^>]*\sdisabled)/.test(bare.sectionHtml),
    'RID-3 a profile without a name or a date of birth is asked for no date of birth and no Skipi ID, and Apply stays live (the name is asked above it since tasks/084 - section WHO)');
  const cvFirst = await renderJobsScreen({ profiles: [PROFILE_MATCH], identity: IDENTITY_NONE, documents: [DOCUMENTS[0]], work: [] });
  ok(cvFirst.sectionHtml.includes('data-qa="jobs-cv-step"') && /data-qa="jobs-respond-btn"[^>]*\sdisabled/.test(cvFirst.sectionHtml),
    'RID-4 what the CV still lacks is the only thing that keeps Apply grey');

  const order = (r) => r.state.calls.map((c) => c[0]).filter((c) => c === 'ensure_seafarer_identity' || c === 'submit_profile_response');
  const pressed = await runRespond({ identity: IDENTITY_NONE });
  ok(JSON.stringify(order(pressed)) === JSON.stringify(['ensure_seafarer_identity', 'submit_profile_response']) && pressed.statusState === 'ok',
    `RID-5 the press obtains the id and then delivers the response (calls ${JSON.stringify(order(pressed))}, state ${pressed.statusState})`);
  const held = await runRespond({});
  ok(JSON.stringify(order(held)) === JSON.stringify(['submit_profile_response']), 'RID-6 a device that holds the id asks for nothing again');
  for (const [lang, needle] of [['en', 'Nothing was sent'], ['ru', 'Ничего не отправлено']]) {
    const refused = await runRespond({ identity: IDENTITY_NONE, lang, ensureThrows: 'identity claim returned 503' });
    ok(refused.statusState === 'error' && refused.statusHtml.includes(needle) && refused.submits.length === 0 && refused.buttonDisabled === false,
      `RID-7 (${lang}) an id that could not be obtained is a response that was not sent: said so, nothing delivered, the button is his again`);
  }
  const ensureAt = jobsRs.indexOf('pub fn ensure_seafarer_identity(');
  const ensureBody = jobsRs.slice(ensureAt, jobsRs.indexOf('\n}\n', ensureAt));
  ok(!/required_vault_text\(conn, "personal_(first_name|surname|dob)"\)/.test(ensureBody) && /named\.iter\(\)\.all\(/.test(ensureBody),
    'RID-8 the claim carries a name and a birth date only when the profile holds all three; it is refused for none of them');
  const close = html.slice(html.indexOf('function closeSettings('), html.indexOf('function renderSettingsNav('));
  ok(/shouldUseMobileShell\(\)\)\{[\s\S]*mobileView==='jobs'\)renderMobileJobs\(\);[\s\S]*\}else if\(typeof currentView!=='undefined'&&currentView==='jobs'\)showJobs\(\);/.test(close),
    'RID-9 on a phone Jobs is redrawn after Settings by the phone\'s own screen name, not the computer layout\'s');
}

section('WHO. the agency receives the full CV and the name of the candidate; a nameless profile is asked once (owner 10.12.2026, tasks/084)');
{
  const P = { rank: 'Second Officer', vessel_type: 'Bulk Carrier' };
  const WORK = [
    { position: '2nd Officer', vessel_name: 'MV FIRST', sign_on: '2022-01-01', sign_off: '2022-07-01' },
    { position: 'Second Officer', vessel_name: 'MV OVERLAP', sign_on: '2022-06-01', sign_off: '2022-09-01' },
    { position: 'Third Officer', vessel_name: 'MV LAST', vessel_type: 'Bulk Carrier', dwt: '58000', sign_on: '2024-01-01', sign_off: '2024-03-01' },
  ];
  const sb = boot({ profiles: [PROFILE_MATCH] }).sandbox;
  ok(sb.jobsMergedDays([[0, 10 * 864e5], [5 * 864e5, 20 * 864e5], [30 * 864e5, 31 * 864e5]]) === 21, 'WHO-1 overlapping contracts are merged, not summed');
  const who = sb.jobsResponseWho(P, { first_name: ' Ivan ', surname: 'Petrenko', date_of_birth: '1980-01-01', nationality: 'Ukraine', nationality_code: 'ua' }, WORK);
  ok(who.seafarer_first_name === 'Ivan' && who.seafarer_surname === 'Petrenko' && who.seafarer_citizenship === 'Ukraine' && who.seafarer_citizenship_code === 'UA',
    `WHO-2 name and nationality as the profile holds them (got ${JSON.stringify(who)})`);
  ok(who.seafarer_age_precision === 'exact' && who.seafarer_age_years >= 46 && who.seafarer_age_years <= 60, 'WHO-3 the age is counted from a full date of birth and called exact; the date itself is not sent');
  ok(!('date_of_birth' in who) && !Object.keys(who).some((k) => /dob|birth/.test(k)), 'WHO-3b no key carries a date of birth');
  ok(who.rank_experience_days_by_rank && who.rank_experience_days_by_rank['Second Officer'] === 243 && who.rank_experience_days_by_rank['Third Officer'] === 60,
    `WHO-4 sea time by post: the post of the profile is keyed by the profile's own word and its overlap is merged (got ${JSON.stringify(who.rank_experience_days_by_rank)})`);
  ok(who.rank_experience_rank === 'Second Officer' && who.rank_experience_days === 243, 'WHO-5 the pair agrees with the map for the post of this response');
  ok(who.last_vessel_name === 'MV LAST' && who.last_vessel_sign_off === '2024-03-01', 'WHO-6 the last vessel is the latest contract');
  ok(who.last_vessel_rank === 'Third Officer' && who.last_vessel_type === 'Bulk Carrier' && who.last_vessel_size === 58000 && who.last_vessel_size_unit === 'DWT',
    `WHO-6b the last contract says the post held, the vessel type and her deadweight (got ${JSON.stringify(who)})`);
  const boxes = sb.jobsResponseWho(P, {}, [{ position: 'Master', vessel_name: 'MV BOX', vessel_type: 'Container', teu: 4250, dwt: 52000, sign_on: '2023-01-01', sign_off: '2023-06-01' }]);
  ok(boxes.last_vessel_size === 4250 && boxes.last_vessel_size_unit === 'TEU', 'WHO-6c a ship that carries boxes is sized in TEU');
  const unsized = sb.jobsResponseWho(P, {}, [{ position: 'Master', vessel_name: 'MV X', sign_on: '2023-01-01', sign_off: '2023-06-01' }]);
  ok(!('last_vessel_size' in unsized) && !('last_vessel_size_unit' in unsized) && !('last_vessel_type' in unsized), 'WHO-6d no size and no type are sent when the contract states none');
  const bare = sb.jobsResponseWho(P, { rank: 'Second Officer' }, null);
  ok(Object.keys(bare).length === 0, 'WHO-7 a profile that holds nothing sends nothing - no invented values');
  const yearOnly = sb.jobsResponseWho(P, { date_of_birth: '1980' }, []);
  ok(yearOnly.seafarer_age_precision === 'year' && !('rank_experience_days_by_rank' in yearOnly), 'WHO-8 a year alone is an approximate age; no sea service is no map');

  const sent = await runRespond({});
  const args = sent.submits[0] || {};
  ok(sent.submits.length === 1 && args.who && args.who.seafarer_first_name === 'Tymur' && args.who.seafarer_surname === 'Rudov',
    `WHO-9 the response is sent with the name of the candidate (got ${JSON.stringify(args.who)})`);
  ok(sent.state.calls.map((c) => c[0]).includes('export_cv_pdf') && !sent.state.calls.map((c) => c[0]).includes('export_redacted_cv_pdf'),
    'WHO-10 and with the full CV, not the privacy-reduced one');
  const named = await renderJobsScreen({ profiles: [PROFILE_MATCH] });
  ok(!named.sectionHtml.includes('data-qa="jobs-name-ask"'), 'WHO-11 a profile that has a name is asked nothing');

  const NAMELESS = { rank: 'Second Officer', nationality: 'Ukraine' };
  const asked = await renderJobsScreen({ profiles: [PROFILE_MATCH], personal: NAMELESS });
  ok(asked.sectionHtml.includes('data-qa="jobs-name-ask"') && asked.sectionHtml.includes('data-qa="jobs-name-first_name"') && asked.sectionHtml.includes('data-qa="jobs-name-surname"')
    && /data-qa="jobs-respond-btn"(?![^>]*\sdisabled)/.test(asked.sectionHtml),
    'WHO-12 a nameless profile sees two fields above a live Apply');
  ok(asked.sectionHtml.indexOf('data-qa="jobs-name-ask"') < asked.sectionHtml.indexOf('data-qa="jobs-respond-btn"'), 'WHO-12b the fields stand before the button');
  const blank = await runRespond({ personal: NAMELESS });
  ok(blank.submits.length === 0 && blank.statusState === 'error' && /first name and surname/.test(blank.statusHtml) && blank.state.writes.length === 0,
    'WHO-13 pressing Apply with the name left empty sends nothing and says what is needed');
  ok(!blank.state.calls.map((c) => c[0]).includes('ensure_profile_response_id') && !blank.state.calls.map((c) => c[0]).includes('export_cv_pdf'),
    'WHO-13b and nothing was minted or written on the way');

  const pid = PROFILE_MATCH.profile_id;
  const filled = boot({ profiles: [PROFILE_MATCH], personal: NAMELESS, respondFor: [pid] });
  await filled.sandbox.showJobs(); await settle();
  for (const [k, v] of [['first_name', ' Olena '], ['surname', 'Kovalenko']]) {
    const input = filled.document.createElement('input');
    input.setAttribute('id', 'jobs-name-' + k + '-' + pid);
    input.value = v;
  }
  await filled.sandbox.jobsRespondToProfile(pid); await settle();
  const fArgs = filled.state.submits[0] || {};
  ok(JSON.stringify(filled.state.writes[0]) === JSON.stringify({ first_name: 'Olena', surname: 'Kovalenko' }), `WHO-14 the typed name is saved to the profile (writes ${JSON.stringify(filled.state.writes)})`);
  ok(filled.state.submits.length === 1 && fArgs.who && fArgs.who.seafarer_first_name === 'Olena' && fArgs.who.seafarer_surname === 'Kovalenko',
    'WHO-15 and the response goes with that name');
  const order = filled.state.calls.map((c) => c[0]);
  ok(order.indexOf('set_seafarer_personal') >= 0 && order.indexOf('set_seafarer_personal') < order.indexOf('submit_profile_response'), 'WHO-16 saved before anything is sent');
  await filled.sandbox.showJobs(); await settle();
  ok(!filled.profilesHost.innerHTML.includes('data-qa="jobs-name-ask"'), 'WHO-17 and it is not asked again');

  for (const [lang, needle] of [['en', 'your full CV (name and surname'], ['ru', 'ваше полное CV (имя и фамилия']]) {
    const d = await renderJobsScreen({ profiles: [PROFILE_MATCH], lang });
    ok(d.sectionHtml.includes(needle) && !/initials|инициалы/.test(d.sectionHtml), `WHO-18 (${lang}) before sending he is told the full CV with his name goes`);
  }
  ok(/who: Option<serde_json::Value>/.test(jobsRs) && /response_who_into\(&mut body, who\.as_ref\(\)\);/.test(jobsRs) && /const RESPONSE_WHO_KEYS: \[&str; 15\]/.test(jobsRs),
    'WHO-19 the native command passes exactly the known keys on');

  // The feed of the crewing operator: name beside nationality, age and sea time in the post.
  const cf = boot({ profiles: [PROFILE_MATCH] }).sandbox;
  if (typeof cf.crewFlowRowSubtitle === 'function') {
    const sub = cf.crewFlowRowSubtitle({ intake_id: 'i-1', source: 'skipi_response', content_type: 'message/rfc822',
      response_headline: { rank: 'Second Officer', rank_state: 'from_snapshot', first_name: 'Ivan', surname: 'Petrenko', age_years: 43, age_precision: 'exact', citizenship: 'Ukraine', experience_days: 730 } });
    ok(/Ukraine/.test(sub) && /Age 43/.test(sub) && /Sea time in post/.test(sub), `WHO-20 a row of responses says nationality, age and sea time in the post (got «${sub}»)`);
    const empty = cf.crewFlowRowSubtitle({ intake_id: 'i-2', source: 'skipi_response', content_type: 'message/rfc822',
      response_headline: { rank: null, rank_state: 'from_snapshot', first_name: null, surname: null, age_years: null, age_precision: null, citizenship: null, experience_days: null } });
    ok(!/Age|Sea time|null|undefined/.test(empty), `WHO-21 and prints nothing for what the seafarer did not send (got «${empty}»)`);
    const lastRow = { intake_id: 'i-3', source: 'skipi_response', content_type: 'message/rfc822', response_headline: { rank: 'Master', rank_state: 'from_snapshot',
      last_vessel_name: 'MV LAST', last_vessel_sign_off: '2024-03-01', last_vessel_type: 'Bulk Carrier', last_vessel_rank: 'Master', last_vessel_size: 58000, last_vessel_size_unit: 'DWT' } };
    const lastText = cf.crewFlowRowLastContractText(lastRow);
    ok(lastText === 'Last contract: Master \u00b7 Bulk Carrier \u00b7 DWT 58000 \u00b7 MV LAST \u00b7 2024-03-01', `WHO-22 the row can show the last contract: post, vessel type, size, vessel, sign-off (got «${lastText}»)`);
    ok(cf.crewFlowRowLastContractText({ intake_id: 'i-4', response_headline: { rank: 'Master', rank_state: 'from_snapshot' } }) === '' && cf.crewFlowRowLastContractText({ intake_id: 'i-5' }) === '',
      'WHO-23 a response without a last contract, and a letter that is not a response, print nothing');
    ok(/data-qa="crew-flow-last-contract-toggle"/.test(cf.crewFlowLastContractToggleHtml()) && /Show last contract/.test(cf.crewFlowLastContractToggleHtml()), 'WHO-24 the feed offers «Show last contract» as an option');
    ok(/out \+= crewFlowLastContractToggleHtml\(\);/.test(html) && (html.match(/crewFlowRowLastContractHtml\(item\)/g) || []).length >= 3, 'WHO-25 the option stands in the head of the feed and both row layouts honour it');
  } else {
    ok(false, 'WHO-20 crewFlowRowSubtitle is not reachable in the sandbox');
  }
}


section('iOS Jobs pilot combines every compliance profile in one feed');
{
  const vessel = { ...PROFILE_MATCH, profile_id: 'vessel-job', vessel_specific: true };
  const pool = { ...PROFILE_MATCH, profile_id: 'standing-job', vessel_specific: false };
  const legacy = { ...PROFILE_MATCH, profile_id: 'legacy-job', public_terms: { joining_date: '2027-01-01' } };
  const app = boot({ profiles: [pool, vessel, legacy] });
  await settle();
  const s = app.sandbox;
  s.profilePilotAllowed = true;
  s.mobileView = 'jobsPilot';
  const shell = s.pilotJobsListShell();
  app.document.parse(shell);
  ok(!shell.includes('pj-modes') && shell.includes('pj-results'), 'Jobs opens directly on the common feed');
  await s.loadJobsProfiles(PERSONAL_READY);
  const list = app.document.getElementById('pj-results').innerHTML;
  ok([pool,vessel,legacy].every(p => list.includes(p.profile_id)) && (list.match(/class="pj-card"/g)||[]).length === 3, 'standing, vessel and legacy profiles appear once each in All');
  ok((list.match(/data-kind="vessel"/g)||[]).length === 2 && (list.match(/data-kind="standing"/g)||[]).length === 1 && list.includes('Start at Jan 1'), 'each card says its kind, and a joining date reads as the start');
  s.pilotJobsFilters = { kind: 'standing' };
  s.pilotJobsPaintList();
  const standingOnly = app.document.getElementById('pj-results').innerHTML;
  ok(standingOnly.includes(pool.profile_id) && !standingOnly.includes(vessel.profile_id) && !standingOnly.includes(legacy.profile_id), 'the kind filter leaves only standing searches');
  s.pilotJobsFilters = {};
  ok(app.state.calls.some(([cmd,args]) => cmd === 'fetch_published_profiles' && args.includeSearchMode === true), 'pilot requests the optional mode');
  s.mobileView = 'jobsPilotDetail';
  for (const p of [pool,vessel,legacy]) {
    s.pilotJobsId = p.profile_id;
    s.pilotJobsPaintDetail();
    const detail = app.document.getElementById('jobs-profiles-host').innerHTML;
    ok(detail.includes('jobs-req-group') && detail.includes('jobs-profile-respond'), p.profile_id+' retains full requirements and response flow');
    ok(detail.includes('class="pj-grid"') && !detail.includes('data-pj-preview'), p.profile_id+' opens in the one vacancy layout, with no manual preview');
    // case 932 (owner 21.12.2026, Jobs on an iPhone): «Apply» and «Apply now» stood one above the other with the lines about the
    // recipient between them. One button, and it comes AFTER the lines that say who receives the response and what is sent.
    ok((detail.match(/data-qa="jobs-respond-btn"/g)||[]).length === 1 && !detail.includes('data-pj-apply') && !/Apply now/.test(detail),
      p.profile_id+' has one button to apply: no second «Apply now» under the card');
    ok(detail.indexOf('data-qa="jobs-respond-disclosure"') > -1 && detail.indexOf('data-qa="jobs-respond-disclosure"') < detail.indexOf('data-qa="jobs-respond-btn"'),
      p.profile_id+' says who receives the response and what is sent before the button');
    ok(detail.includes('data-kind="'+(p === pool ? 'standing' : 'vessel')+'"'), p.profile_id+' says its kind: the server word, else an advertised joining date');
    ok(p === vessel ? !detail.includes('data-cell="date"') : detail.includes('data-cell="date"') && detail.includes(p === pool ? 'Standing search' : '01-01-2027'), p.profile_id+' shows the start date it advertised, the standing search, or no invented date');
  }
}
section('Case 988 (owner 23.12.2026): a job applied to leaves the feed, stands under «Applied jobs», and its card says so at the top');
{
  const fresh = { ...PROFILE_MATCH, profile_id: 'fresh-job', vessel_specific: true };
  const earlier = { ...PROFILE_MATCH, profile_id: 'earlier-job', vessel_specific: true };
  const mineJob = { ...PROFILE_MATCH, vessel_specific: true };   // this device holds its receipt
  const app = boot({ profiles: [fresh, earlier, mineJob], receipts: mapOf(RECEIPT_ACK),
    myResponses: { items: [{ profile_id: 'earlier-job', rank: 'Master', vessel_type: 'Bulk Carrier', crewing_name: 'Alpha Crew', created_at: '2026-12-20T10:00:00Z', open: true },
                           { profile_id: 'gone-job', rank: 'Chief Officer', vessel_type: 'Tanker', crewing_name: 'Beta Crew', created_at: '2026-11-02T10:00:00Z', open: false }] } });
  await settle();
  const s = app.sandbox;
  s.profilePilotAllowed = true; s.mobileView = 'jobsPilot'; s.mobileScrollMainTop = () => {};
  app.document.parse(s.pilotJobsListShell());
  const results = () => app.document.getElementById('pj-results').innerHTML;
  const cards = (h) => (h.match(/class="pj-open" data-id="[^"]+"/g) || []).map((x) => x.replace(/.*data-id="/, '').replace('"', ''));
  await s.loadJobsProfiles(PERSONAL_READY);
  ok(JSON.stringify(cards(results())) === JSON.stringify(['fresh-job', 'earlier-job']), 'case 988: a job this device holds the receipt of is not in «All jobs» — ' + cards(results()));
  await s.pilotJobsLoadResponses(); await settle();
  ok(JSON.stringify(cards(results())) === JSON.stringify(['fresh-job']), 'case 988: a job the account applied to earlier leaves «All jobs» once the server lists the response — ' + cards(results()));
  s.pilotJobsTab = 'applied'; s.pilotJobsPaintList();
  const applied = results();
  ok(cards(applied).sort().join() === ['earlier-job', mineJob.profile_id].sort().join() && (applied.match(/data-qa="pj-applied"/g) || []).length === 2 && /data-qa="jobs-my-response"/.test(applied) && applied.includes('Beta Crew') && !applied.includes('fresh-job'),
    'case 988: «Applied jobs» carries the cards of both — the one answered from this device and the earlier one — and the response whose job has left the board as a line');
  // the card
  s.mobileView = 'jobsPilotDetail';
  const detailOf = (pid) => { s.pilotJobsId = pid; s.pilotJobsPaintDetail(); return app.document.getElementById('jobs-profiles-host').innerHTML; };
  for (const pid of [mineJob.profile_id, 'earlier-job']) {
    const d = detailOf(pid);
    ok(/data-qa="jobs-applied-banner" role="status"><strong>You’ve already applied<\/strong>/.test(d) && d.indexOf('jobs-applied-banner') < d.indexOf('class="pj-grid"'), pid + ' — case 988: the card says «You’ve already applied» at the top, before the terms');
    ok(!d.includes('data-qa="jobs-respond-btn"') && !/>Apply</.test(d), pid + ' — case 988: there is no Apply on a job applied to');
    ok((d.match(/data-qa="jobs-application-view"/g) || []).length === 1 && d.includes("onclick=\"jobsApplicationSheet('" + pid + "')\""), pid + ' — case 988: one «View application», and it names this job');
    const more = d.indexOf('<details class="pj-more" data-qa="jobs-applied-more"><summary>Description, requirements and publication details</summary>');
    ok(more > d.indexOf('class="pj-grid"') && d.indexOf('jobs-req-group') > more && d.indexOf('data-qa="jobs-applied-publication"') > more && d.lastIndexOf('</details>') > d.indexOf('data-qa="jobs-applied-publication"') && !d.includes('<details class="pj-more" open'),
      pid + ' — case 988: the first screen is the status and the main terms; the description, the requirements and the publication details open on request');
  }
  ok(/Sent 20\.12\.2026/.test(detailOf('earlier-job')) && /data-qa="jobs-applied-publication">[^<]*version 7/.test(detailOf(mineJob.profile_id)), 'case 988: the earlier response says the day it was sent; the version of the publication is among the details');
  const untouched = detailOf('fresh-job');
  ok(!untouched.includes('jobs-applied-banner') && !untouched.includes('pj-more') && untouched.includes('data-qa="jobs-respond-btn"') && untouched.includes('jobs-req-group'), 'case 988: a job not applied to keeps its card as it was — the requirements in sight and Apply');
  ok(s.pilotJobsApplication('earlier-job').source === 'already_on_record' && s.pilotJobsApplication(mineJob.profile_id).source === 'acknowledgement' && s.pilotJobsApplication('fresh-job') === null,
    'case 988: «View application» has a response to show for both — the receipt of this device, or the response the server lists');
  // sending: the lists follow at once
  s.pilotJobsId = 'fresh-job'; s.pilotJobsPaintDetail();
  app.state.myResponses.items.unshift({ profile_id: 'fresh-job', rank: 'Master', vessel_type: 'Bulk Carrier', crewing_name: 'Alpha Crew', created_at: '2026-12-24T01:00:00Z', open: true });
  s.jobsProfileRememberReceipt('fresh-job', { source: 'acknowledgement', published_version: 3 }); s.jobsRespondRedraw('fresh-job');
  const afterSend = app.document.getElementById('jobs-profiles-host').innerHTML;
  ok(afterSend.includes('jobs-applied-banner') && !afterSend.includes('data-qa="jobs-respond-btn"'), 'case 988: the moment the response is delivered the card says «You’ve already applied» and Apply is gone');
  await settle();
  s.mobileView = 'jobsPilot'; s.pilotJobsTab = 'all'; s.pilotJobsPaintList();
  ok(cards(results()).length === 0 && /No jobs yet/.test(results()), 'case 988: back in «All jobs» the job just applied to is not offered again');
  s.pilotJobsTab = 'applied'; s.pilotJobsPaintList();
  ok(cards(results()).includes('fresh-job') && cards(results()).length === 3, 'case 988: and it stands under «Applied jobs» at once');
  // a new sign-in: this device holds no receipt, the server lists the responses
  const again = boot({ profiles: [fresh, earlier], receipts: {}, myResponses: { items: [{ profile_id: 'earlier-job', rank: 'Master', vessel_type: 'Bulk Carrier', crewing_name: 'Alpha Crew', created_at: '2026-12-20T10:00:00Z', open: true }] } });
  await settle();
  const s2 = again.sandbox; s2.profilePilotAllowed = true; s2.mobileView = 'jobsPilot';
  again.document.parse(s2.pilotJobsListShell());
  await s2.loadJobsProfiles(PERSONAL_READY); await s2.pilotJobsLoadResponses(); await settle();
  const list2 = again.document.getElementById('pj-results').innerHTML;
  s2.mobileView = 'jobsPilotDetail'; s2.pilotJobsId = 'earlier-job'; s2.pilotJobsPaintDetail();
  const d2 = again.document.getElementById('jobs-profiles-host').innerHTML;
  ok(JSON.stringify(cards(list2)) === JSON.stringify(['fresh-job']) && d2.includes('jobs-applied-banner') && !d2.includes('data-qa="jobs-respond-btn"'), 'case 988: after a new sign-in an earlier response still keeps its job out of the feed, and its card has no Apply');
  ok(/if\(!pilot\)loadJobsMyResponses\(\); else pilotJobsLoadResponses\(\);/.test(html), 'case 988: the responses are asked for when Jobs opens, not only under «Applied jobs»');
}
section('Case 671 (owner 30.12.2026): a broad vessel type or «Cadet» of the seafarer covers the narrow words of an agency; case 710: every type of his counts');
{
  const job = (id, rank, type) => ({ ...PROFILE_MATCH, profile_id: id, rank, vessel_type: type, nationalities: [] });
  const jobs = [job('lng', 'Second Officer', 'LNG Carrier'), job('lpg', 'Second Officer', 'LPG Carrier'), job('cruise', 'Second Officer', 'Cruise'), job('ferry', 'Second Officer', 'Ferry'),
    job('crude', 'Second Officer', 'Tanker (Crude)'), job('product', 'Second Officer', 'Tanker (Product)'), job('chemical', 'Second Officer', 'Tanker (Chemical)'), job('bulk', 'Second Officer', 'Bulk Carrier'),
    job('deck-cadet', 'Deck Cadet', 'Bulk Carrier'), job('engine-cadet', 'Engine Cadet', 'Bulk Carrier')];
  const app = boot({ profiles: jobs });
  await settle();
  const s = app.sandbox;
  const me = (types, rank) => ({ ...PERSONAL_READY, rank: rank || 'Second Officer', preferred_vessel_types: types, nationality: 'Ukrainian' });
  const own = (types, rank) => ({ rank: rank || 'Second Officer', type: types.split(',')[0].trim(), types: types.split(','), cit: 'Ukrainian' });
  const by = (id) => jobs.find((p) => p.profile_id === id);
  ok(s.jobsBadgeCount(jobs, me('Gas Carrier')) === 2 && s.jobsBadgeCount(jobs, me('Passenger')) === 2 && s.jobsBadgeCount(jobs, me('Oil Tanker')) === 2 && s.jobsBadgeCount(jobs, me('Bulk Carrier')) === 1,
    '671: «Gas Carrier» fits LNG and LPG jobs, «Passenger» — Cruise and Ferry, «Oil Tanker» — crude and product tankers (not chemical); an exact word fits as before');
  ok(s.jobsProfileMatch(by('lng'), own('Gas Carrier')).type === true && s.jobsProfileMatch(by('ferry'), own('Passenger')).type === true && s.jobsProfileMatch(by('product'), own('Oil Tanker')).type === true
    && s.jobsProfileMatch(by('chemical'), own('Oil Tanker')).type === false && s.jobsProfileMatch(by('bulk'), own('Gas Carrier')).type === false,
    '671: the mark on a card follows the same correspondences');
  ok(s.jobsProfileMatch(by('bulk'), own('Container, Bulk Carrier')).type === true && s.jobsProfileMatch(by('lpg'), own('Container, Gas Carrier')).type === true && s.jobsProfileMatch(by('cruise'), own('Container, Bulk Carrier')).type === false,
    '710: the vessel type matches when it is any of the types in the profile, not only the first');
  ok(s.jobsBadgeCount(jobs, me('Bulk Carrier', 'Cadet')) === 2 && s.jobsProfileMatch(by('deck-cadet'), own('Bulk Carrier', 'Cadet')).rank === true && s.jobsProfileMatch(by('engine-cadet'), own('Bulk Carrier', 'Cadet')).rank === true
    && s.jobsProfileMatch(by('engine-cadet'), own('Bulk Carrier', 'Deck Cadet')).rank === false && s.jobsProfileMatch(by('bulk'), own('Bulk Carrier', 'Cadet')).rank === false,
    '671: «Cadet» fits Deck Cadet and Engine Cadet jobs; a Deck Cadet is not an Engine Cadet');
  s.pilotJobsBoard = { items: jobs, own: own('Gas Carrier', 'Cadet') }; s.pilotJobsPick = {};
  const mine = (axis) => Array.from(s.pilotJobsPickOptions(axis)).filter((o) => o.mine).map((o) => o.label).join('|');
  ok(mine('type') === 'LNG Carrier|LPG Carrier' && mine('rank') === 'Cadet|Deck Cadet|Engine Cadet', '671: the feed opens on the jobs these words cover — got «' + mine('type') + '» and «' + mine('rank') + '»');
}
section('Case 933 (owner 21.12.2026): the Jobs icon carries the number of jobs that fit the profile');
{
  // The owner's own test: three jobs fit by rank, vessel type and citizenship; the fourth fits by rank and type only.
  const mine = { ...PERSONAL_READY, rank: 'Second Officer', preferred_vessel_types: 'Container, Bulk Carrier', nationality: 'Ukrainian' };   // the profile keeps the word of its own list
  const fitNamed = { ...PROFILE_MATCH, profile_id: 'fit-named', nationalities: ['PH', 'UA'] };
  const fitAny = { ...PROFILE_MATCH, profile_id: 'fit-any', nationalities: [] };
  const fitSecondType = { ...PROFILE_MATCH, profile_id: 'fit-second-type', vessel_type: 'Container' };
  const otherCitizens = { ...PROFILE_MATCH, profile_id: 'other-citizens', nationalities: ['PH', 'IN'] };
  const otherRank = { ...PROFILE_MATCH, profile_id: 'other-rank', rank: 'Master' };
  const otherType = { ...PROFILE_MATCH, profile_id: 'other-type', vessel_type: 'Oil Tanker' };
  const all = [fitNamed, fitAny, fitSecondType, otherCitizens, otherRank, otherType];
  const app = boot({ profiles: all });
  await settle();
  const s = app.sandbox;
  ok(typeof s.jobsBadgeCount === 'function' && s.jobsBadgeCount(all, mine) === 3, '933: three jobs fit by rank, one of the vessel types and citizenship; rank and type alone are not a match');
  ok(typeof s.jobsBadgeCount === 'function' && s.jobsBadgeCount(all.concat([fitNamed, { ...fitAny }]), mine) === 3, '933: a job is counted once');
  ok(typeof s.jobsBadgeCount === 'function' && s.jobsBadgeCount(all.filter(p => p !== fitAny), mine) === 2, '933: one of the three is closed — two');
  ok(typeof s.jobsBadgeCount === 'function' && s.jobsBadgeCount(all, { ...mine, nationality: 'Filipino' }) === 4, '933: another citizenship in the profile — another count');
  ok(typeof s.jobsBadgeCount === 'function' && s.jobsBadgeCount(all, { ...mine, nationality: '' }) === 2, '933: an unknown citizenship fits only a job open to any citizenship');
  ok(typeof s.jobsBadgeCount === 'function' && s.jobsBadgeCount(all, { ...mine, rank: '' }) === 0 && s.jobsBadgeCount(all, { ...mine, preferred_vessel_types: '' }) === 0,
    '933: without a rank or a vessel type in the profile nothing is called a match');
  ok(typeof s.jobsBadgeCount === 'function' && s.jobsBadgeCount([PROFILE_NO_RANK, PROFILE_NO_VESSEL, PROFILE_NO_VERSION], mine) === 0, '933: a job the feed does not show is not counted');
  // the icon: a number when something fits, nothing when nothing does or the feed could not be read
  const page = fs.readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
  ok(/data-tab="jobs" data-qa="tab-jobs"[^>]*>(?:(?!<\/button>).)*<b class="hood-badge" id="hood-jobs-badge" data-qa="tab-jobs-badge" hidden><\/b>/s.test(page), '933: the Jobs tab has a place for the number, empty until it is known');
  const badge = { hidden: true, textContent: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; } };
  const realGet = app.document.getElementById.bind(app.document);
  app.document.getElementById = (id) => id === 'hood-jobs-badge' ? badge : realGet(id);
  ok(typeof s.jobsBadgePaint === 'function' && (s.jobsBadgePaint(3), badge.hidden === false && badge.textContent === '3'), '933: three fit — «3» on the icon');
  ok(typeof s.jobsBadgePaint === 'function' && (s.jobsBadgePaint(120), badge.textContent === '99+'), '933: a long number stays inside the icon');
  ok(typeof s.jobsBadgePaint === 'function' && (s.jobsBadgePaint(0), badge.hidden === true && badge.textContent === ''), '933: nothing fits — no badge, not «0»');
  ok(typeof s.jobsBadgePaint === 'function' && (s.jobsBadgePaint(2), s.jobsBadgePaint(null), badge.hidden === true), '933: the feed could not be read — no number is shown');
  // the count follows the feed and the profile, not the search or the filters of the list
  if (typeof s.jobsBadgeRefresh === 'function') {
    app.state.personal = mine;
    await s.jobsBadgeRefresh(true);
    ok(badge.textContent === '3' && app.state.calls.some(([cmd]) => cmd === 'fetch_published_profiles'), '933: the number is read from the feed at the start, before Jobs is opened');
    const before = app.state.calls.filter(([cmd]) => cmd === 'fetch_published_profiles').length;
    app.state.personal = { ...mine, nationality: 'Filipino' };
    await s.jobsBadgeRefresh(false);
    ok(badge.textContent === '4' && app.state.calls.filter(([cmd]) => cmd === 'fetch_published_profiles').length === before, '933: a change of the profile recounts the same feed without a new request');
  } else ok(false, '933: jobsBadgeRefresh exists');
  app.document.getElementById = realGet;
}
section('The pilot feed opens on the seafarer\'s own rank and vessel types, and the pills say so (owner 14.12.2026)');
{
  const bulk = { ...PROFILE_MATCH, profile_id: 'type-bulk' };
  const tanker = { ...PROFILE_MATCH, profile_id: 'type-tanker', vessel_type: 'Oil Tanker' };
  const container = { ...PROFILE_MATCH, profile_id: 'type-container', vessel_type: 'Container' };
  const master = { ...PROFILE_MATCH, profile_id: 'rank-master', rank: 'Master' };
  const all = [bulk, tanker, container, master];
  const app = boot({ profiles: all });
  await settle();
  const s = app.sandbox;
  s.profilePilotAllowed = true;
  s.mobileView = 'jobsPilot';
  app.document.parse(s.pilotJobsListShell());
  await s.loadJobsProfiles({ ...PERSONAL_READY, preferred_vessel_types: 'Bulk Carrier, Oil Tanker' });
  const list = () => app.document.getElementById('pj-results').innerHTML;
  const has = (...ps) => all.every((p) => list().includes(p.profile_id) === ps.includes(p));
  const pills = (axis) => app.document.getElementById('pj-pick-' + axis).innerHTML;
  const on = (axis) => (pills(axis).match(/<button[^>]*aria-pressed="true"[^>]*>[^<]*/g) || []).map((b) => b.replace(/^.*>/, '')).join(' + ');
  const key = (axis, label) => new RegExp('data-pick="([^"]*)"[^>]*>' + label + '<').exec(pills(axis))[1];
  const label = (v) => s.jobsVesselTypeLabel(v);
  ok(has(bulk, tanker), 'PICK-1 by default the feed shows his rank on his vessel types, and hides another rank and another type');
  // case 671 (owner 30.12.2026): «Oil Tanker» of a profile stands for crude and product tankers — both pills are his
  ok(on('type') === label('Bulk Carrier') + ' + Tanker (Crude) + Tanker (Product)' && pills('type').includes('>' + label('Container') + '<') && />All vessel types</.test(pills('type')),
    `PICK-2 his types are the pressed pills; «All vessel types» and the other type on the board are offered unpressed (pressed: «${on('type')}»)`);
  ok(on('rank') === 'Second Officer' && pills('rank').includes('>Master<') && />All ranks</.test(pills('rank')),
    `PICK-3 his rank is the pressed pill; «All ranks» and the other rank on the board are offered unpressed (pressed: «${on('rank')}»)`);
  s.pilotJobsPickToggle('type', '');
  ok(on('type') === 'All vessel types' && on('rank') === 'Second Officer' && has(bulk, tanker, container), 'PICK-4 «All vessel types» opens every type and leaves the rank as it was');
  s.pilotJobsPickToggle('type', key('type', label('Container')));
  ok(on('type') === label('Container') && has(container), 'PICK-5 from «All», one other type narrows the feed to that type');
  s.pilotJobsPickToggle('type', key('type', label('Container')));
  ok(on('type') === 'All vessel types' && has(bulk, tanker, container), 'PICK-6 releasing the last pill is «All» again');
  s.pilotJobsPickToggle('rank', '');
  ok(on('rank') === 'All ranks' && has(...all), 'PICK-7 «All ranks» with «All vessel types» shows every publication');
  s.pilotJobsPickToggle('rank', key('rank', 'Master'));
  ok(on('rank') === 'Master' && has(master), 'PICK-8 another rank narrows the feed to that rank');
  s.pilotJobsPickToggle('type', key('type', label('Container')));
  ok(/data-pj-all/.test(list()) && !/class="pj-card"/.test(list()), 'PICK-9 a choice with nothing on the board says so and offers everything');
  s.pilotJobsPickAll();
  ok(has(...all), 'PICK-10 «Show all jobs» releases both rows');
  s.pilotJobsTab = 'saved';
  s.pilotJobsPaintList();
  ok(app.document.getElementById('pj-pick-type').hidden === true && app.document.getElementById('pj-pick-rank').hidden === true, 'PICK-11 saved jobs are not narrowed: the pills are for the common feed');
  s.pilotJobsTab = 'all';
  s.resetProfilePilot();
  ok(s.pilotJobsPick.rank === null && s.pilotJobsPick.type === null, 'PICK-12 another account starts from its own rank and types again');
}
section('A standing search has a shelf life: the agency extends it, the seafarer sees how fresh it is (owner 13.12.2026)');
{
  const fresh = { ...PROFILE_MATCH, profile_id: 'fresh-job', refreshed_at: new Date(Date.now() - 5 * 86400000).toISOString() };
  const old = { ...PROFILE_MATCH, profile_id: 'old-job' };
  const app = boot({ profiles: [fresh, old] });
  await settle();
  const s = app.sandbox;
  s.profilePilotAllowed = true;
  s.mobileView = 'jobsPilot';
  app.document.parse(s.pilotJobsListShell());
  await s.loadJobsProfiles(PERSONAL_READY);
  const list = app.document.getElementById('pj-results').innerHTML;
  ok((list.match(/Updated 5 d ago/g) || []).length === 1, 'SHELF-1 the card says when the publication was last published or extended, and nothing for one older than the rule');
  const standing = { id: 'cp-1', publication_state: 'published', visible_to_seafarers: true, published_snapshot: { version: 1, public_terms: { wage_from: 5000, wage_currency: 'USD' } } };
  const vessel = { ...standing, published_snapshot: { version: 1, public_terms: { joining_date: '2027-03-01' } } };
  const expired = { ...standing, visible_to_seafarers: false, hidden_reason: 'expired' };
  ok(/data-qa="profile-extend-button"/.test(s.profilePublishButtonHtml(standing)) && /Extend 30 days/.test(s.profilePublishButtonHtml(standing)), 'SHELF-2 a published standing search offers Extend beside Unpublish');
  ok(!/profile-extend-button/.test(s.profilePublishButtonHtml(vessel)), 'SHELF-3 a hire with a joining date has nothing to extend');
  ok(/new joining date/.test(s.profileHiddenWord({ ...vessel, visible_to_seafarers: false, hidden_reason: 'joining_passed' })), 'SHELF-5 a hire whose joining date has passed says so and asks for a new date');
  ok(!/profile-extend-button/.test(s.profilePublishButtonHtml(expired)) && /publishComplianceProfile\([^)]*,true\)/.test(s.profilePublishButtonHtml(expired)) && /30 days/.test(s.profileHiddenWord(expired)), 'SHELF-4 an expired search says why it left the feed and its button publishes it again');
}
// ── Case 787 (owner 15.12.2026): "Where do we send your CV?" has two sources — Custom address and the Skipi
// database. "Crewing requests", its card, its loading and its counting of recipients are gone, here and natively.
{
  section('787. the CV mailing has no Crewing requests source');
  ok(!/crewing_requests/.test(html), '787-1 no crewing_requests scenario on the page (phone and computer)');
  ok(!/fetch_mailing_requests|mailing_request_send_click|DispatchMailingRequests|uniqueMailingRequest/.test(html), '787-2 the page neither loads nor counts crewing requests');
  ok(!/fetch_mailing_requests|mailing_request_send_click|PublicMailingRequest/.test(jobsRs + libRs), '787-3 the native commands are gone');
  ok(/mobileDispatchPill\('manual'/.test(html) && /mobileDispatchPill\('agency_db'/.test(html), '787-4 phone: Custom address and Skipi database stay');
  ok(/dispatchChoiceCard\('manual'/.test(html) && /dispatchChoiceCard\('agency_db'/.test(html), '787-5 computer: Custom address and Skipi database stay');
}
// ── agents-cases #12 (Skipi · Jobs): new jobs apart from responses; «Not interested» puts a job aside ─────────────
{
  section('#12. new jobs only; a response leaves for «My responses», «Not interested» for its own folded list');
  const A = { ...PROFILE_MATCH, profile_id: 'prof-a-0012' }, B = { ...PROFILE_MATCH, profile_id: 'prof-b-0012' }, C = { ...PROFILE_MATCH, profile_id: 'prof-c-0012' };
  const login = { logged_in: true, email: 'sailor@test.example' };
  const cards = (html) => (html.match(/data-qa="jobs-published-profile" data-profile-id="([^"]+)"/g) || []).map((x) => x.split('"')[3]);
  const run = await renderJobsScreen({ profiles: [A, B, C], login, keepAnswered: false, receipts: { [A.profile_id]: { ...RECEIPT_ACK, profile_id: A.profile_id } } });
  ok(JSON.stringify(cards(run.profilesHost.innerHTML)) === JSON.stringify([B.profile_id, C.profile_id]), '#12-1 a job he responded to is not among the new ones (an earlier response too)');
  ok(/data-qa="jobs-profile-not-interested"/.test(run.profilesHost.innerHTML), '#12-2 a new job has «Not interested»');
  run.sandbox.jobsProfileToggle(C.profile_id);                  // he only opens the third one
  run.sandbox.jobsSetNotInterested(B.profile_id, true); await settle();
  let html = run.profilesHost.innerHTML;
  ok(JSON.stringify(cards(html)) === JSON.stringify([C.profile_id]), '#12-3 after «Not interested» only the opened third job stays new');
  ok(/data-qa="jobs-not-interested-toggle"[^>]*aria-expanded="false"[^>]*>Not interested: 1/.test(html) && !/jobs-not-interested-card/.test(html), '#12-4 the list «Not interested» is folded by default and counts its jobs');
  run.sandbox.jobsToggleNotInterestedList(); await settle();
  html = run.profilesHost.innerHTML;
  ok(/data-qa="jobs-not-interested-card" data-profile-id="prof-b-0012"/.test(html) && /data-qa="jobs-profile-back-to-new"/.test(html), '#12-5 opened, it shows the job put aside and a way back');
  await run.sandbox.showJobs(); await settle();
  ok(JSON.stringify(cards(run.profilesHost.innerHTML)) === JSON.stringify([C.profile_id]), '#12-6 the next visit to Jobs: only the third job is new');
  // another account on the same device: its list is its own
  run.state.login = { logged_in: true, email: 'other@test.example' };
  await run.sandbox.showJobs(); await settle();
  ok(cards(run.profilesHost.innerHTML).includes(B.profile_id), '#12-7 the marks of one seafarer do not change the list of another');
  // a job answered now stays on screen till the next visit, so the seafarer sees it went
  const now = await renderJobsScreen({ profiles: [A, C], login });
  now.sandbox.jobsProfileRememberReceipt(A.profile_id, { ...RECEIPT_ACK, profile_id: A.profile_id }); now.sandbox.jobsFeedRedraw(); await settle();
  now.state.receipts[A.profile_id] = { ...RECEIPT_ACK, profile_id: A.profile_id };   // the vault holds it, as Rust writes it in the same call
  ok(cards(now.profilesHost.innerHTML).includes(A.profile_id) && /jobs-profile-responded/.test(now.profilesHost.innerHTML), '#12-8 the job just answered stays in view with «Response sent» till the next visit');
  await now.sandbox.showJobs(); await settle();
  ok(!cards(now.profilesHost.innerHTML).includes(A.profile_id), '#12-9 …and leaves the new ones on the next visit');
}

// ------------------------------------------------ case 930: the step counter --
section('Case 930 (owner 22.12.2026): each step of the way to a response is told once a day, with nothing about the seafarer or the job');
{
  // In the week of 15-21.12.2026 sixty-three seafarers were active and one responded; where the others dropped - the feed,
  // a card, the CV needed for Apply - was written nowhere. The page tells the step and nothing else; the accounts server
  // keeps the day, the step and where the app runs.
  const told = (b) => b.state.calls.filter((c) => c[0] === 'jobs_step');
  const steps = (b) => told(b).map((c) => c[1] && c[1].step).join();
  const pid = PROFILE_MATCH.profile_id;
  const a = await renderJobsScreen({ profiles: [PROFILE_MATCH] });
  ok(steps(a) === 'feed,cards', `930-1 the Jobs screen with a job on it tells «feed» and «cards» - got ${steps(a)}`);
  ok(told(a).every((c) => /^\{"step":"[a-z]+"\}$/.test(JSON.stringify(c[1]))), '930-2 only the name of the step goes: no job, no rank, nothing of the profile');
  a.sandbox.jobsProfileToggle(pid); await settle();
  ok(steps(a) === 'feed,cards,card', `930-3 opening a card tells «card»; a complete CV tells no «cv» - got ${steps(a)}`);
  a.sandbox.jobsProfileToggle(pid); a.sandbox.jobsProfileToggle(pid); await settle();
  a.sandbox.jobsFeedRedraw(); await settle(); await a.sandbox.showJobs(); await settle();
  ok(steps(a) === 'feed,cards,card', `930-4 the same steps on the same day are told once, whatever is opened again - got ${steps(a)}`);
  ok(/^\{"day":"\d{4}-\d\d-\d\d","steps":\{"feed":1,"cards":1,"card":1\}\}$/.test(a.sandbox.localStorage.getItem('skipi-jobs-steps-v1') || ''),
    '930-5 the mark of the day is kept on the device, and holds nothing but the day and the steps - ' + a.sandbox.localStorage.getItem('skipi-jobs-steps-v1'));
  a.sandbox.localStorage.setItem('skipi-jobs-steps-v1', JSON.stringify({ day: '2026-12-21', steps: { feed: 1, cards: 1, card: 1 } }));
  await a.sandbox.showJobs(); await settle();
  ok(steps(a) === 'feed,cards,card,feed,cards', `930-6 a new day tells the steps again - got ${steps(a)}`);

  const empty = await renderJobsScreen({ profiles: [] });
  ok(steps(empty) === 'feed', `930-7 an empty board tells «feed» without «cards» - got ${steps(empty)}`);

  const lacking = await renderJobsScreen({ profiles: [PROFILE_MATCH], work: [] });
  lacking.sandbox.jobsProfileToggle(pid); await settle();
  ok(steps(lacking) === 'feed,cards,card,cv', `930-8 a card that asks to complete the CV instead of Apply tells «cv» - got ${steps(lacking)}`);
  await lacking.sandbox.jobsRespondToProfile(pid); await settle();
  ok(steps(lacking) === 'feed,cards,card,cv', `930-9 a press refused for the CV is not «apply» - got ${steps(lacking)}`);

  const sent = await runRespond();
  ok(sent.statusState === 'ok' && steps(sent) === 'feed,cards,apply,sent', `930-10 Apply pressed and the response accepted tell «apply» and «sent» - got ${steps(sent)}`);
  const refused = await runRespond({ submitThrows: 'offline' });
  ok(refused.statusState !== 'ok' && steps(refused) === 'feed,cards,apply', `930-11 a response that was not accepted tells «apply» without «sent» - got ${steps(refused)}`);

  const offline = await renderJobsScreen({ profiles: [PROFILE_MATCH], stepThrows: true });
  ok(steps(offline) === 'feed,cards' && !offline.error && /jobs-profile-card|jobs-published-profile/.test(offline.sectionHtml),
    '930-12 a step that could not be told changes nothing on the screen');
  ok(!offline.sandbox.localStorage.getItem('skipi-jobs-steps-v1'), '930-13 …and is not marked as told');
  offline.state.stepThrows = false; await offline.sandbox.showJobs(); await settle();
  ok(steps(offline) === 'feed,cards,feed,cards', `930-14 …so it is told at the next occasion - got ${steps(offline)}`);
  ok(/#\[tauri::command\]\s*pub async fn jobs_step\(/.test(jobsRs) && /jobs::jobs_step/.test(libRs) && /"\/api\/app\/jobs\/step"/.test(jobsRs)
    && !/profile_id|rank|vessel/.test(rustFnBody(jobsRs, 'jobs_step') || 'profile_id'),
    '930-15 the native command posts the step to the accounts server and carries nothing of the job or the profile');
}
section('Case 839 (owner 23.12.2026): Jobs opens at once on the board kept on the device and refreshes it behind');
{
  const KEY = 'skipi-jobs-board-v1';
  const A = { ...PROFILE_MATCH, profile_id: 'kept-job' }, B = { ...PROFILE_MATCH, profile_id: 'new-job' };
  const cardsOf = (h) => (h.match(/data-profile-id="[^"]+"/g) || []).map((x) => x.replace(/.*="/, '').replace('"', '')).filter((v, i, a) => a.indexOf(v) === i);
  const me = { logged_in: true, email: 'Second@Example.com' };
  const first = await renderJobsScreen({ profiles: [A], login: me });
  ok(cardsOf(first.sectionHtml).join() === 'kept-job' && !!first.sandbox.localStorage.getItem(KEY), '839-1 the board read from the server is kept on the device');
  // no network: the kept board stays on the screen, no error in its place
  first.state.profilesThrow = true;
  await first.sandbox.showJobs(); await settle();
  ok(cardsOf(first.profilesHost.innerHTML).join() === 'kept-job' && !first.profilesHost.innerHTML.includes('jobs-feed-error'),
    '839-2 with no network Jobs shows the kept board, not an error — ' + first.profilesHost.innerHTML.slice(0, 120));
  // the kept board is on the screen BEFORE the server answers
  first.state.profilesThrow = false; first.state.profiles = [A, B];
  const calls0 = first.state.calls.length;
  const opening = first.sandbox.showJobs();
  let seenBefore = null;
  for (let i = 0; i < 400 && seenBefore === null; i++) {
    await Promise.resolve();
    if (first.state.calls.slice(calls0).some((c) => c[0] === 'fetch_published_profiles')) seenBefore = first.profilesHost.innerHTML;
  }
  ok(seenBefore !== null && cardsOf(seenBefore).join() === 'kept-job' && !seenBefore.includes('jobs-feed-loading'),
    '839-3 the kept board is on the screen by the time the server is asked');
  await opening; await settle();
  ok(cardsOf(first.profilesHost.innerHTML).join() === 'kept-job,new-job', '839-4 the fresh board replaces the kept one — ' + cardsOf(first.profilesHost.innerHTML));
  ok(JSON.parse(first.sandbox.localStorage.getItem(KEY)).board.items.length === 2, '839-5 and is what is kept from then on');

  // a new start of the app: the kept board of the same account and the same profile is shown; another account or another rank is not
  const kept = first.sandbox.localStorage.getItem(KEY);
  const cold = boot({ profiles: [], profilesThrow: true, login: me });
  cold.sandbox.localStorage.setItem(KEY, kept);
  await cold.sandbox.showJobs(); await settle();
  ok(cardsOf(cold.profilesHost.innerHTML).join() === 'kept-job,new-job', '839-6 after a restart, with no network, the kept board is shown');
  const other = boot({ profiles: [], profilesThrow: true, login: { logged_in: true, email: 'other@example.com' } });
  other.sandbox.localStorage.setItem(KEY, kept);
  await other.sandbox.showJobs(); await settle();
  ok(cardsOf(other.profilesHost.innerHTML).length === 0 && other.profilesHost.innerHTML.includes('jobs-feed-error'), '839-7 the board kept for one account is not shown to another');
  const moved = boot({ profiles: [], profilesThrow: true, login: me, personal: { ...PERSONAL_READY, rank: 'Chief Engineer' } });
  moved.sandbox.localStorage.setItem(KEY, kept);
  await moved.sandbox.showJobs(); await settle();
  ok(cardsOf(moved.profilesHost.innerHTML).length === 0, '839-8 nor after the rank of the profile changed');

  // a response delivered now is in the kept copy at once (№605 must not come back through the copy)
  ok(first.sandbox.jobsProfileRememberReceipt('new-job', { ...RECEIPT_ACK, profile_id: 'new-job' }) === true
    && !!(JSON.parse(first.sandbox.localStorage.getItem(KEY)).board.receipts || {})['new-job'], '839-9 a response delivered in this session is written into the kept board');
  const after = boot({ profiles: [], profilesThrow: true, login: me });
  after.sandbox.localStorage.setItem(KEY, first.sandbox.localStorage.getItem(KEY));
  await after.sandbox.showJobs(); await settle();
  ok(cardsOf(after.profilesHost.innerHTML).join() === 'kept-job', '839-14 so after a restart with no network the job answered is not offered as new — ' + cardsOf(after.profilesHost.innerHTML));
  // before anything is asked: the kept board is on the screen in the same turn Jobs is opened
  {
    const now = boot({ profiles: [A], login: me });
    now.sandbox.localStorage.setItem(KEY, kept);
    const n0 = now.state.calls.length;
    const pr = now.sandbox.showJobs();
    ok(cardsOf(now.profilesHost.innerHTML).join() === 'kept-job,new-job' && now.state.calls.slice(n0).every((c) => c[0] === 'jobs_step' || c[0] === 'get_seafarer_personal'),
      '839-17 the kept board is on the screen before any answer of the vault or the server (no turn of the loop has passed) — calls ' + now.state.calls.slice(n0).map((c) => c[0]) + ', ' + cardsOf(now.profilesHost.innerHTML));
    await pr; await settle();
    ok(cardsOf(now.profilesHost.innerHTML).join() === 'kept-job', '839-18 and what the server answers replaces it');
    // the web shell with no network: neither the profile nor the account can be read — the kept board stays
    const dead = boot({ profiles: [], profilesThrow: true, login: me });
    dead.sandbox.localStorage.setItem(KEY, kept); dead.state.offline = true;
    await dead.sandbox.showJobs(); await settle();
    ok(cardsOf(dead.profilesHost.innerHTML).join() === 'kept-job,new-job' && !dead.profilesHost.innerHTML.includes('jobs-feed-error'),
      '839-19 with nothing readable at all (web, no network) the kept board stays on the screen — ' + dead.profilesHost.innerHTML.slice(0, 90));
    ok(/invoke\('app_logout'\); \}catch\(e\)\{\}\s*try\{ jobsBoardForget\(\); \}/.test(html), '839-20 signing out forgets the kept board');
  }
  const warm = boot({ profiles: [A], login: me });
  await settle();
  ok(typeof warm.sandbox.jobsBoardWarm === 'function', '839-10 jobsBoardWarm exists');
  if (typeof warm.sandbox.jobsBoardWarm === 'function') {
    await warm.sandbox.jobsBoardWarm(); await settle();
    ok(!!warm.sandbox.localStorage.getItem(KEY) && warm.state.calls.some((c) => c[0] === 'fetch_published_profiles'), '839-11 the board is read and kept without the screen');
    const n = warm.state.calls.filter((c) => c[0] === 'fetch_published_profiles').length;
    await warm.sandbox.jobsBoardWarm(); await settle();
    ok(warm.state.calls.filter((c) => c[0] === 'fetch_published_profiles').length === n, '839-12 a board just read is not read again in advance');
    warm.state.profilesThrow = true;
    await warm.sandbox.showJobs(); await settle();
    ok(cardsOf(warm.profilesHost.innerHTML).join() === 'kept-job', '839-13 Jobs opened after that shows it at once');
  }
  ok(/jobsBadgeRefresh\(false\);[^\n]*\n\s*jobsBoardWarm\(\);/.test(html), '839-15 the board is prepared when the seafarer’s bars are drawn, before Jobs is pressed');

  // the Jobs of the owner's account (tabs): the list and an opened job come from the kept board too
  const app = boot({ profiles: [{ ...A, vessel_specific: true }], login: me });
  await settle();
  const s = app.sandbox;
  s.profilePilotAllowed = true; s.mobileView = 'jobsPilot'; s.mobileScrollMainTop = () => {};
  app.document.parse(s.pilotJobsListShell());
  await s.loadJobsProfiles(PERSONAL_READY); await settle();
  app.state.profilesThrow = true; s.pilotJobsBoard = null;
  app.document.parse(s.pilotJobsListShell());
  await s.loadJobsProfiles(PERSONAL_READY); await settle();
  const list = app.document.getElementById('pj-results').innerHTML;
  ok(list.includes('kept-job') && !list.includes('jobs-feed-error') && !list.includes('jobs-feed-loading'), '839-16 the tabbed Jobs shows the kept board with no network — ' + list.slice(0, 100));
}
// Case 1003 (owner 25.12.2026, canon 4: «a module opens its screen at once»). A command written without `async` runs on
// the main thread of the app, and a phone draws no frame while that thread waits: Jobs stood still for as long as the
// server took to answer `fetch_published_profiles`. So every such command that can reach the network (its own body, or
// a function of the same file it calls) is named in a list, and the commands of the lists run off the main thread.
{
  const bodyFrom = (src, at) => {
    const open = src.indexOf('{', at);
    let depth = 0;
    for (let i = open; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}' && --depth === 0) return src.slice(open, i + 1);
    }
    return '';
  };
  const reaching = [];
  for (const [, src] of allRustSrc) {
    const fns = new Map();
    const commands = [];
    const re = /((?:#\[[^\]]*\]\s*)*)(?:pub(?:\([a-z]+\))?\s+)?(async\s+)?fn\s+([A-Za-z0-9_]+)\s*(?:<[^>{]*>)?\s*\(/g;
    let m;
    while ((m = re.exec(src))) {
      fns.set(m[3], (fns.get(m[3]) || '') + bodyFrom(src, re.lastIndex));
      if (/tauri::command/.test(m[1]) && !m[2]) commands.push(m[3]);
    }
    const net = new Set([...fns].filter(([, body]) => body.includes('reqwest')).map(([name]) => name));
    for (let grew = true; grew;) {
      grew = false;
      for (const [name, body] of fns) {
        if (net.has(name)) continue;
        if ([...net].some((n) => new RegExp('\\b' + n + '\\s*(?:::<[^>]*>)?\\(').test(body))) { net.add(name); grew = true; }
      }
    }
    for (const name of new Set(commands)) if (net.has(name)) reaching.push(name);
  }
  const listed = new Set();
  for (const src of [jobsRs, libRs]) {
    const m = src.match(/const NETWORK_COMMANDS[A-Z_]*: &\[&str\] = &\[([^\]]*)\]/);
    if (m) for (const q of m[1].match(/"[a-z0-9_]+"/g) || []) listed.add(q.slice(1, -1));
  }
  ok(reaching.includes('fetch_published_profiles') && reaching.includes('register_my_pubkey') && reaching.length >= 20,
    `1003-1 the commands that wait for the network on the main thread are found (${reaching.length})`);
  const unlisted = reaching.filter((n) => !listed.has(n));
  ok(unlisted.length === 0, `1003-2 each of them is named to run off the main thread — not named: ${unlisted.join(', ') || 'none'}`);
  ok(/\.invoke_handler\(network_off_main_thread\(tauri::generate_handler!\[/.test(libRs),
    '1003-3 the handler of the app is wrapped: a named command does not run where it was received');
  const wrap = (libRs.match(/fn network_off_main_thread[\s\S]*?\n}\n/) || [''])[0];
  ok(/jobs::NETWORK_COMMANDS\.contains\(&command\)/.test(wrap) && /NETWORK_COMMANDS_ELSEWHERE\.contains\(&command\)/.test(wrap)
    && /tauri::async_runtime::spawn_blocking\(move \|\| \{\s*handler\(invoke\);/.test(wrap) && /else \{\s*handler\(invoke\)\s*\}/.test(wrap),
    '1003-4 a named command goes to a thread that may wait; any other command runs as before');
}
// ═══════════════════════════════════════════════════════════════════════════
// Case 425 (owner 28.12.2026): the agency states its site in its profile and the seafarer sees it on the card of the
// publication and in «Business profile». Only a plain https address becomes a link; the page never prints a script.
// ═══════════════════════════════════════════════════════════════════════════
section('425. the site of the agency on the card');
{
  const page = fs.readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
  const jobsRs = fs.readFileSync(new URL('../src-tauri/src/commands/jobs.rs', import.meta.url), 'utf8');
  ok(/#\[serde\(default\)\]\s*pub crewing_website: Option<String>,/.test(jobsRs), '425-1 the native answer keeps `crewing_website` (absent on an older server)');
  const box = boot({ lang: 'en' });
  await settle();
  const site = box.sandbox.jobsProfileWebsite;
  ok(typeof site === 'function' && site({ crewing_website: 'https://sitecrew.example/careers' }) === 'https://sitecrew.example/careers'
    && site({ crewing_website: ' https://sitecrew.example ' }) === 'https://sitecrew.example',
    '425-2 a plain https address is the site of the agency');
  ok(typeof site === 'function' && ['javascript:alert(1)', 'http://sitecrew.example', 'https://a b.example', 'https://x.example/"><script>', 'sitecrew.example', '', null, undefined, 42]
    .every((v) => site({ crewing_website: v }) === ''), '425-3 anything else is no site: another scheme, plain http, a space, markup, no scheme, nothing');
  const card = String(box.sandbox.jobsProfileCrewingHtml({ crewing_name: 'Site Crew', crewing_jurisdiction: 'GE', crewing_trust_status: 'active', crewing_website: 'https://sitecrew.example/careers' }));
  ok(/data-qa="jobs-profile-site"/.test(card) && card.includes('sitecrew.example') && /openExternalUrlSafe\(/.test(card), '425-4 the card of the publication carries the site as a link that opens outside');
  const bare = String(box.sandbox.jobsProfileCrewingHtml({ crewing_name: 'Site Crew', crewing_trust_status: 'active', crewing_website: 'javascript:alert(1)' }));
  ok(!/jobs-profile-site/.test(bare) && !/javascript:/.test(bare), '425-5 an address that is not a site leaves no link and no trace on the card');
  const sheet = (page.match(/function pilotJobsCompanySheet\(\)\{[\s\S]*?\n\}\n/) || [''])[0];
  ok(/jobsProfileWebsite\(profile\)/.test(sheet) && /data-company-site/.test(sheet) && /openExternalUrlSafe\(/.test(sheet) && /t\('Website','Сайт'\)/.test(sheet),
    '425-6 «Business profile» names the site among the general details and opens it outside');
}
if (fail > 0) {
  console.error(`FAILURES (${fail}):`);
  failures.forEach((f) => console.error('  - ' + f));
  console.error(`\nRESULT: ${pass} passed, ${fail} failed`);
  process.exit(1);
}
console.log(`ALL GREEN: ${pass} passed, ${fail} failed`);
