// Case 222 (owner 02.12.2026): Skipi is not used without the consent, and the text is the same
// as on the account server (v2). Runs the real functions from dist/index.html.
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
const rust = fs.readFileSync(new URL('../src-tauri/src/commands/account_sync.rs', import.meta.url), 'utf8');
const notice = JSON.parse(html.match(/^var accountSyncNotice=(\{.*\});$/m)[1]);

function fnSource(name) {
  const at = html.indexOf('async function ' + name + '(');
  assert.ok(at >= 0, name + ' exists');
  let depth = 0, i = html.indexOf('{', at);
  for (; i < html.length; i++) { if (html[i] === '{') depth++; else if (html[i] === '}' && --depth === 0) break; }
  return html.slice(at, i + 1);
}

// 1. The text: v2, no «continue without», the hash the app checks is the hash of what is shown.
assert.equal(notice.version, 'seafarer-sync-2026-12-02-v2');
for (const lang of ['ru', 'en']) {
  const n = notice[lang], all = JSON.stringify(n);
  assert.ok(!/Continue without|Продолжить без|добровольн|voluntary/i.test(all), lang + ': nothing offers to go on without the consent');
  assert.ok(/без этого согласия пользоваться Skipi нельзя|cannot use Skipi without this consent/.test(all), lang + ': says the consent is required');
  const canonical = [n.title, ...n.paragraphs, n.sync_label, n.health_label, n.privacy_label + ': ' + notice.privacy_url].join('\n\n');
  const sha = (await import('node:crypto')).createHash('sha256').update(canonical, 'utf8').digest('hex');
  assert.equal(sha, n.notice_sha256, lang + ': hash matches the shown text');
  assert.ok(rust.includes('(CONSENT_VERSION, "' + lang + '") => Some("' + sha + '")'), lang + ': the app accepts exactly this text');
}

// 2. A signed-in profile whose account never consented: decline → signed out, asked again next time.
async function autoLink(answer) {
  const seen = { labels: null, loggedOut: 0, enabled: [] };
  const env = {
    window: {}, getUiLang: () => 'en', accountSyncNotice: notice, esc: (x) => String(x),
    oneAccountSyncTexts: () => ({ contextChanged: 'changed' }), logError: () => {}, openExternalUrlSafe: async () => {},
    uiConfirm: async (_html, opts) => { seen.labels = opts; return answer; },
    appLogoutToGate: async () => { seen.loggedOut++; },
    invoke: async (cmd, args) => {
      if (cmd === 'get_account_sync_status') return { consent_context: 'ctx', consent_notice_version: notice.version };
      if (cmd === 'enable_account_sync') { seen.enabled.push(args); if (args.accountConsent) throw new Error('Current sync and health consent is required'); return {}; }
      throw new Error('unexpected ' + cmd);
    },
  };
  const run = new Function(...Object.keys(env),
    'var oneAccountAutoLinkDone=null;function oneAccountConsentNeeded(e){return /consent is required/i.test(String((e&&e.message)||e||""));}'
    + fnSource('oneAccountSyncRequestConsent') + fnSource('oneAccountAutoLink')
    + ';return async function(st){var r=await oneAccountAutoLink(st);return [r,oneAccountAutoLinkDone];};')(...Object.values(env));
  const [result, done] = await run({ logged_in: true, profile_open: true, consent_context: 'ctx', consent_notice_version: notice.version, account_email: 'a@example.invalid' });
  return { seen, result, done };
}
{
  const { seen, result, done } = await autoLink(false);
  assert.equal(seen.labels.cancelLabel, 'Sign out', 'the other button says what it does');
  assert.equal(seen.loggedOut, 1, 'declining signs the person out');
  assert.equal(result, false);
  assert.equal(done, 'ctx', 'not asked in a loop for this sign-in; a new sign-in is a new context');
  assert.equal(seen.enabled.filter((a) => a.consent === true).length, 0, 'nothing is enabled without the consent');
}
{
  const { seen, result } = await autoLink(true);
  assert.equal(seen.loggedOut, 0);
  assert.equal(result, true);
  const sent = seen.enabled.find((a) => a.consent === true);
  assert.equal(sent.consentNotice.notice_version, notice.version, 'the consent is given under the current text');
}
console.log('OK: consent is required and the text is v2');
