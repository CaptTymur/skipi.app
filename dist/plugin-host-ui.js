/* @skipi/plugin-host-ui
   Shared Apps/plugin-host UI layer extracted from Seafarer.
   Runtime isolation, pack verification and remote delivery live outside this module. */
(function(){
  'use strict';

  var DEFAULT_CATEGORIES = [
    { key:'safety', label:'Safety / Watchkeeping' },
    { key:'utils', label:'Utils' },
    { key:'education', label:'Education' },
    { key:'reports', label:'Reports' }
  ];
  var REMOTE_PLUGIN_STATE_KEY = 'skipi_remote_plugins_state';
  var LOCAL_PLUGIN_STATE_KEY = 'skipi_plugins_state';

  function create(deps){
    deps = deps || {};
    var esc = deps.esc || function(s){ return String(s == null ? '' : s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];}); };
    var escAttr = deps.escAttr || esc;
    var jsString = deps.jsString || function(s){ return String(s == null ? '' : s).replace(/\\/g,'\\\\').replace(/'/g,"\\'").replace(/\n/g,'\\n').replace(/\r/g,''); };
    var showToast = deps.showToast || function(){};
    var show = deps.show || function(id){ var el = (typeof document !== 'undefined') ? document.getElementById(id) : null; if(el) el.style.display = ''; };
    var updateTabs = deps.updateTabs || function(){};
    var shouldUseMobileShell = deps.shouldUseMobileShell || function(){ return false; };
    var plugins = Array.isArray(deps.plugins) ? deps.plugins : [];
    var categories = Array.isArray(deps.categories) ? deps.categories : DEFAULT_CATEGORIES;
    var homeName = deps.homeName || 'Skipi';
    var homeShortName = deps.homeShortName || 'Skipi';
    var homeId = deps.homeId || 'host';
    var pluginHostState = deps.pluginHostState || { selectedId:null, openId:null, surface:'launcher', openedFrom:null, search:'' };
    var __remoteCatalogCache = null;
    var __remoteCatalogFetchedAt = 0;
    var REMOTE_CATALOG_REFRESH_MS = 20000;

    function getUiLang(){
      if(typeof deps.getUiLang === 'function') return deps.getUiLang();
      try{ if(typeof window.getUiLang === 'function') return window.getUiLang(); }catch(e){}
      return 'en';
    }
    function mobileMainHtml(html){
      if(typeof deps.mobileMainHtml === 'function') return deps.mobileMainHtml(html);
      var main = (typeof document !== 'undefined') ? document.getElementById('mobile-main') : null;
      if(main) main.innerHTML = html || '';
    }
    function remoteConfig(){
      if(deps.remoteConfig && typeof deps.remoteConfig === 'object') return deps.remoteConfig;
      try{ if(window.SKIPI_REMOTE_CONFIG && typeof window.SKIPI_REMOTE_CONFIG === 'object') return window.SKIPI_REMOTE_CONFIG; }catch(e){}
      return { remoteSlugs:[] };
    }
    function pluginCategories(){
      return categories;
    }
    function bundledPluginById(id){
      return plugins.find(function(p){ return p && p.id === id; }) || null;
    }
    function remoteRegistryAll(){
      try{ return JSON.parse(localStorage.getItem(REMOTE_PLUGIN_STATE_KEY) || '{}') || {}; }catch(e){ return {}; }
    }
    function remoteStateSaveAll(s){
      try{ localStorage.setItem(REMOTE_PLUGIN_STATE_KEY, JSON.stringify(s || {})); }catch(e){}
    }
    function remoteInstalledMeta(id){
      var r = remoteRegistryAll()[id];
      return r && r.installed ? r : null;
    }
    // Text of a catalog field in the UI language. A field is either a plain string or
    // a {en, ru, …} map; English is the fallback.
    function entryText(v){
      if(v == null) return '';
      if(typeof v === 'string') return v;
      if(typeof v === 'object'){ var l = getUiLang(); return String(v[l] || v.en || v.ru || ''); }
      return String(v);
    }
    // A catalog icon is one or two glyphs (emoji). Anything else — markup, long text — is replaced.
    function entryIcon(v, fallback){
      var t = typeof v === 'string' ? v : '';
      return (t && t.length <= 8 && !/[<>&"'\s]/.test(t)) ? t : (fallback || '▦');
    }
    // Hosts a plugin may reach, from the signed entry's network allowlist ("api.skipi.app").
    function remoteNetworkHosts(entry){
      var allow = entry && entry.capabilities && entry.capabilities.network && entry.capabilities.network.allow;
      var out = [];
      (Array.isArray(allow) ? allow : []).forEach(function(u){
        var m = /^https:\/\/([^\/?#]+)/.exec(String(u)); if(m && out.indexOf(m[1]) < 0) out.push(m[1]);
      });
      return out;
    }
    function remotePermissionsFor(entry){
      var perms = (entry && entry.permissions) || [];
      var hosts = perms.indexOf('network') >= 0 ? remoteNetworkHosts(entry) : [];
      return {
        server_access:hosts.length > 0,
        network_hosts:hosts,
        file_save:perms.indexOf('file_save') >= 0,
        file_pick:perms.indexOf('file_pick') >= 0,
        documents_access:false,
        account_required:false,
        analytics:false,
        audio_alert:perms.indexOf('audio_alert') >= 0,
        local_only:hosts.length === 0
      };
    }
    function remoteInstalledEntryFor(id){
      var rec = remoteInstalledMeta(id); if(!rec) return null;
      var entry = rec.entry || {};
      var bundled = bundledPluginById(id) || {};
      return {
        id:id,
        remote:true,
        firstParty:true,
        category:entry.category || bundled.category || 'utils',
        icon:entryIcon(entry.icon, bundled.icon),
        name:entryText(entry.name || entry.title) || rec.name || rec.title || id,
        short:entryText(entry.short) || (bundled.id ? 'Updated first-party plugin · works offline after install' : 'Installed remote first-party plugin · works offline after install'),
        description:entryText(entry.description) || bundled.description || 'Signed first-party plugin installed from the production catalog and cached locally for offline use.',
        safety_note:bundled.safety_note || 'Runs inside Skipi sandbox. Catalog signature, policy, compatibility and pack checksum are verified before install and before offline launch.',
        permissions:remotePermissionsFor(entry),
        enabled:rec.enabled !== false,
        version:rec.version || entry.version,
        toolCount:entry.toolCount || entry.tool_count || rec.toolCount || rec.tool_count || bundled.toolCount || bundled.tool_count
      };
    }
    function remoteInstallCacheMatches(id, remote){
      if(!remote || !remote.version) return false;
      try{
        var raw = localStorage.getItem('skpd.entry:' + id);
        var entry = raw ? JSON.parse(raw) : null;
        var version = String(remote.version || '');
        if(!entry || String(entry.slug || '') !== String(id) || String(entry.version || '') !== version) return false;
        return !!localStorage.getItem('skpd.pack:' + id + '@' + version);
      }catch(e){ return false; }
    }
    function remoteCanOverrideBundled(id, remote){
      var bundled = bundledPluginById(id);
      if(!bundled) return !!remote;
      if(!remote || !remoteConfiguredSlug(id)) return false;
      if(!remoteInstallCacheMatches(id, remote)) return false;
      return semverGt(remote.version, bundled.version);
    }
    function remoteOverrideEntryFor(id){
      var remote = remoteInstalledEntryFor(id);
      if(!remote) return null;
      if(bundledPluginById(id) && !remoteCanOverrideBundled(id, remote)) return null;
      return remote;
    }
    function pluginById(id){
      return remoteOverrideEntryFor(id) || bundledPluginById(id) || remoteInstalledEntryFor(id)
        || (remoteStagingOn() && remoteCatalogEntry(id) ? remoteEntryFor(id) : null);
    }
    // A category may carry labels per UI language: { key, label, labels:{ ru:'…' } }.
    function catLabel(c){
      var lang = getUiLang();
      return (c && c.labels && c.labels[lang]) || (c && c.label) || '';
    }
    function pluginCatLabel(key){
      var c = pluginCategories().find(function(x){ return x.key === key; });
      return c ? catLabel(c) : key;
    }
    function pluginVersionValue(p){
      return p && p.version ? String(p.version) : '';
    }
    function pluginVersionLabel(p){
      var v = pluginVersionValue(p);
      return v ? 'v' + v : '';
    }
    function pluginToolCount(p){
      var n = p && (p.toolCount || p.tool_count);
      n = parseInt(n, 10);
      return isNaN(n) || n <= 0 ? 0 : n;
    }
    function pluginToolsLabel(p){
      var n = pluginToolCount(p);
      return n ? (n + ' ' + (n === 1 ? 'tool' : 'tools')) : '';
    }
    function pluginMetaParts(p){
      var out = [], v = pluginVersionLabel(p), t = pluginToolsLabel(p);
      if(v) out.push(v);
      if(t) out.push(t);
      return out;
    }
    function pluginMetaLine(p){
      return pluginMetaParts(p).join(' · ');
    }
    function pluginNameMetaLine(p){
      var meta = pluginMetaLine(p);
      return (p && p.name ? p.name : 'Plugin') + (meta ? ' · ' + meta : '');
    }
    function pluginSubLine(p){
      var a = [];
      if(p && p.short) a.push(p.short);
      var meta = pluginMetaLine(p);
      if(meta) a.push(meta);
      return a.join(' · ');
    }
    function semverParts(v){
      return String(v || '').split(/[.+-]/).slice(0,3).map(function(x){ var n = parseInt(x,10); return isNaN(n) ? 0 : n; });
    }
    function semverGt(a,b){
      var x = semverParts(a), y = semverParts(b);
      for(var i=0;i<3;i++){ if((x[i]||0) > (y[i]||0)) return true; if((x[i]||0) < (y[i]||0)) return false; }
      return false;
    }
    function pluginNowIso(){
      try{ return new Date().toISOString(); }catch(e){ return ''; }
    }
    function pluginStateAll(){
      try{ return JSON.parse(localStorage.getItem(LOCAL_PLUGIN_STATE_KEY) || '{}'); }catch(e){ return {}; }
    }
    function pluginStateSaveAll(s){
      try{ localStorage.setItem(LOCAL_PLUGIN_STATE_KEY, JSON.stringify(s)); }catch(e){}
    }
    function pluginSetState(id, patch){
      var all = pluginStateAll();
      all[id] = Object.assign({}, all[id] || {}, patch);
      pluginStateSaveAll(all);
    }
    function pluginGetState(id){
      var s = pluginStateAll()[id] || {};
      if(bundledPluginById(id)) return { installed:s.installed !== false, enabled:s.enabled !== false };
      var r = remoteInstalledMeta(id);
      if(r) return { installed:true, enabled:r.enabled !== false };
      return { installed:!!s.installed, enabled:s.enabled !== false };
    }
    function pluginStatus(id){
      var st = pluginGetState(id);
      if(!st.installed) return 'available';
      return st.enabled ? 'installed' : 'disabled';
    }
    function remoteStagingOn(){
      if(Object.prototype.hasOwnProperty.call(deps, 'featureRemoteDelivery')) return !!deps.featureRemoteDelivery;
      try{ return !!window.FEATURE_REMOTE_PLUGIN_DELIVERY; }catch(e){ return false; }
    }
    // remoteSlugs:'*' (v1.1) — the SIGNED CATALOG decides which plugins exist, so a new
    // plugin needs no home release. A list keeps the old behaviour (only those slugs).
    function remoteCatalogDriven(){
      var cfg = remoteConfig();
      return !!cfg && cfg.remoteSlugs === '*';
    }
    function remoteKnownSlugs(){
      var cfg = remoteConfig();
      if(!remoteCatalogDriven()) return ((cfg && cfg.remoteSlugs) || []).slice();
      var out = [];
      (__remoteCatalogCache || []).forEach(function(e){ if(e && e.slug && out.indexOf(e.slug) < 0) out.push(e.slug); });
      Object.keys(remoteRegistryAll()).forEach(function(id){ if(remoteInstalledMeta(id) && out.indexOf(id) < 0) out.push(id); });
      return out;
    }
    function remoteStagingSlugs(){
      if(!remoteStagingOn()) return [];
      return remoteKnownSlugs().filter(function(s){
        return !bundledPluginById(s) || remoteUpdateAvailable(s);
      });
    }
    function remoteConfiguredSlug(slug){
      return remoteKnownSlugs().indexOf(slug) >= 0;
    }
    // Catalog plugins the user does not have yet (not bundled, not installed) — the "Available" shelf.
    function remoteAvailableList(){
      if(!remoteStagingOn()) return [];
      return remoteKnownSlugs().filter(function(s){ return !bundledPluginById(s) && !remoteInstalledMeta(s) && remoteCatalogEntry(s); })
        .map(function(s){ return remoteEntryFor(s); });
    }
    function remoteCatalogName(slug){
      if(__remoteCatalogCache){
        var e = __remoteCatalogCache.find(function(p){ return p.slug === slug; });
        if(e && (e.name || e.title)) return e.name || e.title;
      }
      return null;
    }
    function remoteCatalogEntry(slug){
      if(__remoteCatalogCache) return __remoteCatalogCache.find(function(p){ return p.slug === slug; }) || null;
      return null;
    }
    function remoteCatalogVersion(slug){
      var e = remoteCatalogEntry(slug) || {};
      return e.version || '';
    }
    function remoteUpdateAvailable(slug){
      if(!remoteStagingOn()) return false;
      if(!remoteConfiguredSlug(slug)) return false;
      var installed = remoteInstalledEntryFor(slug);
      var bundled = bundledPluginById(slug);
      var baseline = installed && (!bundled || remoteCanOverrideBundled(slug, installed)) ? installed.version : '';
      if(bundled && bundled.version && (!baseline || semverGt(bundled.version, baseline))) baseline = bundled.version;
      if(!baseline) return false;
      var latest = remoteCatalogVersion(slug);
      return !!latest && semverGt(latest, baseline);
    }
    function remoteUpdateActionHtml(slug){
      if(!remoteUpdateAvailable(slug)) return '';
      var ru = getUiLang() === 'ru';
      return ' <button class="btn btn-accent btn-sm" type="button" data-qa="remote-plugin-update-'+escAttr(slug)+'" onclick="pluginRemoteUpdate(\''+jsString(slug)+'\')">'+esc(ru?'Обновить':'Update')+'</button>';
    }
    function pluginRemoteUpdate(slug){
      var ru = getUiLang() === 'ru';
      var bundled = bundledPluginById(slug), hadRemote = !!remoteInstalledMeta(slug);
      if(!remoteUpdateAvailable(slug)){
        showToast(ru ? 'Обновлений нет.' : 'No update available.','info');
        return;
      }
      if(typeof window.SkipiRemoteInstall !== 'function'){
        showToast(ru ? 'Доставка обновлений недоступна.' : 'Remote update delivery is unavailable.','error');
        return;
      }
      showToast(ru ? 'Проверяем и устанавливаем обновление…' : 'Verifying and installing update…','info');
      if(pluginHostState.openId === slug) pluginClose();
      window.SkipiRemoteInstall(slug,{ allowNetwork:true }).then(function(res){
        if(res && res.ok){
          remoteCatalogInvalidate();
          showToast((bundled ? bundled.name : slug)+' updated to v'+((res.entry && res.entry.version) || '')+'.','success');
          if(bundled && !hadRemote){
            pluginHostState.selectedId = null;
            pluginHostState.openedFrom = 'manage';
            pluginHostState.openId = slug;
          }
          pluginRerender();
        } else {
          showToast('Could not update '+(bundled ? bundled.name : slug)+': '+((res && res.reason) || 'verification failed'),'error');
          pluginRerender();
        }
      }, function(e){
        showToast('Could not update '+(bundled ? bundled.name : slug)+': '+((e && e.message) || e),'error');
        pluginRerender();
      });
    }
    function remoteEntryFor(slug){
      var installed = remoteInstalledEntryFor(slug); if(installed) return installed;
      var entry = remoteCatalogEntry(slug) || {};
      return {
        id:slug,
        remote:true,
        firstParty:true,
        category:entry.category || 'utils',
        icon:entryIcon(entry.icon),
        name:entryText(entry.name || entry.title) || slug,
        short:entryText(entry.short) || 'Signed first-party plugin · install once, use offline',
        description:entryText(entry.description) || 'Signed first-party plugin from the production catalog. Install caches a verified pack for offline use.',
        safety_note:'Runs inside Skipi sandbox. Signature, policy, compatibility and checksum are verified before install.',
        permissions:remotePermissionsFor(entry),
        version:entry.version,
        toolCount:entry.toolCount || entry.tool_count
      };
    }
    function remoteLoadCatalogOnce(cb){
      if(__remoteCatalogCache){ if(cb) cb(); return; }
      remoteRefreshCatalog(cb);
    }
    function remoteCatalogInvalidate(){
      __remoteCatalogCache = null;
      __remoteCatalogFetchedAt = 0;
    }
    function remoteRefreshCatalog(cb){
      // Every outcome stamps the fetch time: the callers re-render and ask again "if stale", so an
      // unstamped failure (no catalog source, or a rejected request) would loop forever.
      if(typeof window.SkipiRemoteList !== 'function'){ if(!__remoteCatalogCache) __remoteCatalogCache = []; __remoteCatalogFetchedAt = Date.now(); if(cb) cb(); return; }
      window.SkipiRemoteList().then(function(list){ __remoteCatalogCache = list || []; __remoteCatalogFetchedAt = Date.now(); if(cb) cb(); },
                                    function(){ if(!__remoteCatalogCache) __remoteCatalogCache = []; __remoteCatalogFetchedAt = Date.now(); if(cb) cb(); });
    }
    function remoteRefreshCatalogIfStale(onRefreshed){
      if(!remoteStagingOn()) return;
      if(__remoteCatalogFetchedAt && (Date.now() - __remoteCatalogFetchedAt) < REMOTE_CATALOG_REFRESH_MS) return;
      remoteRefreshCatalog(onRefreshed);
    }
    // A catalog entry may need a newer app (compat.minHostVersion). The loader refuses such an install;
    // the UI says it in words and does not offer Install (owner's screenshot 26.11.2026).
    function hostAppVersion(){
      var v = deps.hostVersion;
      if(typeof v === 'function'){ try{ v = v(); }catch(e){ v = ''; } }
      if(!v){ try{ v = window.APP_VERSION; }catch(e){ v = ''; } }
      return String(v || '');
    }
    function versionLess(a, b){
      var x = String(a).split('.'), y = String(b).split('.');
      for(var i = 0; i < 3; i++){
        var m = parseInt(x[i], 10) || 0, n = parseInt(y[i], 10) || 0;
        if(m !== n) return m < n;
      }
      return false;
    }
    function pluginNeedsAppVersion(id){
      var e = remoteCatalogEntry(id), min = e && e.compat && e.compat.minHostVersion, have = hostAppVersion();
      return (min && have && versionLess(have, min)) ? String(min) : '';
    }
    function pluginNeedsAppText(min){
      if(getUiLang() === 'ru') return min ? 'Обновите Skipi до версии '+min+', чтобы установить этот плагин.' : 'Обновите Skipi, чтобы установить этот плагин.';
      return min ? 'Update Skipi to version '+min+' to install this plugin.' : 'Update Skipi to install this plugin.';
    }
    function pluginNeedsAppHtml(min){
      return '<span class="apps-needs-app" data-qa="plugin-needs-app" style="font-size:12px;opacity:.75;">'+esc(pluginNeedsAppText(min))+'</span>';
    }
    function pluginInstallFailText(p, res){
      if(res && res.stage === 'compat'){
        var m = /minHostVersion\s+([0-9][0-9A-Za-z.\-]*)/.exec(String(res.reason || ''));
        if(m || /minHostVersion/.test(String(res.reason || ''))) return pluginNeedsAppText(m ? m[1] : '');
      }
      return 'Could not install '+p.name+': '+((res && res.reason) || 'verification failed');
    }
    function pluginInstall(id){
      var p = pluginById(id) || remoteEntryFor(id); if(!p || p.comingSoon) return;
      if(p.remote){
        if(typeof window.SkipiRemoteInstall !== 'function'){ showToast('Remote install is unavailable.','error'); return; }
        var needs = pluginNeedsAppVersion(id);
        if(needs){ showToast(pluginNeedsAppText(needs),'error'); return; }
        // A home's showToast may return a function that dismisses the toast: «Installing…» must not
        // stay next to the result.
        var installing = showToast('Installing '+p.name+'…','info');
        var installingDone = function(){ if(typeof installing === 'function'){ try{ installing(); }catch(e){} } };
        window.SkipiRemoteInstall(id).then(function(res){
          installingDone();
          if(res && res.ok){ remoteCatalogInvalidate(); pluginHostState.tab = 'installed'; showToast(p.name+' installed for offline use.','success'); }
          else showToast(pluginInstallFailText(p, res),'error');
          pluginRerender();
        }, function(e){ installingDone(); showToast('Could not install '+p.name+': '+((e && e.message) || e),'error'); pluginRerender(); });
        return;
      }
      pluginSetState(id,{ installed:true, enabled:true, installed_at:pluginNowIso() });
      showToast(p.name+' installed.','success');
      pluginRerender();
    }
    function pluginUninstall(id){
      if(pluginHostState.openId === id) pluginClose();
      if(bundledPluginById(id)){
        pluginSetState(id,{ installed:false, enabled:false });
        if(remoteInstalledMeta(id)){ var brs = remoteRegistryAll(); delete brs[id]; remoteStateSaveAll(brs); }
        showToast((pluginById(id) || {name:id}).name+' removed.','info');
        pluginHostState.selectedId = null;
        pluginRerender();
        return;
      }
      if(remoteInstalledMeta(id)){
        if(typeof window.SkipiRemoteUninstall === 'function') window.SkipiRemoteUninstall(id);
        else { var rs = remoteRegistryAll(); delete rs[id]; remoteStateSaveAll(rs); }
        showToast((remoteInstalledEntryFor(id) || {name:id}).name+' removed.','info');
        pluginHostState.selectedId = null;
        pluginRerender();
        return;
      }
      pluginSetState(id,{ installed:false, enabled:false });
      showToast((pluginById(id) || {}).name+' removed.','info');
      pluginRerender();
    }
    function pluginDisable(id){
      if(pluginHostState.openId === id) pluginClose();
      if(bundledPluginById(id)){
        pluginSetState(id,{ enabled:false });
        showToast((pluginById(id) || {}).name+' disabled.','info');
        pluginRerender();
        return;
      }
      if(remoteInstalledMeta(id)){
        if(typeof window.SkipiRemoteSetEnabled === 'function') window.SkipiRemoteSetEnabled(id,false);
        else { var rd = remoteRegistryAll(); if(rd[id]){ rd[id].enabled = false; remoteStateSaveAll(rd); } }
        showToast((pluginById(id) || {name:id}).name+' disabled.','info');
        pluginRerender();
        return;
      }
      pluginSetState(id,{ enabled:false });
      showToast((pluginById(id) || {}).name+' disabled.','info');
      pluginRerender();
    }
    function pluginEnable(id){
      if(bundledPluginById(id)){
        pluginSetState(id,{ installed:true, enabled:true });
        showToast((pluginById(id) || {}).name+' enabled.','success');
        pluginRerender();
        return;
      }
      if(remoteInstalledMeta(id)){
        var rp = remoteInstalledEntryFor(id) || pluginById(id) || {name:id};
        if(typeof window.SkipiRemoteSetEnabled === 'function'){
          var rr = window.SkipiRemoteSetEnabled(id,true);
          if(rr && typeof rr.then === 'function'){
            showToast('Checking '+rp.name+' for updates…','info');
            rr.then(function(res){
              remoteCatalogInvalidate();
              showToast(rp.name+(res && res.updated ? ' updated and enabled.' : ' enabled.'),'success');
              pluginRerender();
            }, function(e){
              showToast('Could not enable '+rp.name+': '+((e && e.message) || e),'error');
              pluginRerender();
            });
            return;
          }
        } else {
          var re = remoteRegistryAll(); if(re[id]){ re[id].enabled = true; remoteStateSaveAll(re); }
        }
        showToast(rp.name+' enabled.','success'); pluginRerender(); return;
      }
      pluginSetState(id,{ enabled:true });
      showToast((pluginById(id) || {}).name+' enabled.','success');
      pluginRerender();
    }
    function pluginRerender(){
      if(shouldUseMobileShell()) renderMobileApps();
      else showApps();
    }
    function pluginSelect(id){ pluginHostState.selectedId = id; pluginHostState.openId = null; pluginHostState.surface = 'manage'; reviewsRefresh(id); pluginRerender(); }
    // Detail page opened from the launcher's "Available" shelf: Back returns to the launcher.
    function pluginPreview(id){ pluginHostState.selectedId = id; pluginHostState.openId = null; pluginHostState.surface = 'launcher'; reviewsRefresh(id); pluginRerender(); }
    function pluginDetailBackLabel(){
      var ru = getUiLang() === 'ru';
      return pluginHostState.surface === 'launcher' ? 'Apps' : (ru ? 'Управление плагинами' : 'Plugin management');
    }
    function pluginBack(){
      if(pluginHostState.openId){ pluginClose(); }
      else { pluginHostState.selectedId = null; pluginRerender(); }
    }
    function pluginOpenManage(){ pluginHostState.surface = 'manage'; pluginHostState.selectedId = null; pluginHostState.openId = null; pluginRerender(); }
    function pluginBackToLauncher(){ pluginHostState.surface = 'launcher'; pluginHostState.selectedId = null; pluginHostState.openId = null; pluginHostState.search = ''; pluginRerender(); }
    function pluginLaunch(id){
      if(pluginStatus(id) !== 'installed') return;
      pluginHostState.openedFrom = 'launcher';
      pluginHostState.openId = id;
      pluginRerender();
    }
    function pluginOpen(id){
      var p = pluginById(id); if(!p || p.comingSoon) return;
      if(pluginStatus(id) === 'available'){ pluginInstall(id); return; }
      if(pluginStatus(id) === 'disabled'){
        if(bundledPluginById(id)) pluginSetState(id,{ installed:true, enabled:true });
        else if(remoteInstalledMeta(id)){
          if(typeof window.SkipiRemoteSetEnabled === 'function') window.SkipiRemoteSetEnabled(id,true);
          else { var ro = remoteRegistryAll(); if(ro[id]){ ro[id].enabled = true; remoteStateSaveAll(ro); } }
        } else pluginSetState(id,{ enabled:true });
      }
      pluginHostState.openedFrom = pluginHostState.selectedId === id ? 'detail' : 'manage';
      pluginHostState.openId = id;
      pluginRerender();
    }
    function pluginClose(){
      try{ if(window.SkipiPluginHost && typeof window.SkipiPluginHost.unmount === 'function') window.SkipiPluginHost.unmount(); }catch(e){}
      pluginHostState.openId = null;
      var from = pluginHostState.openedFrom; pluginHostState.openedFrom = null;
      if(from === 'launcher'){ pluginHostState.surface = 'launcher'; pluginHostState.selectedId = null; }
      else if(from === 'detail'){ /* back to the detail page; its surface (launcher or manage) is kept */ }
      else if(from === 'manage'){ pluginHostState.surface = 'manage'; pluginHostState.selectedId = null; }
      pluginRerender();
    }
    function pluginPermsHtml(p){
      var perm = p && p.permissions; if(!perm) return '';
      var rows = [['Server access',perm.server_access], ['Documents access',perm.documents_access], ['Account required',perm.account_required], ['Analytics',perm.analytics]];
      var h = '<div class="apps-perm"><div class="apps-perm-title">Permissions &amp; privacy</div>';
      rows.forEach(function(r){
        var used = !!r[1];
        h += '<div class="apps-perm-row '+(used?'used':'clear')+'"><span class="apps-perm-dot">'+(used?'●':'✓')+'</span><span>'+(used?esc(r[0])+' used':'No '+esc(String(r[0]).toLowerCase()))+'</span></div>';
      });
      if(perm.network_hosts && perm.network_hosts.length) h += '<div class="apps-perm-row used" data-qa="plugin-perm-network"><span class="apps-perm-dot">●</span><span>'+esc((getUiLang()==='ru'?'Сеть — только: ':'Network — only: ')+perm.network_hosts.join(', '))+'</span></div>';
      if(perm.file_save) h += '<div class="apps-perm-row used"><span class="apps-perm-dot">●</span><span>'+esc(getUiLang()==='ru'?'Сохраняет файлы — куда вы укажете':'Saves files — where you choose')+'</span></div>';
      if(perm.file_pick) h += '<div class="apps-perm-row used"><span class="apps-perm-dot">●</span><span>'+esc(getUiLang()==='ru'?'Открывает файлы — только выбранные вами':'Opens files — only the ones you pick')+'</span></div>';
      if(perm.audio_alert) h += '<div class="apps-perm-row used"><span class="apps-perm-dot">♪</span><span>Plays audio alerts</span></div>';
      if(perm.local_only) h += '<div class="apps-perm-row clear"><span class="apps-perm-dot">✓</span><span>Runs locally inside Skipi — no internet, no external app</span></div>';
      h += '</div>';
      return h;
    }
    function pluginReadyChip(){
      var label = getUiLang() === 'ru' ? 'готово' : 'ready';
      return '<span class="fam-chip tone-ready" data-qa="state-chip-ready">'+esc(label)+'</span>';
    }
    function showApps(){
      var content = document.getElementById('scr-content'); if(!content) return;
      if(pluginHostState.openId) content.innerHTML = pluginScreenHtml(pluginById(pluginHostState.openId));
      else if(pluginHostState.selectedId) content.innerHTML = pluginDetailHtml(pluginById(pluginHostState.selectedId));
      else if(pluginHostState.surface === 'manage') content.innerHTML = pluginManageHtml();
      else content.innerHTML = pluginLauncherHtml();
      show('scr-content'); updateTabs('Apps');
      if(pluginHostState.openId) setTimeout(function(){ pluginMountInto(pluginHostState.openId); },0);
      if(!pluginHostState.openId && !pluginHostState.selectedId){
        remoteRefreshCatalogIfStale(function(){
          if(pluginHostState.openId || pluginHostState.selectedId) return;
          if(pluginHostState.surface === 'manage'){
            var c = document.getElementById('scr-content'); if(c) c.innerHTML = pluginManageHtml();
          } else {
            var r = document.getElementById('apps-launcher-results'); if(r) r.innerHTML = pluginLauncherResultsHtml();
          }
        });
      }
    }
    function pluginInstalledList(){
      var seen = {}, items = [];
      function push(p){ if(!p || !p.id || seen[p.id]) return; seen[p.id] = true; items.push(p); }
      plugins.forEach(function(p){ if(!p.comingSoon && pluginStatus(p.id) === 'installed') push(pluginById(p.id) || p); });
      Object.keys(remoteRegistryAll()).forEach(function(id){
        if(bundledPluginById(id)) return;
        if(pluginStatus(id) === 'installed'){ var p = remoteInstalledEntryFor(id); if(p) push(p); }
      });
      return items;
    }
    function pluginLauncherFiltered(){
      var q = (pluginHostState.search || '').trim().toLowerCase();
      var items = pluginInstalledList();
      if(!q) return items;
      return items.filter(function(p){ return ((p.name||'')+' '+(p.short||'')).toLowerCase().indexOf(q) >= 0; });
    }
    function pluginLauncherSearch(v){
      pluginHostState.search = v;
      var box = document.getElementById('apps-launcher-results');
      if(box) box.innerHTML = pluginLauncherResultsHtml();
    }
    function pluginIconTileHtml(p){
      return '<div class="apps-icon-tile" data-qa="plugin-tile-'+escAttr(p.id)+'">'
        + '<button type="button" data-qa="plugin-open-'+escAttr(p.id)+'" onclick="pluginLaunch(\''+jsString(p.id)+'\')" title="'+escAttr(pluginNameMetaLine(p))+'">'
        + '<span class="apps-icon-tile-icon">'+(p.icon||'▢')+'</span>'
        + '<span class="apps-icon-tile-name">'+esc(p.name)+'</span>'
        + (pluginMetaLine(p)?'<span class="apps-icon-tile-meta">'+esc(pluginMetaLine(p))+'</span>':'')
        + pluginRatingChipHtml(p.id)
        + (remoteUpdateAvailable(p.id)
            ? '<span class="apps-badge live" data-qa="plugin-update-available-'+escAttr(p.id)+'">Update available</span>'
            : pluginReadyChip())
        + '</button></div>';
    }
    function pluginAvailableTileHtml(p){
      var ru = getUiLang() === 'ru';
      return '<div class="apps-icon-tile" data-qa="plugin-available-'+escAttr(p.id)+'">'
        + '<button type="button" data-qa="plugin-preview-'+escAttr(p.id)+'" onclick="pluginPreview(\''+jsString(p.id)+'\')" title="'+escAttr(pluginNameMetaLine(p))+'">'
        + '<span class="apps-icon-tile-icon">'+esc(p.icon||'▢')+'</span>'
        + '<span class="apps-icon-tile-name">'+esc(p.name)+'</span>'
        + (pluginMetaLine(p)?'<span class="apps-icon-tile-meta">'+esc(pluginMetaLine(p))+'</span>':'')
        + pluginRatingChipHtml(p.id)
        + (pluginNeedsAppVersion(p.id) ? pluginNeedsAppHtml(pluginNeedsAppVersion(p.id)) : '<span class="apps-badge live">'+esc(ru?'Установить':'Install')+'</span>')
        + '</button></div>';
    }
    function pluginLauncherMatch(p, q){
      return !q || ((p.name||'')+' '+(p.short||'')).toLowerCase().indexOf(q) >= 0;
    }
    // Apps has two tabs (owner 24.11.2026): "Installed" — what the user has, and "Find a plugin" —
    // a search field and the catalog plugins they do not have yet, grouped by category.
    function pluginLauncherTabValue(){ return pluginHostState.tab === 'find' ? 'find' : 'installed'; }
    function pluginLauncherTab(tab){
      pluginHostState.tab = tab === 'find' ? 'find' : 'installed';
      pluginHostState.search = '';
      pluginRerender();
    }
    function pluginLauncherTabsHtml(){
      var ru = getUiLang() === 'ru', cur = pluginLauncherTabValue();
      function tab(key, label){
        return '<button type="button" role="tab" class="apps-tab'+(cur===key?' active':'')+'" data-qa="apps-tab-'+key+'" aria-selected="'+(cur===key?'true':'false')+'" onclick="pluginLauncherTab(\''+key+'\')">'+esc(label)+'</button>';
      }
      return '<div class="apps-tabs" role="tablist" data-qa="apps-tabs">'
        + tab('installed', ru?'Установленные':'Installed')
        + tab('find', ru?'Найти плагин':'Find a plugin')
        + '</div>';
    }
    function pluginInstalledTabHtml(){
      var ru = getUiLang() === 'ru';
      var installed = pluginInstalledList();
      if(!installed.length){
        return '<div class="apps-empty fam-state-panel" data-qa="plugin-empty-state" data-qa2="state-empty-panel">'
          + '<div class="apps-empty-note fam-state-copy">'+esc(ru?'Установленных плагинов пока нет.':'No installed plugins yet.')+'</div>'
          + '<button class="fam-primary-action" type="button" data-qa="plugin-empty-find" onclick="pluginLauncherTab(\'find\')">'+esc(ru?'Найти плагин':'Find a plugin')+'</button>'
          + '</div>';
      }
      var h = '<div class="apps-launcher-grid" data-qa="apps-shelf-installed">';
      installed.forEach(function(p){ h += pluginIconTileHtml(p); });
      return h + '</div>';
    }
    function pluginFindTabHtml(){
      var ru = getUiLang() === 'ru';
      var q = (pluginHostState.search || '').trim().toLowerCase();
      var all = remoteAvailableList();
      if(!all.length){
        var offline = false; try{ offline = (navigator.onLine === false); }catch(e){}
        return '<div class="apps-empty fam-state-panel" data-qa="plugin-empty-state" data-context="catalog" data-qa2="state-empty-panel">'
          + '<div class="apps-empty-note fam-state-copy">'+esc(offline
              ? (ru?'Каталог плагинов недоступен без сети.':'The plugin catalog is not available offline.')
              : (ru?'Новых плагинов в каталоге нет — всё доступное уже установлено.':'Nothing new in the catalog — everything available is already installed.'))+'</div>'
          + '</div>';
      }
      var found = all.filter(function(p){ return pluginLauncherMatch(p, q); });
      if(!found.length){
        return '<div class="apps-empty fam-state-panel" data-qa="plugin-empty-state" data-context="search" data-qa2="state-empty-panel">'
          + '<div class="apps-empty-note fam-state-copy">'+esc(ru?'Ничего не найдено.':'Nothing found.')+'</div>'
          + '</div>';
      }
      // by category, in the home's category order; anything else goes last under "Other"
      var known = pluginCategories().map(function(c){ return c.key; });
      var groups = pluginCategories().map(function(c){ return { key:c.key, label:catLabel(c), items:[] }; });
      var other = { key:'other', label:(ru?'Другое':'Other'), items:[] };
      found.forEach(function(p){
        var at = known.indexOf(p.category);
        (at >= 0 ? groups[at] : other).items.push(p);
      });
      groups.push(other);
      var h = '';
      groups.forEach(function(g){
        if(!g.items.length) return;
        h += '<div class="apps-cat-title" data-qa="apps-find-category-'+escAttr(g.key)+'">'+esc(g.label)+'</div><div class="apps-launcher-grid">';
        g.items.forEach(function(p){ h += pluginAvailableTileHtml(p); });
        h += '</div>';
      });
      return h;
    }
    function pluginLauncherResultsHtml(){
      return pluginLauncherTabValue() === 'find' ? pluginFindTabHtml() : pluginInstalledTabHtml();
    }
    // tabs + (on "Find a plugin") the search field + the results box; shared by desktop and mobile
    function pluginLauncherBodyHtml(){
      reviewsLoadRatings();
      var ru = getUiLang() === 'ru', find = pluginLauncherTabValue() === 'find';
      var h = pluginLauncherTabsHtml();
      if(find) h += '<div class="apps-search"><label class="apps-search-label" for="apps-search-field">'+esc(ru?'Поиск по каталогу':'Search the catalog')+'</label>'
        + '<input id="apps-search-field" type="text" data-qa="apps-search-input" value="'+escAttr(pluginHostState.search||'')+'" oninput="pluginLauncherSearch(this.value)" placeholder="'+escAttr(ru?'Название плагина':'Plugin name')+'"></div>';
      h += '<div id="apps-launcher-results">'+pluginLauncherResultsHtml()+'</div>';
      h += '<div class="apps-launcher-foot">'+esc(ru?'Отключение, удаление и обновления плагинов — через ⚙.':'Disable, remove and update plugins — via ⚙.')+'</div>';
      return h;
    }
    function pluginLauncherHtml(){
      var ru = getUiLang() === 'ru';
      var offline = false; try{ offline = (navigator.onLine === false); }catch(e){}
      var h = '<div class="apps-screen apps-launcher" data-qa="'+homeId+'-module-apps">';
      h += '<div class="apps-head apps-launcher-head"><div>'
        + '<div class="apps-head-title">Apps</div>'
        + '<div class="apps-head-sub">'+esc(ru?homeShortName:homeName)+'</div></div>'
        + '<button class="apps-gear-btn" type="button" data-qa="plugins-settings-open" onclick="pluginOpenManage()" title="'+escAttr(ru?'Настройки плагинов':'Plugin settings')+'" aria-label="'+escAttr(ru?'Настройки плагинов':'Plugin settings')+'">&#9881;</button></div>';
      if(offline) h += '<div class="apps-offline" data-qa="plugin-offline-state">'+esc(ru?'Оффлайн — установленные плагины продолжают работать.':'Offline — installed plugins keep working.')+'</div>';
      h += pluginLauncherBodyHtml();
      h += '</div>';
      return h;
    }
    function pluginManageHtml(){
      var ru = getUiLang() === 'ru';
      var h = '<div class="apps-screen apps-manage">';
      h += '<button class="apps-back" type="button" onclick="pluginBackToLauncher()">← Apps</button>';
      h += '<div class="apps-head"><div class="apps-head-title">'+esc(ru?'Управление плагинами':'Plugin management')+'</div>'
        + '<div class="apps-head-sub">'+esc(ru?'Каталог, установка, отключение и обновления. Bundled first-party плагины — не маркетплейс, без стороннего кода.':'Catalog, install, disable and updates. Bundled first-party plugins — not a marketplace and no third-party code.')+'</div></div>';
      pluginCategories().forEach(function(cat){
        var items = plugins.filter(function(p){ return p.category === cat.key; });
        if(!items.length) return;
        h += '<div class="apps-cat-title">'+esc(catLabel(cat))+'</div><div class="apps-grid">';
        items.forEach(function(p){ h += pluginManageTileHtml(p); });
        h += '</div>';
      });
      h += remoteStagingSectionHtml();
      h += '</div>';
      return h;
    }
    function pluginManageTileHtml(p){
      var soon = !!p.comingSoon;
      return '<button class="apps-tile'+(soon?' soon':'')+'" type="button" data-qa="plugin-settings-'+escAttr(p.id)+'" onclick="pluginSelect(\''+jsString(p.id)+'\')">'
        + '<span class="apps-tile-icon">'+(p.icon||'▢')+'</span>'
        + '<span class="apps-tile-body"><span class="apps-tile-name">'+esc(p.name)+'</span>'
        + '<span class="apps-tile-sub">'+esc(pluginSubLine(p))+'</span>'+pluginBadge(p.id)+'</span></button>';
    }
    function pluginBadge(id){
      var p = pluginById(id);
      if(p && p.comingSoon) return '<span class="apps-badge soon">Coming soon</span>';
      if(remoteUpdateAvailable(id)) return '<span class="apps-badge live">Update available</span>';
      var s = pluginStatus(id);
      if(s === 'installed') return '<span class="apps-badge live">Installed</span>';
      if(s === 'disabled') return '<span class="apps-badge soon">Disabled</span>';
      return '<span class="apps-badge live">Available</span>';
    }
    function pluginTileHtml(p){
      var soon = !!p.comingSoon;
      return '<button class="apps-tile'+(soon?' soon':'')+'" type="button" onclick="pluginSelect(\''+jsString(p.id)+'\')">'
        + '<span class="apps-tile-icon">'+(p.icon||'▢')+'</span>'
        + '<span class="apps-tile-body"><span class="apps-tile-name">'+esc(p.name)+'</span>'
        + '<span class="apps-tile-sub">'+esc(pluginSubLine(p))+'</span>'+pluginBadge(p.id)+'</span></button>';
    }
    function pluginListHtml(){
      var h = '<div class="apps-screen"><div class="apps-head"><div class="apps-head-title">Apps</div>'
        + '<div class="apps-head-sub">Bundled first-party plugins inside your '+esc(homeName)+' home. Not a marketplace and no third-party code.</div></div>';
      pluginCategories().forEach(function(cat){
        var items = plugins.filter(function(p){ return p.category === cat.key; });
        if(!items.length) return;
        h += '<div class="apps-cat-title">'+esc(catLabel(cat))+'</div><div class="apps-grid">';
        items.forEach(function(p){ h += pluginTileHtml(p); });
        h += '</div>';
      });
      h += remoteStagingSectionHtml();
      h += '</div>';
      return h;
    }
    function remoteTileHtml(slug){
      var e = remoteEntryFor(slug);
      var st = pluginStatus(slug);
      var actions = '';
      if(st === 'installed') actions = '<button class="btn btn-accent btn-sm" type="button" data-qa="remote-plugin-open-'+escAttr(slug)+'" onclick="pluginOpen(\''+jsString(slug)+'\')">Open</button>'
        + remoteUpdateActionHtml(slug)
        + ' <button class="btn btn-outline btn-sm" type="button" data-qa="remote-plugin-disable-'+escAttr(slug)+'" onclick="pluginDisable(\''+jsString(slug)+'\')">Disable</button>'
        + ' <button class="btn btn-outline btn-sm" type="button" data-qa="remote-plugin-uninstall-'+escAttr(slug)+'" onclick="pluginUninstall(\''+jsString(slug)+'\')">Remove</button>';
      else if(st === 'disabled') actions = '<button class="btn btn-accent btn-sm" type="button" data-qa="remote-plugin-enable-'+escAttr(slug)+'" onclick="pluginEnable(\''+jsString(slug)+'\')">Enable</button>'
        + remoteUpdateActionHtml(slug)
        + ' <button class="btn btn-outline btn-sm" type="button" data-qa="remote-plugin-uninstall-'+escAttr(slug)+'" onclick="pluginUninstall(\''+jsString(slug)+'\')">Remove</button>';
      else actions = pluginNeedsAppVersion(slug) ? pluginNeedsAppHtml(pluginNeedsAppVersion(slug))
        : '<button class="btn btn-accent btn-sm" type="button" data-qa="remote-plugin-install-'+escAttr(slug)+'" onclick="pluginInstall(\''+jsString(slug)+'\')">Install</button>';
      return '<div class="apps-tile" data-qa="remote-plugin-tile-'+escAttr(slug)+'">'
        + '<span class="apps-tile-icon">'+esc(e.icon)+'</span>'
        + '<span class="apps-tile-body"><span class="apps-tile-name">'+esc(e.name)+'</span>'
        + '<span class="apps-tile-sub">'+esc(pluginSubLine(e))+'</span><span class="apps-badge live">'+(st==='available'?'Remote · verified':(st==='disabled'?'Installed · disabled':'Installed · offline-ready'))+'</span>'
        + '<span class="apps-actions" style="margin-top:8px;">'+actions+'</span></span></div>';
    }
    function remoteStagingSectionHtml(){
      var slugs = remoteStagingSlugs(); if(!slugs.length) return '';
      var h = '<div class="apps-cat-title">Remote first-party plugins</div>'
        + '<div class="apps-head-sub" style="margin:-6px 0 8px;">Loaded from the signed production catalog via the verified, sandboxed plugin runtime.</div>'
        + '<div class="apps-grid">';
      slugs.forEach(function(s){ h += remoteTileHtml(s); });
      h += '</div>';
      return h;
    }
    function remotePluginScreenHtml(slug){
      var e = remoteEntryFor(slug);
      return '<div class="apps-screen plugin-screen">'
        + '<div class="plugin-host-bar"><button class="apps-back" type="button" onclick="remotePluginBack()">&larr; '+esc(pluginNameMetaLine(e))+'</button>'
        + '<span class="plugin-host-title" id="plugin-host-title"></span>'
        + '<span class="apps-badge live">Remote · verified</span></div>'
        + '<div class="apps-safety" style="margin:10px 0;"><b>Remote first-party plugin</b> — signed &amp; sandboxed; no access to your vault.</div>'
        + '<div class="plugin-host-container" id="plugin-host-container"><div class="plugin-host-loading">Loading…</div></div>'
        + '</div>';
    }
    function remotePluginOpen(slug){ pluginOpen(slug); }
    function remotePluginBack(){
      try{ if(window.SkipiPluginHost && typeof window.SkipiPluginHost.unmount === 'function') window.SkipiPluginHost.unmount(); }catch(e){}
      pluginHostState.openId = null; pluginHostState.selectedId = null;
      showApps();
    }
    // ---- ratings and reviews (v1.3) ----
    // The home injects deps.reviews = { ratings(), list(slug), save(slug, stars, text, version),
    // remove(slug), report(slug, reviewId, reason) } — each returns a Promise. Without it nothing
    // of this is shown. The module never sees an account token: the home talks to the server.
    var reviewsApi = (deps.reviews && typeof deps.reviews === 'object') ? deps.reviews : null;
    var reviewState = { ratings:{}, ratingsAt:0, ratingsBusy:false, bySlug:{} };
    var REVIEW_RATINGS_TTL_MS = 5 * 60 * 1000;
    var REVIEW_TEXT_MAX = 2000;
    function reviewText(en, ru){ return getUiLang() === 'ru' ? ru : en; }
    function reviewSlot(id){
      if(!reviewState.bySlug[id]) reviewState.bySlug[id] = { data:null, busy:false, error:'', stars:0, text:'', touched:false, saving:false, reported:{} };
      return reviewState.bySlug[id];
    }
    function reviewRating(id){
      var slot = reviewState.bySlug[id];
      var r = (slot && slot.data && slot.data.rating) || reviewState.ratings[id];
      return (r && r.count > 0 && typeof r.average === 'number') ? r : null;
    }
    function reviewStarsText(n){
      n = Math.max(0, Math.min(5, Math.round(n)));
      return '★★★★★'.slice(0, n) + '☆☆☆☆☆'.slice(0, 5 - n);
    }
    function reviewAverageLabel(r){ return (Math.round(r.average * 10) / 10).toFixed(1); }
    // the small "★ 4.5" on a tile
    function pluginRatingChipHtml(id){
      var r = reviewsApi ? reviewRating(id) : null;
      if(!r) return '';
      return '<span class="apps-rating" data-qa="plugin-rating-'+escAttr(id)+'" title="'+escAttr(reviewText(r.count+' rating(s)', 'Оценок: '+r.count))+'">★ '+esc(reviewAverageLabel(r))+'</span>';
    }
    function reviewsLoadRatings(){
      if(!reviewsApi || typeof reviewsApi.ratings !== 'function' || reviewState.ratingsBusy) return;
      if(reviewState.ratingsAt && Date.now() - reviewState.ratingsAt < REVIEW_RATINGS_TTL_MS) return;
      reviewState.ratingsBusy = true;
      Promise.resolve().then(function(){ return reviewsApi.ratings(); }).then(function(res){
        var before = JSON.stringify(reviewState.ratings);
        reviewState.ratings = (res && res.ratings && typeof res.ratings === 'object') ? res.ratings : {};
        reviewState.ratingsAt = Date.now(); reviewState.ratingsBusy = false;
        // not while a plugin's page is open: a re-render would take the text field out from under the user
        if(JSON.stringify(reviewState.ratings) !== before && !pluginHostState.selectedId && !pluginHostState.openId) pluginRerender();
      }, function(){ reviewState.ratingsAt = Date.now(); reviewState.ratingsBusy = false; });
    }
    function reviewsLoad(id, force){
      if(!reviewsApi || typeof reviewsApi.list !== 'function') return;
      var slot = reviewSlot(id);
      if(slot.busy || (slot.data && !force) || (slot.error && !force)) return;
      slot.busy = true; slot.error = '';
      Promise.resolve().then(function(){ return reviewsApi.list(id); }).then(function(res){
        slot.busy = false; slot.data = res || { reviews:[] };
        if(slot.data.rating && slot.data.rating.count > 0) reviewState.ratings[id] = slot.data.rating; else delete reviewState.ratings[id];
        if(!slot.touched){
          var mine = slot.data.mine;
          slot.stars = mine ? mine.stars : 0;
          slot.text = mine ? String(mine.text || '') : '';
        }
        pluginRerender();
      }, function(e){
        slot.busy = false; slot.error = String((e && e.message) || e || 'failed');
        pluginRerender();
      });
    }
    // Opening a plugin's page asks the home anew: the user may have signed in, and others may
    // have written since. What is already on screen stays until the answer comes; a draft is kept.
    function reviewsRefresh(id){
      if(!reviewsApi) return;
      var slot = reviewSlot(id);
      if(slot.data || slot.error) reviewsLoad(id, true);
    }
    function pluginReviewStars(id, n){ var slot = reviewSlot(id); slot.stars = Math.max(1, Math.min(5, n|0)); slot.touched = true; pluginRerender(); }
    function pluginReviewDraft(id, text){ var slot = reviewSlot(id); slot.text = String(text == null ? '' : text).slice(0, REVIEW_TEXT_MAX); slot.touched = true; }
    function reviewFail(e){
      var code = String((e && e.message) || e || '');
      if(code === 'sign_in') return reviewText('Sign in to your Skipi account to rate plugins.', 'Войдите в аккаунт Skipi, чтобы оценивать плагины.');
      if(code === 'offline') return reviewText('No connection. Try again later.', 'Нет связи. Попробуйте позже.');
      return reviewText('Could not save. Try again later.', 'Не получилось сохранить. Попробуйте позже.');
    }
    function pluginReviewSave(id){
      var slot = reviewSlot(id), p = pluginById(id);
      if(!reviewsApi || slot.saving) return;
      if(!(slot.stars >= 1 && slot.stars <= 5)){ showToast(reviewText('Choose 1 to 5 stars first.', 'Сначала выберите оценку — от 1 до 5 звёзд.')); return; }
      slot.saving = true; pluginRerender();
      Promise.resolve().then(function(){ return reviewsApi.save(id, slot.stars, slot.text, p ? pluginVersionValue(p) : ''); }).then(function(){
        slot.saving = false; slot.touched = false; slot.data = null;
        showToast(reviewText('Thank you! Your rating is published.', 'Спасибо! Ваша оценка опубликована.'));
        reviewsLoad(id, true); pluginRerender();
      }, function(e){ slot.saving = false; showToast(reviewFail(e)); pluginRerender(); });
    }
    function pluginReviewRemove(id){
      var slot = reviewSlot(id);
      if(!reviewsApi || slot.saving) return;
      slot.saving = true; pluginRerender();
      Promise.resolve().then(function(){ return reviewsApi.remove(id); }).then(function(){
        slot.saving = false; slot.touched = false; slot.stars = 0; slot.text = ''; slot.data = null;
        showToast(reviewText('Your review is removed.', 'Ваш отзыв удалён.'));
        reviewsLoad(id, true); pluginRerender();
      }, function(e){ slot.saving = false; showToast(reviewFail(e)); pluginRerender(); });
    }
    function pluginReviewReport(id, reviewId){
      var slot = reviewSlot(id);
      if(!reviewsApi || slot.reported[reviewId]) return;
      Promise.resolve().then(function(){ return reviewsApi.report(id, reviewId, ''); }).then(function(){
        slot.reported[reviewId] = true;
        showToast(reviewText('Reported. Thank you — we will look at it.', 'Жалоба отправлена. Спасибо — мы посмотрим.'));
        pluginRerender();
      }, function(e){ showToast(reviewFail(e)); });
    }
    function reviewDate(iso){ return String(iso || '').slice(0, 10); }
    function pluginReviewsHtml(p){
      if(!reviewsApi || !p || p.comingSoon) return '';
      var id = p.id, slot = reviewSlot(id), data = slot.data, r = reviewRating(id);
      if(!data && !slot.busy && !slot.error) reviewsLoad(id);
      var installed = pluginStatus(id) !== 'available';
      var h = '<div class="apps-reviews" data-qa="plugin-reviews-'+escAttr(id)+'">';
      h += '<div class="apps-reviews-head"><span>'+esc(reviewText('Ratings and reviews', 'Оценки и отзывы'))+'</span>'
        + (r ? '<span class="apps-reviews-avg" data-qa="plugin-reviews-average">★ '+esc(reviewAverageLabel(r))+' <small>('+esc(String(r.count))+')</small></span>'
             : '<span class="apps-reviews-avg none">'+esc(reviewText('No ratings yet', 'Оценок пока нет'))+'</span>')
        + '</div>';
      // the user's own rating
      if(!installed){
        h += '<div class="apps-reviews-note">'+esc(reviewText('Install the plugin to rate it.', 'Установите плагин, чтобы оценить его.'))+'</div>';
      } else if(data && data.signed_in === false){
        h += '<div class="apps-reviews-note">'+esc(reviewText('Sign in to your Skipi account to rate this plugin.', 'Войдите в аккаунт Skipi, чтобы оценить этот плагин.'))+'</div>';
      } else if(data){
        var mine = data.mine, stars = '';
        for(var n = 1; n <= 5; n++){
          stars += '<button type="button" class="apps-star'+(n <= slot.stars ? ' on' : '')+'" data-qa="plugin-review-star-'+n+'" aria-label="'+n+'" onclick="pluginReviewStars(\''+jsString(id)+'\','+n+')">'+(n <= slot.stars ? '★' : '☆')+'</button>';
        }
        h += '<div class="apps-review-form" data-qa="plugin-review-form">'
          + '<div class="apps-review-form-title">'+esc(mine ? reviewText('Your rating', 'Ваша оценка') : reviewText('Rate this plugin', 'Оцените плагин'))+'</div>'
          + '<div class="apps-stars">'+stars+'</div>'
          + '<textarea class="apps-review-text" data-qa="plugin-review-text" maxlength="'+REVIEW_TEXT_MAX+'" rows="3" placeholder="'+escAttr(reviewText('A few words for other seafarers (optional)', 'Пара слов для других моряков (необязательно)'))+'" oninput="pluginReviewDraft(\''+jsString(id)+'\', this.value)">'+esc(slot.text)+'</textarea>'
          + (mine && mine.hidden ? '<div class="apps-reviews-note">'+esc(reviewText('The text of your review was hidden by Skipi. The rating still counts; you can rewrite the text.', 'Текст вашего отзыва скрыт Skipi. Оценка учитывается; текст можно переписать.'))+'</div>' : '')
          + '<div class="apps-review-actions">'
          + '<button type="button" class="btn btn-accent" data-qa="plugin-review-save"'+(slot.saving ? ' disabled' : '')+' onclick="pluginReviewSave(\''+jsString(id)+'\')">'+esc(mine ? reviewText('Update', 'Обновить') : reviewText('Publish', 'Опубликовать'))+'</button>'
          + (mine ? ' <button type="button" class="btn btn-outline" data-qa="plugin-review-remove"'+(slot.saving ? ' disabled' : '')+' onclick="pluginReviewRemove(\''+jsString(id)+'\')">'+esc(reviewText('Remove my review', 'Удалить мой отзыв'))+'</button>' : '')
          + '</div></div>';
      }
      // everyone's texts
      if(slot.busy && !data){
        h += '<div class="apps-reviews-note">'+esc(reviewText('Loading reviews…', 'Загружаем отзывы…'))+'</div>';
      } else if(slot.error && !data){
        h += '<div class="apps-reviews-note">'+esc(reviewText('Reviews are unavailable right now.', 'Отзывы сейчас недоступны.'))+'</div>';
      } else if(data){
        var list = Array.isArray(data.reviews) ? data.reviews : [];
        if(!list.length) h += '<div class="apps-reviews-note">'+esc(reviewText('No written reviews yet.', 'Письменных отзывов пока нет.'))+'</div>';
        for(var i = 0; i < list.length; i++){
          var v = list[i] || {};
          h += '<div class="apps-review" data-qa="plugin-review-item">'
            + '<div class="apps-review-meta"><span class="apps-review-stars">'+esc(reviewStarsText(v.stars))+'</span>'
            + '<span class="apps-review-date">'+esc(reviewDate(v.updated_at))+(v.mine ? ' · '+esc(reviewText('your review', 'ваш отзыв')) : '')+'</span></div>'
            + '<div class="apps-review-body">'+esc(String(v.text || ''))+'</div>'
            + (v.mine ? '' : (slot.reported[v.id]
                ? '<div class="apps-review-reported">'+esc(reviewText('Reported', 'Жалоба отправлена'))+'</div>'
                : (data.signed_in === false ? '' : '<button type="button" class="apps-review-report" data-qa="plugin-review-report" onclick="pluginReviewReport(\''+jsString(id)+'\','+(Number(v.id)||0)+')">'+esc(reviewText('Report', 'Пожаловаться'))+'</button>')))
            + '</div>';
        }
        if(data.more) h += '<div class="apps-reviews-note">'+esc(reviewText('The newest 50 reviews are shown.', 'Показаны 50 последних отзывов.'))+'</div>';
      }
      h += '</div>';
      return h;
    }

    function pluginDetailHtml(p){
      if(!p) return pluginListHtml();
      var st = pluginStatus(p.id);
      var h = '<div class="apps-screen apps-detail">';
      h += '<button class="apps-back" type="button" onclick="pluginBack()">← '+esc(pluginDetailBackLabel())+'</button>';
      h += '<div class="apps-detail-head"><span class="apps-tile-icon big">'+(p.icon||'▢')+'</span>'
        + '<div><div class="apps-detail-name">'+esc(p.name)+'</div>'
        + '<div class="apps-detail-cat">'+esc([pluginCatLabel(p.category)].concat(pluginMetaParts(p)).join(' · '))+(p.comingSoon?' · Coming soon':(p.firstParty?' · First-party plugin':''))+'</div></div></div>';
      if(p.description) h += '<p class="apps-detail-desc">'+esc(p.description)+'</p>';
      if(p.safety_note) h += '<div class="apps-safety"><b>Safety</b> — '+esc(p.safety_note)+'</div>';
      h += pluginPermsHtml(p);
      h += '<div class="apps-actions">';
      if(p.comingSoon){ h += '<button class="btn btn-outline" disabled>Coming soon</button>'; }
      else if(st === 'available'){ h += pluginNeedsAppVersion(p.id) ? pluginNeedsAppHtml(pluginNeedsAppVersion(p.id)) : '<button class="btn btn-accent" onclick="pluginInstall(\''+jsString(p.id)+'\')">Install</button>'; }
      else if(st === 'installed'){
        h += '<button class="btn btn-accent" onclick="pluginOpen(\''+jsString(p.id)+'\')">Open</button>';
        h += remoteUpdateActionHtml(p.id);
        h += ' <button class="btn btn-outline" onclick="pluginDisable(\''+jsString(p.id)+'\')">Disable</button>';
        h += ' <button class="btn btn-outline" onclick="pluginUninstall(\''+jsString(p.id)+'\')">Remove</button>';
      } else {
        h += '<button class="btn btn-accent" onclick="pluginEnable(\''+jsString(p.id)+'\')">Enable</button>';
        h += remoteUpdateActionHtml(p.id);
        h += ' <button class="btn btn-outline" onclick="pluginUninstall(\''+jsString(p.id)+'\')">Remove</button>';
      }
      h += '</div>';
      h += pluginReviewsHtml(p);
      h += '</div>';
      return h;
    }
    function pluginScreenHtml(p){
      if(!p) return pluginListHtml();
      return '<div class="apps-screen plugin-screen">'
        + '<div class="plugin-host-bar"><button class="apps-back" type="button" onclick="pluginBack()">← '+esc(pluginNameMetaLine(p))+'</button>'
        + '<span class="plugin-host-title" id="plugin-host-title"></span>'
        + '<button class="btn btn-outline btn-sm" onclick="pluginDisable(\''+jsString(p.id)+'\')">Disable</button></div>'
        + '<div class="plugin-host-container" id="plugin-host-container"><div class="plugin-host-loading">Loading…</div></div>'
        + '</div>';
    }
    function pluginPlaceholderHtml(p, reason){
      var pending = (reason === 'not_bundled' || reason === 'no_bundle' || reason === 'no_register');
      var ru = getUiLang() === 'ru';
      // 1.3.2: the calming title belongs to a plugin that is really being prepared; a failed load says so.
      var title = pending ? (ru ? 'Готовится в лаборатории плагинов' : 'Preparing in plugin lab') : (ru ? 'Плагин не удалось открыть' : 'This plugin could not be opened');
      var note = pending ? (ru ? 'Пакет плагина ещё не собран — он готовится в лаборатории плагинов Skipi.' : 'Plugin artifact is not bundled yet — it is being prepared in the Skipi plugin lab.')
        : (ru ? 'Плагин не загрузился ('+esc(reason||'unknown')+'). Проверьте связь и откройте его ещё раз.' : 'This plugin could not be loaded ('+esc(reason||'unknown')+'). Check the connection and open it again.');
      var h = '<div class="plugin-placeholder"'+(pending?'':' data-qa="plugin-error-state"')+'>';
      h += '<div class="plugin-placeholder-icon">'+(p && p.icon || '▢')+'</div>';
      h += '<div class="plugin-placeholder-title">'+title+'</div>';
      h += '<div class="plugin-placeholder-note">'+note+'</div>';
      if(p && p.safety_note) h += '<div class="apps-safety" style="margin-top:14px;text-align:left;"><b>Safety</b> — '+esc(p.safety_note)+'</div>';
      if(p) h += pluginPermsHtml(p);
      h += '</div>';
      return h;
    }
    function pluginMountInto(id){
      var container = document.getElementById('plugin-host-container');
      if(!container) return;
      var host = window.SkipiPluginHost;
      if(!host || typeof host.mount !== 'function'){
        container.innerHTML = pluginPlaceholderHtml(pluginById(id), 'host_runtime_missing');
        return;
      }
      // "Already mounted" holds only while the container still shows the plugin. A home that
      // leaves the screen with its own Back button never calls host.unmount; the next render
      // gives a fresh container with the loading placeholder, and it must be mounted again.
      var fresh = String(container.innerHTML || '').indexOf('plugin-host-loading') >= 0;
      if(host.current && host.current.id === id && !fresh) return;
      host.mount(id, container).then(function(res){
        if(res && res.ok) return;
        container.innerHTML = pluginPlaceholderHtml(pluginById(id), res && res.reason);
      });
    }
    function renderMobileApps(){
      if(pluginHostState.openId){
        mobileMainHtml(pluginMobileScreenHtml(pluginById(pluginHostState.openId)));
        setTimeout(function(){ pluginMountInto(pluginHostState.openId); },0);
        return;
      }
      if(pluginHostState.selectedId) return pluginMobileDetail(pluginById(pluginHostState.selectedId));
      if(pluginHostState.surface === 'manage') return renderMobileAppsManage();
      var ru = getUiLang() === 'ru';
      var offline = false; try{ offline = (navigator.onLine === false); }catch(e){}
      var h = '<div class="mobile-apps-launcher" data-qa="'+homeId+'-module-apps">';
      h += '<div class="mobile-apps-head"><span class="mobile-apps-icon">S</span>'
        + '<div class="mobile-apps-head-copy"><div class="mobile-apps-head-title">Apps</div>'
        + '<div class="mobile-apps-head-sub">'+esc(ru?homeShortName:homeName)+'</div></div>'
        + '<button class="apps-gear-btn" type="button" data-qa="plugins-settings-open" onclick="pluginOpenManage()" title="'+escAttr(ru?'Настройки плагинов':'Plugin settings')+'" aria-label="'+escAttr(ru?'Настройки плагинов':'Plugin settings')+'">&#9881;</button></div>';
      if(offline) h += '<div class="apps-offline" data-qa="plugin-offline-state">'+esc(ru?'Оффлайн — установленные плагины продолжают работать.':'Offline — installed plugins keep working.')+'</div>';
      h += pluginLauncherBodyHtml();
      h += '</div>';
      mobileMainHtml(h);
      remoteRefreshCatalogIfStale(function(){
        if(pluginHostState.openId || pluginHostState.selectedId || pluginHostState.surface === 'manage') return;
        var r = document.getElementById('apps-launcher-results'); if(r) r.innerHTML = pluginLauncherResultsHtml();
      });
    }
    function renderMobileAppsManage(){
      var ru = getUiLang() === 'ru';
      var h = '<button class="mobile-home-btn" type="button" onclick="pluginBackToLauncher()"><span class="mobile-home-btn-icon">←</span><span>Apps</span></button>';
      h += '<div class="mobile-section-title">'+esc(ru?'Управление плагинами':'Plugin management')+'</div>';
      h += '<div class="mobile-card-sub" style="margin:-4px 0 12px;">'+esc(ru?'Каталог, установка, отключение и обновления. Не маркетплейс, без стороннего кода.':'Catalog, install, disable and updates. Not a marketplace and no third-party code.')+'</div>';
      pluginCategories().forEach(function(cat){
        var items = plugins.filter(function(p){ return p.category === cat.key; });
        if(!items.length) return;
        h += '<div class="mobile-section-title">'+esc(catLabel(cat))+'</div>';
        items.forEach(function(p){
          var soon = !!p.comingSoon, st = pluginStatus(p.id);
          var tag = soon ? ' <span class="apps-badge soon">soon</span>'
            : (remoteUpdateAvailable(p.id) ? ' <span class="apps-badge live">Update available</span>'
            : (st === 'installed' ? ' <span class="apps-badge live">installed</span>' : (st === 'disabled' ? ' <span class="apps-badge soon">disabled</span>' : '')));
          h += '<button class="mobile-primary-action" type="button" data-qa="plugin-settings-'+escAttr(p.id)+'" onclick="pluginSelect(\''+jsString(p.id)+'\')">'
            + '<span class="mobile-action-icon">'+(p.icon||'▢')+'</span>'
            + '<span class="mobile-action-copy"><span class="mobile-action-title">'+esc(p.name)+tag+'</span>'
            + '<span class="mobile-action-sub">'+esc(pluginSubLine(p))+'</span></span></button>';
        });
      });
      var remote = remoteStagingSlugs().filter(function(sl){ return !bundledPluginById(sl); });
      if(remote.length){
        h += '<div class="mobile-section-title" data-qa="mobile-remote-plugins">'+esc(ru?'Из каталога Skipi':'From the Skipi catalog')+'</div>';
        remote.forEach(function(sl){
          var e = remoteEntryFor(sl), st = pluginStatus(sl);
          var tag = remoteUpdateAvailable(sl) ? ' <span class="apps-badge live">Update available</span>'
            : (st === 'installed' ? ' <span class="apps-badge live">installed</span>' : (st === 'disabled' ? ' <span class="apps-badge soon">disabled</span>' : ' <span class="apps-badge live">'+esc(ru?'доступен':'available')+'</span>'));
          h += '<button class="mobile-primary-action" type="button" data-qa="plugin-settings-'+escAttr(sl)+'" onclick="pluginSelect(\''+jsString(sl)+'\')">'
            + '<span class="mobile-action-icon">'+esc(e.icon||'▢')+'</span>'
            + '<span class="mobile-action-copy"><span class="mobile-action-title">'+esc(e.name)+tag+'</span>'
            + '<span class="mobile-action-sub">'+esc(pluginSubLine(e))+'</span></span></button>';
        });
      }
      mobileMainHtml(h);
      remoteRefreshCatalogIfStale(function(){
        if(pluginHostState.openId || pluginHostState.selectedId) return;
        if(pluginHostState.surface === 'manage' && shouldUseMobileShell()) renderMobileAppsManage();
      });
    }
    function pluginMobileScreenHtml(p){
      if(!p) return '';
      var backLabel = pluginHostState.openedFrom === 'launcher' ? 'Apps' : (getUiLang() === 'ru' ? 'Назад' : 'Back');
      return '<div class="apps-screen plugin-screen">'
        + '<div class="plugin-host-bar"><button class="apps-back" type="button" onclick="pluginBack()">← '+esc(backLabel)+'</button>'
        + '<span class="plugin-host-title" id="plugin-host-title">'+esc(p.name||'')+'</span>'
        + '<button class="btn btn-outline btn-sm" onclick="pluginDisable(\''+jsString(p.id)+'\')">Disable</button></div>'
        + '<div class="plugin-host-container" id="plugin-host-container"><div class="plugin-host-loading">Loading…</div></div>'
        + '</div>';
    }
    function pluginMobileDetail(p){
      if(!p){ pluginHostState.selectedId = null; return renderMobileApps(); }
      var st = pluginStatus(p.id);
      var h = '<button class="mobile-home-btn" type="button" onclick="pluginBack()"><span class="mobile-home-btn-icon">←</span><span>'+esc(pluginDetailBackLabel())+'</span></button>';
      h += '<div class="mobile-primary-action" style="cursor:default;"><span class="mobile-action-icon">'+(p.icon||'▢')+'</span>'
        + '<span class="mobile-action-copy"><span class="mobile-action-title">'+esc(p.name)+'</span>'
        + '<span class="mobile-action-sub">'+esc([pluginCatLabel(p.category)].concat(pluginMetaParts(p)).join(' · '))+(p.comingSoon?' · Coming soon':(p.firstParty?' · First-party plugin':''))+'</span></span></div>';
      if(p.description) h += '<div class="mobile-card"><div class="mobile-card-sub">'+esc(p.description)+'</div></div>';
      if(p.safety_note) h += '<div class="apps-safety"><b>Safety</b> — '+esc(p.safety_note)+'</div>';
      h += pluginPermsHtml(p);
      h += '<div class="apps-actions">';
      if(p.comingSoon){ h += '<button class="btn btn-outline" style="width:100%;" disabled>Coming soon</button>'; }
      else if(st === 'available'){ h += pluginNeedsAppVersion(p.id) ? pluginNeedsAppHtml(pluginNeedsAppVersion(p.id)) : '<button class="btn btn-accent" style="width:100%;" onclick="pluginInstall(\''+jsString(p.id)+'\')">Install</button>'; }
      else if(st === 'installed'){
        if(remoteUpdateAvailable(p.id)) h += '<button class="btn btn-accent" style="width:100%;" data-qa="remote-plugin-update-'+escAttr(p.id)+'" onclick="pluginRemoteUpdate(\''+jsString(p.id)+'\')">'+esc(getUiLang()==='ru'?'Обновить':'Update')+'</button>';
        h += '<button class="btn btn-accent" style="width:100%;'+(remoteUpdateAvailable(p.id)?'margin-top:8px;':'')+'" onclick="pluginOpen(\''+jsString(p.id)+'\')">Open</button>';
        h += '<button class="btn btn-outline" style="width:100%;margin-top:8px;" onclick="pluginDisable(\''+jsString(p.id)+'\')">Disable</button>';
        h += '<button class="btn btn-outline" style="width:100%;margin-top:8px;" onclick="pluginUninstall(\''+jsString(p.id)+'\')">Remove</button>';
      } else {
        h += '<button class="btn btn-accent" style="width:100%;" onclick="pluginEnable(\''+jsString(p.id)+'\')">Enable</button>';
        if(remoteUpdateAvailable(p.id)) h += '<button class="btn btn-accent" style="width:100%;margin-top:8px;" data-qa="remote-plugin-update-'+escAttr(p.id)+'" onclick="pluginRemoteUpdate(\''+jsString(p.id)+'\')">'+esc(getUiLang()==='ru'?'Обновить':'Update')+'</button>';
        h += '<button class="btn btn-outline" style="width:100%;margin-top:8px;" onclick="pluginUninstall(\''+jsString(p.id)+'\')">Remove</button>';
      }
      h += '</div>';
      h += pluginReviewsHtml(p);
      mobileMainHtml(h);
    }

    var globals = {
      showApps:showApps,
      pluginInstalledList:pluginInstalledList,
      pluginLauncherFiltered:pluginLauncherFiltered,
      pluginLauncherSearch:pluginLauncherSearch,
      pluginLauncherTab:pluginLauncherTab,
      pluginLauncherResultsHtml:pluginLauncherResultsHtml,
      pluginLauncherHtml:pluginLauncherHtml,
      pluginManageHtml:pluginManageHtml,
      pluginManageTileHtml:pluginManageTileHtml,
      pluginDetailHtml:pluginDetailHtml,
      pluginScreenHtml:pluginScreenHtml,
      pluginPlaceholderHtml:pluginPlaceholderHtml,
      pluginMobileScreenHtml:pluginMobileScreenHtml,
      pluginMobileDetail:pluginMobileDetail,
      pluginIconTileHtml:pluginIconTileHtml,
      pluginInstall:pluginInstall,
      pluginUninstall:pluginUninstall,
      pluginEnable:pluginEnable,
      pluginDisable:pluginDisable,
      pluginSetState:pluginSetState,
      pluginGetState:pluginGetState,
      pluginStateAll:pluginStateAll,
      pluginStateSaveAll:pluginStateSaveAll,
      pluginStatus:pluginStatus,
      pluginById:pluginById,
      pluginMetaLine:pluginMetaLine,
      pluginMetaParts:pluginMetaParts,
      pluginVersionLabel:pluginVersionLabel,
      pluginVersionValue:pluginVersionValue,
      pluginToolsLabel:pluginToolsLabel,
      pluginToolCount:pluginToolCount,
      pluginMountInto:pluginMountInto,
      pluginLaunch:pluginLaunch,
      pluginOpen:pluginOpen,
      pluginClose:pluginClose,
      pluginOpenManage:pluginOpenManage,
      pluginBack:pluginBack,
      pluginBackToLauncher:pluginBackToLauncher,
      pluginSelect:pluginSelect,
      pluginPreview:pluginPreview,
      pluginReviewStars:pluginReviewStars,
      pluginReviewDraft:pluginReviewDraft,
      pluginReviewSave:pluginReviewSave,
      pluginReviewRemove:pluginReviewRemove,
      pluginReviewReport:pluginReviewReport,
      pluginReviewsHtml:pluginReviewsHtml,
      remoteAvailableList:remoteAvailableList,
      remoteCatalogDriven:remoteCatalogDriven,
      pluginRerender:pluginRerender,
      bundledPluginById:bundledPluginById,
      remoteRegistryAll:remoteRegistryAll,
      remoteInstalledMeta:remoteInstalledMeta,
      remoteInstalledEntryFor:remoteInstalledEntryFor,
      remoteInstallCacheMatches:remoteInstallCacheMatches,
      remoteCanOverrideBundled:remoteCanOverrideBundled,
      remoteOverrideEntryFor:remoteOverrideEntryFor,
      remoteCatalogVersion:remoteCatalogVersion,
      remoteUpdateAvailable:remoteUpdateAvailable,
      remoteUpdateActionHtml:remoteUpdateActionHtml,
      remoteStateSaveAll:remoteStateSaveAll,
      remoteLoadCatalogOnce:remoteLoadCatalogOnce,
      remoteRefreshCatalog:remoteRefreshCatalog,
      remoteRefreshCatalogIfStale:remoteRefreshCatalogIfStale,
      remoteCatalogInvalidate:remoteCatalogInvalidate,
      remoteConfiguredSlug:remoteConfiguredSlug,
      remoteStagingOn:remoteStagingOn,
      remoteStagingSlugs:remoteStagingSlugs,
      pluginRemoteUpdate:pluginRemoteUpdate,
      semverParts:semverParts,
      semverGt:semverGt
    };
    if(deps.attachGlobals !== false){
      Object.keys(globals).forEach(function(k){ window[k] = globals[k]; });
    }

    return { showApps:showApps, pluginRerender:pluginRerender, pluginLaunch:pluginLaunch };
  }

  window.SkipiPluginHostUI = { create:create };
})();
