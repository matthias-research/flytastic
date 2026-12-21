import test from 'node:test';
import assert from 'node:assert/strict';
import {treeMesh} from '../public/tree-geometry.js';
import {treeDistance,treeVariant,createTreeDetail,sourceColor} from '../public/tree-detail.js';
import {treeTransforms} from '../public/near-detail-models.js';
import {identity,treeDetailRadius} from '../public/near-detail-policy.js';

test('tree geometry fits the source envelope and stays within the draw budgets',()=>{
  for(let variant=0;variant<4;variant++)for(const close of [false,true]){
    const {vertices,indices}=treeMesh(variant,close);
    assert.ok(vertices.every(Number.isFinite));
    assert.ok(indices.every(i=>i<vertices.length/10));
    assert.equal(indices.length/3,close?(variant<2?1420:1948):(variant<2?212:222));
    let radius=0,top=0,bottom=0;
    for(let i=0;i<vertices.length;i+=10){
      radius=Math.max(radius,Math.hypot(vertices[i],vertices[i+1]));
      top=Math.max(top,vertices[i+2]);bottom=Math.min(bottom,vertices[i+2]);
    }
    assert.ok(Math.abs(radius-.2)<1e-6&&Math.abs(top-.976)<1e-6&&Math.abs(bottom+.1)<1e-5);
  }
  assert.deepEqual(treeMesh(2,true),treeMesh(2,true));
  assert.equal(new Set(Array.from({length:30},(_,i)=>treeVariant(i,4,5))).size,4);
});

test('source instance frames preserve scale, orientation, RTC offset and batch order',()=>{
  const json=new TextEncoder().encode(JSON.stringify({INSTANCES_LENGTH:2,RTC_CENTER:[10,0,0],
    POSITION:{byteOffset:0},SCALE:{byteOffset:24},NORMAL_RIGHT:{byteOffset:32},NORMAL_UP:{byteOffset:56},
    BATCH_ID:{byteOffset:80,componentType:'UNSIGNED_BYTE'}}));
  const length=Math.ceil(json.length/8)*8,buffer=new ArrayBuffer(32+length+82),view=new DataView(buffer);
  new Uint8Array(buffer).set(new TextEncoder().encode('i3dm'));
  [1,buffer.byteLength,length,82].forEach((v,i)=>view.setUint32(4+i*4,v,true));
  new Uint8Array(buffer,32,length).set(json);
  new Float32Array(buffer,32+length,20).set([1,2,3,4,5,6,15,12,1,0,0,1,0,0,0,1,0,0,1,0]);
  new Uint8Array(buffer,32+length+80).set([1,0]);
  const frame=identity();frame[12]=4000000;
  const [values]=treeTransforms(buffer,frame);
  assert.deepEqual([...values],[4000014,5,6,12,1,0,0,0,1,0,4000011,2,3,15,1,0,0,0,1,0]);
  assert.equal(treeDistance(values,0,{x:4000014,y:5,z:16}),0);
  assert.equal(treeDistance(values,0,{x:4000014,y:9,z:21}),5);
});

function setup(distances,mode='parallel',frameMs=500){
  const eye={x:0,y:0,z:5},viewer={camera:{positionWC:eye}};
  const C={Cartesian3:{clone:p=>({...p}),distance:(p,q)=>Math.hypot(p.x-q.x,p.y-q.y,p.z-q.z)},Color:{fromBytes:(...rgb)=>rgb}};
  const features=distances.map(()=>({show:true,color:[75,100,62]}));
  const e={parts:[{getFeature:i=>features[i]}],ready:true,gpuReady:true,trees:[new Float64Array(distances.flatMap(d=>[d,0,0,10,1,0,0,0,1,0]))],
    treeColors:[features.flatMap(f=>f.color)]};
  const entries=new Map([[{boundingSphere:{center:{x:0,y:0,z:0},radius:150}},e]]);
  const draws=[];
  let frame=0;
  const draw={ready:false,begin(){draws.length=0;return this.ready;},add(t,close,lo,hi){draws.push([t.id,close,lo,hi]);},dispose(){this.disposed=true;}};
  const layer=createTreeDetail(C,viewer,{status:{mode}},{makeDraw:()=>draw});
  function step(walking=true,enabled=true,radius=100,sceneryRadius=800){
    e.visibleFrame=frame++;
    layer.begin(entries,frame,frame*frameMs,walking,enabled,radius,sceneryRadius);layer.visible(e);
  }
  step();draw.ready=true;
  return {eye,camera:viewer.camera,features,draws,step,layer,draw};
}

test('level 2 reaches the trunk, then blends into intermediate trees before the source returns',()=>{
  const {draws,step}=setup([0,5,30,75,87.5,100,500,760,800,801]);
  step();
  assert.deepEqual(draws,[[0,true,0,16],[1,true,0,16],[2,true,0,16],[3,true,0,16],
    [4,true,0,8],[4,false,8,16],[5,false,0,16],[6,false,0,16],[7,false,0,8]]);
});

test('tree range follows the slider immediately without changing the close level',()=>{
  assert.deepEqual([null,'bad',20,244,256,1000,1100].map(treeDetailRadius),[100,100,100,240,260,1000,1000]);
  const {draws,step}=setup([10,150,970,1001,1425,1501],'parallel',16);
  step(false,true,1000,0);
  assert.deepEqual(draws,[[0,true,0,16],[1,true,0,16],[2,true,0,8],[2,false,8,16],[3,false,0,16],[4,false,0,8]]);
  step(false,true,100,0);
  assert.deepEqual(draws,[[0,true,0,16],[1,false,0,16],[2,false,0,16],[3,false,0,16],[4,false,0,8]]);
});

test('no suppression before upload, complementary transitions and full restoration when leaving',()=>{
  const {eye,features,draws,step,layer,draw}=setup([5,87.5,160,760,801]);
  assert.ok(features.every(f=>f.show));
  step();
  assert.deepEqual(draws,[[0,true,0,16],[1,true,0,8],[1,false,8,16],[2,false,0,16],[3,false,0,8]]);
  assert.deepEqual(features.map(f=>f.show),[false,false,false,true,true]);
  assert.deepEqual(features[3].color,sourceColor([75,100,62],0,8));
  assert.equal(features[3].color[2],247);
  eye.x=2000;step();
  assert.equal(draws.length,0);
  assert.ok(features.every(f=>f.show&&f.color.join()==='75,100,62'));
  layer.dispose();assert.equal(draw.disposed,true);
});

test('dense tiles give priority to nearby trees and obey separate walking and flight limits',()=>{
  const {layer,features,step}=setup(Array.from({length:200},(_,i)=>20-i/10));
  step();
  assert.deepEqual(layer.status,{close:160,medium:40});
  assert.equal(features[0].show,false);assert.equal(features.at(-1).show,false);
  step(false);
  assert.deepEqual(layer.status,{close:64,medium:128});
  assert.equal(features[0].show,true);assert.equal(features.at(-1).show,false);
  step(false,false);assert.ok(features.every(f=>f.show));
});

test('full near bands and offscreen trees cannot exhaust the slider range',()=>{
  const distances=[...Array(300).fill(-15),...Array(300).fill(45),180,295,960];
  for(const [walking,sceneryRadius,limit] of [[true,1500,160],[false,0,256],[false,1500,64]]){
    const {camera,features,step,layer}=setup(distances,'parallel',16);
    camera.directionWC={x:1,y:0,z:0};
    camera.frustum={computeCullingVolume:(_,dir)=>({planes:[{...dir,w:0}]})};
    step(walking,true,100,sceneryRadius);
    assert.equal(layer.status.close,limit);
    assert.equal(layer.farthestMeters,45);
    assert.equal(layer.farthestIntermediateMeters,960);
    assert.ok(features.slice(0,300).every(f=>f.show));
    step(walking,true,300,sceneryRadius);
    assert.equal(layer.farthestMeters,295);
    step(walking,true,1000,sceneryRadius);
    assert.equal(layer.farthestMeters,960);
    assert.equal(features.at(-1).show,false);
    camera.directionWC.x=-1;
    step(walking,true,1000,sceneryRadius);
    assert.equal(layer.farthestMeters,15);
    assert.ok(features.slice(300).every(f=>f.show));
  }
});

test('Fly keeps the source trees on slow frames or without parallel compilation, Walk still works',()=>{
  for(const mode of ['native','parallel']){
    const {features,step}=setup([10],mode);
    step(false);
    assert.equal(features[0].show,mode==='native');
    step(false);step(false);assert.equal(features[0].show,true);
    step(true);assert.equal(features[0].show,false);
  }
});
