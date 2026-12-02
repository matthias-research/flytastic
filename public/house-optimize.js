import {prepareHouse,triangleSignature,bindAtlasTriangles,cross,sub,dot,PACK_SIZE as SIZE,resizeHouse,ATLAS_ALGORITHM} from './house-geometry.js';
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
// Weld positional duplicates so chart growth crosses source vertex/normal seams.
// xatlas creates UV duplicates only where flattening needs a cut.
function inputMesh(house,materials,weights) {
  const positions=[],indices=[],vertices=new Map();
  for(const [i,triangle] of house.mesh.entries())for(const p of triangle.points) {
    const key=materials[i]+':'+p.map(v=>Math.round(v*1e5)).join(',');let index=vertices.get(key);
    if(index===undefined){index=positions.length/3;vertices.set(key,index);positions.push(...p.map(v=>v*weights[i]));}
    indices.push(index);
  }
  return {positions:new Float32Array(positions),indices:new Uint32Array(indices),faceMaterialData:materials};
}
let moduleReady;
export async function optimizeHouse(triangles,{budgetMs=12000,progress=()=>{},createXAtlas}={}) {
  const started=Date.now(),seen=new Set(),clean=[];
  for(const t of triangles){const key=triangleSignature(t);if(!seen.has(key)){seen.add(key);clean.push(t);}}
  progress('Recovering editable surfaces');const house=prepareHouse(clean,SIZE,{pack:false});
  progress('Finding exposed walls and roof surfaces');prioritize(house);
  const x=await(moduleReady||=createXAtlas({print:()=>{},printErr:()=>{}}));
  const materials=new Uint32Array(house.mesh.length),weights=new Float32Array(house.mesh.length);
  for(const face of house.faces)for(const i of face.members){materials[i]=face.priority==='wall'?0:face.priority==='roof'?1:2;weights[i]=face.priority==='wall'?1.2:face.priority==='roof'?.7:.15;}
  let atlas,input,attempts=0,best,lastFailure='',conflicts,nextMaterial=3,repairs=0;
  function unwrap(){
    atlas?.destroy();atlas=x.createAtlas();input=inputMesh(house,materials,weights);
    const error=atlas.addMesh(input);if(error!==0)throw Error(`Could not add building mesh (${error}).`);
    atlas.computeCharts({normalSeamWeight:0,fixWinding:true});
  }
  try {
    progress('Unwrapping connected surfaces');
    unwrap();
    const initial=Math.sqrt(SIZE*SIZE*.7/house.mesh.reduce((sum,t,i)=>sum+area(t.points)*weights[i]**2,0));
    const deadline=Date.now()+budgetMs;
    function attempt(scale) {
      attempts++;progress(`Packing connected UV charts · attempt ${attempts}`);
      let cancelled=false;
      atlas.setProgressCallback(()=>{if(best&&Date.now()>=deadline)cancelled=true;return !cancelled;});
      atlas.packCharts({resolution:SIZE,texelsPerUnit:scale,padding:6,bilinear:true,bruteForce:false,rotateCharts:true});
      if(cancelled||atlas.atlasCount!==1||atlas.width!==SIZE||atlas.height!==SIZE)return false;
      try {
        const packed=atlas.getMesh(0),candidate=structuredClone(house);
        if(packed.indices.length!==house.mesh.length*3||packed.vertices.some(v=>v.atlasIndex!==0||v.chartIndex<0))throw Error('Incomplete building UV layout.');
        candidate.uvs=packed.vertices.map(v=>[...v.uv]);
        candidate.uvIndices=house.mesh.map((_,i)=>Array.from(packed.indices.slice(i*3,i*3+3)));
        candidate.uvCharts=house.mesh.map((_,i)=>{
          const ids=candidate.uvIndices[i],charts=ids.map(j=>packed.vertices[j].chartIndex);
          if(charts.some(c=>c!==charts[0]))throw Error('Triangle crosses a UV chart cut.');
          // xatlas preserves index order: guard source correspondence explicitly.
          ids.forEach((j,k)=>{if(packed.vertices[j].xref!==input.indices[i*3+k])throw Error('UV triangle order changed.');});
          return charts[0];
        });
        bindAtlasTriangles(candidate);
        for(const face of candidate.faces) {
          const lo=[Infinity,Infinity],hi=[-Infinity,-Infinity];
          for(const t of face.atlasTriangles)for(const p of t)for(let k=0;k<2;k++){lo[k]=Math.min(lo[k],p[k]);hi[k]=Math.max(hi[k],p[k]);}
          face.rect={x:Math.floor(lo[0]),y:Math.floor(lo[1]),w:Math.max(1,Math.ceil(hi[0])-Math.floor(lo[0])),h:Math.max(1,Math.ceil(hi[1])-Math.floor(lo[1]))};
        }
        const metrics=validateAtlasLayout(candidate,{gutter:3});
        best={house:candidate,metrics,scale};return true;
      }catch(e){lastFailure=e.message;if(e.code==='UV_OVERLAP')conflicts=e.triangles;return false;}
    }
    let lower=initial;
    while(!attempt(lower)){
      if(conflicts){
        if(++repairs>8)throw Error('Could not separate overlapping source surfaces into safe UV charts.');
        // A source overlap needs a chart cut, not lower resolution. Separate
        // conflicting triangles while preserving connectivity everywhere else.
        for(const i of new Set(conflicts.map(([,i])=>i)))materials[i]=nextMaterial++;
        conflicts=undefined;progress('Separating overlapping source surfaces');unwrap();continue;
      }
      lower*=.75;if(lower<initial/16)throw Error(`Could not pack a building UV atlas without losing texture detail: ${lastFailure}`);
    }
    let lo=lower,hi=lower/.75;
    for(let i=0;i<8&&Date.now()<deadline;i++){const mid=(lo+hi)/2;if(attempt(mid))lo=mid;else hi=mid;}
    const result=best.house;
    result.optimization={algorithm:ATLAS_ALGORITHM,packingMode:'connected-charts',inputTriangles:triangles.length,uniqueTriangles:clean.length,removedDuplicates:triangles.length-clean.length,
      coverage:best.metrics.coverage,texelsPerMetre:best.scale,attempts,elapsedMs:Date.now()-started,hiddenFaces:result.faces.filter(f=>f.priority==='hidden').length,
      charts:new Set(result.uvCharts).size,sourceVertices:input.positions.length/3,uvVertices:result.uvs.length,overlapRepairs:repairs};
    return resizeHouse(result);
  }finally{atlas.destroy();}
}
