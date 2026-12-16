// Demo contract — since 16.12.2026 (owner, case 311: «убрать демо с развилки вообще и демо как часть
// архитектуры… не считать исполненным одно лишь скрытие кнопки») the contract is that there is NO demo:
// no packaged demo profile, no native module that builds one, no command that creates one, no Demo door,
// no choice of demo profiles, no demo banner. What stays is only the recognition of a demo profile left
// on a device by an earlier version, so that it is closed and forgotten instead of being opened.
// The Seafarer account-type helper checks of the earlier contract are kept: they never were about the demo.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(join(root, ...parts), 'utf8');
let passed = 0;

function ok(condition, message) {
  if (!condition) {
    console.error(`FAIL: ${message}`);
    process.exit(1);
  }
  passed += 1;
  console.log(`OK: ${message}`);
}

// 1. Nothing is packaged and nothing builds a demo profile.
ok(!existsSync(join(root, 'src-tauri', 'resources', 'demo-vault.zip')), 'no packaged demo profile in the resources');
ok(!existsSync(join(root, 'src-tauri', 'src', 'demo.rs')), 'no native module that builds a demo profile');
const lib = read('src-tauri', 'src', 'lib.rs');
const profile = read('src-tauri', 'src', 'commands', 'profile.rs');
ok(!/\bmod demo;/.test(lib) && !/create_demo_vault/.test(lib), 'lib.rs declares no demo module and registers no demo command');
ok(!/create_demo_vault|populate_demo_vault|demo::|Skipi Demo/.test(profile), 'profile.rs has no command that creates a demo profile');
ok(!/demo-vault\.zip|demo_vault_zip_sanity|packaged_demo_vault/.test(read('scripts', 'pre_release_smoke.py')), 'the pre-release smoke no longer expects a packaged demo profile');

// 2. The page has no way into a demo.
const html = read('dist', 'index.html');
for (const name of ['loadDemoVault', 'entryForkDemo', 'entryForkDemoChoice', 'entryForkDemoOpen', 'entryForkDemoBack', 'entryForkLeaveDemo',
  'mobileAssistantDemoBannerHtml', 'demoSignInBarSync', 'demoSignInBarHide', '_efDemoNoLogin']) {
  ok(!new RegExp('\\b' + name + '\\b').test(html), `the page has no ${name}`);
}
ok(!/create_demo_vault/.test(html), 'the page invokes no command that creates a demo profile');
ok(!/account\.skipi\.app\/app\/(crewing|broker)\/demo|\/bazar\/demo/.test(html), 'the page carries no address of a web demo');
ok(!/data-qa="demo"|data-qa="demo-(seafarer|crewing|chartering|choice|signin)|assistant-demo-/.test(html), 'the page renders no Demo door, no choice of demos and no demo banner');
ok(!/\bmobileIsDemo\s*=[^=]/.test(html) && !/\.is_demo\s*=\s*'1'/.test(html), 'the page neither keeps a demo flag nor stamps a profile as a demo');
const fork = (html.match(/function showEntryFork\(\)\{[\s\S]*?\n\}/) || [''])[0];
ok((fork.match(/_efDoorHtml\(/g) || []).length === 2 && /'sign-in'/.test(fork) && /'register'/.test(fork) && !/demo/i.test(fork), 'the entry screen has exactly two doors — Sign in and Register');
const loadVault = html.slice(html.indexOf('async function loadVault(info){'), html.indexOf('async function loadVault(info){') + 900);
ok(loadVault.includes('if(!(await _hasLoginToken())){') && !/_hasLoginToken\(\)\)\s*&&/.test(loadVault), 'the login gate in loadVault() has no exception beside the token check');

// 3. A demo profile left on a device by an earlier version is closed and forgotten, never opened.
const retired = (html.match(/async function retiredDemoClose\(\)\{[\s\S]*?\n\}/) || [''])[0];
ok(/close_vault',\{forget:true\}/.test(retired) && /initNoVaultLanding\(true\)/.test(retired) && /showEntryFork\(\)/.test(retired), 'retiredDemoClose() closes and forgets the profile, then goes on to the account or the entry screen');
ok(/if\(String\(\(sp&&sp\.is_demo\)\|\|''\)==='1'\)retiredDemoClose\(\);/.test(loadVault + html.slice(html.indexOf('async function loadVault(info){') + 900, html.indexOf('async function loadVault(info){') + 2600)), 'loadVault() hands a leftover demo profile to retiredDemoClose()');
ok((html.match(/await _efOpenVaultIsDemo\(\)/g) || []).length >= 4, 'cold start (remembered and recent profiles) and Sign out still recognise a leftover demo profile');
ok(/"is_demo": db::get_vault_info_value\(conn, "is_demo"\)/.test(profile), 'get_profile_status still reports the marker of a leftover demo profile');

// 4. The Seafarer account-type helper (kept from the earlier contract).
const helperMatch = html.match(/function isSeafarerVault\(\)\s*\{[\s\S]*?\n\}/);
ok(Boolean(helperMatch), 'Seafarer account-type helper is present');
const context = vm.createContext({ currentAccountType: '' });
vm.runInContext(helperMatch[0], context);
for (const accountType of ['seafarer', '', null]) {
  context.currentAccountType = accountType;
  ok(context.isSeafarerVault() === true, `account type ${String(accountType)} gets the Seafarer surface`);
}
context.currentAccountType = 'demo';
ok(context.isSeafarerVault() === false, 'legacy demo type must be normalized before frontend routing');
context.currentAccountType = 'crewing';
ok(context.isSeafarerVault() === false, 'non-Seafarer account type stays outside the Seafarer surface');
const helperUses = html.match(/var isSeafarer=isSeafarerVault\(\);/g) || [];
ok(helperUses.length === 2, 'module visibility and view routing share the account-type helper');
ok(!/currentAccountType===['"]seafarer['"]/.test(html.replace(helperMatch[0], '')), 'no duplicate Seafarer account-type checks can drift');

console.log(`demo contract (no demo): ${passed} passed, 0 failed`);
