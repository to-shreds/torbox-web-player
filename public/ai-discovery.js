export const AI_ENDPOINT='https://stremio-web-ai.vercel.app/api/discover';
const KEY='torbox-ai-preferences-v1',ACCESS_KEY='torbox-ai-access-v1';
const FALLBACKS=['gpt-4.1-mini','gpt-4.1-nano','gpt-4o-mini'];
const DEFAULTS=Object.freeze({enabled:true,freeOnly:false,count:8,fallbackModel:FALLBACKS[0],includeHistory:false,includeWatchlist:false,excludeWatched:false});
const safeStore=name=>{try{return globalThis[name]}catch{return null}};
const clean=(v,max)=>typeof v==='string'?v.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,max):'';
const viewerKey=v=>/^viewer-[12]$/.test(v||'')?v:'viewer-1';
const tokenValid=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{24,128}$/.test(v);
const read=(store,key)=>{try{return store?.getItem(key)||''}catch{return''}};
const save=(store,key,value)=>{try{store?.setItem(key,value)}catch{}};
const remove=(store,key)=>{try{store?.removeItem(key)}catch{}};
export function normalizeAiPreferences(raw={}){
  return {enabled:raw?.enabled!==false,freeOnly:raw?.freeOnly===true,count:[4,6,8,10,12].includes(Number(raw?.count))?Number(raw.count):8,fallbackModel:FALLBACKS.includes(raw?.fallbackModel)?raw.fallbackModel:FALLBACKS[0],includeHistory:raw?.includeHistory===true,includeWatchlist:raw?.includeWatchlist===true,excludeWatched:raw?.excludeWatched===true};
}
function prefsMap(store){try{const v=JSON.parse(read(store,KEY)||'{}');return v&&typeof v==='object'&&!Array.isArray(v)?v:{}}catch{return{}}}
export function aiPreferences(viewer,store=safeStore('localStorage')){return normalizeAiPreferences(prefsMap(store)[viewerKey(viewer)]||DEFAULTS)}
function setPrefs(viewer,prefs,store=safeStore('localStorage')){const map=prefsMap(store);map[viewerKey(viewer)]=normalizeAiPreferences(prefs);save(store,KEY,JSON.stringify(map))}
function accessToken(){for(const store of [safeStore('sessionStorage'),safeStore('localStorage')]){const v=read(store,ACCESS_KEY);if(tokenValid(v))return v}return''}
function forgetToken(){for(const store of [safeStore('sessionStorage'),safeStore('localStorage')])remove(store,ACCESS_KEY)}
function rememberToken(token,remember){if(!tokenValid(token))return;forgetToken();save(safeStore(remember?'localStorage':'sessionStorage'),ACCESS_KEY,token)}
const normTitle=v=>clean(v,250).normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const firstYear=v=>Number(String(v??'').match(/\b(?:18|19|20)\d{2}\b/)?.[0]||0);
export function validSuggestion(row){return !!(row&&clean(row.title,180)&&['movie','series'].includes(row.type)&&Number.isInteger(row.year)&&row.year>=1870&&row.year<=new Date().getUTCFullYear()+5)}
export function catalogIdentityMatches(row,meta){
  return validSuggestion(row)&&!!meta&&meta.type===row.type&&/^tt[0-9]{5,12}$/.test(meta.id||'')&&normTitle(meta.name)===normTitle(row.title)&&firstYear(meta.year)===row.year;
}
export async function resolveSuggestion(row,api,signal){
  if(!validSuggestion(row)||signal?.aborted)return null;
  const options={signal,background:true,restoreSession:false};
  if(/^tt[0-9]{5,12}$/.test(row.imdbId||'')){
    try{const result=await api('/api/discover/meta?'+new URLSearchParams({type:row.type,id:row.imdbId}),options);if(result?.meta?.id===row.imdbId&&catalogIdentityMatches(row,result.meta))return result.meta}catch{}
  }
  if(signal?.aborted)return null;
  try{
    const result=await api('/api/discover/catalog?'+new URLSearchParams({type:row.type,q:row.title,skip:'0',feed:'popular'}),options);
    const matches=(Array.isArray(result?.metas)?result.metas:[]).filter(meta=>catalogIdentityMatches(row,meta));
    const unique=[...new Map(matches.map(meta=>[meta.id,meta])).values()];
    return unique.length===1?unique[0]:null;
  }catch{return null}
}
export async function verifySuggestions(rows,api,signal,onProgress=()=>{}){
  const input=(Array.isArray(rows)?rows:[]).slice(0,12),results=new Array(input.length);let next=0,done=0;
  async function worker(){while(!signal?.aborted&&next<input.length){const i=next++;const row=input[i],meta=await resolveSuggestion(row,api,signal);if(signal?.aborted)return;if(meta)results[i]={meta,reason:clean(row.reason,260)};onProgress(++done,input.length)}}
  await Promise.all(Array.from({length:Math.min(3,input.length)},()=>worker()));
  if(signal?.aborted)return[];
  return [...new Map(results.filter(Boolean).map(row=>[row.meta.type+':'+row.meta.id,row])).values()];
}
function titleLabel(row){return clean(row?.name||row?.title,135)+(row?.year?' ('+clean(String(row.year),20)+')':'')}
export function buildAiInput(query,prefs,context=[],recent=[],watchlist=[]){
  const p=normalizeAiPreferences(prefs),history=(Array.isArray(recent)?recent:[]).filter(r=>r?.title),watch=(Array.isArray(watchlist)?watchlist:[]).filter(r=>r?.name);
  const unique=values=>[...new Set(values.filter(Boolean))].slice(0,20);
  return {query:clean(query,1000),count:p.count,freeOnly:p.freeOnly,fallbackModel:p.fallbackModel,context:context.slice(-2).map(row=>({query:clean(row.query,300),titles:(row.titles||[]).slice(0,12).map(v=>clean(v,130))})),preferences:unique([...(p.includeWatchlist?watch.map(r=>'Saved: '+titleLabel(r)):[]),...(p.includeHistory?history.map(r=>'Recently watched: '+titleLabel(r)):[])]),exclude:p.excludeWatched?unique(history.filter(r=>r.completed).map(titleLabel)):[]};
}
const ERRORS={AI_PAUSED:'Private AI requests are paused in the routing dashboard.',AI_ACCESS_REQUIRED:'The AI access code was not accepted. Enter it again.',AI_RATE_LIMITED:'Too many AI requests. Wait a moment and try again.',FREE_UNAVAILABLE:'Free models are temporarily unavailable. Try again later, or enable the optional 1min.AI fallback.',FREE_COST_GUARD:'A non-free OpenRouter response was rejected. Try again later.',AI_UNAVAILABLE:'Both AI providers are temporarily unavailable. Normal search still works.',INVALID_REQUEST:'Enter a movie or TV question.'};
export async function requestAi(input,token,{signal,fetchFn=fetch}={}){
  if(token&&!tokenValid(token))throw Object.assign(new Error('Enter a valid fallback access code, or leave it blank.'),{code:'AI_ACCESS_REQUIRED'});
  const paid=!!token&&input.freeOnly!==true;
  const response=await fetchFn(AI_ENDPOINT,{method:'POST',mode:'cors',credentials:'omit',redirect:'error',cache:'no-store',headers:{...(paid?{Authorization:'Bearer '+token}:{}),'Content-Type':'application/json'},body:JSON.stringify({...input,freeOnly:!paid,routingVersion:1}),signal});
  let data;try{data=await response.json()}catch{throw new Error('AI service is temporarily unavailable. Normal search still works.')}
  if(!response.ok){const code=typeof data?.error==='string'?data.error:'';throw Object.assign(new Error(ERRORS[code]||'AI service is temporarily unavailable. Normal search still works.'),{code})}
  if(!['openrouter','1min','openai'].includes(data?.provider)||typeof data?.message!=='string'||!Array.isArray(data?.titles))throw new Error('AI returned an unreadable response. Try again.');
  return data;
}
export function createAiDiscovery({api,canUse,viewer,posterCard,openTitle,history,watchlist}){
  const $=id=>document.getElementById(id),dialog=$('ai-dialog'),openButton=$('open-ai'),settings=$('ai-settings');
  if(!dialog||!openButton||!settings)return{open(){},refresh(){},reset(){},available(){return false}};
  let controller=null,serial=0,context=[],currentViewer='',working=false,startTime=0,timer=0,phase='';
  const labels={enabled:'ai-enabled',freeOnly:'ai-free-only',count:'ai-count',fallbackModel:'ai-fallback-model',includeHistory:'ai-use-history',includeWatchlist:'ai-use-watchlist',excludeWatched:'ai-exclude-watched'};
  const status=(value,error=false)=>{$('ai-status').textContent=value;$('ai-status').classList.toggle('error',error)};
  const selected=()=>viewerKey(viewer());
  const available=()=>canUse()&&aiPreferences(selected()).enabled;
  const syncSettings=()=>{const p=aiPreferences(selected());for(const [k,id] of Object.entries(labels)){const node=$(id);if(node.type==='checkbox')node.checked=p[k];else node.value=String(p[k])}settings.hidden=!canUse();$('ai-fallback-model').disabled=p.freeOnly};
  const syncAccess=()=>{const has=!!accessToken(),freeOnly=aiPreferences(selected()).freeOnly;$('ai-access-wrap').hidden=has||freeOnly;$('ai-forget-access').hidden=!has;if(has||freeOnly){$('ai-access-code').value='';$('ai-access-wrap').open=false}};
  function setWorking(on){
    working=on;$('ai-submit').disabled=on;$('ai-cancel').hidden=!on;$('ai-query').disabled=on;$('ai-new-chat').disabled=on;
    for(const node of dialog.querySelectorAll('[data-ai-prompt]'))node.disabled=on;
    clearInterval(timer);timer=0;
    if(on){startTime=Date.now();timer=setInterval(()=>status(phase+' · '+Math.floor((Date.now()-startTime)/1000)+'s'),1000)}
  }
  function stop(){serial++;controller?.abort();controller=null;setWorking(false)}
  function reset(){stop();context=[];$('ai-query').value='';$('ai-access-code').value='';$('ai-grid').replaceChildren();$('ai-answer').textContent='';$('ai-usage').textContent='';status('');if(dialog.open)dialog.close();currentViewer=selected();syncAccess()}
  function refresh(){if(currentViewer!==selected()){reset();currentViewer=selected()}syncSettings();syncAccess();openButton.hidden=!available();if(!available()&&dialog.open)reset()}
  function open(query=''){
    refresh();if(!available())return;if(query)$('ai-query').value=clean(query,1000);
    syncAccess();if(!dialog.open)dialog.showModal();
    $('ai-query').focus();
  }
  function saveSettings(){
    if(!canUse())return;const raw={};
    for(const [k,id] of Object.entries(labels)){const node=$(id);raw[k]=node.type==='checkbox'?node.checked:node.value}
    setPrefs(selected(),raw);refresh();
  }
  for(const id of Object.values(labels))$(id).addEventListener('change',saveSettings);
  openButton.addEventListener('click',()=>open());
  $('close-ai').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',()=>{if(working){stop();status('Search cancelled.')}});
  $('ai-cancel').addEventListener('click',()=>{stop();status('Search cancelled.')});
  $('ai-new-chat').addEventListener('click',()=>{context=[];$('ai-query').value='';$('ai-grid').replaceChildren();$('ai-answer').textContent='';$('ai-usage').textContent='';status('');$('ai-query').focus()});
  $('ai-clear-history').addEventListener('click',()=>{reset();status('AI conversation cleared.')});
  for(const id of ['ai-forget-access','ai-settings-forget'])$(id).addEventListener('click',()=>{stop();forgetToken();$('ai-access-code').value='';syncAccess();status('Fallback access code removed. Free searches still work.')});
  for(const node of dialog.querySelectorAll('[data-ai-prompt]'))node.addEventListener('click',()=>{
    if(!available()||working)return;
    if(node.dataset.aiHistory==='true'){setPrefs(selected(),{...aiPreferences(selected()),includeHistory:true});syncSettings()}
    $('ai-query').value=node.dataset.aiPrompt;$('ai-query').focus();
  });
  $('ai-form').addEventListener('submit',async event=>{
    event.preventDefault();if(working||!available()||!dialog.open)return;
    const query=clean($('ai-query').value,1000),prefs=aiPreferences(selected()),entered=prefs.freeOnly?'':$('ai-access-code').value.trim(),token=prefs.freeOnly?'':accessToken()||entered;
    if(!query){status('Describe what you want to watch.',true);$('ai-query').focus();return}
    if(token&&!tokenValid(token)){status('Enter a valid fallback access code, or leave it blank.',true);$('ai-access-wrap').open=true;$('ai-access-code').focus();return}
    const selectedViewer=selected(),generation=++serial;controller=new AbortController();
    const current=()=>generation===serial&&!controller?.signal.aborted&&dialog.open&&available()&&selectedViewer===selected();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(65000)]);
    const p=aiPreferences(selectedViewer),input=buildAiInput(query,p,context,history(),watchlist(selectedViewer));
    $('ai-grid').replaceChildren();$('ai-answer').textContent='';$('ai-usage').textContent='';phase='Searching with AI';status(phase+'…');setWorking(true);
    try{
      const result=await requestAi(input,token,{signal});if(!current())return;
      if(entered&&token){rememberToken(token,$('ai-remember-access').checked);$('ai-access-code').value='';syncAccess()}
      phase='Checking titles against the movie catalog';status(phase+'…');
      const verified=await verifySuggestions(result.titles,api,AbortSignal.any([controller.signal,AbortSignal.timeout(50000)]),(done,total)=>{if(current()){phase='Checking titles '+done+' of '+total;status(phase+'…')}});
      if(!current())return;
      const omitted=result.titles.length-verified.length;
      $('ai-answer').textContent=clean(result.message,320);
      for(const row of verified){
        const article=document.createElement('article');article.className='ai-result';
        const card=posterCard(row.meta,()=>{if(!available())return;dialog.close();openTitle(row.meta)},false);
        const reason=document.createElement('p');reason.className='ai-reason';reason.textContent=row.reason;article.append(card,reason);$('ai-grid').append(article);
      }
      const provider=result.provider==='openrouter'?'OpenRouter Free':result.provider==='openai'?'OpenAI fallback':'1min.AI fallback',model=clean(result.model,120);
      const tokens=Number.isSafeInteger(result.usage?.total_tokens)?result.usage.total_tokens:null;
      $('ai-usage').textContent=[result.cached?'Cached result':provider,model,result.cached?'No new AI call':result.provider==='openrouter'?'$0 model cost':result.provider==='openai'?(tokens!==null?tokens.toLocaleString()+' tokens · OpenAI API':'OpenAI API'):tokens!==null?tokens.toLocaleString()+' tokens · credits not reported':'Credits not reported'].filter(Boolean).join(' · ');
      context=[...context,{query,titles:verified.map(row=>titleLabel(row.meta))}].slice(-2);
      $('ai-query').value='';$('ai-query').placeholder='Refine these suggestions, or ask something new…';
      status(verified.length?verified.length+' verified title'+(verified.length===1?'':'s')+(omitted?' · '+omitted+' unverified suggestion'+(omitted===1?'':'s')+' omitted':''):result.titles.length?'No suggestions could be matched to the catalog. Try adding a year, actor or other detail.':'Try answering the AI’s question or adding a detail.');
    }catch(error){
      if(!current())return;
      if(error?.code==='AI_ACCESS_REQUIRED'){forgetToken();$('ai-access-code').value='';syncAccess()}
      status(error?.name==='TimeoutError'?'AI search timed out. Try again.':error?.name==='AbortError'?'Search cancelled.':ERRORS[error?.code]||'AI search could not finish. Try again or use normal search.',true);
    }finally{if(generation===serial){controller=null;setWorking(false)}}
  });
  syncAccess();refresh();
  return{open,refresh,reset,available};
}
