import test from 'node:test';
import assert from 'node:assert/strict';
import {labelAltitude} from '../public/label-terrain.js';
import {createLabelSelection} from '../public/geographic-labels.js';
import {streamHierarchy} from '../public/view-detail.js';

test('terrain worker anchors labels above ground and rejects occluded summits',()=>{
  const floor={bounds:[-1,-1,1,1],sphere:[0,0,100,200],
    points:[-100,-100,100,100,-100,100,0,100,100],indices:[0,1,2]};
  const ridge={bounds:[2,2,3,3],sphere:[-500,0,200,300],
    points:[-500,-100,0,-500,0,400,-500,100,0],indices:[0,1,2]};
  const eye=[-1000,0,300],site={base:[0,0,0],up:[0,0,1],lon:0,lat:0};
  assert.equal(labelAltitude([],eye,site),undefined);
  assert.equal(labelAltitude([floor],eye,site),.145);
  assert.equal(labelAltitude([floor],eye,{...site,elevation:180}),.225);
  assert.equal(labelAltitude([floor,ridge],eye,site),undefined);
  assert.equal(labelAltitude([floor,ridge],eye,{...site,elevation:650}),.695);
});

test('label selection keeps drawing completed results while waiting, then swaps atomically',()=>{
  const peaks=[{east:1,north:0,name:'A',group:'peaks',elevation:500}];
  let height=.6;
  const renderer={
    *labelAltitudes(){yield 'waiting';return [height];},
    projectLabel:()=>({x:40,y:35}),
  };
  const selection=createLabelSelection(renderer,{peaks},{peaks:true},()=>0);
  const frame=t=>selection.frame({eye:[0,1,0]},t,100,100);
  assert.deepEqual(frame(0),[]);
  const first=frame(16);assert.equal(first[0].altitude,.6);
  height=.7;assert.equal(frame(260),first);
  assert.equal(frame(276)[0].altitude,.7);
});

test('incremental fallback yields between height and occlusion work',()=>{
  let time=0,checks=0;
  const renderer={
    labelGround(){time+=2;checks++;return .5;},
    labelVisible(){time+=2;checks++;return true;},
    projectLabel:()=>({x:40,y:35}),
  };
  const villages=[{east:1,north:1,group:'villages',name:'A'}];
  const selection=createLabelSelection(renderer,{villages},{villages:true},()=>time);
  const frame=()=>selection.frame({eye:[0,1,0]},time,100,100);
  assert.deepEqual(frame(),[]);assert.equal(checks,1);
  assert.equal(frame()[0].text,'A');assert.equal(checks,2);
});

test('scenery traversal expands just visible branches and resumes on the next frame',()=>{
  let time=0,inside=false;
  class Cesium3DTile{
    children=[];
    visibility(){return 1;}
  }
  const tileset={root:new Cesium3DTile(),loadTileset(resource,json,parent){
    time+=2;
    const tile=new Cesium3DTile();
    parent.children.push(tile);
    assert.equal(json.root.children,undefined);
    return tile;
  }};
  const beginFrame=streamHierarchy({Cesium3DTile,CullingVolume:{MASK_OUTSIDE:-1}},tileset,()=>inside,()=>time);
  const root=tileset.loadTileset({}, {root:{children:[{children:[{}]},{}]}},tileset.root);
  assert.equal(root.visibility(),-1);assert.equal(root.children.length,0);
  inside=true;root.visibility();assert.equal(root.children.length,2);
  const child=root.children[0];child.visibility();assert.equal(child.children.length,0);
  beginFrame();child.visibility();assert.equal(child.children.length,1);
  beginFrame();root.visibility();assert.equal(root.children.length,2);
});
