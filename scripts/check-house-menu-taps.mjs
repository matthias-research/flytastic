import assert from 'node:assert/strict';
import {appearanceId} from '../public/house-appearance.js';
import {readFile,mkdir} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {chromium} from 'playwright';
import path from 'node:path';

const port='3055',base=`http://127.0.0.1:${port}`,directory=path.resolve('.local/house-menu-taps-'+Date.now());
await mkdir(directory,{recursive:true});
const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:port,FLYTASTIC_TEXTURES:directory,FLYTASTIC_OWNER_KEY:'review-test'},windowsHide:true,stdio:'pipe'});
let browser,logs='';server.stdout.on('data',s=>logs+=s);server.stderr.on('data',s=>logs+=s);
try {
  for(let i=0;i<80;i++){try{if((await fetch(base+'/api/models')).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
  browser=await chromium.launch({channel:process.env.FLYTASTIC_TEST_BROWSER||'msedge',headless:true});
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const source={tile:{url:'https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/20260520/demo.b3dm',frame:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]},part:0,feature:0};
  const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
  // Exercise the real app handlers with a deterministic building pick, without
  // depending on remote building visibility at a particular screen location.
  await context.route(base+'/app.js',r=>r.fulfill({contentType:'text/javascript',body:app+`\nwindow.testHouseSelection=(feature=0)=>{renderer.pickHouse=()=>({...(${JSON.stringify(source)}),feature});renderer.highlightHouse=()=>{};};`}));
  await context.route(base+'/house-building.js',r=>r.fulfill({contentType:'text/javascript',body:'export async function extractBuilding(source){return {source,triangles:[]};}'}));
  await context.route(base+'/house-editor.html*',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><title>House editor reached</title>'}));
  await page.goto(base+'/?model=swisstopo&detail=0&villages=0&peaks=0');
  await page.waitForFunction(()=>window.flytastic?.ready,null,{timeout:45000});
  const settings={roofColor:'#223344',wallColor:'#d8c3ab',windowHeightRatio:0.77,windowWidthRatio:1,windowSpacing:0,windows:false,shutters:true,shutterColor:'#2d4455'};
  const url=async feature=>base+'/api/house-appearance/'+await appearanceId({...source,feature});
  const read=async feature=>(await fetch(await url(feature))).json();
  for(const feature of [0,1]){
    const saved=await fetch(await url(feature)+'/save',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({source:{...source,feature},baseRevision:0,appearance:feature?{wallColor:'#777777'}:settings})});
    assert.ok(saved.ok);
  }
  // Simulate a managed widget that requires one interaction on paste.
  await page.route('**/api/house-appearance/session',r=>r.fulfill({json:{owner:false,siteKey:'test'}}),{times:1});
  await page.evaluate(()=>{
    window.turnstile={
      render(el,options){
        options['before-interactive-callback']();
        const button=document.createElement('button');
        button.textContent='Test challenge';
        button.onclick=()=>options.callback(options.action+'-token');
        el.append(button);return 'test';
      },
      remove(){delete window.turnstile;},
    };
  });
  await page.evaluate(()=>window.testHouseSelection());
  await page.touchscreen.tap(180,320);await page.locator('#house-card').waitFor({state:'visible'});
  const textureBox=await page.locator('#customize-house').boundingBox(),point={x:textureBox.x+textureBox.width/2,y:textureBox.y+textureBox.height/2};
  await page.locator('#house-dismiss').tap();
  await page.touchscreen.tap(point.x,point.y);assert.equal(await page.locator('#house-card').isVisible(),true);
  // Reproduce the retargeted compatibility click reported on phones.
  await page.dispatchEvent('#customize-house','click',{detail:1});
  assert.ok(!page.url().includes('house-editor'),'The selection tap cannot open the editor');
  await page.dispatchEvent('#house-dismiss','click',{detail:1});assert.equal(await page.locator('#house-card').isVisible(),true,'Selection click cannot dismiss the new card either');
  assert.equal(await page.locator('#house-photo-add,#house-photo-capture,#house-photos').count(),0,'Retired photo controls are absent');
  const copy=page.locator('#copy-house'),paste=page.locator('#paste-house');
  assert.ok(await paste.isDisabled());
  const box=await copy.boundingBox(),other=await paste.boundingBox();
  assert.ok(box.y>=textureBox.y+textureBox.height&&box.height>=44&&other.x>=box.x+box.width);
  await page.locator('#house-card').screenshot({path:path.join(directory,'clipboard.png')});
  await copy.tap();await page.getByText('Einstellungen kopiert.',{exact:true}).waitFor();
  assert.ok(await paste.isEnabled());
  for(const feature of [1,2]){
    await page.locator('#house-dismiss').tap();
    await page.evaluate(f=>window.testHouseSelection(f),feature);
    await page.touchscreen.tap(180,320);
    await page.dispatchEvent('#paste-house','click',{detail:1});
    assert.equal((await read(feature))?.revision,feature===1?1:undefined);
    await paste.tap();
    if(feature===1){
      const request=page.waitForRequest(r=>r.url().endsWith('/save'));
      await page.getByText('Test challenge').tap();
      assert.equal((await request).headers()['x-turnstile-token'],'house_save-token');
    }
    await page.getByText('Eingefügt und gespeichert.',{exact:true}).waitFor();
    const target=await read(feature);
    assert.deepEqual(target.appearance,settings);
    assert.deepEqual(target.source,{...source,feature});
    assert.equal(target.revision,feature===1?2:1);
  }
  assert.equal((await read(0)).revision,1,'Copy leaves the original unchanged');
  await page.route('**/save',r=>r.fulfill({status:409,json:{error:'Conflict'}}),{times:1});
  await paste.tap();await page.getByText(/inzwischen geändert/).waitFor();
  assert.ok(await paste.isEnabled());
  let release;
  const pending=new Promise(resolve=>{release=resolve;});
  await page.route(await url(2),async route=>{await pending;await route.continue();},{times:1});
  await copy.tap();await page.locator('#house-dismiss').tap();
  await page.evaluate(()=>window.testHouseSelection(3));
  await page.touchscreen.tap(180,320);
  assert.ok(await paste.isDisabled(),'The old clipboard cannot be pasted during a new copy');
  release();
  await paste.tap();await page.getByText('Eingefügt und gespeichert.',{exact:true}).waitFor();
  assert.deepEqual((await read(3)).appearance,settings,'Quick selection still pastes from the intended house');
  assert.ok(await page.locator('#selected-review').isHidden());
  await page.locator('#house-dismiss').tap();
  await page.locator('#view-menu').tap();
  await page.locator('#review-menu summary').tap();
  await page.locator('#review-key').fill('review-test');
  await page.locator('#review-login button').tap();
  await page.getByText('4 Häuser zur Prüfung').waitFor();
  assert.ok(await page.locator('#highlight-changes').isChecked());
  await page.locator('#highlight-changes').uncheck();
  await page.locator('#highlight-changes').check();
  await page.locator('#view-menu').tap();
  await page.touchscreen.tap(180,320);
  await page.locator('#compare-house').tap();
  await page.getByText('Sicherung · Vorschau').waitFor();
  assert.ok(await paste.isDisabled());
  assert.deepEqual((await read(3)).appearance,settings);
  await page.locator('#house-card').screenshot({path:path.join(directory,'review.png')});
  await page.locator('#reject-house').tap();
  await page.getByText('Sicherung wiederhergestellt.').waitFor();
  assert.deepEqual((await read(3)).appearance,{});
  await paste.tap();
  await page.locator('#selected-review').waitFor({state:'visible'});
  await page.locator('#accept-house').tap();
  await page.getByText('Änderungen akzeptiert.').waitFor();
  assert.deepEqual((await read(3)).appearance,settings);
  assert.ok(await page.locator('#selected-review').isHidden());
  await page.locator('#customize-house').tap();await page.waitForURL('**/house-editor.html*');
  assert.equal(await page.title(),'House editor reached','A separate tap still opens the editor');
  await page.goBack();await page.waitForFunction(()=>window.flytastic?.ready,null,{timeout:45000});await page.evaluate(()=>window.testHouseSelection());
  await page.touchscreen.tap(180,320);assert.ok(await paste.isEnabled(),'Clipboard survives editor navigation');await page.locator('#customize-house').focus();await page.keyboard.press('Enter');await page.waitForURL('**/house-editor.html*');
  assert.deepEqual(errors,[]);console.log('Phone house menu, verification, comparison, accept and reject passed: selection click is ignored, copy and repeated paste preserve target identity, conflicts keep the clipboard, keyboard activation works, retired photo controls are absent.');
}catch(e){console.error(logs);throw e;}finally{await browser?.close();server.kill();}
