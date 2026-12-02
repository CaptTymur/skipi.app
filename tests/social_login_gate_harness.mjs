// Case 378, stage 2: «Continue with Google / Apple» on the app's sign-in screen.
// What the person gets: tap → browser opens → after confirming there, the app is signed in.
// Runs the real functions from dist/index.html against a fake Tauri bridge.
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
const rust = fs.readFileSync(new URL('../src-tauri/src/commands/app_login.rs', import.meta.url), 'utf8');
const lib = fs.readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');

function fnSource(name) {
  const at = html.indexOf('async function ' + name + '(');
  assert.ok(at >= 0, name + ' exists');
  let depth = 0, i = html.indexOf('{', at);
  for (; i < html.length; i++) {
    if (html[i] === '{') depth++;
    else if (html[i] === '}' && --depth === 0) break;
  }
  return html.slice(at, i + 1);
}

function world(answers) {
  const calls = [], shown = { error: '', note: '', gate: 'flex', signedIn: null, opened: null };
  const note = { style: { display: 'none' }, set textContent(v) { shown.note = v; } };
  const overlay = { style: { get display() { return shown.gate; } } };
  const env = {
    invoke: async (cmd, args) => {
      calls.push([cmd, args]);
      const next = answers[cmd].shift();
      if (next instanceof Error || (next && next.code)) throw next;
      return next;
    },
    openExternalUrlSafe: async (url) => { shown.opened = url; return true; },
    _lgTxt: () => ({ socialWait: 'WAIT', socialExpired: 'EXPIRED' }),
    _lgError: (m) => { shown.error = m; },
    _lgErrorFor: (e) => { shown.error = 'ERR:' + (e && e.code); },
    _lgSignedIn: async (res) => { shown.signedIn = res; },
    document: { getElementById: (id) => (id === 'lg-social-note' ? note : id === 'login-gate-overlay' ? overlay : null) },
    setTimeout: (fn) => fn(),
  };
  const run = new Function(...Object.keys(env), 'var _lgSocialRun=0;' + fnSource('doAppSocialLogin') + ';return doAppSocialLogin;')(...Object.values(env));
  return { run, calls, shown };
}

const started = { url: 'https://account.skipi.app/auth/social/google/start?intent=login&app=H', handoff: 'H', claim: 'C', expires_in: 900 };

// 1. The person confirms in the browser on the third check → the app is signed in.
{
  const w = world({ app_social_start: [started], app_social_claim: [{ waiting: true }, { waiting: true }, { logged_in: true, role: 'seafarer' }] });
  await w.run('google');
  assert.equal(w.shown.opened, started.url, 'the browser is opened at the address from the server');
  assert.deepEqual(w.calls[0], ['app_social_start', { provider: 'google', role: null }]);
  assert.deepEqual(w.calls[1], ['app_social_claim', { handoff: 'H', claim: 'C' }]);
  assert.deepEqual(w.shown.signedIn, { logged_in: true, role: 'seafarer' });
  assert.equal(w.shown.note, '', 'the waiting note is gone');
  assert.equal(w.shown.error, '');
}
// 2. While waiting, the person is told what to do.
{
  const w = world({ app_social_start: [started], app_social_claim: [{ waiting: true }, { code: 'expired' }] });
  await w.run('apple');
  assert.equal(w.shown.error, 'EXPIRED', 'an unfinished sign-in says so and leaves the screen usable');
  assert.equal(w.shown.signedIn, null);
}
// 3. No network → the usual sign-in error, not a dead end.
{
  const w = world({ app_social_start: [{ code: 'network' }], app_social_claim: [] });
  await w.run('google');
  assert.equal(w.shown.error, 'ERR:network');
  assert.equal(w.shown.opened, null);
}
// 4. Password sign-in and Google/Apple sign-in end the same way.
assert.ok(/await invoke\('app_login',\{email:em,password:pw\}\);\s*await _lgSignedIn\(res\);/.test(html), 'password sign-in goes through _lgSignedIn');
assert.ok(fnSource('_lgSignedIn').includes('profile_mismatch'), 'the role switch is kept for both ways in');
// 5. Both buttons are created on the sign-in screen, in both languages.
for (const text of ['Continue with Google', 'Continue with Apple', 'Продолжить с Google', 'Продолжить с Apple']) assert.ok(html.includes(text), text);
assert.ok(html.includes("b.onclick=function(){doAppSocialLogin(pr);}"), 'buttons start the sign-in');
// 6. The app side: both commands exist, are registered, and keep the key the same way as a password sign-in.
for (const cmd of ['app_social_start', 'app_social_claim']) {
  assert.ok(new RegExp('pub async fn ' + cmd + '\\b').test(rust), cmd + ' is defined');
  assert.ok(lib.includes('app_login::' + cmd + ','), cmd + ' is registered');
}
assert.equal((rust.match(/store_login\(&state, epoch,/g) || []).length, 2, 'password and Google/Apple share one way of keeping the sign-in');
console.log('OK: Google / Apple sign-in on the app sign-in screen');
