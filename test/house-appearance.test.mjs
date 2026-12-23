import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,readdir,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {appearanceKey,resolvedAppearance,validateAppearance} from '../public/house-appearance.js';
import {createHouseStore} from '../lib/house-store.mjs';
import {createCloudStorage} from '../cloudflare/storage.mjs';
import {callHouseStore} from '../cloudflare/http-adapter.mjs';

const uuid='a5dbf073-1854-4841-a122-849e744be33c';
const source={tile:{url:'https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/20260520/demo.b3dm',frame:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]},part:0,feature:0,buildingId:uuid,members:[{part:0,feature:0},{part:1,feature:0}]};
const id=createHash('sha256').update(appearanceKey(source)).digest('hex');
const settings={roofColor:'#832211',wallColor:'#eeeecc',windows:false,windowWidthRatio:1,windowHeightRatio:0.8,windowSpacing:0,shutters:true,shutterColor:'#224433'};

test('appearance identity follows the building UUID across source revisions',()=>{
  assert.equal(appearanceKey(source),appearanceKey({...source,tile:{...source.tile,url:source.tile.url.replace('20260520','20270101')},part:2,feature:9}));
  assert.notEqual(appearanceKey(source),appearanceKey({...source,buildingId:undefined}));
  assert.deepEqual(validateAppearance({wallColor:'#AABBCC',shutters:false}),{wallColor:'#aabbcc',shutters:false});
  assert.deepEqual(validateAppearance({windowWidth:1.25}),{windowWidth:1.25},'Previous width multipliers remain readable');
  for(const windowSpacing of [0,1,2.75,20])assert.deepEqual(validateAppearance({windowSpacing}),{windowSpacing});
  for(const value of [null,[],{windowWidth:0},{windowWidth:1.41},{windowWidth:'1'},{shutters:1},{wallColor:'#fff'},{roofColor:null},{triangle:1}])assert.throws(()=>validateAppearance(value));
  for(const value of [{windowWidthRatio:0},{windowWidthRatio:1.01},{windowWidthRatio:'0.5'},{windowSpacing:-1},{windowSpacing:0.5},{windowSpacing:21},{windowSpacing:'2'}])assert.throws(()=>validateAppearance(value));
  for(const windowHeightRatio of [0.1,0.5,1])assert.deepEqual(validateAppearance({windowHeightRatio}),{windowHeightRatio});
  for(const windowHeightRatio of [0,1.01,-1,'0.5',null])assert.throws(()=>validateAppearance({windowHeightRatio}));
  assert.deepEqual(validateAppearance({windows:false}),{windows:false});
  for(const windows of ['false',0,null])assert.throws(()=>validateAppearance({windows}));
});

test('copy resolves generated colors and windows while keeping explicit settings',()=>{
  const triangles=[{roofColor:null,churchType:'church'},{roofColor:[160,110,36]}];
  const style=[238,232,225,0];
  const automatic=resolvedAppearance(source,triangles,style);
  assert.deepEqual(automatic,{roofColor:'#a06e24',wallColor:'#eee8e1',windowSpacing:2.45,windowWidthRatio:1.2*0.196*2,windowHeightRatio:0.85});
  assert.deepEqual(validateAppearance(resolvedAppearance(source,triangles,style,settings)),settings);
  const older=resolvedAppearance(source,triangles,style,{windowWidth:1.2});
  assert.equal(older.windowWidthRatio,automatic.windowWidthRatio*1.2);
  assert.ok(!('windowWidth' in older));
});

test('startup retains existing appearance settings without opening or modifying archived records',async()=>{
  await mkdir('.local',{recursive:true});
  const directory=await mkdtemp(path.resolve('.local/appearance-test-'));
  const legacy='a'.repeat(64);
  const index=JSON.stringify({[legacy]:{id:legacy,source,latest:1},[id]:{id,source,appearance:true,latest:1}});
  const draft={revision:1,appearance:settings,colors:{},atlas:null,house:null};
  await writeFile(path.join(directory,'index.json'),index);
  await writeFile(path.join(directory,id+'.json'),JSON.stringify({source,id,draft,rendered:draft}));
  await writeFile(path.join(directory,legacy+'.json'),'Archived, not a JSON document');
  await mkdir(path.join(directory,'assets'));
  const jpeg=path.join(directory,'assets',legacy+'.jpeg');
  await writeFile(jpeg,'archived');
  const handler=createHouseStore(directory);
  const get=path=>callHouseStore(handler,new Request('http://localhost/api/house-appearance'+path));
  assert.deepEqual((await (await get('')).json()).map(item=>item.id),[id]);
  assert.deepEqual((await (await get('/'+id)).json()).appearance,settings);
  assert.equal(await (await get('/'+legacy)).json(),null);
  assert.deepEqual(await (await get('/batch')).json(),[[appearanceKey(source),settings]]);
  for(const route of ['/photos','/photos/'+legacy+'/abc','/assets/'+legacy+'.jpeg','/assets/'+legacy+'.png','/preparation/'+legacy]){
    assert.equal((await get(route)).status,410);
  }
  assert.equal(await readFile(path.join(directory,'index.json'),'utf8'),index);
  assert.equal(await readFile(jpeg,'utf8'),'archived');
  assert.equal(await readFile(path.join(directory,legacy+'.json'),'utf8'),'Archived, not a JSON document');
});

test('upgrade keeps the visible settings, drops the approved fallback and preserves the concurrency token',async()=>{
  await mkdir('.local',{recursive:true});
  const directory=await mkdtemp(path.resolve('.local/appearance-test-'));
  const index=path.join(directory,'appearances.json'),file=path.join(directory,id+'.json');
  const previousIndex=JSON.stringify({[id]:{id,source,latest:4,appearance:true,published:1,finalized:true,pendingReview:true}});
  await writeFile(index,previousIndex);
  await writeFile(file,JSON.stringify({id,source,sequence:4,finalized:true,approvedBy:'Hosting owner',
    draft:{revision:3,appearance:settings},rendered:{revision:1,appearance:{windows:true}}}));
  const get=async()=>callHouseStore(createHouseStore(directory),new Request('http://localhost/api/house-appearance/'+id));
  const expected={id,source,revision:4,appearance:settings};
  assert.deepEqual(await (await get()).json(),expected);
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')),expected);
  assert.deepEqual(JSON.parse(await readFile(index,'utf8')),{[id]:{id,source,revision:4,appearance:true,settings}});
  // An interrupted upgrade may have written the house but not yet updated the index.
  await writeFile(index,previousIndex);
  assert.deepEqual(await (await get()).json(),expected);
  assert.deepEqual(JSON.parse(await readFile(index,'utf8')),{[id]:{id,source,revision:4,appearance:true,settings}});
});

for(const cloud of [false,true])test(`saving replaces the only stored appearance (${cloud?'cloud':'disk'})`,async()=>{
  await mkdir('.local',{recursive:true});const directory=await mkdtemp(path.resolve('.local/appearance-test-'));
  const files=new Map();
  const storage=cloud?createCloudStorage({get:async k=>files.get(k),put:async(k,v)=>files.set(k,v),delete:async k=>files.delete(k)}):undefined;
  const start=()=>createHouseStore(cloud?'/textures':directory,storage?{storage}:{});
  let handler=start();
  async function send(route='',data){
    const response=await callHouseStore(handler,new Request('http://localhost/api/house-appearance'+route,{...(data===undefined?{}:{method:'POST',body:JSON.stringify(data)}),headers:{...(data===undefined?{}:{'Content-Type':'application/json'})}}));
    return {status:response.status,body:await response.json()};
  }
  for(const [route,data] of [['/prepare',{source}],['/photos',{source,image:'x'}],[`/${id}/layout`,{source}],[`/${id}/save`,{source,colors:{},baseRevision:0}]])assert.equal((await send(route,data)).status,410);
  for(const appearance of [null,[],{windowWidth:9},{unknown:true}])assert.equal((await send(`/${id}/save`,{source,baseRevision:0,appearance})).status,400);
  assert.equal((await send(`/${id}/save`,{source,baseRevision:0,appearance:settings,atlas:'x'})).status,400);
  let saved=await send(`/${id}/save`,{source,baseRevision:0,appearance:settings});assert.equal(saved.status,200);assert.equal(saved.body.house,undefined);assert.equal(saved.body.atlas,undefined);
  assert.deepEqual(saved.body.appearance,settings);assert.equal((await send()).body[0].appearance,true);
  assert.equal((await send(`/${id}/save`,{source,baseRevision:0,appearance:{}})).status,409);
  for(const route of ['/owner/login',`/${id}/publish`,`/${id}/discard`])assert.equal((await send(route,{})).status,404);
  for(const route of ['/reviews',`/${id}/history`])assert.equal((await send(route)).status,404);
  const next={id,source,revision:2,appearance:{wallColor:'#225588'}};
  saved=await send(`/${id}/save`,{source,baseRevision:1,appearance:next.appearance});
  assert.deepEqual(saved.body,next);
  assert.deepEqual((await send()).body,[{id,source,revision:2,appearance:true}]);
  assert.deepEqual((await send('/batch')).body,[[appearanceKey(source),next.appearance]]);
  assert.deepEqual((await send(`/${id}`)).body,next);
  const raw=cloud?files.get('file:'+id+'.json'):await readFile(path.join(directory,id+'.json'),'utf8');
  assert.deepEqual(JSON.parse(raw),next,'The previous settings are no longer stored');
  handler=start();
  assert.deepEqual((await send(`/${id}`)).body,next);
  assert.equal((await send(`/${id}/save`,{source,baseRevision:1,appearance:settings})).status,409);
  assert.deepEqual((await send(`/${id}/save`,{source,baseRevision:2,appearance:{}})).body.appearance,{});
  if(cloud)assert.deepEqual([...files.keys()].sort(),[`file:${id}.json`,'file:appearances.json'].sort());else assert.deepEqual((await readdir(directory)).sort(),[`${id}.json`,'appearances.json'].sort());
});
