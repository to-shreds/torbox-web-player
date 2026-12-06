// Deterministic catalog-first discovery. No provider credentials or media URLs.
const clean=(v,n)=>typeof v==='string'?v.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,n):'';
const norm=v=>clean(v,250).normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const year=v=>Number(String(v??'').match(/\b(?:18|19|20)\d{2}\b/)?.[0]||0);
const valid=m=>m&&['movie','series'].includes(m.type)&&/^tt[0-9]{5,12}$/.test(m.id||'')&&!!clean(m.name,250);
const label=m=>m.name+(m.year?' ('+m.year+')':'');
const options=signal=>({signal,background:true,restoreSession:false});
export const GENRES=Object.freeze(['Action','Adventure','Animation','Biography','Comedy','Crime','Documentary','Drama','Family','Fantasy','History','Horror','Mystery','Romance','Sci-Fi','Sport','Thriller','War','Western']);
const generic=/^(?:(?:please )?(?:suggest|recommend|find|give me|show me) (?:me )?(?:some |a few |a |good |great |interesting |new )?)?(?:hidden gems(?: worth watching)?|lesser known hidden gems(?: worth watching)?|underrated (?:movies|films|shows|movies and shows)|something (?:good )?to watch|movies|films|tv shows|movies and shows|recommendations|what should i watch(?: tonight)?|what to watch|good movies|good shows)$/i;
export function localClarification(query,context=[]){
  const q=norm(query);
  if(context.length||!generic.test(q))return null;
  return {kind:'clarify',message:'What kind of movies or shows are you in the mood for?',choices:['Comedy','Thriller','Sci-fi','Horror','Drama','Anything is fine'],titles:[],rows:[]};
}
export function factIntent(query,context=[]){
  let q=clean(query,1000).replace(/[?!.]+$/,'').trim();
  const patterns=[
    ['overview',/^(?:describe|tell me about|give me (?:a |the )?(?:synopsis|summary|plot|description) of|summarize)\s+(.+)$/i],
    ['overview',/^what(?:'s|’s| is)\s+(.+?)\s+about$/i],
    ['cast',/^(?:who (?:stars|acts|is starring) in|cast of|who is in)\s+(.+)$/i],
    ['runtime',/^how long is\s+(.+)$/i],
    ['rating',/^(?:what(?:'s|’s| is) (?:the )?(?:imdb )?rating (?:of|for)|imdb rating (?:of|for))\s+(.+)$/i],
    ['release',/^when (?:was|did)\s+(.+?)\s+(?:released|come out|premiere)$/i],
    ['subjective',/^is\s+(.+?)\s+(?:scary|funny|violent|good|worth watching|appropriate for kids|suitable for children|sad|disturbing|gory)$/i],
    ['subjective',/^(?:how scary is|how violent is|how funny is|would i like)\s+(.+)$/i]
  ];
  for(const [kind,re] of patterns){
    const m=q.match(re);if(!m)continue;
    let title=m[1].trim(),type='';
    const prefix=title.match(/^(?:the )?(movie|film|tv show|television show|show|series)(?: called| titled)?\s+(.+)$/i);
    if(prefix){type=/^(movie|film)$/i.test(prefix[1])?'movie':'series';title=prefix[2]}
    const referent=/^(?:it|this|that|the movie|the film|the show|the series|this movie|that movie|this film|that film|this show|that show|this series|that series)$/i.test(title);
    if(referent){
      const prior=[...context].reverse().find(r=>r.metas?.length);
      if(prior?.metas.length===1)return {kind,meta:prior.metas[0],title:prior.metas[0].name,type:prior.metas[0].type,year:year(prior.metas[0].year)};
      return {kind,title:'',ambiguous:true};
    }
    const suffix=title.match(/\s+\(((?:18|19|20)\d{2})\)$/);
    const requestedYear=suffix?Number(suffix[1]):0;
    if(suffix)title=title.slice(0,suffix.index);
    title=title.replace(/^["“']|["”']$/g,'').trim();
    // Avoid treating open-ended genre questions as a particular title.
    if(!title||title.length>150||/^(?:movies|films|shows|series|tv shows|hidden gems|recommendations)\b/i.test(title)||/\b(?:movies|films|shows)\s+(?:with|about|like|from|that)\b/i.test(title))return null;
    return {kind,title,type,year:requestedYear};
  }
  return null;
}
export async function lookupFacts(intent,api,signal){
  if(intent.ambiguous)return {state:'ambiguous',matches:[]};
  if(intent.meta){
    try{const res=await api('/api/discover/meta?'+new URLSearchParams({type:intent.meta.type,id:intent.meta.id}),options(signal));if(valid(res?.meta)&&res.meta.id===intent.meta.id&&res.meta.type===intent.meta.type)return {state:'found',meta:res.meta};}catch{}
    return valid(intent.meta)?{state:'found',meta:intent.meta}:{state:'unavailable',matches:[]};
  }
  try{
    const data=await api('/api/discover/catalog?'+new URLSearchParams({type:intent.type||'all',q:intent.title,skip:'0',feed:'popular'}),options(signal));
    if(signal?.aborted)return {state:'unavailable',matches:[]};
    const rows=(Array.isArray(data?.metas)?data.metas:[]).filter(m=>valid(m)&&norm(m.name)===norm(intent.title)&&(!intent.type||m.type===intent.type)&&(!intent.year||year(m.year)===intent.year));
    const matches=[...new Map(rows.map(m=>[m.type+':'+m.id,m])).values()];
    if(matches.length!==1)return {state:matches.length?'ambiguous':'missing',matches:matches.slice(0,5)};
    const m=matches[0];
    try{
      const result=await api('/api/discover/meta?'+new URLSearchParams({type:m.type,id:m.id}),options(signal));
      const d=result?.meta;
      if(valid(d)&&d.id===m.id&&d.type===m.type&&norm(d.name)===norm(m.name)&&(!intent.year||year(d.year)===intent.year))return {state:'found',meta:d};
    }catch{}
    return {state:'found',meta:m};
  }catch{return {state:'unavailable',matches:[]}}
}
export function catalogFact(meta){
  return {id:meta.id,type:meta.type,title:clean(meta.name,180),year:clean(String(meta.year||''),30),overview:clean(meta.description,1000),genres:(Array.isArray(meta.genres)?meta.genres:[]).slice(0,8).map(v=>clean(v,50)),cast:(Array.isArray(meta.cast)?meta.cast:[]).slice(0,6).map(v=>clean(v,100)),runtime:clean(meta.runtime,40),rating:typeof meta.imdbRating==='number'&&meta.imdbRating>=0&&meta.imdbRating<=10?meta.imdbRating:null};
}
export function localFactAnswer(intent,lookup){
  if(lookup.state!=='found'){
    if(lookup.state==='ambiguous'){
      const matches=lookup.matches||[];
      return {kind:'clarify',message:matches.length?'Several catalog titles have that name. Which one did you mean?':'Which movie or show do you mean?',choices:matches.map(m=>'Describe the '+m.type+' '+m.name+(year(m.year)?' ('+year(m.year)+')':'')).slice(0,4),rows:matches.map(meta=>({meta,reason:'Possible title match'})),titles:[]};
    }
    return {kind:'answer',message:lookup.state==='unavailable'?'The movie catalog is temporarily unavailable. I cannot verify this title right now.':'I could not confirm an exact catalog match for '+intent.title+'. That does not mean it does not exist. Try the release year, an alternate title or an actor.',choices:[],rows:[],titles:[]};
  }
  const m=lookup.meta,f=catalogFact(m),head='**'+label(m)+'**',genres=f.genres.filter(Boolean).join(', '),cast=f.cast.filter(Boolean).join(', '),rating=f.rating==null?'':f.rating+'/10 (IMDb, via Cinemeta)';
  const unavailable='Not available in the current catalog.';
  let message=head+'\n';
  if(intent.kind==='cast')message+='Cast: '+(cast||unavailable);
  else if(intent.kind==='runtime')message+='Runtime: '+(f.runtime||unavailable);
  else if(intent.kind==='rating')message+='Rating: '+(rating||unavailable);
  else if(intent.kind==='release')message+='Release year: '+(f.year||unavailable);
  else{
    message+=(f.overview||'A synopsis is not available in the current catalog.');
    if(genres)message+='\nGenres: '+genres;
    if(cast)message+='\nCast: '+cast;
    if(f.runtime)message+='\nRuntime: '+f.runtime;
    if(rating)message+='\nIMDb: '+rating;
  }
  message+='\nSource: Cinemeta catalog.';
  return {kind:'answer',message,choices:[],titles:[],rows:[{meta:m,reason:'Catalog information'}]};
}
export function normalizeFilters(raw){
  if(!raw||typeof raw!=='object')return null;
  const type=['movie','series','both'].includes(raw.type)?raw.type:'both';
  const genre=GENRES.find(g=>norm(g)===norm(raw.genre))||'';
  const y=v=>Number.isInteger(v)&&v>=1870&&v<=new Date().getUTCFullYear()+5?v:0;
  const fromYear=y(raw.fromYear),toYear=y(raw.toYear);
  const minRating=typeof raw.minRating==='number'&&raw.minRating>0&&raw.minRating<=10?raw.minRating:0;
  if((raw.genre&&!genre)||(raw.fromYear&&!fromYear)||(raw.toYear&&!toYear)||(fromYear&&toYear&&fromYear>toYear))return null;
  return {type,genre,fromYear,toYear,minRating,sort:['rating','recent','popular'].includes(raw.sort)?raw.sort:'popular'};
}
// High-precision local parsing for straightforward filter-only discovery.
// Unrecognized or subjective constraints stay with the conversational model.
export function localCatalogPlan(query,context=[]){
  if(context.length)return null;
  let q=clean(query,1000).toLowerCase().replace(/[?!,;:]/g,' ').replace(/\.(?=\s|$)/g,' ').replace(/\s+/g,' ').trim();
  const f={type:'both',genre:'',fromYear:0,toYear:0,minRating:0,sort:'popular'};
  const take=(re,fn)=>{const m=q.match(re);if(!m)return false;fn?.(m);q=q.replace(re,' ').replace(/\s+/g,' ').trim();return true;};
  let type='';
  if(take(/\b(?:movies|films)\s+(?:and|or)\s+(?:tv\s+)?(?:shows|series)\b/))type='both';
  else if(take(/\b(?:movies|films)\b/))type='movie';
  else if(take(/\b(?:tv\s+shows|television\s+shows|shows|tv\s+series|series)\b/))type='series';
  f.type=type||'both';
  const genreAliases=[['Sci-Fi',/\b(?:sci[\s-]?fi|science[\s-]fiction)\b/],...GENRES.filter(g=>g!=='Sci-Fi').map(g=>[g,new RegExp('\\b'+g.toLowerCase()+'s?\\b')])];
  for(const [g,re] of genreAliases)if(take(re)){if(f.genre)return null;f.genre=g;}
  const yr='((?:18|19|20)\\d{2})';
  if(!take(new RegExp('\\b(?:from|between) '+yr+'\\s*(?:through|to|and|[-–])\\s*'+yr+'\\b'),m=>{f.fromYear=Number(m[1]);f.toYear=Number(m[2]);})){
    take(new RegExp('\\b(?:since|from|on or after) '+yr+'\\b'),m=>{f.fromYear=Number(m[1]);});
    take(new RegExp('\\bafter '+yr+'\\b'),m=>{f.fromYear=Number(m[1])+1;});
    take(new RegExp('\\b(?:through|until|on or before) '+yr+'\\b'),m=>{f.toYear=Number(m[1]);});
    take(new RegExp('\\bbefore '+yr+'\\b'),m=>{f.toYear=Number(m[1])-1;});
    if(!f.fromYear&&!f.toYear)take(new RegExp('\\bin '+yr+'\\b'),m=>{f.fromYear=f.toYear=Number(m[1]);});
  }
  take(/\b(?:imdb\s+)?(?:ratings?\s+)?(?:at least|minimum(?: of)?|rated)\s+(\d+(?:\.\d+)?)(?:\s*\/\s*10)?(?:\s*(?:or higher|or above|and above|\+))?\b/,m=>{f.minRating=Number(m[1]);});
  if(!f.minRating)take(/\b(?:imdb\s+)?(?:ratings?\s+)?(\d+(?:\.\d+)?)(?:\s*\/\s*10)?\s+(?:or higher|or above|and above)\b/,m=>{f.minRating=Number(m[1]);});
  if(take(/\b(?:sort(?:ed)?|order(?:ed)?)\s+by\s+(?:imdb\s+)?rating\b|\b(?:highest rated|top rated|best rated)\b/))f.sort='rating';
  else if(take(/\b(?:sort(?:ed)?|order(?:ed)?)\s+by\s+(?:release date|year|recency)\b|\b(?:newest|most recent)\b/))f.sort='recent';
  else take(/\b(?:sort(?:ed)?|order(?:ed)?)\s+by\s+popularity\b/);
  // Require an actual filter and reject all other meaningful language.
  if(!f.genre&&!f.fromYear&&!f.toYear&&!f.minRating&&f.sort==='popular')return null;
  q=q.replace(/\b(?:please|recommend|suggest|find|show|give|me|some|a|few|the|with|released|release|that|are|were|have|has|and|movies|films|shows|series|tv|use|structured|catalog|action)\b/g,' ').replace(/\s+/g,' ').trim();
  if(q||!normalizeFilters(f))return null;
  return {kind:'catalog',message:'Here are matching titles from the movie and TV catalog.',choices:[],titles:[],filters:f};
}
export async function catalogRecommendations(raw,count,exclude,api,signal){
  const f=normalizeFilters(raw);if(!f)return [];
  const types=f.type==='both'?['movie','series']:[f.type];
  const feed=f.sort==='rating'?'featured':f.fromYear===new Date().getUTCFullYear()?'new':'popular';
  const results=await Promise.allSettled(types.map(type=>api('/api/discover/catalog?'+new URLSearchParams({type,genre:f.genre,feed,skip:'0',q:''}),options(signal))));
  if(signal?.aborted)return [];
  const excluded=new Set((exclude||[]).map(norm));
  const candidates=results.flatMap(r=>r.status==='fulfilled'&&Array.isArray(r.value?.metas)?r.value.metas:[]).filter(m=>{
    if(!valid(m)||!types.includes(m.type)||excluded.has(norm(m.name))||excluded.has(norm(label(m))))return false;
    if(f.genre&&!(m.genres||[]).some(g=>norm(g)===norm(f.genre)))return false;
    const y=year(m.year);if(f.fromYear&&y<f.fromYear||f.toYear&&(!y||y>f.toYear))return false;
    if(f.minRating&&!(typeof m.imdbRating==='number'&&m.imdbRating>=f.minRating))return false;
    return true;
  });
  const unique=[...new Map(candidates.map(m=>[m.type+':'+m.id,m])).values()];
  if(f.sort==='rating')unique.sort((a,b)=>(b.imdbRating||0)-(a.imdbRating||0));
  if(f.sort==='recent')unique.sort((a,b)=>year(b.year)-year(a.year));
  return unique.slice(0,Math.max(1,Math.min(12,count))).map(meta=>({meta,reason:[f.genre,meta.year,typeof meta.imdbRating==='number'?'IMDb '+meta.imdbRating+'/10':''].filter(Boolean).join(' · ')||'Catalog match'}));
}
// Small safe Markdown subset. No HTML, links, attributes or execution.
export function renderAiText(node,value){
  node.replaceChildren();
  const str=String(value||''),pattern=/(\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|__([^_\n]+)__)/g;
  let last=0;
  for(const m of str.matchAll(pattern)){
    if(m.index>last)node.append(document.createTextNode(str.slice(last,m.index)));
    const el=document.createElement(m[2]||m[4]?'strong':'em');el.textContent=m[2]||m[3]||m[4];node.append(el);last=m.index+m[0].length;
  }
  if(last<str.length)node.append(document.createTextNode(str.slice(last)));
}
