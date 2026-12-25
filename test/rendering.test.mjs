import assert from 'node:assert/strict';
import test from 'node:test';
import {createFrameLoop,renderingSettings,scenePixelRatio} from '../public/rendering.js';
import {createLabelSelection} from '../public/geographic-labels.js';
import {createLabelVisibility} from '../public/renderers/label-visibility.js';

test('desktop keeps continuous rendering, full resolution and both effects',()=>{
  const desktop={renderOnDemand:false,reducedResolution:false,ao:true,antialiasing:true};
  const mobile={renderOnDemand:true,reducedResolution:true,ao:false,antialiasing:false};
  assert.deepEqual(renderingSettings(new URLSearchParams(),false),desktop);
  assert.deepEqual(renderingSettings(new URLSearchParams(),true),mobile);
  assert.deepEqual(renderingSettings(new URLSearchParams('ao=0'),false),{...desktop,ao:false});
  assert.deepEqual(renderingSettings(new URLSearchParams('antialiasing=1&renderOnDemand=0'),true),
    {...mobile,antialiasing:true,renderOnDemand:false});
  for(const ratio of [.8,1,1.25,1.5,2,3]){
    assert.equal(scenePixelRatio(ratio,false),Math.min(ratio,2));
    assert.ok(scenePixelRatio(ratio,true)<scenePixelRatio(ratio,false));
  }
  assert.equal(scenePixelRatio(3,true),1);
});

test('the frame loop sleeps without polling and coalesces wake-ups without integrating idle time',t=>{
  const callbacks=new Map(),frames=[];
  let id=0,busy=true;
  const globals={document:{hidden:false},requestAnimationFrame:f=>{callbacks.set(++id,f);return id;},
    cancelAnimationFrame:id=>callbacks.delete(id)};
  Object.assign(globalThis,globals);
  t.after(()=>{for(const key of Object.keys(globals))delete globalThis[key];});
  const loop=createFrameLoop((now,resuming)=>{frames.push([now,resuming]);return busy;});
  function advance(now){
    assert.equal(callbacks.size,1);
    const [id,f]=callbacks.entries().next().value;callbacks.delete(id);f(now);
  }
  loop.wake();assert.equal(callbacks.size,0);
  loop.start();advance(0);advance(1000);
  assert.equal(loop.sleeping,false);
  busy=false;advance(1100);advance(1200);advance(1500);
  assert.equal(loop.sleeping,true);assert.equal(callbacks.size,0);
  loop.wake();loop.wake();advance(10000);advance(10016);
  assert.deepEqual(frames.slice(-2),[[10000,true],[10016,false]]);
  loop.stop();loop.wake();assert.equal(callbacks.size,0);
});

test('stable labels reuse worker results until the view, terrain mesh or selection changes',()=>{
  const tile={data:{renderedMesh:{}}},tiles=new Set([tile]);
  const terrain=createLabelVisibility({}, {scene:{globe:{_surface:{_tilesRenderedThisFrame:tiles}}}});
  assert.equal(terrain.terrainChanged(),true);
  assert.equal(terrain.terrainChanged(),false);
  tile.data.renderedMesh={};
  assert.equal(terrain.terrainChanged(),true,'A finer mesh can replace the previous one in place');
  let calls=0;
  const renderer={*labelAltitudes(){calls++;yield 'waiting';return [.8];},projectLabel:()=>({x:20,y:20})};
  const selection=createLabelSelection(renderer,{peaks:[{east:0,north:0,name:'A',group:'peaks',elevation:740}]},{peaks:true},()=>0);
  const frame=(now,view)=>selection.frame({eye:[0,1,0]},now,100,100,view);
  frame(0,'first');const selected=frame(16,'first');
  assert.equal(frame(10000,'first'),selected);
  assert.equal(calls,1);
  frame(11000,'second');frame(11016,'second');
  assert.equal(calls,2);
  selection.invalidate();frame(11032,'second');
  assert.equal(calls,3);
});
