import {identity,multiply,transform,geographic,DETAIL} from './near-detail-policy.js';
import {buildingUuid,resolveHouseMembers,sourceMembers} from './house-source.js';
import {appearanceKey} from './house-appearance.js';
import {facadePixels,facadeStyle,wallGrid} from './building-appearance.js';

const decoder=new TextDecoder();
const json=(buffer,start,length)=>JSON.parse(decoder.decode(new Uint8Array(buffer,start,length)).replace(/\0/g,'').trim());
export function tileParts(buffer,offset=0,length=buffer.byteLength) {
  const v=new DataView(buffer,offset,length),magic=decoder.decode(new Uint8Array(buffer,offset,4));
  if(v.getUint32(4,true)!==1||v.getUint32(8,true)!==length)throw Error('Invalid scenery tile');
  if(magic==='cmpt') {
    let next=16;const parts=[];
    for(let i=0;i<v.getUint32(12,true);i++) {const size=v.getUint32(next+8,true);if(size<28||next+size>length)throw Error('Invalid composite');parts.push(...tileParts(buffer,offset+next,size));next+=size;}
    return parts;
  }
  if(!['b3dm','i3dm'].includes(magic))throw Error('Unsupported scenery tile');
  const header=magic==='i3dm'?32:28,ft=v.getUint32(12,true),fb=v.getUint32(16,true),bt=v.getUint32(20,true),bb=v.getUint32(24,true);
  return [{magic,buffer,offset,length,view:v,table:json(buffer,offset+header,ft),properties:bt?json(buffer,offset+header+ft+fb,bt):{},binary:offset+header+ft,model:offset+header+ft+fb+bt+bb}];
}

export function resolveBuildingSource(buffer,source) {
  const identities=tileParts(buffer).map(p=>Array.from({length:p.table.BATCH_LENGTH||0},(_,i)=>p.properties.UUID?.[i]||p.properties['gml:id']?.[i]));
  return {tile:source.tile,...resolveHouseMembers(identities,source.part,source.feature)};
}

// External I3DM model references must retain their upstream base after the tile
// becomes a local Blob. Preserve instance bytes and replace only the URL tail.
export function absoluteTreeModels(buffer,url) {
  function rewrite(offset,length) {
    const v=new DataView(buffer,offset,length),magic=decoder.decode(new Uint8Array(buffer,offset,4));
    if(magic==='cmpt') {
      let next=16;const children=[];
      for(let i=0;i<v.getUint32(12,true);i++){const size=v.getUint32(next+8,true);children.push(rewrite(offset+next,size));next+=size;}
      const out=new Uint8Array(16+children.reduce((n,b)=>n+b.byteLength,0));out.set(new Uint8Array(buffer,offset,16));let at=16;
      for(const b of children){out.set(b,at);at+=b.length;}new DataView(out.buffer).setUint32(8,out.length,true);return out;
    }
    if(magic!=='i3dm'||v.getUint32(28,true)!==0)return new Uint8Array(buffer.slice(offset,offset+length));
    const part=tileParts(buffer,offset,length)[0],relative=decoder.decode(new Uint8Array(buffer,part.model,offset+length-part.model)).replace(/\0/g,'').trim();
    const uri=new TextEncoder().encode(new URL(relative,url).href),prefix=part.model-offset;
    const out=new Uint8Array(Math.ceil((prefix+uri.length)/8)*8);out.fill(32);out.set(new Uint8Array(buffer,offset,prefix));out.set(uri,prefix);new DataView(out.buffer).setUint32(8,out.length,true);return out;
  }
  return rewrite(0,buffer.byteLength).buffer;
}

function readTrees(buffer,frame,instances) {
  return tileParts(buffer).map(part=>{
    if(part.magic!=='i3dm')throw Error('Expected instanced trees');
    const {table,view,binary,offset}=part,n=table.INSTANCES_LENGTH;
    if(!Number.isInteger(n)||n>DETAIL.maxFeatures||!table.POSITION)throw Error('Unsupported tree instances');
    const points=new Array(n),rtc=table.RTC_CENTER||[0,0,0];
    // Only replace the known swisstopo orientation and uniform-scale layout.
    if(instances&&(!table.SCALE||table.SCALE_NON_UNIFORM||!table.NORMAL_RIGHT||!table.NORMAL_UP))return null;
    const transforms=instances?new Float64Array(n*10):null;
    for(let i=0;i<n;i++) {
      const p=binary-offset+table.POSITION.byteOffset+i*12,position=[0,1,2].map(j=>view.getFloat32(p+j*4,true)+rtc[j]);
      let id=i;
      if(table.BATCH_ID){const size={UNSIGNED_BYTE:1,UNSIGNED_SHORT:2,UNSIGNED_INT:4}[table.BATCH_ID.componentType||'UNSIGNED_SHORT'];if(!size)throw Error('Invalid instance IDs');id=view[`getUint${size*8}`](binary-offset+table.BATCH_ID.byteOffset+i*size,true);}
      if(id>=n||points[id])throw Error('Invalid instance IDs');
      const world=transform(frame,position);
      if(!instances){points[id]=[{point:geographic(world),weight:1}];continue;}
      points[id]=true;
      const at=id*10;
      transforms.set(world,at);
      transforms[at+3]=view.getFloat32(binary-offset+table.SCALE.byteOffset+i*4,true);
      for(const [axis,start] of [[table.NORMAL_RIGHT,4],[table.NORMAL_UP,7]]){
        const p=binary-offset+axis.byteOffset+i*12;
        const x=view.getFloat32(p,true),y=view.getFloat32(p+4,true),z=view.getFloat32(p+8,true);
        for(let j=0;j<3;j++)transforms[at+start+j]=frame[j]*x+frame[j+4]*y+frame[j+8]*z;
      }
    }
    return transforms||points;
  });
}

export const treeSamples=(buffer,frame)=>readTrees(buffer,frame,false);
export const treeTransforms=(buffer,frame)=>readTrees(buffer,frame,true);

function nodeMatrix(node) {
  if(node.matrix)return node.matrix;
  const [x,y,z,w]=node.rotation||[0,0,0,1],[sx,sy,sz]=node.scale||[1,1,1],t=node.translation||[0,0,0];
  return [(1-2*y*y-2*z*z)*sx,(2*x*y+2*z*w)*sx,(2*x*z-2*y*w)*sx,0,
    (2*x*y-2*z*w)*sy,(1-2*x*x-2*z*z)*sy,(2*y*z+2*x*w)*sy,0,
    (2*x*z+2*y*w)*sz,(2*y*z-2*x*w)*sz,(1-2*x*x-2*y*y)*sz,0,...t,1];
}

// A church's classification can be on the roof batch while its walls
// are in another part of the tile. Match those batches just as picking does.
function churchTypes(parts) {
  const types=parts.map(()=>[]),byUuid=new Map();
  const uuid=(props,i)=>buildingUuid(props.UUID?.[i]||props['gml:id']?.[i]);
  for(const [part,{properties:props}] of parts.entries()){
    if(!Array.isArray(props.OBJEKTART))continue;
    props.OBJEKTART.forEach((type,i)=>{
      if(typeof type!=='string')return;
      const name=type.trim();
      const kind=/^sakraler turm$/i.test(name)?'tower':/^(sakrales geb(?:ae|ä)ude|kapelle)$/i.test(name)?'church':undefined;
      if(!kind)return;
      types[part][i]=kind;
      const id=uuid(props,i);
      if(id)byUuid.set(id,kind);
    });
  }
  if(byUuid.size)for(const [part,{properties:props}] of parts.entries()){
    const count=Math.max(props.UUID?.length||0,props['gml:id']?.length||0);
    for(let i=0;i<count;i++){
      const kind=byUuid.get(uuid(props,i));
      if(kind)types[part][i]??=kind;
    }
  }
  return types;
}

// Decode the source bytes in the worker. No GPU readback or ModelReader bridge.
export async function buildingSamples(buffer,frame,draco,upAxis='Y',extract,onTriangle,facades) {
  const results=[],geometry=[];
  const parts=tileParts(buffer);
  const churches=(facades||extract?.roofs)?churchTypes(parts):undefined;
  const members=extract?sourceMembers(resolveBuildingSource(buffer,{tile:{},...extract})):[];
  for(const [partIndex,part] of parts.entries()) {
    if(extract&&!members.some(m=>m.part===partIndex))continue;
    const selectedIds=new Set(members.filter(m=>m.part===partIndex).map(m=>m.feature));
    if(part.magic!=='b3dm')throw Error('Expected batched houses');
    const n=part.table.BATCH_LENGTH;if(!Number.isInteger(n)||n>DETAIL.maxFeatures)throw Error('House tile too large');
    const v=new DataView(buffer),start=part.model;
    if(v.getUint32(start,true)!==0x46546c67||v.getUint32(start+4,true)!==2)throw Error('Expected GLB2 houses');
    const jl=v.getUint32(start+12,true),gltf=json(buffer,start+20,jl),bin=start+28+jl;
    if(gltf.buffers?.some(b=>b.uri)||gltf.images?.length)throw Error('External house assets are unsupported');
    const features=Array.from({length:n},()=>[]),rtc=part.table.RTC_CENTER||[0,0,0],translation=identity();translation.splice(12,3,...rtc);
    const props=part.properties;
    const styles=facades&&features.map((_,i)=>facadeStyle(props.UUID?.[i]||props['gml:id']?.[i],props.EGID?.[i]||`${facades.url}:${partIndex}:${i}`));
    // UUIDs identify every part of a building, even across tile revisions.
    // For anonymous features use the same tile/frame/indices as the editor.
    const editedFeatures=[];
    const settings=facades?.records?.size?styles.map((_,feature)=>{
      const buildingId=props.UUID?.[feature]||props['gml:id']?.[feature];
      const key=appearanceKey({buildingId,tile:facades.tile,part:partIndex,feature});
      const parameters=facades.records.get(key);
      if(parameters){facades.edited.add(key);editedFeatures.push([feature,key]);}
      return parameters;
    }):[];
    let layout,wallPrimitives=0;
    const axis=upAxis==='Z'?identity():[1,0,0,0,0,0,1,0,0,-1,0,0,0,0,0,1];
    const base=multiply(multiply(frame,translation),axis);
    function accessor(index) {
      const a=gltf.accessors[index];if(a.sparse)throw Error('Sparse house attributes unsupported');
      const b=gltf.bufferViews[a.bufferView],size={5120:1,5121:1,5122:2,5123:2,5125:4,5126:4}[a.componentType],count={SCALAR:1,VEC2:2,VEC3:3,VEC4:4}[a.type];
      const get={5120:'getInt8',5121:'getUint8',5122:'getInt16',5123:'getUint16',5125:'getUint32',5126:'getFloat32'}[a.componentType];
      if(!b||!size||!count)throw Error('Invalid house attribute');
      return Array.from({length:a.count*count},(_,i)=>v[get](bin+(b.byteOffset||0)+(a.byteOffset||0)+Math.floor(i/count)*(b.byteStride||size*count)+(i%count)*size,true));
    }
    async function primitive(p,matrix) {
      const color=gltf.materials?.[p.material]?.pbrMetallicRoughness?.baseColorFactor;
      const roof=color&&color[0]>color[1]*1.5;
      if(!extract&&!onTriangle){
        if(roof&&facades?.cached)return;
        if(!roof){
          if(!facades)return;
          // gl_VertexID restarts per primitive. Ambiguous or oversized
          // parts still get the building palette without a window lookup.
          if(++wallPrimitives>1||gltf.accessors[p.attributes.POSITION].count>524288){layout=undefined;return;}
        }
      }
      let positions,ids,indices;
      const ext=p.extensions?.KHR_draco_mesh_compression;
      if(ext) {
        const D=await draco(),d=new D.Decoder(),mesh=new D.Mesh(),db=new D.DecoderBuffer();
        try {
          const b=gltf.bufferViews[ext.bufferView],bytes=new Int8Array(buffer,bin+(b.byteOffset||0),b.byteLength);db.Init(bytes,bytes.length);
          const status=d.DecodeBufferToMesh(db,mesh);if(!status.ok())throw Error('House Draco decode failed');
          function attr(name) {
            if(ext.attributes[name]===undefined)throw Error(`Missing house ${name}`);
            const a=d.GetAttributeByUniqueId(mesh,ext.attributes[name]),out=new D.DracoFloat32Array();
            try{d.GetAttributeFloatForAllPoints(mesh,a,out);return Array.from({length:out.size()},(_,i)=>out.GetValue(i));}finally{D.destroy(out);}
          }
          positions=attr('POSITION');ids=attr('_BATCHID');indices=[];
          const face=new D.DracoInt32Array();try{for(let i=0;i<mesh.num_faces();i++){d.GetFaceFromMesh(mesh,i,face);indices.push(face.GetValue(0),face.GetValue(1),face.GetValue(2));}}finally{D.destroy(face);}
        } finally {D.destroy(db);D.destroy(mesh);D.destroy(d);}
      } else {positions=accessor(p.attributes.POSITION);ids=accessor(p.attributes._BATCHID);indices=p.indices===undefined?Array.from({length:positions.length/3},(_,i)=>i):accessor(p.indices);}
      if(facades&&!roof){
        layout=wallGrid(styles,positions,ids,indices,matrix,{churches:churches[partIndex],settings});
        return;
      }
      if(onTriangle){
        const points=[];
        const vertex=i=>points[i]??=transform(matrix,positions.slice(i*3,i*3+3));
        for(let i=0;i<indices.length;i+=3)onTriangle(vertex(indices[i]),vertex(indices[i+1]),vertex(indices[i+2]));
        return;
      }
      // Keep a bounded set of the largest roof triangles for each feature. Their
      // interior samples avoid neighbouring roads and walls better than a bbox.
      for(let i=0;i<indices.length;i+=3) {
        const vertices=indices.slice(i,i+3),id=Math.round(ids[vertices[0]]);if(!features[id])continue;
        const [a,b,c]=vertices.map(j=>transform(matrix,positions.slice(j*3,j*3+3))),u=b.map((x,j)=>x-a[j]),w=c.map((x,j)=>x-a[j]);
        if(extract){
          // Source red/yellow materials classify roofs/walls; they are not facade colors.
          const fallback=roof?[130/255,116/255,104/255]:[166/255,161/255,148/255];
          if(selectedIds.has(id)){
            const triangle={points:[a,b,c],color:fallback};
            // Keep the signature color untouched. The sampled RGB belongs
            // only to the scenery renderer, with null identifying walls.
            if(extract.roofs){
              triangle.roofColor=roof?extract.roofs[partIndex+':'+id]:null;
              if(!roof&&churches[partIndex][id])triangle.churchType=churches[partIndex][id];
            }
            geometry.push(triangle);
          }
          continue;
        }
        const area=Math.hypot(u[1]*w[2]-u[2]*w[1],u[2]*w[0]-u[0]*w[2],u[0]*w[1]-u[1]*w[0]);if(area<.1)continue;
        const list=features[id];list.push({point:geographic(a.map((x,j)=>(x+b[j]+c[j])/3)),weight:area});list.sort((x,y)=>y.weight-x.weight);if(list.length>9)list.length=9;
      }
    }
    async function visit(index,parent) {const node=gltf.nodes[index],m=multiply(parent,nodeMatrix(node));if(node.mesh!==undefined)for(const p of gltf.meshes[node.mesh].primitives)await primitive(p,m);for(const child of node.children||[])await visit(child,m);}
    for(const index of gltf.scenes[gltf.scene||0].nodes)await visit(index,base);
    if(facades){
      const map=layout??facadePixels(styles,0,churches[partIndex],settings);
      if(editedFeatures.length)map.editedFeatures=editedFeatures;
      facades.parts.push(map);
    }
    results.push(features);
  }
  return extract?geometry:results;
}
