import test from 'node:test';
import assert from 'node:assert/strict';
import { cameraHash, readCamera, cameraInBounds,cameraFromGeographic } from '../public/camera-state.js';
import {swissToWgs} from '../public/swiss-coordinates.js';

test('camera links preserve the exact pose and reject invalid states',()=>{
  const camera={eye:[631.123456789,1.812345678,-172.987654321],yaw:2.231234567,pitch:-.23456789,speed:270,destination:'interlaken'};
  assert.deepEqual(readCamera(cameraHash(camera)),camera);
  const banked={...camera,roll:.15,speed:5000};assert.deepEqual(readCamera(cameraHash(banked)),banked);
  assert.equal(readCamera(cameraHash({...camera,roll:'bad'})),null);
  for(const hash of ['', '#camera=broken',cameraHash({...camera,eye:[1,2]}),cameraHash({...camera,pitch:8}),cameraHash({...camera,speed:0})])assert.equal(readCamera(hash),null);
  assert.equal(cameraInBounds(camera,[627,168,637,178]),true);
  assert.equal(cameraInBounds({...camera,eye:[625,2,-100]},[627,168,637,178]),false);
});

test('editor camera links preserve geographic position, Swiss-grid heading, steep pitch and wrapped roll',()=>{
  for(const [longitude,latitude] of [[8.75,47.25],[6.15,46.2],[10.3,46.8]])for(const heading of [0,.8,Math.PI,6.2]) {
    const camera=cameraFromGeographic({longitude,latitude,height:432.12345,heading,pitch:-1.4,roll:2*Math.PI-.2});
    assert.deepEqual(readCamera(cameraHash(camera)),camera);
    assert.equal(camera.pitch,-1.4);assert.ok(Math.abs(camera.roll+.2)<1e-12);
    const [east,height,negativeNorth]=camera.eye,[lon,lat]=swissToWgs(east*1000,-negativeNorth*1000);
    assert.ok(Math.abs(lon-longitude)<1e-10&&Math.abs(lat-latitude)<1e-10);assert.equal(height*1000,432.12345);
    const ahead=swissToWgs(east*1000+Math.sin(camera.yaw)*100,-negativeNorth*1000+Math.cos(camera.yaw)*100);
    const actual=Math.atan2((ahead[0]-lon)*Math.cos(lat*Math.PI/180),ahead[1]-lat);
    assert.ok(Math.abs(Math.atan2(Math.sin(actual-heading),Math.cos(actual-heading)))<1e-8);
  }
});
