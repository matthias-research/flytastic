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
  const mode=page.getByRole('radio',{name:'Gehen'}),fly=page.getByRole('radio',{name:'Fliegen'}),height=page.locator('#flight-height-pad');
  async function checkModeRow(){
    const walkBox=await mode.boundingBox(),flyBox=await fly.boundingBox();
    assert.ok(flyBox.x<walkBox.x&&Math.abs(walkBox.y-flyBox.y)<1,'Fliegen precedes Gehen on the same row');
    assert.ok(await page.locator('#movement-mode').evaluate(el=>el.scrollWidth<=el.clientWidth));
  }
  const street=cameraFromGeographic({longitude:7.8559668,latitude:46.6858574,height:800,heading:-.60,pitch:-.82});
  try{
    await page.goto(base+'/?model=swisstopo&detail=1&houseNumbers=1'+cameraHash(street));
    await wait(()=>window.flytastic?.ready&&window.flytastic.nearDetail?.houses>0);
    const before=await state();
    await checkModeRow();
    assert.ok(await fly.isChecked());
    await mode.check();
    assert.equal(await fly.isChecked(),false);
    assert.equal(await page.locator('#collide-houses').count(),0);
    await wait(()=>window.flytastic.navigationMode==='walk'&&!window.flytastic.walkWaiting&&Math.abs(window.flytastic.clearance-.005)<.0002);
    const entry=await state();
    assert.equal(entry.targetHeight,5);
    assert.equal(await height.getAttribute('aria-valuenow'),'5');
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
    await fly.check();
    assert.equal(await mode.isChecked(),false);
    await wait(()=>window.flytastic.navigationMode==='flight'&&window.flytastic.clearance>.2);
    assert.ok(Math.abs((await state()).targetHeight-before.clearance*1000)<3);
    assert.equal(await height.getAttribute('aria-valuemin'),'100');
    assert.equal(await height.getAttribute('aria-valuemax'),'2000');
    assert.equal((await state()).error,'');

    // My Location lands on the reported street, including when already walking.
    await page.goto(base+'/?model=swisstopo');
    await wait(()=>window.flytastic?.ready);
    await page.context().grantPermissions(['geolocation'],{origin:base});
    await page.context().setGeolocation({longitude:7.8559668,latitude:46.6858574});
    for(let attempt=0;attempt<2;attempt++){
      if(attempt)await height.press('End');
      await page.locator('#locate').click();
      await wait(()=>!document.querySelector('#locate').disabled&&window.flytastic.navigationMode==='walk'&&
        !window.flytastic.walkWaiting&&Math.abs(window.flytastic.clearance-.005)<.0002);
      const located=await state();
      assert.ok(await mode.isChecked());
      assert.equal(located.targetHeight,5);
      assert.equal(located.speed,0);assert.equal(located.pitch,0);
      assert.ok(Math.hypot(located.eye[0]-street.eye[0],located.eye[2]-street.eye[2])<.000001);
    }
    const streetEye=(await state()).eye;
    await page.mouse.move(640,425);await page.mouse.down();
    await page.mouse.move(641,426);
    await wait(()=>window.flytastic.navigationMode==='map');
    const mapEye=await page.evaluate(()=>window.flytasticSession.camera().eye);
    await page.mouse.up();
    assert.ok(Math.hypot(...mapEye.map((v,i)=>v-streetEye[i]))<.0001,'A one-pixel map drag stays within 10 cm of the walking camera');

    // Cross the building opposite Harderstrasse without changing the height control.
    const wall=cameraFromGeographic({longitude:7.8559668,latitude:46.6858574,height:800,heading:-2.17,pitch:0});
    await page.goto(base+'/?model=swisstopo&detail=1&houseNumbers=0'+cameraHash(wall));
    await wait(()=>window.flytastic?.ready);await mode.check();
    await wait(()=>!window.flytastic.walkWaiting&&Math.abs(window.flytastic.clearance-.005)<.0002);
    const start=await state();
    await page.keyboard.down('w');
    await wait(()=>window.flytastic.speed===50&&window.flytastic.clearance>.016);
    await shot('crossing');
    await page.waitForFunction(([x,,z])=>Math.hypot(window.flytastic.eye[0]-x,window.flytastic.eye[2]-z)>.045,start.eye,{timeout:12000});
    const passed=await state();
    await page.keyboard.up('w');
    assert.equal(passed.targetHeight,5);assert.equal(passed.speed,50);
    assert.ok(passed.clearance<.018&&!passed.walkWaiting);

    // This point is at the base of a six-metre tree in the vegetation tiles.
    const tree=cameraFromGeographic({longitude:7.857349309,latitude:46.684912313,height:695,heading:0,pitch:0});
    await page.goto(base+'/?model=swisstopo&detail=1&detailSurface=1'+cameraHash(tree));
    await wait(()=>window.flytastic?.ready);await mode.check();
    await height.press('Home');
    await wait(()=>!window.flytastic.walkWaiting&&window.flytastic.nearDetail?.trees>0&&window.flytastic.clearance<.0022);
    await page.keyboard.down('w');await wait(()=>window.flytastic.speed===50);
    await page.waitForTimeout(350);
    assert.ok((await state()).clearance<.0025,'Tree canopy does not lift the camera');
    await page.keyboard.up('w');

    const roof=cameraFromGeographic({longitude:7.8556,latitude:46.685,height:695,heading:0,pitch:-.82});
    await page.goto(base+'/?model=swisstopo&detail=1'+cameraHash(roof));
    await wait(()=>window.flytastic?.ready);await mode.check();
    await wait(()=>!window.flytastic.walkWaiting&&window.flytastic.clearance<.022&&window.flytastic.nearDetail?.houses>0);
    await page.waitForTimeout(1500);
    const onRoof=await state();
    assert.ok(onRoof.clearance>.015&&onRoof.clearance<.022);
    assert.equal(onRoof.targetHeight,5);assert.equal(onRoof.glError,0);assert.equal(onRoof.error,'');
    await shot('roof');
    // Both 5 m and 10 m above terrain are below this roof. Neither should
    // add clearance to the building. A higher target should clear it freely.
    const slider=await height.boundingBox();
    await page.mouse.click(slider.x+slider.width/2,slider.y+slider.height/2);
    await wait(()=>Math.abs(window.flytastic.targetHeight-10)<=1);
    await page.waitForTimeout(750);
    assert.ok(Math.abs((await state()).eye[1]-onRoof.eye[1])<.0005,'Roof stays at the same height');
    await height.press('End');
    await wait(()=>window.flytastic.clearance>.099);
    await page.waitForTimeout(500);
    assert.ok(Math.abs((await state()).clearance-.100)<.001,'100 m target is measured from terrain');
    await height.press('Home');
    await wait(()=>window.flytastic.clearance<.018);
    await page.setViewportSize({width:390,height:844});
    await checkModeRow();
    await shot('mobile');
    await page.mouse.move(170,360);await page.mouse.wheel(0,-80);
    await wait(()=>window.flytastic.navigationMode==='map'&&!window.flytastic.flightActive);
    await page.keyboard.down('w');await wait(()=>window.flytastic.navigationMode==='walk');
    await page.keyboard.up('w');
    await page.keyboard.press('Escape');await wait(()=>window.flytastic.navigationMode==='map');
    assert.deepEqual(errors,[]);
    console.log('Walk passed: eye height, automatic roof crossing, tree pass-through, steering, speed, pitch, flight restoration and map handoff.');
  }catch(e){
    console.log(await state());await shot('failure');throw e;
  }
}finally{await browser?.close();server.kill();}
