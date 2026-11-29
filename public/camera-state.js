import {swissToWgs,wgsToSwiss} from './swiss-coordinates.js';

// Convert Cesium's geographic bearing to Flytastic's Swiss-grid bearing.
// Invert the renderer's 100 m heading calculation so the returned view does not turn.
export function cameraFromGeographic({longitude,latitude,height,heading,pitch,roll=0}) {
  const [east,north]=wgsToSwiss(longitude,latitude),radians=Math.PI/180;
  let yaw=heading;
  for(let i=0;i<5;i++) {
    const ahead=swissToWgs(east+Math.sin(yaw)*100,north+Math.cos(yaw)*100);
    const bearing=Math.atan2((ahead[0]-longitude)*Math.cos(latitude*radians),ahead[1]-latitude);
    yaw-=Math.atan2(Math.sin(bearing-heading),Math.cos(bearing-heading));
  }
  return {eye:[east/1000,height/1000,-north/1000],yaw,pitch,roll:Math.atan2(Math.sin(roll),Math.cos(roll)),speed:180,destination:'interlaken'};
}

export function readCamera(hash) {
  try {
    const value=JSON.parse(new URLSearchParams(hash.replace(/^#/, '')).get('camera'));
    if(!value || !Array.isArray(value.eye) || value.eye.length!==3 || !value.eye.every(Number.isFinite))return null;
    if(!Number.isFinite(value.yaw)||!Number.isFinite(value.pitch)||Math.abs(value.pitch)>Math.PI/2)return null;
    if(value.eye[1]<0||value.eye[1]>20)return null;
    if(!Number.isFinite(value.speed)||value.speed<60||value.speed>5000)return null;
    if(value.roll!==undefined&&(!Number.isFinite(value.roll)||Math.abs(value.roll)>Math.PI))return null;
    return value;
  } catch {return null;}
}
export function cameraHash(camera) {
  return '#'+new URLSearchParams({camera:JSON.stringify(camera)});
}
export function cameraInBounds(camera,bounds) {
  const [west,south,east,north]=bounds;
  return camera.eye[0]>=west+.05 && camera.eye[0]<=east-.05 && -camera.eye[2]>=south+.05 && -camera.eye[2]<=north-.05;
}
