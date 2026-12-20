import {osmLayer,osmLayers,streetLayers} from '../osm.js';
import {buildLabelRoutes} from '../route-labels.js';

// The projected footprint narrows considerably at flight angles. Reserve
// one extra pixel on each side for a soft edge against bright photography.
function lineMaterial(C,style,opacity){
  const color=C.Color.fromCssColorString(style.color).withAlpha(opacity*(style.alpha??1));
  const rim=C.Color.fromCssColorString(style.id==='rail'?'#eff3f5':'#202634');
  return new C.Material({fabric:{type:'FlytasticRoute',uniforms:{color,rim,dash:style.dash??0},source:`
    in float v_polylineAngle;
    czm_material czm_getMaterial(czm_materialInput inputData) {
      czm_material m=czm_getDefaultMaterial(inputData);
      float t=inputData.st.t;
      float edge=min(t,1.0-t)/max(fwidth(t),0.001);
      float coverage=smoothstep(0.0,1.0,edge);
      if(dash>0.0) {
        vec2 direction=vec2(cos(v_polylineAngle),-sin(v_polylineAngle));
        float phase=fract(dot(gl_FragCoord.xy,direction)/(dash*czm_pixelRatio));
        coverage*=1.0-smoothstep(0.26,0.36,abs(phase-0.5));
      }
      float border=0.5*(1.0-smoothstep(0.4,1.3,edge));
      m.diffuse=czm_gammaCorrect(mix(color.rgb,rim.rgb,border));
      m.alpha=color.a*coverage;
      return m;
    }
  `}});
}

// One local extract. Cesium builds the ground geometry asynchronously. Limit
// the number of positions handed to its workers in any one animation frame.
export function createOsmOverlay(C,viewer){
  const groups=osmLayers.map(style=>({style,ways:[],next:0,batches:[],enabled:false}));
  let request,loaded=false,opacity=0,error='';
  function clear(){
    request?.abort();request=undefined;loaded=false;
    for(const group of groups){
      for(const batch of group.batches)viewer.scene.groundPrimitives.remove(batch);
      group.batches=[];group.ways=[];group.next=0;group.routes=undefined;
    }
  }
  function fail(reason){
    clear();error=reason.message||String(reason);console.warn('Interlaken overlay unavailable',reason);
  }
  async function load(){
    const controller=request=new AbortController();
    try{
      if(!C.GroundPolylinePrimitive.isSupported(viewer.scene))throw Error('Ground polylines unavailable');
      const response=await fetch('/overlays/interlaken.json',{signal:controller.signal});
      if(!response.ok)throw Error('HTTP '+response.status);
      const data=await response.json();
      if(controller.signal.aborted)return;
      if(data.format!=='flytastic-ways-v1'||!Array.isArray(data.ways)||!data.ways.length)throw Error('Invalid Interlaken extract');
      const lookup=new Map(groups.map(g=>[g.style.id,g]));
      for(const way of data.ways)lookup.get(osmLayer(way.tags))?.ways.push(way);
      loaded=true;request=undefined;
    }catch(e){if(!controller.signal.aborted)fail(e);}
  }
  function addBatch(group){
    const {style,ways}=group,instances=[];
    let vertices=0;
    while(group.next<ways.length&&vertices<4096){
      const positions=C.Cartesian3.fromDegreesArray(ways[group.next++].coordinates);
      vertices+=positions.length;
      instances.push(new C.GeometryInstance({geometry:new C.GroundPolylineGeometry({positions,width:style.width+2})}));
    }
    const material=lineMaterial(C,style,opacity);
    group.batches.push(viewer.scene.groundPrimitives.add(new C.GroundPolylinePrimitive({
      geometryInstances:instances,appearance:new C.PolylineMaterialAppearance({material}),
      classificationType:C.ClassificationType.TERRAIN,allowPicking:false,asynchronous:true,
    })));
  }
  return {
    get labelRoutes(){
      if(!loaded||!opacity)return [];
      return groups.filter(g=>g.enabled&&g.names&&g.next===g.ways.length&&g.batches.every(b=>b.ready))
        .map(g=>g.routes??=buildLabelRoutes(g.style.id,g.ways));
    },
    set(layers,alpha,streetNames,tunnelNames){
      opacity=alpha;error='';
      for(const group of groups){
        group.enabled=layers.includes(group.style.id);
        group.names=group.style.id==='tunnels'?tunnelNames:streetNames&&streetLayers.includes(group.style.id);
        for(const batch of group.batches){
          batch.show=group.enabled&&opacity>0;
          batch.appearance.material.uniforms.color.alpha=opacity*(group.style.alpha??1);
        }
      }
      if(!layers.length)clear();
      else if(!request&&!loaded)load();
    },
    frame(){
      let pending=0,count=0,next;
      if(loaded&&opacity>0){
        for(const group of groups)if(group.enabled){
          for(const batch of group.batches)if(!batch.ready)pending++;
          count+=group.next;
          if(group.next<group.ways.length)next??=group;
        }
        if(next&&pending<2)try{addBatch(next);}catch(e){fail(e);}
      }
      return {loading:!error&&Boolean(request||next||pending),error,count,opacity};
    },
    dispose:clear,
  };
}
