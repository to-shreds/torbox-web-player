import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';
import { startFixture, target } from './fixture.mjs';
let browser,fixture;
const media=await readFile(new URL('../fixtures/fixture.mp4',import.meta.url));
before(async()=>{browser=await chromium.launch({headless:true,...(process.env.CHROME_EXECUTABLE?{executablePath:process.env.CHROME_EXECUTABLE}:{}),args:['--no-sandbox','--autoplay-policy=no-user-gesture-required']});fixture=await startFixture();});
after(async()=>{await browser?.close();await fixture?.close();});
async function pageFor(t,{saved=false,mediaMode='play',speedTimeouts=false,signedIn=true}={}){
  Object.assign(fixture.control,{sessionDelay:0,progressDelay:0,statusDelay:0,lookupDelay:0,cached:true,created:false,creates:0,lookupCalls:0,prepareCalls:0,playbackCalls:0,mediaFetches:0,logins:0});
  fixture.discovery.tickets.clear();fixture.discovery.operations.clear();
  const context=await browser.newContext({viewport:{width:412,height:915},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const page=await context.newPage(),errors=[];page.setDefaultTimeout(8000);
  page.on('pageerror',error=>errors.push(error.message));
  t.after(async()=>{await context.close();assert.deepEqual(errors,[]);});
  const token=signedIn?fixture.session():'';
  await page.addInitScript(({token,speedTimeouts})=>{
    if(token)sessionStorage.setItem('torbox-web-session',token);
    if(speedTimeouts){const original=window.setTimeout;window.setTimeout=(fn,ms,...args)=>original(fn,ms===25000?250:ms,...args);}
  },{token,speedTimeouts});
  // Playwright routes only the first URL in a redirect chain. Verify the actual
  // backend's header-only redirect, then stand in for the CDN with our own tiny
  // generated MP4. No test contacts TorBox or sends real video through the app.
  await context.route('**/media/*',async route=>{
    const redirect=await route.fetch({maxRedirects:0});
    assert.equal(redirect.status(),307);
    assert.equal((await redirect.body()).length,0);
    assert.equal(new URL(redirect.headers().location).hostname,'store.tb-cdn.io');
    if(mediaMode==='hang')return;
    if(mediaMode==='fail')return route.abort('failed');
    const range=route.request().headers().range;
    let start=0,end=media.length-1;
    if(range){const match=/bytes=(\d+)-(\d*)/.exec(range);if(match){start=Number(match[1]);if(match[2])end=Math.min(Number(match[2]),end);}}
    return route.fulfill({status:range?206:200,headers:{'Content-Type':'video/mp4','Accept-Ranges':'bytes',...(range?{'Content-Range':`bytes ${start}-${end}/${media.length}`}:{})},body:media.subarray(start,end+1)});
  });
  await context.route('https://**/*',route=>route.abort());
  if(saved){
    // Seed through the real history API once the origin is available, then reload.
    await page.goto(fixture.origin);await page.waitForSelector('#workspace:not([hidden])');
    await page.evaluate(async()=>{const {recordRecent}=await import('./history.js?v=release-1.2.29-grounded-discovery.1');recordRecent({current:{type:'series',id:'tt1234567',season:1,episode:1},title:'Fixture Show',episodeName:'One'},40,120);});
  }
  return{page,context,token,errors};
}
async function seriesHome(page){await page.waitForSelector('#workspace:not([hidden])');await page.locator('#catalog-type').selectOption('series');await page.waitForSelector('#catalog-grid button');}
async function home(page){await page.goto(fixture.origin);await seriesHome(page);}
async function playEpisode(page,number=1){
  await page.locator('#catalog-grid button').first().click();
  await page.locator('#episode-area button').filter({hasText:/^Play$/}).nth(number-1).click();
  await page.waitForFunction(()=>document.querySelector('#video-slot video')?.currentTime>0);
}

const artworkPixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aH0cAAAAASUVORK5CYII=','base64');
async function mountArtwork(page,url){
  await page.evaluate(async url=>{
    const {bindArtworkImage}=await import('./discover.js?v=release-1.2.8-party.1');
    const img=document.createElement('img');img.id='artwork-regression';img.alt='Artwork fixture';img.style.cssText='position:fixed;top:0;left:0;width:40px;height:60px';document.body.append(img);
    bindArtworkImage(img,url,'tt6933238');
  },url);
}
test('browser loads artwork at the actual redirect destination under the production image CSP',async t=>{
  const {page,context}=await pageFor(t);let liveRequests=0;
  // Playwright interception handles only the first URL of a redirected request.
  // Probe the real chain separately and test its destination against real CSP.
  await context.route('https://live.metahub.space/poster/small/tt6933238/img',route=>{liveRequests++;return route.fulfill({contentType:'image/png',body:artworkPixel});});
  await page.goto(fixture.origin);await page.waitForSelector('#workspace:not([hidden])');
  await mountArtwork(page,'https://live.metahub.space/poster/small/tt6933238/img');
  await page.waitForFunction(()=>document.querySelector('#artwork-regression')?.naturalWidth===1);
  assert.equal(liveRequests,1);assert.equal(await page.locator('#artwork-regression').isVisible(),true);
});
test('browser blocks an untrusted redirect and recovers with the title-specific medium poster',async t=>{
  const {page,context}=await pageFor(t);let evilRequests=0,mediumRequests=0;
  await context.route('https://images.metahub.space/poster/small/tt6933238/img',route=>route.fulfill({status:307,headers:{location:'https://evil.example/poster.jpg'}}));
  await context.route('https://evil.example/**',route=>{evilRequests++;return route.abort();});
  await context.route('https://images.metahub.space/poster/medium/tt6933238/img',route=>{mediumRequests++;return route.fulfill({contentType:'image/png',body:artworkPixel});});
  await page.goto(fixture.origin);await page.waitForSelector('#workspace:not([hidden])');
  await mountArtwork(page,'https://images.metahub.space/poster/small/tt6933238/img');
  await page.waitForFunction(()=>document.querySelector('#artwork-regression')?.naturalWidth===1);
  assert.equal(evilRequests,0);assert.equal(mediumRequests,1);
});

test('full UI login, browse, playback and seeking verify the CDN redirect with synthetic media',async t=>{
  const {page}=await pageFor(t,{signedIn:false});await page.goto(fixture.origin);
  await page.locator('#api-key').fill('fixture-master-key');await page.locator('#login-form button[type=submit]').click();
  await seriesHome(page);await playEpisode(page);
  await page.evaluate(()=>{document.querySelector('#video-slot video').currentTime=30;});
  await page.waitForFunction(()=>document.querySelector('#video-slot video').currentTime>=30);
  assert.equal(fixture.control.mediaFetches,0);assert.equal(fixture.control.playbackCalls,1);
});

test('catalog renders while a slow TorBox health check is still pending',async t=>{
  const {page}=await pageFor(t);fixture.control.statusDelay=4000;
  const start=performance.now();await home(page);
  assert.ok(performance.now()-start<2500);
});

test('resume keeps the local rewind position and a visible overlay until real playback',async t=>{
  const {page}=await pageFor(t,{saved:true});await home(page);
  await page.locator('#recent-list .recent-card').click();
  await page.waitForFunction(()=>document.querySelector('#video-slot video')?.currentTime>=30&&document.querySelector('#resume-overlay').hidden);
  assert.ok(await page.locator('#resume-overlay').isHidden());
  const position=await page.locator('#video-slot video').evaluate(video=>video.currentTime);assert.ok(position>=30&&position<35);
});

test('canceling Resume during slow source lookup cannot reopen the player',async t=>{
  const {page}=await pageFor(t,{saved:true});fixture.control.lookupDelay=650;await home(page);
  await page.locator('#recent-list .recent-card').click();await page.locator('#cancel-resume').click();
  await page.waitForTimeout(900);
  assert.equal(fixture.control.playbackCalls,0);assert.ok(await page.locator('#resume-overlay').isHidden());assert.equal(await page.locator('#player').evaluate(el=>el.open),false);
});

test('closing a title during a slow Play request prevents late playback',async t=>{
  const {page}=await pageFor(t);fixture.control.lookupDelay=650;await home(page);
  await page.locator('#catalog-grid button').first().click();await page.locator('#episode-area button').filter({hasText:/^Play$/}).first().click();
  await page.locator('#close-title').click();await page.waitForTimeout(900);
  assert.equal(fixture.control.playbackCalls,0);assert.equal(await page.locator('#player').evaluate(el=>el.open),false);
});

test('details prepare the exact ready episode before Play and reuse the result without another lookup',async t=>{
  const {page}=await pageFor(t);fixture.control.lookupDelay=1000;await home(page);
  const prepared=page.waitForResponse(response=>response.url().includes('/api/discover/prepare')&&response.status()===200);
  await page.locator('#catalog-grid button').first().click();await prepared;
  assert.equal(fixture.control.playbackCalls,0);assert.equal(fixture.control.lookupCalls,1);assert.equal(fixture.control.prepareCalls,1);
  const start=performance.now();await page.locator('#episode-area button').filter({hasText:/^Play$/}).first().click();
  await page.waitForFunction(()=>document.querySelector('#video-slot video')?.currentTime>0);
  const elapsed=performance.now()-start;t.diagnostic(`Warmed Play to first synthetic video frame: ${Math.round(elapsed)}ms; source lookup fixture delay: 1000ms.`);
  assert.ok(elapsed<900,'warmed playback should skip the synthetic 1-second lookup');
  assert.equal(fixture.control.lookupCalls,1);assert.equal(fixture.control.prepareCalls,1);assert.equal(fixture.control.mediaFetches,0);
});

for(const identityMismatch of [false,true])test(`${identityMismatch?'a mismatched':'an uncached'} fast batch waits for later cached exact results before offering preparation`,async t=>{
  const {page,context}=await pageFor(t);let early=0,complete=0;
  await context.route('**/api/discover/lookup?**',async route=>{
    const url=new URL(route.request().url()),full=url.searchParams.get('complete')==='1';
    if(full){complete++;await new Promise(resolve=>setTimeout(resolve,250));}else early++;
    const filename=!full&&identityMismatch?'Fixture.Show.S01E02.Two.720p.H264.AAC.mp4':'Fixture.Show.S01E01.One.720p.H264.AAC.mp4';
    return route.fulfill({contentType:'application/json',body:JSON.stringify({complete:full,sources:[{hash:(full?'a':'d').repeat(40),title:filename,filename,resolution:'720p',videoCodec:'H264',audioCodecs:['AAC'],provider:'Fixture'}]})});
  });
  await home(page);await playEpisode(page);
  assert.equal(early,1);assert.equal(complete,1);assert.equal(fixture.control.prepareCalls,1);assert.equal(fixture.control.creates,0);
  assert.equal(fixture.control.playbackCalls,1);assert.equal(await page.locator('#play-fallback').textContent(),'');
});

test('uncached details prefetch never starts a TorBox download or opens the player',async t=>{
  const {page}=await pageFor(t);fixture.control.cached=false;await home(page);
  const sources=page.waitForResponse(response=>response.url().includes('/api/discover/sources')&&response.status()===200);
  await page.locator('#catalog-grid button').first().click();await sources;await page.waitForTimeout(100);
  assert.equal(fixture.control.creates,0);assert.equal(fixture.control.prepareCalls,0);assert.equal(fixture.control.playbackCalls,0);
  assert.equal(await page.locator('#player').evaluate(el=>el.open),false);
});

test('closing details cancels warm work without late preparation or playback',async t=>{
  const {page}=await pageFor(t);fixture.control.lookupDelay=650;await home(page);
  await page.locator('#catalog-grid button').first().click();await page.locator('#close-title').click();await page.waitForTimeout(900);
  assert.equal(fixture.control.prepareCalls,0);assert.equal(fixture.control.playbackCalls,0);
});

test('future release dates are readable and manual Play opens the exact episode despite the catalog date',async t=>{
  const {page}=await pageFor(t);
  const catalog=fixture.discovery.catalog,original=catalog.meta;
  catalog.meta=async function(...args){
    const meta=await original.apply(this,args);
    if(meta.type!==target.type||meta.id!==target.id)return meta;
    return {...meta,episodes:meta.episodes.map(e=>e.episode>=2?{...e,released:'2099-12-04T00:00:00.000Z'}:e)};
  };
  t.after(()=>{catalog.meta=original;});
  await home(page);
  await page.locator('#catalog-grid button').first().click();
  const rows=page.locator('#episode-area .episode-row');
  await rows.nth(1).waitFor();
  assert.equal(await rows.first().locator('.episode-release-date').count(),0);
  const row=rows.nth(1),date=row.locator('time');
  assert.equal(await date.textContent(),'Expected Dec 4, 2099');
  assert.equal(await date.getAttribute('datetime'),'2099-12-04T00:00:00.000Z');
  assert.equal(await date.isVisible(),true);
  assert.equal(await row.getByRole('button',{name:'Play',exact:true}).isEnabled(),true);
  await row.getByRole('button',{name:'Play',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#playing-title').textContent.includes('S01E02')&&document.querySelector('#video-slot video')?.currentTime>0);
  assert.equal(fixture.control.creates,0);
  assert.equal(fixture.control.mediaFetches,0);
  await page.locator('#video-slot video').evaluate(video=>{video.currentTime=112;});
  assert.equal(await page.locator('#up-next-card').isVisible(),false);
});
test('next episode warms before the credits window and is reused during auto-next',async t=>{
  const {page}=await pageFor(t);await home(page);await playEpisode(page);
  fixture.control.lookupDelay=500;
  const prepared=page.waitForResponse(response=>response.url().includes('/api/discover/prepare')&&response.status()===200);
  await page.locator('#video-slot video').evaluate(video=>{video.currentTime=32;});await prepared;
  assert.equal(await page.locator('#up-next-card').isVisible(),false);assert.equal(fixture.control.lookupCalls,2);
  await page.locator('#video-slot video').evaluate(video=>{video.currentTime=112;});
  await page.locator('#play-next-now').waitFor({state:'visible'});await page.locator('#play-next-now').click();
  await page.waitForFunction(()=>document.querySelector('#playing-title').textContent.includes('S01E02')&&document.querySelector('#video-slot video')?.currentTime>0);
  assert.equal(fixture.control.lookupCalls,2);assert.equal(fixture.control.mediaFetches,0);
});

test('slow progress saves do not block auto-next and the actual video element survives',async t=>{
  const {page}=await pageFor(t);await home(page);await playEpisode(page);
  fixture.control.progressDelay=6000;
  const oldSource=await page.locator('#video-slot video').evaluate(video=>video.src);
  await page.locator('#video-slot video').evaluate(video=>{video.dataset.identity='original';video.currentTime=112;});
  await page.locator('#play-next-now').waitFor({state:'visible'});
  const start=performance.now();await page.locator('#play-next-now').click();
  await page.waitForFunction(old=>{const v=document.querySelector('#video-slot video');return document.querySelector('#playing-title').textContent.includes('S01E02')&&v?.src!==old&&v.currentTime>0&&v.currentTime<5&&!v.paused;},oldSource);
  assert.ok(performance.now()-start<3000);assert.equal(await page.locator('#video-slot video').getAttribute('data-identity'),'original');
});

test('an expired background progress session does not stop a playing video',async t=>{
  const {page,token}=await pageFor(t);await home(page);await playEpisode(page);
  fixture.sessions.revoke(fixture.sessions.read(token).id);
  await page.locator('#video-slot video').evaluate(video=>{video.currentTime=20;});await page.waitForTimeout(400);
  assert.equal(await page.locator('#player').evaluate(el=>el.open),true);assert.ok(await page.locator('#login').isHidden());
  assert.equal(await page.locator('#video-slot video').evaluate(video=>video.paused),false);
});

test('hung initial media reaches a bounded failure and clears the resume overlay',async t=>{
  const {page}=await pageFor(t,{saved:true,mediaMode:'hang',speedTimeouts:true});await home(page);
  await page.locator('#recent-list .recent-card').click();
  await page.waitForFunction(()=>document.querySelector('#player-message').textContent.includes('did not start'),undefined,{timeout:5000});
  assert.ok(await page.locator('#resume-overlay').isHidden());assert.ok(fixture.control.playbackCalls<=3);
});

test('Resume offers in-app preparation, with no uncached write until explicitly selected',async t=>{
  const {page}=await pageFor(t,{saved:true});fixture.control.cached=false;await home(page);
  await page.locator('#recent-list .recent-card').click();await page.locator('#play-fallback button').first().waitFor();
  assert.equal(fixture.control.creates,0);assert.ok(await page.locator('#resume-overlay').isHidden());
  await page.locator('#play-fallback button').first().click();await page.waitForFunction(()=>document.querySelector('#video-slot video')?.currentTime>0);
  assert.equal(fixture.control.creates,1);
});

test('service startup can exceed the old 22-second cutoff without forcing a reload',async t=>{
  const {page}=await pageFor(t);fixture.control.sessionDelay=23000;
  await page.goto(fixture.origin);await page.waitForSelector('#workspace:not([hidden])',{timeout:30000});
  assert.ok(await page.locator('#loading').isHidden());
});

test('rapid episode choices play only the last selected episode',async t=>{
  const {page}=await pageFor(t);fixture.control.lookupDelay=350;await home(page);
  await page.locator('#catalog-grid button').first().click();
  const choices=page.locator('#episode-area .episode-actions button.primary');
  await choices.nth(0).click();await choices.nth(1).click();
  await page.waitForFunction(()=>document.querySelector('#video-slot video')?.currentTime>0);
  assert.match(await page.locator('#playing-title').textContent(),/S01E02/);
  assert.equal(fixture.control.playbackCalls,1);
});

test('a remembered encrypted key reconnects after a backend session restart',async t=>{
  const {page}=await pageFor(t);await home(page);
  await page.evaluate(async()=>{const {rememberApiKey}=await import('./vault.js?v=release-1.2.8-party.1');await rememberApiKey('fixture-master-key');});
  fixture.sessions.revokeAll();
  await page.locator('#catalog-grid button').first().click();
  await page.locator('#episode-area button').filter({hasText:/^Play$/}).first().waitFor();
  assert.equal(fixture.control.logins,1);assert.ok(await page.locator('#login').isHidden());
});

test('startup errors show a working Try again button',async t=>{
  const {page}=await pageFor(t);let fail=true;
  await page.route('**/api/session',route=>fail?route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'STARTING',message:'Still starting'})}):route.continue());
  await page.goto(fixture.origin);await page.locator('#startup-retry').waitFor();
  assert.match(await page.locator('#startup-stage').textContent(),/Could not open/);
  fail=false;await page.locator('#startup-retry').click();await page.waitForSelector('#workspace:not([hidden])');
  assert.ok(await page.locator('#loading').isHidden());
});

test('auto-next reuses the current decoded-audio season pack after verifying the next exact episode',async t=>{
  const prior={lookup:fixture.sourceLookup.lookup,request:fixture.provider.request,
    resolveForRelay:fixture.provider.resolveForRelay,cached:fixture.discovery.gateway.cached};
  t.after(()=>{
    fixture.sourceLookup.lookup=prior.lookup;fixture.provider.request=prior.request;
    fixture.provider.resolveForRelay=prior.resolveForRelay;fixture.discovery.gateway.cached=prior.cached;
  });
  const pack={id:1,hash:'a'.repeat(40),name:'Fixture Show',download_finished:true,download_present:true,files:[
    {id:0,short_name:'Fixture.Show.S01E01.One.1080p.H264.AAC.mp4',mimetype:'video/mp4',size:2500000},
    {id:1,short_name:'Fixture.Show.S01E02.Two.1080p.H264.AAC.mp4',mimetype:'video/mp4',size:2500000}
  ]};
  const alternative={id:2,hash:'b'.repeat(40),name:'Fixture Show',download_finished:true,download_present:true,files:[
    {id:0,short_name:'Fixture.Show.S01E02.Two.720p.H264.AAC.mp4',mimetype:'video/mp4',size:1000000}
  ]};
  const items=[pack,alternative],lookups=[],played=[];
  const row=(item,file=0)=>({hash:item.hash,title:item.files[file].short_name,
    filename:item.files[file].short_name,resolution:item===pack?'1080p':'720p',
    videoCodec:'H264',audioCodecs:['AAC'],size:item===pack?2500000000:250000000,provider:'Season pack test'});
  fixture.sourceLookup.lookup=async(query,options={})=>{
    fixture.control.lookupCalls++;lookups.push({episode:query.episode,fast:options.fast===true,complete:options.complete===true});
    if(query.episode===1)return{complete:true,sources:[row(pack,0)]};
    const full=options.complete===true;
    return{complete:full,sources:full?[row(alternative),row(pack,1)]:[row(alternative)]};
  };
  fixture.discovery.gateway.cached=async hashes=>Object.fromEntries(hashes.map(hash=>{
    const item=items.find(x=>x.hash===hash);
    return[hash,{cached:!!item,files:item?item.files.map(f=>({name:f.short_name,size:f.size,mime:f.mimetype})):[]}];
  }));
  fixture.provider.request=async (_path,params)=>params?.id?items.find(x=>x.id===Number(params.id)):items;
  fixture.provider.resolveForRelay=async id=>{
    const [kind,itemId,fileId]=String(id).split(':');
    const item=items.find(x=>x.id===Number(itemId)),file=item?.files.find(f=>f.id===Number(fileId));
    assert.equal(kind,'torrents');assert.ok(file,'the backend must select the exact episode file');
    played.push({torrent:item.id,file:file.id,title:file.short_name});
    return{file:{id,title:file.short_name,mime:'video/mp4',state:'Ready to watch'},
      upstreamUrl:'https://store.tb-cdn.io/fixture.mp4?token=fixture-master-key'};
  };
  const {page}=await pageFor(t);await home(page);await playEpisode(page);
  await page.waitForFunction(()=>document.querySelector('#video-slot video')?.webkitAudioDecodedByteCount>0,
    null,{timeout:15000});
  assert.deepEqual(played.map(x=>[x.torrent,x.file]),[[1,0]]);
  const warmed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/discover/prepare'&&response.status()===200);
  await page.locator('#video-slot video').evaluate(video=>{video.currentTime=32;});
  const warmResult=await (await warmed).json();
  assert.equal(warmResult.file?.title,pack.files[1].short_name);
  assert.ok(lookups.some(x=>x.episode===2&&x.fast),'auto-next starts with the standard fast lookup');
  assert.ok(lookups.some(x=>x.episode===2&&x.complete),
    'preloader must expand an incomplete lookup before giving up on the current torrent');
  await page.locator('#video-slot video').evaluate(video=>{video.currentTime=112;});
  await page.locator('#play-next-now').waitFor({state:'visible'});
  await page.locator('#play-next-now').click();
  await page.waitForFunction(()=>document.querySelector('#playing-title').textContent.includes('S01E02')&&
    document.querySelector('#video-slot video')?.currentTime>0);
  assert.deepEqual(played.map(x=>[x.torrent,x.file]),[[1,0],[1,1]],
    'episode two must use the same hash but a different validated video-file ID');
  assert.equal(fixture.control.creates,0,'next episode must remain cached-only');
  assert.equal(fixture.control.mediaFetches,0,'all media continues directly from the CDN');
});

test('episode recap button uses real settings, exact episode lookup and safe seeking',async t=>{
  const {page,context}=await pageFor(t);let requests=0;
  await page.addInitScript(()=>localStorage.setItem('torbox-settings-v1',JSON.stringify({skipRecap:'button',skipIntro:'off'})));
  await context.route('https://stremio-web-ai.vercel.app/api/episode-segments?**',async route=>{
    requests++;
    const params=new URL(route.request().url()).searchParams;
    assert.equal(params.get('imdb_id'),'tt1234567');assert.equal(params.get('season'),'1');assert.equal(params.get('episode'),'1');
    return route.fulfill({status:200,contentType:'application/json',headers:{'Access-Control-Allow-Origin':new URL(fixture.origin).origin,'Vary':'Origin'},body:JSON.stringify({imdb_id:'tt1234567',season:1,episode:1,media_type:'tv',is_movie:false,recap:{start_sec:0,end_sec:12,confidence:.96,submission_count:3},intro:{start_sec:20,end_sec:32,confidence:.96,submission_count:3}})});
  });
  await home(page);await playEpisode(page);await page.waitForSelector('#skip-episode-segment:not([hidden])');
  assert.equal(await page.locator('#skip-episode-segment').textContent(),'Skip recap');assert.equal(requests,1);
  await page.locator('#skip-episode-segment').click();
  await page.waitForFunction(()=>document.querySelector('#video-slot video')?.currentTime>=12&&document.querySelector('#skip-episode-segment').hidden);
  await page.evaluate(()=>{document.querySelector('#video-slot video').currentTime=22;});
  await page.waitForFunction(()=>document.querySelector('#video-slot video')?.currentTime>=22);
  assert.equal(await page.locator('#skip-episode-segment').isHidden(),true);
});
test('default settings never query IntroDB for an episode',async t=>{
  const {page,context}=await pageFor(t);let requests=0;
  await context.route('https://stremio-web-ai.vercel.app/api/episode-segments?**',route=>{requests++;return route.abort();});
  await home(page);await playEpisode(page);assert.equal(requests,0);assert.ok(await page.locator('#skip-episode-segment').isHidden());
});
