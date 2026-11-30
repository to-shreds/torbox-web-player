import test from 'node:test';
import assert from 'node:assert/strict';
import {externalPlaybackLinks,trustedExternalTicket,normalizeExternalPending,parseExternalPosition,saveExternalPending,getExternalPending,getExternalPreferences,saveExternalPreferences} from '../public/external-playback.js';
const origin='https://example.test',url=origin+'/media/'+'A'.repeat(43);
test('only exact HTTPS private media tickets can cross the app boundary',()=>{
  assert.ok(trustedExternalTicket(url,origin));
  for(const value of ['magnet:?xt=urn:btih:abc','http://example.test/media/'+'A'.repeat(43),url+'?token=secret',url+'#t=10',url.replace('example.test','evil.test'),origin+'/api/playback','https://example.test@evil.test/media/'+'A'.repeat(43)])assert.throws(()=>externalPlaybackLinks(value,origin));
  const links=externalPlaybackLinks(url,origin,754,'mpv');
  assert.match(links.intent,/package=is\.xyz\.mpv;i\.position=754000;end;/);
  assert.equal(links.copy,url+'#t=754');
  assert.match(externalPlaybackLinks(url,origin,754,'vlc').intent,/package=org\.videolan\.vlc;l\.position=754000/);
  assert.doesNotMatch(externalPlaybackLinks(url,origin,754,'default').intent,/package=/);
});
test('return state contains only known title identity, position and viewer, never a media URL or source credential',()=>{
  const now=100000000, raw={viewer:'viewer-1',context:{current:{type:'series',id:'tt1234567',season:2,episode:3,secret:'key'},title:'Fixture',sourceInfo:{hash:'secret'},mediaUrl:url},position:754,duration:1200,startedAt:now,hidden:true,url,token:'secret'};
  const row=normalizeExternalPending(raw,now);assert.equal(row.position,754);assert.equal(row.context.current.episode,3);assert.equal(row.hidden,true);
  assert.doesNotMatch(JSON.stringify(row),/secret|example\.test/);
  assert.equal(normalizeExternalPending(raw,now+25*3600000),null);
  assert.equal(normalizeExternalPending({...raw,viewer:'invalid'},now),null);
  const data=new Map(),store={getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
  saveExternalPending(raw,store,now);assert.deepEqual(getExternalPending(store,now),row);
  assert.equal(getExternalPreferences(store).player,'browser');
  saveExternalPreferences({player:'vlc',returnPrompt:false},store);assert.equal(getExternalPreferences(store).player,'vlc');
  assert.equal(getExternalPreferences(store).returnPrompt,false);
});
test('manual resume times parse without guessing elapsed time',()=>{
  assert.equal(parseExternalPosition('12:34'),754);
  assert.equal(parseExternalPosition('1:02:03'),3723);
  assert.equal(parseExternalPosition('0'),0);
  for(const value of ['','1:60','1:99:00','-3','1.5','1:2:3:4'])assert.equal(parseExternalPosition(value),null);
});
