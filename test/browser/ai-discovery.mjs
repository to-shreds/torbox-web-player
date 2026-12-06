import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startFixture} from './fixture.mjs';
let browser,fixture;
const token='test-token-123456789012345678901234567890';
const fake={provider:'openrouter',model:'test-free',message:'A match.',titles:[{title:'Fixture Show',year:2024,type:'series',reason:'Matches the request.',imdbId:'tt1234567'},{title:'Made Up Show',year:2022,type:'series',reason:'Unverified',imdbId:'tt1234567'}],usage:{costUsd:0}};
before(async()=>{browser=await chromium.launch({headless:true,...(process.env.CHROME_EXECUTABLE?{executablePath:process.env.CHROME_EXECUTABLE}:{}),args:['--no-sandbox']});fixture=await startFixture(4212)});
after(async()=>{await browser?.close();await fixture?.close()});
async function setup(t,{kid=false,delay=0,reply=null}={}){
  const context=await browser.newContext({viewport:{width:412,height:915},isMobile:true,hasTouch:true,serviceWorkers:'block'}),page=await context.newPage(),requests=[],errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(({session,kid})=>{sessionStorage.setItem('torbox-web-session',session);if(kid)localStorage.setItem('torbox-parental-controls-v1',JSON.stringify({viewers:{'viewer-1':{enabled:true}}}));},{session:fixture.session(),kid});
  await context.route('https://**/*',r=>r.abort());
  await context.route('https://stremio-web-ai.vercel.app/api/discover',async route=>{
    const headers={'access-control-allow-origin':fixture.origin,'access-control-allow-headers':'authorization, content-type','access-control-allow-methods':'POST, OPTIONS'};
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers});
    requests.push({body:route.request().postDataJSON(),authorization:route.request().headers().authorization});
    if(delay)await new Promise(r=>setTimeout(r,delay));
    try{await route.fulfill({status:200,headers,contentType:'application/json',body:JSON.stringify(reply?reply(requests.at(-1).body,requests.length):fake)})}catch{}
  });
  await page.goto(fixture.origin);await page.waitForSelector('#workspace:not([hidden])');await page.locator('#catalog-grid .poster-card').first().waitFor();
  t.after(async()=>{await context.close();assert.deepEqual(errors,[]);assert.equal(fixture.control.playbackCalls,0);assert.equal(fixture.control.creates,0)});
  return {page,requests};
}
test('AI search needs explicit submit but no code, shows only catalog matches and opens normal details',async t=>{
  const {page,requests}=await setup(t);await page.locator('#search').fill('Fixture');await page.waitForTimeout(450);assert.equal(requests.length,0);
  await page.locator('#open-ai').click();assert.equal(await page.locator('#ai-access-code').isHidden(),true);await page.locator('#ai-query').fill('A show about a fixture');assert.equal(requests.length,0);
  await page.locator('#ai-submit').click();await page.locator('#ai-grid .poster-card').first().waitFor();assert.equal(await page.locator('#ai-grid .poster-card').count(),1);assert.match(await page.locator('#ai-status').textContent(),/1 verified title.*1 unverified/);
  assert.equal(requests.length,1);assert.equal(requests[0].authorization,undefined);assert.equal(requests[0].body.freeOnly,false);assert.deepEqual(requests[0].body.preferences,[]);assert.deepEqual(requests[0].body.exclude,[]);
  assert.equal(await page.locator('#ai-usage').count(),0);assert.doesNotMatch(await page.locator('#ai-dialog').textContent(),/OpenRouter|1min|fallback|access code/i);
  await page.locator('#ai-grid .poster-card').first().click();await page.locator('#detail-title').filter({hasText:'Fixture Show'}).waitFor();assert.equal(await page.locator('#ai-dialog').evaluate(el=>el.open),false);
  await page.locator('#ai-similar').click();assert.match(await page.locator('#ai-query').inputValue(),/Fixture Show/);assert.equal(requests.length,1);assert.equal(await page.locator('#ai-access-code').isHidden(),true);
});
test('Kid Mode disables AI without blocking conventional discovery',async t=>{
  const {page,requests}=await setup(t,{kid:true});assert.equal(await page.locator('#open-ai').isHidden(),true);assert.equal(requests.length,0);await page.locator('#catalog-grid .poster-card').first().click();await page.locator('#detail-title').filter({hasText:'Fixture Show'}).waitFor();assert.equal(await page.locator('#ai-similar').count(),0);
});
test('close cancels pending AI and old responses cannot repopulate the dialog',async t=>{
  const {page,requests}=await setup(t,{delay:1200});await page.locator('#open-ai').click();await page.locator('#ai-query').fill('First');await page.locator('#ai-submit').click();await page.waitForFunction(()=>!document.querySelector('#ai-cancel').hidden);await page.locator('#close-ai').click();await page.waitForTimeout(1500);await page.locator('#open-ai').click();assert.equal(await page.locator('#ai-grid .poster-card').count(),0);assert.equal(await page.locator('#ai-submit').isEnabled(),true);assert.ok(requests.length<=1);
});

test('obsolete stored credentials and provider preferences do not override managed search',async t=>{
 const {page,requests}=await setup(t);
 await page.evaluate(token=>{localStorage.setItem('torbox-ai-access-v1',token);localStorage.setItem('torbox-ai-preferences-v1',JSON.stringify({'viewer-1':{freeOnly:true,fallbackModel:'gpt-4.1-nano',count:4}}));},token);
 await page.reload();await page.waitForSelector('#workspace:not([hidden])');
 await page.locator('#open-ai').click();await page.locator('#ai-query').fill('One');await page.locator('#ai-submit').click();await page.locator('#ai-grid .poster-card').first().waitFor();
 assert.equal(requests[0].authorization,undefined);assert.equal(requests[0].body.freeOnly,false);assert.equal(requests[0].body.fallbackModel,undefined);assert.equal(requests[0].body.count,4);
 assert.equal(await page.evaluate(()=>localStorage.getItem('torbox-ai-access-v1')),null);
 assert.equal(await page.locator('#ai-access-wrap, #ai-free-only, #ai-fallback-model').count(),0);
});
test('answer and first verified card appear while another title is still being checked',async t=>{
 const {page}=await setup(t);
 let release;const pending=new Promise(r=>release=r);t.after(()=>release());
 await page.route('**/api/discover/catalog?**',async route=>{
  if(route.request().url().includes('Made+Up+Show')){await pending;try{await route.fulfill({json:{metas:[]}})}catch{};return;}
  await route.continue();
 });
 await page.locator('#open-ai').click();await page.locator('#ai-query').fill('Something');await page.locator('#ai-submit').click();
 await page.locator('#ai-grid .poster-card').first().waitFor();
 assert.equal(await page.locator('#ai-answer').textContent(),'A match.');
 assert.equal(await page.locator('#ai-submit').isDisabled(),true);
 assert.equal(await page.locator('#ai-grid .poster-card').count(),1);
 release();await page.waitForFunction(()=>!document.querySelector('#ai-submit').disabled);
 assert.match(await page.locator('#ai-status').textContent(),/1 verified title.*1 unverified/);
});

test('clarification can be answered, history persists through details, and new search clears context',async t=>{
 const {page,requests}=await setup(t,{reply:(_body,n)=>n===1?{...fake,message:'American or British?',titles:[]}:fake});
 await page.locator('#open-ai').click();await page.locator('#ai-query').fill('Workplace comedy');await page.locator('#ai-submit').click();
 await page.waitForFunction(()=>document.querySelector('#ai-answer').textContent==='American or British?'&&!document.querySelector('#ai-submit').disabled);
 assert.equal(await page.locator('#ai-submit').textContent(),'Send');assert.equal(await page.locator('#ai-new-chat').isVisible(),true);
 await page.locator('#ai-query').fill('British');await page.locator('#ai-submit').click();
 await page.waitForFunction(()=>!document.querySelector('#ai-submit').disabled&&document.querySelector('#ai-grid .poster-card'));
 assert.deepEqual(requests[1].body.context,[{query:'Workplace comedy',message:'American or British?',titles:[]}]);
 assert.match(await page.locator('#ai-transcript').textContent(),/Workplace comedy.*American or British/);
 await page.locator('#ai-grid .poster-card').first().click();await page.locator('#detail-title').filter({hasText:'Fixture Show'}).waitFor();
 await page.locator('#close-title').click();await page.locator('#open-ai').click();
 assert.equal(await page.locator('#ai-answer').textContent(),'A match.');
 await page.locator('#ai-new-chat').click();assert.equal(await page.locator('#ai-transcript').textContent(),'');assert.equal(await page.locator('#ai-grid .poster-card').count(),0);
 await page.locator('#ai-query').fill('A different search');await page.locator('#ai-submit').click();
 await page.waitForFunction(()=>!document.querySelector('#ai-submit').disabled&&document.querySelector('#ai-grid .poster-card'));
 assert.deepEqual(requests[2].body.context,[]);
});
test('switching viewers discards the conversation and its follow-up context',async t=>{
 const {page,requests}=await setup(t);
 await page.locator('#open-ai').click();await page.locator('#ai-query').fill('Viewer one');await page.locator('#ai-submit').click();
 await page.waitForFunction(()=>!document.querySelector('#ai-submit').disabled&&document.querySelector('#ai-grid .poster-card'));
 await page.locator('#close-ai').click();await page.locator('#viewer').selectOption('viewer-2');
 await page.locator('#open-ai').click();assert.equal(await page.locator('#ai-transcript').textContent(),'');assert.equal(await page.locator('#ai-grid .poster-card').count(),0);
 await page.locator('#ai-query').fill('Viewer two');await page.locator('#ai-submit').click();
 await page.waitForFunction(()=>!document.querySelector('#ai-submit').disabled&&document.querySelector('#ai-grid .poster-card'));
 assert.deepEqual(requests[1].body.context,[]);
});

test('generic request asks an instant local question and clicking a choice makes exactly one AI call',async t=>{
 const {page,requests}=await setup(t);
 await page.locator('#open-ai').click();await page.locator('#ai-query').fill('Suggest hidden gems');await page.locator('#ai-submit').click();
 await page.waitForFunction(()=>!document.querySelector('#ai-submit').disabled&&document.querySelector('#ai-choices button'));
 assert.equal(requests.length,0);assert.match(await page.locator('#ai-answer').textContent(),/mood/);
 await page.getByRole('button',{name:'Thriller',exact:true}).click();
 await page.waitForFunction(()=>!document.querySelector('#ai-submit').disabled&&document.querySelector('#ai-grid .poster-card'));
 assert.equal(requests.length,1);assert.equal(requests[0].body.query,'Thriller');assert.equal(requests[0].body.context[0].query,'Suggest hidden gems');
});
test('exact description retrieves database synopsis, then subjective followup receives compact facts',async t=>{
 const {page,requests}=await setup(t,{reply:()=>({...fake,kind:'answer',message:'It may be **unsettling**, given the premise.',titles:[],choices:[]})});
 const meta={type:'movie',id:'tt5555555',name:'The End of Oak Street',year:'2026',description:'A mysterious event transforms a neighborhood.',cast:['Anne Hathaway'],genres:['Thriller'],runtime:'110 min',imdbRating:7.1,episodes:[]};
 await page.route('**/api/discover/catalog?**',async route=>{if(route.request().url().includes('The+End+of+Oak+Street'))return route.fulfill({json:{metas:[meta]}});await route.continue();});
 await page.route('**/api/discover/meta?**',async route=>{if(route.request().url().includes(meta.id))return route.fulfill({json:{meta}});await route.continue();});
 await page.locator('#open-ai').click();await page.locator('#ai-query').fill('Describe The End of Oak Street');await page.locator('#ai-submit').click();
 await page.waitForFunction(()=>!document.querySelector('#ai-submit').disabled&&document.querySelector('#ai-grid .poster-card'));
 assert.equal(requests.length,0);assert.match(await page.locator('#ai-answer').textContent(),/mysterious event/);assert.match(await page.locator('#ai-answer').textContent(),/Anne Hathaway/);
 await page.locator('#ai-query').fill('Is that movie scary?');await page.locator('#ai-submit').click();
 await page.waitForFunction(()=>!document.querySelector('#ai-submit').disabled&&document.querySelector('#ai-answer strong'));
 assert.equal(requests.length,1);assert.equal(requests[0].body.facts[0].title,meta.name);assert.equal(requests[0].body.facts[0].overview,meta.description);
 assert.equal(await page.locator('#ai-answer strong').textContent(),'unsettling');
});
test('model structured catalog filters return database titles with one inference, no fabricated title IDs',async t=>{
 const {page,requests}=await setup(t,{reply:()=>({...fake,kind:'catalog',message:'Matching thrillers.',titles:[],choices:[],filters:{type:'movie',genre:'Thriller',fromYear:2020,toYear:2026,minRating:7,sort:'rating'}})});
 const meta={type:'movie',id:'tt5555555',name:'Fixture Thriller',year:'2026',description:'Fixture.',genres:['Thriller'],imdbRating:8};
 let queries=0;await page.route('**/api/discover/catalog?**',async route=>{if(route.request().url().includes('genre=Thriller')){queries++;return route.fulfill({json:{metas:[meta,{...meta,id:'tt6666666',name:'Wrong genre',genres:['Comedy']}]}})}await route.continue();});
 await page.locator('#open-ai').click();await page.locator('#ai-query').fill('I would enjoy a well-reviewed thriller movie from the 2020s');await page.locator('#ai-submit').click();
 await page.waitForFunction(()=>!document.querySelector('#ai-submit').disabled&&document.querySelector('#ai-grid .poster-card'));
 assert.equal(requests.length,1);assert.equal(queries,1);assert.equal(await page.locator('#ai-grid .poster-card').count(),1);assert.match(await page.locator('#ai-status').textContent(),/1 catalog match/);
});
test('no exact catalog match is not reported as nonexistent and uses no AI',async t=>{
 const {page,requests}=await setup(t);
 await page.route('**/api/discover/catalog?**',async route=>{if(route.request().url().includes('Unlisted+Title'))return route.fulfill({json:{metas:[]}});await route.continue();});
 await page.locator('#open-ai').click();await page.locator('#ai-query').fill('Describe Unlisted Title');await page.locator('#ai-submit').click();
 await page.waitForFunction(()=>!document.querySelector('#ai-submit').disabled&&document.querySelector('#ai-answer').textContent.includes('does not mean'));
 assert.equal(requests.length,0);assert.equal(await page.locator('#ai-grid .poster-card').count(),0);
});

test('simple filter request queries the catalog directly without any AI call',async t=>{
 const {page,requests}=await setup(t);
 const meta={type:'movie',id:'tt5555555',name:'Fixture Thriller',year:'2022',genres:['Thriller'],imdbRating:8};
 await page.route('**/api/discover/catalog?**',async route=>{if(route.request().url().includes('genre=Thriller'))return route.fulfill({json:{metas:[meta]}});await route.continue();});
 await page.locator('#open-ai').click();await page.locator('#ai-query').fill('Thriller movies since 2020 rated 7 or higher');await page.locator('#ai-submit').click();
 await page.waitForFunction(()=>!document.querySelector('#ai-submit').disabled&&document.querySelector('#ai-grid .poster-card'));
 assert.equal(requests.length,0);assert.match(await page.locator('#ai-status').textContent(),/1 catalog match/);
});
