import {FEATURE_TEXELS} from './building-appearance.js';
// Adapter pinned to Cesium 1.146.0. Hold only our models' draw commands while
// KHR_parallel_shader_compile warms their exact shader variants. No prototypes,
// global GL methods, terrain commands or global shader-cache hooks are changed.
export function createDetailShaderWarmup(C,viewer) {
  const gl=viewer.canvas.getContext('webgl2'),extension=gl?.getExtension('KHR_parallel_shader_compile');
  if(C.VERSION!=='1.146.0'||!gl)throw Error('Near detail needs WebGL 2 and the parallel shader adapter for Cesium 1.146.0');
  // Cesium shares a single CustomShader across the whole tileset. Bind the
  // part's lookup on its own commands before generating pick/depth variants.
  // The worker may finish after shader warmup, so resolve the texture lazily.
  function facadeBinding(entry,part){
    if(part===undefined||entry.tile.kind!=='houses')return;
    let texture,markers,highlighted;
    function getTexture(){
      return texture??viewer.scene.context.defaultTexture;
    }
    return {
      bind(commands,start){
        const data=entry.facades?.[part];
        if(data){
          // Keep just the wall/flag texel for each edited feature. Review
          // mode changes a single bit, without decoding the geometry again.
          highlighted=entry.highlighted;
          markers=data.editedFeatures?.map(([feature,key])=>{
            const index=feature*FEATURE_TEXELS+1,offset=index*4;
            if(highlighted?.has(key))data.pixels[offset+3]|=16;
            return {key,xOffset:index%data.width,yOffset:Math.floor(index/data.width),pixel:data.pixels.slice(offset,offset+4)};
          });
          texture?.destroy();
          texture=new C.Texture({context:viewer.scene.context,flipY:false,
            source:{width:data.width,height:data.height,arrayBufferView:data.pixels},
            sampler:new C.Sampler({minificationFilter:C.TextureMinificationFilter.NEAREST,magnificationFilter:C.TextureMagnificationFilter.NEAREST})});
          entry.facades[part]=undefined;
        }
        if(markers&&highlighted!==entry.highlighted){
          highlighted=entry.highlighted;
          for(const {key,xOffset,yOffset,pixel} of markers){
            const show=Boolean(highlighted?.has(key));
            if(Boolean(pixel[3]&16)===show)continue;
            pixel[3]^=16;
            texture.copyFrom({source:{width:1,height:1,arrayBufferView:pixel},xOffset,yOffset});
          }
        }
        for(let i=start;i<commands.length;i++){
          const uniforms=commands[i].uniformMap;
          if(uniforms)uniforms.u_facadeMap=getTexture;
        }
      },
      destroy(){texture?.destroy();}
    };
  }
  if(!extension) {
    // Some mobile GPUs lack KHR_parallel_shader_compile. Let Cesium compile
    // normally, retaining admission limits, readiness callbacks and clipping.
    const pending=new Set();let compiled=0;
    return {
      attach(model,entry,part) {
        const original=model.update,facade=facadeBinding(entry,part);pending.add(model);entry.gpuPending.add(model);
        model.update=function(frameState) {
          const start=frameState.commandList.length;original.call(this,frameState);
          if(frameState.commandList.length===start)return;
          facade?.bind(frameState.commandList,start);
          if(pending.delete(model)){compiled++;entry.gpuPending.delete(model);if(!entry.gpuPending.size)entry.onGpuReady?.();}
          if(entry.canDraw?.()===false)frameState.commandList.length=start;
        };
        return ()=>{model.update=original;facade?.destroy();pending.delete(model);entry.gpuPending.delete(model);};
      },
      frame(){},
      get status(){return {mode:'native',pending:pending.size,compiled};},
      dispose(){pending.clear();},
    };
  }
  const states=new Map();let compiled=0;
  function release(state) {
    if(state.raw)gl.deleteProgram(state.raw);
    for(const shader of state.shaders||[])gl.deleteShader(shader);
    state.raw=undefined;state.shaders=[];
  }
  function request(shader) {
    if(shader._program)return true;
    if(!states.has(shader))states.set(shader,{shader});
    return false;
  }
  function variants(command) {
    viewer.scene.updateDerivedCommands(command);
    const found=new Set(),seen=new Set();
    function visit(value,depth=0) {
      if(!value||typeof value!=='object'||seen.has(value)||depth>6)return;seen.add(value);
      if(value.shaderProgram){found.add(value.shaderProgram);visit(value.derivedCommands,depth+1);}
      else for(const key of Object.keys(value))if(key!=='originalCommand')visit(value[key],depth+1);
    }
    visit(command);return [...found];
  }
  return {
    attach(model,entry,part) {
      const original=model.update,facade=facadeBinding(entry,part);entry.gpuPending.add(model);
      model.update=function(frameState) {
        const start=frameState.commandList.length;
        original.call(this,frameState);
        const commands=frameState.commandList.splice(start);
        if(!commands.length)return;
        facade?.bind(commands,0);
        let ready=true;
        for(const command of commands)for(const shader of variants(command))if(!request(shader))ready=false;
        if(ready){const wasPending=entry.gpuPending.delete(model);if(wasPending&&!entry.gpuPending.size)entry.onGpuReady?.();if(entry.canDraw?.()!==false)frameState.commandList.push(...commands);}
        else entry.gpuPending.add(model);
      };
      return ()=>{model.update=original;facade?.destroy();entry.gpuPending.delete(model);};
    },
    frame() {
      let started=false,initialized=false;
      for(const [shader,state] of states) {
        if(shader.isDestroyed()){release(state);states.delete(shader);continue;}
        if(!state.raw) {
          if(started)continue;started=true;
          state.shaders=[gl.VERTEX_SHADER,gl.FRAGMENT_SHADER].map((type,i)=>{
            const s=gl.createShader(type);gl.shaderSource(s,i?shader._fragmentShaderText:shader._vertexShaderText);gl.compileShader(s);return s;
          });
          state.raw=gl.createProgram();for(const s of state.shaders)gl.attachShader(state.raw,s);
          for(const [name,index] of Object.entries(shader._attributeLocations||{}))gl.bindAttribLocation(state.raw,index,name);
          gl.linkProgram(state.raw);continue;
        }
        if(initialized||!gl.getProgramParameter(state.raw,extension.COMPLETION_STATUS_KHR))continue;
        if(!gl.getProgramParameter(state.raw,gl.LINK_STATUS))throw Error(`Detail shader: ${gl.getProgramInfoLog(state.raw)}`);
        // The exact program is now in the driver's program cache. Let Cesium
        // initialize its own program and uniform reflection, one per frame.
        // This runs before viewer.render(), after Context.endFrame() unbound GL.
        void shader.allUniforms;gl.useProgram(null);initialized=true;compiled++;
        release(state);states.delete(shader);
      }
    },
    get status(){return {mode:'parallel',pending:states.size,compiled};},
    dispose(){for(const state of states.values())release(state);states.clear();},
  };
}
