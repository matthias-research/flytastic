import {osmLayer,osmLayers,streetLayers} from '../osm.js';
import {createRouteTileStore} from '../route-tiles.js';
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

// Nearby national route tiles. Cesium builds geometry asynchronously. Limit
// the number of positions handed to its workers in any one animation frame.
export function createOsmOverlay(C,viewer,wake){
  const groups=osmLayers.map(style=>({style,ways:[],next:0,batches:[],enabled:false}));
  const tiles=createRouteTileStore(fetch,wake);
  let lastView,labelRevision=0,building=false;
  let loaded=false,opacity=0,error='',revision=-1,selected=[];
  function clearGeometry(){
    loaded=false;
    for(const group of groups){
      for(const batch of group.batches)viewer.scene.groundPrimitives.remove(batch);
      group.batches=[];group.ways=[];group.next=0;group.routes=undefined;group.ready=false;
    }
  }
  function clear(){tiles.clear();clearGeometry();revision=-1;}
  function fail(reason){clearGeometry();error=reason.message||String(reason);console.warn('Route overlay unavailable',reason);}
  function view(){
    const camera=viewer.camera,p=camera.positionCartographic;
    const result={longitude:C.Math.toDegrees(p.longitude),latitude:C.Math.toDegrees(p.latitude),height:p.height};
    const canvas=viewer.scene.canvas;
    const ray=camera.getPickRay(new C.Cartesian2(canvas.clientWidth/2,canvas.clientHeight/2));
    const hit=ray&&viewer.scene.globe.pick(ray,viewer.scene);
    if(hit){const target=C.Cartographic.fromCartesian(hit);result.targetLongitude=C.Math.toDegrees(target.longitude);result.targetLatitude=C.Math.toDegrees(target.latitude);}
    return result;
  }
  function refresh(pose,terrainRevision){
    const canvas=viewer.scene.canvas;
    // The initial update starts the index download. Select tiles once it arrives.
    const key=[...pose.eye,pose.yaw,pose.pitch,pose.roll,pose.near,canvas.clientWidth,canvas.clientHeight,terrainRevision,tiles.indexed].join('/');
    if(lastView!==key){
      tiles.update(view(),selected);
      lastView=key;
    }
    const state=tiles.state;error=state.error;
    if(revision!==state.revision){
      revision=state.revision;clearGeometry();labelRevision++;
      const lookup=new Map(groups.map(g=>[g.style.id,g]));
      for(const way of state.ways){
        for(const id of way.layers??[osmLayer(way.tags)])lookup.get(id)?.ways.push(way);
      }
      loaded=true;
    }
    return state.loading;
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
    get building(){return building;},
    get labelRevision(){return labelRevision;},
    get labelRoutes(){
      if(!loaded||!opacity)return [];
      return groups.filter(g=>g.enabled&&g.names&&g.next===g.ways.length&&g.batches.every(b=>b.ready))
        .map(g=>g.routes??=buildLabelRoutes(g.style.id,g.ways));
    },
    set(layers,alpha,streetNames,tunnelNames){
      lastView=undefined;labelRevision++;
      opacity=alpha;error='';selected=layers;if(tiles.state.error)tiles.retry();
      for(const group of groups){
        group.enabled=layers.includes(group.style.id);
        group.names=group.style.id==='tunnels'?tunnelNames:streetNames&&streetLayers.includes(group.style.id);
        for(const batch of group.batches){
          batch.show=group.enabled&&opacity>0;
          batch.appearance.material.uniforms.color.alpha=opacity*(group.style.alpha??1);
        }
      }
      if(!layers.length)clear();
      else if(!C.GroundPolylinePrimitive.isSupported(viewer.scene))fail(Error('Ground polylines unavailable'));
    },
    frame(pose,terrainRevision){
      let pending=0,count=0,next,loading=false;
      if(selected.length&&opacity>0)try{loading=refresh(pose,terrainRevision);}catch(reason){fail(reason);}
      if(loaded&&opacity>0){
        for(const group of groups)if(group.enabled){
          count+=group.next;
          if(group.ready)continue;
          const before=pending;
          for(const batch of group.batches)if(!batch.ready)pending++;
          if(group.next<group.ways.length)next??=group;
          else if(pending===before){group.ready=true;labelRevision++;}
        }
        if(next&&pending<2)try{addBatch(next);}catch(e){fail(e);}
      }
      building=loaded&&Boolean(next||pending);
      return {loading:!error&&Boolean(loading||building),error,count,opacity};
    },
    dispose:clear,
  };
}
