import test from 'node:test';
import assert from 'node:assert/strict';
import {createDetailShaderWarmup} from '../public/near-detail-shaders.js';

test('detail draw waits for nonblocking compilation before Cesium uniform reflection',()=>{
  let complete=false,reflections=0,links=0,released=0;
  const gl={VERTEX_SHADER:1,FRAGMENT_SHADER:2,LINK_STATUS:3,
    getExtension:()=>({COMPLETION_STATUS_KHR:4}),createShader:()=>({}),shaderSource(){},compileShader(){},
    createProgram:()=>({}),attachShader(){},bindAttribLocation(){},linkProgram(){links++;},
    getProgramParameter(program,parameter){if(parameter===4)return complete;assert.equal(complete,true,'LINK_STATUS must never force an unfinished compile');return true;},
    deleteProgram(){released++;},deleteShader(){},useProgram(){},
  };
  const viewer={canvas:{getContext:()=>gl},scene:{updateDerivedCommands(){}}};
  const warmer=createDetailShaderWarmup({VERSION:'1.146.0'},viewer);
  const shader={_vertexShaderText:'vertex',_fragmentShaderText:'fragment',_attributeLocations:{position:0},isDestroyed:()=>false,
    get allUniforms(){assert.equal(complete,true);reflections++;this._program={};return {};}};
  const command={shaderProgram:shader},unrelated={terrain:true},frame={commandList:[unrelated]};
  let appearances=0;
  const model={update:f=>f.commandList.push(command)},original=model.update,entry={gpuPending:new Set(),onGpuReady:()=>appearances++};
  const detach=warmer.attach(model,entry);model.update(frame);
  assert.deepEqual(frame.commandList,[unrelated]);assert.equal(entry.gpuPending.size,1);
  warmer.frame();assert.equal(links,1);assert.equal(reflections,0);
  warmer.frame();assert.equal(reflections,0);
  complete=true;warmer.frame();assert.equal(reflections,1);assert.equal(released,1);
  model.update(frame);assert.deepEqual(frame.commandList,[unrelated,command]);assert.equal(entry.gpuPending.size,0);
  assert.equal(appearances,1);model.update({commandList:[]});assert.equal(appearances,1,'The transition starts once, after shaders finish');
  entry.canDraw=()=>false;const freshLOD={commandList:[unrelated]};model.update(freshLOD);assert.deepEqual(freshLOD.commandList,[unrelated],'An uncorrected incoming terrain LOD suppresses only the detail draw');
  detach();assert.equal(model.update,original);warmer.dispose();
});
test('shader adapter refuses unsupported engines and releases unfinished GL work on disable',()=>{
  assert.throws(()=>createDetailShaderWarmup({VERSION:'next'},{canvas:{getContext:()=>({getExtension:()=>null})}}),/parallel shader/);
  let released=0;
  const gl={getExtension:()=>({COMPLETION_STATUS_KHR:4}),createShader:()=>({}),shaderSource(){},compileShader(){},createProgram:()=>({}),attachShader(){},bindAttribLocation(){},linkProgram(){},deleteProgram(){released++;},deleteShader(){}};
  const warmer=createDetailShaderWarmup({VERSION:'1.146.0'},{canvas:{getContext:()=>gl},scene:{updateDerivedCommands(){}}});
  const shader={_vertexShaderText:'vertex',_fragmentShaderText:'fragment',isDestroyed:()=>false};
  const model={update:f=>f.commandList.push({shaderProgram:shader})};
  const detach=warmer.attach(model,{gpuPending:new Set()});model.update({commandList:[]});warmer.frame();warmer.dispose();detach();
  assert.equal(released,1);assert.equal(warmer.status.pending,0);
});


test('mobile GPUs without parallel compilation retain readiness, clipping and cleanup',()=>{
  const viewer={canvas:{getContext:()=>({getExtension:()=>null})}};
  const warmer=createDetailShaderWarmup({VERSION:'1.146.0'},viewer);
  const unrelated={terrain:true},command={house:true};let draws=false,ready=0;
  const model={update:f=>{if(draws)f.commandList.push(command);}},original=model.update;
  const entry={gpuPending:new Set(),onGpuReady:()=>ready++};
  const detach=warmer.attach(model,entry);
  let frame={commandList:[unrelated]};model.update(frame);assert.equal(ready,0);assert.equal(entry.gpuPending.size,1);
  draws=true;frame={commandList:[unrelated]};model.update(frame);
  assert.deepEqual(frame.commandList,[unrelated,command]);assert.equal(ready,1);assert.equal(entry.gpuPending.size,0);
  assert.equal(warmer.status.mode,'native');assert.equal(warmer.status.compiled,1);
  entry.canDraw=()=>false;frame={commandList:[unrelated]};model.update(frame);
  assert.deepEqual(frame.commandList,[unrelated]);assert.equal(ready,1);
  detach();assert.equal(model.update,original);warmer.dispose();assert.equal(warmer.status.pending,0);
});
