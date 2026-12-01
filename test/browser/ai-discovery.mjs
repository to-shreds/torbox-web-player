import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startFixture} from './fixture.mjs';
let browser,fixture;
const token='test-token-123456789012345678901234567890';
const fake={provider:'openrouter',model:'test-free',message:'A match.',titles:[{title:'Fixture Show',year:2024,type:'series',reason:'Matches the request.',imdbId:'tt1234567'},{title:'Made Up Show',year:2022,type:'series',reason:'Unverified',imdbId:'tt1234567'}],usage:{costUsd:0}};
before(async()=>{browser=await chromium.launch({headless:true,...(process.env.CHROME_EXECUTABLE?{executablePath:process.env.CHROME_EXECUTABLE}:{}),args:['--no-sandbox']});fixture=await startFixture(4212)});
after(async()=>{await browser?.close();await fixture?.close()});
async function setup(t,{kid=false,delay=0}={}){
  const context=await browser.newContext({viewport:{width:412,height:915},isMobile:true,hasTouch:true,serviceWorkers:'block'}),page=await context.newPage(),requests=[],errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(({session,kid})=>{sessionStorage.setItem('torbox-web-session',session);if(kid)localStorage.setItem('torbox-parental-controls-v1',JSON.stringify({viewers:{'viewer-1':{enabled:true}}}));},{session:fixture.session(),kid});
  await context.route('https://**/*',r=>r.abort());
  await context.route('https://stremio-web-ai.vercel.app/api/discover',async route=>{
    const headers={'access-control-allow-origin':fixture.origin,'access-control-allow-headers':'authorization, content-type','access-control-allow-methods':'POST, OPTIONS'};
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers});
    requests.push({body:route.request().postDataJSON(),authorization:route.request().headers().authorization});
    if(delay)await new Promise(r=>setTimeout(r,delay));
    try{await route.fulfill({status:200,headers,contentType:'application/json',body:JSON.stringify(fake)})}catch{}
  });
  await page.goto(fixture.origin);await page.waitForSelector('#workspace:not([hidden])');await page.locator('#catalog-grid .poster-card').first().waitFor();
  t.after(async()=>{await context.close();assert.deepEqual(errors,[]);assert.equal(fixture.control.playbackCalls,0);assert.equal(fixture.control.creates,0)});
  return {page,requests};
}
test('AI search needs explicit submit but no code, shows only catalog matches and opens normal details',async t=>{
  const {page,requests}=await setup(t);await page.locator('#search').fill('Fixture');await page.waitForTimeout(450);assert.equal(requests.length,0);
  await page.locator('#open-ai').click();assert.equal(await page.locator('#ai-access-code').isHidden(),true);await page.locator('#ai-query').fill('A show about a fixture');assert.equal(requests.length,0);
  await page.locator('#ai-submit').click();await page.locator('#ai-grid .poster-card').first().waitFor();assert.equal(await page.locator('#ai-grid .poster-card').count(),1);assert.match(await page.locator('#ai-status').textContent(),/1 verified title.*1 unverified/);
  assert.equal(requests.length,1);assert.equal(requests[0].authorization,undefined);assert.equal(requests[0].body.freeOnly,true);assert.deepEqual(requests[0].body.preferences,[]);assert.deepEqual(requests[0].body.exclude,[]);
  assert.match(await page.locator('#ai-usage').textContent(),/OpenRouter Free/);
  await page.locator('#ai-grid .poster-card').first().click();await page.locator('#detail-title').filter({hasText:'Fixture Show'}).waitFor();assert.equal(await page.locator('#ai-dialog').evaluate(el=>el.open),false);
  await page.locator('#ai-similar').click();assert.match(await page.locator('#ai-query').inputValue(),/Fixture Show/);assert.equal(requests.length,1);assert.equal(await page.locator('#ai-access-code').isHidden(),true);
});
test('Kid Mode disables AI without blocking conventional discovery',async t=>{
  const {page,requests}=await setup(t,{kid:true});assert.equal(await page.locator('#open-ai').isHidden(),true);assert.equal(requests.length,0);await page.locator('#catalog-grid .poster-card').first().click();await page.locator('#detail-title').filter({hasText:'Fixture Show'}).waitFor();assert.equal(await page.locator('#ai-similar').count(),0);
});
test('close cancels pending AI and old responses cannot repopulate the dialog',async t=>{
  const {page,requests}=await setup(t,{delay:1200});await page.locator('#open-ai').click();await page.locator('#ai-query').fill('First');await page.locator('#ai-submit').click();await page.waitForFunction(()=>!document.querySelector('#ai-cancel').hidden);await page.locator('#close-ai').click();await page.waitForTimeout(1500);await page.locator('#open-ai').click();assert.equal(await page.locator('#ai-grid .poster-card').count(),0);assert.equal(await page.locator('#ai-submit').isEnabled(),true);assert.ok(requests.length<=1);
});

test('optional fallback code is remembered, and explicitly enabling free only suppresses it',async t=>{
 const {page,requests}=await setup(t);await page.locator('#open-ai').click();await page.locator('#ai-access-wrap summary').click();await page.locator('#ai-access-code').fill(token);await page.locator('#ai-query').fill('One');await page.locator('#ai-submit').click();await page.locator('#ai-grid .poster-card').first().waitFor();assert.equal(requests[0].authorization,'Bearer '+token);assert.equal(requests[0].body.freeOnly,false);assert.equal(await page.locator('#ai-access-wrap').isHidden(),true);
 await page.locator('#close-ai').click();await page.locator('#open-settings').click();await page.locator('#ai-free-only').check();await page.locator('#close-settings').click();await page.locator('#open-ai').click();await page.locator('#ai-query').fill('Two');await page.locator('#ai-submit').click();await page.waitForFunction(()=>document.querySelector('#ai-grid .poster-card'));assert.equal(requests.length,2);assert.equal(requests[1].authorization,undefined);assert.equal(requests[1].body.freeOnly,true);
});
