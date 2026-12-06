import {localClarification,localCatalogPlan,factIntent,lookupFacts,catalogFact,localFactAnswer,catalogRecommendations,renderAiText} from './ai-catalog.js?v=release-1.2.29-grounded-discovery.1';
export const AI_ENDPOINT='https://stremio-web-ai.vercel.app/api/discover';
const KEY='torbox-ai-preferences-v1',ACCESS_KEY='torbox-ai-access-v1';
const DEFAULTS=Object.freeze({enabled:true,count:8,includeHistory:false,includeWatchlist:false,excludeWatched:false});
const safeStore=name=>{try{return globalThis[name]}catch{return null}};
const clean=(v,max)=>typeof v==='string'?v.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,max):'';
const viewerKey=v=>/^viewer-[12]$/.test(v||'')?v:'viewer-1';
const read=(store,key)=>{try{return store?.getItem(key)||''}catch{return''}};
const save=(store,key,value)=>{try{store?.setItem(key,value)}catch{}};
const remove=(store,key)=>{try{store?.removeItem(key)}catch{}};
export function normalizeAiPreferences(raw={}){
  return {enabled:raw?.enabled!==false,count:[4,6,8,10,12].includes(Number(raw?.count))?Number(raw.count):8,includeHistory:raw?.includeHistory===true,includeWatchlist:raw?.includeWatchlist===true,excludeWatched:raw?.excludeWatched===true};
}
function prefsMap(store){try{const v=JSON.parse(read(store,KEY)||'{}');return v&&typeof v==='object'&&!Array.isArray(v)?v:{}}catch{return{}}}
export function aiPreferences(viewer,store=safeStore('localStorage')){return normalizeAiPreferences(prefsMap(store)[viewerKey(viewer)]||DEFAULTS)}
function setPrefs(viewer,prefs,store=safeStore('localStorage')){const map=prefsMap(store);map[viewerKey(viewer)]=normalizeAiPreferences(prefs);save(store,KEY,JSON.stringify(map))}
// Remove obsolete local credentials; provider policy is managed on the server.
function forgetToken(){for(const store of [safeStore('sessionStorage'),safeStore('localStorage')])remove(store,ACCESS_KEY)}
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
export async function verifySuggestions(rows,api,signal,onProgress=()=>{},onVerified=()=>{}){
  const input=(Array.isArray(rows)?rows:[]).slice(0,12),results=new Array(input.length);let next=0,done=0;
  async function worker(){while(!signal?.aborted&&next<input.length){const i=next++;const row=input[i],meta=await resolveSuggestion(row,api,signal);if(signal?.aborted)return;if(meta){results[i]={meta,reason:clean(row.reason,260)};onVerified(results[i],i);}onProgress(++done,input.length)}}
  await Promise.all(Array.from({length:Math.min(3,input.length)},()=>worker()));
  return [...new Map(results.filter(Boolean).map(row=>[row.meta.type+':'+row.meta.id,row])).values()];
}
function titleLabel(row){return clean(row?.name||row?.title,135)+(row?.year?' ('+clean(String(row.year),20)+')':'')}
export function buildAiInput(query,prefs,context=[],recent=[],watchlist=[]){
  const p=normalizeAiPreferences(prefs),history=(Array.isArray(recent)?recent:[]).filter(r=>r?.title),watch=(Array.isArray(watchlist)?watchlist:[]).filter(r=>r?.name);
  const unique=values=>[...new Set(values.filter(Boolean))].slice(0,20);
  const turns=Array.isArray(context)?context:[],selected=turns.length>6?[turns[0],...turns.slice(-5)]:turns;
  const input={query:clean(query,1000),count:p.count,context:selected.map(row=>({query:clean(row?.query,1000),message:clean(row?.message,1000),titles:(Array.isArray(row?.titles)?row.titles:[]).slice(0,12).map(v=>clean(v,130)).filter(Boolean)})).filter(r=>r.query),preferences:unique([...(p.includeWatchlist?watch.map(r=>'Saved: '+titleLabel(r)):[]),...(p.includeHistory?history.map(r=>'Recently watched: '+titleLabel(r)):[])]).map(v=>clean(v,140)),exclude:p.excludeWatched?unique(history.filter(r=>r.completed).map(titleLabel)).map(v=>clean(v,140)):[]};
  // Keep the initial request and recent answers within the existing 18k API limit.
  const bytes=()=>new TextEncoder().encode(JSON.stringify({...input,discoveryVersion:3,freeOnly:false,routingVersion:2})).length;
  while(bytes()>15000){
    if(input.context.length>2){input.context.splice(1,1);continue;}
    const row=input.context.find(r=>r.titles.length);if(row){row.titles.pop();continue;}
    const long=input.context.find(r=>r.query.length>300);if(long){long.query=long.query.slice(0,Math.max(300,long.query.length-200));continue;}
    const msg=input.context.find(r=>r.message.length>320);if(msg){msg.message=msg.message.slice(0,Math.max(320,msg.message.length-200));continue;}
    if(input.preferences.length){input.preferences.pop();continue;}
    if(input.exclude.length){input.exclude.pop();continue;}
    break;
  }
  return input;
}
const ERRORS={AI_PAUSED:'AI search is currently paused.',AI_ACCESS_REQUIRED:'AI search is temporarily unavailable.',AI_RATE_LIMITED:'Too many AI requests. Wait a moment and try again.',FREE_UNAVAILABLE:'AI search is temporarily unavailable. Try again shortly.',FREE_COST_GUARD:'AI search could not finish. Try again.',AI_UNAVAILABLE:'AI search is temporarily unavailable. Normal search still works.',INVALID_REQUEST:'Enter a movie or TV question.'};
export async function requestAi(input,{signal,fetchFn=fetch}={}){
  const response=await fetchFn(AI_ENDPOINT,{method:'POST',mode:'cors',credentials:'omit',redirect:'error',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({...input,freeOnly:false,routingVersion:2,discoveryVersion:3}),signal});
  let data;try{data=await response.json()}catch{throw new Error('AI service is temporarily unavailable. Normal search still works.')}
  if(!response.ok){const code=typeof data?.error==='string'?data.error:'';throw Object.assign(new Error(ERRORS[code]||'AI service is temporarily unavailable. Normal search still works.'),{code})}
  if(!['openrouter','1min','openai'].includes(data?.provider)||typeof data?.message!=='string'||!Array.isArray(data?.titles))throw new Error('AI returned an unreadable response. Try again.');
  return data;
}
export function createAiDiscovery({api,canUse,viewer,posterCard,openTitle,history,watchlist}){
  const $=id=>document.getElementById(id),dialog=$('ai-dialog'),openButton=$('open-ai'),settings=$('ai-settings');
  if(!dialog||!openButton||!settings)return{open(){},refresh(){},reset(){},available(){return false}};
  let controller=null,serial=0,context=[],currentViewer='',working=false,startTime=0,timer=0,phase='';
  const labels={enabled:'ai-enabled',count:'ai-count',includeHistory:'ai-use-history',includeWatchlist:'ai-use-watchlist',excludeWatched:'ai-exclude-watched'};
  const status=(value,error=false)=>{$('ai-status').textContent=value;$('ai-status').classList.toggle('error',error)};
  const selected=()=>viewerKey(viewer());
  const available=()=>canUse()&&aiPreferences(selected()).enabled;
  const syncSettings=()=>{const p=aiPreferences(selected());for(const [k,id] of Object.entries(labels)){const node=$(id);if(node.type==='checkbox')node.checked=p[k];else node.value=String(p[k])}settings.hidden=!canUse()};
  function setWorking(on){
    working=on;$('ai-submit').disabled=on;$('ai-cancel').hidden=!on;$('ai-query').disabled=on;$('ai-new-chat').disabled=on;
    for(const node of dialog.querySelectorAll('[data-ai-prompt], [data-ai-choice]'))node.disabled=on;
    clearInterval(timer);timer=0;
    if(on){startTime=Date.now();timer=setInterval(()=>status(phase+' · '+Math.floor((Date.now()-startTime)/1000)+'s'),1000)}
  }
  function stop(){serial++;controller?.abort();controller=null;setWorking(false)}
  function syncComposer(){
    const continuing=context.length>0;
    $('ai-submit').textContent=continuing?'Send':'Find titles';
    $('ai-query-label').textContent=continuing?'Continue this search':'What are you looking for?';
    $('ai-query').placeholder=continuing?'Reply or refine your search…':'Something like The Office, but with darker humor…';
    $('ai-chips').hidden=continuing;
    $('ai-intro').hidden=continuing;
    $('ai-new-chat').hidden=!continuing&&!$('ai-query').value.trim();
  }
  function clearConversation(){
    stop();context=[];$('ai-query').value='';$('ai-transcript').replaceChildren();$('ai-grid').replaceChildren();$('ai-choices').replaceChildren();$('ai-answer').textContent='';$('ai-current-query').textContent='';$('ai-current').hidden=true;status('');syncComposer();
    $('ai-thread').scrollTop=0;
  }
  function reset(){clearConversation();if(dialog.open)dialog.close();currentViewer=selected()}
  function archiveCurrent(){
    if($('ai-current').hidden)return;
    const entry=document.createElement('section');entry.className='ai-exchange';
    const question=document.createElement('p');question.className='ai-user-message';question.textContent=$('ai-current-query').textContent;
    const answer=document.createElement('p');answer.className='ai-answer';answer.append(...Array.from($('ai-answer').childNodes).map(n=>n.cloneNode(true)));
    entry.append(question,answer);
    if($('ai-grid').children.length){
      const details=document.createElement('details'),summary=document.createElement('summary'),grid=document.createElement('div');
      summary.textContent='Previous recommendations ('+$('ai-grid').children.length+')';grid.className='poster-grid ai-grid';
      grid.append(...Array.from($('ai-grid').children));details.append(summary,grid);entry.append(details);
    }
    $('ai-transcript').append(entry);
  }
  function refresh(){if(currentViewer!==selected()){reset();currentViewer=selected()}syncSettings();openButton.hidden=!available();if(!available()&&dialog.open)reset()}
  function open(query=''){
    refresh();if(!available())return;if(query)$('ai-query').value=clean(query,1000);
    syncComposer();if(!dialog.open)dialog.showModal();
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
  $('ai-new-chat').addEventListener('click',()=>{clearConversation();$('ai-query').focus()});
  $('ai-query').addEventListener('input',syncComposer);
  $('ai-clear-history').addEventListener('click',()=>{reset();status('AI conversation cleared.')});
  for(const node of dialog.querySelectorAll('[data-ai-prompt]'))node.addEventListener('click',()=>{
    if(!available()||working)return;
    if(node.dataset.aiHistory==='true'){setPrefs(selected(),{...aiPreferences(selected()),includeHistory:true});syncSettings()}
    $('ai-query').value=node.dataset.aiPrompt;syncComposer();$('ai-query').focus();
  });
  $('ai-form').addEventListener('submit',async event=>{
    event.preventDefault();if(working||!available()||!dialog.open)return;
    const query=clean($('ai-query').value,1000);
    if(!query){status('Describe what you want to watch.',true);$('ai-query').focus();return}
    const selectedViewer=selected(),generation=++serial;controller=new AbortController();
    const current=()=>generation===serial&&!controller?.signal.aborted&&dialog.open&&available()&&selectedViewer===selected();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(65000)]);
    const p=aiPreferences(selectedViewer),input=buildAiInput(query,p,context,history(),watchlist(selectedViewer));
    phase=context.length?'Continuing search':'Searching';status(phase+'…');setWorking(true);
    try{
      let result=localClarification(query,context);
      const intent=result?null:factIntent(query,context);
      let grounding=null;
      if(intent){
        phase='Looking up catalog information';status(phase+'…');
        grounding=await lookupFacts(intent,api,AbortSignal.any([controller.signal,AbortSignal.timeout(18000)]));
        if(!current())return;
        if(intent.kind!=='subjective'||grounding.state!=='found')result=localFactAnswer(intent,grounding);
        else input.facts=[catalogFact(grounding.meta)];
      }
      if(!result&&!intent)result=localCatalogPlan(query,context);
      if(!result){
        phase='Searching with AI';status(phase+'…');
        const priorQuestions=context.filter(t=>t.kind==='clarify').length;
        input.allowClarify=priorQuestions<2&&!/\b(?:anything is fine|surprise me|no more questions|just recommend)\b/i.test(query);
        // Grounding is compact; trim the oldest intermediate context if necessary.
        const size=()=>new TextEncoder().encode(JSON.stringify({...input,discoveryVersion:3,freeOnly:false,routingVersion:2})).length;
        while(size()>17500){
          if(input.context.length>2){input.context.splice(1,1);continue;}
          const fact=input.facts?.[0];if(fact?.overview.length>250){fact.overview=fact.overview.slice(0,Math.max(250,fact.overview.length-250));continue;}
          const row=input.context.find(r=>r.titles.length);if(row){row.titles.pop();continue;}
          if(input.preferences.length){input.preferences.pop();continue;}
          if(input.exclude.length){input.exclude.pop();continue;}
          const long=input.context.find(r=>r.message.length>320);if(long){long.message=long.message.slice(0,Math.max(320,long.message.length-200));continue;}
          if(fact?.cast.length){fact.cast.pop();continue;}
          if(size()>17500)throw new Error('AI context too large');
        }
        result=await requestAi(input,{signal});
      }
      if(!current())return;
      archiveCurrent();$('ai-grid').replaceChildren();$('ai-choices').replaceChildren();
      const turn={query,message:typeof result.message==='string'?result.message.slice(0,1600):'',titles:[],metas:[],kind:result.kind||(result.titles.length?'recommend':/\?\s*$/.test(result.message)?'clarify':'answer')};
      context.push(turn);$('ai-current-query').textContent=query;renderAiText($('ai-answer'),turn.message);$('ai-current').hidden=false;
      if(turn.kind==='clarify'){
        const choices=[...new Set((Array.isArray(result.choices)?result.choices:[]).map(v=>clean(v,160)).filter(Boolean))].slice(0,6);
        if(!choices.some(v=>/anything is fine|surprise me|no more questions/i.test(v))&&!result.rows?.length)choices.push('Anything is fine');
        for(const choice of choices){
          const btn=document.createElement('button');btn.type='button';btn.dataset.aiChoice='true';btn.textContent=choice;btn.disabled=working;
          btn.addEventListener('click',()=>{if(!working&&available()&&dialog.open){$('ai-query').value=choice;$('ai-form').requestSubmit();}});
          $('ai-choices').append(btn);
        }
      }
      $('ai-query').value='';syncComposer();
      $('ai-current').scrollIntoView({block:'start'});
      phase='Checking titles against the movie catalog';status(phase+'…');
      const cards=new Map();
      const showVerified=(row,index)=>{
        if(!current())return;
        const key=row.meta.type+':'+row.meta.id,existing=cards.get(key);
        if(existing&&existing.index<=index)return;
        const article=existing?.article||document.createElement('article');article.className='ai-result';
        const card=posterCard(row.meta,()=>{if(!available())return;dialog.close();openTitle(row.meta)},false);
        const reason=document.createElement('p');reason.className='ai-reason';reason.textContent=row.reason;article.replaceChildren(card,reason);
        cards.set(key,{article,index,meta:row.meta});
        turn.metas=[...cards.values()].sort((a,b)=>a.index-b.index).map(entry=>entry.meta);turn.titles=turn.metas.map(titleLabel);
        const next=[...cards.values()].filter(entry=>entry.index>index).sort((a,b)=>a.index-b.index)[0];
        $('ai-grid').insertBefore(article,next?.article||null);
      };
      if(Array.isArray(result.rows)){
        result.rows.forEach(showVerified);
        status(turn.kind==='clarify'?'Choose a title or reply.':'');return;
      }
      if(turn.kind==='catalog'){
        phase='Searching the movie catalog';status(phase+'…');
        const rows=await catalogRecommendations(result.filters,p.count,input.exclude,api,AbortSignal.any([controller.signal,AbortSignal.timeout(18000)]));
        if(!current())return;
        rows.forEach(showVerified);
        status(rows.length?rows.length+' catalog match'+(rows.length===1?'':'es'):'No matches in the available catalog results. Try broader filters.');return;
      }
      if(grounding?.state==='found'){
        showVerified({meta:grounding.meta,reason:'Catalog information'},0);
        status('Answer based on available catalog information.');return;
      }
      if(!result.titles.length){status(turn.kind==='clarify'?'Reply or choose an option.':'');return;}
      const verified=await verifySuggestions(result.titles,api,AbortSignal.any([controller.signal,AbortSignal.timeout(50000)]),(done,total)=>{if(current()){phase='Checking titles '+done+' of '+total;status(phase+'…')}},showVerified);
      if(!current())return;
      const omitted=result.titles.length-verified.length;
      turn.metas=verified.map(row=>row.meta);turn.titles=turn.metas.map(titleLabel);
      status(verified.length?verified.length+' verified title'+(verified.length===1?'':'s')+(omitted?' · '+omitted+' unverified suggestion'+(omitted===1?'':'s')+' omitted':''):'No suggestions could be matched to the catalog. That does not mean a title does not exist.');
    }catch(error){
      if(!current())return;
      status(error?.name==='TimeoutError'?'AI search timed out. Try again.':error?.name==='AbortError'?'Search cancelled.':ERRORS[error?.code]||'AI search could not finish. Try again or use normal search.',true);
    }finally{if(generation===serial){controller=null;setWorking(false)}}
  });
  forgetToken();refresh();syncComposer();
  return{open,refresh,reset,available};
}
