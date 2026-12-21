import test from 'node:test';
import assert from 'node:assert/strict';
import {FlightController,maximumWalkSpeed,walkHeight,walkHeightPosition,walkThrottle} from '../public/flight.js';
import {createWalkGrid,obstacleAt,walkRegion,walkVertex} from '../public/walk-surface.js';
import {swissToWgs} from '../public/swiss-coordinates.js';
import {Terrain} from '../public/terrain.js';

const run=(c,seconds)=>{for(let i=0;i<seconds*60;i++)c.step(1/60);};
function walker(obstacles=()=>0,ground=()=>500){
  const c=new FlightController({east:0,north:0,height:502,heading:0,roll:.15},ground);
  c.setWalk(true,2,obstacles);
  return c;
}
test('walking reserves half the travel for 2–10 m and 0–5 km/h',()=>{
  for(const [t,h,s] of [[0,2,0],[.25,6,2.5],[.5,10,5],[1,100,50]]){
    assert.equal(walkHeight(t),h);assert.equal(walkHeightPosition(h),t);assert.equal(walkThrottle(t)*maximumWalkSpeed,s);
  }
  const c=walker();c.y=.5;run(c,1);
  assert.equal(c.speed*c.state.velocity,5);
  c.y=1;run(c,1);assert.equal(c.speed*c.state.velocity,50);
  c.y=0;run(c,.25);assert.equal(c.state.velocity,0);
});
test('walkers turn in place at 30 degrees per second without banking',()=>{
  const c=walker();c.x=1;c.viewPitch=.4;run(c,.2);
  const heading=c.state.heading;run(c,1);
  assert.ok(Math.abs(c.state.heading-heading-Math.PI/6)<1e-8);
  assert.equal(c.state.pitch,.4);assert.equal(c.state.roll,0);
  assert.equal(c.state.east,0);assert.equal(c.state.north,0);
  c.cruise=true;run(c,1);assert.equal(c.state.roll,0);
  c.setWalk(false,650);assert.equal(c.cruise,false);assert.equal(c.state.velocity,0);
  c.step(1/60);assert.ok(c.state.height>502&&c.state.height<530);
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
  for(let i=0;i<240;i++){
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
  run(c,8);
  assert.equal(c.state.height,512.25);
  assert.equal(c.state.velocity*c.speed,5);
  const parallel=walker((x,y)=>obstacleAt(grid,x,y));
  parallel.state.east=5;parallel.cruise=true;run(parallel,2);
  assert.equal(parallel.state.height,502);
  assert.ok(parallel.state.north>25);
});
test('a roof below the selected height causes no lift on approach or crossing',()=>{
  for(const clearance of [12.25,12.251,20,100]){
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
