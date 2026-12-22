import test from 'node:test';
import assert from 'node:assert/strict';
import {facadeStyle,wallGrid,customWallGrid} from '../public/building-appearance.js';
import {faceColorPixels} from '../public/house-colors.js';
import {faceColorKey,prepareHouse} from '../public/house-geometry.js';
import {createDetailShaderWarmup} from '../public/near-detail-shaders.js';

const uuid='a5dbf073-1854-4841-a122-849e744be33c',style=facadeStyle(uuid,1);
const frame=[0,1,0,0,0,0,1,0,1,0,0,0,6378137,0,0,1]; // local ENU at lon/lat 0
const wall=[[0,0,0],[12,0,0],[12,0,9],[0,0,0],[12,0,9],[0,0,9]];
function grid(points){
  return wallGrid([style],points.flat(),points.map(()=>0),points.map((_,i)=>i),frame);
}
function cell(map,index){
  const [r,g,b,a]=map.pixels.slice(4*(index+1),4*(index+2));
  return [r+g/256,b+a/256-128];
}

test('the facade palette is stable across source IDs, tiles and reloads',()=>{
  assert.deepEqual(style,facadeStyle('ID_{'+uuid.toUpperCase()+'}',90));
  assert.deepEqual(facadeStyle(null,140259),facadeStyle(undefined,'140259'));
  const colors=new Set(Array.from({length:100},(_,i)=>facadeStyle(null,'tile:'+i).slice(0,3).join()));
  assert.ok(colors.size>=20);
});

test('window rows and columns span a whole wall, including split vertices and a gable',()=>{
  const points=[...wall,[0,0,9],[12,0,9],[6,0,12]],map=grid(points);
  assert.deepEqual([...map.pixels.slice(0,4)],style);
  assert.deepEqual(cell(map,0),[0,3]);
  assert.deepEqual(cell(map,0),cell(map,3));
  assert.deepEqual(cell(map,2),cell(map,4));
  assert.deepEqual(cell(map,5),cell(map,6));
  assert.equal(cell(map,2)[1],0);
  assert.ok([4,5].includes(cell(map,2)[0]));
  assert.equal(cell(map,8)[1],-1,'no extra row above the eave');
  const offset=grid(points.map(([x,y,z])=>[x+130,y+.006*x+24,z+34]));
  assert.deepEqual(cell(offset,0),cell(offset,3));
  assert.deepEqual(cell(offset,2),cell(offset,4));
  assert.equal(cell(offset,2)[0],cell(map,2)[0]);
});

test('short and narrow walls, horizontal surfaces and disconnected strips do not get spurious panes',()=>{
  for(const points of [wall.map(([x,y,z])=>[x*.16,y,z]),wall.map(([x,y,z])=>[x,y,z*.23]),wall.map(([x,y,z])=>[x,z,y])]){
    const map=grid([...points,...points.map(([x,y,z])=>[x+20,y,z])]);
    assert.ok(map.pixels.slice(4).every(x=>x===0));
  }
});

test('custom scenery keeps sampled roofs and explicit paint, including paint matching a default color',()=>{
  const enu=([x,y,z])=>[6378137+z,x,y];
  const model=prepareHouse([
    {points:wall.slice(0,3).map(enu),roofColor:null},
    {points:wall.slice(3).map(enu),roofColor:null},
    {points:[[0,0,9],[12,0,9],[0,8,12]].map(enu),roofColor:[183,95,61]},
    {points:[[12,0,0],[12,8,0],[12,0,9]].map(enu),roofColor:null},
  ],undefined,{pack:false});
  const [first,roof,last]=model.faces;
  const key=f=>faceColorKey(model,f);
  const colors={[key(last)]:'#a6a194'};
  const pixels=faceColorPixels(model,colors);
  assert.equal(pixels[3],0,'only the unpainted wall gets a generated base');
  assert.deepEqual([...pixels.slice(4,12)],[183,95,61,255,166,161,148,255]);
  const custom=customWallGrid(model,style);
  assert.deepEqual(custom.pixels.slice(0,28),grid(wall).pixels);
  assert.deepEqual(cell(custom,6),[0,-128]);
  const changed=faceColorPixels(model,{...colors,[key(first)]:'#123456',[key(roof)]:'#789abc'});
  assert.deepEqual([...changed.slice(0,8)],[18,52,86,255,120,154,188,255]);
  assert.deepEqual(colors,{[key(last)]:'#a6a194'});
});

test('each resident part gets its own window data even when the geometry arrives first',()=>{
  let uploads=0,releases=0;
  const C={VERSION:'1.146.0',Texture:class{
    constructor(options){uploads++;this.bytes=options.source.arrayBufferView;}
    destroy(){releases++;}
  },Sampler:class{},TextureMinificationFilter:{NEAREST:1},TextureMagnificationFilter:{NEAREST:1}};
  const warmup=createDetailShaderWarmup(C,{canvas:{getContext:()=>({getExtension:()=>null})},scene:{context:{defaultTexture:'empty'}}});
  const entry={tile:{kind:'houses'},gpuPending:new Set()},unrelated={uniformMap:{}};
  const frame={commandList:[unrelated]},models=[0,1].map(()=>({update:f=>f.commandList.push({uniformMap:{}})}));
  const detach=models.map((m,i)=>warmup.attach(m,entry,i));
  models.forEach(m=>m.update(frame));
  assert.equal(frame.commandList[1].uniformMap.u_facadeMap(),'empty');
  const a=grid(wall),b=grid(wall);
  entry.facades=[a,b];
  for(let i=0;i<2;i++)models.forEach(m=>m.update(frame));
  assert.equal(frame.commandList[1].uniformMap.u_facadeMap().bytes,a.pixels);
  assert.equal(frame.commandList[2].uniformMap.u_facadeMap().bytes,b.pixels);
  assert.deepEqual(unrelated.uniformMap,{});
  detach.forEach(f=>f());warmup.dispose();
  assert.equal(uploads,2);assert.equal(releases,2);
});
