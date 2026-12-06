import {correctAmbientOcclusionShader} from './ao-depth.js';

// The depth adapter matches the Cesium version pinned by both projects.
export function configureAmbientOcclusion(C,viewer,{enabled=true}={}) {
  const stage=viewer.scene.postProcessStages.ambientOcclusion;
  const supported=C.VERSION==='1.146.0'&&C.PostProcessStageLibrary.isAmbientOcclusionSupported(viewer.scene);
  if(supported){
    const generate=stage.get(0);
    generate._fragmentShader=correctAmbientOcclusionShader(generate.fragmentShader);
    Object.assign(stage.uniforms,{intensity:0.9,bias:0.5,lengthCap:0.18,directionCount:4,stepCount:8});
  }
  stage.enabled=supported&&enabled;
  return {
    setEnabled(value){stage.enabled=supported&&Boolean(value);viewer.scene.requestRender();},
    get status(){return {supported,enabled:stage.enabled,depthCorrected:supported,directionCount:stage.uniforms.directionCount,stepCount:stage.uniforms.stepCount};},
  };
}
