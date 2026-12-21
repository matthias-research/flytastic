import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
import {cameraFromGeographic,cameraHash} from '../public/camera-state.js';

const port=process.env.TEST_PORT||'3057',base='http://127.0.0.1:'+port,dir='.local/walk';
await mkdir(dir,{recursive:true});
const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:port},windowsHide:true,stdio:['ignore','inherit','inherit']});
let browser;
try{
  for(let i=0;i<80;i++){
    try{if((await fetch(base+'/api/models')).ok)break;}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1280,height:850}});
  const errors=[];
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
  page.on('console',m=>{if(m.type()==='warning')console.log(m.text().slice(0,200));});
  const wait=fn=>page.waitForFunction(fn,null,{timeout:50000});
  const state=()=>page.evaluate(()=>window.flytastic);
  const shot=name=>page.screenshot({path:dir+'/'+name+'.png'});
  const mode=page.locator('#walk-mode'),height=page.locator('#flight-height-pad');
  const collisions=page.locator('#collide-houses');
  const street=cameraFromGeographic({longitude:7.8559668,latitude:46.6858574,height:800,heading:-.60,pitch:-.82});
  try{
    await page.goto(base+'/?model=swisstopo&detail=1&houseNumbers=1'+cameraHash(street));
    await wait(()=>window.flytastic?.ready&&window.flytastic.nearDetail?.houses>0);
    const before=await state();
    await mode.check();
    assert.ok(await collisions.isVisible());assert.equal(await collisions.isChecked(),false);
    await wait(()=>window.flytastic.navigationMode==='walk'&&!window.flytastic.walkWaiting&&window.flytastic.clearance<.0022);
    const entry=await state();
    assert.ok(entry.clearance>=.00199);
    assert.equal(entry.roll,0);assert.equal(entry.pitch,0);assert.equal(entry.speed,0);
    assert.ok(Math.abs(Math.sin(entry.yaw-before.yaw))<1e-6);
    assert.equal(entry.eye[0],before.eye[0]);assert.equal(entry.eye[2],before.eye[2]);
    assert.equal(await height.getAttribute('aria-valuemin'),'2');
    assert.equal(await height.getAttribute('aria-valuemax'),'100');
    await shot('street');
    const pad=await page.locator('#flight-pad').boundingBox();
    await page.mouse.move(pad.x+pad.width/2+6,pad.y+pad.height/2);
    await page.mouse.down();
    await wait(()=>Math.abs(window.flytastic.speed-5)<.5);
    assert.equal((await state()).yaw,entry.yaw,'Minor sideways input leaves the walking direction unchanged');
    await page.mouse.move(pad.x+pad.width/2,pad.y+3);
    await wait(()=>window.flytastic.speed===50);
    await page.mouse.up();await wait(()=>window.flytastic.speed===0);
    const stopped=await state();
    await page.keyboard.down('d');await page.waitForTimeout(650);await page.keyboard.up('d');
    const turned=await state();
    assert.ok(Math.abs(Math.sin(turned.yaw-stopped.yaw))>.25);
    assert.equal(turned.roll,0);assert.equal(turned.eye[0],stopped.eye[0]);assert.equal(turned.eye[2],stopped.eye[2]);
    const box=await height.boundingBox();
    await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
    await wait(()=>Math.abs(window.flytastic.targetHeight-10)<=1);
    await height.press('End');await wait(()=>window.flytastic.targetHeight===100&&window.flytastic.clearance>.099);
    await page.locator('#flight-pitch-pad').press('PageUp');
    await wait(()=>window.flytastic.pitch>.16);
    await mode.uncheck();
    assert.equal(await collisions.isVisible(),false);
    await wait(()=>window.flytastic.navigationMode==='flight'&&window.flytastic.clearance>.2);
    assert.ok(Math.abs((await state()).targetHeight-before.clearance*1000)<3);
    assert.equal(await height.getAttribute('aria-valuemin'),'100');
    assert.equal(await height.getAttribute('aria-valuemax'),'2000');
    assert.equal((await state()).error,'');

    // Face the wall across Harderstrasse and keep holding forward at contact.
    const wall=cameraFromGeographic({longitude:7.8559668,latitude:46.6858574,height:800,heading:-2.17,pitch:0});
    await page.goto(base+'/?model=swisstopo&detail=1&houseNumbers=0'+cameraHash(wall));
    await wait(()=>window.flytastic?.ready);await mode.check();
    await collisions.check();
    await wait(()=>!window.flytastic.walkWaiting&&window.flytastic.clearance<.0022);
    await page.keyboard.down('w');
    await wait(()=>window.flytastic.walkBlocked);
    const contact=await state();
    assert.equal(contact.speed,0);
    assert.ok(contact.clearance<.0022);
    await page.waitForTimeout(500);
    const held=await state();
    assert.equal(held.eye[0],contact.eye[0]);assert.equal(held.eye[2],contact.eye[2]);
    assert.ok(held.clearance<.0022);
    await shot('wall');
    // Unchecking at the wall should free us immediately without lifting the eye.
    await collisions.uncheck();
    await wait(()=>window.flytastic.speed===50&&!window.flytastic.walkBlocked);
    await page.waitForTimeout(500);
    await page.keyboard.up('w');
    const passed=await state();
    assert.ok(Math.hypot(passed.eye[0]-contact.eye[0],passed.eye[2]-contact.eye[2])>.005);
    assert.ok(passed.clearance<.0025&&!passed.walkWaiting);

    // This point is at the base of a six-metre tree in the vegetation tiles.
    const tree=cameraFromGeographic({longitude:7.857349309,latitude:46.684912313,height:695,heading:0,pitch:0});
    await page.goto(base+'/?model=swisstopo&detail=1&detailSurface=1'+cameraHash(tree));
    await wait(()=>window.flytastic?.ready);await mode.check();await collisions.check();
    await wait(()=>!window.flytastic.walkWaiting&&window.flytastic.nearDetail?.trees>0&&window.flytastic.clearance<.0022);
    await page.keyboard.down('w');await wait(()=>window.flytastic.speed===50);
    await page.keyboard.up('w');

    const roof=cameraFromGeographic({longitude:7.8556,latitude:46.685,height:695,heading:0,pitch:-.82});
    await page.goto(base+'/?model=swisstopo&detail=1'+cameraHash(roof));
    await wait(()=>window.flytastic?.ready);await mode.check();
    await wait(()=>window.flytastic.clearance<.0022);
    assert.equal(await collisions.isChecked(),false);
    await collisions.check();
    await wait(()=>window.flytastic.clearance>.015);
    await wait(()=>!window.flytastic.walkWaiting&&window.flytastic.clearance<.022&&window.flytastic.nearDetail?.houses>0);
    await page.waitForTimeout(1500);
    const onRoof=await state();
    assert.ok(onRoof.clearance>.015&&onRoof.clearance<.022);
    assert.equal(onRoof.targetHeight,2);assert.equal(onRoof.glError,0);assert.equal(onRoof.error,'');
    await shot('roof');
    await page.setViewportSize({width:390,height:844});
    await shot('mobile');
    await page.mouse.move(170,360);await page.mouse.wheel(0,-80);
    await wait(()=>window.flytastic.navigationMode==='map'&&!window.flytastic.flightActive);
    await page.keyboard.down('w');await wait(()=>window.flytastic.navigationMode==='walk');
    await page.keyboard.up('w');
    await page.keyboard.press('Escape');await wait(()=>window.flytastic.navigationMode==='map');
    assert.deepEqual(errors,[]);
    console.log('Walk passed: eye height, optional collisions, wall release, steering, speed, pitch, flight restoration and map handoff.');
  }catch(e){
    console.log(await state());await shot('failure');throw e;
  }
}finally{await browser?.close();server.kill();}
