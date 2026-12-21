import test from 'node:test';
import assert from 'node:assert/strict';
import {buildLabelRoutes,createRouteLabels,routePoint} from '../public/route-labels.js';
import {wgsToSwiss} from '../public/swiss-coordinates.js';

const way=(coordinates,name='Strasse')=>({tags:{name},coordinates});
const stateAt=(longitude,latitude)=>{
  const [east,north]=wgsToSwiss(longitude,latitude);
  return [east/1000,.8,-north/1000];
};

test('reversed segments form one curved path without joining gaps or crossing a fork',()=>{
  const routes=buildLabelRoutes('primary',[
    way([7.85,46.68,7.86,46.68]),way([7.86,46.69,7.86,46.68]),
    way([7.85,46.68,7.84,46.68]),way([7.87,46.68,7.88,46.68]),
  ]);
  assert.equal(routes.length,2);
  const route=routes[0];
  assert.equal(route.points.length,4);
  assert.deepEqual(routePoint(route,0),{longitude:7.84,latitude:46.68});
  const bend=route.points[2].distance;
  assert.equal(routePoint(route,bend-.01).latitude,46.68);
  assert.equal(routePoint(route,bend+.01).longitude,7.86);
  const fork=buildLabelRoutes('local',[way([7.84,46.68,7.85,46.68]),way([7.86,46.68,7.85,46.68]),way([7.85,46.68,7.85,46.69])]);
  assert.equal(fork.length,3);
});

test('uses dedicated tunnel names and motorway numbers without inventing local street names',()=>{
  const coordinates=[7.84,46.68,7.85,46.68];
  const ways=[{tags:{'tunnel:name':'Rugen',name:'Road'},coordinates},{tags:{ref:'A8'},coordinates}];
  assert.deepEqual(buildLabelRoutes('tunnels',ways).map(r=>r.name),['Rugen']);
  assert.deepEqual(buildLabelRoutes('motorway',ways).map(r=>r.name),['Road','A8']);
  assert.deepEqual(buildLabelRoutes('local',ways).map(r=>r.name),['Road']);
});

function scene(ways,layer='primary'){
  const noop=()=>{};
  const ctx={save:noop,restore:noop,beginPath:noop,moveTo:noop,lineTo:noop,stroke:noop,arc:noop,roundRect:noop,fill:noop,
    fillText:noop,measureText:()=>({width:60})};
  const renderer={
    labelRoutes:[buildLabelRoutes(layer,ways)],
    pickTerrain:()=>stateAt(renderer.focus,46.68),focus:7.85,
    labelGround:()=>.6,labelVisible:()=>true,
    projectLabel:p=>({x:500+(p.longitude-renderer.focus)*50000,y:350}),
  };
  const draw=createRouteLabels(renderer);
  const frame=(now,blocked=[])=>draw(ctx,{eye:renderer.eye??stateAt(renderer.focus,46.677)},now,1000,700,blocked,48,renderer.clearance??.2);
  return {renderer,frame};
}

test('walk depth testing follows street and tunnel pins without changing layout priority',()=>{
  for(const layer of ['primary','tunnels']){
    const {renderer,frame}=scene([way([7.80,46.68,7.94,46.68])],layer);
    const originalBoxes=[],original=frame(0,originalBoxes);
    const calls=[];
    renderer.walkLabels={place:(id,p,height)=>calls.push({id,p,height})};
    const boxes=[];
    assert.deepEqual(frame(200,boxes),original);
    assert.deepEqual(boxes,originalBoxes);
    assert.equal(calls[0].p.longitude,original[0].longitude);
    assert.equal(calls[0].height,.6);
    assert.deepEqual(frame(400,originalBoxes),[]);
    assert.equal(calls.length,1);
    renderer.focus+=.009;
    const moved=frame(500)[0];
    assert.notEqual(moved.longitude,original[0].longitude);
    assert.equal(calls[1].id,calls[0].id);
    assert.equal(calls[1].p.longitude,moved.longitude);
  }
});

test('a long road holds its anchor through pans and obstructions, then jumps in one frame',()=>{
  const {renderer,frame}=scene([way([7.80,46.68,7.94,46.68])]);
  const start=frame(0)[0];
  assert.ok(Math.abs(start.longitude-7.85)<.0001,'Start near the view, far from the midpoint');
  renderer.focus=start.longitude+.0079;
  assert.deepEqual(frame(170)[0],start,'Still pinned at 10.5% of screen width');
  assert.deepEqual(frame(350,[{left:0,right:180,top:250,bottom:400}]),[]);
  assert.deepEqual(frame(530)[0],start,'Panel did not move the anchor');
  renderer.focus=start.longitude+.0081;
  const jumped=frame(531)[0];
  assert.ok(Math.abs(jumped.longitude-renderer.focus)<.0001,'Re-centred immediately at 9.5%');
  assert.equal(jumped.latitude,46.68);
  assert.deepEqual(frame(780)[0],jumped);
  renderer.labelRoutes=[];
  assert.deepEqual(frame(781),[]);
});

test('both axes use the central 80% and include the exact boundary',()=>{
  for(const [axis,edge,step] of [['x',100,-1],['x',900,1],['y',70,-1],['y',630,1]]){
    const {renderer,frame}=scene([way([7.80,46.68,7.94,46.68])]);
    const start=frame(0)[0];
    renderer.focus+=.003;
    let position=edge;
    renderer.projectLabel=p=>p.longitude===start.longitude?{x:500,y:350,[axis]:position}:{x:500,y:350};
    assert.deepEqual(frame(200)[0],start);
    position+=step;
    assert.ok(Math.abs(frame(201)[0].longitude-renderer.focus)<.0001);
  }
});

test('a receding pin jumps to a nearer stretch even when it remains in the screen centre',()=>{
  for(const layer of ['motorway','tunnels']){
    const {renderer,frame}=scene([way([7.80,46.68,7.94,46.68])],layer);
    renderer.projectLabel=()=>({x:500,y:350});
    const start=frame(0)[0];
    const [x,h,z]=stateAt(start.longitude,start.latitude);
    renderer.eye=[x-1.45,h,z];
    assert.deepEqual(frame(200)[0],start);
    renderer.eye=[x-1.6,h,z];
    const jumped=frame(201)[0];
    assert.ok(jumped.longitude<start.longitude-.005);
    assert.deepEqual(frame(400)[0],jumped);
  }
});

test('range uses 3D distance, expands with clearance and still respects local road limits',()=>{
  for(const layer of ['local','primary']){
    const {renderer,frame}=scene([way([7.8495,46.68,7.8505,46.68])],layer);
    const [x,,z]=stateAt(7.85,46.68);
    assert.equal(frame(0).length,1);
    renderer.eye=[x+1.37,1,z];renderer.clearance=.4;
    assert.equal(frame(1).length,layer==='local'?0:1,'1.43 km from the camera');
    renderer.eye=[x+1.8,1.6,z];renderer.clearance=1;
    assert.equal(frame(200).length,layer==='local'?0:1,'More distant roads can appear when zoomed out');
    renderer.eye=[x+3,1.6,z];
    assert.deepEqual(frame(201),[],'No closer segment exists');
  }
});

test('loading and hiding the tunnel layer preserves a street pin inside the margins',()=>{
  const {renderer,frame}=scene([way([7.80,46.68,7.94,46.68])]);
  const street=frame(0)[0];
  renderer.focus+=.004;
  const roads=renderer.labelRoutes[0];
  renderer.labelRoutes=[roads,buildLabelRoutes('tunnels',[way([7.8538,46.68,7.8542,46.68],'Rugen')])];
  const labels=frame(50);
  assert.ok(labels.some(l=>l.name==='Rugen'));
  assert.deepEqual(labels.find(l=>l.name===street.name),street);
  renderer.labelRoutes=[roads];
  assert.deepEqual(frame(60),[street]);
});

test('short streets stay centred and yield to terrain, controls and existing labels',()=>{
  const {renderer,frame}=scene([way([7.8495,46.68,7.8505,46.68])]);
  assert.ok(Math.abs(frame(0)[0].longitude-7.85)<1e-6);
  renderer.focus+=.0003;
  assert.ok(Math.abs(frame(180)[0].longitude-7.85)<1e-6);
  assert.deepEqual(frame(190,[{left:440,right:560,top:300,bottom:360}]),[]);
  renderer.labelVisible=()=>false;
  assert.deepEqual(frame(200),[]);
  renderer.labelGround=()=>undefined;
  assert.deepEqual(frame(400),[]);
});

test('a hidden bend can yield to another visible stretch of the same road',()=>{
  const {renderer,frame}=scene([way([7.844,46.68,7.856,46.68,7.856,46.681,7.844,46.681])]);
  renderer.labelVisible=p=>p.latitude>46.6808;
  const labels=frame(0);
  assert.equal(labels.length,1);assert.ok(labels[0].latitude>46.6808);
});
