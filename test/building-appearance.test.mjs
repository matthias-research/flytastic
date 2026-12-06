import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {correctAmbientOcclusionShader} from '../public/ao-depth.js';
import {configureAmbientOcclusion} from '../public/ambient-occlusion.js';
import {createNoisePixels} from '../public/building-appearance.js';

const engineShader=()=>readFile(new URL('../node_modules/@cesium/engine/Source/Shaders/PostProcessStages/AmbientOcclusionGenerate.glsl',import.meta.url),'utf8');
test('AO reconstructs raw logarithmic depth using the pinned engine shader',async()=>{
  const shader=correctAmbientOcclusionShader(await engineShader());
  assert.ok(shader.includes('czm_windowToEyeCoordinates(screenCoordinate, rawDepth)'));
  assert.ok(!shader.includes('float depth = czm_readDepth(depthTexture, uv)'));
  assert.ok(shader.includes('planeSeparation <= depthTolerance'));
  assert.throws(()=>correctAmbientOcclusionShader('different engine'),/Unsupported Cesium/);
});
test('AO falls back on unsupported GPUs and can be toggled without rebuilding the scene',async()=>{
  const generate={fragmentShader:await engineShader()},stage={enabled:false,get:()=>generate,uniforms:{}},scene={postProcessStages:{ambientOcclusion:stage},requestRender(){}};
  const C={VERSION:'1.146.0',PostProcessStageLibrary:{isAmbientOcclusionSupported:()=>true}};
  const ao=configureAmbientOcclusion(C,{scene});assert.equal(ao.status.enabled,true);
  assert.equal(ao.status.directionCount*ao.status.stepCount,32);
  ao.setEnabled(false);assert.equal(stage.enabled,false);ao.setEnabled(true);assert.equal(stage.enabled,true);
  C.PostProcessStageLibrary.isAmbientOcclusionSupported=()=>false;
  const fallback=configureAmbientOcclusion(C,{scene});fallback.setEnabled(true);assert.equal(stage.enabled,false);
});
test('procedural material noise is deterministic, opaque and shared at a bounded resolution',()=>{
  const a=createNoisePixels(),b=createNoisePixels();assert.equal(a.length,256*256*4);assert.deepEqual(a,b);
  const coarse=new Set(),fine=new Set();for(let i=0;i<a.length;i+=4){coarse.add(a[i]);fine.add(a[i+1]);assert.equal(a[i+3],255);}
  assert.ok(coarse.size>80&&fine.size>80,'Both noise scales contain smooth variation');
});
