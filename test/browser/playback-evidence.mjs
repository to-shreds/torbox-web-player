import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createApp } from '../../server.mjs';
import { TorBox } from '../../lib/torbox.mjs';

const title = 'Playback Fixture', target = { type:'series',id:'tt1234567',season:2,episode:6 };
const origin = 'https://player.fixture.invalid';
const providerKey = 'fixture-account-key-only';
const names = ['aac-eng.mp4','aac-fra.mp4','aac-tail.mp4','mislabeled.mp4','bilingual.mp4','bilingual.mkv','no-audio.mp4',
  'silent-aac.mp4','quiet-aac.mp4','delayed-aac.mkv','ac3.mkv','eac3.mkv','dca.mkv','opus.webm','tone.ogv'];
const samples = new Map(await Promise.all(names.map(async name => [name,await readFile(new URL('../fixtures/playback/'+name,import.meta.url))])));
samples.set('long-eac3.mkv',await readFile(new URL('../fixtures/h264-eac3.mkv',import.meta.url)));
const chromiumOptions = plan => ({ headless:true, ...(process.env.CHROME_EXECUTABLE?{executablePath:process.env.CHROME_EXECUTABLE}:{}),
  args:['--no-sandbox','--autoplay-policy=no-user-gesture-required',...plan], ignoreDefaultArgs:['--mute-audio'] });
let browser;
before(async()=>{browser=await chromium.launch(chromiumOptions([]));});
after(async()=>browser?.close());

function spec(number, file, { suffix='', hint='AAC', cached=true, resolution='720p', refuseProbe=false, delay=0, failBrowser=false } = {}){
  const filename=`Playback.Fixture.S02E06.${resolution}.H264.${suffix || 'Cut'+number}.${file.split('.').at(-1)}`;
  const bytes=samples.get(file), extension=file.split('.').at(-1), mime=extension==='mkv'?'video/x-matroska':extension==='ogv'?'video/ogg':extension==='webm'?'video/webm':'video/mp4';
  const id=100+number, hash=number.toString(16).padStart(40,'0');
  return { id, hash, filename, bytes, mime, cached, delay, refuseProbe, failBrowser, source:{ hash,title:filename,filename,resolution,videoCodec:'H264',
    audioCodecs:hint?[hint]:[], size:bytes.length, provider:'Encoded fixture' } };
}
const fixtureIdentity = id => `torrents:${id}:9`;
function replyRange(row, range){
  const [,a,b]=/^bytes=(\d+)-(\d*)$/.exec(range||'')||[];
  const start=Number(a)||0, end=b?Math.min(Number(b),row.bytes.length-1):row.bytes.length-1;
  const headers={'Content-Type':row.mime,'Accept-Ranges':'bytes'};
  if(a!==undefined)headers['Content-Range']=`bytes ${start}-${end}/${row.bytes.length}`;
  return { status:a!==undefined?206:200,headers,body:row.bytes.subarray(start,end+1) };
}

async function setup(t, rows, { chosenBrowser=browser, android=false } = {}){
  const state={list:rows,open:[],previews:[],external:[],writes:[],probes:[],media:[],progress:[],rateLimit:false};
  const added=new Map(rows.filter(row=>row.cached).map(row=>[row.hash,0]));
  const meta={...target,name:title,releaseInfo:'2026',videos:[{id:target.id+':2:6',season:2,episode:6,name:'Six',released:'2026-01-01'}]};
  const item=row=>({
    id:row.id,hash:row.hash,name:row.filename,download_finished:Date.now()>=(added.get(row.hash)??Infinity),
    download_present:Date.now()>=(added.get(row.hash)??Infinity),progress:.4,
    files:[{id:3,name:'Pack/Playback.Fixture.S02E05.Decoy.mp4',short_name:'Playback.Fixture.S02E05.Decoy.mp4',size:555,mimetype:'video/mp4'},
      {id:9,name:'Pack/'+row.filename,short_name:row.filename,size:row.bytes.length,mimetype:row.mime}]
  });
  const upstream=async(input,options={})=>{
    const url=new URL(input), ok=data=>Response.json({success:true,data});
    if(url.hostname==='status.torbox.app')return new Response('All systems operational');
    if(url.pathname.includes('/meta/'))return Response.json({meta});
    if(url.pathname.includes('/catalog/'))return Response.json({metas:[meta]});
    if(url.pathname.endsWith('/user/me'))return ok({plan:1});
    if(url.pathname.endsWith('/checkcached'))return ok(Object.fromEntries(rows.filter(row=>row.cached)
      .map(row=>[row.hash,{files:item(row).files}])));
    if(url.pathname.endsWith('/mylist')){
      if(url.searchParams.has('id')){
        const row=rows.find(row=>row.id===Number(url.searchParams.get('id')));
        return ok(row&&added.has(row.hash)?item(row):null);
      }
      return ok(rows.filter(row=>added.has(row.hash)).map(item));
    }
    if(url.pathname.endsWith('/createtorrent')){
      if(state.rateLimit)return Response.json({success:false,error:'RATE_LIMITED'},{status:429,headers:{'Retry-After':'60'}});
      const hash=new URL(options.body.get('magnet')).searchParams.get('xt').split(':').at(-1);
      const row=rows.find(row=>row.hash===hash);
      assert.ok(row);
      const onlyCached=options.body.get('add_only_if_cached')==='true';
      state.writes.push({id:row.id,onlyCached});
      if(onlyCached&&!row.cached)return Response.json({success:false,error:'NOT_CACHED'},{status:409});
      added.set(hash,Date.now()+row.delay);
      return ok({torrent_id:row.id});
    }
    if(url.pathname.endsWith('/requestdl')){
      assert.equal(url.searchParams.get('file_id'),'9');
      return ok('https://fixture.tb-cdn.io/'+url.searchParams.get('torrent_id')+'?token='+providerKey);
    }
    throw new Error('Unexpected fixture API path '+url.pathname);
  };
  const app=createApp({env:{AUTH_MODE:'api-key',PUBLIC_ORIGIN:origin},providerFactory:key=>new TorBox({key,fetchFn:upstream}),
    discoveryFetch:upstream,sourceLookupService:{lookup:async()=>({sources:state.list.map(row=>row.source),complete:true})},
    mediaProbeFetch:async(url,init)=>{
      const row=rows.find(row=>row.id===Number(new URL(url).pathname.slice(1)));
      state.probes.push(row.id);
      if(row.refuseProbe)return new Response(null,{status:200});
      const {status,headers,body}=replyRange(row,init.headers.Range);
      assert.equal(status,206);
      return new Response(body,{status,headers});
    }});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const root='http://127.0.0.1:'+app.server.address().port;
  const context=await chosenBrowser.newContext({viewport:android?{width:412,height:915}:{width:1024,height:820},
    ...(android&&{isMobile:true,hasTouch:true,userAgent:'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/151.0 Mobile Safari/537.36'}),
    serviceWorkers:'block'});
  const page=await context.newPage(), errors=[];
  let closing=false;
  page.on('pageerror',error=>errors.push(error.message));
  await context.route('https://**/*',route=>route.abort());
  const handleRoute=async route=>{
    const request=route.request(), url=new URL(request.url());
    if(url.pathname==='/'){
      const html=(await readFile(new URL('../../public/index.html',import.meta.url),'utf8')).replaceAll('https://torbox-web-player-key.onrender.com',origin);
      await route.fulfill({status:200,contentType:'text/html',body:html});return;
    }
    if(url.pathname==='/api/playback'&&request.method()==='POST'){
      const data=request.postDataJSON();
      if(data.preview)state.previews.push(data.videoId);
      else if(data.external)state.external.push(data);
      else state.open.push(data.videoId);
    }
    if(url.pathname==='/api/progress'&&request.method()==='PUT')state.progress.push(request.postDataJSON().position);
    const response=await route.fetch({url:root+url.pathname+url.search,headers:{...request.headers(),origin},maxRedirects:0});
    if(url.pathname.startsWith('/media/')){
      assert.equal(response.status(),307);
      assert.equal((await response.body()).length,0);
      const redirect=new URL(response.headers().location);
      const row=rows.find(row=>row.id===Number(redirect.pathname.slice(1)));
      state.media.push(row.id);
      if(row.failBrowser){await route.fulfill({status:200,contentType:row.mime,body:'invalid media'});return;}
      await route.fulfill(replyRange(row,request.headers().range));return;
    }
    await route.fulfill({response});
  };
  await context.route(origin+'/**',async route=>{
    try { await handleRoute(route); } catch (error) { if(!closing)throw error; }
  });
  t.after(async()=>{
    closing=true;
    await context.close();
    app.server.closeAllConnections();
    await new Promise(resolve=>app.server.close(resolve));
    assert.deepEqual(errors,[]);
  });
  await page.goto(origin+'/');await page.locator('#api-key').fill(providerKey);
  await page.locator('#login-form button[type=submit]').click();
  await page.locator('#catalog-type').selectOption('series');
  await page.locator('#catalog-grid button').first().click();
  return {page,state,meta,play:()=>page.getByRole('button',{name:'Play',exact:true}).first().click()};
}
const audible = page => page.waitForFunction(()=>document.querySelector('video')?.webkitAudioDecodedByteCount>0);
async function pcm(page, { seek, observeMs=300 } = {}){
  return page.locator('video').evaluate(async(video,{seek,observeMs})=>{
    const graph=video.fixtureAudio ||= (()=>{
      const audio=new AudioContext(), analyser=audio.createAnalyser();
      analyser.fftSize=4096;analyser.smoothingTimeConstant=0;audio.createMediaElementSource(video).connect(analyser).connect(audio.destination);
      return {audio,analyser};
    })();
    if(Number.isFinite(seek)){video.currentTime=seek;await new Promise(resolve=>video.addEventListener('seeked',resolve,{once:true}));}
    await graph.audio.resume();await video.play();
    await new Promise(resolve=>setTimeout(resolve,observeMs));
    const spectrum=new Float32Array(graph.analyser.frequencyBinCount), buffer=new Float32Array(graph.analyser.fftSize);
    graph.analyser.getFloatFrequencyData(spectrum);graph.analyser.getFloatTimeDomainData(buffer);
    const at=f=>Math.max(...spectrum.slice(Math.round(f*graph.analyser.fftSize/graph.audio.sampleRate)-1,Math.round(f*graph.analyser.fftSize/graph.audio.sampleRate)+2));
    return {english:at(880),french:at(440),peak:Math.max(...buffer.map(Math.abs)),time:video.currentTime,decoded:video.webkitAudioDecodedByteCount};
  },{seek,observeMs});
}
async function chooseOptions(page){await page.locator('#player-version-toggle').click();}

test('real file headers override English-looking names, resolution and inaccurate codec hints before autoplay', {timeout:25000}, async t=>{
  const good=spec(4,'aac-eng.mp4',{resolution:'480p',hint:'EAC3',suffix:'Mislabeled.DDP'});
  const rows=[spec(1,'aac-fra.mp4',{resolution:'1080p',suffix:'ENG'}),
    spec(2,'no-audio.mp4',{resolution:'720p',suffix:'ENG.AAC'}),
    spec(3,'aac-fra.mp4',{resolution:'2160p',suffix:'ENG.AAC'}),good];
  const {page,state,play}=await setup(t,rows);
  await play();await audible(page);
  const measured=await pcm(page);
  assert.ok(measured.peak>.03&&measured.english>measured.french+18,JSON.stringify(measured));
  assert.deepEqual(state.open,[fixtureIdentity(good.id)]);
  assert.ok(state.probes.includes(rows[0].id)&&state.probes.includes(good.id));
  assert.deepEqual(state.writes,[]);
});

test('foreground recovery skips real wrong-language and no-audio files, prepares one uncached English file and resumes the original position', {timeout:35000}, async t=>{
  const initial=spec(1,'long-eac3.mkv',{hint:'',refuseProbe:true});
  const french=spec(2,'aac-fra.mp4',{suffix:'ENG.AAC'});
  const absent=spec(3,'no-audio.mp4',{suffix:'ENG.AAC'});
  const good=spec(4,'opus.webm',{cached:false,hint:'Opus',resolution:'480p',delay:2200,suffix:'ENG'});
  const {page,state,play}=await setup(t,[initial,french,absent,good]);
  state.list=[initial];
  await play();
  await page.waitForFunction(()=>document.querySelector('video')?.currentTime>.2);
  const initialDecoder=await page.locator('video').evaluate(video=>video.webkitAudioDecodedByteCount);
  assert.equal(initialDecoder,0);
  state.list=[initial,french,absent,good];
  await page.waitForFunction(()=>document.querySelector('#player-message').textContent.includes('40%'));
  await page.waitForFunction(()=>document.querySelector('#playing-title').textContent.includes('480p'));
  await audible(page);
  const measured=await pcm(page);
  assert.ok(measured.time<2&&measured.peak>.03&&measured.english>measured.french+18,JSON.stringify(measured));
  assert.deepEqual(state.open,[fixtureIdentity(initial.id),fixtureIdentity(good.id)]);
  assert.deepEqual(state.writes,[{id:good.id,onlyCached:false}]);
  assert.ok(state.progress.every(position=>position<2),'silent probing must not advance progress');
});

test('quiet, delayed and silent AAC decode without classifying quiet PCM as an unsupported track', {timeout:30000}, async t=>{
  const quiet=spec(1,'quiet-aac.mp4'), delayed=spec(2,'delayed-aac.mkv'), silent=spec(3,'silent-aac.mp4');
  const {page,state,play}=await setup(t,[quiet,delayed,silent]);
  state.list=[quiet];
  await play();await audible(page);
  state.list=[quiet,delayed,silent];
  const weak=await pcm(page);
  assert.ok(weak.decoded>0&&weak.peak>0&&weak.peak<.008,JSON.stringify(weak));
  await chooseOptions(page);await page.getByRole('button',{name:'Browse all versions'}).click();
  await page.locator('#source-dialog tr').filter({hasText:delayed.filename}).getByRole('button',{name:'Play',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#playing-title').textContent.includes('Cut2'));
  await audible(page);
  const later=await pcm(page,{seek:9});
  assert.ok(later.peak>.02&&later.english>later.french+18,JSON.stringify(later));
  await chooseOptions(page);await page.getByRole('button',{name:'Browse all versions'}).click();
  await page.locator('#source-dialog tr').filter({hasText:silent.filename}).getByRole('button',{name:'Play',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#playing-title').textContent.includes('Cut3'));
  await audible(page);
  const zero=await pcm(page);
  assert.equal(zero.peak,0);
  assert.ok(zero.decoded>0);
  assert.deepEqual(state.open,[quiet,delayed,silent].map(row=>fixtureIdentity(row.id)));
});

test('native track selection chooses English in a multilingual file when the browser exposes AudioTrackList', {timeout:25000},async t=>{
  const tracksBrowser=await chromium.launch(chromiumOptions(['--enable-blink-features=AudioVideoTracks']));
  const bilingual=spec(1,'bilingual.mp4');
  const {page,play}=await setup(t,[bilingual],{chosenBrowser:tracksBrowser}).catch(async error=>{
    await tracksBrowser.close();throw error;
  });
  t.after(()=>tracksBrowser.close());
  const available=await page.evaluate(()=>typeof document.createElement('video').audioTracks?.length==='number');
  if(!available){t.skip('This Chromium build exposes no native audio track selection API even with AudioVideoTracks enabled.');return;}
  await play();await audible(page);
  const chosen=await pcm(page);
  assert.ok(chosen.english>chosen.french+18,JSON.stringify(chosen));
  await chooseOptions(page);
  const selector=page.locator('#player-audio-track');
  assert.equal(await selector.isVisible(),true);
  await selector.selectOption('0');
  await page.waitForFunction(()=>document.querySelector('video')?.audioTracks[0].enabled&&
    !document.querySelector('video')?.audioTracks[1].enabled);
  const switched=await pcm(page,{seek:5,observeMs:650});
  t.diagnostic(JSON.stringify({selectedEnglish:chosen,selectedFrench:switched}));
  assert.ok(switched.french>switched.english+15,JSON.stringify(switched));
});

test('external playback opens a fresh same-file ticket and uses only explicit returned progress', {timeout:22000},async t=>{
  const good=spec(1,'aac-eng.mp4');
  const {page,state,play}=await setup(t,[good],{android:true});
  await play();await audible(page);
  await chooseOptions(page);await page.getByRole('button',{name:'Play externally',exact:true}).click();
  const action=page.getByRole('link',{name:'Open in VLC'});
  await action.waitFor();
  const link=await action.getAttribute('href');
  assert.match(link,/^intent:\/\/player\.fixture\.invalid\/media\/[^#]+#Intent;.*package=org\.videolan\.vlc;end$/);
  assert.doesNotMatch(link,/account-key|position=/);
  assert.equal(state.external.length,1);
  assert.equal(state.external[0].videoId,fixtureIdentity(good.id));
  await action.click({noWaitAfter:true});
  await page.waitForFunction(()=>document.querySelector('video')?.paused);
  await page.waitForFunction(()=>document.querySelector('#external-status').textContent.includes('If no app opened'));
  await page.evaluate(()=>{
    Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.locator('#external-return-dialog[open]').waitFor();
  await page.locator('#external-return-time').fill('0:08');
  await page.getByRole('button',{name:'Save position'}).click();
  await page.waitForFunction(()=>Math.abs(document.querySelector('video').currentTime-8)<.15);
  assert.equal(await page.locator('video').evaluate(v=>v.paused),true);
  assert.equal(state.open.length,1);
  assert.ok(state.progress.some(time=>time===8));
});

test('closing a slow uncached check prevents a late switch, and a failed manual replacement keeps the original video', {timeout:30000},async t=>{
  const original=spec(1,'aac-eng.mp4'), waiting=spec(2,'aac-eng.mp4',{cached:false,delay:5000}),
    invalid=spec(3,'aac-eng.mp4',{failBrowser:true});
  const {page,state,play}=await setup(t,[original,waiting,invalid]);
  state.list=[original];
  await play();await audible(page);
  state.list=[original,invalid];
  await chooseOptions(page);await page.getByRole('button',{name:'Browse all versions'}).click();
  await page.locator('#source-dialog tr').filter({hasText:invalid.filename}).getByRole('button',{name:'Play',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#source-options [role=status]').textContent.includes('Could not open'));
  assert.equal(await page.locator('#playing-title').textContent(),original.filename);
  assert.equal(await page.locator('video').evaluate(v=>v.paused),false);
  assert.deepEqual(state.previews,[fixtureIdentity(invalid.id)]);
  await page.locator('#close-source').click();
  state.list=[original,waiting];
  await chooseOptions(page);await page.getByRole('button',{name:'Try different version'}).click();
  await page.waitForFunction(()=>document.querySelector('#player-message').textContent.includes('40%'));
  await page.getByRole('button',{name:'Cancel checks'}).click();
  await page.waitForFunction(()=>document.querySelector('#player-message').textContent.includes('checks stopped'));
  assert.equal(await page.locator('#playing-title').textContent(),original.filename);
  assert.deepEqual(state.writes,[{id:waiting.id,onlyCached:false}]);
});

test('ten candidate files retain exact language and codec evidence across contradictory names', {timeout:22000},async t=>{
  const files=['aac-fra.mp4','bilingual.mkv','aac-fra.mp4','ac3.mkv','eac3.mkv','dca.mkv',
    'no-audio.mp4','silent-aac.mp4','quiet-aac.mp4','delayed-aac.mkv'];
  const rows=files.map((file,index)=>spec(index+1,file,{suffix:'ENG.AAC.'+(index+1)}));
  const {page,state}=await setup(t,rows);
  const observations=await page.evaluate(async ids=>{
    const headers={Authorization:'Bearer '+sessionStorage.getItem('torbox-web-session'),'Content-Type':'application/json'};
    const found=[];
    for(const videoId of ids){
      const response=await fetch('/api/playback/inspect',{method:'POST',headers,body:JSON.stringify({videoId})});
      found.push(await response.json());
    }
    return found;
  },rows.map(row=>fixtureIdentity(row.id)));
  assert.equal(observations.length,10);
  assert.ok(observations.every(row=>row.state==='inspected'));
  assert.equal(new Set(observations.map(row=>row.asset)).size,10);
  const audio=observations.map(row=>row.tracks.filter(track=>track.kind==='audio').map(track=>[track.language,track.codec]));
  assert.deepEqual(audio.slice(0,7),[[['fra','AAC']],[['fra','AAC'],['eng','AAC']],[['fra','AAC']],
    [['eng','AC3']],[['eng','EAC3']],[['eng','DTS']],[]]);
  assert.deepEqual(audio.slice(7),Array(3).fill([['eng','AAC']]));
  assert.deepEqual(state.open,[]);
  assert.equal(state.writes.length,0);
});

test('all versions includes rows beyond the fast list and combines independent filters', {timeout:22000},async t=>{
  const rows=Array.from({length:55},(_,index)=>spec(index+1,'aac-eng.mp4',{
    cached:(index+1)%2!==0,resolution:(index+1)%3===0?'480p':'720p',suffix:'ENG.Cut'+(index+1)}));
  const {page,state,play}=await setup(t,rows);
  state.list=[rows[0]];
  await play();await audible(page);
  state.list=rows;
  await chooseOptions(page);await page.getByRole('button',{name:'Browse all versions'}).click();
  const dialog=page.locator('#source-dialog');
  await dialog.getByRole('button',{name:'Refresh results'}).waitFor();
  assert.match(await dialog.locator('[role=status]').textContent(),/55 versions loaded/);
  await dialog.getByLabel('Audio language').selectOption('english');
  await dialog.getByLabel('TorBox availability').selectOption('cached');
  await dialog.getByLabel('Resolution').selectOption('720p');
  const input=dialog.getByLabel('Search versions');
  await input.fill('Cut53');await input.press('Enter');
  assert.equal(await dialog.locator('tbody tr').count(),1);
  assert.match(await dialog.locator('tbody').textContent(),/Cut53/);
  await dialog.getByLabel('Resolution').selectOption('480p');
  assert.equal(await dialog.getByText('No loaded versions match these filters.').isVisible(),true);
  assert.equal(state.writes.length,0);
});

test('an explicit wrong-language report overrides a real misleading track tag after reload', {timeout:25000},async t=>{
  const wronglyTagged=spec(1,'mislabeled.mp4',{suffix:'ENG.AAC'}), good=spec(2,'aac-eng.mp4',{resolution:'480p',suffix:'ENG.AAC'});
  const {page,state,play}=await setup(t,[wronglyTagged,good]);
  state.list=[wronglyTagged];
  await play();await audible(page);
  const first=await pcm(page);
  assert.ok(first.french>first.english+18);
  state.list=[wronglyTagged,good];
  await chooseOptions(page);await page.getByRole('button',{name:'Report wrong language'}).click();
  await page.waitForFunction(()=>document.querySelector('#playing-title').textContent.includes('480p'));
  await audible(page);
  assert.ok((await pcm(page)).english>first.english+18);
  const stored=await page.evaluate(()=>JSON.parse(localStorage.getItem('torbox-file-track-feedback-v1')));
  assert.equal(stored[0].outcome,'wrong-language');
  assert.equal(stored[0].track,'2');
  assert.doesNotMatch(JSON.stringify(stored),/fixture-account-key|tb-cdn|no-sound/);
  await page.reload();await page.locator('#catalog-type').selectOption('series');
  await page.locator('#catalog-grid button').first().click();
  await play();await audible(page);
  assert.equal(state.open.at(-1),fixtureIdentity(good.id));
});

test('rate-limited foreground preparation keeps the original file and explains the temporary stop', {timeout:20000},async t=>{
  const first=spec(1,'aac-eng.mp4'), second=spec(2,'opus.webm',{cached:false,hint:'Opus'});
  const {page,state,play}=await setup(t,[first,second]);
  state.list=[first];
  await play();await audible(page);
  state.list=[first,second];state.rateLimit=true;
  await chooseOptions(page);await page.getByRole('button',{name:'Try different version'}).click();
  await page.waitForFunction(()=>document.querySelector('#player-message').textContent.includes('limiting checks'));
  assert.equal(await page.locator('#playing-title').textContent(),first.filename);
  assert.deepEqual(state.open,[fixtureIdentity(first.id)]);
  assert.equal(await page.locator('video').evaluate(video=>video.paused),false);
});
