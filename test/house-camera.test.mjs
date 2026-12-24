import assert from 'node:assert/strict';
import test from 'node:test';
import {sampleCameraColor} from '../public/house-camera.js';

test('camera averages every pixel inside the circle, excluding the corners',()=>{
  const video={videoWidth:800,videoHeight:600,clientWidth:300,clientHeight:600,readyState:4};
  const context={
    canvas:{},
    drawImage(...args){assert.deepEqual(args,[video,398,298,4,4,0,0,4,4]);},
    getImageData(){
      const data=new Uint8ClampedArray(4*4*4);
      for(let i=0;i<16;i++){
        const corner=[0,3,12,15].includes(i);
        data.set(corner?[0,255,0,255]:i<8?[255,0,0,255]:[0,0,255,255],i*4);
      }
      return {data};
    },
  };
  assert.equal(sampleCameraColor(video,4,1,context),'#800080');
  assert.equal(sampleCameraColor(video,12,3,context),'#800080');
  video.clientWidth=1600;video.clientHeight=400;
  assert.equal(sampleCameraColor(video,8,1,context),'#800080');
  video.readyState=1;
  assert.equal(sampleCameraColor(video,8,1,context),undefined);
});
