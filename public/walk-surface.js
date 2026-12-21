import {geographic} from './near-detail-policy.js';
import {swissToWgs,wgsToSwiss} from './swiss-coordinates.js';

// Expand footprints by the walker's radius in the worker. Each movement
// substep at 50 km/h is at most 23.2 cm, below the width of one collision cell.
const size=512,cell=.25,radius=size*cell/2,bodyRadius=.4;
export function walkRegion(east,north){
  const corners=[];
  for(const dx of [-90,90])for(const dy of [-90,90])corners.push(swissToWgs(east+dx,north+dy));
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

export function createWalkGrid(east,north){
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
    grid:{east,north,heights},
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
  const x=Math.floor((east-grid.east+radius)/cell),y=Math.floor((north-grid.north+radius)/cell);
  if(x>=0&&y>=0&&x<size&&y<size)return grid.heights[y*size+x];
}

export function createWalkSurface(){
  const worker=new Worker(new URL('./near-detail-worker.js',import.meta.url),{type:'module'});
  let grid,pending=false,retryAt=0,error='';
  function failed(message){
    pending=false;retryAt=performance.now()+5000;error=message;
    console.warn('Walking surface unavailable',message);
  }
  worker.onerror=e=>failed(e.message);
  worker.onmessage=({data})=>{
    if(data.type!=='walk')return;
    if(data.error){failed(data.error);return;}
    grid=data.grid;pending=false;error='';
  };
  return {
    update(east,north,now){
      if(pending||now<retryAt||grid&&Math.max(Math.abs(east-grid.east),Math.abs(north-grid.north))<radius/2)return;
      pending=true;worker.postMessage({type:'walk',east:Math.round(east),north:Math.round(north)});
    },
    sample:(east,north)=>obstacleAt(grid,east,north),
    get error(){return error;},
    dispose(){worker.terminate();},
  };
}
