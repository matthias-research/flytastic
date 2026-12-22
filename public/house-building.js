export function demoTriangles(C=window.Cesium) {
  const matrix=C.Transforms.eastNorthUpToFixedFrame(C.Cartesian3.fromDegrees(8.54,47.37,420));
  const p=[[-6,-5,0],[6,-5,0],[6,5,0],[-6,5,0],[-6,-5,8],[6,-5,8],[6,5,8],[-6,5,8],[0,-5,12],[0,5,12]];
  return [[0,1,5],[0,5,4],[4,5,8],[2,3,7],[2,7,6],[6,7,9],[1,2,6],[1,6,5],[3,0,4],[3,4,7],[4,8,9],[4,9,7],[8,5,6],[8,6,9]].map((ids,index)=>({points:ids.map(i=>{const v=C.Matrix4.multiplyByPoint(matrix,new C.Cartesian3(...p[i]),new C.Cartesian3());return [v.x,v.y,v.z];}),roofColor:index>=10?[130,116,104]:null}));
}
export async function extractBuilding(source,buffer,signal,modelOptions) {
  if(source.tile.url.endsWith('/demo.b3dm'))return {source,triangles:demoTriangles()};
  const worker=new Worker('/near-detail-worker.js',{type:'module',credentials:'same-origin'});let timer;
  const cancel=()=>worker.terminate();signal?.addEventListener('abort',cancel,{once:true});
  try {
    return await new Promise((resolve,reject)=>{
      timer=setTimeout(()=>reject(Error('Building extraction timed out.')),60000);
      worker.onmessage=({data})=>{if(data.type!=='extracted')return;data.error?reject(Error(data.error)):resolve(data);};
      worker.onerror=e=>reject(Error(e.message));signal?.addEventListener('abort',()=>reject(signal.reason),{once:true});
      if(signal?.aborted){reject(signal.reason);return;}
      worker.postMessage({type:'extract',id:1,...source,buffer,modelOptions},buffer?[buffer]:[]);
    });
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel);worker.terminate();}
}
