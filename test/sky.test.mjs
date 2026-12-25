import test from 'node:test';
import assert from 'node:assert/strict';
import {view} from '../public/math.js';
import {skyRays} from '../public/renderers/sky.js';

function sample(yaw,pitch,roll,aspect=1,eye=[632,1,-173]){
  const rays=new Float32Array(9);
  const visible=skyRays(view(eye,yaw,pitch,roll),aspect,rays);
  return {visible,right:rays.slice(0,3),up:rays.slice(3,6),forward:rays.slice(6)};
}

test('the sky follows the camera orientation without parallax or a seam at north',()=>{
  const north=sample(0,0,0),east=sample(Math.PI/2,0,0);
  assert.equal(north.forward[2],-1);
  assert.equal(east.forward[0],1);
  assert.deepEqual(north,sample(0,0,0,1,[644,4,-219]));
  assert.ok(Math.abs(sample(Math.PI*2,0,0).forward[0]-north.forward[0])<1e-6);
  assert.equal(sample(0,Math.PI/2,0).forward[1],1);
  assert.ok(sample(0,0,Math.PI/4).right[1]<0);
  assert.equal(sample(0,0,0,2).right[0],2*north.right[0]);
  assert.equal(sample(0,0,0,.5).up[1],north.up[1]);
});

test('the sky pass is skipped only when the entire view is below the haze',()=>{
  assert.equal(sample(0,-Math.PI/6,0).visible,true);
  assert.equal(sample(0,-Math.PI/3,0).visible,false);
  assert.equal(sample(0,-Math.PI/3,Math.PI/2,4).visible,true);
});
