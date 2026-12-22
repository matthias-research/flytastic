// Geometry and projective math shared by the editor, viewer, and tests.
export const SIZE=4096;
export const PACK_SIZE=1024;
export const MAX_FACES=50000;
export const ATLAS_ALGORITHM='xatlas-0.2.0-weighted';
export const sub=(a,b)=>a.map((v,i)=>v-b[i]);
export const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
export const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit=a=>a.map(v=>v/Math.hypot(...a));
const key=p=>p.map(v=>Math.round(v*100)).join(',');

// WGS84 ellipsoid normal, rather than a mesh edge, defines the building's up.
export function faceBasis(normal,position) {
  const up=Math.hypot(...position)>1e6?unit([position[0],position[1],position[2]/(1-0.0066943799901413165)]):[0,0,1];
  let vertical=sub(up,normal.map(v=>v*dot(up,normal)));
  if(Math.hypot(...vertical)<.1) {
    // Almost horizontal roofs use north as the top of the editing frame.
    let north=sub([0,0,1],up.map(v=>v*up[2]));
    if(Math.hypot(...north)<.1)north=[0,1,0];
    vertical=sub(north,normal.map(v=>v*dot(north,normal)));
  }
  const v=unit(vertical),u=unit(cross(v,normal));return {u,v};
}

// Face/photo coordinates remain upright even when an island is rotated in the atlas.
export function faceToAtlas(face,p) {
  if(face.atlasTriangles)return mapTrianglePoint(face.points,face.atlasTriangles,p);
  if(face.atlasTransform){const [a,b,c,d,e,f]=face.atlasTransform;return [a*p[0]+b*p[1]+c,d*p[0]+e*p[1]+f];}
  let u=p[0]/face.width,v=p[1]/face.height;const r=face.rect;
  if(r.rotation===90)[u,v]=[1-v,u];
  return [r.x+u*r.w,r.y+v*r.h];
}
export function atlasToFace(face,p) {
  if(face.atlasTriangles)return mapTrianglePoint(face.atlasTriangles,face.points,p);
  if(face.atlasTransform){const [a,b,c,d,e,f]=face.atlasTransform,det=a*e-b*d,x=p[0]-c,y=p[1]-f;return [(e*x-b*y)/det,(-d*x+a*y)/det];}
  const r=face.rect;let u=(p[0]-r.x)/r.w,v=(p[1]-r.y)/r.h;
  if(r.rotation===90)[u,v]=[v,1-u];
  return [u*face.width,v*face.height];
}

export function barycentric(triangle,[x,y]) {
  const [a,b,c]=triangle,det=(b[1]-c[1])*(a[0]-c[0])+(c[0]-b[0])*(a[1]-c[1]);
  if(Math.abs(det)<1e-15)return undefined;
  const u=((b[1]-c[1])*(x-c[0])+(c[0]-b[0])*(y-c[1]))/det,v=((c[1]-a[1])*(x-c[0])+(a[0]-c[0])*(y-c[1]))/det;
  return [u,v,1-u-v];
}
export const interpolateTriangle=(triangle,weights)=>triangle[0].map((_,k)=>triangle.reduce((sum,p,i)=>sum+p[k]*weights[i],0));
function mapTrianglePoint(from,to,p) {
  let best,score=-Infinity;
  for(let i=0;i<from.length;i++){
    const weights=barycentric(from[i],p);if(!weights)continue;
    const inside=Math.min(...weights);if(inside>score){score=inside;best=interpolateTriangle(to[i],weights);}if(inside>=-1e-8)return best;
  }
  if(!best)throw Error('Degenerate UV surface.');return best;
}

// Bind editable faces to an independent, indexed UV mesh. A cut may duplicate
// a UV vertex without duplicating the selectable face or source geometry.
export function bindAtlasTriangles(house) {
  if(house.uvs)for(const face of house.faces)face.atlasTriangles=face.members.map(i=>house.uvIndices[i].map(index=>house.uvs[index]));
  return house;
}

export function prepareHouse(triangles,size=SIZE,{pack:packFaces=true}={}) {
  if(!triangles.length||triangles.length>50000)throw Error('Building is empty or too complex (50,000 triangles maximum).');
  const origin=triangles[0].points[0];
  const mesh=triangles.map(t=>({...t,points:t.points.map(p=>sub(p,origin))})).filter(t=>Math.hypot(...cross(sub(t.points[1],t.points[0]),sub(t.points[2],t.points[0])))>1e-5);
  if(!mesh.length)throw Error('Building has no non-degenerate triangles.');
  const boundsLow=[Infinity,Infinity,Infinity],boundsHigh=[-Infinity,-Infinity,-Infinity];
  for(const t of mesh)for(const p of t.points)p.forEach((v,i)=>{boundsLow[i]=Math.min(boundsLow[i],v);boundsHigh[i]=Math.max(boundsHigh[i],v);});
  const basisOrigin=origin.map((v,i)=>v+(boundsLow[i]+boundsHigh[i])/2);
  const normals=mesh.map(t=>unit(cross(sub(t.points[1],t.points[0]),sub(t.points[2],t.points[0]))));
  const edges=new Map();
  mesh.forEach((t,i)=>t.points.forEach((p,j)=>{const e=[key(p),key(t.points[(j+1)%3])].sort().join('|');if(!edges.has(e))edges.set(e,[]);edges.get(e).push(i);}));
  const assigned=new Set(),faces=[];
  mesh.forEach((seed,start)=>{
    if(assigned.has(start))return;
    const n=normals[start],anchor=seed.points[0],members=[],queue=[start];assigned.add(start);
    for(let at=0;at<queue.length;at++) {
      const i=queue[at],t=mesh[i];members.push(i);
      t.points.forEach((p,j)=>{
        for(const next of edges.get([key(p),key(t.points[(j+1)%3])].sort().join('|'))||[]) {
          if(assigned.has(next)||dot(n,normals[next])<.9998||mesh[next].points.some(q=>Math.abs(dot(sub(q,anchor),n))>.03))continue;
          assigned.add(next);queue.push(next);
        }
      });
    }
    const {u,v}=faceBasis(n,basisOrigin);
    const projected=members.map(i=>mesh[i].points.map(p=>[dot(sub(p,anchor),u),dot(sub(p,anchor),v)]));
    let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
    for(const t of projected)for(const p of t){minX=Math.min(minX,p[0]);maxX=Math.max(maxX,p[0]);minY=Math.min(minY,p[1]);maxY=Math.max(maxY,p[1]);}
    const points=projected.map(t=>t.map(p=>[p[0]-minX,maxY-p[1]]));
    const counts=new Map();
    members.forEach((index,j)=>mesh[index].points.forEach((p,k)=>{
      const e=[key(p),key(mesh[index].points[(k+1)%3])].sort().join('|');
      const old=counts.get(e);counts.set(e,{count:(old?.count||0)+1,points:[points[j][k],points[j][(k+1)%3]],world:[p,mesh[index].points[(k+1)%3]]});
    }));
    faces.push({id:`f${faces.length}`,members,points,width:Math.max(.01,maxX-minX),height:Math.max(.01,maxY-minY),
      boundary:[...counts.values()].filter(e=>e.count===1).map(e=>({points:e.points,world:e.world})),color:seed.color});
  });
  if(faces.length>(packFaces?800:MAX_FACES))throw Error(`Building has too many planar faces (${packFaces?800:MAX_FACES} maximum).`);
  if(!packFaces)return {version:4,size,gutter:3,origin,mesh,faces};
  const ordered=[...faces].sort((a,b)=>b.height-a.height||b.width-a.width),padding=6;
  function pack(scale,save=false) {
    let x=0,y=0,row=0;
    for(const f of ordered) {
      const w0=Math.ceil(f.width*scale)+padding*2,h0=Math.ceil(f.height*scale)+padding*2;
      const choices=[{w:w0,h:h0,rotation:0},{w:h0,h:w0,rotation:90}];
      const choose=()=>choices.filter(c=>x+c.w<=size&&y+c.h<=size).sort((a,b)=>Math.max(row,a.h)-Math.max(row,b.h)||a.rotation-b.rotation)[0];
      let choice=choose();if(!choice){x=0;y+=row;row=0;choice=choose();}if(!choice)return false;
      const {w,h,rotation}=choice;
      if(save)f.rect={x:x+padding,y:y+padding,w:w-padding*2,h:h-padding*2,rotation};
      x+=w;row=Math.max(row,h);
    }return true;
  }
  let low=0,high=size/Math.max(...faces.map(f=>Math.max(f.width,f.height)));
  if(!pack(0))throw Error('Too many faces to fit atlas.');
  for(let i=0;i<30;i++){const mid=(low+high)/2;if(pack(mid))low=mid;else high=mid;}pack(low,true);
  return {version:2,size,gutter:4,origin,mesh,faces};
}

// Scaling the atlas leaves normalized UVs and photo coordinates unchanged.
export function resizeHouse(house,size=SIZE) {
  if(house.size===size)return house;
  const scale=size/house.size,next=structuredClone(house);next.size=size;next.gutter=(house.gutter??(house.version>=3?3:4))*scale;
  if(next.uvs)next.uvs=next.uvs.map(p=>p.map(v=>v*scale));
  for(const f of next.faces){for(const key of ['x','y','w','h'])f.rect[key]*=scale;if(f.atlasTransform)f.atlasTransform=f.atlasTransform.map(v=>v*scale);}
  return next.compact?next:bindAtlasTriangles(next);
}

export function uprightHouse(previous) {
  const next=prepareHouse(previous.mesh.map(t=>({...t,points:t.points.map(p=>p.map((v,i)=>v+previous.origin[i]))})));
  if(next.faces.length!==previous.faces.length||next.faces.some((f,i)=>JSON.stringify(f.members)!==JSON.stringify(previous.faces[i].members)))throw Error('Face grouping changed. This saved layout cannot be upgraded automatically.');
  // Preserve the exact original geometry fingerprint; only the UV layout changes.
  const offset=sub(next.origin,previous.origin);
  for(const f of next.faces)for(const edge of f.boundary)edge.world=edge.world.map(p=>p.map((v,i)=>v+offset[i]));
  return {...next,origin:previous.origin,mesh:previous.mesh};
}

export function remapFaceEdits(previous,next,edits) {
  return Object.fromEntries(Object.entries(edits).map(([id,edit])=>{
    const a=previous.faces.find(f=>f.id===id);
    const signature=a&&faceSignature(previous,a),b=next.faces.find(f=>faceSignature(next,f)===signature);
    if(!a||!b)throw Error(`Cannot preserve the photograph on ${id}: its surface changed.`);
    const [p,q,r]=b.points[0],newWorld=next.mesh[b.members[0]].points.map(p=>p.map((v,i)=>v+next.origin[i]));
    const [oa,ob,oc]=previous.mesh[a.members[0]].points.map(p=>p.map((v,i)=>v+previous.origin[i])),ab=sub(ob,oa),ac=sub(oc,oa);
    const gram=dot(ab,ab)*dot(ac,ac)-dot(ab,ac)**2;
    if(Math.abs(gram)<1e-12)throw Error('Face is too narrow to upgrade.');
    const oldPoints=newWorld.map(point=>{
      const delta=sub(point,oa),x=(dot(delta,ab)*dot(ac,ac)-dot(delta,ac)*dot(ab,ac))/gram,y=(dot(delta,ac)*dot(ab,ab)-dot(delta,ab)*dot(ab,ac))/gram;
      const [s,t,w]=a.points[0];return s.map((value,i)=>value+x*(t[i]-value)+y*(w[i]-value));
    });
    const [s,t,w]=oldPoints,u=sub(q,p),v=sub(r,p),det=u[0]*v[1]-u[1]*v[0];
    if(Math.abs(det)<1e-10)throw Error('Face is too narrow to upgrade.');
    const h=homography(frameCorners(a),edit.handles);
    const handles=frameCorners(b).map(point=>{
      const d=sub(point,p),x=(d[0]*v[1]-d[1]*v[0])/det,y=(u[0]*d[1]-u[1]*d[0])/det;
      return project(h,s.map((value,i)=>value+x*(t[i]-value)+y*(w[i]-value)));
    });
    homography(frameCorners(b),handles);return [b.id,{...edit,handles}];
  }));
}

// Millimetre precision removes duplicate source triangles without welding nearby surfaces.
export function triangleSignature(triangle,origin=[0,0,0]) {
  return triangle.points.map(p=>p.map((v,i)=>Math.round((v+origin[i])*1000)).join(',')).sort().join('|')+':'+(triangle.color||[]).join(',');
}
export const geometrySignature=house=>[...new Set(house.mesh.map(t=>triangleSignature(t,house.origin)))].sort().join(';');
export const faceSignature=(house,face)=>[...new Set(face.members.map(i=>triangleSignature(house.mesh[i],house.origin)))].sort().join(';');

const boundaryCache=new WeakMap();
export function faceBoundaryEdges(house,face) {
  if(face.boundary?.length)return face.boundary;
  const cached=boundaryCache.get(face);if(cached?.mesh===house.mesh)return cached.edges;
  // Legacy layouts counted duplicated triangles twice, hiding every boundary edge.
  // Recover a display outline without modifying the persisted geometry or UVs.
  const seen=new Set(),edges=new Map();
  face.members.forEach((index,i)=>{
    const t=house.mesh[index],signature=triangleSignature(t);if(seen.has(signature))return;seen.add(signature);
    t.points.forEach((p,j)=>{const next=(j+1)%3,id=[key(p),key(t.points[next])].sort().join('|'),old=edges.get(id);
      edges.set(id,{count:(old?.count||0)+1,world:[p,t.points[next]],points:[face.points[i][j],face.points[i][next]]});
    });
  });
  const result=[...edges.values()].filter(e=>e.count===1).map(({world,points})=>({world,points}));
  boundaryCache.set(face,{mesh:house.mesh,edges:result});return result;
}

export const frameCorners=f=>[[0,0],[f.width,0],[f.width,f.height],[0,f.height]];
export function project(h,[x,y]) {
  const w=h[6]*x+h[7]*y+1;
  return [(h[0]*x+h[1]*y+h[2])/w,(h[3]*x+h[4]*y+h[5])/w];
}
export function homography(from,to) {
  if(to.length!==4||to.flat().some(v=>!Number.isFinite(v)))throw Error('Invalid alignment points.');
  // A consistent convex quadrilateral prevents folds and a horizon through the face.
  const turns=to.map((p,i)=>{const b=to[(i+1)%4],c=to[(i+2)%4];return (b[0]-p[0])*(c[1]-b[1])-(b[1]-p[1])*(c[0]-b[0]);});
  if(turns.some(t=>t<1e-3))throw Error('Keep the four handles in clockwise order without crossing.');
  const a=[];
  from.forEach(([x,y],i)=>{const [u,v]=to[i];a.push([x,y,1,0,0,0,-u*x,-u*y,u],[0,0,0,x,y,1,-v*x,-v*y,v]);});
  for(let c=0;c<8;c++) {
    let pivot=c;for(let r=c+1;r<8;r++)if(Math.abs(a[r][c])>Math.abs(a[pivot][c]))pivot=r;
    [a[c],a[pivot]]=[a[pivot],a[c]];const d=a[c][c];if(Math.abs(d)<1e-10)throw Error('Alignment is too narrow.');
    a[c]=a[c].map(v=>v/d);
    for(let r=0;r<8;r++)if(r!==c){const factor=a[r][c];a[r]=a[r].map((v,i)=>v-factor*a[c][i]);}
  }
  const h=a.map(r=>r[8]),ws=from.map(([x,y])=>h[6]*x+h[7]*y+1);
  if(ws.some(w=>!Number.isFinite(w)||Math.abs(w)<1e-5||w*ws[0]<=0))throw Error('Perspective horizon crosses the face.');
  return h;
}

export function pickFace(house,origin,direction) {
  let best=Infinity,selected;
  for(const face of house.faces)for(const i of face.members) {
    const [a,b,c]=house.mesh[i].points,e1=sub(b,a),e2=sub(c,a),p=cross(direction,e2),det=dot(e1,p);
    if(Math.abs(det)<1e-9)continue;
    const t=sub(origin,a),u=dot(t,p)/det;if(u<0||u>1)continue;
    const q=cross(t,e1),v=dot(direction,q)/det;if(v<0||u+v>1)continue;
    const distance=dot(e2,q)/det;if(distance>0&&distance<best){best=distance;selected=face.id;}
  }return selected;
}

export function surfaceKind(house,face) {
  const p=house.mesh[face.members[0]].points,n=cross(sub(p[1],p[0]),sub(p[2],p[0]));
  const o=house.origin,up=Math.hypot(...o)>1e6?[o[0],o[1],o[2]/(1-.0066943799901413165)]:[0,0,1];
  return Math.abs(dot(n,up))/(Math.hypot(...n)*Math.hypot(...up))<.3?'wall':'roof';
}
// Stable face identifiers use source geometry, so color records need no UV layout.
const faceColorKeys=new WeakMap();
export function faceColorKey(house,face){
  let key=faceColorKeys.get(face);if(key)return key;
  let a=2166136261,b=3339675911;
  for(const c of faceSignature(house,face)){a=Math.imul(a^c.charCodeAt(0),16777619);b=Math.imul(b^c.charCodeAt(0),2246822519);}
  key=(a>>>0).toString(16).padStart(8,'0')+(b>>>0).toString(16).padStart(8,'0');faceColorKeys.set(face,key);return key;
}
export function faceBaseColor(house,face,colors={}){return colors[faceColorKey(house,face)]|| (surfaceKind(house,face)==='wall'?'#a6a194':'#827468');}
export function hasHouseUvs(house){return Boolean(house?.uvs||house?.faces?.[0]?.rect);}
export function houseGeometry(house,image,{previewFaceIds=false,colors={}}={}) {
  const positions=[],uv=[],normals=[],faceIds=[],houseFaces=[],vertexColors=[],min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  const textured=Boolean(image)&&hasHouseUvs(house);
  for(const [faceIndex,face] of house.faces.entries())face.members.forEach((index,i)=>{
    const points=house.mesh[index].points,n=unit(cross(sub(points[1],points[0]),sub(points[2],points[0]))),hex=faceBaseColor(house,face,colors);
    points.forEach((p,j)=>{
      positions.push(...p);normals.push(...n);houseFaces.push(faceIndex);
      vertexColors.push(...[1,3,5].map(k=>{const v=parseInt(hex.slice(k,k+2),16)/255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}));
      if(previewFaceIds)faceIds.push(faceIndex);p.forEach((v,k)=>{min[k]=Math.min(min[k],v);max[k]=Math.max(max[k],v);});
      if(textured){const q=face.atlasTriangles?.[i][j]||faceToAtlas(face,face.points[i][j]);uv.push(q[0]/house.size,q[1]/house.size);}
    });
  });
  const arrays=[],accessors=[],attributes={};
  function add(name,values,type,extras={}){const index=arrays.length;arrays.push(new Float32Array(values));accessors.push({bufferView:index,componentType:5126,count:values.length/({VEC3:3,VEC2:2,SCALAR:1}[type]),type,...extras});attributes[name]=index;}
  add('POSITION',positions,'VEC3',{min,max});if(textured)add('TEXCOORD_0',uv,'VEC2');add('NORMAL',normals,'VEC3');
  add('_HOUSE_FACE',houseFaces,'SCALAR');if(previewFaceIds)add('_PREVIEW_FACE',faceIds,'SCALAR');if(!textured)add('COLOR_0',vertexColors,'VEC3');
  const length=arrays.reduce((n,a)=>n+a.byteLength,0),bytes=new Uint8Array(length);
  let at=0;const views=arrays.map(a=>{bytes.set(new Uint8Array(a.buffer),at);const view={buffer:0,byteOffset:at,byteLength:a.byteLength};at+=a.byteLength;return view;});
  const gltf={asset:{version:'2.0'},extensionsUsed:['KHR_materials_unlit'],scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],
    buffers:[{byteLength:length}],bufferViews:views,accessors,
    ...(textured?{images:[{uri:image}],samplers:[{magFilter:9729,minFilter:9987,wrapS:33071,wrapT:33071}],textures:[{source:0,sampler:0}]}:{}),
    materials:[{extensions:{KHR_materials_unlit:{}},doubleSided:true,pbrMetallicRoughness:{...(textured?{baseColorTexture:{index:0}}:{}),metallicFactor:0,roughnessFactor:1}}],
    meshes:[{primitives:[{attributes,material:0}]}]};
  return {gltf,geometry:bytes};
}
export function houseGltf(house,image,options){
  const {gltf,geometry}=houseGeometry(house,image,options);
  let binary='';for(let i=0;i<geometry.length;i+=8192)binary+=String.fromCharCode(...geometry.subarray(i,i+8192));
  gltf.buffers[0].uri=`data:application/octet-stream;base64,${btoa(binary)}`;
  return gltf;
}

export async function loadHouseModel(C,viewer,house,image,options={}) {
  const {previewFaceIds=false,colors,...modelOptions}=options;
  // A Blob model has no HTTP base directory; resolve atlas URLs before handing it to Cesium.
  const resolvedImage=image?new URL(image,location.href).href:undefined;
  const url=URL.createObjectURL(house.glb??new Blob([JSON.stringify(houseGltf(house,resolvedImage,{previewFaceIds,colors}))],{type:'model/gltf+json'}));
  try {
    const model=await C.Model.fromGltfAsync({url,modelMatrix:C.Matrix4.fromTranslation(new C.Cartesian3(...house.origin)),upAxis:C.Axis.Z,forwardAxis:C.Axis.X,
      incrementallyLoadTextures:false,shadows:C.ShadowMode.DISABLED,environmentMapOptions:{enabled:false},...modelOptions});
    // These models are unlit; avoid preparing unused reflection/BRDF resources.
    model.imageBasedLighting.update=()=>{};
    viewer.scene.primitives.add(model);return model;
  }finally{URL.revokeObjectURL(url);}
}
