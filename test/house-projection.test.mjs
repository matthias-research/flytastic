import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareHouse,frameCorners,homography,project} from '../public/house-geometry.js';
import {projectHouse,faceWorldPoint,projectedEdits,projectedFaceFrame,projectedSelectionFrame,visibilityBuffer,facingFaces,PHOTO_FRAME,visibleProjectedEdges,reframeProjectionHandles} from '../public/house-projection.js';

const sheet=(x0,x1,z)=>[{points:[[x0,-1,z],[x1,-1,z],[x1,1,z]]},{points:[[x0,-1,z],[x1,1,z],[x0,1,z]]}];
const camera={position:[0,0,5],direction:[0,0,-1],up:[0,1,0]};
const projectFor=house=>projectHouse(house,{...camera,position:camera.position.map((v,i)=>v-house.origin[i])});

test('selection handles bound only the selected faces and grow to their union',()=>{
  const house=prepareHouse([...sheet(-1,0,1),...sheet(-1,1,0)],256),projection=projectFor(house),[front,back]=house.faces;
  const single=projectedSelectionFrame(house,[front.id],projection),both=projectedSelectionFrame(house,new Set([front.id,back.id]),projection);
  assert.deepEqual(single,projectedFaceFrame(house,front,projection));
  assert.ok(single[1][0]<both[1][0]);assert.deepEqual(both,PHOTO_FRAME);
  assert.equal(projectedSelectionFrame(house,[],projection),undefined);
  assert.equal(projectedSelectionFrame(house,['missing'],projection),undefined);
});

test('camera footprint changes preserve exact pixel size and existing perspective adjustments',()=>{
  const original=[[100,100],[900,100],[900,1100],[100,1100]],wide=reframeProjectionHandles(original,[800,1000],[1000,500]);
  assert.ok(Math.abs((wide[1][0]-wide[0][0])/(wide[3][1]-wide[0][1])-2)<1e-9,'A tall opening view becomes a wide outline when the house turns');
  const center=points=>project(homography(PHOTO_FRAME,points),[.5,.5]);
  assert.deepEqual(center(wide),center(original),'Camera orbit does not move the alignment center');
  assert.ok(Math.abs(wide[1][0]-wide[0][0]-1000)<1e-8);assert.ok(Math.abs(wide[3][1]-wide[0][1]-500)<1e-8);
  const zoomed=reframeProjectionHandles(original,[800,1000],[1600,2000]);
  assert.ok(Math.abs(zoomed[1][0]-zoomed[0][0]-1600)<1e-8);assert.ok(Math.abs(zoomed[3][1]-zoomed[0][1]-2000)<1e-8);
  const adjusted=[[120,50],[850,130],[700,1000],[180,900]],after=reframeProjectionHandles(adjusted,[800,1000],[1000,500]),back=reframeProjectionHandles(after,[1000,500],[800,1000]);
  back.forEach((p,i)=>p.forEach((v,k)=>assert.ok(Math.abs(v-adjusted[i][k])<1e-6,'Orbiting back recovers the exact user perspective')));
  const expected=project(homography(PHOTO_FRAME,adjusted),[.5+(1-.5)/.8,.5+(1-.5)*.5]);
  const actual=project(homography(PHOTO_FRAME,after),[1,1]);
  actual.forEach((v,k)=>assert.ok(Math.abs(v-expected[k])<1e-6));
});

test('multiple-face selection shares the full-mesh transform and filters ineligible faces',()=>{
  const house=prepareHouse([...sheet(-1,0,1),...sheet(-1,1,0),...sheet(2,3,0).map(t=>({points:[...t.points].reverse()}))],256),projection=projectFor(house);
  const eligible=facingFaces(house,projection).map(f=>f.id),handles=[[20,30],[580,50],[540,470],[40,450]];
  const all=projectedEdits(house,projection,handles,'photo',128),selected=projectedEdits(house,projection,handles,'photo',128,new Set(house.faces.map(f=>f.id)));
  assert.deepEqual(Object.keys(selected),eligible);
  for(const face of house.faces.filter(f=>eligible.includes(f.id)))for(const point of face.points.flat())assert.deepEqual(selected[face.id].mapPoint(point),all[face.id].mapPoint(point));
  const one=projectedEdits(house,projection,handles,'photo',128,[eligible[0]]);
  assert.deepEqual(Object.keys(one),[eligible[0]]);
  assert.deepEqual(one[eligible[0]].mapPoint([.1,.1]),all[eligible[0]].mapPoint([.1,.1]),'Selection changes never resize the shared frame');
  assert.deepEqual(projectedEdits(house,projection,handles,'photo',128,[]),{});
});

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
