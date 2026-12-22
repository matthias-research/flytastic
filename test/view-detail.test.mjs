import test from 'node:test';
import assert from 'node:assert/strict';
import {createViewDetail} from '../public/view-detail.js';

test('native scenery withholds draws until every sampled color is installed, including after sampling failures',async t=>{
  const roots=[],jobs=[];
  class Event {
    listeners=[];
    addEventListener(fn){this.listeners.push(fn);return ()=>this.listeners=this.listeners.filter(f=>f!==fn);}
    raise(tile){for(const fn of this.listeners)fn(tile);}
  }
  class Shader {
    constructor(options){this.options=options;}
    setUniform(){} isDestroyed(){return false;} destroy(){}
  }
  class Worker {
    constructor(){jobs.push(this);this.messages=[];}
    postMessage(message){this.messages.push(message);} terminate(){}
  }
  const originalWorker=globalThis.Worker;globalThis.Worker=Worker;
  t.after(()=>{if(originalWorker===undefined)delete globalThis.Worker;else globalThis.Worker=originalWorker;});
  t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>[]}));
  const C={VERSION:'1.146.0',CustomShader:Shader,LightingModel:{UNLIT:0},UniformType:{},VaryingType:{VEC3:0},
    TextureUniform:class {},TextureMinificationFilter:{},TextureMagnificationFilter:{},
    Cartesian2:class {},Cartesian3:class {static distance(a,b){return b.distance||0;}},Cartesian4:class {},
    Color:{fromCssColorString:()=>({red:1,green:1,blue:1}),fromBytes:(...rgb)=>rgb},
    Matrix4:class {static toArray(){return [];}static inverseTransformation(){return {};}static fromTranslation(){return {};}static multiply(){return {};}},ImageBasedLighting:class {isDestroyed(){return false;}destroy(){}},
    Cesium3DTile:class {visibility(){return 1;}},CullingVolume:{MASK_OUTSIDE:-1},
    Cesium3DTileColorBlendMode:{HIGHLIGHT:0},ShadowMode:{DISABLED:0},
    Cesium3DTileset:{async fromUrl(){
      const root={root:{children:[],boundingSphere:{center:{distance:2000},radius:1}},tileLoad:new Event(),tileVisible:new Event(),tileUnload:new Event(),tileFailed:new Event(),asset:{},isDestroyed:()=>false,
        loadTileset(resource,json,parent){
          const tile={...json.root,children:[]};
          parent.children.push(tile);
          return tile;
        }};
      roots.push(root);return root;
    }},
  };
  const viewer={canvas:{getContext:()=>({getExtension:()=>null})},camera:{positionCartographic:{height:500},positionWC:{}},scene:{primitives:{add(){},remove(){}}}};
  const layer=createViewDetail(C,viewer);t.after(()=>layer.dispose());
  await Promise.resolve();
  assert.equal(roots[0].root.children.length,1,'Supplemental coverage belongs to the house tileset');
  assert.equal(roots[0].root.children[0].children.length,0,'Distant houses stay lazy');
  assert.equal(roots[1].root.children.length,0);
  function addTile(root,count){
    const features=Array.from({length:count},()=>({color:'source color'}));
    const model={update(frame){frame.commandList.push({draw:true});}};
    const tile={content:{url:'https://3d.geo.admin.ch/test',featuresLength:count,getFeature:i=>features[i],_model:model},_header:{boundingVolume:{}},boundingSphere:{center:{},radius:1}};
    root.tileLoad.raise(tile);root.tileVisible.raise(tile);return {tile,features,model};
  }
  const first=addTile(roots[0],65),workerFrame=()=>{for(const root of roots)for(const tile of tiles.get(root)||[])root.tileVisible.raise(tile);layer.frame();};
  const tiles=new Map([[roots[0],[first.tile]]]);
  const draw=model=>{const frame={commandList:[]};model.update(frame);return frame.commandList.length;};
  workerFrame();assert.equal(draw(first.model),0,'A compiled model must not draw its source colors');assert.equal(layer.ready,false);
  const worker=jobs[0],job=worker.messages.find(m=>m.type==='prepare');
  worker.onmessage({data:{type:'prepared',id:job.id,colors:[Array(65*3).fill(80)]}});
  workerFrame();assert.equal(draw(first.model),0,'Partial color uploads must remain hidden');
  workerFrame();assert.equal(draw(first.model),1);assert.deepEqual(first.features[64].color,[80,80,80]);assert.equal(layer.ready,true);
  layer.setRadius(800);workerFrame();assert.equal(layer.status.mode,'flight');assert.equal(layer.status.radius,800);assert.equal(draw(first.model),1);
  assert.equal(roots[0].root.visibility(),C.CullingVolume.MASK_OUTSIDE);
  first.tile.boundingSphere.center.distance=2000;workerFrame();assert.equal(draw(first.model),0,'Cached distant tiles must stop drawing during flight');assert.equal(layer.status.houses,0);
  layer.setRadius(3000);workerFrame();assert.equal(draw(first.model),1,'Increasing the radius reuses already sampled tiles');assert.equal(roots[0].root.visibility(),1);
  layer.setRadius(0);workerFrame();assert.equal(draw(first.model),1);assert.equal(layer.status.radius,null);assert.equal(roots[0].root.visibility(),1);
  const failed=addTile(roots[1],1);tiles.set(roots[1],[failed.tile]);workerFrame();
  const failedJob=worker.messages.filter(m=>m.type==='prepare').at(-1);
  worker.onmessage({data:{type:'prepared',id:failedJob.id,error:'Imagery temporarily unavailable'}});
  workerFrame();assert.equal(draw(failed.model),0,'Sampling failure must never reveal the fallback palette');
  assert.equal(layer.status.failures,1);assert.equal(layer.status.trees,0);assert.equal(layer.status.pendingColorTiles,1);
});
