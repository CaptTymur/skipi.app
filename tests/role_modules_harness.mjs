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
assert.deepEqual(Array.from(Object.keys(ctx.ROLE_MODULES)), ['crewing', 'broker', 'company'], 'seafarer keeps its own shell; the Company account has its tools (case 916, answer company-shell)');
assert.deepEqual(keys('company'), ['projects', 'company-profile'], 'company: Projects and Company profile');
// Owner 25.11.2026: crewing is Crew Flow, Compliance Profile, Seafarers DB for now; Vessel DB stays;
// Documents is not a tab (a viewer opened from inside), Port DB is not built yet.
// tasks/106 (owner 14.12.2026): the workplace opens on its dashboard, before any module is clicked.
assert.deepEqual(keys('crewing'), ['dashboard', 'crewflow', 'compliance', 'seafarers', 'vessels']);
// tasks/031: the chartering workplace is the module @skipi/chartering (Bazar lives inside it).
// Case 562 (owner 05.12.2026): «Counterparties» is a screen of the home that stands among the chartering tiles.
// Case 565 (owner 05.12.2026): «Map», carried over from the old Skipi Broker.
assert.deepEqual(keys('broker'), ['chartering', 'counterparties', 'map', 'vessels', 'ports', 'apps']);
assert.equal(ctx.ROLE_MODULES.broker[1].among, 'chartering');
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
// Cases 425 and 664 p. 4 (owner 28.12.2026; Montline 10-15.12.2026 «название агентства некуда ввести»): a crewing account has
// «Organisation» in Settings - name, registration, contacts and the site seafarers see on its publications.
{
  const comp = fs.readFileSync(new URL('../src-tauri/src/commands/crewing_compliance.rs', import.meta.url), 'utf8');
  const lib = fs.readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
  for (const c of ['fetch_crewing_organisation', 'save_crewing_organisation']) {
    assert.ok(new RegExp('commands::crewing_compliance::' + c + ',').test(lib), `${c} is registered`);
    assert.ok(new RegExp('pub async fn ' + c + '\\(').test(comp), `${c} keeps the HTTP call off the UI thread`);
  }
  assert.ok(/"\/api\/crewings\/\{\}\/profile"/.test(comp), 'the organisation is read and written at the profile of the workplace');
  const grab = (name) => {
    const at = html.search(new RegExp('\\n(async )?function ' + name + '\\('));
    assert.ok(at >= 0, `${name} is present`);
    return html.slice(at, html.indexOf('\n}\n', at) + 3);
  };
  const src = html.match(/var CREW_ORG_FIELDS=\[[\s\S]*?\];\n/)[0] + ['crewOrganisationApply', 'crewOrganisationDraft', 'crewOrganisationProblem', 'crewOrganisationFormHtml', 'crewOrganisationSave', 'crewOrganisationLoad'].map(grab).join('\n');
  const calls = []; const toasts = []; const fields = {};
  const box = {
    crewState: { settings: { crewing_id: 'w1' } }, getUiLang: () => 'en', escapeHtml: (x) => String(x).replace(/</g, '&lt;'), escapeAttr: (x) => String(x).replace(/"/g, '&quot;'),
    showToast: (text, kind) => toasts.push([kind, text]), logError: () => {},
    document: { getElementById: (id) => (id in fields ? fields[id] : null) },
    invoke: async (cmd, args) => { calls.push([cmd, args]); if (cmd === 'fetch_crewing_organisation') return { id: 'w1', display_name: 'Blue Anchor Crewing', website: 'https://blueanchor.example', contact_email: 'crew@blueanchor.example' };
      return Object.assign({ id: 'w1' }, args.draft); },
  };
  vm.runInNewContext(src, box);
  const got = await box.crewOrganisationLoad();
  assert.equal(got.display_name, 'Blue Anchor Crewing');
  assert.equal(box.crewState.settings.company_name, 'Blue Anchor Crewing', 'the letter to a customer is signed with the name of the organisation');
  const form = box.crewOrganisationFormHtml(got);
  for (const key of ['display_name', 'legal_name', 'jurisdiction', 'registration_number', 'contact_email', 'contact_phone', 'website']) assert.ok(form.includes('id="crew-org-' + key + '"'), `the form asks ${key}`);
  assert.ok(/value="https:\/\/blueanchor\.example"/.test(form) && /Seafarers see it on your publications/.test(form) && /not shown to seafarers/i.test(form), 'the form says what seafarers see and what they do not');
  // a save: required fields are asked before the server is, then the draft goes and the name is kept for the letter
  Object.assign(fields, { 'crew-org-display_name': { value: ' Blue Anchor ' }, 'crew-org-legal_name': { value: '' }, 'crew-org-jurisdiction': { value: 'ge' }, 'crew-org-registration_number': { value: 'R-1' },
    'crew-org-contact_email': { value: 'crew@blueanchor.example' }, 'crew-org-contact_phone': { value: '' }, 'crew-org-website': { value: 'blueanchor.example/crew' } });
  assert.equal(await box.crewOrganisationSave(), false);
  assert.ok(toasts.length === 1 && /saved all together/.test(toasts[0][1]) && /Legal name/.test(toasts[0][1]) && !/Organisation name|Registration number/.test(toasts[0][1]) && calls.length === 1,
    'a registration field left empty beside filled ones is named and nothing is sent');
  fields['crew-org-legal_name'].value = 'Blue Anchor LLC';
  assert.equal(await box.crewOrganisationSave(), true);
  { // case 425, owner 29.12.2026 (answer 151c-orgform): the name, the site and the phone are saved on their own; the four registration fields - all together or none
    const keep = {}; for (const k of Object.keys(fields)) keep[k] = fields[k].value;
    const sent = calls.length, said = toasts.length;
    for (const k of ['legal_name', 'jurisdiction', 'registration_number', 'contact_email']) fields['crew-org-' + k].value = '';
    box.crewState.settings.profile = { display_name: 'Blue Anchor' };
    fields['crew-org-contact_phone'].value = '+995 555 000 000';
    assert.equal(await box.crewOrganisationSave(), true, 'a site and a phone go without the registration');
    assert.deepEqual(JSON.parse(JSON.stringify(calls[sent][1].draft)), { display_name: 'Blue Anchor', legal_name: '', jurisdiction: '', registration_number: '', contact_email: '', contact_phone: '+995 555 000 000', website: 'blueanchor.example/crew' });
    fields['crew-org-display_name'].value = '';
    assert.equal(await box.crewOrganisationSave(), true, 'the site alone goes too');
    assert.equal(calls.length, sent + 2);
    box.crewState.settings.profile = { display_name: 'Blue Anchor', legal_name: 'Blue Anchor LLC', jurisdiction: 'GE', registration_number: 'R-1', contact_email: 'crew@blueanchor.example' };
    assert.equal(await box.crewOrganisationSave(), false);
    assert.ok(calls.length === sent + 2 && /cannot be cleared/.test(toasts[toasts.length - 1][1]), 'registration the agency already gave is not silently kept while the form shows it empty');
    const form2 = box.crewOrganisationFormHtml({});
    assert.ok(!/Organisation name \*/.test(form2) && /Legal name \*/.test(form2) && /Contact e-mail \*/.test(form2) && /all of them or leave them all empty/.test(form2), 'the star marks the registration fields and the form says they go together');
    for (const k of Object.keys(keep)) fields[k].value = keep[k];
    toasts.length = said; calls.length = sent;
    box.crewState.settings.profile = Object.assign({}, calls[1][1].draft); box.crewState.settings.company_name = 'Blue Anchor';
  }
  assert.deepEqual(JSON.parse(JSON.stringify(calls[1])), ['save_crewing_organisation', { draft: { display_name: 'Blue Anchor', legal_name: 'Blue Anchor LLC', jurisdiction: 'GE', registration_number: 'R-1',
    contact_email: 'crew@blueanchor.example', contact_phone: '', website: 'blueanchor.example/crew' } }]);
  assert.equal(box.crewState.settings.company_name, 'Blue Anchor');
  assert.ok(/crewOrganisationSection\(\)/.test(html) && /currentAccountType==='crewing'\)host\.appSpecificSections\.push\(crewOrganisationSection\(\)\)/.test(html), 'the section stands in Settings of a crewing account only');
  assert.ok(/crewState\.settings=\{server_url:c\.server_url[^\n]*\n\s*crewOrganisationLoad\(\);/.test(html), 'the name is read at the connection - the letter does not wait for Settings to be opened');
  assert.ok(/Settings → Organisation'\]/.test(html) && !/Settings → Organisation name/.test(html), 'the note of the letter points at the section that exists');
}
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

// Case 961 (owner 22.12.2026): the card of a candidate shows the CV at once and scrolls it in place -
// «нужно чтобы пользователь сразу мог окинуть взглядом резюме и поскролить его. мне не слишком важно как это достигается».
// The crewing server draws the pages; the card asks for them one by one and shows pictures. Only the preview is redrawn.
{
  const from = html.indexOf('// [cv-961:begin]'), to = html.indexOf('// [cv-961:end]');
  assert.ok(from > 0 && to > from, 'the CV preview of the card is on the page');
  const PNG = 'data:image/png;base64,AAAA';
  const make = (answers, opts = {}) => {
    const calls = [], painted = [];
    const d = { intakeId: 'c1', generation: 1, card: { id: 'c1' }, attach: {} };
    const host = { scrollTop: 0, get outerHTML() { return ''; }, set outerHTML(v) { painted.push(v); }, querySelector: () => ({ scrollTop: 240 }) };
    const box = {
      lang: 'en', d, calls, painted, restored: [],
      getUiLang: () => box.lang, escapeHtml: (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;'), escapeAttr: (x) => String(x).replace(/"/g, '&quot;'),
      pilotDetail: () => box.d, pilotDetailToken: () => ({ context: { n: 1 }, intakeId: box.d.intakeId, generation: box.d.generation }),
      pilotDetailStillCurrent: (t) => !!box.d && t.intakeId === box.d.intakeId && t.generation === box.d.generation,
      pilotExpected: (c) => ({ expectedContext: c }), pilotCardIsResponse: () => opts.response !== false,
      pilotCardCvAttachment: () => (opts.noFile ? null : { ordinal: 2, eligible: true }),
      document: { querySelector: (q) => (/pilot-cv-preview/.test(q) ? host : { set scrollTop(v) { box.restored.push(v); }, get scrollTop() { return 0; } }) },
      invoke: async (cmd, args) => { calls.push([cmd, JSON.parse(JSON.stringify(args))]); const a = answers.shift(); if (a instanceof Error || (a && a.kind)) throw a; return a; },
    };
    vm.runInNewContext(html.slice(from, to), box);
    return box;
  };
  // three pages: asked one by one, each for this card and this attachment, shown as they come
  let b = make([{ pages: 3, image: PNG + '1' }, { pages: 3, image: PNG + '2' }, { pages: 3, image: PNG + '3' }]);
  assert.ok(/data-state="loading"/.test(b.pilotCardCvPreviewHtml()) && /Loading the CV/.test(b.pilotCardCvPreviewHtml()), 'before the first page the card says it is loading the CV');
  await b.pilotCardCvPreviewLoad();
  assert.deepEqual(b.calls.map((c) => [c[0], c[1].intakeId, c[1].ordinal, c[1].page, c[1].expectedContext.n]),
    [1, 2, 3].map((n) => ['crewing_intake_attachment_page', 'c1', 2, n, 1]), 'the pages are asked one by one, for this card and this attachment');
  const shown = b.pilotCardCvPreviewHtml();
  assert.ok(/data-state="ready"/.test(shown) && (shown.match(/data-qa="pilot-cv-page"/g) || []).length === 3 && />3 pages</.test(shown), 'all three pages stand in the card');
  assert.ok(shown.indexOf(PNG + '1') < shown.indexOf(PNG + '2') && shown.indexOf(PNG + '2') < shown.indexOf(PNG + '3') && /alt="CV, page 2 of 3"/.test(shown), 'in their order, each named');
  assert.ok(/class="cf-cv-pages" data-qa="pilot-cv-pages"/.test(shown), 'inside a block that scrolls in place');
  assert.ok(b.painted.length >= 4 && b.restored.includes(240), 'only the preview is redrawn as pages come, and the place the operator scrolled to is kept');
  await b.pilotCardCvPreviewLoad();
  assert.equal(b.calls.length, 3, 'an opened card asks for its CV once');
  b.lang = 'ru';
  assert.ok(/>3 стр\.</.test(b.pilotCardCvPreviewHtml()) && /alt="CV, страница 1 из 3"/.test(b.pilotCardCvPreviewHtml()), 'the same in Russian');
  // never more pages than may be asked for, whatever the server says
  b = make(Array.from({ length: 20 }, (_, i) => ({ pages: 400, image: PNG + i })));
  await b.pilotCardCvPreviewLoad();
  assert.equal(b.calls.length, 12, 'twelve pages at most');
  // a file with no pages to draw: said in words, the way to the file stays
  b = make([{ kind: 'server', status: 415, detail: 'preview_unavailable' }]);
  await b.pilotCardCvPreviewLoad();
  assert.ok(/data-state="unavailable"/.test(b.pilotCardCvPreviewHtml()) && /A preview of this file is not available/.test(b.pilotCardCvPreviewHtml()) && !/pilot-cv-retry/.test(b.pilotCardCvPreviewHtml()), 'no preview: said in words, nothing to retry');
  // a failure on the way: what came stays, «Try again» asks only for the rest
  b = make([{ pages: 2, image: PNG + '1' }, { kind: 'network' }, { pages: 2, image: PNG + '2' }]);
  await b.pilotCardCvPreviewLoad();
  let part = b.pilotCardCvPreviewHtml();
  assert.ok(/data-state="error"/.test(part) && (part.match(/data-qa="pilot-cv-page"/g) || []).length === 1 && /data-qa="pilot-cv-retry"/.test(part), 'the page that came stays, with «Try again»');
  await b.pilotCardCvPreviewLoad(true);
  assert.deepEqual(b.calls.map((c) => c[1].page), [1, 2, 2], '«Try again» asks for the missing page only');
  assert.ok(/data-state="ready"/.test(b.pilotCardCvPreviewHtml()) && (b.pilotCardCvPreviewHtml().match(/data-qa="pilot-cv-page"/g) || []).length === 2);
  // what is not a picture does not get into the card
  b = make([{ pages: 1, image: 'javascript:alert(1)' }]);
  await b.pilotCardCvPreviewLoad();
  assert.ok(/data-state="error"/.test(b.pilotCardCvPreviewHtml()) && !/javascript:/.test(b.pilotCardCvPreviewHtml()), 'only a PNG data address is ever put into the card');
  // another card opened meanwhile: the answer of the old one is dropped
  b = make([{ pages: 2, image: PNG + '1' }, { pages: 2, image: PNG + '2' }]);
  const first = b.pilotCardCvPreviewLoad();
  b.d = { intakeId: 'c2', generation: 1, card: { id: 'c2' }, attach: {} };
  await first;
  assert.ok(!b.d.cv && b.calls.length === 1, 'pages of the card that was left are not put into the one that is open');
  // no CV file: a response says so in words; a letter without one shows nothing
  assert.ok(/No CV file came with this response/.test(make([], { noFile: true }).pilotCardCvPreviewHtml()));
  assert.equal(make([], { noFile: true, response: false }).pilotCardCvPreviewHtml(), '');
  // wired in: under the answer of the card, started when the card is drawn; a read-only command
  assert.ok(/\+ pilotCardVerdictHtml\(\)\s*\+ '<\/section>'\s*\+ pilotCardCvPreviewHtml\(\)/.test(html) && /pilotCardCvPreviewLoad\(\);/.test(html.slice(html.indexOf('function pilotRenderCard('), html.indexOf('function pilotRenderCard(') + 9000)),
    'the preview stands right under the answer and starts with the card');
  assert.ok(/crewing_intake_attachment_download crewing_intake_attachment_page /.test(html), 'reading a page is allowed in the read-only state, like the download');
  assert.ok(/@media \(max-width: 720px\) \{ \.cf-cv-pages \{ padding:10px; \} \.cf-cv-pages img \{ width:640px; max-width:none; \} \}/.test(html), 'on a phone the page is wide enough to read and is moved both ways');
  const rs961 = fs.readFileSync(new URL('../src-tauri/src/commands/crewing_intake.rs', import.meta.url), 'utf8');
  const lib961 = fs.readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
  assert.ok(/pub\(crate\) async fn crewing_intake_attachment_page\(/.test(rs961) && /crewing_intake::crewing_intake_attachment_page,/.test(lib961) && /"pages", &page\.to_string\(\)/.test(rs961), 'the native command asks the crewing server for the page');
}

// Case 931 (owner 21.12.2026): «при выборе отклика сразу показывать полученное с ним резюме. Отвести под просмотр примерно
// половину ширины рабочей области Crew Flow». On a wide card the CV stands in the right half from the top edge and stays in
// sight while the left half (who, the answer, documents, contact, the rest) is read; a narrow card keeps one column.
{
  const at = html.indexOf('function pilotRenderCard('), body = html.slice(at, at + 9000);
  assert.ok(/'<div class="cfa-split' \+ \(pilotCardCvAttachment\(\) \? ' has-cv' : ''\) \+ '" data-qa="crew-card-split">'/.test(body), 'the card is one split: with a CV file it has two halves');
  assert.ok(/\+ pilotCardCvPreviewHtml\(\)[^\n]*\n\s*\+ '<div class="cfa-rest">'/.test(body), 'the CV stands between the answer and the rest - one column keeps the order of case 961');
  const css = html.slice(html.indexOf('/* [cv-931] */'), html.indexOf('/* [cv-931:end] */'));
  assert.ok(css.length > 100, 'the split has its styles');
  assert.ok(/\.pilot-shell\.cfa \{ container-type:inline-size; \}/.test(css) && /@container \(min-width: 820px\)/.test(css), 'two halves only where the card itself is wide - the queue beside it is not counted');
  assert.ok(/\.cfa-split\.has-cv \{ display:grid; grid-template-columns:minmax\(300px,5fr\) minmax\(0,8fr\);/.test(css), 'the CV takes the larger share of the card - with the queue beside it, about half of the Crew Flow area');
  assert.ok(/\.cfa-split\.has-cv > \.cf-cv \{ grid-column:2; grid-row:1 \/ span 2; margin-top:0; position:sticky; top:0; \}/.test(css), 'from the top edge, and it stays in sight');
  assert.ok(/\.cfa-split\.has-cv > \.cf-cv \.cf-cv-pages \{ max-height:calc\(100vh - \d+px\); padding:8px; \}/.test(css), 'all pages are read inside the half');
  assert.ok(!/has-cv/.test(html.slice(html.indexOf('// [cv-961:begin]'), html.indexOf('// [cv-961:end]'))), 'a response without a CV file keeps one column with its note');
}

// Case 414 (owner 04.12.2026): the compliance profile is made in steps, STCW last.
{
  const start = html.indexOf('var CP_STEPS=');
  const end = html.indexOf('\nfunction renderComplianceProfileForm(', start);
  assert.ok(start > 0 && end > start, 'the steps are on the page');
  const certs = [['coc_master','Certificate of Competency',['position:master']],['able_seafarer_deck','Ratings Certificate',['position:ab']],['passport','Passport',['all_seafarers']],['sid',"Seaman's Book",['all_seafarers']],
    ['visa_us','Visas',['optional']],['tank_adv_oil','Tanker Training',['vessel:oil_tanker']],['bst','STCW Mandatory',['level:support+']],['advanced_ff','STCW Mandatory',['level:operational+']],
    ['medical_care','STCW Mandatory',['level:management']],['sso','STCW Mandatory',['position:master']],['medical_cert','Medical',['all_seafarers']],['yellow_fever','Medical',['all_seafarers']],['ecdis','Deck Training',['position:master','position:second_officer']],['erm','Engine Training',['position:chief_engineer']]]
    .map(([id, category, applicability]) => ({ id, label: id.toUpperCase(), category, applicability }));
  const dom = { values: {}, certs: [], flags: [], radio: null, search: null, cit: null, extras: null, citBox: { innerHTML: '' } };
  const host = { innerHTML: '' };
  const toasts = [];
  const box = {
    Array, String, Object, Number, JSON, toasts,
    getUiLang: () => 'en', escapeHtml: (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;'), escapeAttr: (x) => String(x).replace(/"/g, '&quot;'), escapeJsString: String,
    showToast: (t) => toasts.push(t), taxonomyLabels: () => ['Master', 'Second Officer'],
    taxonomyItems: (k) => (k === 'positions' ? [{ id: 'master', label: 'Master', aliases: ['Captain'] }, { id: 'second_officer', label: 'Second Officer', aliases: [] }, { id: 'ab', label: 'Able Seaman (AB)', aliases: [] }] : []),
    certCatalog: () => certs, profileVesselTypeSelectHtml: () => '<select id="cp-vessel-type"></select>', profileCitizenshipHtml: () => '', profileCitizenshipFromDom: () => dom.cit,
    profileCitizenshipEmptyText: () => 'empty', profileExtrasCount: (p) => ((p && p.extra_requirements) || []).length, renderProfileExtras() {}, currentProfileExtrasFromDom: () => dom.extras || [],
    citizenshipCountries: () => [['UA', 'Ukraine', 'Ukrainian'], ['GE', 'Georgia', 'Georgian'], ['PH', 'Philippines', 'Filipino']],
    crewMobileNav() {}, lookups: [],
    expVesselLookup: async (imo) => { box.lookups.push(imo); return imo === '9074729' ? { status: 'found', imo, name: 'STAND STAR', type: 'Bulker' } : { status: 'not_found', imo }; },
    jobsVesselTypeLabel: (v) => ({ Bulker: 'Bulk Carrier' }[v] || v),
    expVesselStatusHtml: (lk, st) => (lk && lk.status === 'found' ? '<b>' + lk.name + '</b>' : lk && lk.status === 'not_found' ? '<input id="cp-vessel-name">' : ''), crewMobileMain: (h) => { host.innerHTML = h; }, crewMT: (en) => en, crewTr: (k) => k, crewState: {},
    document: {
      getElementById: (id) => (id === 'crew-main' ? host : id === 'cp-cit-box' ? dom.citBox : id === 'cp-cit-input' ? (dom.citInput || null) : id === 'cp-other-text' ? (dom.other ? { value: dom.other.text } : null) : id === 'cp-extras' ? (dom.extras ? {} : null) : id in dom.values ? { value: dom.values[id] } : null),
      querySelector: (q) => (/data-cp-other/.test(q) ? (dom.other ? { checked: dom.other.on } : null) : /cp-search/.test(q) ? (dom.search === null ? null : { value: dom.search }) : /cp-exp/.test(q) ? (dom.radio === null ? null : { value: dom.radio }) : null),
      querySelectorAll: (q) => (/data-cp-cert/.test(q) ? dom.certs : /data-cp-flag/.test(q) ? dom.flags : []),
    },
  };
  box.citizenshipT = (en) => en;
  vm.runInNewContext(html.match(/\nfunction citizenshipFind\(query, taken, limit\)\{[\s\S]*?\n\}\n/)[0] + html.slice(start, end), box);
  const keys = Array.from(box.CP_STEPS).map((x) => x.k);
  box.cpStart(null, false);
  assert.ok(/id="cp-name"/.test(host.innerHTML) && /id="cp-desc"/.test(host.innerHTML) && !/<details[^>]*>\s*<summary[^>]*>[^<]*Name and note/.test(host.innerHTML) && /Only your team sees/.test(host.innerHTML) && /phones, e-mails/.test(host.innerHTML), 'the case name and the notes are open fields, not folded away');
  assert.deepEqual(keys, ['minimum', 'experience', 'coc', 'passport', 'flags', 'visas', 'special', 'stcw'], 'the first segment is the minimum; then one subject per segment, STCW last');
  const go = (k) => { box.cpGo(keys.indexOf(k) - box.cpW.step); };
  const shown = (id) => new RegExp('id="' + id + '" style="[^"]*display:(block|flex)').test(host.innerHTML);

  // owner 04.12.2026: no count of steps, nothing in sight before the first choice
  box.cpStart(null, false);
  assert.ok(!/Step \d+ of|Optional/.test(host.innerHTML), 'no «step 1 of 9», nothing marked optional');
  assert.ok(/value="vessel"/.test(host.innerHTML) && /value="pool"/.test(host.innerHTML) && !/data-cp-cert/.test(host.innerHTML));
  assert.ok(/For a specific vessel, with dates/.test(host.innerHTML) && /Looking for a seafarer with a specific profile/.test(host.innerHTML), 'the two answers in the owner\'s words');
  const groups = ['cp-g-imo', 'cp-g-date', 'cp-g-rank', 'cp-g-type', 'cp-g-cit', 'cp-min-go'];
  const visible = () => groups.filter((id) => box.cpMinVisible()[id]);
  const pills = () => dom.citBox.innerHTML;
  const typeImo = (v) => { dom.values['cp-imo'] = String(v).replace(/\D/g, '').slice(0, 7); return box.cpImoInput({ value: v }); };
  assert.deepEqual(groups.filter(shown), [], 'until the choice is made nothing else is in sight, not even Next or Save');
  assert.deepEqual(visible(), []);
  // owner 04.12.2026: the screen grows as it is answered
  dom.search = 'pool'; dom.values = {};
  box.cpReveal();
  assert.deepEqual(visible(), ['cp-g-rank'], 'a seafarer with a specific profile: the rank comes next');
  dom.values['cp-rank'] = 'Master'; box.cpReveal();
  assert.deepEqual(visible(), ['cp-g-rank', 'cp-g-type']);
  dom.values['cp-vessel-type'] = 'Bulk Carrier'; box.cpReveal();
  assert.deepEqual(visible(), ['cp-g-rank', 'cp-g-type', 'cp-g-cit'], 'then the citizenship - part of the minimum');
  box.cpCitAdd('UA'); box.cpCitAdd('GE'); box.cpCitAdd('UA');
  assert.deepEqual(visible(), ['cp-g-rank', 'cp-g-type', 'cp-g-cit', 'cp-min-go'], 'with the minimum complete the buttons appear');
  assert.ok(box.cpMinVisible()['cp-g-more'], 'and the case name and notes with them');
  assert.ok(/data-cit-pill="UA"/.test(pills()) && /data-cit-pill="GE"/.test(pills()) && (pills().match(/data-cit-pill="UA"/g) || []).length === 1, 'chosen countries are pills, once each');
  box.cpCitRemove('UA'); box.cpCitRemove('GE');
  assert.ok(!visible().includes('cp-min-go'), 'without a citizenship the buttons go away again');
  box.cpCitAny();
  assert.ok(visible().includes('cp-min-go') && /data-cit-pill="any"/.test(pills()), '«Any citizenship» is an answer too');
  box.cpCitAdd('PH');
  assert.ok(!/data-cit-pill="any"/.test(pills()) && /data-cit-pill="PH"/.test(pills()), 'a country replaces «any»');
  box.cpCitSuggest({ value: 'phil' });
  assert.ok(!/data-cit-add="PH"/.test(pills()), 'a chosen country is not offered again');
  box.cpCitSuggest({ value: 'ukr' });
  assert.ok(/data-cit-add="UA"/.test(pills()) && !/data-cit-add="GE"/.test(pills()), 'typing narrows the countries');
  box.cpCitSuggest({ value: 'Georgian' });
  assert.ok(/data-cit-add="GE"/.test(pills()) && !/data-cit-add="UA"/.test(pills()), 'case 930: the nationality word finds the country');
  // Control run of case 930 (22.12.2026, Skipi web 0.4.229): typing in «Citizenship» came out backwards - «Ukr» became «rkU» and no
  // country was offered. The box is redrawn on every letter, and the caret of the new field stood at its start. After the redraw
  // the field keeps the focus and the caret stands after what is typed.
  dom.citInput = { focused: 0, caret: null, focus() { this.focused += 1; }, setSelectionRange(a, b) { this.caret = [a, b]; } };
  box.cpCitSuggest({ value: 'ukr' });
  assert.ok(dom.citInput.focused === 1 && String(dom.citInput.caret) === '3,3', 'the caret stands after the typed letters, so the next one goes to the end - got ' + dom.citInput.caret);
  box.cpCitPaint('');
  assert.ok(dom.citInput.focused === 1, 'a box redrawn after a tap on a country does not grab the focus');
  box.cpCitSuggest({ value: '' });
  assert.ok(dom.citInput.focused === 2, 'case 930: a field emptied with the keyboard keeps the focus - the agent is still typing');
  dom.citInput = null;
  // a specific vessel: the IMO first, then the date, then the rest
  box.cpStart(null, false);
  dom.search = 'vessel'; dom.values = {}; box.cpReveal();
  assert.deepEqual(visible(), ['cp-g-imo']);
  dom.values['cp-imo'] = '9074729'; box.cpReveal();
  assert.deepEqual(visible(), ['cp-g-imo', 'cp-g-date']);
  dom.values['cp-join'] = '2027-01-15'; box.cpReveal();
  assert.deepEqual(visible(), ['cp-g-imo', 'cp-g-date', 'cp-g-rank']);
  box.cpStart(null, false);
  box.cpGo(1);
  assert.equal(box.cpW.step, 0, 'the question is answered first');
  dom.search = 'vessel'; dom.values = { 'cp-imo': '', 'cp-join': '2027-01-15', 'cp-rank': 'Master', 'cp-vessel-type': 'Bulk Carrier', 'cp-name': '', 'cp-desc': '' };
  box.cpGo(1);
  assert.equal(box.cpW.step, 0, 'a specific vessel needs its IMO number');
  dom.values['cp-imo'] = '9074729'; dom.values['cp-join'] = '';
  box.cpGo(1);
  assert.equal(box.cpW.step, 0, 'and its joining date');
  typeImo('IMO 9074729');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(box.lookups, ['9074729'], 'seven digits are looked up in the vessel base');
  assert.equal(box.cpW.draft.vessel_name, 'STAND STAR');
  assert.equal(box.cpW.draft.vessel_type, 'Bulk Carrier', 'the vessel type comes from the vessel base, under the name of the list');
  typeImo('1234567');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(box.cpW.draft.vessel_name, '', 'another IMO drops the name of the previous vessel');
  typeImo('9074729');
  await new Promise((r) => setTimeout(r, 0));
  // the minimum is one screen: the answer, the vessel, the rank and the vessel type
  dom.values = { 'cp-imo': '9074729', 'cp-join': '2027-01-15', 'cp-name': '', 'cp-rank': 'Master', 'cp-vessel-type': '', 'cp-desc': '' };
  assert.equal(box.cpLeave(), false, 'a new profile without a vessel type does not live: it cannot be published');
  dom.values['cp-vessel-type'] = 'Bulk Carrier'; dom.values['cp-rank'] = '';
  assert.equal(box.cpLeave(), false, 'nor without a rank');
  dom.values['cp-rank'] = 'Master';
  box.cpGo(1);
  assert.equal(box.cpW.step, 0, 'the citizenship is part of the minimum');
  box.cpCitAdd('UA');
  box.cpGo(1);
  assert.equal(box.cpW.step, 1);
  assert.equal(box.cpW.draft.name, 'Master · Bulk Carrier', 'the name is filled in, not asked');
  const d1 = box.cpDraft();
  assert.equal(d1.vessel_imo, '9074729'); assert.equal(d1.vessel_name, 'STAND STAR'); assert.equal(d1.embarkation_date, '2027-01-15');
  assert.ok(/Save and finish/.test(host.innerHTML) && /Add more details/.test(host.innerHTML), 'from here every step can be the last one');
  // the answer «in advance» sends no vessel, whatever was typed before
  box.cpGo(-1);
  assert.ok(/value="vessel" checked/.test(host.innerHTML) && /value="2027-01-15"/.test(host.innerHTML) && /value="9074729"/.test(host.innerHTML) && shown('cp-g-rank') && shown('cp-g-cit') && shown('cp-min-go'), 'going back shows the answer and the minimum');
  dom.search = 'pool';
  box.cpGo(1);
  assert.equal(box.cpDraft().embarkation_date, null); assert.equal(box.cpDraft().vessel_name, null); assert.equal(box.cpDraft().vessel_imo, null);
  dom.radio = 'min_contracts:2';
  box.cpGo(1);
  assert.deepEqual({ ...box.cpDraft().experience }, { min_contracts: 2 });
  const boxes = () => { dom.certs = [...host.innerHTML.matchAll(/data-cp-cert="1" value="([^"]+)"( checked)?/g)].map((m) => ({ value: m[1], checked: !!m[2] })); return dom.certs.map((c) => c.value); };
  assert.deepEqual(boxes(), ['coc_master', 'able_seafarer_deck'], 'the third step has the certificates of competency only');
  const folded = (id) => host.innerHTML.indexOf('value="' + id + '"') > host.innerHTML.indexOf('<details');
  assert.ok(!folded('coc_master') && folded('able_seafarer_deck') && /Other certificates/.test(host.innerHTML), 'only what fits the rank is in sight, the rest is folded');
  dom.certs[0].checked = true;
  box.cpGo(1); dom.certs = [];
  assert.ok(/value="passport"/.test(host.innerHTML) && /value="sid"/.test(host.innerHTML) && !/coc_master/.test(host.innerHTML));
  boxes(); box.cpGo(1); dom.certs = [];
  assert.ok(/Liberia/.test(host.innerHTML) && /Marshall Islands/.test(host.innerHTML), 'the flags');
  dom.flags = [{ value: 'LR', checked: true }, { value: 'PA', checked: false }];
  box.cpGo(1); dom.flags = [];
  assert.deepEqual(boxes(), ['visa_us']);
  box.cpGo(1); dom.certs = [];
  assert.ok(/value="polar_basic"/.test(host.innerHTML) && /value="tank_adv_oil"/.test(host.innerHTML), 'the special step carries Polar Code even when the server list has none');
  assert.ok(!folded('polar_basic') && folded('tank_adv_oil'), 'on a bulk carrier Polar Code is in sight and tanker training is folded');
  assert.ok(box.cpFits({ applicability: ['vessel:oil_tanker'] }, { vessel_type: 'Tanker (Crude)' }) && box.cpFits({ applicability: ['vessel:gas_carrier'] }, { vessel_type: 'LPG Carrier' }) && !box.cpFits({ applicability: ['vessel:oil_tanker'] }, { vessel_type: 'LPG Carrier' }), 'tanker training follows the vessel type');
  dom.extras = [];
  boxes(); dom.certs.find((c) => c.value === 'polar_basic').checked = true;
  box.cpGo(1); dom.certs = []; dom.extras = null;
  assert.ok(/Standard set for Master/.test(host.innerHTML) && /<details/.test(host.innerHTML) && !/<details[^>]* open/.test(host.innerHTML), 'STCW is last and folded');
  const set = boxes().filter((id) => dom.certs.find((c) => c.value === id).checked);
  assert.deepEqual(set, ['bst', 'advanced_ff', 'medical_care', 'sso', 'medical_cert', 'ecdis'], 'the standard set follows the rank; yellow fever depends on the trading area and is not in it');
  const d = box.cpDraft();
  assert.deepEqual(Array.from(d.mandatory_certs).sort(), ['advanced_ff', 'bst', 'coc_master', 'ecdis', 'medical_care', 'medical_cert', 'polar_basic', 'sso']);
  assert.deepEqual(Array.from(d.flag_endorsements), ['LR']);
  assert.equal(d.rank, 'Master'); assert.equal(d.vessel_type, 'Bulk Carrier'); assert.deepEqual(Array.from(d.nationalities), ['UA']);

  // owner 04.12.2026: «Other» on every step; the words go to the seafarer as they are
  box.cpStart(null, false);
  dom.search = 'pool'; dom.values = { 'cp-rank': 'Master', 'cp-vessel-type': 'Bulk Carrier', 'cp-name': '', 'cp-desc': '' }; box.cpCitAny();
  dom.certs = []; dom.flags = []; dom.radio = null; dom.other = null;
  for (const k of keys.slice(1)) {
    go(k);
    assert.ok(/data-cp-other="1"/.test(host.innerHTML) && /id="cp-other-text"/.test(host.innerHTML), k + ' has «Other»');
  }
  go('visas');
  dom.other = { on: true, text: '  Saudi Arabia work visa  ' };
  go('special');
  dom.other = null;
  let ex = Array.from(box.cpDraft().extra_requirements);
  assert.deepEqual(ex.map((x) => [x.id, x.label, x.category]), [['other_visas', 'Saudi Arabia work visa', 'visas']], 'the words are kept as an extra requirement of that step');
  go('visas');
  assert.ok(/data-cp-other="1"[^>]* checked/.test(host.innerHTML) && /Saudi Arabia work visa/.test(host.innerHTML), 'and shown again on the step');
  dom.other = { on: false, text: 'Saudi Arabia work visa' };
  go('special'); dom.other = null;
  assert.equal(box.cpDraft().extra_requirements.length, 0, 'unticking «Other» takes it away');
  go('experience');
  dom.radio = 'other'; dom.other = { on: true, text: 'Ice class 1A, two winters' };
  go('coc'); dom.other = null; dom.radio = null;
  ex = Array.from(box.cpDraft().extra_requirements);
  assert.equal(box.cpDraft().experience, null, '«Other» experience is not a number');
  assert.deepEqual(ex.map((x) => [x.id, x.label]), [['other_experience', 'Ice class 1A, two winters']]);
  dom.extras = null;

  // saving right after the minimum includes nothing the operator has not seen
  box.cpStart(null, false);
  dom.certs = []; dom.radio = null; dom.cit = null; dom.search = 'pool';
  dom.values = { 'cp-rank': 'Master', 'cp-vessel-type': 'Bulk Carrier', 'cp-name': '', 'cp-desc': '' };
  box.cpCitAny();
  assert.equal(box.cpLeave(), true, 'the minimum alone is enough to save');
  assert.equal(box.cpDraft().nationalities, null, '«any» is sent as no restriction');
  assert.deepEqual(Array.from(box.cpDraft().mandatory_certs), [], 'no certificate is added before its step was seen');

  // editing keeps what the form does not know and adds nothing by itself
  const stored = { id: 'p1', name: 'Mine', rank: 'Chief of Everything', vessel_type: 'Icebreaker', status: 'active', mandatory_certs: ['bst', 'own_cert'], extra_requirements: [{ id: 'x', label: 'X', weight: 1 }], flag_endorsements: ['LR', 'ZZ'], experience: { min_months: 18 }, vessel_imo: '9074729', vessel_name: 'Old Star', embarkation_date: '2027-02-01' };
  box.cpStart(stored, false);
  dom.values = { 'cp-name': 'Mine', 'cp-rank': 'Chief of Everything', 'cp-vessel-type': 'Icebreaker', 'cp-desc': '' };
  assert.ok(/value="vessel" checked/.test(host.innerHTML) && /Old Star/.test(host.innerHTML) && /profile-step-save/.test(host.innerHTML), 'a saved profile shows its answer and can be saved at once');
  assert.ok(/value="Chief of Everything" selected/.test(host.innerHTML), 'a rank outside the list is kept as its own option');
  dom.search = 'vessel'; dom.values['cp-imo'] = '9074729'; dom.values['cp-join'] = '2027-02-01';
  go('experience');
  assert.ok(/value="min_months:18"[^>]* checked/.test(host.innerHTML), 'a stored number outside the choices is kept as its own choice');
  dom.radio = 'min_months:18';
  go('flags');
  assert.ok(/data-cp-flag="1" value="ZZ" checked/.test(host.innerHTML), 'a flag outside the list is kept');
  dom.flags = [{ value: 'LR', checked: true }, { value: 'ZZ', checked: true }];
  go('stcw'); dom.flags = [];
  assert.ok(/value="own_cert" checked/.test(host.innerHTML) && !/Standard set for/.test(host.innerHTML), 'an unknown certificate is kept, nothing is added to a saved profile');
  boxes();
  box.cpLeave();
  const e = box.cpDraft();
  assert.deepEqual(Array.from(e.mandatory_certs).sort(), ['bst', 'own_cert']);
  assert.equal(e.embarkation_date, '2027-02-01'); assert.equal(e.vessel_name, 'Old Star', 'a saved vessel name is not renamed behind the operator'); assert.equal(e.vessel_imo, '9074729');
  assert.equal(e.extra_requirements.length, 1); assert.deepEqual({ ...e.experience }, { min_months: 18 }); assert.deepEqual(Array.from(e.flag_endorsements), ['LR', 'ZZ']);
  assert.deepEqual(stored.mandatory_certs, ['bst', 'own_cert'], 'the stored profile itself is not touched before saving');

  // a profile saved before this rule keeps working without a vessel type
  box.cpStart({ id: 'p2', name: 'Any ship', rank: 'Master', vessel_type: null, status: 'active' }, false);
  assert.ok(/value="pool" checked/.test(host.innerHTML), 'a profile without a date is a search in advance');
  dom.search = 'pool';
  dom.values = { 'cp-name': 'Any ship', 'cp-rank': 'Master', 'cp-vessel-type': '', 'cp-desc': '' };
  assert.equal(box.cpLeave(), true);
  dom.values = {};

  // an archived profile is read-only: every step can be looked at, nothing is collected
  box.cpStart({ ...stored, status: 'archived' }, false);
  dom.values = {};
  box.cpGo(1);
  assert.ok(/disabled/.test(host.innerHTML) && !/profile-step-save/.test(host.innerHTML) && /restoreComplianceProfile/.test(host.innerHTML));

  // words on the profile card
  assert.equal(box.cpExperienceText({ rank: 'Master', vessel_type: 'Bulk Carrier', experience: { min_contracts: 1 } }), 'At least 1 contract');
  assert.equal(box.cpExperienceText({}), 'Not required');
  assert.equal(box.cpFlagsText({ flag_endorsements: ['LR', 'ZZ'] }), 'Liberia, ZZ');
  assert.equal(box.cpFlagsText({}), 'Not required');
  assert.equal(box.cpSearchText({}), 'In advance');
  assert.equal(box.cpSearchText({ vessel_name: 'Stand Star', embarkation_date: '2027-01-15' }), 'Stand Star · 15.01.2027');
  assert.equal(box.cpSearchText({ vessel_imo: '9074729', vessel_name: 'Stand Star', embarkation_date: '2027-01-15' }), 'Stand Star · IMO 9074729 · 15.01.2027');
  assert.equal(box.cpSearchText({ embarkation_date: '2027-01-15' }), 'Specific vessel · 15.01.2027');
  for (const qa of ['profile-search', 'crew-mobile-profile-search', 'profile-experience', 'profile-flags', 'crew-mobile-profile-experience', 'crew-mobile-profile-flags']) assert.ok(html.includes('data-qa="' + qa + '"'), qa + ' is on the profile card');

  // a form left on the other layout (the window became narrow) must not answer for this one
  let removed = 0;
  const plainAll = box.document.querySelectorAll;
  box.document.querySelectorAll = (q) => (q === '[data-cp-form]' ? [{ remove() { removed += 1; } }] : plainAll(q));
  box.cpStart(null, true);
  assert.equal(removed, 1, 'the form of the other layout is taken away before a new one is drawn');
  assert.ok(/data-cp-form="1"/.test(host.innerHTML), 'and the new one can be taken away in its turn');
  box.document.querySelectorAll = plainAll;

  // the phone has the same steps
  box.cpStart(null, true);
  assert.ok(/data-qa="crew-mobile-profile-form"/.test(host.innerHTML) && /value="vessel"/.test(host.innerHTML), 'the phone shows the same steps');
  for (const [fn, call] of [['renderComplianceProfileForm', /cpStart\(profile, ?false\)/], ['crewMobileProfileForm', /cpStart\(p, ?true\)/]]) {
    const at = html.indexOf('function ' + fn + '(');
    assert.ok(call.test(html.slice(at, html.indexOf('\n}', at))), fn + ' opens the steps');
  }
  const rs414 = fs.readFileSync(new URL('../src-tauri/src/commands/crewing_compliance.rs', import.meta.url), 'utf8');
  assert.ok(/pub flag_endorsements: Option<Option<Vec<String>>>/.test(rs414) && /pub experience: Option<Option<serde_json::Value>>/.test(rs414) && /pub vessel_imo: Option<Option<String>>/.test(rs414) && /pub vessel_name: Option<Option<String>>/.test(rs414) && /pub embarkation_date: Option<Option<String>>/.test(rs414), 'the fields travel to the server');
}

// Case 413: citizenship is the third criterion of a compliance profile.
{
  const start = html.indexOf('var CITIZENSHIP_COUNTRIES=');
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
  assert.equal(box.profileCitizenshipText({ nationalities: ['UA'] }), 'Ukraine', 'the list is the one of the app: the catalog of the server neither renames nor shortens it');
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

  // Case 930 (owner 22.12.2026, answer «930-countries» = 1): the countries of a vacancy are every citizenship of the seafarer's
  // profile. Three lists are one list: the nationality words of the profile, the bridge «word -> code» of the Jobs match and the
  // countries the crewing agent chooses from. The server of crewing pins the same codes (tests/test_crewing_p2_s2a_published_profiles.py).
  {
    const CODES_930 = 'AD AE AF AL AM AO AR AT AU AZ BA BB BD BE BF BG BH BI BJ BN BO BR BS BT BW BY BZ CA CF CG CH CI CL CM CN CO CR CU CV CY CZ DE DJ DK DO DZ EC EE EG ER ES ET FI FJ FM FR GA GB GD GE GH GM GN GQ GR GT GW GY HN HR HT HU ID IE IL IN IQ IR IS IT JM JO JP KE KG KH KI KM KP KR KW KZ LA LB LC LI LK LR LT LU LV LY MA MC MD ME MG MH MK ML MM MN MR MT MU MV MW MX MY MZ NA NE NG NI NL NO NP NR NZ OM PA PE PG PH PK PL PS PT PW PY QA RO RS RU RW SA SB SC SD SE SG SI SK SL SM SN SO SR SS SV SY SZ TD TG TH TJ TL TM TN TO TR TT TV TW TZ UA UG US UY UZ VE VN VU WS XK YE ZA ZM ZW'.split(' ');
    const words = JSON.parse('[' + html.match(/var NATIONALITIES = \[([\s\S]*?)\];/)[1] + ']').filter((n) => n !== 'Other');
    const bridge = vm.runInNewContext('(' + html.match(/\nvar JOBS_CITIZENSHIP_CODE=(\{[^\n]*\});\n/)[1] + ')');
    const list = Array.from(box.citizenshipCountries()).map((c) => Array.from(c));
    assert.equal(words.length, 189, 'the profile offers 189 nationalities and «Other»');
    assert.deepEqual(Object.keys(bridge).sort(), words.slice().sort(), 'every nationality of the profile has a country, and nothing else has');
    assert.deepEqual(list.map((c) => c[0]).sort(), CODES_930, 'the list of countries is those countries, once each');
    assert.deepEqual(Object.values(bridge).sort(), CODES_930, 'no two nationalities share a country');
    for (const c of list) assert.equal(bridge[c[2].split('|')[0]], c[0], c[1] + ' is found by the nationality word that stands for it');
    assert.deepEqual(list.slice(0, 6).map((c) => c[0]), ['UA', 'RU', 'IN', 'PH', 'ID', 'LK'], 'the six primary supply countries stay on top');
    const rest = list.slice(6).map((c) => c[1]);
    assert.deepEqual(rest, rest.slice().sort(), 'the rest is in alphabetic order');
    assert.equal(box.profileCitizenshipText({ nationalities: ['CY', 'NL'] }), 'Cyprus, Netherlands', 'a country outside the old 22 is named');
    // typing
    const find = (q, taken) => Array.from(box.citizenshipFind(q, taken || [], q ? 8 : 5)).map((c) => c[0]);
    assert.deepEqual(find(''), ['UA', 'RU', 'IN', 'PH', 'ID'], 'nothing typed: the first five, as before');
    assert.equal(find('cypr')[0], 'CY', 'Cyprus is in the list now');
    assert.equal(find('dutch')[0], 'NL', 'the nationality word finds the country');
    assert.equal(find('ukrainian')[0], 'UA', 'also when the word is typed in full');
    assert.ok(find('uk').slice(0, 2).includes('UA') && find('uk').slice(0, 2).includes('GB'), '«UK» offers the United Kingdom next to Ukraine');
    assert.equal(find('usa')[0], 'US');
    assert.equal(find('gb')[0], 'GB', 'the code finds the country');
    assert.equal(find('malt')[0], 'MT');
    assert.ok(find('ma').length === 8 && !find('ma').includes('RO'), 'names that start with the letters come before names that only contain them: ' + find('ma'));
    assert.ok(find('oman')[0] === 'OM' && find('oman').includes('RO'), 'and the ones that contain them follow');
    assert.ok(!find('ukr', ['UA']).includes('UA'), 'a chosen country is not offered again');
    assert.deepEqual(find('atlantis'), []);
    // the Jobs match of the seafarer reads the same table
    const jobs = { String, Array };
    vm.runInNewContext(html.match(/\nvar JOBS_CITIZENSHIP_CODE=\{[^\n]*\};\n/)[0] + html.match(/\nfunction jobsProfileCitizenshipCodes\(p\)\{[\s\S]*?\n\}\n/)[0] + html.match(/\nfunction jobsProfileAcceptsCitizenship\(p, nationality\)\{[\s\S]*?\n\}\n/)[0], jobs);
    assert.equal(jobs.jobsProfileAcceptsCitizenship({ nationalities: ['CY', 'GR'] }, 'Cypriot'), true, 'a Cypriot fits a vacancy for Cyprus');
    assert.equal(jobs.jobsProfileAcceptsCitizenship({ nationalities: ['GR'] }, 'Cypriot'), false);
    assert.equal(jobs.jobsProfileAcceptsCitizenship({ nationalities: ['CY'] }, 'Other'), false, '«Other» fits only a vacancy open to any citizenship');
    assert.equal(jobs.jobsProfileAcceptsCitizenship({}, 'Other'), true);
  }

  const comp413 = fs.readFileSync(new URL('../src-tauri/src/commands/crewing_compliance.rs', import.meta.url), 'utf8');
  assert.ok(/pub nationalities: Option<Option<Vec<String>>>,/.test(comp413) && /pub nationalities: Option<Vec<String>>,/.test(comp413), 'the app carries the criterion both ways');
}
// Case 582 (owner 06.12.2026): after another account had been on the device, a sign-in opens this
// account's own cache from the device instead of downloading the account again.
{
  const sync582 = fs.readFileSync(new URL('../src-tauri/src/commands/account_sync.rs', import.meta.url), 'utf8');
  const fn582 = sync582.match(/fn open_cached_account_profile\([\s\S]*?\n    \}\n/);
  assert.ok(fn582, 'the cache of the signed-in account is looked for on the device');
  assert.ok(/pending\.account_id/.test(fn582[0]) && !/pending\.email[^\n]*==|==[^\n]*pending\.email/.test(fn582[0]), 'the cache is recognised by the account id the server confirmed, never by e-mail');
  assert.ok(/"sync_account_id"\) != account/.test(fn582[0]) && /is_demo/.test(fn582[0]) && /has_current_consent/.test(fn582[0]), 'another account, the demo and a cache without consent are never opened');
  assert.ok(!/http_json|client\(\)|bearer_auth/.test(fn582[0]), 'opening the cache sends nothing');
  assert.ok(/restore_session\(state, context\)\?;\s*if let Some\(opened\) = open_cached_account_profile\(/.test(sync582), 'the device is looked at before anything is downloaded');
  assert.ok(/pub\(crate\) fn write_login\(/.test(rust) && /app_login::write_login\(/.test(fn582[0]), 'the session is written by the one login writer');
  assert.ok(/if\(result\.cached!==true\)showToast\(/.test(html), 'a profile opened from the device is not announced as downloaded');
}
// tasks/084 (owner 10.12.2026): the crewing operator writes to the seafarer from the card of his response; Skipi sends the e-mail.
{
  const intakeRs = fs.readFileSync(new URL('../src-tauri/src/commands/crewing_intake.rs', import.meta.url), 'utf8');
  const libRs = fs.readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
  for (const cmd of ['crewing_intake_response_messages', 'crewing_intake_response_message_send']) {
    assert.ok(new RegExp('pub\\(crate\\) async fn ' + cmd + '\\(').test(intakeRs) && libRs.includes('commands::crewing_intake::' + cmd + ','), cmd + ' exists and is registered');
  }
  assert.ok(/crewing_intake_response_message_send\([\s\S]{0,700}?&\["response-messages"\][\s\S]{0,200}?Method::POST, url, Some\(body\), true\)/.test(intakeRs),
    'sending posts the text to the response-messages route and treats a broken connection as an unknown outcome');
  const cut = (name) => { const at = html.indexOf('function ' + name + '('); assert.ok(at >= 0, name + ' exists'); return html.slice(at, html.indexOf('\n}\n', at) + 3); };
  const texts = html.slice(html.indexOf('var PILOT_MESSAGE_TEXT = {'), html.indexOf('function pilotMessageT('));
  const draw = (detail, lang, summary) => new Function('detail', 'lang', 'summary',
    texts + cut('pilotMessageT') + cut('pilotCardMessageHtml')
    + 'function getUiLang(){return lang;} function pilotDetail(){return detail;} function pilotCardResponseSummary(){return summary;}'
    + 'function escapeHtml(v){return String(v).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");} function escapeAttr(v){return escapeHtml(v).replace(/"/g,"&quot;");}'
    + 'function cardSafeText(v){return String(v==null?"":v);} return pilotCardMessageHtml();')(detail, lang, summary);
  const base = { card: {}, messageDraft: '', messageSending: false, messageNote: null, messages: [] };
  assert.equal(draw(base, 'en', null), '', 'an ordinary letter has no message block: only a response has a seafarer Skipi may write to');
  assert.equal(draw({ ...base, card: null }, 'en', {}), '', 'nothing is drawn before the card is loaded');
  const en = draw(base, 'en', {});
  assert.ok(en.includes('data-qa="pilot-section-message"') && en.includes('data-qa="pilot-message-text"') && en.includes('data-qa="pilot-message-send"') && en.includes('Skipi sends your text'),
    'the card of a response offers a text field and Send, and says that Skipi sends the letter');
  assert.ok(!/[А-Яа-яЁё]/.test(en), 'no Russian in the English block');
  assert.ok(draw(base, 'ru', {}).includes('Skipi отправит ваш текст моряку'), 'the block is in Russian for a Russian interface');
  const sent = draw({ ...base, messageNote: { state: 'ok', text: 'The message was sent.' },
    messages: [{ id: '1', text: 'Thank you <b>', state: 'sent', created_at: '2026-12-10T12:00:00Z' }, { id: '2', text: 'again', state: 'failed', created_at: '2026-12-10T12:05:00Z' }] }, 'en', {});
  assert.ok(sent.includes('data-qa="pilot-message-list"') && sent.includes('Thank you &lt;b&gt;') && sent.includes('2026-12-10 12:00') && /data-state="failed"[\s\S]*not sent/.test(sent),
    'what was written is listed under the field, escaped, with what did not leave marked as not sent');
  assert.ok(/disabled/.test(draw({ ...base, messageSending: true }, 'en', {})), 'while a message is being sent the field and the button are held');
  const send = cut('pilotResponseMessageSend');
  assert.ok(/if \(!text\) \{ d\.messageNote = \{ state:'error', text:pilotMessageT\('empty'\) \}/.test(send) && send.indexOf("pilotMessageT('empty')") < send.indexOf("invoke('crewing_intake_response_message_send'"),
    'an empty text sends nothing');
  assert.ok(/status === 409\) key = 'no_address'/.test(send) && /status === 429\) key = 'too_many'/.test(send) && /key = 'unknown'/.test(send),
    'no address, the daily limit and an unknown outcome are told apart');
  // tasks/106 (concept A): writing to the seafarer lives in the «Contact» card beside his documents, under the answer.
  assert.ok(/'<div data-qa="pilot-section-message-fold">' \+ message \+ '<\/div>'/.test(html) && /pilotResponseContactLoad\(\); pilotResponseMessagesLoad\(\); pilotSeafarerDocsLoad\(\); \}/.test(html)
    && html.indexOf("crewCardContactHtml() + '</section>'") > -1 && html.indexOf("crewCardContactHtml() + '</section>'") < html.indexOf("pilotCardFold('crew-flow-actions-fold'"),
    'writing to the seafarer is in the Contact card under the answer, before the actions, and its list is loaded with the card');
}
// tasks/084 (owner 10.12.2026): the operator asks for access to the seafarer's documents and, once he allows, sees and saves them.
{
  const intakeRs = fs.readFileSync(new URL('../src-tauri/src/commands/crewing_intake.rs', import.meta.url), 'utf8');
  const libRs = fs.readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
  for (const cmd of ['crewing_intake_document_access_request', 'crewing_seafarer_documents', 'crewing_seafarer_document_save']) {
    assert.ok(new RegExp('pub\\(crate\\) async fn ' + cmd + '\\(').test(intakeRs) && libRs.includes('commands::crewing_intake::' + cmd + ','), cmd + ' exists and is registered');
  }
  assert.ok(/crewing_intake_document_access_request\([\s\S]{0,600}?&\["document-access"\][\s\S]{0,200}?Method::POST/.test(intakeRs), 'the request goes to the crewing server, which knows whose account responded');
  assert.ok(/"\/api\/app\/crewing\/seafarer-documents"/.test(intakeRs) && /"\/api\/app\/crewing\/seafarer-documents\/file"/.test(intakeRs) && /"as": "json"/.test(intakeRs)
    && /write_saved_copy\(&intake_id, &name, &bytes\)/.test(intakeRs), 'the list and the files come from the accounts server and a file is saved beside the other copies of the card');
  const cut = (name) => { const at = html.indexOf('function ' + name + '('); assert.ok(at >= 0, name + ' exists'); return html.slice(at, html.indexOf('\n}\n', at) + 3); };
  const texts = html.slice(html.indexOf('var PILOT_DOCS_TEXT = {'), html.indexOf('function pilotDocsT('));
  const draw = (detail, lang, summary) => new Function('detail', 'lang', 'summary',
    texts + cut('pilotDocsT') + cut('pilotCardSeafarerDocsHtml')
    + 'function getUiLang(){return lang;} function pilotDetail(){return detail;} function pilotCardResponseSummary(){return summary;}'
    + 'function escapeHtml(v){return String(v).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");} function escapeAttr(v){return escapeHtml(v).replace(/"/g,"&quot;");}'
    + 'function escapeJsString(v){return String(v).replace(/\\\\/g,"\\\\\\\\").replace(/\x27/g,"\\\\\x27");} function cardSafeText(v){return String(v==null?"":v);} return pilotCardSeafarerDocsHtml();')(detail, lang, summary);
  const base = { card: {}, docs: null, docsAsking: false, docsNote: null, docsSaved: {} };
  assert.equal(draw(base, 'en', null), '', 'an ordinary letter has no documents section: there is no seafarer to ask');
  const closed = draw(base, 'en', {});
  assert.ok(closed.includes('data-state="none"') && closed.includes('data-qa="pilot-docs-ask"') && closed.includes('Request access to documents') && /decides himself/.test(closed) && !closed.includes('pilot-docs-item'),
    'until asked the documents are closed and the card offers to ask');
  assert.ok(!/[А-Яа-яЁё]/.test(closed) && draw(base, 'ru', {}).includes('Запросить доступ к документам'), 'English first, Russian for a Russian interface');
  const asked = draw({ ...base, docs: { state: 'requested', documents: [] } }, 'en', {});
  assert.ok(/The request is sent/.test(asked) && /told in Skipi and by e-mail/.test(asked) && !asked.includes('data-qa="pilot-docs-ask"') && asked.includes('data-qa="pilot-docs-refresh"'),
    'after asking the card says he was told and waits for his answer - no second request button');
  for (const [state, word] of [['declined', 'declined'], ['revoked', 'closed the access']]) {
    const no = draw({ ...base, docs: { state, documents: [] } }, 'en', {});
    assert.ok(no.includes(word) && no.includes('Ask again') && !no.includes('pilot-docs-item'), state + ': said plainly, nothing is shown, he can be asked again');
  }
  const open = draw({ ...base, docsSaved: { 'd-1': { loading: false, path: '/home/x/Downloads/Skipi/Crewing/i/coc.pdf' } },
    docs: { state: 'granted', documents: [{ id: 'd-1', title: 'CoC <b>', file_name: 'coc.pdf', doc_number: 'UA-1', issued_by: 'Admin', valid_to: '2028-01-01' }, { id: 'd-2', title: 'Passport', file_name: '' }] } }, 'en', {});
  assert.ok((open.match(/data-qa="pilot-docs-item"/g) || []).length === 2 && open.includes('CoC &lt;b&gt;') && /No\. UA-1 \u00b7 Admin \u00b7 valid to 2028-01-01/.test(open),
    'once he allows, his documents are listed with number, issuer and validity, escaped');
  assert.ok(/data-qa="pilot-docs-save" onclick="pilotSeafarerDocSave\('d-1'\)"/.test(open) && open.includes('data-qa="pilot-docs-open"') && open.includes('Saved to: /home/x/Downloads/Skipi/Crewing/i/coc.pdf')
    && open.includes('data-qa="pilot-docs-nofile"') && !/pilotSeafarerDocSave\('d-2'\)/.test(open), 'a document with a file can be downloaded and opened; one without a file says so');
  assert.ok(draw({ ...base, docs: { state: 'granted', documents: [] } }, 'en', {}).includes('data-qa="pilot-docs-empty"'), 'an allowed access with no documents says so');
  const ask = cut('pilotSeafarerDocsAsk');
  assert.ok(/invoke\('crewing_intake_document_access_request'/.test(ask) && /err\.status === 409\) \? 'no_account' : 'failed'/.test(ask), 'a seafarer without an account and a request that did not leave are told apart');
  // tasks/106 (concept A): his documents and «Contact» stand side by side under the answer, before the actions.
  const docsAt = html.indexOf('data-qa="pilot-section-seafarer-docs-fold"><h2>');
  assert.ok(docsAt > -1 && docsAt < html.indexOf("crewCardContactHtml() + '</section>'")
    && html.indexOf("crewCardContactHtml() + '</section>'") < html.indexOf("pilotCardFold('crew-flow-actions-fold'"), 'the documents stand beside «Contact», under the answer and before the actions');
}
// Cases 734 and 414 (owner 11.12.2026): the first live response «дошёл не полностью», six responses read as one line,
// and the card was «слишком перегруженный». The queue row names the vacancy answered and the time; the card of a
// response opens on who answered what; the apps carry what the server sends about the person.
{
  const intakeRs = fs.readFileSync(new URL('../src-tauri/src/commands/crewing_intake.rs', import.meta.url), 'utf8');
  const headline = intakeRs.slice(intakeRs.indexOf('pub(crate) struct CandidateResponseHeadline {'), intakeRs.indexOf('pub(crate) struct CandidateResponseSummary {'));
  for (const f of ['age_years', 'age_precision', 'citizenship', 'experience_days', 'last_vessel_name', 'last_vessel_sign_off', 'last_vessel_type', 'last_vessel_rank', 'last_vessel_size', 'last_vessel_size_unit']) {
    assert.ok(new RegExp('pub ' + f + ': Option<').test(headline), 'the native row of the feed carries ' + f + ' (the screen reads it; the web already showed it)');
  }
  const summaryRs = intakeRs.slice(intakeRs.indexOf('pub(crate) struct CandidateResponseSummary {'));
  for (const f of ['last_vessel_type', 'last_vessel_rank', 'last_vessel_size', 'last_vessel_size_unit']) {
    assert.ok(new RegExp('pub ' + f + ': Option<').test(summaryRs.slice(0, summaryRs.indexOf('\n}\n'))), 'the native card summary carries ' + f);
  }
  const cut = (name) => { let at = html.indexOf('\nfunction ' + name + '('); if (at < 0) at = html.indexOf('\nasync function ' + name + '('); assert.ok(at >= 0, name + ' exists'); return html.slice(at, html.indexOf('\n}\n', at) + 3); };
  const store = {};
  const env = 'var crewState = { crewFlowProfiles: { "p-734": { id: "p-734", name: "Master - Bulk, Dec" } } };'
    + 'var localStorage = { getItem: function(k){ return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; }, setItem: function(k, v){ store[k] = String(v); } };'
    + 'function getUiLang(){ return lang; } function crewFlowTr(k){ return k === "name_absent" ? "name not given" : k; }'
    + 'function crewFlowFactsFor(){ return {}; } function crewFlowNameOrigin(){ return ""; } function crewFlowRankStateLabel(){ return ""; }'
    + 'function crewFlowChannelLabel(){ return "e-mail"; } function pilotCardAgeText(){ return ""; } function pilotCardDurationText(){ return ""; } function cardT(k){ return k; }'
    + 'function escapeHtml(v){return String(v).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");} function escapeAttr(v){return escapeHtml(v).replace(/"/g,"&quot;");}'
    + 'function cardSafeText(v){return String(v==null?"":v);}';
  const run = (expr, lang = 'en') => new Function('store', 'lang', env
    + html.slice(html.indexOf('var CREW_FLOW_SOURCE_TEXT = {'), html.indexOf('function crewFlowSourceLabel('))
    + "var CARD_SAVED_FILES_KEY = 'skipi-crew-flow-saved-files-v1';"
    + ['crewFlowProfileCache', 'crewFlowSourceLabel', 'crewFlowResponseHeadline', 'crewFlowResponseName', 'crewFlowRowNameState', 'crewFlowRowTitleHtml', 'crewFlowRowSubtitle',
       'crewFlowRowWhenText', 'crewFlowRowVacancyName', 'crewFlowRowVacancyHtml', 'cardSavedFilesAll', 'cardSavedFilesFor', 'cardSavedFileRemember', 'cardSavedFileForget', 'cardFreshDetail'].map(cut).join('\n')
    + 'return (' + expr + ');')(store, lang);
  const anon = '{ intake_id: "i-6", source: "skipi_response", content_type: "message/rfc822", primary_profile_id: "p-734", created_at: "2026-12-11T11:02:38",'
    + ' summary: { candidate_name: null }, response_headline: { rank: "Master", rank_state: "from_snapshot", first_name: null, surname: null } }';
  const vac = run('crewFlowRowVacancyHtml(' + anon + ')');
  assert.ok(/data-qa="crew-flow-row-vacancy-name">Vacancy: Master - Bulk, Dec</.test(vac) && /data-qa="crew-flow-row-when">[^<]*11 Dec[^<]*</.test(vac), 'a row of responses names the vacancy answered and the time: ' + vac);
  assert.ok(/Вакансия: Master - Bulk, Dec/.test(run('crewFlowRowVacancyHtml(' + anon + ')', 'ru')), 'and in Russian for a Russian interface');
  const unknownVac = run('crewFlowRowVacancyHtml(Object.assign(' + anon + ', { primary_profile_id: "p-unknown" }))');
  assert.ok(!/p-unknown|Vacancy/.test(unknownVac) && /crew-flow-row-when/.test(unknownVac), 'a vacancy this screen cannot name is not replaced by its identifier; the time stays');
  const letterRow = run('crewFlowRowVacancyHtml({ intake_id: "i-7", source: "inbound", primary_profile_id: "p-734", created_at: "2026-12-11T11:02:38" })');
  assert.ok(!/Vacancy/.test(letterRow) && /crew-flow-row-when/.test(letterRow), 'a letter is not said to answer a vacancy');
  const anonTitle = run('crewFlowRowTitleHtml(' + anon + ')');
  assert.ok(/data-qa="crew-flow-row-response-rank">Master</.test(anonTitle) && /data-name="none"/.test(anonTitle) && /name not given/.test(anonTitle),
    'a response without a name shows the post it answered and still says the name was not given: ' + anonTitle);
  assert.ok(!/Master/.test(run('crewFlowRowSubtitle(' + anon + ')')), 'and the post is not said twice');
  assert.ok((html.match(/crewFlowRowVacancyHtml\(item\)/g) || []).length >= 3, 'both rows of the feed carry the line');
  // The first screen of a response.
  assert.ok(/\+ pilotCardFirstScreenHtml\(\)\s*\+ pilotCardVerdictHtml\(\)/.test(html), 'the card opens on who answered which vacancy, above the verdict');
  const first = cut('pilotCardFirstScreenHtml');
  assert.ok(first.includes('data-qa="pilot-first-vacancy"') && first.includes('data-qa="pilot-first-open-cv"') && first.includes('data-qa="pilot-first-write"') && first.includes('data-qa="pilot-first-record-name"'),
    'the first screen says the vacancy and the time and offers «Open CV», «Write to the seafarer» and, without a name, «Record the name»');
  assert.ok(/before 0\.4\.218/.test(first) && /до версии 0\.4\.218/.test(first), 'a response without a name says why it is so, in both languages');
  assert.ok(/if \(responded\) pid = responded;/.test(cut('pilotCardVerdictHtml')), 'the answer of a response is given for the vacancy answered, not for the profile chosen in the queue');
  assert.ok(html.includes("pilotCardFold('pilot-section-more'") && html.includes("'CV and files received'") && html.includes('Seafarer\'s documents in Skipi (by his permission)'),
    'rare sections are one section, and the two «documents» have different names');
  assert.ok(!/synthetic data only|только синтетические данные/.test(html), 'a real response is not labelled «synthetic data only» (664, item 8)');
  // The saved copy of a file survives a refresh of the card (664, item 1).
  run('cardSavedFileRemember("i-6", 0, "/d/Skipi/Crewing/i-6/attachment-0.pdf", 3072)');
  const kept = run('cardFreshDetail("i-6", 1).attach["0"]');
  assert.ok(kept && kept.path === '/d/Skipi/Crewing/i-6/attachment-0.pdf' && kept.loading === false, 'a new card object of the same record knows the saved copy');
  assert.ok(!run('cardFreshDetail("i-other", 1).attach["0"]'), 'and never the copy of another record');
  run('cardSavedFileForget("i-6", 0)');
  assert.ok(!run('cardFreshDetail("i-6", 2).attach["0"]'), 'forgotten after a failed open');
  assert.ok(/cardSavedFileRemember\(d\.intakeId, ordinal/.test(cut('pilotAttachmentDownload')) && /cardSavedFileForget\(d\.intakeId, ordinal\)/.test(cut('pilotAttachmentOpenSaved')),
    'the download remembers the copy; an open that fails forgets it and leaves «Download»');
}
// Case 237, slice 1 (owner 01.12.2026): Seafarers DB is the crewing company's card index on the accounts server.
// «Save to Seafarers DB» on a Crew Flow card writes there (on a computer, a phone and in the web alike), and the tab is a
// screen - list, card, status, «ex-crew» mark, notes - not a stub.
{
  const cut = (name) => { let at = html.indexOf('\nfunction ' + name + '('); if (at < 0) at = html.indexOf('\nasync function ' + name + '('); assert.ok(at >= 0, name + ' exists'); return html.slice(at, html.indexOf('\n}\n', at) + 3); };
  const seafarers = ctx.ROLE_MODULES.crewing.find((x) => x.k === 'seafarers');
  assert.equal(seafarers.live, 'seafarers', 'the Seafarers DB tab is a live screen');
  assert.ok(/if\(roleCurrentKey==='seafarers'\)return sfDbMount\(\);/.test(cut('crewModuleMount')) && /key==='seafarers'\)sfDbRender\(\)/.test(cut('crewMobileMount')),
    'the tab mounts the screen on a computer and on a phone');
  const libRs = fs.readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
  const intakeRs = fs.readFileSync(new URL('../src-tauri/src/commands/crewing_intake.rs', import.meta.url), 'utf8');
  for (const c of ['list', 'save', 'update', 'remove']) {
    assert.ok(libRs.includes('commands::crewing_intake::crewing_seafarers_' + c + ','), 'crewing_seafarers_' + c + ' is registered');
    assert.ok(html.includes("invoke('crewing_seafarers_" + c + "'"), 'and the page calls crewing_seafarers_' + c);
  }
  assert.ok(/const SEAFARERS_DB: &str = "\/api\/app\/crewing\/seafarers";/.test(intakeRs) && /fn seafarer_card_path/.test(intakeRs),
    'the commands go to the accounts server; a card id is checked before it reaches the path');
  const actions = cut('crewFlowActionsHtml');
  assert.ok(!/!native \|\| noName/.test(actions) && !/save_web_note/.test(actions), 'the save button is not switched off in the web any more');
  assert.ok(!/crewNotCarriedOver/.test(cut('crewFlowSaveToSeafarers')), 'the save is not a stub');

  const calls = [], toasts = [], marks = [];
  const card = { person_ref: 'PR-0123456789abcdef', response_summary: { rank: 'Master', experience_rank: 'Chief Officer', citizenship: 'Ukrainian',
    experience_days: 900, age_years: 41, last_vessel_name: 'MV Test', last_vessel_type: 'Bulk Carrier', last_vessel_rank: 'Chief Officer', last_vessel_sign_off: '2026-08-01' } };
  const box = {
    console, calls, toasts, marks, card, lang: 'en', answer: { item: { id: 'c1', name: 'Ivan Petrenko', status: 'prospect' }, created: true },
    invoke: async (cmd, args) => { calls.push([cmd, args]); if (box.fail) throw box.fail; return box.answer; },
    showToast: (text, kind) => toasts.push([text, kind]), logError: () => {}, crewFlowRerender: () => {},
    crewFlowMarkRead: (id, action, extra) => marks.push([id, action, extra]),
    crewFlowTr: (k) => k, getUiLang: () => box.lang, crewTr: (k) => k,
    crewFlowFactsFor: () => ({ 'contact:email': 'ivan@test.invalid' }), pilotCardResolvedName: () => ({ name: 'Ivan Petrenko' }),
    crewFlowLoadedCard: (id) => (id === 'i-1' ? box.card : null), crewFlowDeliveredContact: () => null,
    crewState: { seafarers: [], seafarersLoaded: true, seafarerSearch: '', selectedSeafarer: null, view: 'seafarers' },
    escapeHtml: (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    escapeAttr: (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'), escapeJsString: (v) => String(v),
    crewFlowRowWhenText: (v) => (v ? '12 Dec' : ''),
  };
  vm.runInNewContext("var CREW_FLOW_PERSON_REF = /^PR-[0-9a-f]{16}$/;\n" + html.slice(html.indexOf('var SFDB_STATUSES='), html.indexOf('\nfunction sfDbStatusLabel('))
    + ['crewMT', 'crewFlowPersonIdentity', 'crewFlowApplicantSummary', 'crewFlowSeafarerCard', 'crewFlowSaveToSeafarers', 'sfDbStatusLabel', 'sfDbErrorText', 'sfDbMobile',
       'sfDbRemember', 'sfDbFind', 'sfDbFilterValues', 'sfDbShown', 'sfDbRowMeta', 'sfDbListHtml', 'sfDbDays', 'sfDbFacts', 'sfDbCardHtml'].filter((n) => n !== 'sfDbFilterValues' || html.includes('function sfDbFilterValues(')).map(cut).join('\n'), box);
  await vm.runInNewContext("crewFlowSaveToSeafarers('i-1')", box);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'crewing_seafarers_save');
  const sent = JSON.parse(JSON.stringify(calls[0][1].card));
  assert.deepEqual([sent.person_key, sent.intake_id, sent.name, sent.rank, sent.nationality, sent.email],
    ['PR-0123456789abcdef', 'i-1', 'Ivan Petrenko', 'Chief Officer', 'Ukrainian', 'ivan@test.invalid'],
    'the person travels under the stable key, with the rank HE named - not the rank of the vacancy');
  assert.deepEqual([sent.summary.responded_to, sent.summary.last_vessel_name, sent.summary.experience_days, sent.summary.age_years], ['Master', 'MV Test', 900, 41],
    'the vacancy answered and the last contract go along as the summary');
  assert.deepEqual(JSON.parse(JSON.stringify(marks)), [['i-1', 'saved_to_db', { saved_to_db: true }]], 'the response is marked saved only after the server took it');
  assert.deepEqual(toasts.pop(), ['Saved to Seafarers DB.', 'success']);
  assert.equal(vm.runInNewContext('crewState.seafarers.length', box), 1, 'a loaded list learns the new card without a reload');
  box.fail = 'no_workspace';
  await vm.runInNewContext("crewFlowSaveToSeafarers('i-1')", box);
  assert.equal(marks.length, 1, 'a refused save marks nothing');
  assert.ok(/save_failed/.test(toasts.pop()[0]), 'and says so');
  box.fail = null;
  await vm.runInNewContext("crewFlowSaveToSeafarers('i-other')", box);
  assert.equal(calls.length, 2, 'a card that has not arrived is not saved under a guess');

  box.crewState.seafarers = [
    { id: 'a'.repeat(32), name: 'Ivan <Petrenko>', rank: 'Chief Officer', nationality: 'Ukrainian', email: 'ivan@test.invalid', status: 'standby', ex_crew: true, notes: 'good hand',
      summary: { experience_days: 900, last_vessel_name: 'MV Test', responded_to: 'Master' }, saved_at: '2026-12-12T10:00:00' },
    { id: 'b'.repeat(32), name: 'Petro Sydorenko', rank: 'Master', nationality: '', email: '', status: 'prospect', ex_crew: false, notes: '', summary: {}, saved_at: '2026-12-12T10:00:00' }];
  const list = vm.runInNewContext('sfDbListHtml()', box);
  assert.equal((list.match(/data-qa="seafarers-row"/g) || []).length, 2);
  assert.ok(list.includes('★ Ivan &lt;Petrenko&gt;') && list.includes('Chief Officer · Ukrainian') && list.includes('>Standby<'), 'a row: name (escaped), rank, citizenship, status; ex-crew is starred: ' + list);
  box.crewState.seafarerSearch = 'sydor';
  assert.equal((vm.runInNewContext('sfDbListHtml()', box).match(/data-qa="seafarers-row"/g) || []).length, 1, 'the search narrows the list');
  box.crewState.seafarerSearch = ''; box.crewState.seafarers.length = 0;
  assert.ok(/data-qa="seafarers-empty"/.test(vm.runInNewContext('sfDbListHtml()', box)) && /Save to Seafarers DB/.test(vm.runInNewContext('sfDbListHtml()', box)), 'an empty base says how a seafarer gets into it');
  const shown = vm.runInNewContext("sfDbCardHtml({ id: 'a'.repeat(32), name: 'Ivan Petrenko', rank: 'Chief Officer', nationality: 'Ukrainian', email: '', status: 'standby', ex_crew: true, notes: 'good <hand>',"
    + " summary: { experience_days: 900, experience_rank: 'Chief Officer', last_vessel_name: 'MV Test', last_vessel_rank: 'Chief Officer', responded_to: 'Master' }, saved_at: '2026-12-12T10:00:00' })", box);
  for (const qa of ['seafarers-card-name', 'seafarers-status', 'seafarers-excrew', 'seafarers-notes', 'seafarers-notes-save', 'seafarers-remove']) assert.ok(shown.includes('data-qa="' + qa + '"'), 'the card has ' + qa);
  assert.ok(/<option value="standby" selected>/.test(shown) && /data-qa="seafarers-excrew" checked/.test(shown) && shown.includes('good &lt;hand&gt;'), 'the card shows the operator\'s own marks');
  assert.ok(shown.includes('2 y 6 mo · Chief Officer') && shown.includes('Chief Officer · MV Test') && shown.includes('>Master<'), 'and the sea service, the last contract and the vacancy answered: ' + shown);
  {
    // Case 237 (route 0.4.237): the base of an agency is picked through by rank and by vessel type, not by search alone
    const keep = vm.runInNewContext('JSON.stringify(crewState.seafarers)', box);
    box.crewState.seafarers = [
      { id: 'a', name: 'Ivan Petrenko', rank: 'Chief Officer', nationality: 'Ukrainian', status: 'standby', summary: { last_vessel_type: 'Bulk Carrier' } },
      { id: 'b', name: 'Oleh Bondar', rank: 'Chief Officer', nationality: 'Ukrainian', status: 'standby', summary: { last_vessel_type: 'Container' } },
      { id: 'c', name: 'Jose Cruz', rank: 'Master', nationality: 'Filipino', status: 'standby', summary: { last_vessel_type: 'Bulk Carrier' } },
      { id: 'd', name: 'No Facts', rank: '', nationality: '', status: 'standby', summary: {} }];
    const shown = () => vm.runInNewContext("sfDbShown().map(function(r){return r.id}).join('')", box);
    assert.equal(typeof box.sfDbFilterValues, 'function', 'case 237: the screen knows which ranks and vessel types its cards carry');
    assert.deepEqual(JSON.parse(vm.runInNewContext("JSON.stringify([sfDbFilterValues('rank'), sfDbFilterValues('type')])", box)), [['Chief Officer', 'Master'], ['Bulk Carrier', 'Container']],
      'case 237: the choices are the ranks and the vessel types of the saved cards, each once, in A-Z order');
    box.crewState.seafarerRank = 'Chief Officer';
    assert.equal(shown(), 'ab', 'case 237: a rank picks the seafarers of that rank');
    box.crewState.seafarerType = 'Bulk Carrier';
    assert.equal(shown(), 'a', 'case 237: rank and vessel type together');
    box.crewState.seafarerRank = '';
    assert.equal(shown(), 'ac', 'case 237: a vessel type alone — by the vessel of the last contract');
    box.crewState.seafarerSearch = 'jose';
    assert.equal(shown(), 'c', 'case 237: the search narrows what the choices left');
    box.crewState.seafarerSearch = ''; box.crewState.seafarerType = '';
    assert.equal(shown(), 'abcd', 'case 237: with nothing chosen everybody is listed, as before');
    assert.ok(/data-qa="seafarers-filter-' \+ key \+ '"/.test(html), 'case 237: the two choices stand under the search');
    box.crewState.seafarers = JSON.parse(keep);
  }
  box.lang = 'ru';
  assert.ok(/В резерве/.test(vm.runInNewContext("sfDbStatusLabel('standby')", box)) && /рабочее место крюинга/.test(vm.runInNewContext("sfDbErrorText('no_workspace')", box)), 'Russian interface has its words');
}
// Case 664, item 5 (crewing-business 10–11.12.2026; route 0.4.237): the letter with candidates had one wording — «Dear
// customer, For your order…». A first offer to the publisher of a vacancy, who ordered nothing from the agency, has its own.
{
  const whole = (name) => (new RegExp('\\n(function ' + name + '\\([^)]*\\) ?\\{[\\s\\S]*?\\n\\})\\n').exec(html) || ['', ''])[1];
  const texts = (html.match(/var PROFILE_SHORTLIST_TEXT = \{[\s\S]*?\n\};/) || [''])[0];
  const box = { lang: 'en' };
  vm.createContext(box);
  vm.runInContext('function getUiLang(){return lang}\n' + texts + '\n' + whole('profileShortlistT') + '\n' + whole('profileLetterLead'), box);
  const lead = (kind) => vm.runInContext("JSON.stringify(profileLetterLead(" + JSON.stringify(kind) + ", 'Chief Officer', 'Bulk Carrier', 'CO bulk Q1', 3, 'not stated'))", box);
  const order = JSON.parse(lead('order')), offer = JSON.parse(lead('offer'));
  assert.ok(order.subject === 'Candidates for your order: Chief Officer, Bulk Carrier' && order.greeting === 'Dear customer,' && /^For your order — Chief Officer on Bulk Carrier \(profile “CO bulk Q1”, version 3\)/.test(order.lead),
    'the letter for a customer\'s order reads as before: ' + JSON.stringify(order));
  assert.ok(offer.subject === 'Candidates for your vacancy: Chief Officer, Bulk Carrier' && offer.greeting === 'Dear Sir or Madam,' && /^You are looking for a Chief Officer on Bulk Carrier\./.test(offer.lead)
    && !/order|customer|profile|version|CO bulk Q1/i.test(offer.subject + offer.greeting + offer.lead),
    'a first offer names the vacancy, not an order, and carries nothing of the agency\'s own records: ' + JSON.stringify(offer));
  box.lang = 'ru';
  const ru = JSON.parse(lead('offer'));
  assert.ok(/вашу вакансию/.test(ru.subject) && !/заказ/i.test(ru.subject + ru.greeting + ru.lead), 'the same in Russian: ' + JSON.stringify(ru));
  assert.ok(/data-qa="profile-letter-kind-' \+ k \+ '"/.test(html) && /profileLetterLead\(ls\.kind,/.test(whole('profileLetterCompose')) && /kind:'order'/.test(whole('profileLetterStateFor')),
    'the letter panel offers the two kinds, composes by the chosen one and opens on the order as before');
}
console.log('role_modules_harness: ok');
