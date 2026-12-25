import {wgsToSwiss} from './swiss-coordinates.js';
import {overlaps} from './overlay-layout.js';

// Positions and distances along a route use the camera's Swiss-grid kilometres.
const ranges={motorway:10,primary:7,secondary:4.5,local:1.4,tunnels:9};
const priority={motorway:0,primary:.12,secondary:.28,local:.48,tunnels:-.3};
const endpoint=p=>p.longitude+','+p.latitude;

export function buildLabelRoutes(layer,ways){
  const named=new Map(),routes=[];
  for(const {tags,coordinates} of ways){
    const name=(layer==='tunnels'?tags['tunnel:name']||tags.name:tags.name||(layer==='motorway'?tags.ref:''))?.trim();
    if(!name)continue;
    const points=[];
    for(let i=0;i<coordinates.length;i+=2){
      const longitude=coordinates[i],latitude=coordinates[i+1],[x,y]=wgsToSwiss(longitude,latitude);
      points.push({longitude,latitude,x:x/1000,y:y/1000});
    }
    if(!named.has(name))named.set(name,[]);
    named.get(name).push(points);
  }
  for(const [name,parts] of named){
    // Join either orientation at unambiguous endpoints only. Never interpolate
    // across a fork, a parallel carriageway or a gap between namesakes.
    const ends=new Map(),used=new Set();
    for(const part of parts)for(const key of [endpoint(part[0]),endpoint(part.at(-1))]){
      if(!ends.has(key))ends.set(key,[]);
      ends.get(key).push(part);
    }
    for(const part of parts){
      if(used.has(part))continue;
      used.add(part);
      const points=part.slice();
      for(let side=0;side<2;side++){
        while(true){
          const key=endpoint(points.at(-1)),neighbors=ends.get(key);
          if(neighbors.length!==2)break;
          const next=neighbors.find(p=>!used.has(p));
          if(!next)break;
          used.add(next);
          const forward=endpoint(next[0])===key;
          for(let i=1;i<next.length;i++)points.push(forward?next[i]:next[next.length-1-i]);
        }
        points.reverse();
      }
      let length=0;
      for(let i=0;i<points.length;i++){
        const p=points[i],prev=points[i-1];
        if(prev)length+=Math.hypot(p.x-prev.x,p.y-prev.y);
        p.distance=length;
      }
      if(length>0)routes.push({name,layer,points,length,range:Math.min(ranges[layer],.55+length*25)});
    }
  }
  return routes;
}

export function routePoint(route,distance){
  const {points}=route;
  let lo=0,hi=points.length-1;
  while(hi-lo>1){
    const mid=(lo+hi)>>1;
    if(points[mid].distance<distance)lo=mid;else hi=mid;
  }
  const a=points[lo],b=points[hi],t=(distance-a.distance)/(b.distance-a.distance||1);
  return {longitude:a.longitude+(b.longitude-a.longitude)*t,latitude:a.latitude+(b.latitude-a.latitude)*t};
}

// Keep alternatives along the arc so that a hidden bend or a busy junction
// doesn't eliminate an entire road. The best point can lie between OSM nodes.
function candidates(groups,state,focus,pins,recenter,maxDistance){
  const [cx,,z]=state.eye,cy=-z,dx=focus[0]-cx,dy=-focus[2]-cy;
  const depth=Math.max(.25,Math.hypot(dx,dy));
  const result=[];
  for(const routes of groups)for(const route of routes){
    const {points,length,layer,name}=route;
    if(pins.has(name))continue;
    // At a shallow angle the screen centre can be kilometres beyond the
    // useful part of the road. Aim inside the limit to leave room to pan.
    const range=Math.min(route.range,maxDistance);
    const scale=Math.min(1,.65*range/depth),tx=dx*scale,ty=dy*scale;
    const span=Math.max(.12,Math.min(.65,depth*scale*.25));
    const bins=Math.ceil(length/span),step=length/bins;
    // Leave space at junctions and tunnel portals. Short streets get one
    // stable midpoint even when it falls just on a geometry vertex.
    const margin=length<=.12?length/2:Math.min(.05,length*.2);
    let best;
    function consider(x,y,distance,bin){
      const ex=x-cx,ey=y-cy,r=Math.hypot(ex,ey);
      if(r>range)return;
      const offset=Math.hypot(ex-tx,ey-ty);
      const score=offset/(depth*scale)+priority[layer]-(recenter.has(name)?1:0);
      if(!best||best.bin!==bin){
        if(best)result.push(best);
        best={group:routes,route,distance,score,bin,x,y};
      }else if(score<best.score){best.distance=distance;best.score=score;best.x=x;best.y=y;}
    }
    for(let i=1;i<points.length;i++){
      const a=points[i-1],b=points[i],size=b.distance-a.distance;
      if(!size)continue;
      const vx=b.x-a.x,vy=b.y-a.y;
      const nearest=a.distance+((cx+tx-a.x)*vx+(cy+ty-a.y)*vy)/size;
      for(let bin=Math.floor(a.distance/step);bin<bins&&bin*step<b.distance;bin++){
        const start=Math.max(margin,a.distance,bin*step),end=Math.min(length-margin,b.distance,(bin+1)*step);
        if(start>end)continue;
        const distance=Math.max(start,Math.min(end,nearest));
        const t=(distance-a.distance)/size;
        consider(a.x+vx*t,a.y+vy*t,distance,bin);
      }
    }
    if(best)result.push(best);
  }
  return result.sort((a,b)=>a.score-b.score);
}

function anchor(renderer,item,state,width,height,maxDistance){
  const {p,route,x,y}=item,ground=renderer.labelGround(p);
  const [east,altitude,negativeNorth]=state.eye;
  if(!Number.isFinite(ground)||Math.hypot(x-east,y+negativeNorth,ground-altitude)>Math.min(route.range,maxDistance))return;
  const pixel=renderer.projectLabel(p,ground,state);
  if(!pixel||pixel.x<width*.1||pixel.x>width*.9||pixel.y<height*.1||pixel.y>height*.9)return;
  return {ground,pixel};
}

function place(pixel,width,height,textWidth,blocked){
  const half=textWidth/2+9,x=pixel.x,y=pixel.y;
  const box={left:x-half,right:x+half,top:y-42,bottom:y+6};
  if(box.left<0||box.right>width||box.top<0||box.bottom>height||blocked.some(b=>overlaps(box,b)))return;
  return box;
}

function routeStyle(ctx){
  ctx.font='600 12px "Segoe UI",sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';
}

function draw(ctx,pixel,item){
  const {x,y}=pixel,tunnel=item.route.layer==='tunnels';
  const color=tunnel?'#c9dcff':item.route.layer==='motorway'?'#ffbd87':'#fff';
  ctx.beginPath();ctx.moveTo(x,y-18);ctx.lineTo(x,y);
  ctx.strokeStyle='#152331';ctx.lineWidth=3;ctx.stroke();
  ctx.strokeStyle=color;ctx.lineWidth=1;ctx.stroke();
  ctx.beginPath();ctx.arc(x,y,3,0,2*Math.PI);
  ctx.strokeStyle='#152331';ctx.lineWidth=2;ctx.stroke();ctx.fillStyle=color;ctx.fill();
  ctx.beginPath();ctx.roundRect(x-item.width/2-5,y-38,item.width+10,20,5);
  ctx.fillStyle=tunnel?'rgba(28,46,78,.9)':'rgba(20,30,40,.8)';ctx.fill();
  ctx.fillStyle=color;ctx.fillText(item.text,x,y-28);
}

export function createRouteLabels(renderer){
  const pins=new Map();
  let active=[],next=0,deferred=false;
  // Finish a throttled search once after motion stops, then keep the result.
  frame.due=now=>deferred&&now>=next;
  return frame;
  function frame(ctx,state,now,width,height,blocked,limit,clearance=0){
    deferred=false;
    const groups=renderer.labelRoutes;
    if(!groups?.length){pins.clear();active=[];return [];}
    ctx.save();routeStyle(ctx);
    const cap=Math.min(limit,Math.max(3,Math.min(12,Math.floor(width*height/75000))));
    // Use the same 3D limit for new and pinned labels. Allow a wider view
    // when zoomed out, still respecting each road's own visibility range.
    const maxDistance=Math.max(1.5,3*clearance);
    const changed=active.length!==groups.length||groups.some((g,i)=>g!==active[i]);
    active=groups;
    const shown=[],recenter=new Set();
    // Newly loaded layers get a chance to compete for the limited space.
    // Reuse existing pins if their names are selected again.
    const retained=changed?new Map():undefined;
    function display(item,a){
      const box=place(a.pixel,width,height,item.width,blocked);
      if(!box||!renderer.labelVisible(item.p,a.ground,state))return false;
      blocked.push(box);
      if(renderer.walkLabels){
        // Move the cached image with the pin, including its line and dot.
        const id='route/'+item.route.layer+'/'+item.text;
        renderer.walkLabels.place(id,item.p,a.ground,Math.ceil(box.right-box.left),48,6,(pen,x,y)=>{
          routeStyle(pen);draw(pen,{x,y},item);
        });
      }else draw(ctx,a.pixel,item);
      shown.push({name:item.route.name,layer:item.route.layer,...item.p});
      return true;
    }
    // Keep the exact geographic point even if another label or a panel
    // briefly covers it. A boundary crossing frees it in this same frame.
    for(const [name,item] of pins){
      if(changed&&!groups.includes(item.group)){pins.delete(name);continue;}
      const a=anchor(renderer,item,state,width,height,maxDistance);
      if(!a){pins.delete(name);recenter.add(name);continue;}
      if(changed){retained.set(name,item);pins.delete(name);continue;}
      if(shown.length<cap)display(item,a);
    }
    deferred=pins.size<cap&&now<next&&!changed&&!recenter.size;
    if(pins.size<cap&&!deferred){
      next=now+160;
      const [x,h,z]=state.eye;
      // At a shallow pitch the centre ray can hit a distant mountain. Use
      // the nearer foreground instead of chasing the horizon along the road.
      let focus=renderer.pickTerrain(width*.5,height*.5);
      if(!focus||Math.hypot(focus[0]-x,focus[2]-z)>4)focus=renderer.pickTerrain(width*.5,height*.7)??focus;
      focus??=[x+Math.sin(state.yaw),h,z-Math.cos(state.yaw)];
      let checks=0;
      for(const {group,route,distance,x,y} of candidates(groups,state,focus,pins,recenter,maxDistance).slice(0,120)){
        if(pins.size>=cap||checks>=24)break;
        if(pins.has(route.name))continue;
        const item=retained?.get(route.name)??{group,route,x,y,p:routePoint(route,distance)};
        const a=anchor(renderer,item,state,width,height,maxDistance);
        if(!a)continue;
        item.text=item.route.layer==='tunnels'&&!/tunnel/i.test(route.name)?'Tunnel · '+route.name:route.name;
        item.width=ctx.measureText(item.text).width;
        checks++;
        if(!display(item,a))continue;
        pins.set(route.name,item);
      }
    }
    ctx.restore();
    return shown;
  };
}
