import test from 'node:test';
import assert from 'node:assert/strict';
import {createHouseBatch,refreshHouse,applyFacades} from '../public/house-overrides.js';
import {appearanceKey} from '../public/house-appearance.js';
import {buildingSamples} from '../public/near-detail-models.js';
import {identity} from '../public/near-detail-policy.js';
import {houseTile} from '../scripts/fixtures/house-tile.mjs';
import {wallGrid,facadeStyle} from '../public/building-appearance.js';

const uuid='a5dbf073-1854-4841-a122-849e744be33c';
const tile={kind:'houses',url:'https://3d.geo.admin.ch/sample.b3dm',frame:identity(),upAxis:'Z'};
const source={tile,buildingId:uuid,part:0,feature:0};
const settings={wallColor:'#000000',roofColor:'#123456',shutterColor:'#654321',windows:false,shutters:true,
  windowSpacing:0,windowWidthRatio:1,windowHeightRatio:0.8};

test('one batch precedes both scenery workers, and a new worker receives the latest paste',async t=>{
  const requests=[],messages=[];
  t.mock.method(globalThis,'fetch',async url=>{
    requests.push(url);
    return Response.json([[appearanceKey(source),settings],['invalid',{photo:'unused'}]]);
  });
  const batch=createHouseBatch(),worker=()=>({postMessage:m=>messages.push(structuredClone(m))});
  const view=worker(),flight=worker();
  assert.equal(batch.install(view),false);
  await batch.ready;
  assert.ok(batch.install(view)&&batch.install(view)&&batch.install(flight));
  assert.equal(messages.length,2);
  assert.deepEqual(messages[0].records,new Map([[appearanceKey(source),settings]]));
  const record={source,appearance:{windowSpacing:6}};
  batch.update(record);
  const entry={tile,id:7};
  refreshHouse(view,[entry,{tile:{...tile,url:'other'},id:8}],record);
  assert.deepEqual(messages.slice(2).map(m=>m.type),['appearance','facades']);
  assert.equal(messages[3].id,7);
  batch.install(worker());
  assert.deepEqual(messages.at(-1).records.get(appearanceKey(source)),record.appearance);
  assert.deepEqual(requests,['/api/house-appearance/batch']);
  applyFacades(entry,{refresh:1,facades:['updated'],customHouses:1});
  applyFacades(entry,{facades:['stale']});
  assert.deepEqual(entry.facades,['updated']);
});

test('tile sampling packs UUID edits into the original roof and wall features, including cached tiles',async()=>{
  for(const cached of [false,true])for(const roof of [false,true]){
    const buffer=houseTile({uuid:'ID_{'+uuid.toUpperCase()+'}',points:[0,6,0,12,0,0,12,12,0],color:roof?[.8,.2,.2,1]:[.8,.8,.2,1]});
    const facades={tile:{...tile,url:'new'},cached,parts:[],records:new Map([[appearanceKey(source),settings]]),edited:new Set()};
    await buildingSamples(buffer,tile.frame,null,'Z',undefined,undefined,facades);
    const pixels=facades.parts[0].pixels;
    assert.deepEqual([...pixels.slice(4,16)],[0,0,0,15,101,67,33,255,18,52,86,204]);
    assert.equal(facades.edited.size,1);
    if(!roof)assert.equal(Math.abs(pixels[20]-pixels[24]),1,'One horizontal cell across the wall');
  }
});

test('features without UUIDs match only their original tile and feature',async()=>{
  const records=new Map([[appearanceKey({tile,part:0,feature:0}),{roofColor:'#abc123'}]]);
  for(const url of [tile.url,'another']){
    const facades={tile:{...tile,url},cached:true,parts:[],records,edited:new Set()};
    await buildingSamples(houseTile(),tile.frame,null,'Z',undefined,undefined,facades);
    assert.equal(facades.parts[0].pixels[7],url===tile.url?2:0);
  }
});

test('neighboring houses have independent window grids and overrides in one draw',()=>{
  const styles=[facadeStyle(uuid),facadeStyle(null,7)];
  const points=[0,6,0,12,0,0,12,12,0, 0,6,3,12,0,3,12,12,3];
  const matrix=identity();matrix[12]=6378137;
  const {pixels}=wallGrid(styles,points,[0,0,0,1,1,1],[0,1,2,3,4,5],matrix,
    {settings:[settings,{windowSpacing:2,windowWidth:1.2}]});
  assert.equal(pixels[7],15);
  assert.equal(pixels[23],0);
  assert.ok(pixels[27]>0,'Old width multiplier is resolved');
  assert.equal(Math.abs(pixels[36]-pixels[40]),1);
  assert.equal(Math.abs(pixels[48]-pixels[52]),6);
});
