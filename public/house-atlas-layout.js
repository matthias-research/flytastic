import {SIZE,faceToAtlas} from './house-geometry.js';

// Half-open scan conversion works in Node and browsers, including concavities and holes.
export function rasterTriangle(points,visit,size=SIZE) {
  const minY=Math.max(0,Math.ceil(Math.min(...points.map(p=>p[1]))-.5)),maxY=Math.min(size-1,Math.ceil(Math.max(...points.map(p=>p[1]))-.5)-1);
  for(let y=minY;y<=maxY;y++) {
    const scan=y+.5,xs=[];
    for(let i=0;i<3;i++){const a=points[i],b=points[(i+1)%3];if(scan>=Math.min(a[1],b[1])&&scan<Math.max(a[1],b[1]))xs.push(a[0]+(scan-a[1])*(b[0]-a[0])/(b[1]-a[1]));}
    if(xs.length<2)continue;
    const start=Math.max(0,Math.ceil(Math.min(...xs)-.5)),end=Math.min(size-1,Math.ceil(Math.max(...xs)-.5)-1);
    for(let x=start;x<=end;x++)visit(x,y);
  }
}
export function validateAtlasLayout(house,{gutter=0}={}) {
  const owners=new Int32Array(SIZE*SIZE);owners.fill(-1);const counts=new Uint32Array(house.faces.length);let used=0;
  house.faces.forEach((face,id)=>{
    if(face.atlasTransform) {
      const m=face.atlasTransform;
      if(m.length!==6||!m.every(Number.isFinite)||Math.abs(m[0]*m[4]-m[1]*m[3])<1e-9)throw Error('Invalid atlas transform.');
      const a=Math.hypot(m[0],m[3]),b=Math.hypot(m[1],m[4]);
      if(Math.abs(m[0]*m[1]+m[3]*m[4])>a*b*.005||(Math.max(a,b)/Math.min(a,b)>1.02&&Math.abs(a-b)*Math.min(face.width,face.height)>1.5))throw Error('Atlas mapping stretches a face.');
    }
    for(const triangle of face.points) {
      const points=triangle.map(p=>faceToAtlas(face,p));
      if(points.some(p=>p.some(v=>!Number.isFinite(v)||v<-.01||v>SIZE+.01)))throw Error('UV face extends outside the atlas.');
      rasterTriangle(points,(x,y)=>{const at=y*SIZE+x,old=owners[at];if(old>=0&&old!==id)throw Error('UV faces overlap.');if(old<0){owners[at]=id;counts[id]++;used++;}});
    }
  });
  if(gutter) {
    const reserved=owners.slice();
    for(let y=0;y<SIZE;y++)for(let x=0;x<SIZE;x++) {
      const id=owners[y*SIZE+x];if(id<0)continue;
      if(x>0&&x<SIZE-1&&y>0&&y<SIZE-1&&owners[y*SIZE+x-1]===id&&owners[y*SIZE+x+1]===id&&owners[(y-1)*SIZE+x]===id&&owners[(y+1)*SIZE+x]===id)continue;
      for(let yy=Math.max(0,y-gutter);yy<=Math.min(SIZE-1,y+gutter);yy++)for(let xx=Math.max(0,x-gutter);xx<=Math.min(SIZE-1,x+gutter);xx++) {
        const at=yy*SIZE+xx,old=reserved[at];if(old>=0&&old!==id)throw Error('UV faces have insufficient padding.');reserved[at]=id;
      }
    }
  }
  return {coverage:used/(SIZE*SIZE),pixels:Array.from(counts)};
}
