import {COVERAGE_GLSL} from './tree-finish.js';

// All instances are camera-relative in ECEF metres. Subtract in double
// precision on the CPU before converting the small offsets to floats.
const vertexShaderSource=`
in vec3 position;
in vec3 normal;
in vec4 surface;
in vec4 originScale;
in vec4 axisX;
in vec4 axisY;
in vec3 tint;
out vec4 v_surface;
out vec3 v_position;
out vec3 v_tint;
out vec3 v_normal;
out vec2 v_coverage;
void main(){
  mat3 basis=mat3(axisX.xyz,axisY.xyz,cross(axisX.xyz,axisY.xyz));
  vec3 offset=originScale.xyz+basis*position*originScale.w;
  gl_Position=czm_projection*vec4(czm_viewRotation*offset,1.0);
  v_position=position;
  v_normal=basis*normal;
  v_surface=surface;
  v_tint=tint;
  v_coverage=vec2(axisX.w,axisY.w);
}`;
const fragmentShaderSource=`
uniform sampler2D u_foliage;
in vec4 v_surface;
in vec3 v_position;
in vec3 v_tint;
in vec3 v_normal;
in vec2 v_coverage;
${COVERAGE_GLSL}
float hash(vec3 p){
  p=fract(p*vec3(.1031,.1030,.0973));
  p+=dot(p,p.yxz+33.33);
  return fract((p.x+p.y)*p.z);
}
float grain(vec3 p){
  vec3 i=floor(p),f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
    mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);
}
void main(){
  // One pixel in the tree's local coordinates. Filter subpixel detail before
  // the coverage discard so adjacent fragments agree on the derivatives.
  float pixel=max(length(dFdx(v_position)),length(dFdy(v_position)));
  float threshold=coverageThreshold();
  if(threshold<v_coverage.x||threshold>=v_coverage.y)discard;
  vec3 color=v_tint;
  vec3 n=normalize(v_normal);
  vec3 up=normalize(czm_viewerPositionWC);
  vec3 east=normalize(cross(vec3(0,0,1),up)),north=cross(up,east);
  float sun=dot(n,normalize(.4*east-.8*north+.55*up));
  float light=.72+.34*max(0.0,sun)+.12*dot(n,up);
  if(v_surface.z<.5){
    vec3 bark=v_position*vec3(380.,380.,42.);
    float detail=1.-smoothstep(.5,1.5,pixel*380.);
    float barkLight=1.;
    if(detail>0.){
      float ridge=grain(bark+grain(bark*.25)*2.);
      barkLight+=detail*(.63*(ridge-.5)+.31*(grain(bark*2.9)-.5));
    }
    color=vec3(.335,.245,.17)*barkLight;
  }else if(v_surface.z>1.5){
    vec4 leaf=texture(u_foliage,v_surface.xy);
    if(leaf.a<.43)discard;
    color*=.65+.77*leaf.r/leaf.a;
    light+=.18*max(-sun,0.);
  }else{
    // Unfiltered noise in the cutout makes entire pixels flash between
    // leaf and sky in motion. Keep broad clusters as the fine gaps shrink.
    float coarse=1.-smoothstep(.5,1.5,pixel*18.);
    float detail=1.-smoothstep(.5,1.5,pixel*113.);
    float fine=1.-smoothstep(.5,1.5,pixel*274.);
    float patchiness=.775;
    if(coarse>0.)patchiness+=.5*coarse*(1.-detail)*(grain(v_position*18.)-.5);
    if(detail>0.)patchiness+=detail*(grain(v_position*113.)-.5);
    if(fine>0.)patchiness+=.55*fine*(grain(v_position*274.)-.5);
    if(patchiness<.58)discard;
    color*=.38+.68*patchiness;
  }
  out_FragColor=czm_gammaCorrect(vec4(color*v_surface.w*light,1.0));
}`;

// One static mesh and one small streaming instance buffer per variant/LOD.
// All batches share a single shader, render state and cutout texture.
export function createTreeDraw(C,viewer,warmup,capacity){
  const context=viewer.scene.context,batches=[],queue=[];
  const worker=new Worker(new URL('./tree-mesh-worker.js',import.meta.url),{type:'module'});
  let failed=false,texture,shader,renderState,detach,ready=false,active=false;
  const stateOptions={depthTest:{enabled:true}};
  function fail(error){
    failed=true;worker.terminate();console.warn('Keeping source trees:',error.message);
  }
  worker.onerror=fail;
  worker.onmessage=({data})=>queue.push(data);
  function upload({pixels,variant,close,vertices,indices}){
    if(pixels){
      texture=new C.Texture({context,source:{width:256,height:256,arrayBufferView:pixels},flipY:false,
        sampler:new C.Sampler({minificationFilter:C.TextureMinificationFilter.LINEAR_MIPMAP_LINEAR})});
      texture.generateMipmap();
      shader=C.ShaderProgram.fromCache({context,vertexShaderSource,fragmentShaderSource,
        attributeLocations:{position:0,normal:1,surface:2,originScale:3,axisX:4,axisY:5,tint:6}});
      renderState=C.RenderState.fromCache(stateOptions);
      return;
    }
    const data=new Float32Array((close?capacity.close:capacity.medium)*15);
    const mesh=C.Buffer.createVertexBuffer({context,typedArray:vertices,usage:C.BufferUsage.STATIC_DRAW});
    const instances=C.Buffer.createVertexBuffer({context,sizeInBytes:data.byteLength,usage:C.BufferUsage.STREAM_DRAW});
    const indexBuffer=C.Buffer.createIndexBuffer({context,typedArray:indices,usage:C.BufferUsage.STATIC_DRAW,indexDatatype:C.IndexDatatype.UNSIGNED_SHORT});
    const attributes=[[3,0],[3,3],[4,6],[4,0],[4,4],[4,8],[3,12]].map(([size,offset],index)=>({
      index,vertexBuffer:index<3?mesh:instances,componentsPerAttribute:size,componentDatatype:C.ComponentDatatype.FLOAT,
      offsetInBytes:offset*4,strideInBytes:index<3?40:60,instanceDivisor:index<3?0:1,
    }));
    const vertexArray=new C.VertexArray({context,attributes,indexBuffer});
    const command=new C.DrawCommand({vertexArray,shaderProgram:shader,renderState,pass:C.Pass.OPAQUE,
      boundingVolume:new C.BoundingSphere(),count:indices.length,
      uniformMap:{u_foliage:()=>texture},instanceCount:1});
    batches[variant+(close?4:0)]={command,data,instances,count:0};
  }
  const primitive={
    isDestroyed(){return false;},
    update(frame){
      if(!active||failed||!frame.passes.render||!batches.length)return;
      // Submit a warmup command only to the parallel compiler. canDraw
      // withholds it until the first real instance buffer is filled.
      if(!ready){frame.commandList.push(batches[0].command);return;}
      for(const b of batches)if(b.count){
        b.instances.copyFromArrayView(b.data.subarray(0,b.count*15));
        b.command.instanceCount=b.count;
        C.Cartesian3.clone(viewer.camera.positionWC,b.command.boundingVolume.center);
        frame.commandList.push(b.command);
      }
    },
    destroy(){
      this.isDestroyed=()=>true;
      detach?.();worker.terminate();
      for(const b of batches)b.command.vertexArray.destroy();
      shader?.destroy();texture?.destroy();
      if(renderState)C.RenderState.removeFromCache(stateOptions);
    },
  };
  detach=warmup.attach(primitive,{gpuPending:new Set(),onGpuReady(){ready=true;},canDraw:()=>batches.some(b=>b.count)});
  viewer.scene.primitives.add(primitive);
  return {
    get pending(){return active&&!failed&&(!ready||batches.length<8);},
    begin(enabled,radius){
      active=enabled;
      if(failed||!active)return false;
      if(queue.length)try{upload(queue.shift());}catch(error){fail(error);return false;}
      for(const batch of batches){
        batch.count=0;
        // Include the whole crown even if the trunk is near the cutoff.
        batch.command.boundingVolume.radius=radius+110;
      }
      return ready&&batches.length===8;
    },
    add(tree,close,lo,hi){
      const {values:v,index:i,variant,rgb,id}=tree;
      const b=batches[variant+(close?4:0)],data=b.data,at=b.count++*15;
      const camera=viewer.camera.positionWC;
      data[at]=v[i]-camera.x;data[at+1]=v[i+1]-camera.y;data[at+2]=v[i+2]-camera.z;data[at+3]=v[i+3];
      for(let j=0;j<3;j++){
        data[at+4+j]=v[i+4+j];data[at+8+j]=v[i+7+j];data[at+12+j]=rgb[id*3+j]/255;
      }
      data[at+7]=lo/16;data[at+11]=hi/16;
    },
    dispose(){viewer.scene.primitives.remove(primitive);},
  };
}
