import {faceBaseColor} from './house-geometry.js';
export const colorRgb=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255);
export function faceColorPixels(house,colors={}){
  const pixels=new Uint8Array(1024*64*4);
  house?.faces.forEach((face,index)=>{pixels.set(colorRgb(faceBaseColor(house,face,colors)).map(v=>Math.round(v*255)),index*4);pixels[index*4+3]=255;});
  return pixels;
}
export function faceColorTexture(C,house,colors={}){
  return new C.TextureUniform({typedArray:house?.pixels??faceColorPixels(house,colors),width:1024,height:64,repeat:false,minificationFilter:C.TextureMinificationFilter.NEAREST,magnificationFilter:C.TextureMagnificationFilter.NEAREST});
}
export function houseColorUniforms(C,house,colors={},hasTexture=false){
  return {u_faceColors:{type:C.UniformType.SAMPLER_2D,value:faceColorTexture(C,house,colors)},u_photoTexture:{type:C.UniformType.FLOAT,value:hasTexture?1:0}};
}
export const houseColorFragment=`
  float colorFace=floor(fsInput.attributes.house_face+0.5);
  vec3 base=czm_srgbToLinear(texture(u_faceColors,vec2((mod(colorFace,1024.0)+0.5)/1024.0,(floor(colorFace/1024.0)+0.5)/64.0)).rgb);
  material.diffuse=mix(base,material.diffuse,material.alpha*u_photoTexture);
  material.alpha=1.0;
`;
