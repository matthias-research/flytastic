// Shared pointer/keyboard controls for flight, pitch and target clearance.
import { clamp,MIN_PITCH,MAX_PITCH,FLIGHT_HEIGHT,heightAtPosition,heightPosition,flightBlend } from './flight.js';

export function configureFlightControls({activate,brake,setHeight,setPitch}) {
  const byId=id=>document.getElementById(id),pad=byId('flight-pad'),stick=byId('flight-stick');
  let pointer,x=0,y=0,enabled=false,last;
  const range=element=>element.getBoundingClientRect().height*44/144;
  function vertical(id,min,max,step,pageStep,setValue,format) {
    const element=byId(`flight-${id}-pad`),knob=byId(`flight-${id}-stick`);let held,value=min,rising=false;
    const move=e=>{
      const rect=element.getBoundingClientRect(),travel=range(element);
      const t=clamp((rect.top+rect.height/2+travel-e.clientY)/(2*travel),0,1);
      // Make the flight threshold reachable with integer pointer coordinates.
      const next=id==='height'?heightAtPosition(Math.abs(t-.5)<.01 ? .5 : t):min+t*(max-min);
      rising=next>value;
      setValue(next);
    };
    element.addEventListener('pointerdown',e=>{
      if(!enabled||held!==undefined||e.button!==0)return;
      e.preventDefault();element.focus();held=e.pointerId;element.setPointerCapture(held);move(e);
    });
    element.addEventListener('pointermove',e=>{if(e.pointerId===held)move(e);});
    for(const event of ['pointerup','pointercancel','lostpointercapture'])element.addEventListener(event,e=>{if(e.pointerId===held)held=undefined;});
    element.addEventListener('keydown',e=>{
      if(!enabled||e.ctrlKey||e.metaKey||e.altKey)return;
      const changes={ArrowUp:step,ArrowRight:step,ArrowDown:-step,ArrowLeft:-step,PageUp:pageStep,PageDown:-pageStep};
      if(Object.hasOwn(changes,e.code)||e.code==='Home'||e.code==='End') {
        e.preventDefault();e.stopPropagation();
        let delta=changes[e.code];
        if(id==='height'&&Math.abs(delta)===pageStep){
          if(value>100)delta*=10;
          if(value<FLIGHT_HEIGHT)delta=Math.min(delta,FLIGHT_HEIGHT-value);
          if(value>FLIGHT_HEIGHT)delta=Math.max(delta,FLIGHT_HEIGHT-value);
        }
        value=clamp(e.code==='Home'?min:e.code==='End'?max:value+delta,min,max);
        setValue(value);
      }
    });
    return {
      get rising(){return held!==undefined&&rising;},
      enable(){element.setAttribute('aria-disabled','false');},
      reset(){if(held!==undefined&&element.hasPointerCapture(held))element.releasePointerCapture(held);held=undefined;},
      render(next){
        value=clamp(next,min,max);
        const t=id==='height'?heightPosition(value):(value-min)/(max-min);
        knob.style.transform=`translate(-50%,-50%) translateY(${-t*range(element)*2}px)`;
        element.setAttribute('aria-valuenow',String(Math.round(value)));element.setAttribute('aria-valuetext',format(value));
      },
    };
  }
  const height=vertical('height',2,2000,1,10,setHeight,v=>`${v} m`);
  const pitch=vertical('pitch',-60,60,1,10,v=>setPitch(v*Math.PI/180),v=>`${Math.round(v)} degrees pitch`);
  const move=e=>{
    const rect=pad.getBoundingClientRect(),travel=range(pad);
    x=clamp((e.clientX-rect.left-rect.width/2)/travel,-1,1);y=clamp((rect.top+rect.height/2+travel-e.clientY)/(travel*2),0,1);
    if(y<=.02)brake();
  };
  pad.addEventListener('pointerdown',e=>{
    if(!enabled||pointer!==undefined||e.button!==0)return;
    e.preventDefault();activate();pad.focus();pointer=e.pointerId;pad.setPointerCapture(pointer);move(e);
  });
  pad.addEventListener('pointermove',e=>{if(e.pointerId===pointer)move(e);});
  for(const event of ['pointerup','pointercancel','lostpointercapture'])pad.addEventListener(event,e=>{if(e.pointerId===pointer)pointer=undefined;});
  return {
    enable(){enabled=true;pad.setAttribute('aria-disabled','false');height.enable();pitch.enable();},
    reset(){if(pointer!==undefined&&pad.hasPointerCapture(pointer))pad.releasePointerCapture(pointer);pointer=undefined;x=y=0;height.reset();pitch.reset();},
    input(dt,targetHeight){
      if(pointer===undefined){
        const blend=flightBlend(targetHeight),decay=blend?Math.exp(-5*dt/blend):0;
        x*=decay;y*=decay;
      }
      return {x,y,held:pointer!==undefined,raising:height.rising};
    },
    render(status) {
      if(last&&last.x===status.x&&last.y===status.y&&last.pitch===status.pitch&&last.clearance===status.clearance)return;
      last=status;
      const travel=range(pad);
      stick.style.transform=`translate(-50%,-50%) translate(${status.x*travel}px,${-status.y*travel*2}px)`;
      height.render(status.clearance);pitch.render(clamp(status.pitch,MIN_PITCH,MAX_PITCH)*180/Math.PI);
    },
    resize(){last=undefined;},
  };
}
