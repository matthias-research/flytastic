import {view} from '../math.js';

// The local panorama is optional. Decode it alongside the terrain and wake
// an idle viewer once, even if the image arrived after the scene settled.
export function loadSky(ready){
  const image=new Image();
  image.src='/sky.jpg';
  image.decode().then(()=>ready(image)).catch(error=>console.warn('Sky unavailable:',error.message));
}

// Columns are the horizontal and vertical half-extents, then the centre
// ray. Use the same 60° vertical field of view and bank as the terrain.
export function skyRays(m,aspect,rays){
  const half=Math.tan(Math.PI/6);
  for(let i=0;i<3;i++){
    rays[i]=m[i*4]*aspect*half;
    rays[i+3]=m[i*4+1]*half;
    rays[i+6]=-m[i*4+2];
  }
  // Skip the pass if even the highest corner is below the horizon haze.
  const cornerLength=Math.sqrt(1+half*half*(1+aspect*aspect));
  return rays[7]+Math.abs(rays[1])+Math.abs(rays[4])>-.08*cornerLength;
}

// A stereographic dome needs one texture sample, including at the zenith.
// North is at the top of the image. The lower hemisphere retains map fog.
export const skyFragment=`
  uniform sampler2D u_sky;
  uniform mat3 u_skyRays;
  in vec2 v_textureCoordinates;
  void main(){
    vec3 ray=normalize(u_skyRays*vec3(v_textureCoordinates*2.-1.,1.));
    vec2 uv=.5+.495*ray.xz/(1.+max(0.,ray.y));
    vec3 color=texture(u_sky,uv).rgb;
    float haze=smoothstep(-.08,0.,ray.y);
    out_FragColor=vec4(mix(vec3(.56,.68,.73),color,haze),1.);
  }`;

// Cesium executes the sky box before terrain, outside picking and depth
// passes. The scene owns the viewport quad and destroys the sky box.
export function createSkyBox(C,context,image){
  const texture=new C.Texture({context,source:image,flipY:false});
  const rays=new C.Matrix3(),renderState={depthMask:false};
  const command=context.createViewportQuadCommand(skyFragment,{
    pass:C.Pass.ENVIRONMENT,
    renderState:C.RenderState.fromCache(renderState),
    uniformMap:{u_sky:()=>texture,u_skyRays:()=>rays},
  });
  let yaw,pitch,roll,aspect,visible;
  return {
    setView(state,ratio){
      if(yaw===state.yaw&&pitch===state.pitch&&roll===state.roll&&aspect===ratio)return;
      yaw=state.yaw;pitch=state.pitch;roll=state.roll;aspect=ratio;
      visible=skyRays(view([0,0,0],yaw,pitch,roll),aspect,rays);
    },
    update(frame){if(visible&&frame.passes.render)return command;},
    destroy(){texture.destroy();command.shaderProgram.destroy();C.RenderState.removeFromCache(renderState);},
  };
}
