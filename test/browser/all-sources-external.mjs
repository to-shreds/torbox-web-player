import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startFixture} from './fixture.mjs';
const origin='https://fixture-player.invalid';
test('all sources expands past forty, filters without changing settings, and prepares an exact external ticket',async t=>{
  const fixture=await startFixture(4248);
  t.after(()=>fixture.close());
  const browser=await chromium.launch({headless:true,args:['--no-sandbox']});t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:412,height:915},isMobile:true,hasTouch:true,serviceWorkers:'block',userAgent:'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36'});
  t.after(()=>context.close());
  const rows=Array.from({length:55},(_,i)=>({hash:(i+1).toString(16).padStart(40,'0'),title:'Fixture.Show.S01E01.'+(i===54?'480p.DVDRip.XviD.AVI':'1080p.H264.AAC')+'.'+i,filename:i===54?'Fixture.Show.S01E01.480p.DVDRip.XviD.avi':'',size:(i+1)*10000000,seeders:i,provider:'Synthetic source index',languages:['en'],resolution:i===54?'480p':'1080p'}));
  fixture.sourceLookup.lookup=async()=>({complete:true,sources:rows.slice(0,40),allSources:rows});
  fixture.discovery.gateway.cached=async hashes=>Object.fromEntries(hashes.map(hash=>[hash,{cached:true,files:hash===rows[54].hash?[{name:rows[54].filename,size:540000000,mime:'video/x-msvideo'}]:[]}]));
  const selected=rows[54];
  const item={id:3,hash:selected.hash,name:'Fixture Show',download_finished:true,download_present:true,files:[{id:0,short_name:selected.filename,mimetype:'video/x-msvideo',size:540000000}]};
  fixture.provider.request=async(_path,params)=>params?.id?item:[item];
  fixture.provider.resolveForRelay=async id=>({file:{id,title:selected.filename,state:'Ready to watch'},upstreamUrl:'https://store.tb-cdn.io/fixture.avi?token=fixture-master-key'});
  const errors=[],page=await context.newPage();
  page.on('pageerror',e=>errors.push(e.message));
  await context.route(origin+'/**',async route=>{
    const request=route.request(),url=new URL(request.url());
    const headers={...request.headers()};if(headers.origin)headers.origin=fixture.origin;
    const response=await route.fetch({url:fixture.origin+url.pathname+url.search,headers,maxRedirects:0});
    if(url.pathname==='/'){
      await route.fulfill({response,body:(await response.text()).replaceAll(fixture.origin,origin)});return;
    }
    await route.fulfill({response});
  });
  await context.route('https://store.tb-cdn.io/**',route=>route.abort());
  await page.addInitScript(token=>{sessionStorage.setItem('torbox-web-session',token);localStorage.setItem('torbox-settings-v1',JSON.stringify({resolution:'720p',interfaceMode:'simple',autoNext:false}));},fixture.session());
  await page.goto(origin);await page.waitForSelector('#workspace:not([hidden])');
  await page.locator('#catalog-type').selectOption('series');
  await page.locator('#catalog-grid button').first().click();
  await page.locator('#episode-area button').filter({hasText:/^All sources$/}).first().click();
  await page.waitForFunction(()=>document.querySelector('#source-options > p')?.textContent.includes('Found 55 versions'));
  assert.match(await page.locator('.source-browser-results').textContent(),/55 of 55 sources/);
  await page.locator('.source-filter-panel > summary').click();
  await page.locator('.source-filter-field').filter({has:page.locator('summary', {hasText:/^Resolution/})}).locator('summary').click();
  await page.getByText('480p (1)',{exact:true}).click();
  assert.match(await page.locator('.source-browser-results').textContent(),/1 of 55 sources/);
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('torbox-settings-v1')).resolution),'720p');
  const row=page.locator('.source-table tbody tr').filter({hasText:'480p.DVDRip.XviD.AVI'});
  assert.equal(await row.getByRole('button',{name:'Not playable in browser'}).isDisabled(),true);
  await row.getByRole('button',{name:'Open externally',exact:true}).click();
  await page.locator('#external-dialog').waitFor({state:'visible'});
  const href=await page.locator('#external-android-open').getAttribute('href');
  assert.match(href,/^intent:\/\/fixture-player\.invalid\/media\/[A-Za-z0-9_-]{43}#Intent;/);
  assert.doesNotMatch(href,/fixture-master-key|magnet:/);
  await page.locator('#external-player-select').selectOption('mpv');
  assert.match(await page.locator('#external-android-open').getAttribute('href'),/package=is\.xyz\.mpv/);
  // Simulate a user's launch and return without actually invoking an Android app.
  await page.evaluate(()=>{
    const link=document.querySelector('#external-android-open');link.addEventListener('click',e=>e.preventDefault(),{once:true});link.click();
    Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.locator('#external-return-dialog').waitFor({state:'visible'});
  await page.locator('#external-return-position').fill('12:34');
  await page.locator('#external-return-save').click();
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('torbox-recent-v1'))[0].position),754);
  assert.equal(await page.evaluate(()=>localStorage.getItem('tw-external-pending-v1')),null);
  assert.equal(fixture.control.creates,0);assert.equal(fixture.control.mediaFetches,0);
  assert.deepEqual(errors,[]);
});
