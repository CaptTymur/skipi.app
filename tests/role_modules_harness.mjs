// tasks/018 — one app, modules by account role. Static contract of the role shell:
// the login no longer refuses crewing/broker, the role reaches the frontend, and the
// role module sets match the owner's sheet (case №208).
import fs from 'node:fs';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
const rust = fs.readFileSync(new URL('../src-tauri/src/commands/app_login.rs', import.meta.url), 'utf8');

assert.ok(!/sign in with the Skipi (Broker|Crewing) app/i.test(rust), 'login must not send other roles to another app');
assert.ok(/"role": role,/.test(rust) && /"profile_mismatch": profile_mismatch/.test(rust), 'app_login reports role and profile_mismatch');

const m = html.match(/var ROLE_MODULES=\{[\s\S]*?\n\};/);
assert.ok(m, 'ROLE_MODULES is declared');
const ctx = {};
vm.runInNewContext(m[0].replace('var ROLE_MODULES', 'ROLE_MODULES'), ctx);
const keys = (role) => Array.from(ctx.ROLE_MODULES[role], (x) => x.k);
assert.deepEqual(Array.from(Object.keys(ctx.ROLE_MODULES)), ['crewing', 'broker'], 'seafarer keeps its own shell');
// Owner 25.11.2026: crewing is Crew Flow, Compliance Profile, Seafarers DB for now; Vessel DB stays;
// Documents is not a tab (a viewer opened from inside), Port DB is not built yet.
assert.deepEqual(keys('crewing'), ['crewflow', 'compliance', 'seafarers', 'vessels']);
// tasks/031: the chartering workplace is the module @skipi/chartering (Bazar lives inside it).
assert.deepEqual(keys('broker'), ['chartering', 'vessels', 'ports', 'apps']);
for (const role of ['crewing', 'broker']) {
  for (const mod of ctx.ROLE_MODULES[role]) {
    assert.ok(mod.ru && mod.en, `${role}/${mod.k} has both labels`);
    if (mod.view) assert.ok(['vessels', 'ports', 'apps'].includes(mod.view), `${role}/${mod.k} opens an existing role-neutral view`);
  }
}
// Crew Flow is the pilot's module (skipi-crewing), carried over — owner 25.11.2026: «это совершенно
// не то что мы сделали в крюинг пилот». It works through the one Skipi sign-in, never a stub.
{
  const crewflow = Array.from(ctx.ROLE_MODULES.crewing).find((x) => x.k === 'crewflow');
  assert.equal(crewflow.live, 'crewflow');
  assert.ok(/CREWING PILOT MODULES START/.test(html) && /CREWING PILOT MODULES END/.test(html), 'the pilot code is carried over as one marked block');
  for (const fn of ['renderCrewFlowView', 'renderCrewFlowTree', 'renderCrewFlowDetail', 'crewFlowActionsHtml', 'pilotLoadQueue', 'crewFlowMount']) {
    assert.ok(new RegExp('\\nfunction ' + fn + '\\(|\\nasync function ' + fn + '\\(').test(html), `${fn} is present`);
  }
  assert.ok(!/crewing_flow_overview/.test(html), 'the simplified list of the first attempt is gone');
  assert.ok(/invoke\('crewing_connection'\)/.test(html), 'the workspace is named through the one Skipi sign-in');
  assert.ok(!/\.bearer_token|bearer_token\s*:/.test(html.slice(html.indexOf('CREWING PILOT MODULES START'), html.indexOf('CREWING PILOT MODULES END'))), 'the screen never handles a credential');
  const cmd = fs.readFileSync(new URL('../src-tauri/src/commands/crewing.rs', import.meta.url), 'utf8');
  const intake = fs.readFileSync(new URL('../src-tauri/src/commands/crewing_intake.rs', import.meta.url), 'utf8');
  const lib = fs.readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
  assert.ok(/crewing::crewing_connection,/.test(lib), 'the connection command is registered');
  assert.ok(/commands::crewing_intake::crewing_intake_candidate_list,/.test(lib) && /commands::crewing_intake::crewing_intake_candidate_get,/.test(lib), 'the pilot commands are registered');
  assert.ok(/crewing::live_connection\(state\)/.test(intake), 'the pilot commands take the live connection of the sign-in');
  assert.ok(/\/api\/app\/login\/skipi-account/.test(cmd) && !/"password"/.test(cmd), 'one sign-in: no second password is ever sent');
  assert.ok(/"create_if_missing": false/.test(cmd), 'this app never creates a workspace');
  // The pilot's fit rule, extracted and exercised: a percentage only for a decided, applicable, fresh count.
  const fn = html.match(/\nfunction crewFlowMatchShare\(row\) \{[\s\S]*?\n\}/)[0];
  const share = vm.runInNewContext('(' + fn.replace('function crewFlowMatchShare', 'function') + ')');
  assert.equal(share({ met: 7, missing: 2, unconfirmed: 1, total: 10, applicability: 'applicable' }).pct, 70);
  assert.equal(share({ met: 10, missing: 0, unconfirmed: 0, total: 10 }).reason, 'complete');
  assert.equal(share({ met: 7, missing: 2, unconfirmed: 1, total: 10, applicability: 'unknown' }).pct, null);
  assert.equal(share({ met: 7, missing: 2, unconfirmed: 1, total: 10, applicability: 'not_applicable' }).pct, null);
  assert.equal(share({ met: 7, missing: 2, unconfirmed: 1, total: 10, stale: true }).pct, null);
  assert.equal(share({ met: 7, missing: 2, unconfirmed: 0, total: 10 }).pct, null);
  assert.equal(share({ met: 0, missing: 0, unconfirmed: 0, total: 0 }).pct, null);
  // Compliance Profile is the pilot's module too (second in the owner's order): the list of the
  // workspace's profiles on the left, a profile or its form on the right.
  const compliance = Array.from(ctx.ROLE_MODULES.crewing).find((x) => x.k === 'compliance');
  assert.equal(compliance.live, 'compliance');
  for (const fn of ['renderComplianceProfilesTree', 'renderComplianceProfileDetail', 'renderComplianceProfileForm', 'saveComplianceProfile', 'publishComplianceProfile', 'crewComplianceMount']) {
    assert.ok(new RegExp('\\nfunction ' + fn + '\\(|\\nasync function ' + fn + '\\(').test(html), `${fn} is present`);
  }
  const comp = fs.readFileSync(new URL('../src-tauri/src/commands/crewing_compliance.rs', import.meta.url), 'utf8');
  for (const c of ['fetch_compliance_profiles', 'create_compliance_profile', 'update_compliance_profile', 'archive_compliance_profile']) {
    assert.ok(new RegExp('commands::crewing_compliance::' + c + ',').test(lib), `${c} is registered`);
    assert.ok(new RegExp('pub async fn ' + c + '\\(').test(comp), `${c} keeps the HTTP call off the UI thread`);
  }
  assert.ok(/crewing::live_connection\(state\)/.test(comp), 'profiles are read through the one Skipi sign-in');
  // The pilot drew its list into #panel-tree — an id this page already owns in its own left panel.
  assert.ok(!/getElementById\('panel-tree'\)/.test(html.slice(html.indexOf('CREWING PILOT MODULES START'), html.indexOf('CREWING PILOT MODULES END'))), 'the carried-over code never draws into this page\'s own panel');
  assert.ok(!/invoke\('fetch_my_vacancies'/.test(html), 'the vacancies module is not asked for');
  // Modules not carried over yet answer in words; no command without a Rust side is called.
  assert.ok(!/invoke\('save_seafarer_from_bundle'/.test(html) && !/invoke\('rank_compliance_candidate'/.test(html), 'no call into a module that is not here yet');
}
assert.ok(/if\(res&&res\.profile_mismatch\)\{[\s\S]{0,200}close_vault/.test(html), 'a login of another role closes the open cache');
assert.ok(/if\(ROLE_MODULES\[role\]\)\{\s*try\{await openRoleAccountCache\(role\);return;\}/.test(html), 'role accounts skip the seafarer restore');
// Case 358 (owner, 01.12.2026): the agency name is asked for at the first publication, and
// «published» is said only for what the seafarer feed really delivers.
{
  const grab = (name) => {
    const at = html.search(new RegExp('\\n(async )?function ' + name + '\\('));
    assert.ok(at >= 0, `${name} is present`);
    const end = html.indexOf('\n}\n', at);
    return html.slice(at, end + 3);
  };
  const src = ['profileIsPublished', 'profileIsHidden', 'profileHiddenWord', 'profilePublicationRequest', 'profilePublicationErrorWord', 'profilePublicationToast', 'profilePublishButtonHtml']
    .map(grab).join('\n') + "\nvar PROFILE_PUBLISH_NEEDS_AGENCY_NAME = 'publication needs the agency name';\n"
    + html.match(/var PROFILE_PUBLISH_REFUSALS = \{[\s\S]*?\n\};/)[0];
  const calls = []; const toasts = []; let typed = 'Blue Anchor Crewing'; let named = false;
  const box = {
    crewTr: (k) => k, escapeHtml: (x) => String(x), escapeAttr: (x) => String(x), escapeJsString: (x) => String(x),
    pilotExpected: () => ({ expectedContext: {} }),
    showToast: (text, kind) => toasts.push([kind, text]),
    uiPrompt: async () => typed,
    invoke: async (cmd, args) => {
      calls.push(Object.assign({}, args));
      if (args.published && !named && !args.agencyName) throw { detail: 'publication needs the agency name' };
      if (args.agencyName) named = true;
      return { id: args.profileId, publication_state: args.published ? 'published' : 'unpublished', visible_to_seafarers: args.published ? true : null, hidden_reason: null };
    },
  };
  vm.runInNewContext(src, box);
  // a nameless agency: refused by the word → the operator types the name → the same request goes again with it
  const saved = await box.profilePublicationRequest({}, 'p1', true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].agencyName, undefined);
  assert.equal(calls[1].agencyName, 'Blue Anchor Crewing');
  assert.equal(saved.visible_to_seafarers, true);
  // no name typed → no second request, the refusal reaches the operator in words
  named = false; typed = '   '; calls.length = 0;
  await assert.rejects(() => box.profilePublicationRequest({}, 'p1', true));
  assert.equal(calls.length, 1);
  assert.equal(box.profilePublicationErrorWord({ detail: 'publication needs the agency name' }), 'profile.publish_needs_agency_name');
  assert.ok(box.profilePublicationErrorWord({ detail: 'publication would not reach seafarers: agency_not_admitted' }).includes('profile.hidden.agency_not_admitted'));
  // success is said only for a delivered profile
  box.profilePublicationToast({ visible_to_seafarers: true }, true);
  box.profilePublicationToast({ visible_to_seafarers: false, hidden_reason: 'agency_name_missing' }, true);
  assert.deepEqual(toasts[0], ['success', 'profile.published_visible_ok']);
  assert.equal(toasts[1][0], 'error');
  assert.ok(toasts[1][1].includes('profile.hidden.agency_name_missing'));
  // a published profile no seafarer sees keeps the Publish button: the same press repairs it
  const hiddenRow = { id: 'p1', publication_state: 'published', visible_to_seafarers: false, hidden_reason: 'agency_name_missing' };
  assert.equal(box.profileIsHidden(hiddenRow), true);
  assert.ok(/'p1',true\)/.test(box.profilePublishButtonHtml(hiddenRow)), 'hidden → Publish again');
  assert.ok(/'p1',false\)/.test(box.profilePublishButtonHtml({ id: 'p1', publication_state: 'published', visible_to_seafarers: true })), 'visible → Unpublish');
  for (const fn of ['publishComplianceProfile', 'crewMobileProfilePublish']) {
    assert.ok(/profilePublicationRequest\(/.test(grab(fn)) && /profilePublicationToast\(/.test(grab(fn)), `${fn} goes through the one publication request`);
  }
  const intake = fs.readFileSync(new URL('../src-tauri/src/commands/crewing_intake.rs', import.meta.url), 'utf8');
  assert.ok(/agency_name: Option<String>,/.test(intake) && /"agency_name": name/.test(intake), 'the command carries the agency name to the server');
  assert.ok(/"publication needs the agency name",/.test(intake), 'the refusal word reaches the page');
  const comp358 = fs.readFileSync(new URL('../src-tauri/src/commands/crewing_compliance.rs', import.meta.url), 'utf8');
  assert.ok(/pub visible_to_seafarers: Option<bool>,/.test(comp358) && /pub hidden_reason: Option<String>,/.test(comp358), 'the profile list carries what the feed does with the profile');
  for (const lang of ['Publication failed', 'Опубликовать не удалось']) {
    const at = html.indexOf('"profile.publish_failed":"' + lang + '"');
    const part = html.slice(at, at + 1600);
    for (const k of ['profile.publish_agency_name', 'profile.publish_needs_agency_name', 'profile.published_visible_ok', 'profile.published_hidden', 'profile.publish_not_delivered', 'profile.hidden.agency_name_missing', 'profile.hidden.agency_not_admitted', 'profile.hidden.other']) {
      assert.ok(part.includes('"' + k + '":"'), `${k} has a text (${lang})`);
    }
  }
}
// Case 354 (owner, 03.12.2026): the agency advertises three optional conditions with a publication.
{
  const grab = (name) => {
    const at = html.search(new RegExp('\\n(async )?function ' + name + '\\('));
    assert.ok(at >= 0, `${name} is present`);
    return html.slice(at, html.indexOf('\n}\n', at) + 3);
  };
  const src = ['profileIsPublished', 'profileIsHidden', 'profileTermsOf', 'profileTermsFormHtml', 'profileTermsFromForm', 'profilePublicationRequest'].map(grab).join('\n')
    + "\nvar PROFILE_PUBLISH_NEEDS_AGENCY_NAME = 'publication needs the agency name';\n";
  const fields = {}; const calls = [];
  const box = {
    getUiLang: () => 'en', escapeHtml: (x) => String(x), escapeAttr: (x) => String(x), escapeJsString: (x) => String(x),
    crewTr: (k) => k, pilotExpected: () => ({}), uiPrompt: async () => '',
    document: { getElementById: (id) => (id in fields ? { value: fields[id] } : null) },
    invoke: async (cmd, args) => { calls.push(Object.assign({}, args)); return { id: args.profileId }; },
  };
  vm.runInNewContext(src, box);
  const plain = (x) => JSON.parse(JSON.stringify(x));
  // the form is not on screen → nothing is sent, the server keeps the previous conditions
  assert.equal(box.profileTermsFromForm(), null);
  await box.profilePublicationRequest({}, 'p1', true, null);
  assert.equal('publicTerms' in calls[0], false);
  // a hire with conditions
  Object.assign(fields, { 'cp-terms-wage-from': '9000', 'cp-terms-wage-to': '10500', 'cp-terms-wage-currency': 'USD', 'cp-terms-wage-period': 'month', 'cp-terms-joining': '2026-12-15', 'cp-terms-contract': '4' });
  const hire = plain(box.profileTermsFromForm());
  assert.deepEqual(hire, { wage_from: 9000, wage_to: 10500, wage_currency: 'USD', wage_period: 'month', joining_date: '2026-12-15', contract_months: 4 });
  await box.profilePublicationRequest({}, 'p1', true, hire);
  assert.deepEqual(plain(calls[1].publicTerms), hire);
  // unpublishing never carries conditions
  await box.profilePublicationRequest({}, 'p1', false, hire);
  assert.equal('publicTerms' in calls[2], false);
  // a standing search: every field empty → an empty object, no currency of nothing, no invented date
  Object.assign(fields, { 'cp-terms-wage-from': '', 'cp-terms-wage-to': '', 'cp-terms-joining': '', 'cp-terms-contract': '' });
  assert.deepEqual(plain(box.profileTermsFromForm()), {});
  // what is wrong is said in words and nothing is sent
  fields['cp-terms-wage-to'] = '8000';
  assert.equal(typeof box.profileTermsFromForm(), 'string');
  Object.assign(fields, { 'cp-terms-wage-from': '9000', 'cp-terms-wage-to': '8000' });
  assert.equal(typeof box.profileTermsFromForm(), 'string');
  Object.assign(fields, { 'cp-terms-wage-from': '0', 'cp-terms-wage-to': '' });
  assert.equal(typeof box.profileTermsFromForm(), 'string');
  // the form shows what the last publication advertised and nothing private
  const row = { id: 'p1', publication_state: 'published', visible_to_seafarers: true, vessel_name: 'MV SECRET', embarkation_date: '2026-11-01',
    published_snapshot: { public_terms: { wage_from: 9000, wage_currency: 'EUR', contract_months: 6 } } };
  const form = box.profileTermsFormHtml(row);
  assert.ok(form.includes('value="9000"') && form.includes('value="6"') && /value="EUR" selected/.test(form));
  assert.ok(!form.includes('MV SECRET') && !form.includes('2026-11-01'), 'private fields are not read into the advertised block');
  assert.ok(form.includes('data-qa="profile-terms-save"'), 'a published profile can update its conditions');
  assert.ok(!box.profileTermsFormHtml({ id: 'p2', publication_state: 'unpublished' }).includes('profile-terms-save'));
  assert.ok(/typeof terms === 'string'\) \{ showToast\(terms, 'error'\); return; \}/.test(grab('publishComplianceProfile')), 'a malformed form stops before the request');
  const intake354 = fs.readFileSync(new URL('../src-tauri/src/commands/crewing_intake.rs', import.meta.url), 'utf8');
  assert.ok(/public_terms: Option<serde_json::Value>,/.test(intake354) && /body\["public_terms"\] = terms;/.test(intake354), 'the command carries the conditions to the server');
}
// Case 470 (owner, 03.12.2026): the receiving team opens the CV from the response card - in the web version too.
{
  const at = html.search(/\nasync function pilotAttachmentDownload\(/);
  const body = html.slice(at, html.indexOf('\n}\n', at));
  assert.ok(at >= 0 && !/cardWebShell\(\)/.test(body), 'the CV download is not switched off in the web version');
  assert.ok(/invoke\('crewing_intake_attachment_download'/.test(body), 'and goes through the one download command');
  const listAt = html.search(/\nfunction pilotCardAttachmentsHtml\(/);
  const list = html.slice(listAt, html.indexOf('\n}\n', listAt));
  assert.ok(!/\|\| web\) \? ' disabled'/.test(list), 'the download button is not disabled by the web shell');
  assert.ok(list.includes('pilot-attach-web-note') && !list.includes('bytes_web_note'), 'the web note says where the file goes, not «after the update»');
  // the original letter stays as it was: not offered in the web version
  const letterAt = html.search(/\nasync function pilotLetterDownload\(|\nasync function pilotObjectDownload\(/);
  assert.ok(/d\.letterLoading \|\| cardWebShell\(\)\) return;/.test(html), 'the original letter is still not downloaded in the web version');
}

// Case 413: citizenship is the third criterion of a compliance profile.
{
  const start = html.indexOf('var CITIZENSHIP_FALLBACK=');
  const end = html.indexOf('\nfunction renderComplianceProfileForm(', start);
  assert.ok(start > 0 && end > start, 'the citizenship block is on the page');
  const dom = { mode: 'any', ticked: [] };
  const box = {
    lang: 'en', taxonomy: [], Array, String,
    getUiLang: () => box.lang,
    taxonomyItems: (k) => (k === 'nationalities' ? box.taxonomy : []),
    escapeHtml: (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;'),
    escapeAttr: (x) => String(x).replace(/"/g, '&quot;'),
    document: {
      getElementById: () => null,
      querySelector: (q) => (/value="chosen"/.test(q) ? { checked: dom.mode === 'chosen' } : null),
      querySelectorAll: () => dom.ticked.map((v) => ({ value: v })),
    },
  };
  vm.runInNewContext(html.slice(start, end), box);

  // what the profile asks, in words
  assert.equal(box.profileCitizenshipText({}), 'Any citizenship', 'a profile without the field means any citizenship');
  assert.equal(box.profileCitizenshipText({ nationalities: null }), 'Any citizenship');
  assert.equal(box.profileCitizenshipText({ nationalities: ['UA', 'GE'] }), 'Ukraine, Georgia');
  assert.equal(box.profileCitizenshipText({ nationalities: ['XX'] }), 'XX', 'a code the list does not know is shown as the code, not dropped');
  box.taxonomy = [{ id: 'UA', label: 'Ukraine (server)' }];
  assert.equal(box.profileCitizenshipText({ nationalities: ['UA'] }), 'Ukraine (server)', 'the server list is used when it is loaded');
  box.taxonomy = [];
  box.lang = 'ru';
  assert.equal(box.profileCitizenshipText({}), 'Любое гражданство');
  box.lang = 'en';

  // the form: two modes, the stored choice is restored
  const anyForm = box.profileCitizenshipHtml({}, false);
  assert.ok(/value="any" checked/.test(anyForm) && !/value="chosen" checked/.test(anyForm) && /id="cp-cit-list" style="display:none/.test(anyForm), 'a new profile opens on «Any citizenship»');
  const chosenForm = box.profileCitizenshipHtml({ nationalities: ['PH'] }, false);
  assert.ok(/value="chosen" checked/.test(chosenForm) && /data-cit-code="PH" value="PH" checked/.test(chosenForm) && !/data-cit-code="UA" value="UA" checked/.test(chosenForm), 'a saved list is reopened with its countries ticked');
  assert.ok(/disabled/.test(box.profileCitizenshipHtml({ nationalities: ['PH'] }, true)), 'an archived profile shows the choice read-only');

  // what is saved
  dom.mode = 'any'; dom.ticked = ['UA'];
  assert.equal(box.profileCitizenshipFromDom(), null, '«Any» is saved as no restriction, whatever is ticked underneath');
  dom.mode = 'chosen'; dom.ticked = ['UA', 'GE'];
  assert.deepEqual(Array.from(box.profileCitizenshipFromDom()), ['UA', 'GE']);
  dom.ticked = [];
  assert.equal(box.profileCitizenshipFromDom(), undefined, '«Chosen countries» with nothing ticked is not something to save');
  for (const fn of ['saveComplianceProfile', 'crewMobileProfileSave']) {
    const at = html.indexOf('function ' + fn + '(');
    const body = html.slice(at, html.indexOf('\n}', at));
    assert.ok(/profileCitizenshipFromDom\(\);[\s\S]{0,40}if ?\(citizenship ?=== ?undefined\) ?\{ ?showToast\(profileCitizenshipEmptyText\(\), ?'error'\); ?return; ?\}[\s\S]{0,40}draft\.nationalities ?= ?citizenship;/.test(body),
      fn + ' refuses an empty list and sends the choice');
  }

  // a candidate against the list
  const P = { nationalities: ['UA', 'GE'] };
  assert.equal(box.citizenshipVerdict(P, { citizenship_code: 'ge' }), 'match');
  assert.equal(box.citizenshipVerdict(P, { citizenship_code: 'ES', citizenship: 'Spanish' }), 'other');
  assert.equal(box.citizenshipVerdict(P, { citizenship: 'Ukrainian' }), 'unknown', 'a citizenship without a code is not guessed');
  assert.equal(box.citizenshipVerdict(P, null), 'unknown', 'an unknown citizenship is neither a match nor a refusal');
  assert.equal(box.citizenshipVerdict({}, { citizenship_code: 'ES' }), '', 'a profile with no restriction compares nothing');
  assert.ok(/data-verdict="unknown"[^>]*>· needs checking</.test(box.citizenshipVerdictHtml(P, {})), 'unknown is shown as «needs checking»');
  assert.ok(/data-verdict="other"/.test(box.citizenshipVerdictHtml(P, { citizenship_code: 'ES' })) && box.citizenshipVerdictHtml({}, { citizenship_code: 'ES' }) === '');
  assert.ok(/profileShortlistCell\('citizenship'[^\n]*\) \+ citizenshipVerdictHtml\(shortlistProfile, s\)/.test(html), 'the selection of a profile shows the verdict next to the citizenship');
  assert.ok(/data-qa="profile-citizenship"/.test(html) && /data-qa="crew-mobile-profile-citizenship"/.test(html), 'the profile card shows the criterion, computer and phone');

  const comp413 = fs.readFileSync(new URL('../src-tauri/src/commands/crewing_compliance.rs', import.meta.url), 'utf8');
  assert.ok(/pub nationalities: Option<Option<Vec<String>>>,/.test(comp413) && /pub nationalities: Option<Vec<String>>,/.test(comp413), 'the app carries the criterion both ways');
}
console.log('role_modules_harness: ok');
