// Skipi Vessel DB lightweight module v0.1.0
// Extracted from skipi-public dist/index.html; global functions intentionally preserved.

// --- extracted from seafarer dist/index.html:5743-5751 (mobileOpenVesselFromJob) ---
function mobileOpenVesselFromJob(vacancyId){
    var v=findJobById(vacancyId);
    if(!v){showToast('Vacancy not found','error');return;}
    var imo=normalizeImo(v.vessel_imo);
    if(!imo){showToast('This vacancy has no valid IMO.','warn');return;}
    vesselDbPendingImo=imo;
    vesselDbJobContext={source:'jobs',vacancyId:v.id,imo:imo,title:mobileJobTitle(v),vessel_name:jobsVesselDisplayName(v),reply_to:v.reply_to||''};
    mobileShow('vessels');
}

// --- extracted from seafarer dist/index.html:5815-5821 (mobileLatestEntryForImo) ---
function mobileLatestEntryForImo(entries,imo){
    var norm=normalizeImo(imo);
    if(!norm)return null;
    var matches=(entries||[]).filter(function(row){return normalizeImo(row&&row.imo)===norm;});
    matches.sort(function(a,b){return String(b.sign_off||b.sign_on||b.created_at||'').localeCompare(String(a.sign_off||a.sign_on||a.created_at||''));});
    return matches[0]||null;
}

// --- extracted from seafarer dist/index.html:6261-6366 (mobileVesselPendingImo,mobileVesselPendingEntryId,mobileOpenVesselFromExperience,mobileVesselListCard,mobileVesselResultActions,mobileRenderVesselLookupResult,mobileLookupVesselByImo,mobileLookupSpecificVessel,renderMobileVessels) ---
var mobileVesselPendingImo=null;
// Case 728: only the last search may paint the card — a late answer of an earlier one is dropped.
var mobileVesselLookupSeq=0;
var mobileVesselPendingEntryId=null;
function mobileOpenVesselFromExperience(entryId,imo,vesselName){
    mobileVesselPendingImo=normalizeImo(imo);
    mobileVesselPendingEntryId=entryId||null;
    vesselDbPendingImo=mobileVesselPendingImo;
    vesselDbJobContext={source:'experience',entryId:entryId||'',imo:mobileVesselPendingImo,vessel_name:vesselName||''};
    mobileShow('vessels');
}
function mobileVesselListCard(v,entry){
    var meta=[v.type,v.flag,v.company].filter(Boolean).join(' · ');
    var h='<div class="mobile-card">';
    h+='<div class="mobile-row" style="align-items:flex-start;"><div style="min-width:0;flex:1;">';
    h+='<div class="mobile-card-title">'+mobileEsc(v.name||('IMO '+v.imo))+'</div>';
    h+='<div class="mobile-card-sub">IMO '+mobileEsc(v.imo)+(meta?' · '+mobileEsc(meta):'')+'</div>';
    h+='<div class="mobile-card-sub">'+mobileEsc(v.contracts+' sea service record'+(v.contracts===1?'':'s'))+'</div>';
    h+='</div>';
    if(entry&&vesselReviewHasLocal(entry))h+='<span class="mobile-pill ok">'+mobileEsc(localReviewRatingText(entry.local_review.overall_rating))+'</span>';
    h+='</div>';
    h+='<div class="mobile-actions" style="margin-top:11px;">';
    h+='<button class="btn btn-outline mobile-grow" type="button" onclick="mobileLookupSpecificVessel(\''+jsString(v.imo)+'\')">Open</button>';
    if(entry)h+='<button class="btn btn-accent mobile-grow" type="button" onclick="mobileStartAssessment(\''+jsString(entry.id)+'\')">Assess</button>';
    h+='</div></div>';
    return h;
}
function mobileVesselResultActions(imo,entries,payload){
    var entry=mobileLatestEntryForImo(entries,imo);
    var vesselName=(payload&&payload.name_current)||((entry&&entry.vessel_name)||'');
    var h='<div class="mobile-actions" style="margin:0 0 10px;">';
    if(entry){
        h+='<button class="btn btn-accent mobile-grow" type="button" onclick="mobileStartAssessment(\''+jsString(entry.id)+'\')">Assess this vessel</button>';
        h+='<button class="btn btn-outline mobile-grow" type="button" onclick="mobileShow(\'experience\')">Sea Service</button>';
    }else{
        h+='<button class="btn btn-accent mobile-grow" type="button" onclick="mobileShowExperienceForm(\'\',{imo:\''+jsString(imo)+'\',vessel_name:\''+jsString(vesselName)+'\'})">Add to Sea Service</button>';
    }
    h+='</div>';
    return h;
}
function mobileRenderVesselLookupResult(entry,imo,entries){
    entries=entries||[];
    if(typeof charteringVesselRole==='function'&&charteringVesselRole()){ // tasks/039: no Sea Service actions for a chartering account
        if(entry&&entry.status==='ok'&&entry.payload)return '<div class="mobile-card mobile-db-result">'+renderVesselDbSummary(entry.payload)+'</div>';
        if(entry&&entry.status==='not_found')return '<div class="mobile-card mobile-db-result"><div class="mobile-card-title">No vessel found</div><div class="mobile-card-sub">Skipi does not have a public record for IMO '+mobileEsc(imo)+' yet.</div>'+charteringVesselBlock(imo,null)+'</div>';
        return '<div class="mobile-card mobile-db-result"><div class="mobile-card-title">Vessel database unavailable</div><div class="mobile-card-sub">'+mobileEsc(entry&&entry.error?entry.error:'Network error')+'</div>'+charteringVesselBlock(imo,null)+'</div>';
    }
    if(!entry||entry.status==='error'){
        return '<div class="mobile-card"><div class="mobile-card-title">Vessel database unavailable</div><div class="mobile-card-sub">'+mobileEsc(entry&&entry.error?entry.error:'Network error')+'</div></div>'+mobileVesselResultActions(imo,entries,null);
    }
    if(entry.status==='not_found'||!entry.payload){
        return '<div class="mobile-card"><div class="mobile-card-title">No vessel found</div><div class="mobile-card-sub">Skipi does not have a public record for IMO '+mobileEsc(imo)+' yet. You can still add the vessel to Sea Service and assess your contract.</div></div>'+mobileVesselResultActions(imo,entries,null);
    }
    vdbCard.entries=entries; // case 733: the buttons «Assess» / «Add to Sea Service» stand in the card, under the tiles
    return '<div class="mobile-card mobile-db-result">'+renderVesselDbSummary(entry.payload)+'</div>';
}
async function mobileLookupVesselByImo(force){
    var input=document.getElementById('mobile-vdb-imo');
    var host=document.getElementById('mobile-vdb-result');
    if(!input||!host)return;
    var imo=normalizeImo(input.value);
    if(!imo){showToast('IMO must contain exactly 7 digits','warn');input.focus();return;}
    input.value=imo;
    mobileVesselPendingImo=imo;
    var seq=++mobileVesselLookupSeq;
    mobileVesselDbCard(true);
    host.innerHTML='<div class="mobile-card"><div class="mobile-card-title">Searching IMO '+mobileEsc(imo)+'</div><div class="mobile-card-sub">Reading Skipi vessel intelligence...</div></div>';
    try{
        var entries=[];
        try{entries=await invoke('get_work_history')||[];}catch(_){entries=[];}
        var result=await fetchVesselReviewProjection(imo,!!force);
        if(mobileView!=='vessels'||seq!==mobileVesselLookupSeq)return;
        host.innerHTML=mobileRenderVesselLookupResult(result,imo,entries);
    }catch(e){
        if(seq!==mobileVesselLookupSeq)return;
        host.innerHTML='<div class="mobile-card"><div class="mobile-card-title">Search failed</div><div class="mobile-card-sub">'+mobileEsc(String(e))+'</div></div>';
        logError('mobile_vessel_lookup',e);
    }
}
// Case 859: the vessel opened from the base takes the screen; the search and the lists wait hidden behind «Back to Vessel DB».
// The arrow of the top bar does the same step while a vessel is open (index.html asks mobileVesselDbBack first).
var _mobileVesselDbOpen=false, _mobileVesselDbTopBack=null;
function mobileVesselDbCard(open){
    if(typeof document==='undefined'||!document.getElementById)return;
    var back=document.getElementById('mobile-vdb-back'); if(!back)return;   // another screen with the same search (chartering): nothing to hide
    open=!!open;
    back.style.display=open?'flex':'none';
    ['mobile-vdb-search','mobile-vdb-list'].forEach(function(id){ var el=document.getElementById(id); if(el)el.style.display=open?'none':''; });
    var top=document.getElementById('mobile-top-back');
    if(top&&top.style){
        if(open&&!_mobileVesselDbOpen){ _mobileVesselDbTopBack=top.style.display; top.style.display='flex'; top.setAttribute('aria-hidden','false'); }
        if(!open&&_mobileVesselDbOpen){ top.style.display=_mobileVesselDbTopBack||''; if(top.style.display==='none')top.setAttribute('aria-hidden','true'); }
    }
    _mobileVesselDbOpen=open;
}
function mobileVesselDbBack(){
    if(!_mobileVesselDbOpen||typeof document==='undefined'||!document.getElementById('mobile-vdb-back'))return false;
    mobileVesselLookupSeq++;   // a search still on its way does not open the card again
    mobileVesselPendingImo=''; try{ vesselDbPendingImo=''; }catch(e){}
    var host=document.getElementById('mobile-vdb-result'); if(host)host.innerHTML='';
    mobileVesselDbCard(false);
    // the IMO stays in the field: the search goes on from the same query; the screen returns to its top, with the label of the field in sight
    var search=document.getElementById('mobile-vdb-search');
    try{ if(search&&search.scrollIntoView)search.scrollIntoView({block:'start'}); }catch(e){}
    return true;
}
// Case 731: Refresh on the vessel card asks the base again for the vessel the card shows — on the phone through the
// phone's search, on a computer through the desktop one.
function vesselDbRefresh(imo){
    var input=document.getElementById('mobile-vdb-imo');
    if(mobileView==='vessels'&&input&&document.getElementById('mobile-vdb-result')){
        input.value=normalizeImo(imo)||String(imo||'');
        return mobileLookupVesselByImo(true);
    }
    var desk=document.getElementById('vdb-imo-input');
    if(desk&&normalizeImo(imo))desk.value=normalizeImo(imo);
    return lookupVesselByImo(true);
}
function mobileLookupSpecificVessel(imo){
    mobileVesselPendingImo=normalizeImo(imo);
    var input=document.getElementById('mobile-vdb-imo');
    if(input)input.value=mobileVesselPendingImo||'';
    mobileLookupVesselByImo(false);
    var host=document.getElementById('mobile-vdb-result');
    if(host&&host.scrollIntoView)host.scrollIntoView({block:'start',behavior:'smooth'});
}
async function renderMobileVessels(){
    if(typeof charteringVesselRole==='function'&&charteringVesselRole())return charteringShowVesselDb(); // tasks/039
    if(vesselDbDemoEnabled()){
        renderMobileVesselDbDemo();
        return;
    }
    _mobileVesselDbOpen=false;   // case 859: the screen is drawn anew — no vessel is open on it yet
    // Case 839 (owner 23.12.2026, canon 4): the screen is drawn at once — the search, the feed (from its kept copy) and the
    // vessels of his own sea service as they were last read; the sea service is then read and painted only if it changed.
    var ownKept=vdbOwnKept();
    // Case 858 (owner 17.12.2026): no introductory card — the IMO search stands right under the top bar, the room goes to the results.
    // Case 859 (owner 17.12.2026): an opened vessel takes the screen with «Back to Vessel DB» above it; one tap returns
    // to the search with the same IMO in the field and the lists as they were (they are hidden, not drawn again).
    var h='<button class="btn btn-outline" type="button" id="mobile-vdb-back" data-qa="mobile-vdb-back" onclick="mobileVesselDbBack()" style="display:none;width:100%;min-height:44px;margin-bottom:12px;align-items:center;justify-content:flex-start;font-weight:600;">&#8249; Back to Vessel DB</button>';
    h+='<div class="mobile-card" id="mobile-vdb-search"><div class="mobile-field"><label>Name or IMO number</label><div class="mobile-vessel-search"><input id="mobile-vdb-imo" maxlength="40" placeholder="Find a vessel" value="'+mobileEsc(mobileVesselPendingImo||'')+'" oninput="vdbxQuery(this.value)" onkeydown="if(event.key===\'Enter\')vdbxSearch()"><button class="btn btn-accent" type="button" onclick="vdbxSearch()">Search</button></div></div></div>';
    h+='<div id="mobile-vdb-result"></div><div id="mobile-vdb-list">';
    // Case 504: the phone opens on the same feed of the latest rated vessels. Case 825: as a roadstead or as a list.
    h+='<div id="vdbx-stage" data-qa="vdbx-stage"></div>';
    h+='<div id="vdb-recent-reviews" data-qa="mobile-vdb-recent" style="margin-bottom:12px;"></div>';
    h+='<div class="mobile-section-title">From your Sea Service</div>';
    h+='<div id="mobile-vdb-own" data-qa="mobile-vdb-own">'+(ownKept!==null?ownKept:'<div class="mobile-card"><div class="mobile-card-sub">Loading your vessels...</div></div>')+'</div>';
    h+='</div>';
    mobileMainHtml(h);
    loadRecentVesselReviews();
    var pending=mobileVesselPendingImo||vesselDbPendingImo;
    if(pending)setTimeout(function(){mobileLookupSpecificVessel(pending);},80);
    try{
        var entries=await invoke('get_work_history')||[];
        if(mobileView!=='vessels')return;
        var vessels=groupVesselsFromWorkHistory(entries), own='';
        if(!vessels.length){
            own+='<div class="mobile-card"><div class="mobile-card-title">No vessels linked yet</div><div class="mobile-card-sub">Add sea service with a valid IMO number. Skipi Seafarer will connect the contract to the vessel database.</div></div>';
            own+='<button class="mobile-primary-action" type="button" onclick="mobileShowExperienceForm(\'\')"><span class="mobile-action-icon">+</span><span class="mobile-action-copy"><span class="mobile-action-title">Add sea service</span><span class="mobile-action-sub">Enter vessel, IMO, rank and dates.</span></span></button>';
        }else{
            vessels.forEach(function(v){own+=mobileVesselListCard(v,mobileLatestEntryForImo(entries,v.imo));});
        }
        vdbOwnKeep(own);
        var host=document.getElementById('mobile-vdb-own');
        if(host&&own!==ownKept)host.innerHTML=own;
    }catch(e){
        var box=document.getElementById('mobile-vdb-own');
        if(box&&ownKept===null&&mobileView==='vessels')box.innerHTML='<div class="mobile-card"><div class="mobile-card-sub">Could not load your vessels.</div></div>';
        logError('mobile_vessels_render',e);
    }
}
// the vessels of his sea service as the screen last showed them — kept on the device, they leave with the account
var VDB_OWN_KEPT_KEY='skipi-vdb-own-kept-v1';
function vdbOwnKept(){ try{ var v=localStorage.getItem(VDB_OWN_KEPT_KEY); return typeof v==='string'?v:null; }catch(e){ return null; } }
function vdbOwnKeep(html){ try{ localStorage.setItem(VDB_OWN_KEPT_KEY,String(html)); }catch(e){} }

// --- extracted from seafarer dist/index.html:11097-11103 (VESSEL_REVIEWS_API,VESSEL_REVIEWS_FALLBACK_API,VESSEL_REVIEW_CACHE_KEY,VESSEL_REVIEW_CACHE_TTL_MS,vesselReviewCache,vesselDbPendingImo,vesselDbJobContext) ---
var VESSEL_REVIEWS_API = '/api/vessels/';
var VESSEL_REVIEWS_FALLBACK_API = 'http://127.0.0.1:8000/api/vessels/';
var VESSEL_REVIEW_CACHE_KEY = 'skipi-vessel-reviews-cache-v2';
var VESSEL_REVIEW_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
var vesselReviewCache = null;
var vesselDbPendingImo = null;
var vesselDbJobContext = null;

// --- extracted from seafarer dist/index.html:11109-11552 (parseLocalReviewDate,formatLocalReviewDate,localReviewLocked,localReviewStars,localReviewRatingText,renderOwnVesselReview,vesselReviewHighlightEntryId,VESSEL_DB_VISITS_KEY,rvText,vesselReviewHasLocal,vesselReviewNeedsLocal,vesselReviewSortKey,vesselReviewContributionStats,loadVesselReviewContributionStats,openLatestUnreviewedVesselReview,reviewContributionLine,renderReviewNudgeCard,noteVesselDbVisit,renderVesselDbReviewNudge,readVesselReviewCache,writeVesselReviewCache,vesselApiBases,fetchWithTimeout,requestVesselProjection,fetchVesselReviewProjection,vrevMetric,vrevSectionAvg,vrevFlagLabel,vrevReviewCta,renderVesselReviewProjection,renderVesselReviewLoading,renderRecentVesselReviews,loadRecentVesselReviews,openVesselFromRecentReview,vesselProjectionRatingSummary,renderExperienceVesselRating) ---
function parseLocalReviewDate(value){
    if(!value)return null;
    var d=new Date(value);
    return isNaN(d.getTime())?null:d;
}
function formatLocalReviewDate(value){
    var d=parseLocalReviewDate(value);
    return d?d.toISOString().slice(0,10):String(value||'');
}
function localReviewLocked(review){
    var d=parseLocalReviewDate(review&&review.lock_until);
    return !!(d&&d.getTime()>Date.now());
}
function localReviewStars(value){
    var n=Number(value);
    var full=isFinite(n)?Math.max(0,Math.min(5,Math.round(n))):0;
    var out='';
    for(var i=1;i<=5;i++)out+=i<=full?'★':'☆';
    return out;
}
function localReviewRatingText(value){
    var n=Number(value);
    return isFinite(n)?n.toFixed(1)+'/5':'not rated';
}
function renderOwnVesselReview(entry){
    var review=entry&&entry.local_review;
    if(!review||review===null||review.overall_rating===undefined||review.overall_rating===null)return '';
    var entryImo=normalizeImo(entry&&entry.imo);
    var reviewImo=normalizeImo(review&&review.vessel_imo);
    if(entryImo&&reviewImo&&entryImo!==reviewImo)return '';
    var locked=localReviewLocked(review);
    var meta='<strong>Your rating: '+esc(localReviewRatingText(review.overall_rating))+'</strong>';
    if(review.submitted_at)meta+=' · submitted '+esc(formatLocalReviewDate(review.submitted_at));
    if(locked)meta+=' · locked until '+esc(formatLocalReviewDate(review.lock_until));
    else meta+=' · can be updated';
    meta+=' · <span class="review-trust-chip">verified by Sea Service</span>';
    return '<div class="own-vessel-review '+(locked?'locked':'')+'"><span class="stars">'+localReviewStars(review.overall_rating)+'</span><span class="meta">'+meta+'</span></div>';
}
var vesselReviewHighlightEntryId=null;
var VESSEL_DB_VISITS_KEY='skipi-vessel-db-visits';
function rvText(ru,en){return getUiLang()==='ru'?ru:en;}
function vesselReviewHasLocal(entry){
    var r=entry&&entry.local_review;
    if(!r||r===null||r.overall_rating===undefined||r.overall_rating===null)return false;
    var entryImo=normalizeImo(entry&&entry.imo);
    var reviewImo=normalizeImo(r&&r.vessel_imo);
    return !(entryImo&&reviewImo&&entryImo!==reviewImo);
}
function vesselReviewNeedsLocal(entry){
    return !!(entry&&normalizeImo(entry.imo)&&!vesselReviewHasLocal(entry));
}
function vesselReviewSortKey(entry){
    return String((entry&&entry.sign_off)||(entry&&entry.sign_on)||(entry&&entry.created_at)||'');
}
function vesselReviewContributionStats(entries){
    entries=entries||[];
    var reviewed=entries.filter(vesselReviewHasLocal);
    var needs=entries.filter(vesselReviewNeedsLocal).sort(function(a,b){return vesselReviewSortKey(b).localeCompare(vesselReviewSortKey(a));});
    return {
        reviewed_count:reviewed.length,
        needs_count:needs.length,
        latest_unreviewed:needs[0]||null,
        total_with_imo:entries.filter(function(e){return !!normalizeImo(e&&e.imo);}).length
    };
}
async function loadVesselReviewContributionStats(){
    try{return vesselReviewContributionStats(await invoke('get_work_history')||[]);}
    catch(e){return vesselReviewContributionStats([]);}
}
function openLatestUnreviewedVesselReview(){
    var st=window._vesselReviewStats||{};
    var row=st.latest_unreviewed;
    if(row&&row.id)openReviewFromEntryId(row.id);
    else showView('experience');
}
function reviewContributionLine(stats){
    stats=stats||{};
    if(stats.reviewed_count>0){
        return rvText(
            'Вы уже помогли будущим морякам: подтверждённых отзывов '+stats.reviewed_count+'.',
            'You have helped future crews with '+stats.reviewed_count+' verified vessel review'+(stats.reviewed_count===1?'':'s')+'.'
        );
    }
    return rvText(
        'Первый отзыв особенно ценен: он превращает ваш Sea Service в полезный сигнал для других моряков.',
        'Your first review matters: it turns your Sea Service into a useful signal for other seafarers.'
    );
}
function renderReviewNudgeCard(stats,context){
    stats=stats||{};
    var row=stats.latest_unreviewed;
    if(!row&&stats.reviewed_count<=0)return '';
    var title='', body='';
    if(context==='jobs'){
        title=rvText('Проверьте судно перед откликом','Review vessels before applying');
        body=rvText(
            'Базовые вакансии остаются доступными всем. Чем больше моряки оставляют подтверждённых отзывов, тем полезнее становятся оценки судов рядом с предложениями.',
            'Basic vacancies stay visible for everyone. Verified vessel reviews make the vessel ratings beside job offers more useful.'
        );
    }else if(context==='vessels'){
        title=rvText('База судов становится сильнее от ваших рейсов','Vessel DB gets stronger from your Sea Service');
        body=rvText(
            'Если вы уже работали на судне, оценка сохранится в вашей истории и попадёт в общую анонимную статистику.',
            'If you worked on a vessel, your rating stays in your history and contributes to anonymous aggregate statistics.'
        );
    }else{
        title=rvText('Оцените судно из вашего Sea Service','Rate a vessel from your Sea Service');
        body=rvText(
            'Оценка сохраняется в вашем послужном списке, помогает сравнивать будущие предложения и публикуется анонимно.',
            'The rating stays in your career record, helps compare future offers, and is published anonymously.'
        );
    }
    var h='<div class="review-nudge-card">';
    h+='<div><strong>'+esc(title)+'</strong><p>'+esc(reviewContributionLine(stats))+' '+esc(body)+'</p>';
    if(row){
        h+='<p><span class="review-trust-chip">'+esc(rvText('подтверждается Sea Service','verified by Sea Service'))+'</span> '+esc(row.vessel_name||('IMO '+row.imo))+(row.imo?' · IMO '+esc(row.imo):'')+'</p>';
    }
    h+='</div><div class="review-nudge-actions">';
    if(row)h+='<button class="btn btn-accent btn-sm" onclick="openLatestUnreviewedVesselReview()">'+esc(rvText('Оценить судно','Rate vessel'))+'</button>';
    h+='<button class="btn btn-outline btn-sm" onclick="showView(\'vessels\')">'+esc(rvText('База судов','Vessel DB'))+'</button>';
    h+='</div></div>';
    return h;
}
function noteVesselDbVisit(){
    var n=0;
    try{n=parseInt(localStorage.getItem(VESSEL_DB_VISITS_KEY)||'0',10)||0;}catch(_){}
    n++;
    try{localStorage.setItem(VESSEL_DB_VISITS_KEY,String(n));}catch(_){}
    return n;
}
function renderVesselDbReviewNudge(stats,visitCount){
    if(!stats||!stats.latest_unreviewed)return '';
    if((visitCount||0)<2&&stats.reviewed_count>0)return '';
    return renderReviewNudgeCard(stats,'vessels');
}
function readVesselReviewCache(){
    if(vesselReviewCache)return vesselReviewCache;
    try{vesselReviewCache=JSON.parse(localStorage.getItem(VESSEL_REVIEW_CACHE_KEY)||'{}')||{};}
    catch(e){vesselReviewCache={};}
    return vesselReviewCache;
}
function writeVesselReviewCache(cache){
    vesselReviewCache=cache||{};
    try{localStorage.setItem(VESSEL_REVIEW_CACHE_KEY,JSON.stringify(vesselReviewCache));}catch(e){}
}
function vesselApiBases(){
    var bases=apiBaseCandidates().map(function(base){return base + '/api/vessels/';});
    if(VESSEL_REVIEWS_FALLBACK_API&&bases.indexOf(VESSEL_REVIEWS_FALLBACK_API)===-1)bases.push(VESSEL_REVIEWS_FALLBACK_API);
    return bases;
}
async function fetchWithTimeout(url,options,timeoutMs){
    if(typeof AbortController==='undefined')return fetch(url,options);
    var controller=new AbortController();
    var timer=setTimeout(function(){controller.abort();},timeoutMs||3500);
    var opts=Object.assign({},options||{},{signal:controller.signal});
    try{return await fetch(url,opts);}
    finally{clearTimeout(timer);}
}
async function requestVesselProjection(imo){
    var invokeErr = null;
    // Desktop-first path: use Tauri backend HTTP client. This bypasses
    // WebView fetch/CORS issues that can surface as "TypeError: Load failed".
    try{
        if(typeof invoke==='function'){
            var payload=await invoke('fetch_vessel_projection',{imo:String(imo||'')});
            if(payload&&typeof payload==='object'){
                return {status:'ok',imo:imo,payload:payload,source:'invoke'};
            }
            invokeErr = 'empty response from fetch_vessel_projection';
        }else{
            invokeErr = 'tauri invoke is unavailable';
        }
    }catch(e){
        invokeErr = String(e);
        logError('vessel_projection_invoke',e);
    }

    // Fallback path (kept for safety): direct fetch against known bases.
    var bases=vesselApiBases();
    return new Promise(function(resolve){
        var pending=bases.length;
        var done=false;
        var sawNotFound=false;
        var lastError='';
        function finishFallback(){
            if(done)return;
            if(pending>0)return;
            done=true;
            if(sawNotFound){
                resolve({status:'not_found',imo:imo});
                return;
            }
            var msg = lastError || 'network error';
            if(invokeErr)msg='invoke failed: '+invokeErr+'; fetch failed: '+msg;
            resolve({status:'error',imo:imo,error:msg});
        }
        bases.forEach(function(base){
            fetchWithTimeout(base+encodeURIComponent(imo),{headers:{'Accept':'application/json'}},3500).then(function(resp){
                if(done)return null;
                if(resp.status===404){sawNotFound=true;return null;}
                if(resp.ok){
                    done=true;
                    return resp.json().then(function(payload){resolve({status:'ok',imo:imo,payload:payload});});
                }
                lastError='server '+resp.status;
                return null;
            }).catch(function(e){
                lastError=String(e);
            }).finally(function(){
                pending--;
                finishFallback();
            });
        });
    });
}
async function fetchVesselReviewProjection(imo, force){
    var cache=readVesselReviewCache();
    var cached=cache[imo];
    if(!force&&cached&&cached.fetched_at&&Date.now()-cached.fetched_at<VESSEL_REVIEW_CACHE_TTL_MS){
        return cached;
    }
    try{
        var entry=await requestVesselProjection(imo);
        entry.fetched_at=Date.now();
        cache[imo]=entry;
        writeVesselReviewCache(cache);
        return entry;
    }catch(e){
        if(cached&&cached.payload){
            cached.stale=true;
            return cached;
        }
        return {status:'error',imo:imo,error:String(e),fetched_at:Date.now()};
    }
}
function vrevMetric(label,value){
    if(value===undefined||value===null||value==='')return '';
    var n=Number(value);
    if(!isFinite(n))return '';
    return '<span class="vrev-chip">'+esc(label)+' <strong>'+n.toFixed(1)+'&#9733;</strong></span>';
}
function vrevSectionAvg(epoch,sectionId){
    var rows=(epoch&&epoch.section_breakdown)||[];
    for(var i=0;i<rows.length;i++){
        if(rows[i].id===sectionId)return rows[i].avg;
    }
    return null;
}
function vrevFlagLabel(flag){
    var labels={
        delayed_crew_change:'delayed crew change',
        salary_delays:'salary delays',
        fake_rest_hours_pressure:'fake rest hours pressure',
        no_shore_leave:'no shore leave',
        poor_food:'poor food',
        no_spares:'no spares',
        unsafe_condition:'unsafe condition',
        bullying_harassment:'bullying / harassment',
        excessive_paperwork:'excessive paperwork',
        bad_internet:'bad internet',
        medical_support_denied:'medical support denied',
        vetting_overtime:'vetting overtime',
        inspection_panic_mode:'inspection panic mode',
        painted_for_inspection_only:'painted for inspection',
        shore_leave_cancelled_for_vetting:'shore leave cancelled',
        crew_blamed_for_deficiencies:'crew blamed',
        no_resources_for_vetting_prep:'no resources for prep'
    };
    return labels[flag]||String(flag||'').replace(/_/g,' ');
}
function vrevReviewCta(imo){
    return '<div class="vrev-cta"><a onclick="openReviewFromImo(\''+escAttr(imo)+'\')">Write your review</a></div>';
}
function renderVesselReviewProjection(entry,imo){
    if(!entry||entry.status==='error'){
        return '<div class="vrev-head"><span class="vrev-title">Vessel reviews</span><span class="badge badge-none">Unavailable</span></div>'+vrevReviewCta(imo);
    }
    if(entry.status==='not_found'||!entry.payload){
        return '<div class="vrev-head"><span class="vrev-title">Vessel reviews</span><span class="badge badge-none">No public reviews yet</span></div>'+vrevReviewCta(imo);
    }
    var data=entry.payload||{};
    var reviews=data.reviews||{};
    var byEpoch=reviews.by_epoch||[];
    var publicOverall=Number(data.average_overall);
    if(!byEpoch.length&&isFinite(publicOverall)){
        var publicCount=Number(data.review_count||0);
        var publicLowSample=vesselRatingLowSample(publicCount, data.rating_access&&data.rating_access.low_sample);
        var publicMeta=publicCount?publicCount+' review'+(publicCount===1?'':'s'):'review signal';
        var ph='<div class="vrev-head">';
        ph+='<span class="vrev-title">Vessel reviews</span>';
        ph+='<span class="vrev-rating"><span class="rating-starline '+(publicLowSample?'low-sample':'')+'">'+publicOverall.toFixed(1)+'&#9733;</span> <span class="vrev-muted">&middot; '+esc(publicMeta)+'</span>'+vesselRatingSampleHtml(publicCount,publicLowSample)+'</span>';
        ph+='</div>';
        ph+=vrevReviewCta(imo);
        return ph;
    }
    if(!byEpoch.length){
        return '<div class="vrev-head"><span class="vrev-title">Vessel reviews</span><span class="badge badge-none">No public reviews yet</span></div>'+vrevReviewCta(imo);
    }
    var currentEpochIds={};
    (data.manager_epochs||[]).forEach(function(ep){if(ep&&ep.is_current)currentEpochIds[ep.id]=true;});
    var epoch=byEpoch.find(function(x){return x&&x.manager_epoch_id&&currentEpochIds[x.manager_epoch_id];})||byEpoch[0];
    var indices=epoch.indices||{};
    var n=epoch.n||0;
    var overall=indices.overall;
    var overallText=(overall!==undefined&&overall!==null)?Number(overall).toFixed(1)+'&#9733;':'Rated';
    var metrics='';
    metrics+=vrevMetric('Workload',indices.workload);
    metrics+=vrevMetric('Company',indices.company);
    metrics+=vrevMetric('Life',indices.life_onboard);
    metrics+=vrevMetric('Inspection pressure',vrevSectionAvg(epoch,'vetting_pressure'));
    var flags=(reviews.warning_flag_prevalence||[]).slice(0,3);
    var risks='';
    flags.forEach(function(f){
        if(!f||!f.flag)return;
        risks+='<span>'+esc(vrevFlagLabel(f.flag))+' '+Math.round(Number(f.pct||0)*100)+'%</span>';
    });
    var h='<div class="vrev-head">';
    h+='<span class="vrev-title">Vessel reviews</span>';
    var epochLowSample=vesselRatingLowSample(n,data.rating_access&&data.rating_access.low_sample);
    h+='<span class="vrev-rating"><span class="rating-starline '+(epochLowSample?'low-sample':'')+'">'+overallText+'</span> <span class="vrev-muted">&middot; '+n+' review'+(n===1?'':'s')+'</span>'+vesselRatingSampleHtml(n,epochLowSample)+'</span>';
    h+='</div>';
    if(metrics)h+='<div class="vrev-metrics">'+metrics+'</div>';
    if(risks)h+='<div class="vrev-risk">'+risks+'</div>';
    h+=vrevReviewCta(imo);
    return h;
}
function renderVesselReviewLoading(){
    return '<div class="vrev-head"><span class="vrev-title">Vessel reviews</span><span class="badge badge-none">Checking</span></div>';
}
// Case 504 (owner 04.12.2026): Vessel DB opens on what other seafarers said - the latest rated vessels.
// By default the seafarer sees vessels of HIS type; one tap on a type adds or removes it, «All types»
// shows everything. A type the feed does not name is its own group.
// Case 985 (owner 23.12.2026): every opening starts from ALL the vessel types of the profile (no types there - «All
// types»); what the person switches by hand holds until the list is left, and through a look at a vessel of the list.
// The choice is no longer written to the device; what an earlier version kept there is dropped.
var VDB_RECENT_TYPES_KEY='skipi-vdb-recent-types-v1';
var vdbRecentItems=[], vdbRecentOwnTypes=[], vdbRecentTypes=null; // null = own types; [] = all; list = chosen
var vdbRecentKeep=false; // set by opening a vessel of the list: the way back keeps the filters
// Counselor 04.12.2026: the chosen types are applied by the SERVER before its limit of 25 - a vessel of the
// seafarer's type is found even when 25 vessels of other types were rated later. `vdbRecentTyped` is the
// server's answer for the present choice; until it arrives (or if it fails) the choice is applied to the
// 25 latest vessels of all types, and an empty result says so instead of «no reviews».
var vdbRecentTyped=null;
function vdbRecentKey(){ return vdbRecentChosen().slice().sort().join('|'); }
function vdbRecentTypeToken(v){ return String(v||'').toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_+|_+$/g,''); }
function vdbRecentTokens(){
    var out=[], add=function(v){ var t=vdbRecentTypeToken(v); if(t&&out.indexOf(t)<0)out.push(t); };
    vdbRecentChosen().forEach(function(label){
        add(label);
        if(typeof JOBS_VESSEL_TYPE_FORMS!=='undefined'&&JOBS_VESSEL_TYPE_FORMS&&Array.isArray(JOBS_VESSEL_TYPE_FORMS[label]))JOBS_VESSEL_TYPE_FORMS[label].forEach(add);
    });
    return out.slice(0,40);
}
function vdbRecentTypedReady(){ return !!(vdbRecentTyped&&vdbRecentTyped.key===vdbRecentKey()); }
// `again` (case 839): the answer on the screen came from the kept copy - it is asked anew and painted only if it differs
async function vdbRecentLoadTyped(again){
    var key=vdbRecentKey();
    if(!key||(!again&&vdbRecentTypedReady()))return;
    try{
        var items=await invoke('fetch_recent_vessel_reviews',{limit:25,vesselTypes:vdbRecentTokens()});
        if(vdbRecentKey()!==key)return; // the choice changed while the answer was on its way
        var next={key:key,items:Array.isArray(items)?items:[]}, same=vdbRecentTypedReady()&&JSON.stringify(vdbRecentTyped.items)===JSON.stringify(next.items);
        vdbRecentTyped=next;
        if(!same)vdbRecentPaint();
    }catch(e){ logError('recent_vessel_reviews_typed',e); }
}
// [vdb-recent-kept-839:begin] Case 839 (owner 23.12.2026, canon 4): «a module opens its screen at once». The feed last
// read - the rated vessels, the vessel types of the profile, the answer for those types - is kept on the device; Vessel DB
// paints it the moment it opens and reads the server behind it, repainting only what changed. With no network the kept
// feed stays. It leaves with the account (vdbRecentForget) and is read in advance when the seafarer's bars are drawn.
var VDB_RECENT_KEPT_KEY='skipi-vdb-recent-kept-v1', VDB_RECENT_WARM_EVERY=600000, vdbRecentWarmBusy=false;
function vdbRecentForget(){ try{ localStorage.removeItem(VDB_RECENT_KEPT_KEY); localStorage.removeItem('skipi-vdb-own-kept-v1'); }catch(e){} }
function vdbRecentKept(){
    try{ var r=JSON.parse(localStorage.getItem(VDB_RECENT_KEPT_KEY)||'null'); return r&&Array.isArray(r.items)&&Array.isArray(r.own)?r:null; }catch(e){ return null; }
}
function vdbRecentKeepFeed(own,items,typed){
    try{ localStorage.setItem(VDB_RECENT_KEPT_KEY,JSON.stringify({at:Date.now(),own:own,items:items,typed:typed&&Array.isArray(typed.items)?typed:null})); }catch(e){}
}
function vdbRecentOwnTypesOf(sp){
    var own=[]; String((sp&&sp.preferred_vessel_types)||'').split(',').forEach(function(v){ var t=vdbRecentTypeLabel(v); if(t&&own.indexOf(t)<0)own.push(t); });
    return own;
}
// what the screen shows by default, as one string: the same string means there is nothing to repaint
function vdbRecentFace(){ return JSON.stringify([vdbRecentOwnTypes,vdbRecentItems]); }
async function vdbRecentWarm(){
    var kept=vdbRecentKept();
    if(vdbRecentWarmBusy||(kept&&Date.now()-kept.at<VDB_RECENT_WARM_EVERY))return;
    if(typeof document!=='undefined'&&document.getElementById&&document.getElementById('vdb-recent-reviews'))return;   // the screen is open: it reads for itself
    vdbRecentWarmBusy=true;
    try{
        var own=[]; try{ own=vdbRecentOwnTypesOf(await invoke('get_seafarer_personal')); }catch(e){}
        var items=await invoke('fetch_recent_vessel_reviews',{limit:25})||[], typed=null;
        if(own.length){
            var was=[vdbRecentOwnTypes,vdbRecentTypes]; vdbRecentOwnTypes=own; vdbRecentTypes=null;
            var key=vdbRecentKey(), tokens=vdbRecentTokens(); vdbRecentOwnTypes=was[0]; vdbRecentTypes=was[1];
            try{ var got=await invoke('fetch_recent_vessel_reviews',{limit:25,vesselTypes:tokens}); typed={key:key,items:Array.isArray(got)?got:[]}; }catch(e){}
        }
        vdbRecentKeepFeed(own,items,typed);
        if(typeof vdbxAskDrawings==='function')vdbxAskDrawings(((typed&&typed.items.length?typed.items:items)||[]).slice(0,6).map(function(x){ return normalizeImo(x.imo); }));
    }catch(e){}
    vdbRecentWarmBusy=false;
}
// [vdb-recent-kept-839:end]
function vdbRecentTypeLabel(v){
    var raw=String(v||'').trim();
    if(!raw)return '';
    return typeof jobsVesselTypeLabel==='function'?jobsVesselTypeLabel(raw):vdbLabel(raw);
}
function vdbRecentTypeName(label){ return /^[a-z0-9_]+$/.test(label)?vdbLabel(label):label; }
function vdbRecentChosen(){
    if(Array.isArray(vdbRecentTypes))return vdbRecentTypes;
    return vdbRecentOwnTypes;
}
function vdbRecentFiltered(items){
    var chosen=vdbRecentChosen(), named=typeof vdbxQueryText==='function'?vdbxQueryText():'';
    var byName=function(list){ return named?list.filter(function(x){ return String((x&&x.name_current)||'').toLowerCase().indexOf(named)>=0; }):list; };
    if(!chosen.length)return byName(items);
    return byName((vdbRecentTypedReady()?vdbRecentTyped.items:items).filter(function(x){ return chosen.indexOf(vdbRecentTypeLabel(x&&x.vessel_type))>=0; }));
}
function vdbRecentToggle(label){
    var chosen=vdbRecentChosen().slice(), at=chosen.indexOf(label);
    if(at>=0)chosen.splice(at,1); else chosen.push(label);
    vdbRecentTypes=chosen; vdbRecentPaint(); vdbRecentLoadTyped();
}
function vdbRecentAll(){ vdbRecentTypes=[]; vdbRecentPaint(); }
function vdbRecentPaint(){
    var host=document.getElementById('vdb-recent-reviews');
    if(host)host.innerHTML=renderRecentVesselReviews(vdbRecentItems);
    if(typeof vdbxStagePaint==='function')vdbxStagePaint(true);
}
function vdbRecentChipsHtml(items){
    var ru=typeof getUiLang==='function'&&getUiLang()==='ru', seen={}, types=[];
    vdbRecentOwnTypes.concat(vdbRecentChosen()).forEach(function(t){ if(t&&!seen[t]){ seen[t]=1; types.push(t); } });
    items.forEach(function(x){ var t=vdbRecentTypeLabel(x&&x.vessel_type); if(t&&!seen[t]){ seen[t]=1; types.push(t); } });
    if(types.length<2&&!vdbRecentOwnTypes.length)return '';
    var chosen=vdbRecentChosen();
    var chip=function(on,label,call,qa){ return '<button type="button" data-qa="'+qa+'" aria-pressed="'+(on?'true':'false')+'" onclick="'+call+'" style="font:inherit;font-size:12px;padding:4px 10px;border-radius:999px;cursor:pointer;border:1px solid var(--border);background:'+(on?'var(--accent)':'var(--surface)')+';color:'+(on?'#fff':'var(--text)')+';">'+esc(label)+'</button>'; };
    var h='<div data-qa="vdb-recent-types" style="display:flex;flex-wrap:wrap;gap:6px;margin:0 0 10px;">';
    h+=chip(!chosen.length,ru?'Все типы':'All types','vdbRecentAll()','vdb-recent-type-all');
    types.forEach(function(t){ h+=chip(chosen.indexOf(t)>=0,vdbRecentTypeName(t)+(vdbRecentOwnTypes.indexOf(t)>=0?(ru?' · мой тип':' · my type'):''),'vdbRecentToggle(\''+escAttr(t)+'\')','vdb-recent-type'); });
    return h+'</div>';
}
// Case 504, step 2 (owner 04.12.2026: details are open to everyone; «лучшее и худшее»). The server sends the
// average of each review section. Most reviews give one figure for everything, so a line appears only where
// the sections really differ: the best and the weakest one. «Inspection pressure» is left out - a high mark
// there does not read as good or bad at a glance.
var VDB_RECENT_SECTIONS={general_living_conditions:['Living conditions','Быт'],food_galley:['Food','Питание'],internet_communication:['Internet','Интернет'],
    technical_condition:['Technical condition','Техсостояние'],spares_stores_tools:['Spares and stores','Снабжение'],workload:['Workload','Нагрузка'],
    hours_rest_fatigue:['Rest hours','Часы отдыха'],paperwork_bureaucracy:['Paperwork','Бумажная работа'],salary_benefits:['Salary','Зарплата'],
    crew_change_travel:['Crew change','Смена экипажа'],shore_leave_welfare:['Shore leave','Сход на берег'],medical_welfare_support:['Medical support','Медицина'],
    company_attitude:['Company','Компания'],safety_culture:['Safety','Безопасность'],leadership_crew_atmosphere:['Leadership and crew','Командование и экипаж']};
var VDB_RECENT_SPREAD=0.5;
function vdbRecentBestWorst(sections){
    var rows=[];
    Object.keys(sections||{}).forEach(function(k){ var v=Number(sections[k]); if(VDB_RECENT_SECTIONS[k]&&isFinite(v)&&v>=1&&v<=5)rows.push([k,v]); });
    if(rows.length<2)return null;
    rows.sort(function(a,b){ return b[1]-a[1]||(a[0]<b[0]?-1:1); });
    var best=rows[0], worst=rows[rows.length-1];
    return best[1]-worst[1]>=VDB_RECENT_SPREAD?{best:best,worst:worst}:null;
}
// Counselor 04.12.2026: a section average says how many reviews stand behind it - the section's own sample
// (`section_counts`), never the vessel's overall counter, which also counts old one-figure reviews. No valid
// count from the server - no count shown.
function vdbRecentBestWorstHtml(sections,counts){
    var bw=vdbRecentBestWorst(sections);
    if(!bw)return '';
    var ru=typeof getUiLang==='function'&&getUiLang()==='ru', name=function(k){ return VDB_RECENT_SECTIONS[k][ru?1:0]; };
    var part=function(row){
        var n=counts&&typeof counts[row[0]]==='number'?counts[row[0]]:NaN;
        var size=isFinite(n)&&n>=1&&Math.floor(n)===n?(ru?' (отзывов: '+n+')':' ('+n+' review'+(n===1?'':'s')+')'):'';
        return name(row[0])+' '+row[1].toFixed(1)+size;
    };
    return '<div class="vdb-row-meta" data-qa="vdb-recent-details">'+esc((ru?'Лучшее: ':'Best: ')+part(bw.best)+' · '+(ru?'Слабое: ':'Weakest: ')+part(bw.worst))+'</div>';
}
function renderRecentVesselReviews(items){
    items=items||[];
    var ru=typeof getUiLang==='function'&&getUiLang()==='ru';
    var h='<div class="vdb-section"><h3>Latest vessel reviews</h3>';
    if(!items.length){
        h+='<div class="vdb-row"><div class="vdb-row-title">No public vessel reviews yet.</div><div class="vdb-row-meta">Reviewed vessels will appear here after seafarers submit approved reviews.</div></div>';
        h+='</div>';
        return h;
    }
    h+=vdbRecentChipsHtml(items);
    var shown=vdbRecentFiltered(items);
    if(!shown.length){
        // said as a fact only on the server's answer for these types; otherwise only the 25 latest were looked at
        var sure=vdbRecentTypedReady();
        h+='<div class="vdb-row" data-qa="vdb-recent-none"'+(sure?'':' data-window="1"')+'><div class="vdb-row-title">'+esc(sure?(ru?'По выбранным типам судов оценок пока нет.':'No reviews for the vessel types you chose yet.'):(ru?'Среди 25 последних оценённых судов нет судов выбранных типов.':'None of the 25 latest rated vessels is of the types you chose.'))+'</div>'
          +'<div class="vdb-row-meta">'+esc((ru?'Оценок по другим типам: ':'Reviews for other types: ')+items.length)+' · <a href="#" onclick="vdbRecentAll();return false;">'+esc(ru?'Показать все':'Show all')+'</a></div></div></div>';
        return h;
    }
    h+='<div class="vdb-list">';
    var oneType=vdbRecentChosen().length===1;
    shown.forEach(function(item){
        var imo=normalizeImo(item.imo);
        if(!imo)return;
        var name=item.name_current||('IMO '+imo);
        var meta=[];
        // Case 973 (owner 23.12.2026): a row does not repeat what every row says — the type is left out when
        // one type is chosen, and «small sample» stays on the vessel's card (the row gives the number of reviews).
        if(item.vessel_type&&!oneType)meta.push(vdbRecentTypeName(vdbRecentTypeLabel(item.vessel_type)));
        if(item.flag_current)meta.push(item.flag_current);
        if(item.latest_review_at)meta.push('latest '+vdbDate(item.latest_review_at));
        meta.push((item.review_count||0)+' review'+(Number(item.review_count)===1?'':'s'));
        var rating='', stars='';
        if(item.average_overall!==undefined&&item.average_overall!==null){
            var n=Number(item.average_overall);
            // Issue 6 (agents-cases, owner 08.12.2026): the vessel's rating is drawn as stars from its first
            // review, as the Port DB feed does; the number of reviews stays in the line below.
            if(isFinite(n)&&n>0){
                // Case 986 (owner 23.12.2026): vessels are rated out of 5, as the ports are - the average as it is kept, no longer doubled
                var five=(Math.round(Math.min(5,n)*100)/100).toFixed(2).replace(/0$/,''); if(ru)five=five.replace('.',',');
                stars='<span data-qa="vdb-recent-stars" title="'+escAttr(five+' / 5')+'" style="font-weight:600;white-space:nowrap;"><span style="color:var(--yellow);">★</span> '+esc(five)+'</span>';
            }
        }else if(item.signals_available){
            rating=' · rating locked';
        }
        h+='<div class="vdb-row" data-qa="vdb-recent-row" role="button" tabindex="0" style="cursor:pointer;" onclick="openVesselFromRecentReview(\''+escAttr(imo)+'\')" onkeydown="if(event.key===\'Enter\')openVesselFromRecentReview(\''+escAttr(imo)+'\')">';
        h+='<div class="vdb-row-title" style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;"><span style="min-width:0;">'+esc(name)+' <span style="color:var(--text2);font-weight:500;">IMO '+esc(imo)+'</span></span>'+stars+'</div>';
        h+='<div class="vdb-row-meta">'+esc(meta.join(' · '))+rating+'</div>';
        h+=vdbRecentBestWorstHtml(item.sections,item.section_counts);
        h+='</div>';
    });
    h+='</div></div>';
    return h;
}
async function loadRecentVesselReviews(){
    var host=document.getElementById('vdb-recent-reviews');
    if(!host)return;
    // the vessel types of his profile - every one of them, not only the first (case 985: each opening starts from them)
    vdbRecentOwnTypes=[]; vdbRecentTyped=null;
    if(vdbRecentKeep)vdbRecentKeep=false; else vdbRecentTypes=null;
    try{ localStorage.removeItem(VDB_RECENT_TYPES_KEY); }catch(e){}
    // case 839: the kept feed is on the screen before anything is asked
    var kept=vdbRecentKept(), face='';
    if(typeof vdbx!=='undefined')vdbx.q='';
    if(kept){
        vdbRecentOwnTypes=kept.own; vdbRecentItems=kept.items;
        if(kept.typed&&kept.typed.key===vdbRecentKey())vdbRecentTyped=kept.typed;
        face=vdbRecentFace();
        if(typeof vdbx!=='undefined')vdbx.loading=false;
        vdbRecentPaint();
    }else{
        host.innerHTML='<div class="vdb-section"><h3>Latest vessel reviews</h3><div class="vdb-row"><div class="vdb-row-title">Loading latest reviewed vessels...</div></div></div>';
        if(typeof vdbx!=='undefined'){ vdbx.loading=true; vdbxStagePaint(); }
    }
    var staged=function(){ if(typeof vdbx!=='undefined'){ vdbx.loading=false; vdbxStagePaint(); } };
    var own=kept?kept.own:[];
    try{ own=vdbRecentOwnTypesOf(await invoke('get_seafarer_personal')); }catch(e){}
    try{
        var items=await invoke('fetch_recent_vessel_reviews',{limit:25});
        if(host!==document.getElementById('vdb-recent-reviews'))return;   // the screen was left while the answer was on its way
        if(kept&&JSON.stringify(own)!==JSON.stringify(vdbRecentOwnTypes))vdbRecentTyped=null;   // the profile names other types now
        vdbRecentOwnTypes=own; vdbRecentItems=items||[];
        if(!kept||vdbRecentFace()!==face){ host.innerHTML=renderRecentVesselReviews(vdbRecentItems); staged(); }
        await vdbRecentLoadTyped(!!kept);
        if(vdbRecentTypes===null)vdbRecentKeepFeed(vdbRecentOwnTypes,vdbRecentItems,vdbRecentTypedReady()?vdbRecentTyped:null);
        return;
    }catch(e){
        logError('recent_vessel_reviews_invoke',e);
    }
    if(kept)return;   // nothing could be read: the kept feed stays on the screen
    try{
        var r=await apiFetch('/api/vessels/recent-reviews?limit=25',{},8000);
        if(!r.ok)throw new Error('server '+r.status);
        var data=await r.json();
        vdbRecentItems=data.items||[];
        host.innerHTML=renderRecentVesselReviews(vdbRecentItems);
        staged();
    }catch(e){
        logError('recent_vessel_reviews',e);
        staged();
        host.innerHTML='<div class="vdb-section"><h3>Latest vessel reviews</h3><div class="vdb-row"><div class="vdb-row-title">Latest reviews unavailable.</div><div class="vdb-row-meta">'+esc(String(e))+'</div></div></div>';
    }
}
function openVesselFromRecentReview(imo){
    var norm=normalizeImo(imo);
    if(!norm)return;
    vdbRecentKeep=true;
    vesselDbPendingImo=norm;
    vesselDbJobContext=null;
    // on the phone the same row opens the vessel through the phone lookup
    if(document.getElementById('mobile-vdb-imo')&&typeof mobileLookupSpecificVessel==='function'){ mobileLookupSpecificVessel(norm); return; }
    var input=document.getElementById('vdb-imo-input');
    if(input){
        input.value=norm;
        lookupVesselByImo(false);
    }else{
        showVesselDatabase();
    }
}
function vesselProjectionRatingSummary(data){
    data=data||{};
    var n=Number(data.average_overall);
    if(isFinite(n)){
        return {value:n,count:data.review_count||0,source:'public',low_sample:vesselRatingLowSample(data.review_count,data.rating_access&&data.rating_access.low_sample)};
    }
    var reviews=data.reviews||{};
    var byEpoch=reviews.by_epoch||[];
    if(byEpoch.length){
        var currentEpochIds={};
        (data.manager_epochs||[]).forEach(function(ep){if(ep&&ep.is_current)currentEpochIds[ep.id]=true;});
        var epoch=byEpoch.find(function(x){return x&&x.manager_epoch_id&&currentEpochIds[x.manager_epoch_id];})||byEpoch[0];
        var overall=epoch&&epoch.indices?Number(epoch.indices.overall):NaN;
        if(isFinite(overall)){
            return {value:overall,count:epoch.n||0,source:'review_projection',low_sample:vesselRatingLowSample(epoch.n,data.rating_access&&data.rating_access.low_sample)};
        }
    }
    return null;
}
function renderExperienceVesselRating(entry,imo,entryId,vesselName){
    entryId=entryId||'';
    vesselName=vesselName||'';
    if(!entry){
        return '<button type="button" class="exp-vessel-rating-link empty" onclick="openVesselFromExperience(\''+escAttr(entryId)+'\',\''+escAttr(imo)+'\',\''+escAttr(vesselName)+'\')" title="Open vessel database">'
            + '<span class="stars">☆☆☆☆☆</span><span class="meta">Checking vessel rating...</span></button>';
    }
    var data=entry.payload||{};
    var rating=(entry.status==='ok'&&data)?vesselProjectionRatingSummary(data):null;
    var cls=rating?'exp-vessel-rating-link':'exp-vessel-rating-link empty';
    if(rating&&rating.low_sample)cls+=' low-sample';
    var label=data.name_current||vesselName||'';
    var meta='';
    if(rating){
        meta=rating.value.toFixed(1)+'/5'+(rating.count?' · '+rating.count+' reviews':'')+vesselRatingSampleText(rating.count,rating.low_sample)+' · open vessel database';
        return '<button type="button" class="'+cls+'" onclick="openVesselFromExperience(\''+escAttr(entryId)+'\',\''+escAttr(imo)+'\',\''+escAttr(label)+'\')" title="Open vessel database">'
            + '<span class="stars">'+vdbStarLine(rating.value)+'</span><span class="meta">'+esc(meta)+'</span></button>';
    }
    if(entry.status==='not_found'){
        meta='No vessel rating yet · open vessel database';
    }else if(entry.status==='error'){
        meta='Vessel database unavailable · open cached/lookup view';
    }else{
        var access=data.rating_access||{};
        meta=access.signals_available?'Rating signals exist · open vessel database':'No vessel rating yet · open vessel database';
    }
    return '<button type="button" class="'+cls+'" onclick="openVesselFromExperience(\''+escAttr(entryId)+'\',\''+escAttr(imo)+'\',\''+escAttr(label)+'\')" title="Open vessel database">'
        + '<span class="stars">☆☆☆☆☆</span><span class="meta">'+esc(meta)+'</span></button>';
}

// --- extracted from seafarer dist/index.html:11608-11628 (groupVesselsFromWorkHistory) ---
function groupVesselsFromWorkHistory(entries){
    var map={};
    (entries||[]).forEach(function(e){
        var imo=normalizeImo(e.imo);
        if(!imo)return;
        if(!map[imo]){
            map[imo]={imo:imo,name:e.vessel_name||'',type:e.vessel_type||'',flag:e.flag||'',company:e.company||'',contracts:0,last:''};
        }
        var row=map[imo];
        row.contracts++;
        var marker=String(e.sign_off||e.sign_on||e.created_at||'');
        if(marker>=String(row.last||'')){
            row.last=marker;
            row.name=e.vessel_name||row.name;
            row.type=e.vessel_type||row.type;
            row.flag=e.flag||row.flag;
            row.company=e.company||row.company;
        }
    });
    return Object.keys(map).map(function(k){return map[k];}).sort(function(a,b){return String(b.last||'').localeCompare(String(a.last||''));});
}

// --- extracted from seafarer dist/index.html:11630-11639 (hydrateVesselDatabaseReviews) ---
async function hydrateVesselDatabaseReviews(vessels){
    (vessels||[]).forEach(function(v){
        var host=document.getElementById('vdb-vrev-'+v.imo);
        if(host)host.innerHTML=renderVesselReviewLoading();
        fetchVesselReviewProjection(v.imo,false).then(function(entry){
            var el=document.getElementById('vdb-vrev-'+v.imo);
            if(el)el.innerHTML=renderVesselReviewProjection(entry,v.imo);
        }).catch(function(e){logError('vessel_db_reviews:'+v.imo,e);});
    });
}

// --- extracted from seafarer dist/index.html:11641-11804 (vdbText,vdbNumber,vdbDate,vdbLabel,vdbKv,vdbScore,vdbStarLine,vesselRatingLowSample,vesselRatingSampleHtml,vesselRatingSampleText,renderVesselDbStars,vdbFactValue,renderVesselDbRatings,renderVesselDbManagers,renderVesselDbBiography,renderVesselDbSummary) ---
function vdbText(v){
    if(v===null||v===undefined||v==='')return '—';
    return String(v);
}
function vdbNumber(v){
    var n=Number(v);
    if(!isFinite(n))return vdbText(v);
    return n.toLocaleString();
}
function vdbDate(v){
    if(!v)return '—';
    return String(v).slice(0,10);
}
function vdbLabel(v){
    return String(v||'').replace(/_/g,' ').replace(/\b\w/g,function(c){return c.toUpperCase();});
}
function vdbKv(label,value){
    return '<div><span>'+esc(label)+'</span><strong>'+esc(vdbText(value))+'</strong></div>';
}
function vdbScore(label,value,suffix){
    if(value===null||value===undefined||value==='')return '';
    return '<div class="vdb-score"><span>'+esc(label)+'</span><strong>'+esc(vdbText(value))+(suffix||'')+'</strong></div>';
}
function vdbStarLine(value){
    var n=Number(value);
    var full=isFinite(n)?Math.max(0,Math.min(5,Math.round(n))):0;
    var out='';
    for(var i=1;i<=5;i++)out+=i<=full?'★':'☆';
    return out;
}
function vesselRatingLowSample(count, explicit){
    if(explicit===true)return true;
    var n=Number(count||0);
    return isFinite(n)&&n>0&&n<3;
}
function vesselRatingSampleHtml(count, explicit){
    return vesselRatingLowSample(count, explicit)?' <span class="rating-sample-note">small sample</span>':'';
}
function vesselRatingSampleText(count, explicit){
    return vesselRatingLowSample(count, explicit)?' · small sample':'';
}
function renderVesselDbStars(data){
    var access=data.rating_access||{};
    var n=Number(data.average_overall);
    if(isFinite(n)){
        var low=vesselRatingLowSample(data.review_count,access.low_sample);
        return '<div class="vdb-stars '+(low?'low-sample':'')+'"><div class="vdb-starline">'+vdbStarLine(n)+'</div><div class="vdb-star-meta">'+n.toFixed(1)+'/5'+(data.review_count?' · '+esc(data.review_count)+' review'+(Number(data.review_count)===1?'':'s'):'')+vesselRatingSampleHtml(data.review_count,low)+'</div></div>';
    }
    if(access.signals_available){
        return '<div class="vdb-stars locked"><div class="vdb-starline">☆☆☆☆☆</div><div class="vdb-star-meta">Rating signals exist · detailed view improves as verified seafarers contribute reviews</div></div>';
    }
    return '<div class="vdb-stars empty"><div class="vdb-starline">☆☆☆☆☆</div><div class="vdb-star-meta">No public rating yet · your Sea Service review can start it</div></div>';
}
function vdbFactValue(value){
    if(value===null||value===undefined||value==='')return '';
    if(typeof value!=='object')return String(value);
    var parts=[];
    Object.keys(value).forEach(function(k){
        var v=value[k];
        parts.push(vdbLabel(k)+': '+(typeof v==='object'?JSON.stringify(v):String(v)));
    });
    return parts.join(', ');
}
function renderVesselDbRatings(data){
    var h='<div class="vdb-section"><h3>Ratings and scores</h3>';
    h+=renderVesselDbStars(data);
    var scores='';
    scores+=vdbScore('Technical index',data.skipi_technical_index,'/100');
    scores+=vdbScore('Comfort score',data.skipi_comfort_score,'/100');
    scores+=vdbScore('Commercial reliability',data.skipi_commercial_reliability,'/100');
    scores+=vdbScore('Safety culture',data.skipi_safety_culture,'/100');
    scores+=vdbScore('Operational risk',data.skipi_operational_risk,'');
    scores+=vdbScore('Confidence',data.skipi_score_confidence,'');
    if(scores){
        h+='<div class="vdb-score-grid">'+scores+'</div>';
        if(data.review_count)h+='<div class="vdb-row-meta" style="margin-top:8px;">'+esc(data.review_count)+' approved review signals included'+vesselRatingSampleText(data.review_count,data.rating_access&&data.rating_access.low_sample)+'.</div>';
    }else{
        var access=data.rating_access||{};
        var text=access.signals_available?'Rating signals exist, but this client does not have rating access yet.':'No public rating signals are available for this IMO yet.';
        h+='<div class="vdb-row"><div class="vdb-row-title">'+esc(text)+'</div><div class="vdb-row-meta">Basic vessel data, manager history, facts and events stay visible.</div></div>';
    }
    h+='</div>';
    return h;
}
function renderVesselDbManagers(data){
    var rows=data.manager_epochs||[];
    var h='<div class="vdb-section"><h3>Management history</h3><div class="vdb-list">';
    if(rows.length){
        rows.forEach(function(ep){
            var dates=(ep.valid_from?vdbDate(ep.valid_from):'unknown')+' - '+(ep.valid_to?vdbDate(ep.valid_to):'current');
            h+='<div class="vdb-row"><div class="vdb-row-title">'+esc(vdbText(ep.manager_name))+'</div>';
            h+='<div class="vdb-row-meta">'+esc(vdbLabel(ep.manager_role))+' &middot; '+esc(dates);
            if(ep.confidence!==null&&ep.confidence!==undefined)h+=' &middot; confidence '+esc(ep.confidence);
            h+='</div></div>';
        });
    }else{
        var fallback=[];
        if(data.current_technical_manager_name)fallback.push(['Technical manager',data.current_technical_manager_name,data.current_technical_manager_country]);
        if(data.current_commercial_manager_name)fallback.push(['Commercial manager',data.current_commercial_manager_name,data.current_commercial_manager_country]);
        if(data.current_owner_name)fallback.push(['Owner',data.current_owner_name,data.current_owner_country]);
        if(fallback.length){
            fallback.forEach(function(r){h+='<div class="vdb-row"><div class="vdb-row-title">'+esc(r[1])+'</div><div class="vdb-row-meta">'+esc(r[0])+(r[2]?' &middot; '+esc(r[2]):'')+'</div></div>';});
        }else{
            h+='<div class="vdb-row"><div class="vdb-row-title">No management history recorded yet.</div></div>';
        }
    }
    h+='</div></div>';
    return h;
}
// ---- Case 966 (owner 22.12.2026): links to publications about this ship ---------------------------------------------
// «Все новости про конкретные суда, идентифицированные по ИМО, нужно собирать ссылки и накапливать в базе данных судов.»
// The card carries `news`: what the editors gathered by IMO - a headline, the source, the day of the event and of the
// publication, the address of the page. The block stands first in «History». Only an http(s) address opens, and only
// through the one door for outside pages (openExternalUrlSafe). The name the ship carried then is shown when it is not
// the name of the card.
function vdbNewsAddress(v){ var url=String(v||''); return /^https?:\/\/[^\s<>"'`]+$/i.test(url)?url:''; }
function vdbNewsOpen(url){
    url=vdbNewsAddress(url);
    if(url&&typeof openExternalUrlSafe==='function')openExternalUrlSafe(url);
}
function vdbNewsDay(v){
    var m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v||'')), months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    return m&&months[Number(m[2])-1]?Number(m[3])+' '+months[Number(m[2])-1]+' '+m[1]:'';
}
function renderVesselDbNews(data){
    var rows='', ship=String(data.name_current||'').trim().toLowerCase();
    (Array.isArray(data.news)?data.news:[]).forEach(function(n){
        var url=n?vdbNewsAddress(n.url):'';
        if(!url)return;
        var host=url.replace(/^https?:\/\/(www\.)?/i,'').split('/')[0], source=String(n.source||host);
        var day=vdbNewsDay(n.event_date), out=vdbNewsDay(n.published_at), name=String(n.vessel_name||'').trim();
        var meta=[day||out,source,day&&out&&out!==day?rvText('опубликовано ','published ')+out:'',name&&name.toLowerCase()!==ship?rvText('тогда ','then ')+name:''].filter(Boolean);
        var run='vdbNewsOpen(\''+escAttr(jsString(url))+'\')';
        rows+='<div class="vdb-row vdb-row-link" data-qa="vdb-news-row" role="link" tabindex="0" onclick="'+run+'" onkeydown="if(event.key===\'Enter\'){'+run+'}">'
            +'<div class="vdb-row-title">'+esc(n.title||source)+' <span aria-hidden="true">↗</span></div><div class="vdb-row-meta">'+esc(meta.join(' · '))+'</div></div>';
    });
    if(!rows)return '';
    return '<div class="vdb-section" data-qa="vdb-news"><h3>'+esc(rvText('В новостях','In the news'))+'</h3><div class="vdb-list">'+rows+'</div></div>';
}
function renderVesselDbBiography(data){
    var facts=data.facts||[];
    var events=data.events||[];
    var sanctions=data.sanctions||[];
    var h=renderVesselDbNews(data)+'<div class="vdb-section"><h3>Biography facts</h3><div class="vdb-list">';
    if(!facts.length&&!events.length&&!sanctions.length){
        h+='<div class="vdb-row"><div class="vdb-row-title">No public facts or events recorded yet.</div></div>';
    }
    sanctions.forEach(function(s){
        h+='<div class="vdb-row"><div class="vdb-row-title">'+esc(vdbLabel(s.list_name))+' sanction: '+esc(vdbLabel(s.status))+'</div>';
        h+='<div class="vdb-row-meta">'+esc(vdbDate(s.designation_date))+(s.removal_date?' to '+esc(vdbDate(s.removal_date)):'')+(s.reason?' &middot; '+esc(s.reason):'')+'</div></div>';
    });
    events.forEach(function(ev){
        h+='<div class="vdb-row"><div class="vdb-row-title">'+esc(ev.title||vdbLabel(ev.event_type))+'</div>';
        h+='<div class="vdb-row-meta">'+esc(vdbDate(ev.occurred_at))+' &middot; '+esc(vdbLabel(ev.event_type))+(ev.severity?' &middot; '+esc(vdbLabel(ev.severity)):'')+'</div>';
        if(ev.summary)h+='<div style="margin-top:4px;">'+esc(ev.summary)+'</div>';
        h+='</div>';
    });
    facts.forEach(function(f){
        var value=vdbFactValue(f.value);
        h+='<div class="vdb-row"><div class="vdb-row-title">'+esc(vdbLabel(f.fact_type))+(value?': '+esc(value):'')+'</div>';
        h+='<div class="vdb-row-meta">'+(f.observed_at?'Observed '+esc(vdbDate(f.observed_at)):'Claim')+(f.confidence!==null&&f.confidence!==undefined?' &middot; confidence '+esc(f.confidence):'')+'</div></div>';
    });
    h+='</div></div>';
    return h;
}
// ---- Case 733-30 «Сводка сверху» (owner 16.12.2026) ---------------------------------------------------------------
// The card of a vessel: a short head (name, IMO, rating), three tiles with what matters to the profile, two buttons and
// the one tab rail of Skipi (733-33, skipiRailHtml of the page). The set of tabs depends on the profile (the table of
// the mock-up):
//   seafarer   — Crew reviews · Overview · My sea service · Management · History
//   crewing    — Overview · My vacancies · Crew reviews · Management · History
//   chartering — the account's set of the ship (Particulars · Fitted · Commerce, charteringShipTabs) · Positions ·
//                Risks and history · Management · Crew reviews
// «My vacancies» (the account's own requirement profiles for this vessel) and «Positions» (the open positions of this
// ship, the account's and the market's) are read by the home: crewVesselProfiles / charteringShipPositions answer null
// while reading, false when it could not be read, otherwise rows {id,title,meta}.
var vdbCard={data:null,tab:null,entries:null,entriesBusy:false};
function vdbProfile(){ return typeof portDbProfile==='function'?portDbProfile():(typeof charteringVesselRole==='function'&&charteringVesselRole()?'chartering':'seafarer'); }
function vdbCardTabs(){
    var kind=vdbProfile();
    // case 825: «Судно и компания» · «Что говорят» · «Данные» of the mock-up; the tabs of the profiles keep their places
    var L={reviews:rvText('Судно и компания','Vessel and company'),crew:rvText('Что говорят','What crews say'),overview:rvText('Данные','Data'),mine:rvText('Мой стаж','My sea service'),
        management:rvText('Управление','Management'),history:rvText('История','History'),risks:rvText('Риски и история','Risks and history'),
        vacancies:rvText('Мои вакансии','My vacancies'),positions:rvText('Позиции','Positions')};
    function own(keys){ return keys.map(function(k){ return [k,L[k]]; }); }
    if(kind==='crewing')return own(['overview','vacancies','reviews','crew','management','history']);
    if(kind==='chartering'){
        var host=typeof charteringShipTabs==='function'?charteringShipTabs():[];
        return host.concat(own(['positions']),[['history',L.risks]],own(['management','reviews','crew']));
    }
    return own(['reviews','crew','overview','mine','management','history']);
}
function vdbCurrentEpoch(data){
    var by=(data.reviews&&data.reviews.by_epoch)||[], current={};
    (data.manager_epochs||[]).forEach(function(ep){ if(ep&&ep.is_current)current[ep.id]=true; });
    for(var i=0;i<by.length;i++){ if(by[i]&&by[i].manager_epoch_id&&current[by[i].manager_epoch_id])return by[i]; }
    return by[0]||null;
}
// the sections of the reviews under the current manager, best first: [[id, average], …]
function vdbSectionRows(data){
    var epoch=vdbCurrentEpoch(data), rows=[];
    ((epoch&&epoch.section_breakdown)||[]).forEach(function(r){
        var v=Number(r&&r.avg);
        if(r&&VDB_RECENT_SECTIONS[r.id]&&isFinite(v)&&v>=1&&v<=5)rows.push([r.id,v]);
    });
    rows.sort(function(a,b){ return b[1]-a[1]||(a[0]<b[0]?-1:1); });
    return rows;
}
function vdbSectionName(id){ return VDB_RECENT_SECTIONS[id][getUiLang()==='ru'?1:0]; }
function vdbTile(label,value,sub){
    return '<div class="vdb-tile"><span class="vdb-tile-label">'+esc(label)+'</span><span class="vdb-tile-value">'+esc(value)+'</span><span class="vdb-tile-sub">'+esc(sub||'')+'</span></div>';
}
function vdbCardTiles(data){
    var kind=vdbProfile(), h='', rows=vdbSectionRows(data), n=Number(data.average_overall), count=Number(data.review_count||0);
    var rated=isFinite(n)&&data.average_overall!==null&&data.average_overall!==undefined&&data.average_overall!=='';
    var reviewsText=count?rvText('отзывов: '+count,count+' review'+(count===1?'':'s')):rvText('по отзывам','by reviews');
    function section(id,label){
        for(var i=0;i<rows.length;i++){ if(rows[i][0]===id)return vdbTile(label,rows[i][1].toFixed(1),rvText('по отзывам','by reviews')); }
        return '';
    }
    if(kind==='chartering'){
        (typeof charteringShipTiles==='function'?charteringShipTiles(data.imo,data):[]).slice(0,3).forEach(function(x){ if(x&&x.value)h+=vdbTile(x.label,x.value,x.sub); });
    }
    return h?'<div class="vdb-tiles" data-qa="vdb-tiles">'+h+'</div>':'';
}
function vdbCardEntry(imo){ return vdbCard.entries?mobileLatestEntryForImo(vdbCard.entries,imo):null; }
function vdbCardActions(data){
    var kind=vdbProfile(), imo=escAttr(data.imo), h='', phone=typeof mobileView!=='undefined'&&mobileView==='vessels';
    function button(label,call,qa){ return '<button type="button" class="vdb-btn" data-qa="'+qa+'" onclick="'+call+'">'+esc(label)+'</button>'; }
    if(kind==='seafarer'){
        var entry=vdbCardEntry(data.imo);
        if(phone&&entry)h+=button(rvText('Рассказать о своём контракте','Tell about your contract'),'mobileStartAssessment(\''+escAttr(entry.id)+'\')','vdb-assess');
        else if(phone&&vdbCard.entries)h+=button(rvText('Добавить в стаж','Add to Sea Service'),'mobileShowExperienceForm(\'\',{imo:\''+imo+'\',vessel_name:\''+escAttr(jsString(data.name_current||''))+'\'})','vdb-add-service');
        else h+=button(rvText('Рассказать о своём контракте','Tell about your contract'),'openReviewFromImo(\''+imo+'\')','vdb-write-review');
    }else if(kind==='chartering'){
        var label=typeof charteringShipAction==='function'?charteringShipAction(data.imo):'';
        if(label)h+=button(label,'charteringShipActionRun()','vdb-own-action');
        if(typeof charteringShipPositionNew==='function')   // the mock-up: «Изменить данные» · «Открыть позицию»
            return '<div class="vdb-actions" data-qa="vdb-actions">'+h+button(rvText('Открыть позицию','Open a position'),'vdbCardPosition()','vdb-open-position')+'</div>';
    }else if(kind==='crewing'&&typeof crewVesselHire==='function'){
        h+=button(rvText('Нанять на судно','Hire for this vessel'),'vdbCardHire()','vdb-hire');
    }
    return '<div class="vdb-actions" data-qa="vdb-actions">'+h+button(rvText('Скопировать ИМО','Copy the IMO'),'vdbCardCopy()','vdb-copy')+'</div>';
}
function vdbCardHire(){ if(vdbCard.data)crewVesselHire(String(vdbCard.data.imo||''),String(vdbCard.data.name_current||'')); }
function vdbCardPosition(){ if(vdbCard.data)charteringShipPositionNew(vdbCard.data); }
function vdbCardCopy(){ if(vdbCard.data&&typeof portDbCopy==='function')portDbCopy(String(vdbCard.data.imo||'')); }
function vdbBars(title,rows){
    var h='<div class="vdb-pane-title">'+esc(title)+'</div>';
    rows.forEach(function(r){
        h+='<div class="vdb-bar-row" data-qa="vdb-bar-'+esc(r[0])+'"><span class="vdb-bar-name">'+esc(vdbSectionName(r[0]))+'</span><span class="vdb-bar"><i class="'+(r[1]<3.5?'vdb-bar-bad':'vdb-bar-good')+'" style="width:'+Math.round(r[1]*20)+'%"></i></span><span class="vdb-bar-n">'+r[1].toFixed(1)+'</span></div>';
    });
    return h;
}
function vdbPaneReviews(data){
    return vdbxPaneMarks(data)+'<div class="review-impact-strip"><strong>'+esc(rvText('Как работает оценка','How ratings work'))+'</strong><br>'+esc(rvText('Оценки ставят моряки, у которых это судно есть в послужном списке. Имени автора в отзыве нет. Подробные оценки видны с трёх отзывов, рассказы — с пяти.','Marks are given by seafarers who have this vessel in their Sea Service. A review carries no name. Detailed marks are shown from three reviews, stories from five.'))+'</div>';
}
function vdbPaneOverview(data){
    var h='<div class="vdb-kv vdb-kv2" data-qa="vdb-overview">';
    h+=vdbKv(rvText('Тип','Type'),data.vessel_type? vdbLabel(data.vessel_type):'');
    h+=vdbKv(rvText('Подтип','Subtype'),data.vessel_subtype? vdbLabel(data.vessel_subtype):'');
    h+=vdbKv(rvText('Флаг','Flag'),data.flag_current);
    h+=vdbKv(rvText('Год постройки','Built year'),data.built_year);
    h+=vdbKv(rvText('Дедвейт','DWT'),data.dwt!==null&&data.dwt!==undefined?vdbNumber(data.dwt):'');
    h+=vdbKv(rvText('Валовая вместимость','Gross tonnage'),data.gross_tonnage!==null&&data.gross_tonnage!==undefined?vdbNumber(data.gross_tonnage):'');
    h+=vdbKv(rvText('Класс','Class society'),data.class_society);
    h+=vdbKv(rvText('Верфь','Builder'),[(data.builder_yard||''),(data.builder_origin||'')].filter(Boolean).join(', '));
    h+=vdbKv(rvText('Владелец','Owner company'),data.owner_company);
    h+=vdbKv(rvText('Оператор','Operator company'),data.operator_company);
    if(vdbxProfile(data.profile))h+=vdbKv(rvText('Длина','Length'),Math.round(vdbxLoa(data.profile))+rvText(' м',' m'));
    return h+'</div>';
}
// «My sea service»: the seafarer's own contracts on this vessel. On a computer the list is read when the tab opens.
function vdbPaneMine(data){
    if(!vdbCard.entries){
        if(!vdbCard.entriesBusy){
            vdbCard.entriesBusy=true;
            Promise.resolve().then(function(){ return invoke('get_work_history'); }).then(function(list){ vdbCard.entries=list||[]; vdbCard.entriesBusy=false; vdbCardRepaint(); },function(){ vdbCard.entries=[]; vdbCard.entriesBusy=false; vdbCardRepaint(); });
        }
        return '<div class="vdb-row-meta">'+esc(rvText('Читаю ваш стаж…','Reading your sea service…'))+'</div>';
    }
    var imo=normalizeImo(data.imo), mine=vdbCard.entries.filter(function(e){ return normalizeImo(e&&e.imo)===imo; }), h='';
    if(!mine.length)return '<div class="vdb-row-meta" data-qa="vdb-mine-none">'+esc(rvText('Этого судна нет в вашем стаже. Добавьте контракт — и сможете оценить судно.','This vessel is not in your Sea Service. Add the contract and you can assess the vessel.'))+'</div>';
    mine.sort(function(a,b){ return String(b.sign_on||b.sign_off||'').localeCompare(String(a.sign_on||a.sign_off||'')); });
    mine.forEach(function(e){
        h+='<div class="vdb-row" data-qa="vdb-mine-row"><div class="vdb-row-title">'+esc(e.position||e.rank||rvText('Контракт','Contract'))+'</div><div class="vdb-row-meta">'+esc((e.sign_on||'?')+' → '+(e.sign_off||rvText('сейчас','present')))
            +(vesselReviewHasLocal(e)?' · '+esc(localReviewRatingText(e.local_review.overall_rating)):' · '+esc(rvText('не оценено','not assessed yet')))+'</div></div>';
    });
    return '<div class="vdb-list">'+h+'</div>';
}
// The rows the home read for a tab: a row opens its record in the home's own module.
function vdbLinkRows(rows,call,qa){
    var h='';
    rows.forEach(function(r){
        var run=call+'(\''+escAttr(jsString(String(r.id)))+'\')';
        h+='<div class="vdb-row vdb-row-link" data-qa="'+qa+'" role="button" tabindex="0" onclick="'+run+'" onkeydown="if(event.key===\'Enter\'){'+run+'}"><div class="vdb-row-title">'+esc(r.title||'')+'</div><div class="vdb-row-meta">'+esc(r.meta||'')+'</div></div>';
    });
    return '<div class="vdb-list">'+h+'</div>';
}
function vdbPaneWait(qa,text,failed){
    return '<div class="vdb-row-meta" data-qa="'+qa+'">'+esc(text)+'</div>'
        +(failed?'<div class="vdb-foot"><button class="btn btn-outline btn-sm" data-qa="vdb-reload" onclick="vdbCardReload()">'+esc(rvText('Повторить','Try again'))+'</button></div>':'');
}
function vdbCardReload(){
    if(!vdbCard.data)return;
    if(vdbCard.tab==='vacancies'&&typeof crewVesselProfiles==='function')crewVesselProfiles(vdbCard.data.imo,vdbCardRepaint,true);
    if(vdbCard.tab==='positions'&&typeof charteringShipPositions==='function')charteringShipPositions(vdbCard.data.imo,vdbCardRepaint,true);
    vdbCardRepaint();
}
function vdbPaneVacancies(data){
    var rows=typeof crewVesselProfiles==='function'?crewVesselProfiles(data.imo,vdbCardRepaint):[];
    if(rows===null)return vdbPaneWait('vdb-vacancies-wait',rvText('Читаю ваши профили требований…','Reading your requirement profiles…'));
    if(rows===false)return vdbPaneWait('vdb-vacancies-failed',rvText('Не удалось прочитать ваши профили требований. Проверьте связь.','Could not read your requirement profiles. Check the connection.'),true);
    if(!rows.length)return '<div class="vdb-row-meta" data-qa="vdb-vacancies-none">'+esc(rvText('Под это судно у вас нет профилей требований. «Нанять на судно» создаст первый. Название судна в объявлении морякам не показывается.','You have no requirement profiles for this vessel. «Hire for this vessel» starts the first one. The vessel name is not shown to seafarers in the vacancy.'))+'</div>';
    return vdbLinkRows(rows,'crewVesselProfileOpen','vdb-vacancy-row');
}
function vdbPanePositions(data){
    var r=typeof charteringShipPositions==='function'?charteringShipPositions(data.imo,vdbCardRepaint):{own:[],market:[]};
    if(r===null)return vdbPaneWait('vdb-positions-wait',rvText('Читаю позиции…','Reading the positions…'));
    if(r===false)return vdbPaneWait('vdb-positions-failed',rvText('Не удалось прочитать позиции. Проверьте связь.','Could not read the positions. Check the connection.'),true);
    if(!r.own.length&&!r.market.length)return '<div class="vdb-row-meta" data-qa="vdb-positions-none">'+esc(rvText('Открытых позиций этого судна нет — ни ваших, ни на Базаре.','This ship has no open positions — neither yours nor on Bazar.'))+'</div>';
    var h='';
    if(r.own.length)h+='<div class="vdb-pane-title">'+esc(rvText('Ваши','Yours'))+'</div>'+vdbLinkRows(r.own,'charteringShipPositionOpen','vdb-position-own');
    if(r.market.length)h+='<div class="vdb-pane-title">'+esc(rvText('На Базаре','On Bazar'))+'</div>'+vdbLinkRows(r.market,'charteringShipPositionOpen','vdb-position-market');
    return h;
}
function vdbCardInner(data){
    var name=data.name_current||('IMO '+data.imo), tabs=vdbCardTabs(), on=tabs[0];
    tabs.forEach(function(x){ if(x[0]===vdbCard.tab)on=x; });
    var n=Number(data.average_overall), count=Number(data.review_count||0), rated=isFinite(n)&&data.average_overall!==null&&data.average_overall!==undefined&&data.average_overall!=='';
    var sub=[data.vessel_type?vdbLabel(data.vessel_type):'',data.vessel_subtype?vdbLabel(data.vessel_subtype):'',data.flag_current||'',data.built_year||''].filter(Boolean).join(' · ');
    var chartering=vdbProfile()==='chartering', key=on?on[0]:'overview', pane, view=vdbxCardView();
    if(vdbxProfile(data.profile))sub+=(sub?' · ':'')+Math.round(vdbxLoa(data.profile))+rvText(' м',' m');
    if(key==='reviews')pane=vdbPaneReviews(data);
    else if(key==='crew')pane=vdbxPaneCrew(data);
    else if(key==='overview')pane=vdbPaneOverview(data);
    else if(key==='mine')pane=vdbPaneMine(data);
    else if(key==='management')pane=renderVesselDbManagers(data);
    else if(key==='history')pane=renderVesselDbBiography(data);
    else if(key==='vacancies')pane=vdbPaneVacancies(data);
    else if(key==='positions')pane=vdbPanePositions(data);
    else pane=chartering&&typeof charteringVesselBlock==='function'?charteringVesselBlock(data.imo,data,key):''; // a tab of the account's set of the ship (tasks/039)
    var h='<div class="vdb-head" data-qa="vdb-head"><div class="vdb-head-main"><h2>'+esc(name)+'</h2><span class="vdb-code">IMO '+esc(data.imo)+'</span>'+(data.status?'<span class="badge badge-valid">'+esc(vdbLabel(data.status))+'</span>':'')+'</div>'
        +(view==='raid'&&document.getElementById('vdbx-cols')?'<button type="button" class="vdbx-back" data-qa="vdbx-back" onclick="vdbxBack()">'+esc(rvText('На рейд','To the roadstead'))+'</button>':'')
        +(rated?'<div class="vdb-head-rating" data-qa="vdb-head-rating">'+vdbxStars5(n)+'<small>'+esc(vdbxFive(n)+rvText(' из 5',' out of 5')+(count?' · '+vdbxReviews(count):''))+'</small></div>':'')
        +(view==='raid'?'':vdbxHeadShip(data))+'</div>';
    if(sub)h+='<div class="vdb-sub">'+esc(sub)+'</div>';
    h+=vdbCardTiles(data)+vdbCardActions(data);
    h+=typeof skipiRailHtml==='function'?skipiRailHtml(tabs,key,'vdbCardTab','vdb-rail'):'';
    if(view==='raid')h+=vdbxCardScene(data);   // the sea stands right over the pane: the marks read as its depth
    h+='<div class="vdb-pane" data-qa="vdb-pane-'+esc(key)+'">'+pane+'</div>';
    h+='<div class="vdb-foot"><button class="btn btn-outline btn-sm" onclick="vesselDbRefresh(\''+escAttr(data.imo)+'\')">Refresh</button></div>';
    return h;
}
function renderVesselDbSummary(data){
    if(!vdbCard.data||String(vdbCard.data.imo)!==String(data.imo))vdbCard.tab=null; // another vessel opens on its first tab
    vdbCard.data=data;
    return '<div id="vdb-card" class="vdb-card733" data-qa="vdb-card" data-view="'+vdbxCardView()+'">'+vdbCardInner(data)+'</div>';
}
function vdbCardRepaint(){
    var host=document.getElementById('vdb-card');
    if(!host||!vdbCard.data)return;
    host.innerHTML=vdbCardInner(vdbCard.data);
    if(host.setAttribute)host.setAttribute('data-view',vdbxCardView());
    if(typeof skipiRailReveal==='function')skipiRailReveal(host);
    vdbxRun();
}
function vdbCardTab(key){ vdbCard.tab=String(key||''); vdbCardRepaint(); }

// [raid-cabin-825:begin]
// Case 825 (owner 22.12.2026, the mock-up «Рейд и Каюта»). The base of vessels opens as a roadstead: the rated ships stand
// on a moving sea in ONE scale (the drawing kept in the card of the ship; a ship with no drawing of its own gets the dashed
// outline), each with its crew rating out of 5 (case 986; out of 10 before). «Каюта» is the calm view of the same: a list and the card. The card puts
// first what people come for - «Vessel condition» and «Company», then the six other marks of the review after a contract.
// Detailed marks are shown from three reviews and stories from five: the SERVER keeps both thresholds, the screen only says
// what is still missing. No word about weather anywhere: the sea and the colour of the sky are a picture only.
var VDBX_MODE_KEY='skipi-vdb-view-825';
var VDBX_SKY=['#DDE9E9','#8A9BA5','#A9BAC1','#C6D5D9','#DDE9E9','#F8DDBF'], VDBX_AMP=[6,21,15,10,6,3];
var VDBX_MAIN=['technical_condition','company_attitude'];
var VDBX_REST=['spares_stores_tools','food_galley','general_living_conditions','leadership_crew_atmosphere','workload','shore_leave_welfare'];
var VDBX_NAMES={technical_condition:['Vessel condition','Состояние судна','as the crew tells','по словам экипажа'],company_attitude:['Company','Компания','how it treats people','отношение к людям'],
    spares_stores_tools:['Supply','Снабжение'],food_galley:['Food','Питание'],general_living_conditions:['Living conditions','Бытовые условия'],
    leadership_crew_atmosphere:['Crew atmosphere','Микроклимат в экипаже'],workload:['Workload','Загруженность'],shore_leave_welfare:['Shore leave','Сход на берег']};
var VDBX_GENERIC_LOA=110, VDBX_GENERIC=[[0,-4.8,110,-5.6,103.4,1.44,4.4,1.44],[3.3,-4.8,3.3,-17.3,19.8,-17.3,19.8,-4.8],[7.42,-17.3,7.42,-20.8,10.72,-20.8,10.72,-17.3]];
var vdbx={mode:null,q:'',t:0,a:7,energy:0,raf:0,last:0,still:false,mq:null,drag:null,dragged:false,asked:{},queue:[],busy:0};
function vdbxRu(){ return typeof getUiLang==='function'&&getUiLang()==='ru'; }
function vdbxNum(v){ var s=(Math.round(Number(v)*10)/10).toFixed(1); return vdbxRu()?s.replace('.',','):s; }
function vdbxReviews(n){
    n=Number(n)||0;
    if(!vdbxRu())return n+' review'+(n===1?'':'s');
    var d=n%10, h=n%100;
    return n+' '+(d===1&&h!==11?'отзыв':d>1&&d<5&&(h<12||h>14)?'отзыва':'отзывов');
}
function vdbxHasStage(){ return typeof document!=='undefined'&&!!document.getElementById&&!!document.getElementById('vdbx-stage'); }
function vdbxMode(){
    if(vdbx.mode!=='raid'&&vdbx.mode!=='cabin'){
        var kept=''; try{ kept=localStorage.getItem(VDBX_MODE_KEY)||''; }catch(e){}
        vdbx.mode=kept==='cabin'?'cabin':'raid';
    }
    return vdbx.mode;
}
// the view of the card: the roadstead only where the screen has the stage (the base itself); elsewhere the calm card
function vdbxCardView(){ return vdbxHasStage()?vdbxMode():'cabin'; }
function vdbxSetMode(mode){
    vdbx.mode=mode==='cabin'?'cabin':'raid';
    try{ localStorage.setItem(VDBX_MODE_KEY,vdbx.mode); }catch(e){}
    vdbxStagePaint();
    if(typeof vdbCardRepaint==='function')vdbCardRepaint();
}
// ---- the drawing: built from numbers only, nothing a record carries is put into the page as markup ----
function vdbxShapes(list,loa){
    if(!Array.isArray(list)||!list.length||list.length>64)return null;
    var out=[];
    for(var i=0;i<list.length;i++){
        var s=list[i], n=Array.isArray(s)?s.length:0, nums=[];
        if(n!==4&&n!==5&&!(n>=6&&n<=128&&n%2===0))return null;
        for(var k=0;k<n;k++){ var v=s[k]; if(typeof v!=='number'||!isFinite(v))return null; nums.push(Math.round(v*100)/100); }
        if(n===4&&(nums[2]<=0||nums[3]<=0))return null;
        if(n===5&&(nums[4]<0.5||nums[4]>3))return null;
        var pts=n===4?[nums[0],nums[1],nums[0]+nums[2],nums[1]+nums[3]]:n===5?nums.slice(0,4):nums;
        for(var j=0;j<pts.length;j++)if(j%2===0?(pts[j]<-2||pts[j]>loa+2):(pts[j]<-60||pts[j]>10))return null;
        out.push(nums);
    }
    return out;
}
function vdbxProfile(d){
    var loa=d&&typeof d==='object'&&d.v===1&&typeof d.loa==='number'&&isFinite(d.loa)?d.loa:null;
    if(loa===null||loa<10||loa>500)return null;
    var big=vdbxShapes(d.big,loa);
    return big?{loa:Math.round(loa*10)/10,big:big}:null;
}
function vdbxPath(s){ var d=''; for(var i=0;i<s.length;i+=2)d+=(i?' L':'M')+s[i]+','+s[i+1]; return d+' Z'; }
function vdbxShipSvg(profile){
    var own=vdbxProfile(profile), loa=own?own.loa:VDBX_GENERIC_LOA, body='';
    (own?own.big:VDBX_GENERIC).forEach(function(s){
        body+=!own?'<path d="'+vdbxPath(s)+'" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="4 3" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>'
            :s.length===4?'<rect x="'+s[0]+'" y="'+s[1]+'" width="'+s[2]+'" height="'+s[3]+'" fill="currentColor"/>'
            :s.length===5?'<line x1="'+s[0]+'" y1="'+s[1]+'" x2="'+s[2]+'" y2="'+s[3]+'" stroke="currentColor" stroke-width="'+s[4]+'" stroke-linecap="round" vector-effect="non-scaling-stroke"/>'
            :'<path d="'+vdbxPath(s)+'" fill="currentColor"/>';
    });
    return '<svg class="vdbx-svg" data-own="'+(own?1:0)+'" data-loa="'+loa+'" viewBox="-1 -44 '+(Math.round((loa+2)*100)/100)+' 47" aria-hidden="true">'+body+'</svg>';
}
function vdbxLoa(profile){ var own=vdbxProfile(profile); return own?own.loa:VDBX_GENERIC_LOA; }
// the drawing of a ship is a field of its card; the cards are kept by the cache of the base (six hours)
function vdbxDrawing(imo){
    var cache=typeof readVesselReviewCache==='function'?readVesselReviewCache():{}, entry=cache&&cache[imo];
    return entry&&entry.payload&&entry.payload.profile?entry.payload.profile:null;
}
function vdbxAskDrawings(imos){
    if(typeof fetchVesselReviewProjection!=='function')return;
    (imos||[]).forEach(function(imo){
        var cache=readVesselReviewCache();
        if(!imo||vdbx.asked[imo]||(cache[imo]&&cache[imo].payload))return;
        vdbx.asked[imo]=1; vdbx.queue.push(imo);
    });
    vdbxAskNext();
}
function vdbxAskNext(){
    while(vdbx.busy<3&&vdbx.queue.length){
        (function(imo){
            vdbx.busy++;
            Promise.resolve().then(function(){ return fetchVesselReviewProjection(imo,false); }).then(function(entry){
                var profile=entry&&entry.payload&&entry.payload.profile;
                if(profile&&vdbxProfile(profile))vdbxPutDrawing(imo,profile);
            },function(){}).then(function(){ vdbx.busy--; vdbxAskNext(); });
        })(vdbx.queue.shift());
    }
}
function vdbxPutDrawing(imo,profile){
    if(typeof document==='undefined'||!document.querySelectorAll)return;
    Array.prototype.forEach.call(document.querySelectorAll('[data-vdbx-imo="'+imo+'"]'),function(el){
        el.innerHTML=vdbxShipSvg(profile);
        el.style.setProperty('--vdbx-loa',String(vdbxLoa(profile)+2));
    });
}
function vdbxShipBox(imo,profile,cls,mood){
    return '<span class="vdbx-ship '+cls+'" data-ship="1" data-mood="'+(mood||4)+'" data-vdbx-imo="'+escAttr(imo)+'" style="--vdbx-loa:'+(vdbxLoa(profile)+2)+'">'+vdbxShipSvg(profile)+'</span>';
}
function vdbxMood(avg){ var n=Number(avg); return isFinite(n)&&n>0?Math.max(1,Math.min(5,Math.round(n))):0; }
function vdbxStar(){ return '<svg class="vdbx-star" width="16" height="16" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 1l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L10 15.4l-5.7 3.1 1.2-6.4L.8 7.7l6.4-.8z" fill="currentColor"></path></svg>'; }
// Case 986 (owner 23.12.2026): «привести оценки судов к пятибалльной шкале, как у портов». The averages are kept out of 5;
// they were shown doubled. Now they are shown as they are: 4.25 is four whole stars and a quarter of the fifth.
function vdbxFive(v){
    var n=Number(v); if(!(isFinite(n)&&n>0))return '';
    var s=(Math.round(Math.min(5,n)*100)/100).toFixed(2).replace(/0$/,'');
    return vdbxRu()?s.replace('.',','):s;
}
function vdbxNoRating(){ return rvText('Пока нет оценок','No ratings yet'); }
function vdbxStars5(avg){
    var n=Number(avg); if(!(isFinite(n)&&n>0))return '';
    var pct=Math.round(Math.max(0,Math.min(5,n))*2000)/100;
    return '<span class="vdbx-stars" role="img" data-qa="vdbx-stars" data-fill="'+pct+'" aria-label="'+escAttr(vdbxFive(n)+rvText(' из 5',' out of 5'))+'"><span class="vdbx-stars-on" style="width:'+pct+'%">★★★★★</span>★★★★★</span>';
}
function vdbxRatingText(avg,count){
    var n=Number(avg);
    if(!(isFinite(n)&&n>0))return vdbxNoRating();
    return vdbxFive(n)+', '+vdbxReviews(count);
}
// ---- the sea ----
function vdbxSwell(x,t){ return 0.55*Math.sin(x/95-t*1.2)+0.25*Math.sin(x/43+t*1.7)+0.4*Math.sin(x/190-t*0.7); }
function vdbxSeaPath(w,base,a,off,t){ var d='M0,90'; for(var x=0;x<=w+14;x+=14)d+='L'+x+','+(base+a*vdbxSwell(x+off,t)).toFixed(1); return d+'V90Z'; }
function vdbxSeaHtml(front){
    return front?'<svg class="vdbx-sea vdbx-sea-front" aria-hidden="true"><path data-front="1" d="M0,90V61H4000V90Z"></path></svg>'
        :'<svg class="vdbx-sea" aria-hidden="true"><path data-far="1" d="M0,90V44H4000V90Z"></path><path data-mid="1" d="M0,90V52H4000V90Z"></path></svg>';
}
function vdbxPaintScene(el){
    if(!el||!el.clientWidth)return;
    var w=el.clientWidth, strip=el.querySelector('[data-strip]'), sl=strip?strip.scrollLeft:0, t=vdbx.t, base=strip?61:57;
    var amp=Number(el.getAttribute('data-amp'))||7, a=Math.min(24,(vdbx.still?amp:amp*vdbx.a)+vdbx.energy);
    var set=function(k,d){ var p=el.querySelector(k); if(p)p.setAttribute('d',d); };
    set('[data-far]',vdbxSeaPath(w,base-17,a*0.8,320+sl*0.4,t*0.7)); set('[data-mid]',vdbxSeaPath(w,base-9,a*0.9,140+sl*0.7,t*0.85)); set('[data-front]',vdbxSeaPath(w,base,a,sl,t));
    Array.prototype.forEach.call(el.querySelectorAll('[data-ship]'),function(s){
        var x=s.offsetLeft, sw=s.offsetWidth||1, h1=a*vdbxSwell(x+sw*0.15,t), h2=a*vdbxSwell(x+sw*0.85,t), mood=Number(s.getAttribute('data-mood'))||4;
        var roll=Math.sin(t*1.25+x*0.013)*(5.4-mood)*0.55;
        s.style.transform='translateY('+((h1+h2)/2).toFixed(1)+'px) rotate('+(Math.atan2(h2-h1,sw*0.7)*50+(vdbx.still?0:roll)).toFixed(2)+'deg)';
    });
}
function vdbxScenes(){ return typeof document!=='undefined'&&document.querySelectorAll?document.querySelectorAll('.vdbx-scene'):[]; }
function vdbxPaint(){ Array.prototype.forEach.call(vdbxScenes(),vdbxPaintScene); }
// The sea moves only while a scene is on the screen and the page is seen; with «reduce motion» it stands still.
function vdbxTick(now){
    vdbx.raf=0;
    var scenes=vdbxScenes();
    if(!scenes.length||(typeof document!=='undefined'&&document.hidden))return;
    var dt=vdbx.last?Math.min(0.05,(now-vdbx.last)/1000):0.016; vdbx.last=now;
    vdbx.energy*=0.965; vdbx.t+=dt*(0.9+vdbx.energy*0.06); vdbx.a+=(1-vdbx.a)*0.045;
    vdbxPaint();
    vdbx.raf=requestAnimationFrame(vdbxTick);
}
function vdbxRun(){
    if(typeof window==='undefined'||typeof requestAnimationFrame!=='function')return;
    if(!vdbx.mq&&typeof window.matchMedia==='function'){
        vdbx.mq=window.matchMedia('(prefers-reduced-motion: reduce)');
        var onMq=function(){ vdbx.still=!!vdbx.mq.matches; vdbxRun(); };
        if(vdbx.mq.addEventListener)vdbx.mq.addEventListener('change',onMq);
        vdbx.still=!!vdbx.mq.matches;
        if(typeof document!=='undefined'&&document.addEventListener)document.addEventListener('visibilitychange',function(){ if(!document.hidden)vdbxRun(); });
    }
    if(vdbx.still){ if(vdbx.raf){ cancelAnimationFrame(vdbx.raf); vdbx.raf=0; } vdbx.a=1; vdbx.energy=0; vdbxPaint(); return; }
    if(!vdbx.raf){ vdbx.last=0; vdbx.a=1; vdbx.raf=requestAnimationFrame(vdbxTick); }
}
// ---- the strip of the roadstead ----
function vdbxStripScrolled(el){ var x=el.scrollLeft; vdbx.energy=Math.min(11,vdbx.energy+Math.abs(x-(vdbx.sl||0))*0.05); vdbx.sl=x; if(vdbx.still)vdbxPaint(); }
function vdbxStripWheel(ev,el){ if(Math.abs(ev.deltaY)>Math.abs(ev.deltaX))el.scrollLeft+=ev.deltaY; }
function vdbxStripDown(ev,el){ vdbx.dragged=false; if(ev.pointerType==='mouse')vdbx.drag={x:ev.clientX,sl:el.scrollLeft}; }
function vdbxStripMove(ev,el){ if(!vdbx.drag)return; var dx=ev.clientX-vdbx.drag.x; if(Math.abs(dx)>6)vdbx.dragged=true; if(vdbx.dragged)el.scrollLeft=vdbx.drag.sl-dx; }
function vdbxStripUp(){ vdbx.drag=null; }
function vdbxSlide(dir){
    var s=typeof document!=='undefined'&&document.querySelector?document.querySelector('#vdbx-stage [data-strip]'):null;
    if(s&&s.scrollBy)s.scrollBy({left:dir*s.clientWidth*0.7,behavior:vdbx.still?'auto':'smooth'});
}
function vdbxOpen(imo){
    if(vdbx.dragged){ vdbx.dragged=false; return; }
    openVesselFromRecentReview(imo);
}
// the ships the stage shows: the choice of types of the feed, then the name typed into the search of the base
function vdbxQueryText(){ var q=String(vdbx.q||'').trim(); return /^\d{1,7}$/.test(q)?'':q.toLowerCase(); }
function vdbxShown(items){
    var list=typeof vdbRecentFiltered==='function'?vdbRecentFiltered(items||[]):(items||[]);
    return list.filter(function(x){ return x&&normalizeImo(x.imo); });
}
function vdbxQuery(value){
    vdbx.q=String(value||'');
    if(typeof vdbRecentPaint==='function')vdbRecentPaint(); else vdbxStagePaint(true);
}
// the button of the search: seven digits open the ship by its IMO; a name that leaves one ship on the roadstead opens it
function vdbxSearch(){
    var phone=document.getElementById('mobile-vdb-imo'), input=phone||document.getElementById('vdb-imo-input'), v=input?String(input.value||'').trim():'';
    if(normalizeImo(v)){ vdbx.q=''; if(phone)mobileLookupVesselByImo(false); else lookupVesselByImo(false); return; }
    vdbxQuery(v);
    var shown=vdbxShown(typeof vdbRecentItems!=='undefined'&&Array.isArray(vdbRecentItems)?vdbRecentItems:[]);
    if(v&&shown.length===1){ vdbx.q=''; openVesselFromRecentReview(shown[0].imo); }
    else if(v&&!shown.length&&typeof showToast==='function')showToast(rvText('На рейде такого названия нет. Судно без отзывов можно открыть по номеру ИМО (7 цифр).','No such name on the roadstead. A vessel without reviews opens by its IMO number (7 digits).'),'warn');
}
function vdbxFreshDay(v){
    var d=new Date(String(v||'')); if(isNaN(d.getTime()))return '';
    try{ return d.toLocaleDateString(vdbxRu()?'ru-RU':'en-GB',{day:'numeric',month:'short'}); }catch(e){ return String(v).slice(0,10); }
}
function vdbxRaidHtml(items){
    var shown=vdbxShown(items), h='<div class="vdbx-scene" data-qa="vdbx-scene" data-amp="8" style="background:'+VDBX_SKY[4]+'">'+vdbxSeaHtml(false);
    h+='<div class="vdbx-strip" data-strip="1" data-qa="vdbx-strip" onscroll="vdbxStripScrolled(this)" onwheel="vdbxStripWheel(event,this)" onpointerdown="vdbxStripDown(event,this)" onpointermove="vdbxStripMove(event,this)" onpointerup="vdbxStripUp()" onpointerleave="vdbxStripUp()">';
    shown.forEach(function(item){
        var imo=normalizeImo(item.imo), name=item.name_current||('IMO '+imo), rated=vdbxMood(item.average_overall);
        h+='<button type="button" class="vdbx-boat" data-qa="vdbx-boat" onclick="vdbxOpen(\''+escAttr(imo)+'\')"><span class="vdbx-boat-cap"><strong>'+esc(name)+'</strong>'
            +'<span class="vdbx-boat-rate'+(rated?'':' vdbx-boat-none')+'">'+(rated?vdbxStar():'')+'<span>'+esc(vdbxRatingText(item.average_overall,item.review_count))+'</span></span></span>'
            +vdbxShipBox(imo,vdbxDrawing(imo),'vdbx-ship-strip',rated||4)+'</button>';
    });
    if(!shown.length)h+='<p class="vdbx-none" data-qa="vdbx-none">'+esc((items||[]).length?rvText('Такого судна на рейде нет. Проверьте название или найдите судно по номеру ИМО.','No such vessel on the roadstead. Check the name or find the vessel by its IMO number.'):rvText('На рейде пока пусто: оценённых судов нет.','The roadstead is empty so far: no rated vessels yet.'))+'</p>';
    h+='</div>'+vdbxSeaHtml(true)+'</div>';
    return h+vdbxFreshBlockHtml(shown);
}
// Case 986 (owner 23.12.2026): «Свежее с борта» shows ONE vessel at a time - its name, its drawing, when the crew last told
// about it, its average and the number of reviews, and the way to its card. A swipe (or an arrow) turns the whole card to
// the next or the previous vessel; the counter says «1 из N», and while there is a next vessel the card says how to reach it.
var VDBX_FRESH_MAX=12;
function vdbxFreshList(shown){
    return (shown||[]).filter(function(x){ return normalizeImo(x&&x.imo); }).slice().sort(function(a,b){ return String(b.latest_review_at||'').localeCompare(String(a.latest_review_at||'')); }).slice(0,VDBX_FRESH_MAX);
}
function vdbxFreshCardHtml(list){
    if(!list.length)return '<div class="vdbx-fresh"><div><p>'+esc(rvText('Здесь появятся суда, о которых моряки рассказали последними.','The vessels seafarers told about last will appear here.'))+'</p></div></div>';
    var at=Math.max(0,Math.min(list.length-1,Number(vdbx.fresh)||0)), item=list[at], imo=normalizeImo(item.imo), name=item.name_current||('IMO '+imo);
    var day=vdbxFreshDay(item.latest_review_at), avg=Number(item.average_overall), rated=isFinite(avg)&&avg>0, last=Number(item.latest_overall), lastOn=isFinite(last)&&last>0;
    var h='<div class="vdbx-f1" data-qa="vdbx-fresh-card" data-imo="'+escAttr(imo)+'" data-at="'+(at+1)+'" onpointerdown="vdbxFreshDown(event)" onpointerup="vdbxFreshUp(event)" onpointercancel="vdbxFreshUp(null)">'
        +'<div class="vdbx-f1-head"><strong data-qa="vdbx-fresh-name">'+esc(name)+'</strong>'
        +'<span class="vdbx-f1-avg" data-qa="vdbx-fresh-avg">'+(rated?vdbxStars5(avg)+'<span>'+esc(vdbxFive(avg)+rvText(' из 5',' out of 5')+' · '+vdbxReviews(item.review_count))+'</span>':'<span>'+esc(vdbxNoRating())+'</span>')+'</span></div>'
        +vdbxShipBox(imo,vdbxDrawing(imo),'vdbx-ship-f1',vdbxMood(item.average_overall)||4)
        +'<dl class="vdbx-f1-facts">'
        +(lastOn||day?'<div data-qa="vdbx-fresh-last"><dt>'+esc(lastOn?rvText('Последняя оценка экипажа','Latest crew rating'):rvText('Последний отзыв экипажа','Latest crew review'))+'</dt><dd>'+esc((lastOn?vdbxFive(last)+rvText(' из 5',' out of 5'):'')+(lastOn&&day?' · ':'')+day)+'</dd></div>':'')
        +'<div data-qa="vdbx-fresh-average"><dt>'+esc(rvText('Средняя оценка','Average rating'))+'</dt><dd>'+esc(rated?vdbxFive(avg)+rvText(' из 5',' out of 5')+' · '+vdbxReviews(item.review_count):vdbxNoRating())+'</dd></div></dl>'
        +'<button type="button" class="vdbx-link" data-qa="vdbx-fresh-open" onclick="openVesselFromRecentReview(\''+escAttr(imo)+'\')">'+esc(rvText('Открыть ','Open ')+name)+'</button>';
    if(at<list.length-1)h+='<p class="vdbx-f1-hint" data-qa="vdbx-fresh-hint">'+esc(rvText('Листайте влево, чтобы увидеть следующее судно','Swipe left for the next vessel'))+'</p>';
    return h+'</div>';
}
function vdbxFreshBlockHtml(shown){
    var list=vdbxFreshList(shown), n=list.length, at=Math.max(0,Math.min(n-1,Number(vdbx.fresh)||0));
    vdbx.fresh=n?at:0; vdbx.freshList=list;
    var arrow=function(dir,label,d,off){ return '<button type="button" data-qa="vdbx-fresh-'+(dir<0?'prev':'next')+'" onclick="vdbxFreshGo('+dir+')"'+(off?' disabled':'')+' aria-label="'+escAttr(label)+'"><svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="'+d+'"></path></svg></button>'; };
    return '<div class="vdbx-deep" data-qa="vdbx-fresh" id="vdbx-fresh"><div class="vdbx-deep-head"><h3>'+esc(rvText('Свежее с борта','Fresh from aboard'))+'</h3>'
        +(n>1?'<div class="vdbx-arrows" data-qa="vdbx-fresh-pager">'+arrow(-1,rvText('Предыдущее судно','Previous vessel'),'M12 4l-6 6 6 6',at===0)
            +'<span class="vdbx-count" data-qa="vdbx-fresh-count" aria-live="polite">'+esc((at+1)+rvText(' из ',' of ')+n)+'</span>'
            +arrow(1,rvText('Следующее судно','Next vessel'),'M8 4l6 6-6 6',at===n-1)+'</div>':'')
        +'</div>'+vdbxFreshCardHtml(list)+'</div>';
}
function vdbxFreshGo(dir){
    var list=vdbx.freshList||[], at=Math.max(0,Math.min(list.length-1,(Number(vdbx.fresh)||0)+dir));
    if(at===vdbx.fresh)return;
    vdbx.fresh=at;
    var el=typeof document!=='undefined'&&document.getElementById?document.getElementById('vdbx-fresh'):null;
    if(el){ el.outerHTML=vdbxFreshBlockHtml(list); vdbxAskDrawings([normalizeImo(list[at].imo)]); }
}
function vdbxFreshDown(ev){ vdbx.freshX=ev&&typeof ev.clientX==='number'?ev.clientX:null; }
function vdbxFreshUp(ev){
    var x0=vdbx.freshX; vdbx.freshX=null;
    if(x0===null||x0===undefined||!ev||typeof ev.clientX!=='number')return;
    var dx=ev.clientX-x0; if(Math.abs(dx)>=40)vdbxFreshGo(dx<0?1:-1);
}
function vdbxBarHtml(){
    var mode=vdbxMode(), b=function(key,label){ return '<button type="button" data-qa="vdbx-mode-'+key+'" aria-pressed="'+(mode===key?'true':'false')+'" onclick="vdbxSetMode(\''+key+'\')">'+esc(label)+'</button>'; };
    return '<div class="vdbx-tools"><div class="vdbx-toggle" role="group" aria-label="'+escAttr(rvText('Вид','View'))+'">'+b('raid',rvText('Рейд','Roadstead'))+b('cabin',rvText('Каюта','Cabin'))+'</div></div>';
}
// keepBar: the name is being typed - only the ships are drawn again, the bar keeps its place
function vdbxStagePaint(keepBar){
    if(typeof document==='undefined'||!document.getElementById)return;
    var host=document.getElementById('vdbx-stage'); if(!host)return;
    var mode=vdbxMode(), items=typeof vdbRecentItems!=='undefined'&&Array.isArray(vdbRecentItems)?vdbRecentItems:[];
    ['vdbx-cols','mobile-vdb-list'].forEach(function(id){ var el=document.getElementById(id); if(el&&el.setAttribute)el.setAttribute('data-view',mode); });
    var body=host.querySelector?host.querySelector('#vdbx-body'):null;
    if(!keepBar||!body){ host.innerHTML=vdbxBarHtml()+'<div id="vdbx-body"></div>'; body=host.querySelector?host.querySelector('#vdbx-body'):null; }
    if(!body)return;
    body.innerHTML=mode==='raid'?(vdbx.loading?'<div class="vdbx-scene vdbx-scene-wait" data-amp="8" style="background:'+VDBX_SKY[4]+'">'+vdbxSeaHtml(false)+'<p class="vdbx-none">'+esc(rvText('Читаю рейд…','Reading the roadstead…'))+'</p>'+vdbxSeaHtml(true)+'</div>':vdbxRaidHtml(items)):'';
    if(mode==='raid'){ vdbxAskDrawings(vdbxShown(items).map(function(x){ return normalizeImo(x.imo); })); vdbxRun(); }
}
// on a computer the opened ship takes the place of the roadstead; «На рейд» brings the roadstead back where it was
function vdbxCardOpened(open){
    if(typeof document==='undefined'||!document.getElementById)return;
    var cols=document.getElementById('vdbx-cols'); if(cols&&cols.setAttribute)cols.setAttribute('data-open',open?'1':'0');
    vdbxRun();
}
function vdbxBack(){
    var result=document.getElementById('vdb-result'); if(result)result.innerHTML='';
    var input=document.getElementById('vdb-imo-input'); if(input)input.value='';
    if(vdbx.q){ vdbx.q=''; if(typeof vdbRecentPaint==='function')vdbRecentPaint(); }
    try{ vesselDbPendingImo=''; }catch(e){}
    vdbxCardOpened(false);
}
// ---- the card ----
function vdbxMarkRows(data){
    var epoch=typeof vdbCurrentEpoch==='function'?vdbCurrentEpoch(data):null, by={};
    ((epoch&&epoch.section_breakdown)||[]).forEach(function(r){
        // case 986: out of 5 - a mark the server sends out of 10 is halved here, once
        var v=r&&r.avg10!==undefined&&r.avg10!==null?Number(r.avg10)/2:Number(r&&r.avg);
        if(r&&VDBX_NAMES[r.id]&&isFinite(v)&&v>=0.5&&v<=5)by[r.id]=v;
    });
    return by;
}
function vdbxMarkName(id,sub){ var n=VDBX_NAMES[id]; return vdbxRu()?n[sub?3:1]:n[sub?2:0]; }
function vdbxScoreLine(data){
    var n=Number(data.average_overall), count=Number(data.review_count||0);
    if(!(isFinite(n)&&n>0&&data.average_overall!==null&&data.average_overall!==''))return vdbxNoRating();
    return rvText('В среднем '+vdbxFive(n)+' из 5, '+vdbxReviews(count)+(count<3?', пока мало для вывода':''),'On average '+vdbxFive(n)+' out of 5, '+vdbxReviews(count)+(count<3?', too few to conclude':''));
}
function vdbxMinDetail(data){ var p=data.reviews&&data.reviews.privacy, n=Number(p&&p.rating_confident_min_reviews); return isFinite(n)&&n>0?n:3; }
function vdbxMinText(data){ var p=data.reviews&&data.reviews.privacy, n=Number(p&&p.text_excerpt_min_reviews); return isFinite(n)&&n>0?n:5; }
function vdbxPaneMarks(data){
    var by=vdbxMarkRows(data), main=VDBX_MAIN.filter(function(id){ return by[id]!==undefined; }), rest=VDBX_REST.filter(function(id){ return by[id]!==undefined; });
    var count=Number(data.review_count||0), h='<div class="vdbx-marks" data-qa="vdbx-marks"><div>';
    if(main.length){
        h+='<div class="vdbx-main" data-qa="vdbx-main">';
        main.forEach(function(id){ h+='<div data-qa="vdbx-main-'+id+'"><strong>'+esc(vdbxFive(by[id]))+'</strong><span class="vdbx-main-name">'+esc(vdbxMarkName(id))+'</span><span class="vdbx-main-sub">'+esc(vdbxMarkName(id,true))+'</span></div>'; });
        h+='</div>';
    }
    h+='<p class="vdbx-score" data-qa="vdbx-score">'+esc(vdbxScoreLine(data))+'</p></div><div>';
    if(rest.length){
        h+='<ul class="vdbx-bars" data-qa="vdbx-bars">';
        rest.forEach(function(id){ h+='<li data-qa="vdbx-bar-'+id+'"><span>'+esc(vdbxMarkName(id))+'</span><span class="vdbx-bar" aria-hidden="true"><i style="width:'+Math.round(by[id]*20)+'%"></i></span><strong>'+esc(vdbxFive(by[id]))+'</strong></li>'; });
        h+='</ul>';
    }
    if(!main.length&&!rest.length){
        h+='<p class="vdbx-few" data-qa="vdbx-few">'+esc(count?rvText('Подробные оценки появятся, когда рассказов о контракте будет '+vdbxMinDetail(data)+'.','Detailed marks appear when there are '+vdbxMinDetail(data)+' contract reviews.')
            :rvText('Первый отзыв может оставить моряк, который здесь работал.','The first review can be left by a seafarer who worked here.'))+'</p>';
    }
    return h+'</div></div>';
}
function vdbxDots(count,total){
    if(total>24)return '<span class="vdbx-dots-n">'+esc(count+rvText(' из ',' of ')+total)+'</span>';
    var h=''; for(var i=0;i<total;i++)h+='<i class="'+(i<count?'on':'')+'"></i>';
    return '<span class="vdbx-dots" role="img" aria-label="'+escAttr(count+rvText(' из ',' of ')+total)+'">'+h+'</span>';
}
function vdbxPaneCrew(data){
    var reviews=data.reviews||{}, total=Number(data.review_count||0), rows=[], h='<div class="vdbx-crew" data-qa="vdbx-crew"><div>';
    (reviews.good_flag_prevalence||[]).concat(reviews.warning_flag_prevalence||[]).slice(0,8).forEach(function(f){
        var c=Number(f&&f.count); if(!f||!f.flag)return;
        if(!(isFinite(c)&&c>0))c=Math.round(Number(f.pct||0)*total);
        if(c>0&&total>0)rows.push([typeof vrevFlagLabel==='function'?vrevFlagLabel(f.flag):String(f.flag),Math.min(c,total)]);
    });
    rows.forEach(function(r){ h+='<div class="vdbx-dot-row" data-qa="vdbx-flag"><span>'+esc(r[0])+'</span>'+vdbxDots(r[1],total)+'</div>'; });
    if(rows.length)h+='<p class="vdbx-note">'+esc(rvText('Одна точка — один человек, который здесь работал','One dot is one person who worked here'))+'</p>';
    else h+='<p class="vdbx-note" data-qa="vdbx-flags-none">'+esc(rvText('Меток от экипажей пока нет.','No marks from crews yet.'))+'</p>';
    h+='</div><div class="vdbx-quotes">';
    var quotes=[];
    (reviews.recent_excerpts||[]).forEach(function(x){ ['best_thing','worst_thing','advice'].forEach(function(k){ var t=String((x&&x[k])||'').trim(); if(t&&quotes.length<4)quotes.push(t); }); });
    quotes.forEach(function(t){ h+='<p class="vdbx-quote" data-qa="vdbx-quote">'+esc(t)+'</p>'; });
    if(!quotes.length){
        var left=vdbxMinText(data)-total;
        h+='<p class="vdbx-quote vdbx-locked" data-qa="vdbx-locked">'+esc(left>0?rvText('Ещё '+vdbxReviews(left)+', и откроются рассказы экипажа. До этого тексты скрыты, чтобы автора нельзя было узнать.','Another '+vdbxReviews(left)+' and the crew stories open. Until then the texts are hidden so that the author cannot be told.')
            :rvText('Рассказов экипажа пока нет.','No crew stories yet.'))+'</p>';
    }
    return h+'</div></div>';
}
// the scene of the opened ship: its drawing on the sea, the sky by its rating - a picture, no words
// Case 993 (owner 24.12.2026: «виден сразу, с пометкой „от экипажа“»): a silhouette the crew of the ship drew through the
// assistant, not checked against a photo, says so next to the drawing.
function vdbxByCrew(data,cls){
    var p=data&&data.profile;
    return p&&p.by==='crew'&&vdbxProfile(p)?'<span class="vdbx-by-crew'+(cls?' '+cls:'')+'" data-qa="vdbx-by-crew">'+esc(rvText('Силуэт от экипажа','Silhouette by the crew'))+'</span>':'';
}
function vdbxCardScene(data){
    var mood=vdbxMood(data.average_overall), loa=vdbxLoa(data.profile);
    return '<div class="vdbx-scene vdbx-scene-one" data-qa="vdbx-card-scene" data-amp="'+VDBX_AMP[mood]+'" style="background:'+VDBX_SKY[mood]+'">'+vdbxSeaHtml(false)
        +'<div class="vdbx-one"><span class="vdbx-ship vdbx-ship-big" data-ship="1" data-mood="'+(mood||4)+'" style="width:'+Math.round(28+loa*0.2)+'%">'+vdbxShipSvg(data.profile)+'</span></div>'+vdbxSeaHtml(true)+vdbxByCrew(data,'vdbx-by-crew-scene')+'</div>';
}
function vdbxHeadShip(data){
    return vdbxProfile(data.profile)?'<span class="vdbx-ship vdbx-ship-head" data-qa="vdbx-head-ship" style="--vdbx-loa:'+(vdbxLoa(data.profile)+2)+'">'+vdbxShipSvg(data.profile)+'</span>'+vdbxByCrew(data,'vdbx-by-crew-head'):'';
}
// [raid-cabin-825:end]

// --- extracted from seafarer dist/index.html:11807-12004 (VESSEL_DB_UI_DEMO_PREVIEW,vesselDbDemoSelectedId,vesselDbDemoAttachOpen,vesselDbDemoMobileStep,vesselDbDemoMobileSelectedId,vesselDbDemoAttachState,vesselDbDemoEnabled,vesselDbDemoFixture,vesselDbDemoSelected,vesselDbDemoKv,vesselDbDemoIdentityMismatch,vesselDbDemoSelect,vesselDbDemoShowAttach,vesselDbDemoCloseAttach,vesselDbDemoAttachPreview,vesselDbDemoHeader,vesselDbDemoResults,vesselDbDemoDetail,vesselDbDemoStateMatrix,vesselDbDemoModal,renderVesselDbDemo,mobileVesselDbDemoSet,mobileVesselDbDemoResult,mobileRenderVesselDbDemoSearch,mobileRenderVesselDbDemoDetail,mobileRenderVesselDbDemoAttach,renderMobileVesselDbDemo) ---
var VESSEL_DB_UI_DEMO_PREVIEW=false;
var vesselDbDemoSelectedId='pacific-aurora';
var vesselDbDemoAttachOpen=false;
var vesselDbDemoMobileStep='search';
var vesselDbDemoMobileSelectedId='pacific-aurora';
var vesselDbDemoAttachState='ready';
function vesselDbDemoEnabled(){
    try{
        if(localStorage.getItem('skipi.vesselDbUiDemo')==='on')return true;
        if(localStorage.getItem('skipi.vesselDbUiDemo')==='off')return false;
    }catch(_){}
    try{
        if(String(location.search||'').indexOf('vessel-db-demo=1')>=0)return true;
    }catch(_){}
    return !!VESSEL_DB_UI_DEMO_PREVIEW;
}
var vesselDbDemoFixture={
    query:'IMO 9837421 / PACIFIC AURORA',
    target:{label:'3/E vacancy SF-2026-014',context:'Seafarer application review',expected_imo:'9837421',expected_mmsi:'538009441',expected_call_sign:'V7A4412',expected_name:'PACIFIC AURORA'},
    results:[
        {id:'pacific-aurora',name:'PACIFIC AURORA',match:'Exact IMO',provenance:'Equasis + AIS',freshness:'Fresh 2h',confidence:98,imo:'9837421',mmsi:'538009441',call_sign:'V7A4412',flag:'Marshall Islands',type:'Bulk carrier',built:'2019',gt:'43,120 GT',dwt:'81,440 t',length:'229.0 m',beam:'32.2 m',risk:'Selected vessel matches IMO, MMSI, call sign and name.',status:'Verified identity'},
        {id:'pacific-aurora-ii',name:'PACIFIC AURORA II',match:'Similar name',provenance:'AIS only',freshness:'Stale 19d',confidence:71,imo:'9837429',mmsi:'538009419',call_sign:'V7B9120',flag:'Liberia',type:'Bulk carrier',built:'2015',gt:'41,880 GT',dwt:'78,100 t',length:'225.4 m',beam:'32.2 m',risk:'Name is close, but IMO and call sign do not match the expected vessel.',status:'Ambiguous'},
        {id:'aurora-pacific',name:'AURORA PACIFIC',match:'Ambiguous',provenance:'Registry',freshness:'Needs verify',confidence:64,imo:'9471120',mmsi:'636018882',call_sign:'D5MT7',flag:'Liberia',type:'Container ship',built:'2012',gt:'50,200 GT',dwt:'61,300 t',length:'294.1 m',beam:'32.3 m',risk:'Words are reversed and identifiers point to another vessel.',status:'Needs review'},
        {id:'pacific-arora',name:'PACIFIC ARORA',match:'Fuzzy typo',provenance:'AIS only',freshness:'Partial',confidence:58,imo:'9837420',mmsi:'538009440',call_sign:'V7A4402',flag:'Panama',type:'General cargo',built:'2008',gt:'12,430 GT',dwt:'18,990 t',length:'149.6 m',beam:'23.0 m',risk:'Typo candidate, but IMO checksum and call sign differ.',status:'Invalid vessel'}
    ],
    sources:[
        ['Equasis','98%','Fresh 2h'],
        ['AIS','93%','Fresh 7m'],
        ['Registry','Locked','Policy-limited'],
        ['Company fleet cache','87%','Synced 1d']
    ],
    states:[
        ['empty','No result yet'],
        ['partial','Record has limited public data'],
        ['stale','Source older than freshness policy'],
        ['offline','Uses last local fixture snapshot'],
        ['redacted','Some fields unavailable in this context'],
        ['locked','Role or license does not open more detail'],
        ['ambiguous','Multiple candidates need operator choice'],
        ['forbidden','Current context cannot attach this vessel'],
        ['invalid-vessel','Identity mismatch blocks attach'],
        ['invalid-context','Target context is missing or incompatible']
    ]
};
function vesselDbDemoSelected(){
    var rows=vesselDbDemoFixture.results;
    return rows.find(function(r){return r.id===vesselDbDemoSelectedId;})||rows[0];
}
function vesselDbDemoKv(label,value){
    return '<div><span>'+esc(label)+'</span><strong>'+esc(value)+'</strong></div>';
}
function vesselDbDemoIdentityMismatch(row){
    var t=vesselDbDemoFixture.target;
    return String(row.imo)!==t.expected_imo||String(row.mmsi)!==t.expected_mmsi||String(row.call_sign)!==t.expected_call_sign||String(row.name)!==t.expected_name;
}
function vesselDbDemoSelect(id){
    vesselDbDemoSelectedId=id||'pacific-aurora';
    vesselDbDemoAttachOpen=false;
    showVesselDatabase();
}
function vesselDbDemoShowAttach(){
    vesselDbDemoAttachOpen=true;
    vesselDbDemoAttachState='ready';
    showVesselDatabase();
}
function vesselDbDemoCloseAttach(){
    vesselDbDemoAttachOpen=false;
    showVesselDatabase();
}
function vesselDbDemoAttachPreview(){
    var row=vesselDbDemoSelected();
    vesselDbDemoAttachState=vesselDbDemoIdentityMismatch(row)?'invalid-vessel':'success';
    showVesselDatabase();
}
function vesselDbDemoHeader(){
    return '<div class="vdb-demo-head">'
        + '<div><h2 class="vdb-demo-title">Ship Database</h2><div class="vdb-demo-sub">Fixture-only preview for Seafarer. Network: none. Real vessel module is not loaded.</div></div>'
        + '<div class="vdb-demo-pills" data-qa="vessel-db-demo-scope-switcher"><span class="vdb-demo-pill live">Public registry</span><span class="vdb-demo-pill">My fleet</span><span class="vdb-demo-pill">Company scope</span><span class="vdb-demo-pill warn">Vacancy context</span><span class="vdb-demo-pill">Live sources</span></div>'
        + '</div>';
}
function vesselDbDemoResults(){
    var f=vesselDbDemoFixture;
    var h='<div class="vdb-demo-panel" data-qa="vessel-db-demo-search-pane">';
    h+='<div class="vdb-demo-pills"><span class="vdb-demo-pill">S</span><span class="vdb-demo-pill">V</span><span class="vdb-demo-pill">A</span><span class="vdb-demo-pill">P</span></div>';
    h+='<div class="vdb-demo-search"><input readonly value="'+escAttr(f.query)+'" aria-label="Find vessel"><button class="btn btn-accent btn-sm" type="button">Find vessel</button></div>';
    h+='<div class="vdb-demo-filters"><span class="vdb-demo-filter">IMO</span><span class="vdb-demo-filter">MMSI</span><span class="vdb-demo-filter">Call sign</span><span class="vdb-demo-filter">Name</span><span class="vdb-demo-filter">Flag</span><span class="vdb-demo-filter">Type</span></div>';
    f.results.forEach(function(row){
        var selected=row.id===vesselDbDemoSelectedId;
        h+='<button type="button" class="vdb-demo-result'+(selected?' selected':'')+'" onclick="vesselDbDemoSelect(\''+jsString(row.id)+'\')" data-qa="vessel-db-demo-result-row" data-vessel-id="'+escAttr(row.id)+'">';
        h+='<span class="vdb-demo-result-top"><span><span class="vdb-demo-result-name">'+esc(row.name)+'</span><span class="vdb-demo-result-meta">'+esc(row.match)+' · '+esc(row.provenance)+' · '+esc(row.freshness)+'</span></span><span class="vdb-demo-score">'+esc(row.confidence)+'%</span></span>';
        h+='</button>';
    });
    h+='<div class="vdb-demo-guardrail" data-qa="vessel-wrong-vessel-guardrail"><strong>Wrong-vessel guardrail</strong><p>Exact IMO stays selected. Similar-name vessels remain visible so a name match cannot silently override IMO, MMSI or call sign.</p></div>';
    h+='</div>';
    return h;
}
function vesselDbDemoDetail(){
    var row=vesselDbDemoSelected();
    var mismatch=vesselDbDemoIdentityMismatch(row);
    var h='<div class="vdb-demo-panel" data-qa="vessel-db-demo-detail-pane">';
    h+='<div class="vdb-demo-detail-head"><div><div class="vdb-demo-vessel">'+esc(row.name)+'</div><div class="vdb-demo-status"><span class="vdb-demo-pill live">'+esc(row.status)+'</span><span class="vdb-demo-pill">IMO '+esc(row.imo)+'</span><span class="vdb-demo-pill">'+esc(row.match)+'</span><span class="vdb-demo-pill">Some fields unavailable</span></div></div><button class="btn btn-accent" type="button" onclick="vesselDbDemoShowAttach()" data-qa="vessel-db-demo-attach-open">Attach to context</button></div>';
    if(mismatch){
        h+='<div class="vdb-demo-guardrail" data-qa="vessel-wrong-vessel-guardrail"><strong>Identity mismatch check</strong><p>'+esc(row.risk)+' Expected: IMO '+esc(vesselDbDemoFixture.target.expected_imo)+' · MMSI '+esc(vesselDbDemoFixture.target.expected_mmsi)+' · call sign '+esc(vesselDbDemoFixture.target.expected_call_sign)+'.</p></div>';
    }
    h+='<div class="vdb-demo-grid">';
    h+='<div class="vdb-demo-section"><h3>Identity</h3><div class="vdb-demo-kv">'+vesselDbDemoKv('IMO',row.imo)+vesselDbDemoKv('MMSI',row.mmsi)+vesselDbDemoKv('Call sign',row.call_sign)+vesselDbDemoKv('Flag',row.flag)+'</div></div>';
    h+='<div class="vdb-demo-section"><h3>Particulars</h3><div class="vdb-demo-kv">'+vesselDbDemoKv('Type',row.type)+vesselDbDemoKv('Built',row.built)+vesselDbDemoKv('Gross tonnage',row.gt)+vesselDbDemoKv('DWT',row.dwt)+vesselDbDemoKv('Length',row.length)+vesselDbDemoKv('Beam',row.beam)+'</div></div>';
    h+='<div class="vdb-demo-section"><h3>Registry-source confidence</h3>';
    vesselDbDemoFixture.sources.forEach(function(src){h+='<div class="vdb-demo-source"><strong>'+esc(src[0])+'</strong><span>'+esc(src[1])+'</span><span>'+esc(src[2])+'</span></div>';});
    h+='</div>';
    h+='<div class="vdb-demo-section vdb-demo-redacted" data-qa="vessel-db-demo-redaction"><h3>Unavailable context</h3><p>Some fields unavailable in this context. The interface does not reveal hidden field names; access depends on home, role, license, tenant and fleet context.</p></div>';
    h+='</div>';
    h+='<div class="vdb-demo-attach" data-qa="vessel-db-demo-attach-preview"><div><strong>Attach preview: '+esc(vesselDbDemoFixture.target.label)+'</strong><div class="vdb-demo-result-meta">Creates a Seafarer-owned association. Vessel source remains read-only.</div></div><span class="vdb-demo-pill '+(mismatch?'warn':'live')+'">'+(mismatch?'invalid-vessel':'ready')+'</span></div>';
    h+=vesselDbDemoStateMatrix();
    h+='</div>';
    return h;
}
function vesselDbDemoStateMatrix(){
    var h='<div class="vdb-demo-state-grid" data-qa="vessel-db-demo-state-matrix">';
    vesselDbDemoFixture.states.forEach(function(state){
        h+='<div class="vdb-demo-state" data-state="'+escAttr(state[0])+'"><strong>'+esc(state[0])+'</strong><span>'+esc(state[1])+'</span></div>';
    });
    h+='</div>';
    return h;
}
function vesselDbDemoModal(){
    if(!vesselDbDemoAttachOpen)return '';
    var row=vesselDbDemoSelected();
    var mismatch=vesselDbDemoIdentityMismatch(row);
    var state=vesselDbDemoAttachState;
    return '<div class="vdb-demo-modal" data-qa="vessel-db-demo-attach-modal">'
        + '<div class="vdb-demo-modal-card"><div class="vdb-demo-detail-head"><div><div class="vdb-demo-vessel" style="font-size:22px;">Confirm attachment</div><div class="vdb-demo-sub">Creates a Seafarer-owned association. Vessel source remains read-only.</div></div><span class="vdb-demo-pill '+(state==='success'?'live':(state==='ready'?'':'warn'))+'">'+esc(state)+'</span></div>'
        + '<div class="vdb-demo-confirm-row"><div class="vdb-demo-confirm-box"><span>Vessel</span><strong>'+esc(row.name)+'</strong><div class="vdb-demo-result-meta">IMO '+esc(row.imo)+' · MMSI '+esc(row.mmsi)+' · '+esc(row.call_sign)+'</div></div><div class="vdb-demo-confirm-box"><span>Target context</span><strong>'+esc(vesselDbDemoFixture.target.label)+'</strong><div class="vdb-demo-result-meta">'+esc(vesselDbDemoFixture.target.context)+'</div></div></div>'
        + '<div class="vdb-demo-guardrail" data-qa="vessel-wrong-vessel-guardrail"><strong>Identity mismatch check</strong><p>'+(mismatch?esc(row.risk):'IMO, MMSI, call sign and name match the expected target vessel.')+' Failure states remain typed: invalid-vessel, invalid-context, forbidden, ambiguous, offline queued.</p></div>'
        + '<div class="vdb-demo-modal-actions"><button class="btn btn-outline" type="button" onclick="vesselDbDemoCloseAttach()">Cancel</button><button class="btn btn-accent" type="button" onclick="vesselDbDemoAttachPreview()" data-qa="vessel-db-demo-attach-confirm">Attach</button></div></div></div>';
}
function renderVesselDbDemo(){
    var h='<div class="vdb-demo" data-qa="vessel-db-demo" data-demo-fixture="true" data-network="none">';
    h+=vesselDbDemoHeader();
    h+='<div class="vdb-demo-shell">'+vesselDbDemoResults()+vesselDbDemoDetail()+'</div>';
    h+=vesselDbDemoModal();
    h+='</div>';
    return h;
}
function mobileVesselDbDemoSet(step,id){
    vesselDbDemoMobileStep=step||'search';
    if(id)vesselDbDemoMobileSelectedId=id;
    vesselDbDemoSelectedId=vesselDbDemoMobileSelectedId;
    renderMobileVesselDbDemo();
}
function mobileVesselDbDemoResult(row){
    var selected=row.id===vesselDbDemoMobileSelectedId;
    return '<button class="mobile-vdb-demo-card '+(selected?'selected':'')+'" type="button" onclick="mobileVesselDbDemoSet(\'detail\',\''+jsString(row.id)+'\')" data-qa="vessel-db-demo-result-row"><div class="mobile-row"><div style="min-width:0;flex:1;"><div class="mobile-vdb-demo-title">'+mobileEsc(row.name)+'</div><div class="mobile-vdb-demo-meta">'+mobileEsc(row.match+' · '+row.provenance+' · '+row.freshness)+'</div><div class="mobile-vdb-demo-meta">IMO '+mobileEsc(row.imo)+' · MMSI '+mobileEsc(row.mmsi)+' · '+mobileEsc(row.call_sign)+'</div></div><span class="mobile-pill '+(selected?'ok':'')+'">'+mobileEsc(row.confidence+'%')+'</span></div></button>';
}
function mobileRenderVesselDbDemoSearch(){
    var f=vesselDbDemoFixture;
    var h='<div data-qa="vessel-db-demo-mobile" data-network="none">';
    h+='<div class="mobile-card"><div class="mobile-row"><div style="min-width:0;"><div class="mobile-card-title">Find vessel</div><div class="mobile-card-sub">Fixture-only Ship Database preview. Network: none.</div></div><span class="mobile-pill ok">Live</span></div></div>';
    h+='<div class="mobile-card"><div class="mobile-field"><label>Search</label><div class="mobile-vessel-search"><input readonly value="'+mobileEsc(f.query)+'"><button class="btn btn-accent" type="button" onclick="mobileVesselDbDemoSet(\'detail\',\'pacific-aurora\')">Open</button></div></div><div class="mobile-filter-row"><span class="mobile-filter-chip active">Public registry</span><span class="mobile-filter-chip">Company scope</span><span class="mobile-filter-chip">Broker view</span></div></div>';
    f.results.slice(0,3).forEach(function(row){h+=mobileVesselDbDemoResult(row);});
    h+='<div class="mobile-vdb-demo-guard" data-qa="vessel-wrong-vessel-guardrail"><strong>Wrong-vessel guardrail</strong><br>Similar-name vessels stay visible until IMO, MMSI and call sign match.</div>';
    h+='</div>';
    return h;
}
function mobileRenderVesselDbDemoDetail(){
    var row=vesselDbDemoFixture.results.find(function(r){return r.id===vesselDbDemoMobileSelectedId;})||vesselDbDemoFixture.results[0];
    var mismatch=vesselDbDemoIdentityMismatch(row);
    var h='<div data-qa="vessel-db-demo-mobile-detail" data-network="none">';
    h+='<button class="btn btn-outline btn-sm" type="button" onclick="mobileVesselDbDemoSet(\'search\')" style="margin-bottom:10px;">Back</button>';
    h+='<div class="mobile-card"><div class="mobile-row"><div style="min-width:0;"><div class="mobile-card-title">'+mobileEsc(row.name)+'</div><div class="mobile-card-sub">IMO '+mobileEsc(row.imo)+' · '+mobileEsc(row.status)+'</div></div><span class="mobile-pill '+(mismatch?'warn':'ok')+'">'+mobileEsc(mismatch?'Needs review':'Verified')+'</span></div></div>';
    if(mismatch)h+='<div class="mobile-vdb-demo-guard" data-qa="vessel-wrong-vessel-guardrail">'+mobileEsc(row.risk)+'</div>';
    h+='<div class="mobile-vdb-demo-card"><div class="mobile-card-title">Some fields unavailable</div><div class="mobile-card-sub">Some fields unavailable in this context.</div></div>';
    h+='<div class="mobile-vdb-demo-card"><div class="vdb-demo-kv">'+vesselDbDemoKv('IMO',row.imo)+vesselDbDemoKv('MMSI',row.mmsi)+vesselDbDemoKv('Flag',row.flag)+vesselDbDemoKv('Type',row.type)+vesselDbDemoKv('DWT',row.dwt)+vesselDbDemoKv('Built',row.built)+'</div></div>';
    h+='<div class="mobile-vdb-demo-card"><div class="mobile-card-title">Source confidence</div>';
    vesselDbDemoFixture.sources.forEach(function(src){h+='<div class="vdb-demo-source"><strong>'+mobileEsc(src[0])+'</strong><span>'+mobileEsc(src[1])+'</span><span>'+mobileEsc(src[2])+'</span></div>';});
    h+='</div>';
    h+='<button class="mobile-primary-action" type="button" onclick="mobileVesselDbDemoSet(\'attach\',\''+jsString(row.id)+'\')"><span class="mobile-action-icon">&#10003;</span><span class="mobile-action-copy"><span class="mobile-action-title">Attach to context</span><span class="mobile-action-sub">Open explicit confirmation with typed outcomes.</span></span></button>';
    h+='</div>';
    return h;
}
function mobileRenderVesselDbDemoAttach(){
    var row=vesselDbDemoFixture.results.find(function(r){return r.id===vesselDbDemoMobileSelectedId;})||vesselDbDemoFixture.results[0];
    var mismatch=vesselDbDemoIdentityMismatch(row);
    var h='<div data-qa="vessel-db-demo-mobile-attach" data-network="none">';
    h+='<button class="btn btn-outline btn-sm" type="button" onclick="mobileVesselDbDemoSet(\'detail\')" style="margin-bottom:10px;">Back</button>';
    h+='<div class="mobile-card"><div class="mobile-card-title">Confirm attachment</div><div class="mobile-card-sub">Seafarer-owned link. Read-only source.</div></div>';
    h+='<div class="mobile-vdb-demo-card"><div class="mobile-card-title">'+mobileEsc(row.name)+'</div><div class="mobile-vdb-demo-meta">IMO '+mobileEsc(row.imo)+' · MMSI '+mobileEsc(row.mmsi)+' · '+mobileEsc(row.call_sign)+'</div></div>';
    h+='<div class="mobile-vdb-demo-card"><div class="mobile-card-title">'+mobileEsc(vesselDbDemoFixture.target.label)+'</div><div class="mobile-vdb-demo-meta">'+mobileEsc(vesselDbDemoFixture.target.context)+'</div></div>';
    h+='<div class="mobile-vdb-demo-guard" data-qa="vessel-wrong-vessel-guardrail">'+mobileEsc(mismatch?row.risk:'IDs match. Typed outcomes are shown below.')+'</div>';
    h+='<div class="mobile-vdb-demo-card"><div class="mobile-card-title">State matrix</div>'+vesselDbDemoStateMatrix()+'</div>';
    h+='<div class="mobile-actions"><button class="btn btn-outline mobile-grow" type="button" onclick="mobileVesselDbDemoSet(\'detail\')">Cancel</button><button class="btn btn-accent mobile-grow" type="button" onclick="showToast(\''+(mismatch?'invalid-vessel':'Attach success')+'\',\''+(mismatch?'warn':'success')+'\')">Attach</button></div>';
    h+='</div>';
    return h;
}
function renderMobileVesselDbDemo(){
    var h=vesselDbDemoMobileStep==='attach'?mobileRenderVesselDbDemoAttach():(vesselDbDemoMobileStep==='detail'?mobileRenderVesselDbDemoDetail():mobileRenderVesselDbDemoSearch());
    mobileMainHtml(h);
}

// --- extracted from seafarer dist/index.html:12007-12009 (findJobById) ---
function findJobById(vacancyId){
    return (lastJobsItems||[]).find(function(x){return x.id===vacancyId;})||null;
}

// --- extracted from seafarer dist/index.html:12011-12032 (renderVesselDbJobContext) ---
function renderVesselDbJobContext(){
    var ctx=vesselDbJobContext;
    if(!ctx)return '';
    if(ctx.source==='experience'){
        var evessel=ctx.vessel_name||('IMO '+ctx.imo);
        return '<div class="vdb-context">'
            + '<div><div class="vdb-context-title">Opened from Sea Service</div>'
            + '<div class="vdb-context-meta">'+esc(evessel)+' · review the vessel database record, then return to your contract.</div></div>'
            + '<div style="display:flex;gap:8px;flex-wrap:wrap;">'
            + '<button class="btn btn-accent btn-sm" onclick="returnToExperienceFromVessel()">Back to sea service</button>'
            + '</div></div>';
    }
    if(ctx.source!=='jobs')return '';
    var title=ctx.title||'Job vacancy';
    var vessel=ctx.vessel_name||('IMO '+ctx.imo);
    return '<div class="vdb-context">'
        + '<div><div class="vdb-context-title">Opened from Jobs: '+esc(title)+'</div>'
        + '<div class="vdb-context-meta">'+esc(vessel)+' · review the vessel, then return to the vacancy to apply or continue the conversation.</div></div>'
        + '<div style="display:flex;gap:8px;flex-wrap:wrap;">'
        + '<button class="btn btn-accent btn-sm" onclick="returnToJobFromVessel()">Back to vacancy</button>'
        + '</div></div>';
}

// --- extracted from seafarer dist/index.html:12034-12040 (returnToJobFromVessel) ---
function returnToJobFromVessel(){
    var vacancyId=vesselDbJobContext&&vesselDbJobContext.vacancyId;
    showView('jobs');
    if(vacancyId){
        setTimeout(function(){focusJobCard(vacancyId);},350);
    }
}

// --- extracted from seafarer dist/index.html:12042-12048 (returnToExperienceFromVessel) ---
function returnToExperienceFromVessel(){
    var entryId=vesselDbJobContext&&vesselDbJobContext.entryId;
    showView('experience');
    if(entryId){
        setTimeout(function(){focusWorkEntry(entryId);},350);
    }
}

// --- extracted from seafarer dist/index.html:12050-12056 (focusWorkEntry) ---
function focusWorkEntry(entryId){
    var el=document.getElementById('work-card-'+entryId);
    if(!el)return;
    el.scrollIntoView({block:'center',behavior:'smooth'});
    el.style.boxShadow='0 0 0 3px var(--accent-bg2)';
    setTimeout(function(){el.style.boxShadow='';},1800);
}

// --- extracted from seafarer dist/index.html:12058-12064 (focusJobCard) ---
function focusJobCard(vacancyId){
    var el=document.getElementById('vac-card-'+vacancyId);
    if(!el)return;
    el.scrollIntoView({block:'center',behavior:'smooth'});
    el.style.boxShadow='0 0 0 3px var(--accent-bg2)';
    setTimeout(function(){el.style.boxShadow='';},1800);
}

// --- extracted from seafarer dist/index.html:12066-12125 (lookupVesselByImo,showVesselDatabase) ---
async function lookupVesselByImo(force){
    var input=document.getElementById('vdb-imo-input');
    var result=document.getElementById('vdb-result');
    var btn=document.getElementById('vdb-search-btn');
    if(!input||!result)return;
    var imo=normalizeImo(input.value);
    if(!imo){
        result.innerHTML='<div class="sea-lock"><h3>Enter a valid IMO number</h3><p>IMO must contain exactly 7 digits.</p></div>';
        input.focus();
        return;
    }
    input.value=imo;
    if(btn)btn.disabled=true;
    result.innerHTML='<div class="sea-lock"><h3>Searching IMO '+esc(imo)+'</h3><p>Reading the vessel database...</p></div>';
    try{
        var entry=await fetchVesselReviewProjection(imo,!!force);
        if(typeof vdbxCardOpened==='function')vdbxCardOpened(true);
        if(entry.status==='ok'&&entry.payload){
            result.innerHTML=renderVesselDbSummary(entry.payload);
            if(typeof vdbxRun==='function')vdbxRun();
        }else if(entry.status==='not_found'){
            result.innerHTML='<div class="sea-lock"><h3>No vessel found</h3><p>Skipi does not have a public record for IMO '+esc(imo)+' yet.</p></div>'
                +(typeof charteringVesselBlock==='function'?charteringVesselBlock(imo,null):'');
        }else{
            result.innerHTML='<div class="sea-lock"><h3>Vessel database unavailable</h3><p>'+esc(entry.error||'Network error')+'</p></div>'
                +(typeof charteringVesselBlock==='function'?charteringVesselBlock(imo,null):''); // the account's own set does not depend on the shared base
        }
        try{result.scrollIntoView({behavior:'smooth',block:'start'});}catch(e){}
    }finally{
        if(btn)btn.disabled=false;
    }
}
async function showVesselDatabase(){
    if(typeof charteringVesselRole==='function'&&charteringVesselRole())return charteringShowVesselDb(); // tasks/039
    if(vesselDbDemoEnabled()){
        document.getElementById('scr-content').innerHTML=renderVesselDbDemo();
        show('scr-content');updateTabs('Vessel DB');
        return;
    }
    var visitCount=noteVesselDbVisit();
    var reviewStats=await loadVesselReviewContributionStats();
    window._vesselReviewStats=reviewStats;
    // Case 825: one field finds a ship - a name narrows the roadstead while it is typed, seven digits open the ship by its IMO.
    var h='<div class="vdb-lookup-shell vdbx-shell">';
    h+=renderVesselDbJobContext();
    h+='<div class="vdb-lookup-row">';
    h+='<div class="field"><label>'+esc(rvText('Название или номер ИМО','Name or IMO number'))+'</label><input id="vdb-imo-input" maxlength="40" placeholder="'+escAttr(rvText('Найти судно','Find a vessel'))+'" oninput="vdbxQuery(this.value)" onkeydown="if(event.key===\'Enter\')vdbxSearch()"></div>';
    h+='<button class="btn btn-accent" id="vdb-search-btn" onclick="vdbxSearch()">Search</button>';
    h+='</div>';
    h+='<div class="vdbx-cols" id="vdbx-cols" data-view="'+vdbxMode()+'" data-open="0"><div class="vdbx-left"><div id="vdbx-stage" data-qa="vdbx-stage"></div>';
    h+='<div id="vdb-recent-reviews" style="margin-bottom:12px;"></div></div>';
    h+='<div class="vdb-result" id="vdb-result"></div></div>';
    h+=renderVesselDbReviewNudge(reviewStats,visitCount);
    h+='</div>';
    document.getElementById('scr-content').innerHTML=h;show('scr-content');updateTabs('База судов');
    loadRecentVesselReviews();
    setTimeout(function(){
        var input=document.getElementById('vdb-imo-input');
        var pending=normalizeImo(vesselDbPendingImo||(vesselDbJobContext&&vesselDbJobContext.imo)||'');
        if(input&&pending){
            input.value=pending;
            lookupVesselByImo(false);
            return;
        }
        if(input)input.focus();
    },0);
}

// --- extracted from seafarer dist/index.html:12718-12739 (hydrateVesselReviews) ---
async function hydrateVesselReviews(entries){
    var imos={};
    (entries||[]).forEach(function(row){
        var imo=normalizeImo(row.imo);
        if(!imo)return;
        imos[imo]=true;
        var host=document.getElementById('vrev-'+row.id);
        if(host)host.innerHTML=renderVesselReviewLoading();
        var ratingHost=document.getElementById('exp-vdb-'+row.id);
        if(ratingHost)ratingHost.innerHTML=renderExperienceVesselRating(null,imo,row.id,row.vessel_name||'');
    });
    Object.keys(imos).forEach(function(imo){
        fetchVesselReviewProjection(imo,false).then(function(entry){
            document.querySelectorAll('[data-vrev-imo="'+imo+'"]').forEach(function(host){
                host.innerHTML=renderVesselReviewProjection(entry,imo);
            });
            document.querySelectorAll('[data-exp-vdb-imo="'+imo+'"]').forEach(function(host){
                host.innerHTML=renderExperienceVesselRating(entry,imo,host.dataset.expVdbEntry||'',host.dataset.expVdbVessel||'');
            });
        }).catch(function(e){logError('vessel_reviews:'+imo,e);});
    });
}

// --- extracted from seafarer dist/index.html:14194-14215 (openVesselFromJob) ---
function openVesselFromJob(vacancyId){
    var v=findJobById(vacancyId);
    if(!v){
        showToast('Vacancy not found in the current Jobs list','error');
        return;
    }
    var imo=normalizeImo(v.vessel_imo);
    if(!imo){
        showToast('This vacancy does not include a valid IMO number, so Skipi Seafarer cannot open the vessel database. Ask the crewing for the vessel IMO before applying.','warn');
        return;
    }
    vesselDbPendingImo=imo;
    vesselDbJobContext={
        source:'jobs',
        vacancyId:v.id,
        imo:imo,
        title:v.title || (v.rank+' · '+v.vessel_type),
        vessel_name:jobsVesselDisplayName(v),
        reply_to:v.reply_to||''
    };
    showView('vessels',{fromJob:true});
}

// --- extracted from seafarer dist/index.html:14217-14240 (openVesselFromExperience) ---
async function openVesselFromExperience(entryId, imo, vesselName){
    var target=normalizeImo(imo);
    if(!target){
        showToast('This Sea Service entry needs a valid IMO number to open the vessel database.','warn');
        return;
    }
    var label=String(vesselName||'').trim();
    if(!label){
        try{
            var entries=await invoke('get_work_history')||[];
            var row=entries.find(function(e){return e&&e.id===entryId;});
            label=row&&row.vessel_name?row.vessel_name:('IMO '+target);
        }catch(_){label='IMO '+target;}
    }
    vesselDbPendingImo=target;
    vesselDbJobContext={
        source:'experience',
        entryId:entryId||'',
        imo:target,
        title:'Sea Service',
        vessel_name:label
    };
    showView('vessels',{fromExperience:true});
}

