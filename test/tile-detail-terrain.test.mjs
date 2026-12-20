import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from 'cesium';
import {createTileDetailTerrain} from '../public/tile-detail-terrain.js';
import {TILE_DETAIL,completeTileCoverage} from '../public/near-detail-policy.js';

function fixture() {
  const scheme=new C.GeographicTilingScheme(),camera=C.Cartographic.fromDegrees(8.541347,47.373,620),calls=[];
  const original=()=>true,tileProvider={canRefine:original},globe={_tileProvider:tileProvider,_tilesToRender:[]};
  const viewer={camera:{positionCartographic:camera},scene:{_frameState:{frameNumber:1},globe:{_surface:globe}}};
  const parent=scheme.positionToTileXY(camera,TILE_DETAIL.groupLevel);parent.level=TILE_DETAIL.groupLevel;
  const child={x:parent.x*2,y:parent.y*2,level:TILE_DETAIL.level};
  const ground={tilingScheme:scheme,hasVertexNormals:true,getTileDataAvailable:()=>true,loadTileDataAvailability(){},getLevelMaximumGeometricError:()=>1,
    requestTileGeometry(x,y,l){calls.push(['ground',x,y,l]);return Promise.resolve({isChildAvailable:()=>true,upsample:()=>Promise.resolve({})});}};
  const surface={requestTileGeometry(x,y,l){calls.push(['surface',x,y,l]);return Promise.resolve({});}};
  const controller=createTileDetailTerrain(C,viewer,ground,surface);
  controller.setActive(true);assert.equal(tileProvider.canRefine(parent),false);controller.frame();
  return {controller,viewer,tileProvider,globe,parent,child,calls,original};
}
test('coarse terrain stays raised until all source geometry is ready, then finest tiles use ground directly',async()=>{
  const f=fixture(),id=f.controller.regions[0].id;
  f.controller.setCoverage([{id,urls:['house-visible','trees-behind-camera'],error:''}]);
  f.controller.updateReady(url=>url==='house-visible');
  assert.equal(f.tileProvider.canRefine(f.parent),false,'Partial or view-only geometry cannot trigger the swap');
  assert.equal(f.controller.provider.requestTileGeometry(f.child.x,f.child.y,f.child.level),undefined);
  await f.controller.provider.requestTileGeometry(f.parent.x,f.parent.y,f.parent.level);
  assert.equal(f.calls.at(-1)[0],'surface');
  f.controller.updateReady(()=>true);assert.equal(f.tileProvider.canRefine(f.parent),true);
  const data=await f.controller.provider.requestTileGeometry(f.child.x,f.child.y,f.child.level);
  assert.equal(f.calls.at(-1)[0],'ground');assert.equal(data.isChildAvailable(),false,'No extra native levels stream');
  f.globe._tilesToRender=[{...f.child,data:{terrainData:data}}];f.viewer.scene._frameState.frameNumber++;
  assert.equal(f.controller.status.groundCells,1);
  f.controller.setActive(false);assert.equal(f.tileProvider.canRefine(f.parent),false,'Cached ground tiles cannot return without scenery');
  f.controller.dispose();assert.equal(f.tileProvider.canRefine,f.original);
});
test('ground provenance follows native upsampling and incomplete provisional cells stay clipped',async()=>{
  const f=fixture(),id=f.controller.regions[0].id;
  f.controller.setCoverage([{id,urls:[],error:''}]);f.controller.updateReady(()=>true);
  const data=await f.controller.provider.requestTileGeometry(f.child.x,f.child.y,f.child.level),upsampled=await data.upsample();
  const tile={x:f.child.x*2,y:f.child.y*2,level:f.child.level+1,data:{terrainData:upsampled}};
  f.globe._tilesToRender=[tile];f.viewer.scene._frameState.frameNumber++;assert.equal(f.controller.clips().rectangles.length,1);
  f.globe._tilesToRender.push({...tile,x:tile.x+1,data:{terrainData:{}}});f.viewer.scene._frameState.frameNumber++;
  assert.equal(f.controller.clips().rectangles.length,0,'Do not draw through a provisional raised sibling');f.controller.dispose();
});

test('view streaming bypasses the local terrain refinement gate and flight restores it',()=>{
  const f=fixture();
  f.controller.setViewMode(true);assert.equal(f.tileProvider.canRefine(f.parent),true);
  assert.equal(f.tileProvider.canRefine({...f.parent,x:0,y:0}),true,'Distant terrain is not held at the local coverage boundary');
  f.controller.setViewMode(false);assert.equal(f.tileProvider.canRefine(f.parent),false);
  f.controller.dispose();assert.equal(f.tileProvider.canRefine,f.original);
});
test('complete-cell discovery includes both layers across the whole rectangle, sharing overlapping source tiles',()=>{
  const source=(url,region)=>({url,boundingVolume:{region}});
  const result=completeTileCoverage([source('house-left',[0,0,1,1]),source('tree-right',[1,0,2,1]),source('shared',[.9,0,1.1,1]),source('unrelated',[5,5,6,6])],
    [{id:'left',bounds:[0,0,.95,1]},{id:'right',bounds:[1.05,0,2,1]}]);
  assert.deepEqual(result.groups[0].urls,['house-left','shared']);assert.deepEqual(result.groups[1].urls,['tree-right','shared']);
  assert.equal(result.tiles.length,3,'One source serves both terrain cells without another model');
});
