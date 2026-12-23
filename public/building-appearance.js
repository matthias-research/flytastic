import {buildingUuid} from './house-source.js';

// One deterministic, seamless texture shared by all detailed buildings.
let noisePixels;
export function buildingNoiseTexture(C) {
  if(!noisePixels)noisePixels=createNoisePixels();
  return new C.TextureUniform({typedArray:noisePixels,width:256,height:256,repeat:true,
    minificationFilter:C.TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,magnificationFilter:C.TextureMagnificationFilter.LINEAR,maximumAnisotropy:4});
}
export function createNoisePixels() {
  const size = 256, data = new Uint8Array(size * size * 4);
  let state = 0x317ac592;
  const random = () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return (state >>> 0) / 4294967295; };
  // Gradient noise has no flat value-noise squares. Quintic interpolation
  // joins cells with continuous first and second derivatives.
  const gradients = [16, 32, 64].map(n => Array.from({length:n*n}, () => {
    const angle = random() * Math.PI * 2;
    return [Math.cos(angle), Math.sin(angle)];
  }));
  const smooth = x => x * x * x * (x * (x * 6 - 15) + 10);
  const mix = (a, b, t) => a + (b - a) * t;
  function noise(u, v, n, grid) {
    const gx=u*n, gy=v*n, ix=Math.floor(gx), iy=Math.floor(gy);
    const fx=gx-ix, fy=gy-iy;
    const at=(dx,dy) => {
      const g=grid[(((iy+dy)%n+n)%n)*n+((ix+dx)%n+n)%n];
      return g[0]*(fx-dx)+g[1]*(fy-dy);
    };
    return mix(mix(at(0,0),at(1,0),smooth(fx)),mix(at(0,1),at(1,1),smooth(fx)),smooth(fy));
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u=x/size,v=y/size;
    // Integer rotation/shear keeps the texture seamless while breaking up
    // shared grid directions between the overlapping scales.
    const broad = noise(u,v,16,gradients[0])*0.7 + noise(u+v,u-v,32,gradients[1])*0.3;
    const i = (y * size + x) * 4;
    data[i] = Math.round(Math.max(0,Math.min(1,0.5+broad))*255);
    data[i + 1] = Math.round(Math.max(0,Math.min(1,0.5+noise(u,v,64,gradients[2])))*255);
    data[i + 2] = 128; data[i + 3] = 255;
  }
  return data;
}

export const BUILDING_FINISH_GLSL = `
float facadeFinish(vec3 p, vec3 normal, float distanceToEye) {
  // Model-space coordinates stay attached to the surveyed mesh as the camera moves.
  // Triplanar blending avoids stretched patches on differently oriented facades.
  vec3 weights = pow(abs(normal), vec3(4.0));
  weights /= max(dot(weights, vec3(1.0)), 0.0001);
  vec3 broad = vec3(texture(u_buildingNoise, p.yz / 64.0).r,
                    texture(u_buildingNoise, p.xz / 64.0).r,
                    texture(u_buildingNoise, p.xy / 64.0).r);
  vec3 fine = vec3(texture(u_buildingNoise, p.yz / 8.0).g,
                   texture(u_buildingNoise, p.xz / 8.0).g,
                   texture(u_buildingNoise, p.xy / 8.0).g);
  float grainFade = 1.0 - smoothstep(60.0, 220.0, distanceToEye);
  float patchFade = 1.0 - smoothstep(1200.0, 2500.0, distanceToEye);
  // At most ±5% soft plaster variation and ±5% close-up grain.
  return 1.0 + patchFade * (dot(broad, weights) * 2.0 - 1.0) * 0.025
             + grainFade * (dot(fine, weights) * 2.0 - 1.0) * 0.05;
}
float roofFinish(vec2 p, float distanceToEye) {
  // Horizontal projection uses just two samples from the shared texture.
  float broad = texture(u_buildingNoise, p / 64.0).r;
  float fine = texture(u_buildingNoise, p / 8.0).g;
  float grainFade = 1.0 - smoothstep(60.0, 220.0, distanceToEye);
  float patchFade = 1.0 - smoothstep(1200.0, 2500.0, distanceToEye);
  return 1.0 + patchFade * (broad * 2.0 - 1.0) * 0.05
             + grainFade * (fine * 2.0 - 1.0) * 0.05;
}`;

export const BUILDING_LIGHTING_GLSL = `
float buildingLight(vec3 normal, float ambient, float lights) {
  // A dominant world-fixed key reveals orientation; the weaker fill keeps
  // north-facing walls readable without flattening both sides of a corner.
  float sky = mix(0.65, 1.0, clamp(normal.z * 0.5 + 0.5, 0.0, 1.0));
  float key = max(dot(normal, normalize(vec3(-0.55, -0.65, 0.78))), 0.0);
  float fill = max(dot(normal, normalize(vec3(0.65, 0.30, 0.45))), 0.0);
  return 0.28 * ambient * sky + lights * (0.90 * key + 0.12 * fill);
}
`;

// sRGB plaster colors. Keep most buildings near white, with occasional warm
// ochre, muted rose, sage and blue-grey. Separate roof/wall batches share UUIDs.
const palette=[
  0xeadcc1,0xe6ded4,0xe5e2d6,0xeeddbc,0xe9c69f,0xe0c9b8,0xdae0df,0xd2b9a6,
  0xcccac1,0xe5e1db,0xcba59a,0xeee7d7,0xdacca5,0xb1bac1,0xc3c9b8,0xd4a880,
  0xbda998,0xf2eee8,0xe9e1ce,0xebe2c8,0xd7ab95,0xe7c790,0xd7d1c2,0xdcd7cb,
];
export function facadeStyle(identity,fallback){
  const uuid=buildingUuid(identity);
  let seed;
  if(uuid)seed=parseInt(uuid.slice(0,6),16);
  else {
    const key=String(fallback);
    seed=2166136261;
    for(let j=0;j<key.length;j++)seed=Math.imul(seed^key.charCodeAt(j),16777619)>>>0;
  }
  const color=palette[seed%palette.length];
  return [color>>16,(color>>8)&255,color&255,(seed>>>8)&255];
}

export const CHURCH_WINDOW_HEIGHT=0.85;

export const generatedWindowWidth=(seed,multiplier=1)=>Math.min(1.2*(0.196+0.052*((seed/255*7)%1))*multiplier,0.4)*2;

// Four RGBA8 texels per feature, then one fixed-point window cell per wall
// vertex. A zero ratio selects the procedural size. Flags keep black distinct
// from an automatic color and keep the church marker out of user colors.
export const FEATURE_TEXELS=4;
function writeRGB(pixels,offset,hex){
  const rgb=parseInt(hex.slice(1),16);
  pixels[offset]=rgb>>16;pixels[offset+1]=rgb>>8;pixels[offset+2]=rgb;
}
export function facadePixels(styles,vertices,churches=[],settings=[]){
  const size=FEATURE_TEXELS*styles.length+vertices;
  const width=Math.min(size,1024)||1,height=Math.ceil(size/width)||1;
  const pixels=new Uint8Array(width*height*4);
  styles.forEach((style,i)=>{
    const offset=i*FEATURE_TEXELS*4;
    pixels.set(style,offset);
    if(churches[i]==='church')pixels[offset]&=127;
    const a=settings[i];if(!a)return;
    if(a.wallColor)writeRGB(pixels,offset+4,a.wallColor);
    pixels[offset+7]=(a.wallColor?1:0)|(a.roofColor?2:0)|(a.shutters?4:0)|(a.windows===false?8:0);
    if(a.shutters)writeRGB(pixels,offset+8,a.shutterColor??'#48654d');
    const ratio=a.windowWidthRatio??(a.windowWidth===undefined?0:generatedWindowWidth(style[3],a.windowWidth));
    pixels[offset+11]=Math.round(ratio*255);
    if(a.roofColor)writeRGB(pixels,offset+12,a.roofColor);
    pixels[offset+15]=Math.round((a.windowHeightRatio??0)*255);
  });
  return {width,height,pixels};
}
const automaticWallWidth=2.6;
function grid(width,height,variant,spacing){
  if(height<2.65)return;
  const columns=spacing===0?1:Math.max(1,Math.round(width/(spacing??(2.45+(variant%5)*.14))));
  const floors=Math.max(1,Math.round(height/3.2));
  if(columns>250||floors>125)return;
  return [columns/width,floors/height];
}
function put(pixels,vertex,x,y){
  const u=Math.round(x*256),v=Math.round(y*256)+32768;
  const offset=vertex*4;
  pixels[offset]=u>>8;pixels[offset+1]=u;
  pixels[offset+2]=v>>8;pixels[offset+3]=v;
}

// Rotate local mesh coordinates into an east/north/up frame once per tile.
// Keeping translation out of the projections avoids loss of precision in ECEF.
function localPositions(points,m){
  const lon=Math.atan2(m[13],m[12]),lat=Math.atan2(m[14],Math.hypot(m[12],m[13])*(1-.0066943799901413165));
  const s=Math.sin(lon),c=Math.cos(lon),a=Math.sin(lat),b=Math.cos(lat);
  const out=new Float32Array(points.length);
  for(let i=0;i<points.length;i+=3){
    const x=points[i],y=points[i+1],z=points[i+2];
    const X=m[0]*x+m[4]*y+m[8]*z,Y=m[1]*x+m[5]*y+m[9]*z,Z=m[2]*x+m[6]*y+m[10]*z;
    out[i]=c*Y-s*X;
    out[i+1]=b*Z-a*(c*X+s*Y);
    out[i+2]=a*Z+b*(c*X+s*Y);
  }
  return out;
}

// Recover the wall runs from the vertical triangles. Draco can split a
// single planar wall into many disconnected vertices with identical positions.
// Use the same projection across the run so there is no diagonal seam.
export function wallGrid(styles,positions,ids,indices,matrix,{windowSpacing,churches=[],settings=[]}={}){
  const result=facadePixels(styles,positions.length/3,churches,settings),p=localPositions(positions,matrix);
  const corners=new Map(),runs=[],churchesById=new Map();
  // Join touching, coplanar triangles, even if they arrive in separate
  // strips. Rounding each triangle's plane independently splits diagonals.
  function root(run){
    while(run.parent)run=run.parent;
    return run;
  }
  function join(run,i){
    const key=Math.round(p[i]*100)+','+Math.round(p[i+1]*100)+','+Math.round(p[i+2]*100);
    const joint=corners.get(key);
    for(let c=joint;c;c=c.next){
      let other=root(c.run);
      if(other===run)return run;
      if(run.id!==other.id||Math.abs(run.dx*other.dx+run.dy*other.dy)<.999)continue;
      if(other.vertices.length>run.vertices.length)[run,other]=[other,run];
      for(const v of other.vertices)run.vertices.push(v);
      other.vertices.length=0;other.parent=run;
      return run;
    }
    corners.set(key,{run,next:joint});
    return run;
  }
  for(let i=0;i<indices.length;i+=3){
    const j=indices[i]*3,k=indices[i+1]*3,l=indices[i+2]*3,id=Math.round(ids[indices[i]]);
    if(!styles[id]||churches[id]==='tower')continue;
    const x=p[k]-p[j],y=p[k+1]-p[j+1],z=p[k+2]-p[j+2];
    const X=p[l]-p[j],Y=p[l+1]-p[j+1],Z=p[l+2]-p[j+2];
    const nx=y*Z-z*Y,ny=z*X-x*Z,nz=x*Y-y*X,len=Math.hypot(nx,ny);
    if(len<.01||Math.abs(nz)>.15*len)continue;
    const run={id,dx:-ny/len,dy:nx/len,vertices:[j,k,l]};
    runs.push(run);
    join(join(join(run,j),k),l);
  }
  function project({dx,dy,vertices},left,top,sx,sy){
    for(const i of vertices)put(result.pixels,FEATURE_TEXELS*styles.length+i/3,
      (dx*p[i]+dy*p[i+1]-left)*sx,(top-p[i+2])*sy);
  }
  for(const run of runs){
    if(run.parent)continue;
    const {dx,dy,id,vertices}=run;
    let left=Infinity,right=-Infinity,bottom=Infinity;
    for(const i of vertices){
      const u=dx*p[i]+dy*p[i+1];
      left=Math.min(left,u);right=Math.max(right,u);bottom=Math.min(bottom,p[i+2]);
    }
    const spacing=settings[id]?.windowSpacing??windowSpacing;
    if(right-left<(spacing===undefined?automaticWallWidth:0.5))continue;
    // Start the first row below the lower eave, away from gable slopes.
    let l=bottom,r=bottom;
    for(const i of vertices){
      const u=dx*p[i]+dy*p[i+1];
      if(u-left<.15)l=Math.max(l,p[i+2]);
      if(right-u<.15)r=Math.max(r,p[i+2]);
    }
    const top=Math.min(l,r);
    const scale=grid(right-left,top-bottom,styles[id][3],spacing);
    if(!scale)continue;
    if(churches[id]==='church'){
      // Use the lowest eave of the building's window-bearing walls, even
      // when an adjoining tower or gable continues far above the roof.
      if(!churchesById.has(id))churchesById.set(id,[]);
      churchesById.get(id).push({run,left,bottom,top,width:right-left,sx:scale[0]});
    }else project(run,left,top,scale[0],scale[1]);
  }
  for(const walls of churchesById.values()){
    // Explicit spacing also enables narrow strips. Keep those from
    // moving the entire row when the user adjusts the horizontal slider.
    const mainWalls=walls.filter(w=>w.width>=automaticWallWidth);
    let base=Infinity,eave=Infinity;
    for(const wall of mainWalls.length?mainWalls:walls){
      base=Math.min(base,wall.bottom);
      eave=Math.min(eave,wall.top);
    }
    for(const {run,left,bottom,sx} of walls){
      if(bottom<eave)project(run,left,eave,sx,1/(eave-base));
    }
  }
  return result;
}

// Match the unindexed vertex order used by houseGlb.
export function customWallGrid(house,style,appearance){
  const positions=new Float32Array(house.mesh.length*9),indices=[];
  let vertex=0,churchType;
  for(const triangle of house.mesh){
    if(triangle.churchType==='church')churchType='church';
    const wall=triangle.churchType!=='tower'&&triangle.roofColor===null;
    for(const point of triangle.points){
      if(wall)indices.push(vertex);
      positions.set(point,vertex*3);vertex++;
    }
  }
  const matrix=[1,0,0,0,0,1,0,0,0,0,1,0,...house.origin,1];
  return wallGrid([style],positions,new Uint8Array(vertex),indices,matrix,{windowSpacing:appearance?.windowSpacing,churches:[churchType]});
}

export function facadeUniform(C,data){
  return new C.TextureUniform({typedArray:data?.pixels??new Uint8Array([233,231,226,0]),
    width:data?.width??1,height:data?.height??1,repeat:false,
    minificationFilter:C.TextureMinificationFilter.NEAREST,magnificationFilter:C.TextureMagnificationFilter.NEAREST});
}

export const FACADE_VERTEX=`
void vertexMain(VertexInput vsInput,inout czm_modelVertexOutput vsOutput) {
  int start=1;
  #ifdef HAS_SELECTED_FEATURE_ID
  start=model_featuresLength;
  #endif
  ivec2 size=textureSize(u_facadeMap,0);
  int index=start*${FEATURE_TEXELS}+gl_VertexID;
  v_windowCell=vec2(0.0,-128.0);
  if(index<size.x*size.y) {
    vec4 data=texelFetch(u_facadeMap,ivec2(index%size.x,index/size.x),0);
    vec2 cell=round(data.rb*255.0)+round(data.ga*255.0)/256.0;
    v_windowCell=cell-vec2(0.0,128.0);
  }
}`;

export const FACADE_FRAGMENT=`
float windowBox(vec2 p,vec2 radius,vec2 aa){
  vec2 edge=1.0-smoothstep(radius-aa,radius+aa,abs(p));
  return edge.x*edge.y;
}
vec4 houseTexel(int id,int field){
  int width=textureSize(u_facadeMap,0).x;
  int index=id*${FEATURE_TEXELS}+field;
  return texelFetch(u_facadeMap,ivec2(index%width,index/width),0);
}
vec3 houseRoof(int id,vec3 sampled){
  int flags=int(round(houseTexel(id,1).a*255.0));
  if((flags&16)!=0)return vec3(1.0,0.42,0.015);
  return (flags&2)!=0?houseTexel(id,3).rgb:sampled;
}
vec3 facadeColor(int id,float distanceToEye){
  vec4 style=houseTexel(id,0);
  bool church=style.r<0.5;
  if(church)style.r+=128.0/255.0;
  vec3 wall=min(style.rgb*u_houseWalls*255.0/vec3(233.0,231.0,226.0),vec3(1.0));
  #ifdef HAS_SELECTED_FEATURE_ID
  vec4 paint=houseTexel(id,1);
  int flags=int(round(paint.a*255.0));
  if((flags&16)!=0)return vec3(1.0,0.52,0.03);
  if((flags&1)!=0)wall=paint.rgb;
  if((flags&8)!=0)return wall;
  vec4 shutterStyle=houseTexel(id,2);
  vec3 shutterColor=shutterStyle.rgb;
  float shutters=(flags&4)!=0?1.0:0.0;
  float widthRatio=shutterStyle.a;
  float heightRatio=houseTexel(id,3).a;
  #else
  // The isolated editor preview uses live uniforms for slider feedback.
  wall=mix(wall,u_wallOverride.rgb,u_wallOverride.a);
  if(u_windows<0.5)return wall;
  vec3 shutterColor=u_shutterColor;
  float shutters=u_shutters;
  float widthRatio=u_windowWidthRatio;
  float heightRatio=u_windowHeightRatio;
  #endif
  // Differentiate the continuous coordinates, before repeating the pattern.
  // Suppress subpixel details on oblique and distant walls during flight.
  vec2 aa=max(fwidth(v_windowCell)*0.55,vec2(0.0004));
  float fade=(1.0-smoothstep(280.0,650.0,distanceToEye))*(1.0-smoothstep(0.10,0.30,max(aa.x,aa.y)));
  if(fade<=0.0||v_windowCell.y<0.0)return wall;
  vec2 halfSize=vec2(1.2*(0.196+0.052*fract(style.a*7.0)),0.226+0.045*fract(style.a*13.0));
  vec2 coordinates=v_windowCell;
  float centerY=0.46;
  if(church){
    // The church row spans the entire wall below the eave. Start its
    // recess at the roof edge and leave room for a sill above ground.
    if(coordinates.y>=1.0)return wall;
    halfSize.y=(heightRatio>0.0?heightRatio:${CHURCH_WINDOW_HEIGHT})*0.5;
    centerY=0.025+halfSize.y;
  }else if(heightRatio>0.0){
    // Start each repeat at the existing window's upper recess. Keep that
    // edge fixed while the bottom extends down, even across the old cell edge.
    coordinates.y-=0.46-halfSize.y-0.025;
    if(coordinates.y<0.0)return wall;
    halfSize.y=heightRatio*0.5;
    centerY=0.025+halfSize.y;
  }
  vec2 cell=floor(coordinates),p=fract(coordinates)-vec2(0.5,centerY);
  // New widths are a fraction of each cell. Preserve saved multiplier widths.
  halfSize.x=widthRatio>0.0?widthRatio*0.5:min(halfSize.x*u_windowWidth,0.40);
  float recess=windowBox(p,halfSize+0.025,aa);
  float frame=windowBox(p-vec2(0.006,0.011),halfSize,aa);
  float pane=windowBox(p-vec2(0.006,0.011),halfSize-0.029,aa);
  float mullion=windowBox(p,vec2(0.010,halfSize.y),aa);
  float detail=1.0-smoothstep(0.01,0.065,max(aa.x,aa.y));
  float variation=fract(dot(cell,vec2(0.38197,0.61803))+style.a*11.0);
  vec3 glass=mix(vec3(0.22,0.27,0.29),vec3(0.42,0.49,0.54),variation);
  glass*=1.0-0.22*p.y;
  vec3 color=mix(wall,wall*0.53,recess);
  float shutterWidth=min(halfSize.x*0.48,max(0.0,0.5-halfSize.x-0.035)*0.5);
  float shutter=windowBox(vec2(abs(p.x)-(halfSize.x+shutterWidth+0.035),p.y),vec2(shutterWidth,halfSize.y),aa)*shutters*smoothstep(0.005,0.02,shutterWidth);
  float slat=0.88+0.12*smoothstep(0.25,0.65,fract(p.y*36.0));
  color=mix(color,shutterColor*mix(1.0,slat,detail),shutter);
  color=mix(color,mix(wall,vec3(0.92),0.62),frame);
  color=mix(color,glass,pane*(1.0-detail*mullion));
  float sill=windowBox(p-vec2(0.0,halfSize.y+0.025),vec2(halfSize.x+0.046,0.016),aa);
  return mix(wall,mix(color,wall*1.09,sill*detail),fade);
}`;
