import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createTestHarness} from 'wrangler';
import {chromium} from 'playwright';
import {appearanceKey} from '../public/house-appearance.js';

const ownerKey='cloudflare-test-owner-key';
const harness=createTestHarness({workers:[{configPath:'wrangler.jsonc',secrets:{OWNER_KEY:ownerKey,SESSION_SECRET:'cloudflare-test-session-secret'}}]});
let browser;
try {
  const {url}=await harness.listen();
  const worker=harness.getWorker('flytastic'),env=await worker.getEnv();
  const home=await harness.fetch(new URL('/',url));assert.equal(home.status,200);assert.match(await home.text(),/Flytastic/);
  let guest='',owner='';
  const send=async(route='',data,{asOwner=false,headers={}}={})=>{
    const response=await harness.fetch(new URL('/api/house-appearance'+route,url),{
      ...(data===undefined?{}:{method:'POST',body:JSON.stringify(data)}),
      headers:{...(data===undefined?{}:{'content-type':'application/json'}),Cookie:[guest,asOwner?owner:''].filter(Boolean).join('; '),...headers},
    });
    const result={status:response.status,body:await response.json(),cookie:response.headers.get('set-cookie')};
    if(result.cookie){if(result.cookie.startsWith('__Host-flytastic_guest='))guest=result.cookie.split(';')[0];else owner=result.cookie.split(';')[0];}
    return result;
  };
  for(const path of ['/house-photos.js','/house-atlas.js','/house-views.js','/house-textures.js','/vendor/xatlas/xatlas.wasm']){
    assert.equal((await harness.fetch(new URL(path,url))).status,404,path);
  }
  for(const path of ['/api/house-textures','/api/house-textures/photos','/api/house-textures/assets/'+'0'.repeat(64)+'.jpeg']){
    assert.equal((await harness.fetch(new URL(path,url))).status,410,path);
  }
  const models=await(await harness.fetch(new URL('/api/models',url))).json();assert.ok(models.every(model=>model.available));
  const session=await send('/session');assert.equal(session.status,200);assert.equal(session.body.preparation,undefined);assert.match(session.cookie,/HttpOnly; Secure; SameSite=Lax/);
  const source={tile:{url:'https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/20260520/demo.b3dm',frame:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],upAxis:'Z'},part:0,feature:1};
  const id=createHash('sha256').update(appearanceKey(source)).digest('hex');
  for(const route of ['/prepare','/photos','/owner/import',`/${id}/layout`])assert.equal((await send(route,{source})).status,410);
  assert.equal((await send(`/${id}/save`,{source,colors:{},baseRevision:0})).status,410);
  const appearance={roofColor:'#994422',wallColor:'#f2e4c4',windows:false,windowWidthRatio:1,windowHeightRatio:0.8,windowSpacing:0,shutters:true,shutterColor:'#226644'};
  const save=(baseRevision,appearance,options)=>send(`/${id}/save`,{source,appearance,baseRevision},options);
  let saved=await save(0,appearance);assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.deepEqual(saved.body.appearance,appearance);assert.equal(saved.body.house,undefined);assert.equal(saved.body.atlas,undefined);
  assert.equal((await send(`/${id}/publish`,{revision:1,baseRevision:1})).status,403);
  assert.equal((await send('/owner/login',{key:'wrong'})).status,401);
  assert.equal((await send('/owner/login',{key:ownerKey})).status,200);
  assert.equal((await send('/session',undefined,{asOwner:true})).body.user.role,'owner');
  const savedGuest=guest;guest='';
  assert.equal((await send(`/${id}/publish`,{revision:1,baseRevision:1},{asOwner:true})).status,200);guest=savedGuest;
  saved=await save(1,{});assert.equal(saved.status,200);assert.equal(saved.body.pendingReview,true);
  assert.equal((await save(1,appearance)).status,409);
  assert.equal((await save(2,appearance,{headers:{Origin:'https://attacker.example'}})).status,403);
  assert.deepEqual((await send(`/${id}/discard`,{revision:2,baseRevision:2},{asOwner:true})).body.appearance,appearance);
  await worker.evictDurableObject('TEXTURES',{name:'main'});
  assert.deepEqual((await send(`/${id}`)).body.appearance,appearance,'Appearance survives Durable Object eviction');
  assert.equal((await send('/session',undefined,{asOwner:true})).body.user.role,'owner','Owner sessions survive eviction');
  assert.equal((await env.DATA.list({prefix:'textures/assets/'})).objects.length,0,'Parameter edits create no texture assets');
  console.log('Cloudflare appearance workflow passed: disabled legacy writes, guest saves, approval/discard, conflicts, CSRF rejection and persistence after eviction.');

  const catalog=JSON.parse(await readFile('.cloudflare/catalog.json','utf8')),pack=catalog.find(p=>p.id==='I');
  await env.DATA.put('original/'+pack.name+'/0',await readFile('models/original/GEODAT/'+pack.name));
  const [x,y]=pack.tiles[0],tile=await harness.fetch(new URL(`/api/tile/I/${x}/${y}`,url));
  assert.equal(tile.status,200);const bytes=new Uint8Array(await tile.arrayBuffer());assert.deepEqual([...bytes.slice(0,2)],[255,216]);
  console.log('Original landscape archive range reading passed.');

  browser=await chromium.launch({channel:process.env.FLYTASTIC_TEST_BROWSER||'msedge',headless:true});
  const context=await browser.newContext({viewport:{width:1280,height:900}}),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(new URL('/house-editor.html?demo=1',url).href);
  try{await page.waitForFunction(()=>window.houseWorkshop?.state.views.modelReady,null,{timeout:60000});}
  catch(error){console.error('Editor status:',await page.locator('#status').textContent(),'Browser errors:',errors);throw error;}
  assert.equal(await page.locator('#parameters').isVisible(),true);
  assert.equal(await page.locator('input[type=file],#alignment').count(),0);
  assert.equal(await page.evaluate(()=>window.houseWorkshop.state.house.uvs),undefined);
  await page.locator('#window-width').fill('75');await page.locator('#window-spacing').fill('20');await page.locator('#window-height').fill('80');await page.locator('#shutters').check();
  await page.locator('#windows').uncheck();
  await page.getByRole('button',{name:'OK',exact:true}).click();
  await page.waitForURL(new URL('/?model=swisstopo&detail=1',url).href);
  await page.goto(new URL('/house-editor.html?demo=1',url).href);
  await page.waitForFunction(()=>window.houseWorkshop?.state.views.modelReady,null,{timeout:60000});
  assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.appearance),{windowWidthRatio:0.75,windowSpacing:0,windowHeightRatio:0.8,shutters:true,windows:false});
  assert.equal(await page.locator('#windows').isChecked(),false);
  assert.deepEqual(errors,[]);
  console.log('Hosted appearance editor passed: procedural preview, parameter saves and reload without UV preparation.');
}finally{await browser?.close();await harness.close();}
