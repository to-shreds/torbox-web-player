import test from 'node:test';
import assert from 'node:assert/strict';
import { Discovery } from '../lib/discovery.mjs';

const fixtureService=gateway=>new Discovery({now:()=>10000,catalog:{meta:async()=>({id:'tt1234567',type:'movie',name:'Fixture',year:'2024',episodes:[]})},gateway});
const fixtureInput={target:{type:'movie',id:'tt1234567'},sources:Array.from({length:8},(_,i)=>({hash:(i+1).toString(16).padStart(40,'0'),title:'Fixture.2024.720p.H264.AAC.mp4'}))};

test('simultaneous source registrations cannot overrun capacity while availability is pending',async()=>{
  let release,entered=0;
  const pending=new Promise(resolve=>{release=resolve;});
  const service=fixtureService({cached:async()=>{entered++;await pending;return{};}});
  for(let i=0;i<1990;i++)service.tickets.set('old-'+i,{until:20000});
  const results=Promise.allSettled([service.register(fixtureInput,'one'),service.register(fixtureInput,'two')]);
  while(entered<2)await new Promise(resolve=>setImmediate(resolve));
  release();const settled=await results;
  // Both registrations succeed by evicting the oldest unprepared selections; the bound still holds.
  assert.equal(settled.filter(row=>row.status==='fulfilled').length,2);
  assert.equal(service.tickets.size,2000);
  assert.equal(service.tickets.has('old-0'),false);
  assert.equal(service.tickets.has('old-1989'),true);
});

test('a full source store never evicts selections that are being prepared',async()=>{
  const service=fixtureService({cached:async()=>({})});
  for(let i=0;i<1995;i++)service.tickets.set('prepared-'+i,{until:20000,prepared:true});
  await assert.rejects(service.register(fixtureInput,'one'),error=>error.code==='SOURCE_CAPACITY');
  assert.equal(service.tickets.size,1995);
});

test('one session browsing many titles evicts only its own oldest selections',async()=>{
  const service=fixtureService({cached:async()=>({})});
  const other=await service.register(fixtureInput,'other');
  const first=await service.register(fixtureInput,'busy');
  for(let i=0;i<60;i++)await service.register(fixtureInput,'busy');
  const busy=[...service.tickets.values()].filter(row=>row.sessionId==='busy').length;
  assert.ok(busy<=400,`busy session holds ${busy} selections`);
  assert.ok(other.sources.every(source=>service.tickets.has(source.id)),'another device keeps its selections');
  assert.ok(first.sources.every(source=>!service.tickets.has(source.id)),'the busy session lost its oldest list first');
});
