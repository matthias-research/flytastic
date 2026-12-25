// Bake a full hemisphere once. All the volumetric sampling and sun shadow
// integration happens here, outside the viewer.
import {writeFile} from 'node:fs/promises';
import {chromium} from 'playwright';

const source=`#version 300 es
precision highp float;
precision highp sampler3D;
uniform sampler3D field;
uniform float size;
out vec4 pixel;

float noise3(vec3 p){return texture(field,(p+.5)/128.).r-.5;}
float fractal(vec3 p){
  float v=0.,a=1.;
  for(int i=0;i<8;i++){
    v+=a*noise3(p);
    p=p.zxy*2.07+vec3(15.1,37.2,6.5);
    a*=.54;
  }
  return v;
}
// Thin, wind-stretched ice clouds above the cumulus.
float cirrus(vec2 p){
  vec3 q=vec3(mat2(.89,.456,-.456,.89)*p,12.8);
  q.y+=fractal(q*.78)*.38;
  q.x+=fractal(q*.59+12.)*.35;
  float wisps=fractal(q*vec3(1.35,5.,1.));
  float cover=fractal(q*vec3(.62,1.7,1.)+8.);
  return smoothstep(-.16,.57,cover+.55*wisps)*(.69+.4*wisps);
}
// Condensation starts at a common base. Larger pockets grow taller and
// finer turbulence erodes their upper edges.
float density(vec3 p){
  float h=p.z-2.;
  vec3 q=vec3(p.xy-vec2(h*.25,0.),h*.9)+vec3(18.3,51.6,2.1);
  float shape=noise3(q*.76)+.62*noise3(q*1.53)+.34*noise3(q*3.2);
  float edge=shape-.20-.32*h-.35*h*h-.32*exp(-16.*h);
  if(edge<-.26)return 0.;
  return max(0.,edge+.29*fractal(q*7.8))*smoothstep(0.,.12,h);
}
vec3 atmosphere(vec3 ray){
  float z=max(0.,ray.z);
  vec3 blue=mix(vec3(.8,.9,1.),vec3(.01,.49,.978),1.-exp(-6.1*z));
  blue-=vec3(.0,.095,.095)*smoothstep(.36,1.,z);
  vec3 sun=normalize(vec3(-.66,-.22,.76));
  float forward=max(0.,dot(sun,ray));
  blue+=vec3(.16,.115,.04)*pow(forward,7.);
  float high=cirrus(ray.xy/max(.13,z+.09));
  vec3 sky=mix(blue,vec3(.96,.975,1.),high*smoothstep(.04,.26,z));
  if(z<.025)return sky;
  float slope=sqrt(z*z+.002);
  float stepSize=1.4/160.;
  float jitter=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
  vec3 light=vec3(0.);
  float through=1.;
  for(int i=0;i<160;i++){
    float height=2.+(float(i)+jitter)*stepSize;
    vec3 p=vec3(ray.xy*height/slope,height);
    float d=density(p);
    if(d<=0.)continue;
    float shadow=0.,distance=.018;
    for(int j=0;j<8;j++){
      vec3 s=p+sun*distance;
      if(s.z>3.4)break;
      shadow+=density(s)*distance*.68;
      distance*=1.72;
    }
    float h=height-2.;
    vec3 bounce=mix(vec3(.56,.64,.8),vec3(.82,.89,1.),smoothstep(.0,.8,h));
    float lit=.72*exp(-18.*shadow)+.28*exp(-4.*shadow);
    vec3 color=bounce+lit*vec3(.48,.41,.29)+.10*forward*forward;
    float alpha=1.-exp(-d*stepSize*52./slope);
    light+=through*alpha*color;
    through*=1.-alpha;
    if(through<.003)break;
  }
  return mix(sky,sky*through+light,smoothstep(.05,.21,z)*(.7+.3*smoothstep(.1,.48,z)));
}
void main(){
  // Inverse stereographic projection. The entire horizon is a single
  // circle, with no edge to join at north or singularity at the zenith.
  vec2 p=(gl_FragCoord.xy/size-.5)/.495;
  float r2=dot(p,p);
  vec3 ray=vec3(2.*p,1.-r2)/(1.+r2);
  vec3 c=atmosphere(ray);
  pixel=vec4(c,1.);
}`;

const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const page=await browser.newPage();
  const image=await page.evaluate(({source,size})=>{
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=size;
    const gl=canvas.getContext('webgl2',{alpha:false,antialias:false});
    const program=gl.createProgram();
    function attach(type,code){
      const shader=gl.createShader(type);
      gl.shaderSource(shader,code);gl.compileShader(shader);
      if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program,shader);
    }
    attach(gl.VERTEX_SHADER,`#version 300 es
      void main(){gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0.,1.);}`);
    attach(gl.FRAGMENT_SHADER,source);
    gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    gl.uniform1f(gl.getUniformLocation(program,'size'),size);
    const values=new Uint8Array(128**3);
    let seed=492787;
    for(let i=0;i<values.length;i++){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      values[i]=seed>>>24;
    }
    gl.bindTexture(gl.TEXTURE_3D,gl.createTexture());
    gl.texParameteri(gl.TEXTURE_3D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
    gl.texImage3D(gl.TEXTURE_3D,0,gl.R8,128,128,128,0,gl.RED,gl.UNSIGNED_BYTE,values);
    gl.drawArrays(gl.TRIANGLES,0,3);
    const result=canvas.toDataURL('image/jpeg',.92);
    if(gl.getError()||gl.isContextLost()||!result.startsWith('data:image/jpeg;'))throw Error('Sky rendering failed');
    return result.split(',')[1];
  },{source,size:2048});
  await writeFile(new URL('../public/sky.jpg',import.meta.url),Buffer.from(image,'base64'));
}finally{await browser.close();}
