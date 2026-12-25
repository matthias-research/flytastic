// Only explicit overrides travel with a link. The other settings stay local
// to the device opening it.
export const renderingControls=[
  ['renderOnDemand','render-on-demand'],
  ['reducedResolution','reduced-resolution'],
  ['ao','ambient-occlusion'],
  ['antialiasing','antialiasing'],
];

export function renderingSettings(params,mobile){
  const settings={renderOnDemand:mobile,reducedResolution:mobile,ao:!mobile,antialiasing:!mobile};
  for(const [key] of renderingControls){
    const value=params.get(key);
    if(value==='0'||value==='1')settings[key]=value==='1';
  }
  return settings;
}

export function scenePixelRatio(dpr,reduced){
  return reduced?Math.min(1,dpr*.75):Math.min(dpr,2);
}

// Both viewers are driven manually. Stop the whole animation loop when idle
// so flight, scenery and HUD updates sleep along with the GPU.
export function createFrameLoop(draw){
  let running=false,request,timer,deadline=Infinity,quietSince,quietFrames=0,resuming=true;
  function wake(){
    if(!running||document.hidden)return;
    quietSince=undefined;
    request??=requestAnimationFrame(tick);
  }
  function wakeAt(time){
    if(!running||!(time<deadline))return;
    clearTimeout(timer);deadline=time;
    timer=setTimeout(()=>{
      deadline=Infinity;
      // A scheduled slice of work (e.g. four roof picks) needs a visual
      // update, but must not keep restarting the interaction grace period.
      if(!running||document.hidden||request!==undefined)return;
      quietFrames=0;
      request=requestAnimationFrame(tick);
    },Math.max(0,time-performance.now()));
  }
  function tick(now){
    request=undefined;
    if(!running||document.hidden){resuming=true;return;}
    const busy=draw(now,resuming);
    resuming=false;
    if(busy)quietSince=undefined;
    else if(quietSince===undefined){quietSince=now;quietFrames=0;}
    // Give late uploads, label atlases and tree selection a final visual pass.
    if(busy||++quietFrames<3||now-quietSince<350)request??=requestAnimationFrame(tick);
    else resuming=true;
  }
  return {
    wake,wakeAt,
    get sleeping(){return running&&request===undefined;},
    start(){running=true;wake();},
    stop(){running=false;cancelAnimationFrame(request);clearTimeout(timer);},
  };
}
