import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {cameraFromGeographic,cameraHash} from '../public/camera-state.js';

const forest=process.env.TREE_FOREST==='1';
const radius=Number(process.env.TREE_RADIUS||(forest?1000:100));
const range=Number(process.env.TREE_SCENERY_RADIUS||1500);
const port=process.env.TEST_PORT||'3074',base='http://127.0.0.1:'+port,dir=forest?'.local/tree-forest':'.local/tree-detail';
await mkdir(dir,{recursive:true});
const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:port},windowsHide:true,stdio:'inherit'});
let browser;
try{
  for(let i=0;i<80;i++){
    try{if((await fetch(base+'/api/models')).ok)break;}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1280,height:850}});
  const errors=[],runs=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(/GL_INVALID|GL_CONTEXT_LOST|Keeping source trees|failed to compile/.test(m.text()))errors.push(m.text().slice(0,300));});
  const wait=fn=>page.waitForFunction(fn,null,{timeout:60000});
  async function visit(walk,enabled){
    const pose=cameraFromGeographic(forest
      ?{longitude:7.858,latitude:46.699,height:walk?1265:1320,heading:1.4,pitch:walk?0:-.65}
      :{longitude:7.863669,latitude:46.684836,height:walk?575:790,heading:0,pitch:walk?0:-.35});
    await page.goto(base+'/?model=swisstopo&detail=1&flattened=1&treeDetail='+Number(enabled)+
      (walk?'':'&treeRadius='+radius+'&detailRadius='+range)+cameraHash(pose));
    await wait(()=>window.flytastic?.ready);
    if(walk||forest){
      const height=page.locator('#flight-height-pad');
      await height.press('Home');
      if(!walk)for(let i=0;i<7;i++)await height.press('PageUp');
      for(let i=0;i<(walk?3:5);i++)await height.press('ArrowUp');
      if(walk)await wait(()=>window.flytastic.walking&&window.flytastic.targetHeight===5);
      else await wait(()=>window.flytastic.targetHeight===75&&!window.flytastic.walking);
    }
    await wait(()=>window.flytastic.nearDetail?.trees>0&&!window.flytastic.walkWaiting);
    if(walk&&enabled)await wait(()=>window.flytastic.nearDetail.treeDetail?.close>0);
    if(walk||process.env.TREE_COLD!=='1')await page.waitForTimeout(3500);
    assert.deepEqual(errors,[]);
  }
  for(const enabled of [false,true]){
    await visit(false,enabled);
    await page.keyboard.down('w');
    await wait(()=>window.flytastic.navigationMode==='flight'&&window.flytastic.nearDetail.mode==='flight');
    const target=await page.evaluate(()=>window.flytastic.targetHeight);
    assert.ok(forest?target===75:target>=200);
    await page.evaluate(()=>window.flytasticMetrics.reset());
    const samples=[];
    for(let i=0;i<20;i++){
      await page.waitForTimeout(500);
      samples.push(await page.evaluate(()=>{
        const {error,eye,nearDetail,glError,clearance}=window.flytastic;
        return {error,eye,glError,clearance,trees:nearDetail.trees,intermediateRange:nearDetail.farthestIntermediateTreeMeters,...nearDetail.treeDetail};
      }));
    }
    const metrics=await page.evaluate(()=>window.flytasticMetrics.snapshot());
    await page.keyboard.up('w');
    assert.deepEqual(errors,[]);
    assert.ok(samples.every(s=>!s.error&&!s.glError));
    const peak=Math.max(...samples.map(s=>(s.medium||0)+(s.close||0)));
    console.log({enabled,metrics,peak});
    if(enabled){
      assert.ok(peak>0);
      assert.ok(samples.every(s=>s.close<=6144&&s.medium<=12288&&s.intermediateRange<=range));
      if(radius===100)assert.ok(samples.some(s=>s.medium>0&&s.intermediateRange>range*.7));
      if(forest&&radius===1000&&process.env.TREE_COLD!=='1'){
        assert.ok(samples.every(s=>s.close>0),'The canopy should stay detailed during the flight');
        if(range===800)assert.ok(samples.every(s=>s.close>500&&s.medium===0),'Nearby crowns should stay at Level 2');
      }
    }
    runs.push({enabled,metrics,samples});
    await writeFile(dir+'/flight.json',JSON.stringify(runs,null,2));
  }
  for(const enabled of [false,true]){
    await visit(true,enabled);
    await page.screenshot({path:dir+'/walk-'+(enabled?'on':'off')+'.png'});
    if(!enabled)continue;
    await page.locator('#flight-pitch-pad').press('PageUp');
    await page.waitForTimeout(1000);
    await page.screenshot({path:dir+'/canopy.png'});
    await page.click('#view-menu');
    const slider=page.locator('#tree-radius');
    assert.equal(await slider.inputValue(),'100');
    const before=await page.evaluate(()=>window.flytastic.nearDetail);
    assert.ok(before.farthestDetailedTreeMeters<=100);
    assert.ok(before.treeDetail.medium>0&&before.farthestIntermediateTreeMeters>100);
    await slider.press('End');
    assert.equal(await page.locator('#tree-radius-value').textContent(),'1000 m');
    assert.equal(new URL(page.url()).searchParams.get('treeRadius'),'1000');
    assert.ok(await page.locator('#tree-radius-note').isVisible());
    await page.locator('#flight-radius').press('ArrowRight');
    await page.locator('#flight-radius').press('ArrowRight');
    assert.ok(await page.locator('#tree-radius-note').isHidden());
    await wait(()=>window.flytastic.nearDetail.farthestDetailedTreeMeters>800);
    const after=await page.evaluate(()=>window.flytastic.nearDetail);
    assert.ok(after.treeDetail.close>before.treeDetail.close);
    assert.ok(after.farthestDetailedTreeMeters<=1000);
    await slider.press('Home');
    await wait(()=>window.flytastic.nearDetail.farthestDetailedTreeMeters<=100);
    await slider.press('End');
    await page.locator('#near-detail').uncheck();
    assert.ok(await slider.isHidden());
    await wait(()=>!window.flytastic.nearDetail.enabled);
    await page.locator('#near-detail').check();
    await wait(()=>window.flytastic.nearDetail.treeDetail?.close>0);
    assert.equal(await slider.inputValue(),'1000');
    await page.reload();await wait(()=>window.flytastic?.ready);
    assert.equal(await slider.inputValue(),'1000');
    assert.deepEqual(errors,[]);
    assert.equal(await page.evaluate(()=>window.flytastic.glError),0);
  }
  // An old local server may serve the updated viewer but lack new file routes.
  let missing=false;
  await page.route('**/tree-detail.js',route=>{
    missing=true;
    return route.fulfill({status:404,body:'Not found'});
  });
  const town=cameraFromGeographic({longitude:7.863669,latitude:46.684836,height:575,heading:0,pitch:0});
  await page.goto(base+'/?model=swisstopo&detail=1'+cameraHash(town));
  await wait(()=>window.flytastic?.nearDetail?.visible&&window.flytastic.nearDetail.trees>0&&window.flytastic.nearDetail.houses>0);
  assert.ok(missing);
  assert.equal(await page.evaluate(()=>window.flytastic.nearDetail.treeDetail),undefined);
}finally{await browser?.close();server.kill();}
