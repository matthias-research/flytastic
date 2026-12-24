import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright';
import {readCatalog,readTile,DEFAULT_DATA} from '../lib/data.mjs';

const base=process.env.FLYTASTIC_DEPLOYMENT_URL||'https://flytastic.matthi3010.workers.dev';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const get=async route=>{const r=await fetch(base+route);assert.equal(r.status,200,route);return r;};
assert.match(await(await get('/')).text(),/Flytastic/);
const models=await(await get('/api/models')).json();assert.ok(models.every(m=>m.available));
const catalog=await readCatalog(DEFAULT_DATA);
for(const pack of catalog) {
  const [x,y]=pack.tiles[0],remote=Buffer.from(await(await get(`/api/tile/${pack.id}/${x}/${y}`)).arrayBuffer());
  assert.equal(digest(remote),digest(await readTile(DEFAULT_DATA,pack,x,y)),pack.id+' tile matches local data');
}
for(const [route,file]of [['/api/elevation','elev100.dat'],['/api/tree','elevtree.dat']])assert.equal(digest(Buffer.from(await(await get(route)).arrayBuffer())),digest(await readFile(new URL('../models/original/GEODAT/'+file,import.meta.url))));
const index=await(await get('/api/house-appearance')).json();
assert.ok(index.every(item=>item.appearance===true&&!('backup' in item)&&!('modified' in item)));
const session=await (await get('/api/house-appearance/session')).json();
assert.ok(!session.owner&&session.siteKey);
assert.equal((await fetch(base+'/api/house-appearance/reviews')).status,403);
const batch=await (await get('/api/house-appearance/batch')).json();
assert.ok(batch.every(([key,params])=>key.startsWith('appearance:')&&params&&typeof params==='object'));
assert.equal(batch.length,index.length);
assert.equal((await fetch(base+'/api/house-textures')).status,410);
console.log('Live HTTP checks passed for both models, original terrain and the appearance index.');
await mkdir('.local/deployment-check',{recursive:true});
const browser=await chromium.launch({channel:process.env.FLYTASTIC_TEST_BROWSER||'msedge',headless:true});
try {
  const page=await browser.newPage({viewport:{width:1360,height:900}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  for(const model of ['original','swisstopo']) {
    await page.goto(base+'/?model='+model+(model==='swisstopo'?'&detail=1':''));
    await page.waitForFunction(()=>window.flytastic?.ready||window.flytastic?.error,null,{timeout:120000});
    const state=await page.evaluate(()=>window.flytastic);assert.equal(state.error,'');assert.equal(state.ready,true);assert.equal(state.model,model);
    await page.waitForFunction(()=>window.flytastic?.ready&&window.flytastic.loading===0,null,{timeout:180000});
    if(model==='original')assert.ok((await page.evaluate(()=>window.flytastic.triangles))>0);
    await page.waitForTimeout(1500);
    await page.screenshot({path:'.local/deployment-check/'+model+'.png'});
    console.log('Live '+model+' viewer is ready.');
  }
  await page.goto(base+'/house-editor.html?demo=1');
  await page.waitForFunction(()=>window.houseWorkshop?.state.views.modelReady,null,{timeout:90000});
  assert.equal(await page.locator('#parameters').isVisible(),true);assert.equal(await page.locator('#roof-eyedropper,#wall-eyedropper,#shutter-eyedropper').count(),3);
  await page.screenshot({path:'.local/deployment-check/editor.png'});
  assert.deepEqual(errors,[]);console.log('Live editor preview passed.');
}finally{await browser.close();}
