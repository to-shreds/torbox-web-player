import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.mjs';
import { TorBox } from '../lib/torbox.mjs';
import { externalPlaybackLinks, normalizeExternalPending, parseExternalPosition } from '../public/external-playback.js';
import { exactTrackFeedback, applyTrackMemory, recordTrackFeedback } from '../public/source-memory.js';

const view = 'viewer-1', videoId = 'torrents:7:2';
const origin = 'https://to-shreds.github.io';
const context = { current: {type:'series',id:'tt1234567',season:2,episode:6}, title:'Fixture Show' };

test('external and candidate tickets stay tied to the exact file and keep the browser progress lease', async t => {
  const file = { id: videoId, title: 'Example.S02E06.mkv', state: 'Ready to watch' };
  let timestamp=Date.now(), mediaProbes=0;
  const provider = {
    resolveForRelay: async id => ({file:{...file,id},upstreamUrl:'https://fixture.tb-cdn.io/episode?token=fixture-provider-key'})
  };
  const app=createApp({env:{AUTH_MODE:'api-key',PUBLIC_ORIGIN:origin},now:()=>timestamp,provider,
    mediaProbeFetch:async()=>{mediaProbes++;throw new Error('unexpected metadata request');}});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{app.server.closeAllConnections();app.server.close(resolve);}));
  const root='http://127.0.0.1:'+app.server.address().port;
  const owner=app.sessions.create(), other=app.sessions.create(), guest=app.sessions.create();
  guest.row.guest=true;guest.row.allowedVideos=new Set([videoId]);
  const data={viewer:view,videoId};
  const post=(json, session=owner.id)=>fetch(root+'/api/playback',{method:'POST',headers:{Origin:origin,
    Authorization:'Bearer '+session,'Content-Type':'application/json'},body:JSON.stringify(json)});
  const first=await (await post(data)).json();
  const external=await (await post({...data,external:true})).json();
  assert.equal(external.fileId,videoId);
  assert.equal(external.external,true);
  assert.notEqual(external.mediaUrl,first.mediaUrl);
  assert.equal(external.leaseId,undefined);
  assert.doesNotMatch(JSON.stringify(external),/fixture-provider-key|tb-cdn\.io/);
  const preview=await (await post({...data,preview:true})).json();
  assert.equal(preview.candidate,true);
  const update=await fetch(root+'/api/progress',{method:'PUT',headers:{Origin:origin,Authorization:'Bearer '+owner.id,
    'Content-Type':'application/json'},body:JSON.stringify({...data,leaseId:first.leaseId,seq:1,position:123,duration:400})});
  assert.equal((await update.json()).saved,true);
  assert.equal((await post({...data,external:true},guest.id)).status,403);
  assert.equal((await post({...data,candidate:preview.mediaUrl},other.id)).status,409);
  assert.equal((await post({...data,videoId:'torrents:7:3',candidate:preview.mediaUrl})).status,409);
  const promoted=await (await post({...data,candidate:preview.mediaUrl})).json();
  assert.notEqual(promoted.leaseId,first.leaseId);
  assert.equal(promoted.progress.position,123);
  assert.equal((await post({...data,candidate:preview.mediaUrl})).status,409);
  const ranged=()=>fetch(root+external.mediaUrl,{headers:{Range:'bytes=100-'},redirect:'manual'});
  const redirect=await ranged();
  assert.equal(redirect.status,307);assert.equal((await redirect.arrayBuffer()).byteLength,0);
  assert.equal(new URL(redirect.headers.get('location')).hostname,'fixture.tb-cdn.io');
  assert.equal(mediaProbes,0);
  assert.equal((await fetch(root+external.mediaUrl,{redirect:'manual',headers:{Authorization:'Bearer '+other.id}})).status,404);
  timestamp+=2*3600000+1;
  assert.equal((await ranged()).status,401);
  assert.equal((await fetch(root+'/api/playback/inspect',{method:'POST',headers:{Origin:origin,
    'Content-Type':'application/json'},body:JSON.stringify(data)})).status,401);
});

test('checks the documented account plan and Pro endpoint without returning stream secrets', async () => {
  let plan=1, calls=[], restricted=false;
  const tb=new TorBox({key:'fixture-conversion-key',fetchFn:async (input,options)=>{
    const url=new URL(input);
    assert.equal(options.headers.Authorization,'Bearer fixture-conversion-key');
    calls.push(url.pathname);
    const success=data=>Response.json({success:true,data});
    if(url.pathname.endsWith('/me'))return success({plan,email:'private-fixture@example.invalid'});
    if(url.pathname.endsWith('/mylist'))return success({id:7,hash:'b'.repeat(40),download_finished:true,download_present:true,files:[{id:2,name:'episode.mkv',size:5000}]});
    assert.equal(url.pathname.endsWith('/createstream'),true);
    assert.equal(url.searchParams.get('file_id'),'2');
    assert.equal(url.searchParams.get('chosen_audio_index'),'0');
    assert.equal(url.searchParams.get('scrobbling_enabled'),'false');
    if (restricted) return Response.json({success:false,error:'PLAN_RESTRICTED_FEATURE',detail:'unused'}, {status:500});
    return success({id:7,file_id:2,hls_url:'https://studio.invalid?token=private',presigned_token:'private'});
  }});
  assert.deepEqual(await tb.conversionStatus(videoId),{state:'plan-ineligible',checked:'account-plan'});
  assert.deepEqual(calls,['/v1/api/user/me']);
  plan=2;restricted=true;
  assert.deepEqual(await tb.conversionStatus(videoId),{state:'plan-ineligible',checked:'create-stream'});
  restricted=false;
  assert.deepEqual(await tb.conversionStatus(videoId),{state:'stream-created',checked:'create-stream'});
});

test('external links are opaque, support an explicit app choice, and do not promise automatic seeking', () => {
  const url='https://player.example/media/'+'a'.repeat(43);
  const links=externalPlaybackLinks(url,'https://player.example');
  assert.equal(links.ticket,url);
  assert.match(links.vlc,/package=org\.videolan\.vlc/);
  assert.match(links.chooser,/type=video\/\*/);
  assert.doesNotMatch(JSON.stringify(links),/position|#t=|browser_fallback_url/);
  for(const bad of [url+'?token=x',url+'#start','https://unsafe.example/media/'+'a'.repeat(43),'http://player.example/media/'+'a'.repeat(43)])
    assert.throws(()=>externalPlaybackLinks(bad,'https://player.example'));
  const stored=normalizeExternalPending({context,viewer:view,position:11,duration:22,startedAt:100,mediaUrl:url,providerKey:'unused'},101);
  assert.equal(stored.position,11);assert.equal(stored.context.current.episode,6);
  assert.doesNotMatch(JSON.stringify(stored),/mediaUrl|player\.example|providerKey/);
  assert.equal(parseExternalPosition('1:02:03'),3723);assert.equal(parseExternalPosition('1:70'),null);
});

test('explicit feedback survives reload but is limited to the exact device, track and expiry', () => {
  const values=new Map(), store={getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)};
  const source={asset:'a'.repeat(64),filename:'Show.S02E06.720p-GRP.mkv',container:'mkv',audioCodecs:['AAC'],resolution:'720p'};
  const options={now:100,device:'Android:Chrome/151'};
  const target=context.current;
  assert.ok(recordTrackFeedback(target,source,'2','wrong-language',store,options));
  assert.equal(exactTrackFeedback(source,store,options)('2'),'wrong-language');
  assert.equal(exactTrackFeedback(source,store,options)('3'),'');
  assert.equal(exactTrackFeedback(source,store,{...options,device:'Android:Chrome/152'})('2'),'');
  assert.equal(exactTrackFeedback({...source,asset:'b'.repeat(64)},store,options)('2'),'');
  assert.equal(exactTrackFeedback(source,store,{...options,now:30*86400000})('2'),'');
  assert.equal(recordTrackFeedback(target,source,'2','decoded',store,options),false);
  assert.ok(recordTrackFeedback(target,source,{id:'2',codec:'AAC'},'english-confirmed',store,options));
  assert.equal(exactTrackFeedback(source,store,options)('2'),'english-confirmed');
  const [next]=applyTrackMemory({...target,episode:7},[{...source,asset:'b'.repeat(64),filename:'Show.S02E07.720p-GRP.mkv'}],store,options);
  assert.equal(next.familyAudio,true);assert.equal(next.exactAudio,false);
  assert.ok(recordTrackFeedback(target,source,'','clear',store,options));
  assert.equal(exactTrackFeedback(source,store,options)('2'),'');
});
