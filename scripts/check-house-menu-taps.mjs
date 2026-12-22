import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {chromium} from 'playwright';
import path from 'node:path';

const port='3055',base=`http://127.0.0.1:${port}`,directory=path.resolve('.local/house-menu-taps-'+Date.now());
await mkdir(directory,{recursive:true});
const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:port,FLYTASTIC_TEXTURES:directory,FLYTASTIC_OWNER_KEY:'menu-tap-test'},windowsHide:true,stdio:'pipe'});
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
  await context.route(base+'/app.js',r=>r.fulfill({contentType:'text/javascript',body:app+`\nwindow.testHouseSelection=()=>{renderer.pickHouse=()=>(${JSON.stringify(source)});renderer.highlightHouse=()=>{};};`}));
  await context.route(base+'/house-building.js',r=>r.fulfill({contentType:'text/javascript',body:'export async function extractBuilding(source){return {source,triangles:[]};}'}));
  await context.route(base+'/house-editor.html*',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><title>House editor reached</title>'}));
  await page.goto(base+'/?model=swisstopo&detail=0&villages=0&peaks=0');
  await page.waitForFunction(()=>window.flytastic?.ready,null,{timeout:45000});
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
  await page.locator('#customize-house').tap();await page.waitForURL('**/house-editor.html*');
  assert.equal(await page.title(),'House editor reached','A separate tap still opens the editor');
  await page.goBack();await page.waitForFunction(()=>window.flytastic?.ready,null,{timeout:45000});await page.evaluate(()=>window.testHouseSelection());
  await page.touchscreen.tap(180,320);await page.locator('#customize-house').focus();await page.keyboard.press('Enter');await page.waitForURL('**/house-editor.html*');
  assert.deepEqual(errors,[]);console.log('Phone house menu checks passed: selection click is ignored, appearance action requires a separate tap, keyboard activation works, retired photo controls are absent.');
}catch(e){console.error(logs);throw e;}finally{await browser?.close();server.kill();}
