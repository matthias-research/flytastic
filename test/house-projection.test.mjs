import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareHouse,frameCorners,homography,project} from '../public/house-geometry.js';
import {projectHouse,faceWorldPoint,projectedEdits,projectedFaceFrame,visibilityBuffer,facingFaces,PHOTO_FRAME,visibleProjectedEdges} from '../public/house-projection.js';

const sheet=(x0,x1,z)=>[{points:[[x0,-1,z],[x1,-1,z],[x1,1,z]]},{points:[[x0,-1,z],[x1,1,z],[x0,1,z]]}];
const camera={position:[0,0,5],direction:[0,0,-1],up:[0,1,0]};
const projectFor=house=>projectHouse(house,{...camera,position:camera.position.map((v,i)=>v-house.origin[i])});

test('one photo transform maps multiple planar faces consistently with the camera projection',()=>{
  const house=prepareHouse([...sheet(-1,0,1),...sheet(-1,1,0)],256),projection=projectFor(house);
  const handles=[[20,30],[580,50],[540,470],[40,450]],edits=projectedEdits(house,projection,handles,'photo',256),h=homography(PHOTO_FRAME,handles);
  assert.equal(Object.keys(edits).length,2);
  for(const face of house.faces) {
    const p=[face.width*.7,face.height*.4];
    const expected=project(h,projection.point(faceWorldPoint(house,face,p))),actual=edits[face.id].mapPoint(p);
    expected.forEach((v,i)=>assert.ok(Math.abs(v-actual[i])<1e-7));
  }
});

test('valid shared handles save a sloped face even when its enclosing rectangle crosses a perspective horizon',()=>{
  const house=prepareHouse([{points:[[-4.48,-2.06,3.30],[2.60,-2.89,2.04],[2.56,-.83,1.32]]}],256),projection=projectFor(house);
  const handles=[[0,0],[1000,0],[600,800],[400,800]],h=homography(PHOTO_FRAME,handles),face=house.faces[0];
  const enclosing=frameCorners(face).map(p=>project(h,projection.point(faceWorldPoint(house,face,p))));
  assert.throws(()=>homography(frameCorners(face),enclosing),/crossing/,'Reproduces the former false save rejection');
  const edits=projectedEdits(house,projection,handles,'photo',256);
  assert.ok(edits[face.id]);
  for(const p of face.points[0])assert.ok(edits[face.id].mapPoint(p).every(Number.isFinite));
  assert.throws(()=>projectedEdits(house,projection,[[0,0],[100,100],[100,0],[0,100]],'photo',256),/crossing/,'Genuinely crossed user handles remain invalid');
});

test('partly hidden faces retain eligibility but only their unoccluded pixels are visible',()=>{
  const house=prepareHouse([...sheet(-1,0,1),...sheet(-1,1,0)],256),projection=projectFor(house),visible=visibilityBuffer(projection,512);
  const local=p=>p.map((v,i)=>v-house.origin[i]);
  assert.equal(visible(local([-.5,0,0])),false,'rear wall behind front wall');
  assert.equal(visible(local([.5,0,0])),true,'exposed part of rear wall');
  assert.equal(visible(local([-.5,0,1])),true,'front wall');
  assert.equal(facingFaces(house,projection).length,2);
});

test('backfaces, grazing faces and camera positions inside the house are excluded',()=>{
  const house=prepareHouse([...sheet(-1,1,0),...sheet(-1,1,1).map(t=>({points:[...t.points].reverse()}))],256),projection=projectFor(house);
  assert.equal(facingFaces(house,projection).length,1);
  assert.equal(facingFaces(house,{...projection,camera:{direction:[1,0,0]}}).length,0);
  assert.equal(projectHouse(house,{...camera,position:[0,0,.5]}),undefined);
});

test('alignment edges omit coplanar triangle diagonals and clip partially hidden boundaries',()=>{
  const simple=prepareHouse(sheet(-1,1,0),256),simpleProjection=projectFor(simple);
  assert.equal(visibleProjectedEdges(simple,simpleProjection).length,4,'Only the four wall boundaries, without its triangle diagonal');
  const house=prepareHouse([...sheet(-1,0,1),...sheet(-1,1,0)],256),projection=projectFor(house),edges=visibleProjectedEdges(house,projection);
  const depth=5,back=edges.filter(e=>e.every(p=>Math.abs(p[2]-depth)<1e-6));
  assert.ok(back.length>0,'Exposed rear wall boundaries remain visible');
  assert.ok(back.every(edge=>edge.every(p=>p[0]>=.49)),'Hidden left portion of the rear wall boundary is clipped');
  const corner=projection.point([0,0,1].map((v,i)=>v-house.origin[i]));
  assert.ok(edges.some(edge=>edge.every(p=>Math.abs(p[0]-corner[0])<.01&&Math.abs(p[2]-4)<1e-6)),'Interior corner in front of the rear wall remains visible');
  assert.equal(visibleProjectedEdges(house,projection),edges,'Handle adjustments reuse the visibility calculation');
});

test('selected-face mapping frames and edits affect only the chosen visible face',()=>{
  const house=prepareHouse([...sheet(-1,0,1),...sheet(-1,1,0)],256),projection=projectFor(house),face=house.faces[1];
  const frame=projectedFaceFrame(house,face,projection),handles=[[10,20],[590,35],[550,470],[30,460]],h=homography(PHOTO_FRAME,handles);
  const edits=projectedEdits(house,projection,handles,'photo',256,face.id);
  assert.deepEqual(Object.keys(edits),[face.id]);
  const point=[face.width*.7,face.height*.4],q=projection.point(faceWorldPoint(house,face,point));
  const expected=project(h,[(q[0]-frame[0][0])/(frame[1][0]-frame[0][0]),(q[1]-frame[0][1])/(frame[3][1]-frame[0][1])]);
  expected.forEach((v,i)=>assert.ok(Math.abs(v-edits[face.id].mapPoint(point)[i])<1e-7));
  assert.equal(edits[face.id].visible([face.width*.25,face.height*.5]),false,'Occluded portions keep their cached pixels');
  assert.equal(edits[face.id].visible([face.width*.75,face.height*.5]),true);
  const selectedEdges=visibleProjectedEdges(house,projection,512,face.id);
  assert.ok(selectedEdges.length);assert.ok(selectedEdges.every(e=>e.every(p=>Math.abs(p[2]-5)<1e-6)));
  const all=visibleProjectedEdges(house,projection);assert.ok(all.length>selectedEdges.length);
  assert.equal(visibleProjectedEdges(house,projection,512,face.id),selectedEdges,'Selected and full outlines share the cached visibility buffer');
});
