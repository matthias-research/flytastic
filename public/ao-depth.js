// Narrow adapter for the pinned Cesium 1.146.0 AO stage, before shader compilation.
// Keep Cesium's sampling and composition; improve only depth reconstruction/noise rejection.
export function correctAmbientOcclusionShader(source) {
  const start=source.indexOf('vec4 pixelToEye(vec2 screenCoordinate)');
  const end=source.indexOf('// Reconstruct surface normal',start);
  const sample='vec3 stepVector = samplePositionEC.xyz - positionEC.xyz;';
  if(start<0||end<0||!source.includes(sample))throw Error('Unsupported Cesium AO shader layout');
  return (source.slice(0,start)+`vec4 pixelToEye(vec2 screenCoordinate)
{
    vec2 uv = screenCoordinate / czm_viewport.zw;
    float rawDepth = texture(depthTexture, uv).r;
    if (rawDepth >= 1.0) return vec4(0.0, 0.0, -czm_currentFrustum.y, 1.0);
    // The vec2 overload accepts raw logarithmic depth and preserves precision.
    vec4 position = czm_windowToEyeCoordinates(screenCoordinate, rawDepth);
    return vec4(position.xyz / position.w, 1.0);
}

`+source.slice(end)).replace(sample, sample+`
            // Do not treat depth quantization on a flat plane as an occluder.
            float planeSeparation = dot(normalEC, stepVector);
            float depthTolerance = max(0.015, length(positionEC.xyz) * 0.000002);
            if (planeSeparation <= depthTolerance || dot(stepVector, stepVector) < 1e-10) continue;`);
}
