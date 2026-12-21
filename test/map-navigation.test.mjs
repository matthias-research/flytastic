import test from 'node:test';
import assert from 'node:assert/strict';
import { MapCamera, configureMapNavigation } from '../public/map-navigation.js';
import { view } from '../public/math.js';

function fixture(roll=0) {
  const state={eye:[632,3,-173],yaw:.4,pitch:-.65,roll};
  const camera=new MapCamera(state,{ground:()=>1,bounds:()=>[480,70,840,300],size:()=>({width:1200,height:800})});
  return {state,camera};
}
// Project with the renderer's actual view transform to catch axis/sign errors.
function project(state,p) {
  const m=view([0,0,0],state.yaw,state.pitch,state.roll),d=p.map((v,i)=>v-state.eye[i]);
  const x=m[0]*d[0]+m[4]*d[1]+m[8]*d[2],y=m[1]*d[0]+m[5]*d[1]+m[9]*d[2],z=m[2]*d[0]+m[6]*d[1]+m[10]*d[2];
  return {x:(x/(-z*Math.tan(Math.PI/6)*1.5)+1)*600,y:(1-y/(-z*Math.tan(Math.PI/6)))*400};
}
const close=(a,b)=>assert.ok(Math.hypot(a.x-b.x,a.y-b.y)<.001,`${JSON.stringify(a)} != ${JSON.stringify(b)}`);

test('terrain-anchored zoom and pan preserve the point under the cursor, including banked views',()=>{
  for(const roll of [0,.3]) {
    const {state,camera}=fixture(roll),from={x:780,y:550},to={x:830,y:580};
    const anchor=camera.anchor(from);assert.ok(Math.abs(anchor[1]-1)<.0001);close(project(state,anchor),from);
    const start=[...state.eye];camera.zoom(.7,anchor);close(project(state,anchor),from);
    assert.ok(state.eye[1]<start[1]);camera.zoom(1/.7,anchor);
    assert.ok(Math.hypot(...state.eye.map((v,i)=>v-start[i]))<1.e-10);
    const orientation=[state.yaw,state.pitch,state.roll];
    camera.pan(from,to,anchor);close(project(state,anchor),to);
    assert.deepEqual([state.yaw,state.pitch,state.roll],orientation);
  }
});

test('orbit preserves the terrain pivot and range without changing the view on activation',()=>{
  const {state,camera}=fixture(),point={x:600,y:400},before=structuredClone(state);
  const anchor=camera.anchor(point);assert.deepEqual(state,before);
  const range=Math.hypot(...anchor.map((v,i)=>v-state.eye[i]));
  camera.orbit(50,-20,anchor);close(project(state,anchor),point);
  assert.ok(Math.abs(Math.hypot(...anchor.map((v,i)=>v-state.eye[i]))-range)<1.e-10);
  assert.notEqual(state.yaw,before.yaw);assert.notEqual(state.pitch,before.pitch);
});

test('fixed pan keeps both pixel scales across the horizon, terrain changes and a reversal',()=>{
  const {state,camera}=fixture(.15);
  state.pitch=-.08;
  const start=[...state.eye],origin={x:600,y:650};
  const move=camera.startFixedPan(origin,camera.anchor(origin));
  let from=origin,first;
  for(let i=1;i<=6;i++){
    if(i===3)camera.ground=()=>3.2;
    const before=state.eye,to={x:600+i*15,y:650-i*90};
    move(from,to);
    const delta=[state.eye[0]-before[0],state.eye[2]-before[2]];
    first??=delta;
    assert.ok(Math.hypot(...first)>.01);
    assert.ok(Math.hypot(delta[0]-first[0],delta[1]-first[1])<1e-10);
    from=to;
  }
  move(from,origin);
  assert.ok(Math.hypot(state.eye[0]-start[0],state.eye[2]-start[2])<1e-10);
  assert.ok(state.eye[1]>=3.235,'Terrain clearance remains enforced');
});

test('a nearly horizontal or sky-facing start has bounded travel and the next drag gets a fresh scale',()=>{
  const {camera,state}=fixture();
  const point={x:600,y:400};
  for(const pitch of [-.02,0,.25]){
    state.pitch=pitch;
    const start=[...state.eye],move=camera.startFixedPan(point,camera.anchor(point));
    assert.deepEqual(state.eye,start);
    move(point,{x:600,y:390});
    const distance=Math.hypot(state.eye[0]-start[0],state.eye[2]-start[2]);
    assert.ok(distance>0&&distance<=10*4*2*2*Math.tan(Math.PI/6)/800+1e-10);
  }
  state.pitch=-Math.PI/2;
  const drag=()=>{
    const start=state.eye;
    camera.startFixedPan(point,camera.anchor(point))(point,{x:650,y:400});
    return Math.hypot(state.eye[0]-start[0],state.eye[2]-start[2]);
  };
  const low=drag();state.eye[1]=5;
  assert.ok(Math.abs(drag()/low-2)<1e-5);
});

test('walking handoff keeps drags, zoom and orbit local even when the cursor picks a distant hill',()=>{
  const {state,camera}=fixture(),point={x:600,y:400};
  state.pitch=0;
  camera.isWalkMode=()=>true;
  camera.pick=()=>[632,1.1,-178];
  for(const clearance of [.002,.005,.02]){
    const start=[632,1+clearance,-173];
    state.eye=start;
    const anchor=camera.anchor(point);
    assert.ok(Math.hypot(anchor[0]-start[0],anchor[2]-start[2])<=4*clearance+1e-10);
    const travel=()=>Math.hypot(...state.eye.map((x,i)=>x-start[i]));
    camera.startFixedPan(point,anchor)(point,{x:601,y:401});
    assert.equal(state.eye[1],start[1]);
    assert.ok(travel()>0&&travel()<.01*clearance);
    state.eye=start;
    camera.orbit(1,0,anchor);
    assert.ok(travel()<.03*clearance);
    state.eye=start;
    camera.zoom(.9,anchor);
    assert.ok(travel()<.5*clearance&&state.eye[1]>=1.002);
  }
  const nearby=[632,1,-173.01];
  camera.pick=()=>nearby;
  assert.deepEqual(camera.anchor(point),nearby);
  camera.isWalkMode=()=>false;
  camera.constrain();
  assert.equal(state.eye[1],1.035);
});

test('only opted-in plain mouse drags lock the scale, with a new lock after cancellation',()=>{
  const {state,camera}=fixture();
  const element=Object.assign(new EventTarget(),{
    clientWidth:1200,clientHeight:800,focus(){},getBoundingClientRect:()=>({left:0,top:0}),
    setPointerCapture(){},hasPointerCapture:()=>false,
  });
  const controls=configureMapNavigation({element,state,ground:camera.ground,bounds:camera.bounds,
    activate:()=>true,enabled:()=>true,onChange(){},lockMousePan:true});
  function send(type,y,pointerType='mouse'){
    element.dispatchEvent(Object.assign(new Event(type),{clientX:600,clientY:y,pointerId:1,pointerType,button:0}));
  }
  function drag(pointerType){
    let previous=state.eye;
    send('pointerdown',600,pointerType);
    return [500,400].map(y=>{
      send('pointermove',y,pointerType);
      const d=Math.hypot(state.eye[0]-previous[0],state.eye[2]-previous[2]);
      previous=state.eye;return d;
    });
  }
  const [a,b]=drag('mouse');assert.ok(a>0&&Math.abs(a-b)<1e-10);
  controls.cancel();state.eye[1]=5;
  const [c,d]=drag('mouse');assert.ok(c>a&&Math.abs(c-d)<1e-10);
  send('pointerup',400);
  const [e,f]=drag('touch');assert.ok(f>e);
});

test('zoom limits, missing terrain and sky gestures remain finite and inside the map',()=>{
  const {state,camera}=fixture();state.pitch=.5;
  camera.ground=()=>undefined;
  const anchor=camera.anchor({x:600,y:100});assert.ok(anchor.every(Number.isFinite));
  for(const factor of [.001,100000]) {
    camera.zoom(factor,anchor);
    assert.ok(state.eye.every(Number.isFinite));assert.ok(state.eye[1]>=.035&&state.eye[1]<=20);
    assert.ok(state.eye[0]>=480.05&&state.eye[0]<=839.95);assert.ok(-state.eye[2]>=70.05&&-state.eye[2]<=299.95);
  }
  camera.ground=()=>2;state.eye=[632,2.05,-173];camera.zoom(.0001,[632,2,-173]);
  assert.ok(state.eye[1]>=2.035);
});
