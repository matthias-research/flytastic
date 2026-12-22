// Adapted from Swiss Explorer's FlightController. Coordinates and heights are
// local Swiss-grid meters; heading/pitch/roll are radians, speed is km/h.
const radians=degrees=>degrees*Math.PI/180;
export const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
const approach=(value,target,amount)=>value+clamp(target-value,-amount,amount);
const ease=(value,target,dt,tau)=>value+(target-value)*-Math.expm1(-dt/tau);
const signedAngle=angle=>Math.atan2(Math.sin(angle),Math.cos(angle));
export const FLIGHT_HEIGHT=50;
export const isWalkHeight=h=>h>=2&&h<FLIGHT_HEIGHT;
const speedBreakpoint=100;
export const maximumFlightSpeed=h=>h<=speedBreakpoint?Math.max(2,h)*10:1000+clamp((h-speedBreakpoint)/900,0,1)*4000;
export const MIN_PITCH=radians(-60),MAX_PITCH=radians(60);
// Equal travel for each height interval gives the most precision near the ground.
const heights=[2,10,FLIGHT_HEIGHT,500,2000];
export function heightAtPosition(position){
  const t=clamp(position,0,1)*4,i=Math.min(3,Math.floor(t));
  return heights[i]+(heights[i+1]-heights[i])*(t-i);
}
export function heightPosition(height){
  const h=clamp(height,2,2000);
  let i=0;
  while(h>heights[i+1])i++;
  return (i+(h-heights[i])/(heights[i+1]-heights[i]))/4;
}
// Ease from low-altitude steering and throttle to full flight controls.
export function flightBlend(height){
  const t=clamp((height-FLIGHT_HEIGHT)/100,0,1);
  return t*t*(3-2*t);
}
const roofMargin=.25; // metres, just beyond the Walk camera's 15 cm near plane
// At a 5 m target, halfway on the stick is a normal walking pace of 5 km/h.
export const walkThrottle=y=>y<=.5?y*.2:.1+1.8*(y-.5);
const walkSteering=x=>Math.sign(x)*Math.max(0,(Math.abs(x)-.2)/.8);

export class FlightController {
  constructor(position,sampleGround=()=>0,bounds=null,sampleRoof) {
    // Automatic pitch entry previously used pitch:Math.max(position.pitch,radians(-20)).
    this.state={...position,pitch:clamp(position.pitch??0,MIN_PITCH,MAX_PITCH),roll:signedAngle(position.roll??0),velocity:0,turn:0};
    this.sampleGround=sampleGround;this.bounds=bounds;this.sampleRoof=sampleRoof;
    this.clearance=null;this.easedClearance=null;this.lastGround=undefined;this.cruise=false;
    this.x=0;this.y=0;this.speedLimit=5000;this.viewPitch=this.state.pitch;
    // Automatic pitch state, retained for reference:
    // this.viewPitch=radians(-20);this.pitchHistorySeconds=0;
    this.boundaryReached=false;this.waiting=false;
  }
  get walking(){return isWalkHeight(this.clearance);}
  get speed(){
    const actual=this.state.height-(this.lastGround??this.state.height);
    // Use the selected height near the ground. Above 100 m, actual clearance
    // also limits speed while climbing or approaching a slope.
    const height=Math.min(this.clearance??Infinity,Math.max(speedBreakpoint,actual));
    return Math.min(this.speedLimit,maximumFlightSpeed(height));
  }
  setTargetHeight(height){
    const next=clamp(height,2,2000);
    const previousSpeed=this.speed;
    if(!isWalkHeight(next))this.waiting=false;
    this.clearance=next;
    // Velocity is a fraction of the current limit. A large slider movement
    // should accelerate through the existing throttle ramp, even at full stick.
    if(this.speed>previousSpeed)this.state.velocity*=previousSpeed/this.speed;
  }
  easeHeight(target,previousClearance,dt,terrainTime){
    const current=this.state.height;
    const pending=this.clearance-(this.easedClearance??previousClearance);
    if(Math.abs(pending)<.001){
      this.easedClearance=this.clearance;
      return ease(current,target,dt,terrainTime);
    }
    // Ease only the remaining slider movement faster. Discard any part
    // blocked by a roof or slope so it cannot pull the camera past the target.
    const gap=target-current;
    const change=clamp(pending,Math.min(0,gap),Math.max(0,gap));
    const response=this.walking?(gap>0 ? .09 : .22):Math.min(.44,.28+this.clearance/5000);
    const movement=ease(0,change,dt,response);
    this.easedClearance=this.clearance-change+movement;
    return ease(current,target-change,dt,terrainTime)+movement;
  }
  walkStep(dt,east,north){
    const s=this.state,ground=this.sampleGround(east,north);
    const roof=this.sampleRoof?this.sampleRoof(east,north):0;
    this.waiting=!Number.isFinite(ground)||!Number.isFinite(roof);
    if(this.waiting){s.velocity=0;return;}
    const previousClearance=s.height-(this.lastGround??ground);
    s.east=east;s.north=north;this.lastGround=ground;
    // The slider always measures from bare ground. Roofs only raise the floor.
    const buffer=clamp(previousClearance,2,Math.min(this.clearance,80));
    const floor=Math.max(ground+buffer,roof+roofMargin);
    const base=Math.max(ground+this.clearance,floor);
    let target=base;
    if(s.velocity>0){
      const speed=s.velocity*this.speed/3.6;
      const dx=Math.sin(s.heading),dy=Math.cos(s.heading);
      // At higher walk targets, anticipate terrain beyond the local roof grid.
      if(this.clearance>10)for(const seconds of [1,2,4,6]){
        const d=speed*seconds,ahead=this.sampleGround(east+dx*d,north+dy*d);
        if(Number.isFinite(ahead))target=Math.max(target,ahead+this.clearance-d*.18);
      }
      // Ramp up along the direction of travel only. Checking the local roof
      // grid avoids extra terrain queries and leaves parallel streets open.
      const reach=this.sampleRoof?Math.max(2,speed*1.1):0;
      const stride=Math.max(.2,reach/320);
      for(let d=stride;d<reach;d+=stride){
        const ahead=this.sampleRoof(east+dx*d,north+dy*d)+roofMargin;
        if(!(ahead>target))continue;
        const t=Math.min(1,(1-d/reach)/.7);
        target=Math.max(target,base+(ahead-base)*t*t*(3-2*t));
      }
    }
    // The hard minimum also covers starts on roofs and abrupt turns.
    s.height=Math.max(floor,this.easeHeight(target,previousClearance,dt,s.height>target ? .48 : .12));
  }
  followTerrain(dt) {
    const s=this.state, sample=(east,north)=>this.sampleGround(s.east+east,s.north+north);
    const measured=sample(0,0);
    const previousClearance=s.height-(this.lastGround??measured);
    if(Number.isFinite(measured))this.lastGround=measured;
    const ground=this.lastGround;if(!Number.isFinite(ground))return;
    const height=(east,north)=>{const value=sample(east,north);return Number.isFinite(value)?value:ground;};
    const h=this.clearance;
    const average=(ground+height(h,0)+height(-h,0)+height(0,h)+height(0,-h))/5;
    const buffer=Math.min(h,100);
    let target=Math.max(average+h,ground+buffer);
    const speed=s.velocity*this.speed/3.6;
    if(Math.abs(speed)>.1)for(const seconds of [1,2,4,6]) {
      const distance=speed*seconds;
      const ahead=height(Math.sin(s.heading)*distance,Math.cos(s.heading)*distance);
      target=Math.max(target,ahead+buffer-Math.abs(distance)*.18);
    }
    // Preserve the clearance already gained during takeoff, even below 80 m.
    const floor=clamp(previousClearance,2,Math.min(h,80));
    s.height=Math.min(20000,Math.max(ground+floor,this.easeHeight(target,previousClearance,dt,.7+h/1800)));
  }
  step(elapsed) {
    if(this.clearance===null) {
      const ground=this.sampleGround(this.state.east,this.state.north);
      if(!Number.isFinite(ground))return;
      this.lastGround=ground;this.setTargetHeight(this.state.height-ground);
    }
    const blend=flightBlend(this.clearance);
    // Bank from the first metre of flight. Roll eases in and out across takeoff.
    const maxBank=this.walking?0:radians(5+5*blend);
    let remaining=clamp(elapsed,0,.2);
    while(remaining>1e-8) {
      const dt=Math.min(remaining,1/60),s=this.state;
      // Automatic pitch: const previousEast=s.east,previousNorth=s.north,previousHeight=s.height;
      const throttle=clamp(this.y,0,1),motion=throttle>.02?throttle:Number(this.cruise);
      const throttleWalk=walkThrottle(motion);
      s.velocity=approach(s.velocity,throttleWalk+(motion-throttleWalk)*blend,dt/(.15+.2*blend));
      const steering=clamp(this.x,-1,1),previousTurn=s.turn;
      const walkTurn=walkSteering(steering);
      const desiredTurn=walkTurn+(steering-walkTurn)*blend;
      s.turn=blend===0?desiredTurn:approach(s.turn,desiredTurn,dt/blend);
      // Flight steering ramps over time. Use the average turn rate and
      // the heading halfway through the arc to avoid frame-dependent drift.
      const turn=s.turn+(previousTurn-s.turn)*.5*blend;
      const angle=turn*radians(30-10*blend)*dt;
      s.heading=(s.heading+angle+Math.PI*2)%(Math.PI*2);
      const direction=s.heading-angle*.5*blend;
      const distance=s.velocity*this.speed/3.6*dt;
      let east=s.east+Math.sin(direction)*distance,north=s.north+Math.cos(direction)*distance;
      if(this.bounds) {
        const [west,south,right,top]=this.bounds;
        const x=clamp(east,west,right),y=clamp(north,south,top);
        if(x!==east||y!==north) {
          east=x;north=y;s.velocity=0;s.turn=0;
          this.cruise=false;this.x=this.y=0;this.boundaryReached=true;
        }
      }
      if(this.walking)this.walkStep(dt,east,north);
      else{
        s.east=east;s.north=north;
        this.followTerrain(dt);
      }
      const targetRoll=s.turn*maxBank*Math.sign(s.velocity);
      s.roll=signedAngle(s.roll+signedAngle(targetRoll-s.roll)*-Math.expm1(-dt/.2));
      /* Automatic pitch disabled: the pitch selector now controls viewPitch.
      const horizontalDistance=Math.hypot(s.east-previousEast,s.north-previousNorth);
      const pathAngle=Math.atan2(s.height-previousHeight,Math.max(horizontalDistance,dt));
      const warmup=clamp(this.pitchHistorySeconds,0,1);
      const pitchOffset=s.velocity===0?0:clamp(pathAngle,0,radians(65))*warmup*warmup*(3-2*warmup);
      this.pitchHistorySeconds+=dt;
      s.pitch=Math.max(this.viewPitch,ease(s.pitch,this.viewPitch+pitchOffset,dt,.6));
      */
      s.pitch=clamp(this.viewPitch,MIN_PITCH,MAX_PITCH);
      remaining-=dt;
      if(this.boundaryReached)break;
    }
  }
}
