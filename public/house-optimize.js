import {prepareHouse,triangleSignature,faceToAtlas,cross,sub,dot,PACK_SIZE as SIZE,resizeHouse} from './house-geometry.js';
import {validateAtlasLayout} from './house-atlas-layout.js';

const unit=v=>{const n=Math.hypot(...v);return v.map(x=>x/n);};
const area=t=>Math.hypot(...cross(sub(t[1],t[0]),sub(t[2],t[0])))/2;
function bounds(triangles,indices) {
  const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
  for(const i of indices)for(const p of triangles[i].points)p.forEach((v,j)=>{lo[j]=Math.min(lo[j],v);hi[j]=Math.max(hi[j],v);});return {lo,hi};
}
function bvh(triangles,indices) {
  const node=bounds(triangles,indices);if(indices.length<=8)return {...node,indices};
  const axis=[0,1,2].sort((a,b)=>(node.hi[b]-node.lo[b])-(node.hi[a]-node.lo[a]))[0];
  indices.sort((a,b)=>triangles[a].points.reduce((s,p)=>s+p[axis],0)-triangles[b].points.reduce((s,p)=>s+p[axis],0));const mid=indices.length>>1;
  return {...node,left:bvh(triangles,indices.slice(0,mid)),right:bvh(triangles,indices.slice(mid))};
}
function blocked(node,mesh,faceOf,face,origin,direction,distance) {
  let lo=.015,hi=distance-.015;
  for(let i=0;i<3;i++) {
    if(Math.abs(direction[i])<1e-12){if(origin[i]<node.lo[i]||origin[i]>node.hi[i])return false;continue;}
    let a=(node.lo[i]-origin[i])/direction[i],b=(node.hi[i]-origin[i])/direction[i];if(a>b)[a,b]=[b,a];lo=Math.max(lo,a);hi=Math.min(hi,b);if(lo>hi)return false;
  }
  if(node.left)return blocked(node.left,mesh,faceOf,face,origin,direction,distance)||blocked(node.right,mesh,faceOf,face,origin,direction,distance);
  for(const i of node.indices) {
    if(faceOf[i]===face)continue;
    const [a,b,c]=mesh[i].points,e1=sub(b,a),e2=sub(c,a),p=cross(direction,e2),det=dot(e1,p);if(Math.abs(det)<1e-10)continue;
    const t=sub(origin,a),u=dot(t,p)/det;if(u<0||u>1)continue;const q=cross(t,e1),v=dot(direction,q)/det;if(v<0||u+v>1)continue;
    const hit=dot(e2,q)/det;if(hit>.015&&hit<distance-.015)return true;
  }return false;
}
function prioritize(house) {
  const mesh=house.mesh,all=mesh.map((_,i)=>i),tree=bvh(mesh,all),box=bounds(mesh,all),center=box.lo.map((v,i)=>(v+box.hi[i])/2),radius=Math.max(1,Math.hypot(...sub(box.hi,box.lo))/2);
  const up=unit([house.origin[0],house.origin[1],house.origin[2]/(1-.0066943799901413165)]),east=unit(cross([0,0,1],up)),north=cross(up,east);let floor=Infinity;
  for(const t of mesh)for(const p of t.points)floor=Math.min(floor,dot(sub(p,center),up));
  const cameras=[];
  for(const elevation of [floor+1.7,0,radius*.8,radius*2])for(let a=0;a<16;a++)cameras.push(center.map((v,i)=>v+radius*3*(east[i]*Math.cos(a*Math.PI/8)+north[i]*Math.sin(a*Math.PI/8))+up[i]*elevation));
  const faceOf=new Int32Array(mesh.length);house.faces.forEach((f,id)=>f.members.forEach(i=>faceOf[i]=id));
  house.faces.forEach((face,id)=>{
    const members=[...face.members].sort((a,b)=>area(mesh[b].points)-area(mesh[a].points)).slice(0,6);let visible=0,total=0;
    for(const i of members)for(const weights of [[1/3,1/3,1/3],[.8,.1,.1],[.1,.8,.1],[.1,.1,.8]]) {
      const p=[0,1,2].map(k=>mesh[i].points.reduce((s,v,j)=>s+v[k]*weights[j],0));total++;
      if(cameras.some(camera=>{const delta=sub(camera,p),distance=Math.hypot(...delta);return !blocked(tree,mesh,faceOf,id,p,delta.map(v=>v/distance),distance);}))visible++;
    }
    const t=mesh[face.members[0]].points,n=unit(cross(sub(t[1],t[0]),sub(t[2],t[0]))),upright=Math.abs(dot(n,up))<.3;
    face.visibility=visible/Math.max(1,total);face.priority=visible?(upright?'wall':'roof'):'hidden';
    // Undersides with only a small exposed rim retain a small, editable island.
    face.densityWeight=visible?(upright?1.2:.25+.6*face.visibility):.12;
    face.area=face.points.reduce((sum,t)=>sum+Math.abs((t[1][0]-t[0][0])*(t[2][1]-t[0][1])-(t[1][1]-t[0][1])*(t[2][0]-t[0][0]))/2,0);
  });
}
function inputMesh(face) {
  const uv=[],indices=[],map=new Map(),epsilon=Math.min(.015,face.width*.01,face.height*.01);
  for(const t of face.points)for(const p of t) {
    const cell=p.map(v=>Math.floor(v/epsilon));let i;
    for(let y=-1;y<=1&&i===undefined;y++)for(let x=-1;x<=1&&i===undefined;x++)for(const candidate of map.get(`${cell[0]+x},${cell[1]+y}`)||[])if(Math.hypot(uv[candidate*2]-p[0],uv[candidate*2+1]-p[1])<=epsilon){i=candidate;break;}
    if(i===undefined){i=uv.length/2;const key=cell.join(',');if(!map.has(key))map.set(key,[]);map.get(key).push(i);uv.push(...p);}indices.push(i);
  }
  return {points:uv,uvs:new Float32Array(uv.map(v=>v*face.densityWeight)),indices:new Uint32Array(indices)};
}
function transform(input,output) {
  const at=new Map(output.vertices.map(v=>[v.xref,v.uv]));
  let ids,largest=-1;
  for(let i=0;i<input.indices.length;i+=3){const candidate=Array.from(input.indices.slice(i,i+3)),[a,b,c]=candidate.map(j=>input.points.slice(j*2,j*2+2)),area=Math.abs((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]));if(area>largest){largest=area;ids=candidate;}}
  const [p,q,r]=ids.map(i=>input.points.slice(i*2,i*2+2)),[a,b,c]=ids.map(i=>at.get(i));
  const u=sub(q,p),v=sub(r,p),det=u[0]*v[1]-u[1]*v[0];if(Math.abs(det)<1e-10)throw Error('Degenerate face chart.');
  const coefficients=k=>{const x=((b[k]-a[k])*v[1]-(c[k]-a[k])*u[1])/det,y=(u[0]*(c[k]-a[k])-v[0]*(b[k]-a[k]))/det;return [x,y,a[k]-x*p[0]-y*p[1]];};
  const matrix=[...coefficients(0),...coefficients(1)];
  for(const [i,uv]of at){const p=input.points.slice(i*2,i*2+2),pred=[matrix[0]*p[0]+matrix[1]*p[1]+matrix[2],matrix[3]*p[0]+matrix[4]*p[1]+matrix[5]];if(Math.hypot(...sub(pred,uv))>.08)throw Error(`Packer split or distorted a planar face (${Math.hypot(...sub(pred,uv)).toFixed(3)} px; input ${input.points.length/2}, output ${output.vertexCount}, point ${i}).`);}
  return matrix;
}
let moduleReady;
export async function optimizeHouse(triangles,{budgetMs=12000,progress=()=>{},createXAtlas}={}) {
  const started=Date.now(),seen=new Set(),clean=[];
  for(const t of triangles){const key=triangleSignature(t);if(!seen.has(key)){seen.add(key);clean.push(t);}}
  progress('Recovering clean planar faces');const house=prepareHouse(clean,SIZE);house.version=3;house.gutter=3;
  progress('Finding exposed walls and roof surfaces');prioritize(house);
  const x=await(moduleReady||=createXAtlas({print:()=>{},printErr:()=>{}})),atlas=x.createAtlas(),inputs=house.faces.map(inputMesh);
  let best,attempts=0,deadline=Date.now()+budgetMs,lastFailure='';
  try {
    // One UV mesh avoids xatlas treating repeated temporary WASM buffer addresses
    // as instances. Distinct material IDs preserve each editable planar chart.
    const uvs=[],indices=[],materials=[];
    inputs.forEach((input,id)=>{input.offset=uvs.length/2;uvs.push(...input.uvs);for(const i of input.indices)indices.push(i+input.offset);for(let i=0;i<input.indices.length/3;i++)materials.push(id);});
    const error=atlas.addUvMesh({uvs:new Float32Array(uvs),indices:new Uint32Array(indices),faceMaterialData:new Uint32Array(materials)});if(error!==0)throw Error(`Could not add UV faces (${error}).`);
    atlas.computeCharts();
    const initial=Math.sqrt(SIZE*SIZE*.8/house.faces.reduce((s,f)=>s+f.area*f.densityWeight**2,0));
    function attempt(scale,axis) {
      attempts++;progress(`Packing face shapes · attempt ${attempts}`);
      const refining=Boolean(best);
      let cancelled=false;atlas.setProgressCallback(()=>{if(refining&&Date.now()>=deadline)cancelled=true;return !cancelled;});
      // Heuristic placement retains polygon packing and rotation without the
      // exhaustive pixel-position search that made first opening take seconds.
      atlas.packCharts({resolution:SIZE,texelsPerUnit:scale,padding:6,bilinear:true,blockAlign:false,bruteForce:false,rotateCharts:true,rotateChartsToAxis:axis});
      if(cancelled||atlas.atlasCount!==1||atlas.width!==SIZE||atlas.height!==SIZE)return false;
      try {
      const candidate=structuredClone(house);
      const packed=atlas.getMesh(0);
      for(let i=0;i<candidate.faces.length;i++) {
        const face=candidate.faces[i],input=inputs[i],vertices=packed.vertices.filter(v=>v.xref>=input.offset&&v.xref<input.offset+input.points.length/2).map(v=>({...v,xref:v.xref-input.offset})),mesh={vertices,vertexCount:vertices.length};
        if(new Set(vertices.map(v=>v.chartIndex)).size!==1||vertices.some(v=>v.atlasIndex!==0)){lastFailure=`${face.id} has disconnected UV charts`;return false;}
        face.atlasTransform=transform(inputs[i],mesh);
        const lo=[Infinity,Infinity],hi=[-Infinity,-Infinity];
        for(const t of face.points)for(const p of t){const q=faceToAtlas(face,p);for(let j=0;j<2;j++){lo[j]=Math.min(lo[j],q[j]);hi[j]=Math.max(hi[j],q[j]);}}
        for(let j=0;j<2;j++){lo[j]=Math.max(0,Math.floor(lo[j]));hi[j]=Math.min(SIZE,Math.ceil(hi[j]));}
        face.rect={x:lo[0],y:lo[1],w:Math.max(1,hi[0]-lo[0]),h:Math.max(1,hi[1]-lo[1])};
      }
      const metrics=validateAtlasLayout(candidate,{gutter:3});
      if(!best||scale>best.scale)best={scale,house:candidate,metrics};return true;
      }catch(e){lastFailure=e.message;return false;}
    }
    let lower=initial;
    while(!attempt(lower,false)){lower*=.75;if(lower<initial/100)throw Error(`Could not pack a single building atlas: ${lastFailure}`);}
    for(const axis of [false,true]) {
      let lo=lower*.95,hi=initial*1.8;
      for(let i=0;i<9&&Date.now()<deadline;i++){const mid=(lo+hi)/2;if(attempt(mid,axis))lo=mid;else hi=mid;}
    }
    if(!best)throw Error('No valid UV layout found.');
    const result=best.house;
    result.optimization={algorithm:'xatlas-0.2.0',packingMode:'heuristic',inputTriangles:triangles.length,uniqueTriangles:clean.length,removedDuplicates:triangles.length-clean.length,
      coverage:best.metrics.coverage,texelsPerMetre:best.scale,attempts,elapsedMs:Date.now()-started,hiddenFaces:result.faces.filter(f=>f.priority==='hidden').length,
      wallPixels:result.faces.filter(f=>f.priority==='wall').map(f=>({face:f.id,width:Math.round(f.width*best.scale*f.densityWeight),height:Math.round(f.height*best.scale*f.densityWeight)}))};
    return resizeHouse(result);
  }finally{atlas.destroy();}
}
