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
  if(house.version===4)return validateIndexedAtlas(house,gutter);
  const size=Math.min(house.size||SIZE,1024),ratio=size/(house.size||SIZE);gutter=Math.ceil(gutter*ratio);
  const owners=new Int32Array(size*size);owners.fill(-1);const counts=new Uint32Array(house.faces.length);let used=0;
  house.faces.forEach((face,id)=>{
    if(face.atlasTransform) {
      const m=face.atlasTransform;
      if(m.length!==6||!m.every(Number.isFinite)||Math.abs(m[0]*m[4]-m[1]*m[3])<1e-9)throw Error('Invalid atlas transform.');
      const a=Math.hypot(m[0],m[3]),b=Math.hypot(m[1],m[4]);
      if(Math.abs(m[0]*m[1]+m[3]*m[4])>a*b*.005||(Math.max(a,b)/Math.min(a,b)>1.02&&Math.abs(a-b)*ratio*Math.min(face.width,face.height)>1.5))throw Error('Atlas mapping stretches a face.');
    }
    for(const triangle of face.points) {
      const points=triangle.map(p=>faceToAtlas(face,p).map(v=>v*ratio));
      if(points.some(p=>p.some(v=>!Number.isFinite(v)||v<-.01||v>size+.01)))throw Error('UV face extends outside the atlas.');
      rasterTriangle(points,(x,y)=>{const at=y*size+x,old=owners[at];if(old>=0&&old!==id)throw Error('UV faces overlap.');if(old<0){owners[at]=id;counts[id]++;used++;}},size);
    }
  });
  if(gutter) {
    const reserved=owners.slice();
    for(let y=0;y<size;y++)for(let x=0;x<size;x++) {
      const id=owners[y*size+x];if(id<0)continue;
      if(x>0&&x<size-1&&y>0&&y<size-1&&owners[y*size+x-1]===id&&owners[y*size+x+1]===id&&owners[(y-1)*size+x]===id&&owners[(y+1)*size+x]===id)continue;
      for(let yy=Math.max(0,y-gutter);yy<=Math.min(size-1,y+gutter);yy++)for(let xx=Math.max(0,x-gutter);xx<=Math.min(size-1,x+gutter);xx++) {
        const at=yy*size+xx,old=reserved[at];if(old>=0&&old!==id)throw Error('UV faces have insufficient padding.');reserved[at]=id;
      }
    }
  }
  return {coverage:used/(size*size),pixels:Array.from(counts,v=>Math.round(v/(ratio*ratio)))};
}

function validateIndexedAtlas(house,gutter) {
  const size=Math.min(house.size,1024),ratio=size/house.size;
  const owners=new Int32Array(size*size);owners.fill(-1);
  const charts=new Int32Array(owners.length);charts.fill(-1);
  const counts=new Uint32Array(house.faces.length),faceOf=new Int32Array(house.mesh.length),overlaps=new Map();let used=0;
  house.faces.forEach((face,id)=>face.members.forEach(i=>faceOf[i]=id));
  for(let i=0;i<house.mesh.length;i++) {
    const points=house.uvIndices[i].map(j=>house.uvs[j].map(v=>v*ratio));
    if(points.some(p=>p.some(v=>!Number.isFinite(v)||v<-.01||v>size+.01)))throw Error('UV face extends outside the atlas.');
    const [a,b,c]=points;
    if(Math.abs((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]))<1e-12)throw Error('Degenerate UV triangle.');
    rasterTriangle(points,(x,y)=>{
      const at=y*size+x;
      if(owners[at]>=0&&owners[at]!==i){const old=owners[at];overlaps.set(`${old}:${i}`,[old,i]);}
      if(owners[at]<0){used++;counts[faceOf[i]]++;}
      owners[at]=i;charts[at]=house.uvCharts[i];
    },size);
  }
  if(overlaps.size)throw Object.assign(Error('UV faces overlap.'),{code:'UV_OVERLAP',triangles:[...overlaps.values()]});
  const reserved=charts.slice(),padding=Math.ceil(gutter*ratio);
  if(padding)for(let y=0;y<size;y++)for(let x=0;x<size;x++) {
    const chart=charts[y*size+x];if(chart<0)continue;
    if(x>0&&x<size-1&&y>0&&y<size-1&&charts[y*size+x-1]===chart&&charts[y*size+x+1]===chart&&charts[(y-1)*size+x]===chart&&charts[(y+1)*size+x]===chart)continue;
    for(let yy=Math.max(0,y-padding);yy<=Math.min(size-1,y+padding);yy++)for(let xx=Math.max(0,x-padding);xx<=Math.min(size-1,x+padding);xx++) {
      const at=yy*size+xx;if(reserved[at]>=0&&reserved[at]!==chart)throw Error('UV charts have insufficient padding.');reserved[at]=chart;
    }
  }
  return {coverage:used/(size*size),pixels:Array.from(counts,v=>Math.round(v/(ratio*ratio)))};
}
