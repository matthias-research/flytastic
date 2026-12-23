import {buildingUuid,sourceKey} from './house-source.js';
import {CHURCH_WINDOW_HEIGHT,facadeStyle,generatedWindowWidth} from './building-appearance.js';

export const appearanceKey=source=>`appearance:${buildingUuid(source.buildingId)||sourceKey(source)}`;
export async function appearanceId(source){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(appearanceKey(source)));
  return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
}

// Resolve automatic values using the source building's seed, including
// older edits that stored a width multiplier instead of a percentage.
export function resolvedAppearance(source,triangles,style,appearance={}){
  const hex=rgb=>'#'+Array.from(rgb,v=>Math.round(v).toString(16).padStart(2,'0')).join('');
  const roof=triangles.find(t=>t.roofColor)?.roofColor;
  const defaults=style||facadeStyle(source.buildingId,`${source.tile.url}:${source.part}:${source.feature}`);
  const seed=defaults[3],church=triangles.some(t=>t.churchType==='church');
  const {windowWidth,...settings}=appearance;
  return {
    roofColor:roof?hex(roof):'#827468',wallColor:hex(defaults.slice(0,3)),
    windowWidthRatio:generatedWindowWidth(seed,windowWidth),
    windowSpacing:2.45+(seed%5)*0.14,
    windowHeightRatio:church?CHURCH_WINDOW_HEIGHT:(0.226+0.045*((seed/255*13)%1))*2,
    ...settings,
  };
}

export function validateAppearance(value) {
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Invalid house appearance.');
  const result={};
  for(const [key,v] of Object.entries(value)) {
    if(['roofColor','wallColor','shutterColor'].includes(key)&&typeof v==='string'&&/^#[a-f\d]{6}$/i.test(v))result[key]=v.toLowerCase();
    else if(key==='windowWidth'&&typeof v==='number'&&Number.isFinite(v)&&v>=0.5&&v<=1.4)result[key]=v;
    else if(key==='windowWidthRatio'&&typeof v==='number'&&Number.isFinite(v)&&v>=0.1&&v<=1)result[key]=v;
    else if(key==='windowHeightRatio'&&typeof v==='number'&&Number.isFinite(v)&&v>=0.1&&v<=1)result[key]=v;
    else if(key==='windowSpacing'&&typeof v==='number'&&Number.isFinite(v)&&(v===0||v>=1&&v<=20))result[key]=v;
    else if(['windows','shutters'].includes(key)&&typeof v==='boolean')result[key]=v;
    else throw Error('Invalid house appearance parameter: '+key);
  }
  return result;
}
export function appearanceUniforms(C,appearance={}) {
  const rgb=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255);
  const override=hex=>new C.Cartesian4(...rgb(hex||'#000000'),hex?1:0);
  return {
    u_roofOverride:{type:C.UniformType.VEC4,value:override(appearance.roofColor)},
    u_wallOverride:{type:C.UniformType.VEC4,value:override(appearance.wallColor)},
    u_windowWidth:{type:C.UniformType.FLOAT,value:appearance.windowWidth??1},
    u_windowWidthRatio:{type:C.UniformType.FLOAT,value:appearance.windowWidthRatio??-1},
    u_windowHeightRatio:{type:C.UniformType.FLOAT,value:appearance.windowHeightRatio??-1},
    u_windows:{type:C.UniformType.FLOAT,value:appearance.windows===false?0:1},
    u_shutters:{type:C.UniformType.FLOAT,value:appearance.shutters?1:0},
    u_shutterColor:{type:C.UniformType.VEC3,value:new C.Cartesian3(...rgb(appearance.shutterColor||'#48654d'))},
  };
}
