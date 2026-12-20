// Both the original source and replacement primitives call this exact material.
// Coordinates are the undisplaced, Y-up source tree coordinates, not world space.
export const TREE_FINISH_GLSL = `
float treeHash(vec3 p) {return fract(sin(dot(p,vec3(127.1,311.7,74.7)))*43758.5453);}
float treePatch(vec3 p) {
  vec3 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(mix(treeHash(i),treeHash(i+vec3(1,0,0)),f.x),mix(treeHash(i+vec3(0,1,0)),treeHash(i+vec3(1,1,0)),f.x),f.y),
    mix(mix(treeHash(i+vec3(0,0,1)),treeHash(i+vec3(1,0,1)),f.x),mix(treeHash(i+vec3(0,1,1)),treeHash(i+vec3(1,1,1)),f.x),f.y),f.z);
}
vec3 treeFinish(vec3 color,vec3 reference,vec3 normalEC,vec3 positionEC) {
  float canopy=smoothstep(0.28,0.36,reference.y);
  vec3 p=reference*16.0;
  // The same screen-footprint filter applies to every LOD, including originals.
  float footprint=max(length(dFdx(p)),length(dFdy(p)));
  float fade=1.0-smoothstep(0.5,1.5,footprint);
  float cluster=0.5;
  #ifndef TREE_TEXTURE_OFF
  if(fade>0.0) cluster=treePatch(p);
  #endif
  float variation=1.0+(cluster-0.5)*0.5*fade;
  vec3 normal=normalize(normalEC);
  vec3 dx=dFdx(positionEC),dy=dFdy(positionEC);
  vec3 r1=cross(dy,normal),r2=cross(normal,dx);
  float determinant=dot(dx,r1);
  vec3 gradient=sign(determinant)*(dFdx(cluster)*r1+dFdy(cluster)*r2);
  normal=normalize(max(abs(determinant),0.000001)*normal-0.22*gradient*canopy*fade);
  vec3 worldPosition=(czm_inverseView*vec4(positionEC,1.0)).xyz;
  vec3 up=normalize(worldPosition);
  vec3 east=normalize(cross(vec3(0,0,1),up));
  vec3 north=cross(up,east);
  vec3 worldNormal=normalize(mat3(czm_inverseView)*normal);
  vec3 localNormal=vec3(dot(worldNormal,east),dot(worldNormal,north),dot(worldNormal,up));
  float light=0.62+0.27*max(dot(localNormal,normalize(vec3(.4,-.8,.45))),0.0)
    +0.16*max(dot(localNormal,normalize(vec3(-.7,.35,.65))),0.0)
    +0.06*max(localNormal.z,0.0);
  return mix(vec3(0.25,0.18,0.11),color*variation,canopy)*light;
}`;

export function treeTextureDefine() {
  return typeof location !== 'undefined' && new URLSearchParams(location.search).get('treeTexture') === '0'
    ? '#define TREE_TEXTURE_OFF\n' : '';
}
