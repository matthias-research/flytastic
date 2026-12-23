import test from 'node:test';
import assert from 'node:assert/strict';
import {facadeStyle,wallGrid,customWallGrid,FEATURE_TEXELS} from '../public/building-appearance.js';
import {prepareHouse,houseGlb} from '../public/house-model.js';
import {createDetailShaderWarmup} from '../public/near-detail-shaders.js';
import {buildingSamples} from '../public/near-detail-models.js';
import {identity} from '../public/near-detail-policy.js';
import {houseTile} from '../scripts/fixtures/house-tile.mjs';

const uuid='a5dbf073-1854-4841-a122-849e744be33c',style=facadeStyle(uuid,1);
const frame=[0,1,0,0,0,0,1,0,1,0,0,0,6378137,0,0,1]; // local ENU at lon/lat 0
const wall=[[0,0,0],[12,0,0],[12,0,9],[0,0,0],[12,0,9],[0,0,9]];
function grid(points){
  return wallGrid([style],points.flat(),points.map(()=>0),points.map((_,i)=>i),frame);
}
function cell(map,index){
  const [r,g,b,a]=map.pixels.slice(4*(index+FEATURE_TEXELS),4*(index+FEATURE_TEXELS+1));
  return [r+g/256,b+a/256-128];
}

test('the facade palette is stable across source IDs, tiles and reloads',()=>{
  assert.deepEqual(style,facadeStyle('ID_{'+uuid.toUpperCase()+'}',90));
  assert.deepEqual(facadeStyle(null,140259),facadeStyle(undefined,'140259'));
  const colors=new Set(Array.from({length:100},(_,i)=>facadeStyle(null,'tile:'+i).slice(0,3).join()));
  assert.ok(colors.size>=20);
  for(let i=0;i<24;i++)assert.ok(facadeStyle(i.toString(16).padStart(6,'0')+uuid.slice(6))[0]>=128,'Palette reserves the church flag');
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

test('church windows span one row up to the eave in scenery and edited houses, with no windows on towers',async()=>{
  // At the fixture origin, ECEF X is up. The eave is four regular floors high.
  const points=[0,6,0, 12,0,0, 12,12,0];
  for(const objectType of [undefined,'Gebaeude Einzelhaus','Sakrales Gebaeude','Sakrales Gebäude','Kapelle','Sakraler Turm']){
    const buffer=houseTile({uuid,objectType,points,color:[.8,.8,.2,1]});
    const facades={parts:[]};
    await buildingSamples(buffer,identity(),null,'Z',undefined,undefined,facades);
    const map=facades.parts[0];
    const triangles=await buildingSamples(buffer,identity(),null,'Z',{part:0,feature:0,roofs:{}});
    const model=prepareHouse(triangles);
    assert.deepEqual(customWallGrid(model,style).pixels,map.pixels,objectType);
    if(objectType==='Sakraler Turm'){
      assert.ok(map.pixels.slice(4).every(x=>x===0));
    }else if(!objectType||objectType==='Gebaeude Einzelhaus'){
      assert.equal(cell(map,0)[1],4);
      assert.equal(cell(map,1)[1],0);
    }else{
      assert.equal(cell(map,0)[1],1,'One row reaches the base');
      assert.equal(cell(map,1)[1],0,'The row starts at the eave');
      assert.equal(Math.abs(cell(map,1)[0]-cell(map,2)[0]),cell(grid(wall),2)[0],'Usual horizontal spacing');
      assert.equal(map.pixels[0]+128,style[0],'Shader can restore the original plaster red');
      const single=customWallGrid(model,style,{windowSpacing:0});
      assert.equal(Math.abs(cell(single,1)[0]-cell(single,2)[0]),1);
      assert.equal(cell(single,2)[1],0,'Editing spacing keeps church height');
    }
  }
});

test('church walls share the lowest eave, excluding gables and raised tower sections',()=>{
  const points=[...wall,...wall.map(([x,y,z])=>[x,y+2,z+9]),...wall.map(([x,y,z])=>[x,y+4,z*3]),[0,0,9],[12,0,9],[6,0,12]];
  const map=wallGrid([style],points.flat(),points.map(()=>0),points.map((_,i)=>i),frame,{churches:['church']});
  assert.equal(cell(map,0)[1],1);
  assert.equal(cell(map,2)[1],0);
  assert.ok(map.pixels.slice(4*(FEATURE_TEXELS+6),4*(FEATURE_TEXELS+12)).every(x=>x===0),'Raised sections start no new row');
  assert.equal(cell(map,12)[1],1);
  assert.equal(cell(map,14)[1],-2,'The tall wall uses the same eave as its lower neighbor');
  assert.ok(cell(map,20)[1]<0,'The gable peak stays above the row');
});

test('changing church spacing does not lower the whole row to the height of narrow trim',()=>{
  const points=[...wall,...wall.map(([x,y,z])=>[x/10,y+2,z/2])];
  const create=windowSpacing=>wallGrid([style],points.flat(),points.map(()=>0),points.map((_,i)=>i),frame,{churches:['church'],windowSpacing});
  const automatic=create(),edited=create(4);
  for(let i=0;i<wall.length;i++)assert.equal(cell(edited,i)[1],cell(automatic,i)[1]);
  assert.equal(cell(edited,2)[0],3);
});

test('short and narrow walls, horizontal surfaces and disconnected strips do not get spurious panes',()=>{
  for(const points of [wall.map(([x,y,z])=>[x*.16,y,z]),wall.map(([x,y,z])=>[x,y,z*.23]),wall.map(([x,y,z])=>[x,z,y])]){
    const map=grid([...points,...points.map(([x,y,z])=>[x+20,y,z])]);
    assert.ok(map.pixels.slice(4).every(x=>x===0));
  }
});

test('window spacing changes columns independently of floors and supports one cell across a wall',()=>{
  const create=(windowSpacing,windowWidthRatio=0.5,points=wall)=>wallGrid([style],points.flat(),points.map(()=>0),points.map((_,i)=>i),frame,{windowSpacing,windowWidthRatio});
  const dense=create(2),sparse=create(6),single=create(0);
  assert.equal(cell(dense,2)[0],6);assert.equal(cell(sparse,2)[0],2);assert.equal(cell(single,2)[0],1);
  for(let i=0;i<wall.length;i++){
    assert.equal(cell(dense,i)[1],cell(single,i)[1],'Spacing preserves floor placement');
    assert.equal(cell(sparse,i)[1],cell(single,i)[1]);
  }
  assert.deepEqual(create(6,0.1).pixels,create(6,1).pixels,'Opening width does not affect the window grid');
  const narrow=wall.map(([x,y,z])=>[x*0.1,y,z]);
  assert.equal(cell(create(0,1,narrow),2)[0],1,'Explicit spacing also works on narrow walls');
});

test('custom scenery stores sampled roofs and wall flags without images, UVs or face IDs',async()=>{
  const enu=([x,y,z])=>[6378137+z,x,y];
  const model=prepareHouse([
    {points:wall.slice(0,3).map(enu),roofColor:null},
    {points:wall.slice(3).map(enu),roofColor:null},
    {points:[[0,0,9],[12,0,9],[0,8,12]].map(enu),roofColor:[183,95,61]},
    {points:[[12,0,0],[12,8,0],[12,0,9]].map(enu),roofColor:null},
  ]);
  const data=await houseGlb(model).arrayBuffer(),view=new DataView(data);
  const length=view.getUint32(12,true);
  const gltf=JSON.parse(new TextDecoder().decode(new Uint8Array(data,20,length)));
  assert.deepEqual(gltf.meshes[0].primitives[0].attributes,{POSITION:0,NORMAL:1,_ROOF:2});
  assert.equal(gltf.images,undefined);
  const roofs=new Float32Array(data,28+length+gltf.bufferViews[2].byteOffset);
  assert.deepEqual(Array.from(roofs.slice(0,4)),[0,0,0,0]);
  assert.deepEqual(Array.from(roofs.slice(24,28),v=>Math.round(v*255)),[183,95,61,255]);
  const custom=customWallGrid(model,style);
  assert.deepEqual(custom.pixels.slice(0,4*(6+FEATURE_TEXELS)),grid(wall).pixels);
  assert.deepEqual(cell(custom,6),[0,-128]);

});

test('each resident part gets its own window data even when the geometry arrives first',()=>{
  let uploads=0,releases=0;
  const C={VERSION:'1.146.0',Texture:class{
    constructor(options){uploads++;this.bytes=options.source.arrayBufferView;}
    copyFrom({source,xOffset,yOffset}){
      assert.deepEqual([source.width,source.height,xOffset,yOffset],[1,1,1,0]);
      this.bytes.set(source.arrayBufferView,4);
    }
    destroy(){releases++;}
  },Sampler:class{},TextureMinificationFilter:{NEAREST:1},TextureMagnificationFilter:{NEAREST:1}};
  const warmup=createDetailShaderWarmup(C,{canvas:{getContext:()=>({getExtension:()=>null})},scene:{context:{defaultTexture:'empty'}}});
  const entry={tile:{kind:'houses'},gpuPending:new Set()},unrelated={uniformMap:{}};
  const frame={commandList:[unrelated]},models=[0,1].map(()=>({update:f=>f.commandList.push({uniformMap:{}})}));
  const detach=models.map((m,i)=>warmup.attach(m,entry,i));
  models.forEach(m=>m.update(frame));
  assert.equal(frame.commandList[1].uniformMap.u_facadeMap(),'empty');
  const a=grid(wall),b=grid(wall);
  a.editedFeatures=[[0,'edited']];
  const initial=a.pixels[7];
  entry.highlighted=new Set(['edited']);
  entry.facades=[a,b];
  for(let i=0;i<2;i++)models.forEach(m=>m.update(frame));
  assert.equal(frame.commandList[1].uniformMap.u_facadeMap().bytes,a.pixels);
  assert.equal(frame.commandList[2].uniformMap.u_facadeMap().bytes,b.pixels);
  assert.deepEqual(unrelated.uniformMap,{});
  assert.equal(a.pixels[7],initial|16);
  entry.highlighted=undefined;
  models.forEach(m=>m.update(frame));
  assert.equal(a.pixels[7],initial);
  entry.highlighted=new Set(['edited']);
  models.forEach(m=>m.update(frame));
  assert.equal(a.pixels[7],initial|16);
  assert.equal(b.pixels[7],initial);
  const changed=grid(wall);
  entry.facades=[changed];
  models.forEach(m=>m.update(frame));
  assert.equal(frame.commandList[1].uniformMap.u_facadeMap().bytes,changed.pixels);
  assert.equal(frame.commandList[2].uniformMap.u_facadeMap().bytes,b.pixels);
  assert.equal(releases,1);
  detach.forEach(f=>f());warmup.dispose();
  assert.equal(uploads,3);assert.equal(releases,3);
});
