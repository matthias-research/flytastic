import test from 'node:test';
import assert from 'node:assert/strict';
import {createHouseOverrides} from '../public/house-overrides.js';

test('legacy-only buildings keep their procedural scenery without requesting paint or photo data',async t=>{
  const tile={url:'https://3d.geo.admin.ch/legacy.b3dm',frame:[]},requests=[];
  const items=[{id:'photo',source:{tile,part:0,feature:0}},{id:'paint',appearance:false,source:{tile,part:0,feature:1}}];
  t.mock.method(globalThis,'fetch',async url=>{requests.push(url);return {ok:true,json:async()=>items};});
  const layer=createHouseOverrides({},{}),entry={tile,parts:[],customModels:[]};
  await layer.attach(entry);
  assert.deepEqual(requests,['/api/house-appearance']);
  assert.deepEqual(entry.customModels,[]);
  layer.dispose();
});

test('saved UUID appearance follows resident roof/wall features across tile revisions and swaps only after GPU readiness',async t=>{
  const uuid='a5dbf073-1854-4841-a122-849e744be33c',other='ff567245-2150-417d-9ff8-bc1f61e25c15';
  const source={tile:{url:'https://3d.geo.admin.ch/old.b3dm',frame:[]},part:0,feature:0,buildingId:uuid,members:[{part:0,feature:0},{part:1,feature:0}]};
  const appearance={wallColor:'#fedcba',roofColor:'#663322',windowWidthRatio:1,windowSpacing:0,shutters:true};
  const item={id:'appearance-id',source,appearance:true};let extraction,rendered,attached=false,removed=false,renderCount=0;
  const originalWorker=globalThis.Worker,originalLocation=globalThis.location;
  globalThis.location={href:'http://localhost/'};
  globalThis.Worker=class {
    postMessage(data){extraction=data;queueMicrotask(()=>this.onmessage({data:{type:'extracted',house:{origin:[6378137,0,0],glb:new Blob(['test'])}}}));}
    terminate(){}
  };
  t.after(()=>{if(originalWorker===undefined)delete globalThis.Worker;else globalThis.Worker=originalWorker;if(originalLocation===undefined)delete globalThis.location;else globalThis.location=originalLocation;});
  t.mock.method(globalThis,'fetch',async url=>({ok:true,json:async()=>url==='/api/house-appearance'?[{id:'legacy-id',source},item]:{...item,appearance},arrayBuffer:async()=>new ArrayBuffer(8)}));
  class Color {constructor(r=1,g=1,b=1,a=1){Object.assign(this,{r,g,b,a});}toBytes(){return [130,116,104,255];}}
  const feature=id=>({getProperty:key=>key==='UUID'?id:undefined,color:new Color()});
  const neighbor=feature(other),roof=feature(uuid),wall=feature('ID_{'+uuid.toUpperCase()+'}');
  const part=features=>({featuresLength:features.length,getFeature:i=>features[i]});
  const entry={tile:{url:'https://3d.geo.admin.ch/new.b3dm',frame:[1],upAxis:'Z'},blob:'blob:tile',parts:[part([neighbor,roof]),part([wall])],customModels:[],canDraw:()=>true};
  const model={imageBasedLighting:{},isDestroyed:()=>false};
  const C={Color,Cartesian3:class {},Matrix4:{fromTranslation:()=>({})},Axis:{X:0,Z:2},ShadowMode:{DISABLED:0},Model:{fromGltfAsync:async()=>model}};
  const viewer={scene:{primitives:{add(){},remove(){removed=true;}}}};
  const shader={isDestroyed:()=>false,destroy(){}};
  const layer=createHouseOverrides(C,viewer,record=>{renderCount++;rendered=record;return shader;},{attach(){attached=true;return ()=>{};}});
  await layer.attach(entry);
  assert.equal(attached,true);assert.deepEqual(rendered.appearance,appearance);
  assert.equal(renderCount,1,'Appearance supersedes legacy textures without duplicate geometry');
  assert.equal(extraction.tile.url,entry.tile.url);assert.deepEqual(extraction.members,[{part:0,feature:1},{part:1,feature:0}]);
  assert.deepEqual(Object.keys(extraction.modelOptions).sort(),['appearance','roofs','style']);
  assert.deepEqual(extraction.modelOptions.appearance,appearance,'Flight extraction receives the saved window spacing');
  assert.deepEqual(extraction.modelOptions.roofs,{'0:1':[130,116,104],'1:0':[130,116,104]});
  assert.equal(roof.color.a,1);assert.equal(wall.color.a,1);
  entry.customModels[0].onGpuReady();assert.equal(roof.color.a,0);assert.equal(wall.color.a,0);assert.equal(neighbor.color.a,1);
  layer.drop(entry);assert.equal(removed,true);assert.deepEqual(entry.customModels,[]);layer.dispose();
});
