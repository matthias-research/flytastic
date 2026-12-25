// Cesium 1.146 supplies the visible meshes after render. Decode each new
// mesh once in small slices. Never transfer Cesium's own vertex buffers.
export function createLabelVisibility(C,viewer){
  let worker,failed=false,reply,serial=0,previous=new Map();
  // A tile can gain a finer mesh without changing the load queue length.
  const rendered=[];
  function terrainChanged(){
    const tiles=viewer.scene.globe._surface?._tilesRenderedThisFrame;
    if(!tiles)return true;
    let i=0,changed=rendered.length!==tiles.size;
    for(const tile of tiles){
      const mesh=tile.data?.renderedMesh;
      if(rendered[i]!==mesh){changed=true;rendered[i]=mesh;}
      i++;
    }
    rendered.length=i;
    return changed;
  }
  const xyz=p=>[p.x,p.y,p.z];
  function dispose(){
    worker?.terminate();worker=undefined;previous.clear();reply=undefined;
  }
  function fallback(){
    failed=true;dispose();
    console.warn('Using incremental terrain checks for geographic labels.');
  }
  function* check(places){
    const globe=viewer.scene.globe,tiles=globe._surface?._tilesRenderedThisFrame;
    if(failed)return;
    if(!tiles){fallback();return;}
    if(!places.length){dispose();return [];}
    try{
      if(!worker){
        worker=new Worker(new URL('../label-worker.js',import.meta.url),{type:'module'});
        worker.onmessage=e=>{reply=e.data;};
        worker.onerror=fallback;
      }
      const eye=xyz(viewer.camera.positionWC),current=new Map(),queue=[];
      for(const tile of tiles){
        const mesh=tile.data?.renderedMesh,sphere=tile.data?.tileBoundingRegion?.boundingSphere;
        if(!mesh||!sphere||current.has(mesh))continue;
        const id=previous.get(mesh)??++serial;
        current.set(mesh,id);
        if(!previous.has(mesh)){
          const r=tile.rectangle;
          queue.push({mesh,id,sphere:[...xyz(sphere.center),sphere.radius],bounds:[r.west,r.south,r.east,r.north]});
        }
      }
      const point=new C.Cartesian3();
      for(const {mesh,id,bounds,sphere} of queue){
        if(failed)return;
        const {encoding,vertices}=mesh,count=mesh.vertexCountWithoutSkirts??vertices.length/encoding.stride;
        const points=new Float64Array(count*3);
        for(let i=0;i<count;i++){
          if(i%256===0)yield;
          encoding.decodePosition(vertices,i,point);
          points[i*3]=point.x;points[i*3+1]=point.y;points[i*3+2]=point.z;
        }
        const indices=mesh.indices.slice(0,mesh.indexCountWithoutSkirts??mesh.indices.length);
        worker.postMessage({id,mesh:{bounds,sphere,points,indices}},[points.buffer,indices.buffer]);
      }
      previous=current;
      const labels=[];
      for(const p of places){
        if(labels.length%32===0)yield;
        const pos=C.Cartographic.fromDegrees(p.longitude,p.latitude);
        labels.push({lon:pos.longitude,lat:pos.latitude,elevation:p.group==='peaks'?p.elevation:0,
          base:xyz(globe.ellipsoid.cartographicToCartesian(pos)),up:xyz(globe.ellipsoid.geodeticSurfaceNormalCartographic(pos))});
      }
      reply=undefined;worker.postMessage({ids:[...current.values()],eye,labels});
      while(!reply&&!failed)yield 'waiting';
      return reply;
    }catch{fallback();}
  }
  return {check,dispose,terrainChanged};
}
