import {barycentric} from './house-geometry.js';

export const SELECTION_BRUSH_RADIUS=20; // CSS pixels, independent of display density.
const cross=(a,b)=>a[0]*b[1]-a[1]*b[0];
const subtract=(a,b)=>[a[0]-b[0],a[1]-b[1]];
function closest(point,a,b) {
  const dx=b[0]-a[0],dy=b[1]-a[1],length=dx*dx+dy*dy;
  const t=length?Math.max(0,Math.min(1,((point[0]-a[0])*dx+(point[1]-a[1])*dy)/length)):0;
  const p=[a[0]+dx*t,a[1]+dy*t];return {point:p,t,distance:(point[0]-p[0])**2+(point[1]-p[1])**2};
}

// Index projected triangles, not just sampled rays: even a subpixel-wide border
// can intersect the brush. Exact reciprocal depth at each witness excludes
// surfaces hidden by other triangles of the building.
export function createFaceSelectionBrush(house,projection,{width,height}) {
  const [left,top,w,h]=projection.screenFrame,cellSize=32,columns=Math.ceil(width/cellSize),rows=Math.ceil(height/cellSize),cells=new Map();
  const faceOf=[];for(const face of house.faces)for(const i of face.members)faceOf[i]=face.id;
  const triangles=projection.triangles.map(t=>t.map(([x,y,z])=>[left+x*w,top+y*h,z]));
  const bounds=triangles.map(t=>[Math.min(...t.map(p=>p[0])),Math.min(...t.map(p=>p[1])),Math.max(...t.map(p=>p[0])),Math.max(...t.map(p=>p[1]))]);
  function visitCells(box,visit) {
    const x0=Math.max(0,Math.floor(box[0]/cellSize)),y0=Math.max(0,Math.floor(box[1]/cellSize));
    const x1=Math.min(columns-1,Math.floor(box[2]/cellSize)),y1=Math.min(rows-1,Math.floor(box[3]/cellSize));
    for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++)visit(y*columns+x);
  }
  bounds.forEach((box,i)=>visitCells(box,key=>{if(!cells.has(key))cells.set(key,[]);cells.get(key).push(i);}));
  function faceAt(point) {
    const [x,y]=point;if(x<0||y<0||x>=width||y>=height)return undefined;
    let depth=Infinity,face;
    for(const i of cells.get(Math.floor(y/cellSize)*columns+Math.floor(x/cellSize))||[]) {
      const weights=barycentric(triangles[i],point);if(!weights||Math.min(...weights)<-1e-8)continue;
      const z=1/weights.reduce((sum,v,j)=>sum+v/triangles[i][j][2],0);
      if(z<depth-1e-7){depth=z;face=faceOf[i];}
    }
    return face;
  }
  function query(from,to,radius=SELECTION_BRUSH_RADIUS) {
    const radius2=radius*radius,box=[Math.min(from[0],to[0])-radius,Math.min(from[1],to[1])-radius,Math.max(from[0],to[0])+radius,Math.max(from[1],to[1])+radius];
    const candidates=new Set(),hits=new Map();visitCells(box,key=>{for(const i of cells.get(key)||[])candidates.add(i);});
    function record(face,point) {
      if(face===undefined)return;const hit=closest(point,from,to),old=hits.get(face);
      if(!old||hit.t<old.t||(hit.t===old.t&&hit.distance<old.distance))hits.set(face,{t:hit.t,distance:hit.distance});
    }
    for(const i of candidates) {
      const b=bounds[i];if(b[2]<box[0]||b[0]>box[2]||b[3]<box[1]||b[1]>box[3])continue;
      const triangle=triangles[i],center=[0,1].map(k=>triangle.reduce((sum,p)=>sum+p[k],0)/3),witnesses=[...triangle,center];
      for(const p of [from,to]){const weights=barycentric(triangle,p);if(weights&&Math.min(...weights)>=0)witnesses.push(p);}
      for(let j=0;j<3;j++) {
        const a=triangle[j],b=triangle[(j+1)%3];
        witnesses.push(closest(from,a,b).point,closest(to,a,b).point);
        const direction=subtract(to,from),edge=subtract(b,a),det=cross(direction,edge);
        if(Math.abs(det)>1e-12){const delta=subtract(a,from),t=cross(delta,edge)/det,u=cross(delta,direction)/det;if(t>=0&&t<=1&&u>=0&&u<=1)witnesses.push([from[0]+direction[0]*t,from[1]+direction[1]*t]);}
      }
      for(const witness of witnesses) {
        // Nudge boundary witnesses into this triangle to resolve shared edges.
        const p=[0,1].map(k=>witness[k]+(center[k]-witness[k])*1e-5);
        if(closest(p,from,to).distance<=radius2+1e-6&&faceAt(p)===faceOf[i]){record(faceOf[i],p);break;}
      }
    }
    // Cover partially visible large surfaces inside the brush, even if their
    // vertices and nearest geometric witness happen to be occluded.
    for(let y=Math.max(0,Math.ceil(box[1]/4)*4);y<=Math.min(height-1,box[3]);y+=4)for(let x=Math.max(0,Math.ceil(box[0]/4)*4);x<=Math.min(width-1,box[2]);x+=4){const p=[x,y];if(closest(p,from,to).distance<=radius2)record(faceAt(p),p);}
    const ordered=[...hits].sort((a,b)=>a[1].t-b[1].t||a[1].distance-b[1].distance).map(([id])=>id);
    const firstFace=faceAt(from)||ordered[0];return {faces:ordered,firstFace};
  }
  return {query,faceAt};
}
