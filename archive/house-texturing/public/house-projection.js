import {sub,dot,cross,homography,project,faceBoundaryEdges} from './house-geometry.js';

export const PHOTO_FRAME=[[0,0],[1,0],[1,1],[0,1]];
export const FACING_THRESHOLD=-.15;
const unit=v=>v.map(x=>x/Math.hypot(...v));

// Rebase the shared transform using the actual left-view footprint in CSS
// pixels. Camera zoom and rotation change the mesh, never a panel-fit scale.
export function reframeProjectionHandles(handles,previousSize,nextSize) {
  if(!handles||![previousSize,nextSize].every(s=>Array.isArray(s)&&s.length===2&&s.every(v=>Number.isFinite(v)&&v>0)))throw Error('Invalid projection size.');
  const h=homography(PHOTO_FRAME,handles);
  const reframed=PHOTO_FRAME.map(([x,y])=>project(h,[.5+(x-.5)*nextSize[0]/previousSize[0],.5+(y-.5)*nextSize[1]/previousSize[1]]));
  homography(PHOTO_FRAME,reframed);return reframed;
}

// Camera coordinates use geographic/world axes, relative to the house origin.
export function projectHouse(house,camera) {
  const forward=unit(camera.direction),right=unit(cross(forward,camera.up)),up=cross(right,forward);
  const raw=p=>{const v=sub(p,camera.position),z=dot(v,forward);return [dot(v,right)/z,-dot(v,up)/z,z];};
  const triangles=house.mesh.map(t=>t.points.map(raw));
  if(triangles.some(t=>t.some(p=>p[2]<=.1)))return undefined;
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
  for(const t of triangles)for(const [x,y]of t){minX=Math.min(minX,x);minY=Math.min(minY,y);maxX=Math.max(maxX,x);maxY=Math.max(maxY,y);}
  const width=maxX-minX,height=maxY-minY;
  if(width<1e-8||height<1e-8)return undefined;
  const normalize=([x,y,z])=>[(x-minX)/width,(y-minY)/height,z];
  return {camera:{...camera,direction:forward},right,up,bounds:[minX,minY,width,height],triangles:triangles.map(t=>t.map(normalize)),point:p=>normalize(raw(p))};
}

export function faceWorldPoint(house,face,p) {
  const [a,b,c]=face.points[0],[wa,wb,wc]=house.mesh[face.members[0]].points;
  const x=p[0]-a[0],y=p[1]-a[1],bx=b[0]-a[0],by=b[1]-a[1],cx=c[0]-a[0],cy=c[1]-a[1],det=bx*cy-by*cx;
  const u=(x*cy-y*cx)/det,v=(bx*y-by*x)/det;
  return wa.map((n,i)=>n+u*(wb[i]-n)+v*(wc[i]-n));
}

export function facingFaces(house,projection,threshold=FACING_THRESHOLD) {
  return house.faces.filter(face=>{
    const [a,b,c]=house.mesh[face.members[0]].points,n=unit(cross(sub(b,a),sub(c,a)));
    return dot(n,projection.camera.direction)<threshold;
  });
}

export function projectedFaceFrame(house,face,projection) {
  return projectedSelectionFrame(house,face?[face.id]:[],projection);
}

export function projectedSelectionFrame(house,faceIds,projection) {
  if(!house||!projection)return undefined;
  const selected=new Set(faceIds);
  let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
  for(const face of house.faces)if(selected.has(face.id))for(const i of face.members)for(const [x,y]of projection.triangles[i]){x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);}
  if(!Number.isFinite(x0)||x1-x0<1e-7||y1-y0<1e-7)return undefined;
  return [[x0,y0],[x1,y0],[x1,y1],[x0,y1]];
}

// Rasterize the nearest building surface, including faces excluded by the angle
// threshold. Reciprocal depth interpolates correctly under perspective.
export function visibilityBuffer(projection,resolution=2048) {
  const depth=new Float32Array(resolution*resolution);depth.fill(Infinity);
  const owners=new Int32Array(depth.length);owners.fill(-1);const planes=[];
  for(const [index,triangle] of projection.triangles.entries()) {
    const [a,b,c]=triangle.map(([x,y,z])=>[x*resolution,y*resolution,z]);
    const det=(b[1]-c[1])*(a[0]-c[0])+(c[0]-b[0])*(a[1]-c[1]);if(Math.abs(det)<1e-9)continue;
    const ax=(b[1]-c[1])/det,ay=(c[0]-b[0])/det,bx=(c[1]-a[1])/det,by=(a[0]-c[0])/det;
    const dzA=1/a[2]-1/c[2],dzB=1/b[2]-1/c[2];
    planes[index]=[ax*dzA+bx*dzB,ay*dzA+by*dzB,1/c[2]-(ax*c[0]+ay*c[1])*dzA-(bx*c[0]+by*c[1])*dzB];
    const x0=Math.max(0,Math.floor(Math.min(a[0],b[0],c[0]))),x1=Math.min(resolution-1,Math.ceil(Math.max(a[0],b[0],c[0])));
    const y0=Math.max(0,Math.floor(Math.min(a[1],b[1],c[1]))),y1=Math.min(resolution-1,Math.ceil(Math.max(a[1],b[1],c[1])));
    for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++) {
      const u=((b[1]-c[1])*(x+.5-c[0])+(c[0]-b[0])*(y+.5-c[1]))/det;
      const v=((c[1]-a[1])*(x+.5-c[0])+(a[0]-c[0])*(y+.5-c[1]))/det,w=1-u-v;
      if(Math.min(u,v,w)<-1e-7)continue;
      const z=1/(u/a[2]+v/b[2]+w/c[2]),i=y*resolution+x;if(z<depth[i]){depth[i]=z;owners[i]=index;}
    }
  }
  return (p,radius=0)=>{
    const [x,y,z]=projection.point(p);
    if(z<=.1||x< -1e-8||y< -1e-8||x>1+1e-8||y>1+1e-8)return false;
    const ix=Math.max(0,Math.min(resolution-1,Math.floor(x*resolution))),iy=Math.max(0,Math.min(resolution-1,Math.floor(y*resolution)));
    // Evaluate the winning surface at the exact sample, avoiding speckles on
    // oblique walls from comparing against a neighboring pixel's depth.
    for(let dy=-radius;dy<=radius;dy++)for(let dx=-radius;dx<=radius;dx++){
      const px=ix+dx,py=iy+dy;if(px<0||py<0||px>=resolution||py>=resolution)continue;
      const plane=planes[owners[py*resolution+px]];if(!plane)continue;
      const nearest=1/(plane[0]*x*resolution+plane[1]*y*resolution+plane[2]);
      if(z<=nearest+.001)return true;
    }
    return false;
  };
}

const visibleEdgeCache=new WeakMap();
export function visibleProjectedEdges(house,projection,resolution=512,selectedFaceId) {
  let cached=visibleEdgeCache.get(projection);
  if(cached?.house!==house||cached.resolution!==resolution){cached={house,resolution,visible:visibilityBuffer(projection,resolution),groups:new Map()};visibleEdgeCache.set(projection,cached);}
  const group=selectedFaceId??'*';if(cached.groups.has(group))return cached.groups.get(group);
  const visible=cached.visible,unique=new Map(),edges=[];
  // Planar face boundaries contain roof ridges and wall corners, without the
  // triangulation diagonals. Grazing faces still provide alignment landmarks.
  for(const face of facingFaces(house,projection,0).filter(f=>selectedFaceId===undefined||f.id===selectedFaceId))for(const edge of faceBoundaryEdges(house,face)){
    const key=edge.world.map(p=>p.map(v=>Math.round(v*1e5)).join(',')).sort().join('|');
    unique.set(key,edge.world);
  }
  for(const [a,b]of unique.values()){
    const pa=projection.point(a),pb=projection.point(b);
    const steps=Math.max(1,Math.ceil(Math.hypot(pb[0]-pa[0],pb[1]-pa[1])*resolution*2));
    const point=t=>{const u=(t/pb[2])/((1-t)/pa[2]+t/pb[2]);return a.map((v,i)=>v+(b[i]-v)*u);};
    let start;
    for(let i=0;i<=steps;i++){
      const shown=i<steps&&visible(point((i+.5)/steps),1);
      if(shown&&start===undefined)start=i/steps;
      if(!shown&&start!==undefined){edges.push([projection.point(point(start)),projection.point(point(i/steps))]);start=undefined;}
    }
  }
  cached.groups.set(group,edges);return edges;
}

export function drawVisibleEdges(ctx,edges,transform,width=2,color='#ffd126') {
  ctx.save();ctx.lineJoin=ctx.lineCap='round';ctx.beginPath();
  for(const [a,b]of edges){const p=transform(a),q=transform(b);if(!p||!q||[...p,...q].some(v=>!Number.isFinite(v)))continue;ctx.moveTo(...p);ctx.lineTo(...q);}
  ctx.strokeStyle='#15252dcc';ctx.lineWidth=width+2;ctx.stroke();
  ctx.strokeStyle=color;ctx.lineWidth=width;ctx.stroke();ctx.restore();
}

export function projectedEdits(house,projection,handles,image,resolution=2048,selectedFaceId) {
  const multiple=Array.isArray(selectedFaceId)||selectedFaceId instanceof Set;
  const ids=multiple?new Set(selectedFaceId):undefined;
  const selected=house.faces.find(f=>f.id===selectedFaceId),frame=multiple||selectedFaceId===undefined?PHOTO_FRAME:projectedFaceFrame(house,selected,projection);
  if(!frame)throw Error('Choose a visible face before setting its texture.');
  const h=homography(PHOTO_FRAME,handles),visible=visibilityBuffer(projection,resolution),edits={};
  const inFrame=p=>[(p[0]-frame[0][0])/(frame[1][0]-frame[0][0]),(p[1]-frame[0][1])/(frame[3][1]-frame[0][1])];
  for(const face of facingFaces(house,projection).filter(f=>ids?ids.has(f.id):selectedFaceId===undefined||f.id===selectedFaceId)) {
    // Validate only the user's shared frame. A face's enclosing rectangle can
    // cross a perspective horizon outside its actual polygon; it is not an
    // alignment quadrilateral and must not reject an otherwise valid save.
    edits[face.id]={image,preserve:true,
      mapWorldPoint:p=>project(h,inFrame(projection.point(p))),worldVisible:visible,
      mapPoint:p=>project(h,inFrame(projection.point(faceWorldPoint(house,face,p)))),
      visible:p=>visible(faceWorldPoint(house,face,p))};
  }
  return edits;
}

// Union filled projected triangles before drawing the outer boundary. Internal
// roof/wall edges disappear and concave outlines and holes remain visible.
const silhouetteCanvases=new WeakMap();
export function drawSilhouette(ctx,triangles,transform,width=3) {
  let pair=silhouetteCanvases.get(ctx.canvas);
  if(!pair){pair=[document.createElement('canvas'),document.createElement('canvas')];silhouetteCanvases.set(ctx.canvas,pair);}
  const [mask,border]=pair;
  for(const canvas of pair){if(canvas.width!==ctx.canvas.width)canvas.width=ctx.canvas.width;if(canvas.height!==ctx.canvas.height)canvas.height=ctx.canvas.height;canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height);}
  const m=mask.getContext('2d');m.fillStyle='#ffd126';m.beginPath();
  for(const triangle of triangles){
    const t=triangle.map(transform),[a,b,c]=t;
    // Consistent winding unions overlapping front/back triangles without
    // leaving antialiased seams along internal roof and wall edges.
    if((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])<0)t.reverse();
    t.forEach((p,i)=>m[i?'lineTo':'moveTo'](...p));m.closePath();
  }
  m.fill();
  const b=border.getContext('2d');b.globalCompositeOperation='source-over';
  for(const [x,y]of [[-width,0],[width,0],[0,-width],[0,width]])b.drawImage(mask,x,y);
  b.globalCompositeOperation='destination-out';b.drawImage(mask,0,0);ctx.drawImage(border,0,0);
}
