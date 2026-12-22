import test from 'node:test';
import assert from 'node:assert/strict';
import {createFaceSelectionBrush,SELECTION_BRUSH_RADIUS} from '../public/house-selection.js';

const rectangle=(x0,y0,x1,y1,z)=>[[[x0,y0,z],[x1,y0,z],[x1,y1,z]],[[x0,y0,z],[x1,y1,z],[x0,y1,z]]];
function brushFor(surfaces){
  const triangles=[],faces=[];
  for(const [id,points] of surfaces){const members=points.map(t=>{triangles.push(t.map(([x,y,z])=>[x/200,y/200,z]));return triangles.length-1;});faces.push({id,members});}
  return createFaceSelectionBrush({faces},{screenFrame:[0,0,200,200],triangles},{width:200,height:200});
}

test('circular brush catches subpixel borders near the pointer without selecting hidden surfaces',()=>{
  const brush=brushFor([
    ['wall',rectangle(0,0,200,200,10)],
    ['border',rectangle(108.13,90,108.21,110,5)],
    ['hidden',rectangle(95,95,105,105,20)],
    ['outside',rectangle(121,95,122,105,5)],
    ['corner',rectangle(117,117,119,119,5)],
  ]);
  assert.equal(brush.faceAt([100,100]),'wall');
  const hit=brush.query([100,100],[100,100],SELECTION_BRUSH_RADIUS);
  assert.equal(hit.firstFace,'wall');assert.deepEqual([...hit.faces].sort(),['border','wall']);
});

test('dragging sweeps the whole circular radius across gaps between pointer events',()=>{
  const brush=brushFor([
    ['thin',rectangle(100.13,108,100.19,108.1,5)],
    ['far',rectangle(100.13,111,100.19,111.1,5)],
  ]);
  assert.equal(brush.faceAt([10,100]),undefined);assert.equal(brush.faceAt([190,100]),undefined);
  assert.deepEqual(brush.query([10,100],[190,100],10).faces,['thin']);
});

test('the brush includes visible background around an occluder but excludes fully hidden faces',()=>{
  const brush=brushFor([
    ['background',rectangle(0,0,200,200,10)],
    ['front',rectangle(94,94,106,106,5)],
    ['hidden',rectangle(96,96,104,104,15)],
  ]);
  const hit=brush.query([100,100],[100,100],20);
  assert.equal(hit.firstFace,'front');assert.deepEqual([...hit.faces].sort(),['background','front']);
});
