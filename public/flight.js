// Adapted from Swiss Explorer's FlightController. Coordinates and heights are
// local Swiss-grid meters; heading/pitch/roll are radians, speed is km/h.
const radians=degrees=>degrees*Math.PI/180;
export const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
const approach=(value,target,amount)=>value+clamp(target-value,-amount,amount);
const ease=(value,target,dt,tau)=>value+(target-value)*-Math.expm1(-dt/tau);
const signedAngle=angle=>Math.atan2(Math.sin(angle),Math.cos(angle));
export const maximumFlightSpeed=clearance=>1000+clamp((clearance-100)/900,0,1)*4000;
export const MIN_PITCH=radians(-60),MAX_PITCH=radians(60);
export const maximumWalkSpeed=50;
const roofMargin=.25; // metres, just beyond the Walk camera's 15 cm near plane
// Reserve the lower half of the stick for normal walking up to 5 km/h.
export const walkThrottle=y=>y<=.5?y*.2:.1+1.8*(y-.5);
export const walkHeight=t=>t<=.5?2+16*t:10+180*(t-.5);
export const walkHeightPosition=h=>h<=10?(h-2)/16:.5+(h-10)/180;
const walkSteering=x=>Math.sign(x)*Math.max(0,(Math.abs(x)-.2)/.8);

export class FlightController {
  constructor(position,sampleGround=()=>0,bounds=null) {
    // Automatic pitch entry previously used pitch:Math.max(position.pitch,radians(-20)).
    this.state={...position,pitch:clamp(position.pitch??0,MIN_PITCH,MAX_PITCH),roll:signedAngle(position.roll??0),velocity:0,turn:0};
    this.sampleGround=sampleGround;this.bounds=bounds;
    this.clearance=null;this.lastGround=undefined;this.cruise=false;
    this.x=0;this.y=0;this.speedLimit=5000;this.viewPitch=this.state.pitch;
    // Automatic pitch state, retained for reference:
    // this.viewPitch=radians(-20);this.pitchHistorySeconds=0;
    this.boundaryReached=false;this.walking=false;this.waiting=false;
  }
  get speed(){return this.walking?maximumWalkSpeed:Math.min(this.speedLimit,maximumFlightSpeed(this.state.height-(this.lastGround??this.state.height)));}
  setWalk(enabled,height,sampleRoof){
    this.walking=enabled;this.sampleRoof=sampleRoof;
    this.clearance=enabled?clamp(height,2,100):clamp(height,100,2000);
    this.cruise=false;this.waiting=false;this.state.velocity=this.state.turn=this.x=this.y=0;
    this.state.roll=0;this.returning=!enabled;
  }
  walkStep(dt,east,north){
    const s=this.state,ground=this.sampleGround(east,north);
    const roof=this.sampleRoof?this.sampleRoof(east,north):0;
    this.waiting=!Number.isFinite(ground)||!Number.isFinite(roof);
    if(this.waiting){s.velocity=0;return;}
    s.east=east;s.north=north;this.lastGround=ground;
    // The slider always measures from bare ground. Roofs only raise the floor.
    const floor=Math.max(ground+2,roof+roofMargin);
    const base=Math.max(ground+this.clearance,floor);
    let target=base;
    if(this.sampleRoof&&s.velocity>0){
      // Ramp up along the direction of travel only. Checking the local roof
      // grid avoids extra terrain queries and leaves parallel streets open.
      const reach=Math.max(2,s.velocity*this.speed/3.6*1.1);
      const dx=Math.sin(s.heading),dy=Math.cos(s.heading);
      for(let d=.2;d<reach;d+=.2){
        const ahead=this.sampleRoof(east+dx*d,north+dy*d)+roofMargin;
        if(!(ahead>target))continue;
        const t=Math.min(1,(1-d/reach)/.7);
        target=Math.max(target,base+(ahead-base)*t*t*(3-2*t));
      }
    }
    // The hard minimum also covers starts on roofs and abrupt turns.
    s.height=Math.max(floor,ease(s.height,target,dt,s.height>target ? .48 : .12));
  }
  followTerrain(dt) {
    const s=this.state, sample=(east,north)=>this.sampleGround(s.east+east,s.north+north);
    const measured=sample(0,0);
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
    if(this.returning&&s.height>=ground+80)this.returning=false;
    s.height=Math.min(20000,Math.max(ground+(this.returning?2:Math.min(h,80)),ease(s.height,target,dt,.7+h/1800)));
  }
  step(elapsed) {
    if(this.clearance===null) {
      const ground=this.sampleGround(this.state.east,this.state.north);
      if(!Number.isFinite(ground))return;
      this.lastGround=ground;this.clearance=Math.max(1,this.state.height-ground);
    }
    let remaining=clamp(elapsed,0,.2);
    while(remaining>1e-8) {
      const dt=Math.min(remaining,1/60),s=this.state;
      // Automatic pitch: const previousEast=s.east,previousNorth=s.north,previousHeight=s.height;
      const throttle=clamp(this.y,0,1),motion=throttle>.02?throttle:Number(this.cruise);
      s.velocity=approach(s.velocity,this.walking?walkThrottle(motion):motion,dt/(this.walking ? .15 : .35));
      const steering=clamp(this.x,-1,1),previousTurn=s.turn;
      s.turn=this.walking?walkSteering(steering):approach(s.turn,steering,dt);
      // Flight steering ramps over time. Use the average turn rate and
      // the heading halfway through the arc to avoid frame-dependent drift.
      const turn=this.walking?s.turn:(previousTurn+s.turn)*.5;
      const angle=turn*radians(this.walking?30:20)*dt;
      s.heading=(s.heading+angle+Math.PI*2)%(Math.PI*2);
      const direction=this.walking?s.heading:s.heading-angle*.5;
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
        const targetRoll=s.turn*radians(10)*Math.sign(s.velocity);
        s.roll=signedAngle(s.roll+signedAngle(targetRoll-s.roll)*-Math.expm1(-dt/.2));
        this.followTerrain(dt);
      }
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
