import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createTestHarness} from 'wrangler';
import {chromium} from 'playwright';
import {prepareHouse} from '../public/house-geometry.js';
import {compactHouse} from '../public/house-layout.js';
import {sourceKey} from '../public/house-source.js';
import {optimizeHouse} from '../lib/house-optimize.mjs';
import {curvedHouse} from './fixtures/curved-house.mjs';

const ownerKey='cloudflare-test-owner-key';
const harness=createTestHarness({workers:[{configPath:'wrangler.jsonc',secrets:{OWNER_KEY:ownerKey,SESSION_SECRET:'cloudflare-test-session-secret'}}]});
let browser;
try {
  const {url}=await harness.listen();
  const worker=harness.getWorker('flytastic'),env=await worker.getEnv();
  const home=await harness.fetch(new URL('/',url));assert.equal(home.status,200);assert.match(await home.text(),/Flytastic/);
  let guest='',owner='';
  const send=async(route='',data,{asOwner=false,headers={}}={})=>{
    const response=await harness.fetch(new URL('/api/house-textures'+route,url),{
      ...(data===undefined?{}:{method:'POST',body:JSON.stringify(data)}),
      headers:{...(data===undefined?{}:{'content-type':'application/json'}),Cookie:[guest,asOwner?owner:''].filter(Boolean).join('; '),...headers},
    });
    const result={status:response.status,body:await response.json(),cookie:response.headers.get('set-cookie')};
    if(result.cookie){if(result.cookie.startsWith('__Host-flytastic_guest='))guest=result.cookie.split(';')[0];else owner=result.cookie.split(';')[0];}
    return result;
  };
  const models=await(await harness.fetch(new URL('/api/models',url))).json();assert.ok(models.every(model=>model.available));
  const session=await send('/session');assert.equal(session.status,200);assert.equal(session.body.preparation,'browser');assert.match(session.cookie,/HttpOnly; Secure; SameSite=Lax/);
  const source={tile:{url:'https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/20260520/demo.b3dm',frame:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],upAxis:'Z'},part:0,feature:1};
  const triangles=[{points:[[0,0,0],[3,0,0],[0,4,0]],color:[.6,.6,.6]},{points:[[0,0,2],[3,0,2],[0,4,2]],color:[.6,.6,.6]}],house=compactHouse(prepareHouse(triangles));
  const id=createHash('sha256').update(sourceKey(source)).digest('hex');
  assert.equal((await send('/prepare',{source})).body.requiresPreparation,true);
  assert.equal((await send('/prepare',{source,triangles,house})).status,200);
  const jpeg=marker=>Buffer.from([255,216,255,192,0,17,8,16,0,16,0,3,1,17,0,2,17,0,3,17,0,255,217,marker]);
  const photoSource={...source,feature:9},photoList='/photos?source='+encodeURIComponent(JSON.stringify(photoSource));
  const uploadedPhoto=await send('/photos',{source:photoSource,image:'data:image/jpeg;base64,'+jpeg(7).toString('base64')});
  assert.equal(uploadedPhoto.status,201,JSON.stringify(uploadedPhoto.body));
  assert.equal((await env.DATA.list({prefix:'textures/photos/'})).objects.length,1,'Source photos live in R2');
  await worker.evictDurableObject('TEXTURES',{name:'main'});
  assert.equal((await send(photoList)).body.length,1,'House photos survive Durable Object eviction');
  const photoResponse=await harness.fetch(new URL(uploadedPhoto.body.url,url));
  assert.equal(photoResponse.status,200);assert.equal(photoResponse.headers.get('Cache-Control'),'no-store');
  assert.deepEqual(Buffer.from(await photoResponse.arrayBuffer()),jpeg(7));
  const png=marker=>{const bytes=Buffer.alloc(34);Buffer.from('89504e470d0a1a0a','hex').copy(bytes);bytes.writeUInt32BE(13,8);bytes.write('IHDR',12);bytes.writeUInt32BE(4096,16);bytes.writeUInt32BE(4096,20);bytes[24]=8;bytes[25]=6;bytes[33]=marker;return bytes;};
  const save=(baseRevision,marker,options)=>send(`/${id}/save`,{source,house,faces:house.faces.map(f=>f.id),baseRevision,atlas:'data:image/png;base64,'+png(marker).toString('base64')},options);
  let saved=await save(0,1);assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal((await send(`/${id}/publish`,{revision:1,baseRevision:1})).status,403);
  assert.equal((await send('/owner/login',{key:'wrong'})).status,401);
  assert.equal((await send('/owner/login',{key:ownerKey})).status,200);
  assert.equal((await send('/session',undefined,{asOwner:true})).body.user.role,'owner');
  const savedGuest=guest;guest='';
  assert.equal((await send(`/${id}/publish`,{revision:1,baseRevision:1},{asOwner:true})).status,200);
  guest=savedGuest;
  const approved=saved.body.atlas;
  saved=await save(1,2);assert.equal(saved.status,200);assert.equal(saved.body.pendingReview,true);
  assert.equal((await save(1,3)).status,409);
  assert.equal((await save(2,3,{headers:{Origin:'https://attacker.example'}})).status,403);
  assert.equal((await send(`/${id}/discard`,{revision:2,baseRevision:2},{asOwner:true})).body.atlas,approved);
  await worker.evictDurableObject('TEXTURES',{name:'main'});
  assert.equal((await send(`/${id}`)).body.atlas,approved,'Textures survive Durable Object eviction');
  assert.equal((await send('/session',undefined,{asOwner:true})).body.user.role,'owner','Owner sessions survive eviction');
  assert.equal((await harness.fetch(new URL(approved,url))).status,200);
  const images=await env.DATA.list({prefix:'textures/assets/'});assert.equal(images.objects.length,1,'Only the approved fallback remains after discard');
  assert.equal((await send(photoList)).body.length,1,'Texture saves and discard preserve house photos');
  const deletedPhoto=await harness.fetch(new URL(uploadedPhoto.body.url,url),{method:'DELETE',headers:{Cookie:guest,'Content-Type':'application/json'},body:'{}'});
  assert.equal(deletedPhoto.status,200);
  assert.equal((await harness.fetch(new URL(uploadedPhoto.body.url,url))).status,404);
  assert.equal((await env.DATA.list({prefix:'textures/photos/'})).objects.length,0,'Photo deletion removes R2 data');
  console.log('Cloudflare workflow passed: guest sessions, layout validation, R2 saves, approval/discard, conflict checks, CSRF rejection, and persistence after eviction.');

  const complexSource={...source,feature:2},complexTriangles=curvedHouse(),complexHouse=compactHouse(await optimizeHouse(complexTriangles,{budgetMs:0}));
  const complexId=createHash('sha256').update(sourceKey(complexSource)).digest('hex');
  const prepared=await send('/prepare',{source:complexSource,triangles:complexTriangles,house:complexHouse});assert.equal(prepared.status,200,JSON.stringify(prepared.body));
  const complexSaved=await send(`/${complexId}/save`,{source:complexSource,house:complexHouse,faces:complexHouse.faces.map(f=>f.id),baseRevision:0,atlas:'data:image/png;base64,'+png(4).toString('base64')});
  assert.equal(complexSaved.status,200,JSON.stringify(complexSaved.body));
  await worker.evictDurableObject('TEXTURES',{name:'main'});
  const complexReloaded=await send(`/${complexId}`);assert.equal(complexReloaded.status,200);assert.deepEqual(complexReloaded.body.house.uvIndices,complexHouse.uvIndices);assert.equal(complexReloaded.body.house.faces.length,2346);
  assert.equal((await harness.fetch(new URL(complexReloaded.body.atlas,url))).status,200);
  console.log(`Complex Cloudflare layout passed: ${complexHouse.triangles.length} triangles, ${complexHouse.faces.length} editable faces, ${new Set(complexHouse.uvCharts).size} shared charts, saved and reloaded after eviction.`);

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
  assert.equal(await page.locator('#faces option').count(),6);
  assert.equal(await page.evaluate(()=>window.houseWorkshop.state.house.version),4);
  assert.equal(await page.evaluate(()=>window.houseWorkshop.state.house.uvs),undefined);
  const photo=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=c.height=256;c.getContext('2d').fillRect(0,0,256,256);return c.toDataURL().split(',')[1];});
  await page.setInputFiles('#photo',{name:'photo.png',mimeType:'image/png',buffer:Buffer.from(photo,'base64')});
  await page.waitForFunction(()=>!document.getElementById('set').disabled);await page.click('#set');
  await page.waitForFunction(()=>window.houseWorkshop.state.workingTexture&&!document.getElementById('save').disabled,null,{timeout:90000});
  assert.ok((await page.evaluate(()=>window.houseWorkshop.state.house.optimization.coverage))>.3);
  assert.deepEqual(errors,[]);
  console.log('Hosted editor browser check passed: browser worker prepared a high-quality six-face layout and rendered its preview.');
}finally{await browser?.close();await harness.close();}
