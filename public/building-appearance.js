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
