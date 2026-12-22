// Keep vertices in source triangle order so the facade grid can use gl_VertexID.
// Roof RGB and a roof/wall flag travel with each vertex.
export function prepareHouse(triangles){
  if(!triangles.length||triangles.length>50000)throw Error('Building is empty or too complex (50,000 triangles maximum).');
  const origin=triangles[0].points[0],mesh=[];
  for(const triangle of triangles){
    const points=triangle.points.map(p=>p.map((v,i)=>v-origin[i]));
    const [a,b,c]=points,u=b.map((v,i)=>v-a[i]),v=c.map((n,i)=>n-a[i]);
    const cross=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
    const length=Math.hypot(...cross);
    if(length<=1e-5)continue;
    mesh.push({points,normal:cross.map(n=>n/length),roofColor:triangle.roofColor,churchType:triangle.churchType});
  }
  if(!mesh.length)throw Error('Building has no non-degenerate triangles.');
  return {origin,mesh};
}

export function houseGlb({mesh}){
  const count=mesh.length*3,positions=new Float32Array(count*3),normals=new Float32Array(count*3),roofs=new Float32Array(count*4);
  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  let vertex=0;
  for(const {points,normal,roofColor} of mesh){
    const roof=roofColor&&[roofColor[0]/255,roofColor[1]/255,roofColor[2]/255,1];
    for(const p of points){
      positions.set(p,vertex*3);
      normals.set(normal,vertex*3);
      if(roof)roofs.set(roof,vertex*4);
      for(let i=0;i<3;i++){min[i]=Math.min(min[i],p[i]);max[i]=Math.max(max[i],p[i]);}
      vertex++;
    }
  }
  const arrays=[positions,normals,roofs];
  let byteLength=0;
  const bufferViews=arrays.map(array=>{
    const view={buffer:0,byteOffset:byteLength,byteLength:array.byteLength};
    byteLength+=array.byteLength;
    return view;
  });
  const gltf={
    asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],
    buffers:[{byteLength}],bufferViews,
    accessors:['VEC3','VEC3','VEC4'].map((type,bufferView)=>({bufferView,type,componentType:5126,count,...(bufferView===0?{min,max}:{})})),
    extensionsUsed:['KHR_materials_unlit'],materials:[{extensions:{KHR_materials_unlit:{}},doubleSided:true}],
    meshes:[{primitives:[{attributes:{POSITION:0,NORMAL:1,_ROOF:2},material:0}]}],
  };
  const json=new TextEncoder().encode(JSON.stringify(gltf)),padded=(json.length+3)&~3;
  const header=new Uint32Array([0x46546c67,2,28+padded+byteLength,padded,0x4e4f534a]);
  const binary=new Uint32Array([byteLength,0x004e4942]);
  return new Blob([header,json,' '.repeat(padded-json.length),binary,...arrays],{type:'model/gltf-binary'});
}

export async function loadHouseModel(C,viewer,house,options){
  const url=URL.createObjectURL(house.glb??houseGlb(house));
  try{
    const model=await C.Model.fromGltfAsync({url,modelMatrix:C.Matrix4.fromTranslation(new C.Cartesian3(...house.origin)),upAxis:C.Axis.Z,forwardAxis:C.Axis.X,
      shadows:C.ShadowMode.DISABLED,environmentMapOptions:{enabled:false},...options});
    model.imageBasedLighting.update=()=>{};
    viewer.scene.primitives.add(model);
    return model;
  }finally{URL.revokeObjectURL(url);}
}
