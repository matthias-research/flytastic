import test from 'node:test';
import assert from 'node:assert/strict';
import {FlightController,maximumFlightSpeed,heightAtPosition,heightPosition,walkThrottle} from '../public/flight.js';
import {createWalkGrid,createWalkSurface,obstacleAt,walkRegion,walkVertex,walkCellSize} from '../public/walk-surface.js';
import {swissToWgs} from '../public/swiss-coordinates.js';
import {Terrain} from '../public/terrain.js';

const run=(c,seconds)=>{for(let i=0;i<seconds*60;i++)c.step(1/60);};
function walkHarness(){
  const messages=[];
  let worker;
  const surface=createWalkSurface(()=>worker={postMessage:m=>messages.push(m),terminate(){this.stopped=true;}});
  function complete(height,request=messages.at(-1)){
    const {id,east,north,cell}=request;
    const {grid}=createWalkGrid(east,north,cell);
    grid.heights.fill(height);
    worker.onmessage({data:{type:'walk',id,grid}});
  }
  return {messages,surface,complete,get worker(){return worker;}};
}

test('a 2 m to 200 m hop prefetches only the landing area and shares it on descent',()=>{
  const {surface,messages,complete}=walkHarness();
  surface.update(0,0,0,2,0,0);
  complete(500);
  surface.update(0,0,10,200,0,0);
  surface.update(0,90,20,200,0,400);
  assert.equal(messages.length,1,'No flight-sized roof analysis');
  surface.update(0,100,30,200,0,400,{braking:true});
  assert.equal(messages[1].cell,.25);
  assert.equal(messages[1].north,170);
  surface.update(0,164,32,45,0,20,{braking:true});
  surface.update(0,167,36,20,0,3,{braking:true});
  surface.update(0,168,40,2,0,0);
  assert.equal(messages.length,2,'Keep the in-flight landing request');
  assert.equal(surface.sample(0,168),undefined,'Wait for verified geometry');
  complete(520);
  assert.equal(surface.sample(0,168),520);
  surface.update(0,0,50,2,0,0);
  assert.equal(surface.sample(0,0),500);
  assert.equal(messages.length,2,'Returning to the old position is a cache hit');
});

test('a descent supersedes an unfinished wide grid and ignores late results',()=>{
  const {surface,messages,complete}=walkHarness();
  surface.update(0,0,0,45,0,0);
  const wide=messages[0];
  assert.equal(wide.cell,2);
  surface.update(0,100,10,2,0,0);
  assert.equal(messages[1].cell,.25);
  complete(520,wide);
  assert.equal(surface.sample(0,100),undefined);
  complete(480);
  assert.equal(surface.sample(0,100),480);
  surface.update(0,100,20,45,0,0);
  complete(560);
  assert.equal(surface.sample(0,100),480,'A coarse grid cannot hide the street');
  assert.equal(surface.sample(0,200),560);
});

test('cancel unnecessary downloads, bound cached grids and free them on disposal',()=>{
  const h=walkHarness(),{surface,messages,complete}=h;
  for(let i=0;i<6;i++){
    surface.update(i*200,0,i,2,0,0);
    complete(i);
  }
  surface.update(0,0,7,2,0,0);
  surface.update(1200,0,8,2,0,0);
  complete(6);
  assert.equal(surface.sample(0,0),0);
  assert.equal(surface.sample(200,0),undefined,'The least recently used grid was evicted');
  surface.update(1400,0,9,2,0,0);
  const stale=messages.at(-1);
  surface.update(0,0,10,2,0,0);
  assert.equal(messages.at(-1).type,'cancelWalk');
  complete(9,stale);
  assert.equal(surface.sample(1400,0),undefined);
  surface.suspend();
  assert.ok(h.worker.stopped);
  surface.update(0,0,11,2,0,0);
  assert.equal(surface.sample(0,0),0);
  assert.ok(h.worker.stopped,'No worker needed for a cached landing');
  surface.dispose();
  assert.equal(surface.sample(0,0),undefined);
});

function walker(obstacles=()=>0,ground=()=>500,height=2){
  const c=new FlightController({east:0,north:0,height:500+height,heading:0},ground,null,obstacles);
  c.setTargetHeight(height);
  return c;
}
test('height control gives street-level precision and reaches 50 m halfway',()=>{
  for(const [t,h] of [[0,2],[.125,6],[.25,10],[.5,50],[.75,500],[1,2000]]){
    assert.equal(heightAtPosition(t),h);assert.equal(heightPosition(h),t);
  }
  for(let h=2;h<=2000;h++)assert.ok(Math.abs(heightAtPosition(heightPosition(h))-h)<1e-8);
  assert.equal(heightAtPosition(-.5),2);assert.equal(heightAtPosition(1.5),2000);
});
test('walking speed follows the target height, respects the speed limit and ignores roofs',()=>{
  const c=walker(()=>651);
  for(const height of [2,5,10,25,49]){
    c.setTargetHeight(height);c.y=1;run(c,1);
    assert.ok(c.walking);assert.equal(c.speed*c.state.velocity,height*10);
    assert.equal(c.state.height,651.25);
  }
  c.speedLimit=180;assert.equal(c.speed,180);
  c.setTargetHeight(5);c.y=.5;run(c,1);
  assert.equal(walkThrottle(.5)*maximumFlightSpeed(5),5);
  assert.equal(c.speed*c.state.velocity,5);
  c.y=0;run(c,.25);assert.equal(c.state.velocity,0);
});
test('flight starts at 50 m and keeps the controls, cruise and camera continuous',()=>{
  const c=walker(undefined,undefined,49);
  c.cruise=true;c.x=.6;c.y=.5;c.viewPitch=-.32;run(c,1);
  const {heading,pitch,turn}=c.state,speed=c.state.velocity*c.speed;
  assert.ok(c.walking);
  c.setTargetHeight(50);
  assert.ok(!c.walking&&c.cruise);
  assert.equal(c.state.heading,heading);assert.equal(c.state.pitch,pitch);
  assert.ok(Math.abs(c.state.velocity*c.speed-speed)<1e-8);assert.equal(c.state.turn,turn);
  assert.equal(c.x,.6);assert.equal(c.y,.5);
  assert.equal(c.state.roll,0);
  c.step(1/60);
  assert.ok(c.state.roll>0&&c.state.roll<.01,'Bank eases in on the first frame of flight');
  run(c,1);assert.equal(c.state.velocity*c.speed,50);
  const bank=c.state.roll;
  assert.ok(Math.abs(bank*180/Math.PI-2.5)<.02);
  c.setTargetHeight(49);c.step(1/60);
  assert.ok(c.state.roll>0&&c.state.roll<bank,'Bank eases out on landing');
  run(c,2);
  assert.ok(c.walking&&c.cruise);assert.equal(c.state.pitch,pitch);
  assert.equal(c.speed,490);assert.ok(Math.abs(c.state.roll)<.00001);
});
test('taking off at 50 m climbs smoothly and preserves clearance over rising ground',()=>{
  let ground=500;
  const c=walker(undefined,()=>ground);
  c.step(1/60);c.setTargetHeight(50);c.step(1/60);
  assert.ok(c.state.height>502&&c.state.height<505);
  run(c,8);
  ground+=30;c.step(1/60);
  assert.ok(Math.abs(c.state.height-ground-50)<.01);
});
test('a large height increase accelerates from the current speed without dropping forward input',()=>{
  const c=walker();c.y=1;run(c,1);
  c.setTargetHeight(100);
  assert.equal(c.speed*c.state.velocity,20);
  c.step(1/60);assert.ok(c.speed*c.state.velocity>20&&c.speed*c.state.velocity<1000);
  run(c,1);assert.equal(c.speed*c.state.velocity,1000);
  c.setTargetHeight(2);assert.equal(c.speed*c.state.velocity,20);
});
test('steering, throttle and banking blend between 50 and 150 metres',()=>{
  for(const [height,rate,throttle,bank] of [[49,30,.1,0],[50,30,.1,5],[100,25,.3,7.5],[150,20,.5,10]]){
    const c=walker(undefined,undefined,height);
    c.x=1;c.y=.5;run(c,3);
    const before=c.state.heading;run(c,1);
    assert.ok(Math.abs((c.state.heading-before)*180/Math.PI-rate)<1e-8);
    assert.ok(Math.abs(c.state.velocity-throttle)<1e-8);
    assert.ok(Math.abs(c.state.roll*180/Math.PI-bank)<.001);
  }
});
test('roof grids cover fast travel while preserving street resolution',()=>{
  for(const height of [2,10,25,50,100]){
    const cell=walkCellSize(height),surface=createWalkGrid(0,0,cell);
    if(height<=10)assert.equal(cell,.25);
    const distance=maximumFlightSpeed(height)/3.6*1.1;
    surface.triangle([-3,distance,100],[3,distance,100],[0,distance+3,100]);
    assert.equal(obstacleAt(surface.grid,0,distance),100);
    assert.equal(obstacleAt(surface.grid,0,0),0);
  }
});
test('walkers turn in place at 30 degrees per second without banking',()=>{
  const c=walker();c.x=1;c.viewPitch=.4;run(c,.2);
  const heading=c.state.heading;run(c,1);
  assert.ok(Math.abs(c.state.heading-heading-Math.PI/6)<1e-8);
  assert.equal(c.state.pitch,.4);assert.equal(c.state.roll,0);
  assert.equal(c.state.east,0);assert.equal(c.state.north,0);
  c.cruise=true;run(c,1);assert.equal(c.state.roll,0);
  c.setTargetHeight(650);assert.equal(c.cruise,true);assert.equal(c.speed*c.state.velocity,20);
  c.step(1/60);assert.ok(c.state.height>502&&c.state.height<530);
  c.x=0;c.cruise=false;
  run(c,12);assert.ok(Math.abs(c.state.height-1150)<.1);
});
test('full walk steering stays at 30 degrees per second at every speed',()=>{
  const c=walker();c.x=1;
  for(const throttle of [0,.1,.1001,.5,1,0]){
    c.y=throttle;
    const before=c.state.heading;
    run(c,1);
    assert.ok(Math.abs((c.state.heading-before)*180/Math.PI-30)<1e-8);
  }
});
test('small lateral stick errors do not steer a walker or drift after a turn',()=>{
  const c=walker();c.y=1;
  for(const x of [-.2,-.19,0,.19,.2]){c.x=x;run(c,.5);}
  assert.equal(c.state.east,0);assert.ok(c.state.north>0);
  c.x=.21;run(c,.25);assert.ok(c.state.heading>0);
  c.x=-1;run(c,.25);
  const heading=c.state.heading;
  c.x=.02;run(c,.5);assert.equal(c.state.heading,heading);
});
test('walk climbs before a thin wall, clears it at full speed and descends smoothly',()=>{
  const {grid,triangle}=createWalkGrid(0,0);
  triangle([-10,18,500],[10,18,500],[-10,18,516]);
  const c=walker((x,y)=>obstacleAt(grid,x,y));c.y=1;
  let climbing=false,over=false,descending=false;
  for(let i=0;i<600;i++){
    const before=c.state.height;c.step(1/60);
    const {east,north,height,velocity}=c.state;
    if(i>=10)assert.equal(velocity,1);
    assert.equal(east,0);assert.ok(Math.abs(height-before)<1);
    if(north<16&&height>505)climbing=true;
    if(obstacleAt(grid,east,north)>0){over=true;assert.equal(height,516.25);}
    if(north>19&&height>505&&height<517)descending=true;
  }
  assert.ok(climbing&&over&&descending);
  assert.ok(c.state.north>50&&c.state.height<502.1);
});
test('walk only raises the terrain target to the roof and ignores houses alongside a street',()=>{
  const {grid,triangle}=createWalkGrid(0,0);
  triangle([-4,6,512],[4,6,512],[0,22,512]);
  const c=walker((x,y)=>obstacleAt(grid,x,y));c.clearance=10;c.y=.5;
  run(c,4);
  assert.equal(c.state.height,512.25);
  assert.equal(c.state.velocity*c.speed,10);
  const parallel=walker((x,y)=>obstacleAt(grid,x,y));
  parallel.state.east=5;parallel.cruise=true;run(parallel,5);
  assert.equal(parallel.state.height,502);
  assert.ok(parallel.state.north>25);
});
test('a roof below the selected height causes no lift on approach or crossing',()=>{
  for(const clearance of [12.25,12.251,20,49]){
    const c=walker((x,y)=>y>=18&&y<26?512:0);
    c.clearance=clearance;c.state.height=500+clearance;c.cruise=true;
    for(let i=0;i<180;i++){
      c.step(1/60);
      assert.equal(c.state.height,500+clearance);
    }
    assert.ok(c.state.north>26);
  }
});
test('natural slopes stay walkable and a walker placed on a roof can walk off it',()=>{
  const c=walker((x,y)=>y<3?516:0,(x,y)=>500+y*.5);
  c.y=1;run(c,.2);assert.equal(c.state.height,516.25);
  run(c,4);assert.ok(c.state.north>20);
  assert.ok(Math.abs(c.state.height-(502+c.state.north*.5))<.1);
});
test('missing ground or roof coverage pauses motion at the last verified point',()=>{
  for(const missingGround of [true,false]){
    let ready=false;
    const available=(_,y)=>ready||y<2;
    const c=walker((x,y)=>missingGround||available(x,y)?0:undefined,(x,y)=>!missingGround||available(x,y)?500:undefined);
    c.y=1;run(c,2);assert.ok(c.waiting&&c.state.north<2);
    assert.equal(c.state.height,502);
    ready=true;run(c,1);assert.ok(!c.waiting&&c.state.north>2);
  }
});
test('the grid accepts both windings, thin walls and overlaid roofs, and leaves streets open',()=>{
  const {grid,triangle}=createWalkGrid(0,0);
  triangle([0,0,550],[10,0,550],[0,10,550]);
  triangle([0,10,560],[10,0,560],[0,0,560]);
  triangle([-3,2,555],[-3,6,555],[-3,2,590]);
  assert.equal(obstacleAt(grid,2,2),560);assert.equal(obstacleAt(grid,9,9),0);
  assert.equal(obstacleAt(grid,-3,4),590);assert.equal(obstacleAt(grid,-6,4),0);
  assert.equal(obstacleAt(grid,70,0),undefined);
});
test('the model vertex projection and discovery bounds use the camera grid',()=>{
  const [x,y,z]=walkVertex([4342472.5,599273.4375,4618218]);
  assert.ok(Math.abs(z-566.98)<1);
  const {bounds:[w,s,e,n]}=walkRegion(x,y);
  for(const dx of [-64,64])for(const dy of [-64,64]){
    const [lon,lat]=swissToWgs(x+dx,y+dy).map(v=>v*Math.PI/180);
    assert.ok(w<lon&&lon<e&&s<lat&&lat<n);
  }
});

test('walking the original map follows the triangles in both diagonal directions',()=>{
  const data=Int16Array.from({length:25},(_,i)=>500+150*Math.sin(i*1.74));
  const terrain=new Terrain(data.buffer,new Uint8Array(25).fill(15).buffer,
    {width:5,height:5,treeSize:4,treeDepth:4,origin:[0,0],spacingMeters:1000});
  const mesh=terrain.mesh([0,0,4,4],4);
  assert.equal(mesh.length,32*15);
  for(let i=0;i<mesh.length;i+=15){
    const [x,h,z]=[0,1,2].map(j=>(mesh[i+j]+mesh[i+j+5]+mesh[i+j+10])/3);
    assert.ok(Math.abs(terrain.walkGround(x,-z)-h)<1e-6);
  }
});
