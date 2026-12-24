import {geographic} from './near-detail-policy.js';
import {swissToWgs,wgsToSwiss} from './swiss-coordinates.js';
import {FLIGHT_HEIGHT} from './flight.js';

// Expand roof footprints slightly so the eye clears walls and thin eaves.
const size=512,bodyRadius=.4;
// Cover more ground per update at higher walking speeds.
export const walkCellSize=height=>height<=10 ? .25 : height<=30 ? 1 : 2;
export function walkRegion(east,north,cell=.25){
  const corners=[];
  const extent=size*cell/2+26;
  for(const dx of [-extent,extent])for(const dy of [-extent,extent])corners.push(swissToWgs(east+dx,north+dy));
  const lon=corners.map(p=>p[0]),lat=corners.map(p=>p[1]);
  return {id:'walk',bounds:[Math.min(...lon),Math.min(...lat),Math.max(...lon),Math.max(...lat)].map(v=>v*Math.PI/180)};
}

// Use the same ellipsoid and Swiss grid as the renderer. The original model
// vertices are Earth-centred Cartesian coordinates, in metres.
export function walkVertex(world){
  const [lon,lat]=geographic(world),phi=lat*Math.PI/180;
  const n=6378137/Math.sqrt(1-.0066943799901413165*Math.sin(phi)**2);
  return wgsToSwiss(lon,lat,Math.hypot(world[0],world[1])/Math.cos(phi)-n);
}

export function createWalkGrid(east,north,cell=.25){
  const radius=size*cell/2;
  const west=east-radius,south=north-radius,heights=new Float32Array(size*size);
  function fill(x0,y0,x1,y1,height,inside){
    const left=Math.max(0,Math.floor((x0-west)/cell)),right=Math.min(size-1,Math.floor((x1-west)/cell));
    const bottom=Math.max(0,Math.floor((y0-south)/cell)),top=Math.min(size-1,Math.floor((y1-south)/cell));
    for(let j=bottom;j<=top;j++)for(let i=left;i<=right;i++){
      const index=j*size+i;
      if(height>heights[index]&&inside(west+(i+.5)*cell,south+(j+.5)*cell))heights[index]=height;
    }
  }
  return {
    grid:{east,north,cell,heights},
    triangle(a,b,c){
      // Test the projected triangle against each cell, including vertical
      // walls and thin eaves. Keep the highest vertex as a conservative top.
      const x0=Math.min(a[0],b[0],c[0]),x1=Math.max(a[0],b[0],c[0]);
      const y0=Math.min(a[1],b[1],c[1]),y1=Math.max(a[1],b[1],c[1]);
      const margin=bodyRadius+cell/2;
      if(x1<west-margin||y1<south-margin||x0>west+2*radius+margin||y0>south+2*radius+margin)return;
      const winding=(b[0]-a[0])*(c[1]-a[1])<(b[1]-a[1])*(c[0]-a[0])?-1:1;
      const edges=[[a,b],[b,c],[c,a]].map(([p,q])=>{
        const dx=q[0]-p[0],dy=q[1]-p[1];
        const pad=cell/2*(Math.abs(dx)+Math.abs(dy))+bodyRadius*Math.hypot(dx,dy);
        return (x,y)=>winding*(dx*(y-p[1])-dy*(x-p[0]))>=-pad;
      });
      fill(x0-margin,y0-margin,x1+margin,y1+margin,Math.max(a[2],b[2],c[2]),(x,y)=>
        edges.every(test=>test(x,y)));
    },
  };
}

export function obstacleAt(grid,east,north){
  if(!grid)return;
  const {cell}=grid,radius=size*cell/2;
  const x=Math.floor((east-grid.east+radius)/cell),y=Math.floor((north-grid.north+radius)/cell);
  if(x>=0&&y>=0&&x<size&&y<size)return grid.heights[y*size+x];
}

export function createWalkSurface(workerFactory=()=>new Worker(new URL('./near-detail-worker.js',import.meta.url),{type:'module'})){
  // Each complete grid is 1 MiB. Keep the most recently used areas across
  // changes of height and never publish a partially decoded surface.
  const grids=[],capacity=6;
  let worker,pending,sequence=0,failure;
  function failed(message){
    failure={...pending,message,retryAt:performance.now()+5000};
    pending=undefined;
    console.warn('Walking surface unavailable',message);
  }
  function startWorker(){
    const instance=workerFactory();
    instance.onerror=e=>{
      if(worker!==instance)return;
      if(pending)failed(e.message);
      instance.terminate();worker=undefined;
    };
    instance.onmessage=({data})=>{
      if(data.type!=='walk'||!pending||pending.id!==data.id)return;
      if(data.error){failed(data.error);return;}
      grids.unshift(data.grid);
      if(grids.length>capacity)grids.pop();
      pending=undefined;
    };
    return instance;
  }
  function cancel(){
    if(pending)worker.postMessage({type:'cancelWalk'});
    pending=failure=undefined;
  }
  function suspend(){
    worker?.terminate();
    worker=pending=failure=undefined;
  }
  return {
    update(east,north,now,height,heading,speed,{ahead=height,braking=false}={}){
      // Keep the landing request through intermediate slider heights.
      // Only sustained walking needs a wider grid for high travel speeds.
      const flying=height>=FLIGHT_HEIGHT;
      const landing=flying||braking;
      const cell=landing ? .25 : walkCellSize(ahead),radius=size*cell/2;
      if(flying&&!braking&&speed>radius/2){cancel();return;}
      const dx=Math.sin(heading),dy=Math.cos(heading);
      if(flying&&braking){
        // Approximate the stopping point during the 0.35 s throttle ramp.
        // This prediction is only used for prefetch, never for collision checks.
        east+=dx*speed*.175;north+=dy*speed*.175;
      }
      const ready=grids.findIndex(grid=>{
        if(grid.cell!==cell)return false;
        const x=east-grid.east,y=north-grid.north;
        return Math.max(Math.abs(x),Math.abs(y))<radius*.6&&x*dx+y*dy<radius*.25;
      });
      if(ready>=0){
        if(ready>0)grids.unshift(grids.splice(ready,1)[0]);
        cancel();return;
      }
      // An old request or a failed download must not block a new landing.
      const relevant=job=>job?.cell===cell&&Math.abs(job.east-east)<radius&&Math.abs(job.north-north)<radius;
      if(relevant(pending)||(relevant(failure)&&now<failure.retryAt))return;
      failure=undefined;
      // Bias expanding grids forward on a climb. Keep the camera inside
      // the new grid even if the user brakes before it arrives.
      const expanding=grids[0]?.cell<cell&&speed>0;
      const lead=landing?0:expanding?radius/2:Math.min(speed,radius/2);
      pending={type:'walk',id:++sequence,east:Math.round(east+lead*dx),north:Math.round(north+lead*dy),cell};
      worker??=startWorker();
      worker.postMessage(pending);
    },
    sample(east,north){
      // Prefer precise street geometry even if a coarser grid completed later.
      let bestCell=Infinity,value;
      for(const grid of grids){
        if(grid.cell>=bestCell)continue;
        const sample=obstacleAt(grid,east,north);
        if(sample===undefined)continue;
        if(grid.cell===.25)return sample;
        bestCell=grid.cell;value=sample;
      }
      return value;
    },
    get error(){return failure?.message||'';},
    suspend,
    dispose(){suspend();grids.length=0;},
  };
}
