// Ordered from the most prominent routes to local detail. Widths are in pixels.
export const osmLayers=[
  {id:'motorway',label:'Autobahnen und Autostrassen',color:'#ff8a36',width:5},
  {id:'primary',label:'Hauptstrassen',color:'#ffda45',width:4},
  {id:'secondary',label:'Nebenstrassen',color:'#ffffff',width:3},
  {id:'local',label:'Quartierstrassen',color:'#cbd2d9',width:2},
  {id:'trails',label:'Wanderwege und Pfade',color:'#ff4545',width:2,dash:12},
  {id:'cycle',label:'Velowege',color:'#b85cff',width:3},
  {id:'pistes',label:'Skipisten',color:'#42c8ff',width:3,dash:16},
  {id:'rail',label:'Bahnlinien',color:'#373944',width:3},
  {id:'tunnels',label:'Tunnel',color:'#c9dcff',width:3,dash:18,alpha:.6},
];

export const streetLayers=['motorway','primary','secondary','local'];

export function osmLayer(tags){
  if(tags.area==='yes'||tags.indoor==='yes')return;
  let layer;
  if(['rail','narrow_gauge','light_rail','tram','funicular'].includes(tags.railway))layer='rail';
  else switch(tags.highway?.replace(/_link$/,'')){
    case 'motorway':case 'trunk':layer='motorway';break;
    case 'primary':layer='primary';break;
    case 'secondary':case 'tertiary':layer='secondary';break;
    case 'residential':case 'living_street':case 'unclassified':layer='local';break;
    case 'path':case 'footway':case 'steps':case 'track':
      // A path isn't necessarily an official hiking route. Avoid presenting
      // every town sidewalk or forest access road as a hiking trail.
      if(['private','no'].includes(tags.foot??tags.access)||['sidewalk','crossing'].includes(tags.footway))return;
      if(tags.highway==='path'||tags.sac_scale||tags.trail_visibility||tags.hiking==='yes')layer='trails';
  }
  if(layer&&tags.tunnel&&tags.tunnel!=='no')return 'tunnels';
  return layer;
}

export function osmSettings(params){
  const selection=params.get('osm')?.split(',')??[];
  const layers=osmLayers.map(l=>l.id).filter(id=>selection.includes('all')||selection.includes(id));
  const value=params.get('osmOpacity');
  const opacity=value&&Number.isFinite(+value)?Math.max(0,Math.min(100,Math.round(+value))):85;
  return {layers,opacity};
}

export function configureOsmControls(renderer,setCredit){
  const byId=id=>document.getElementById(id);
  const transport=byId('transport-routes');
  const transportLayers=osmLayers.filter(layer=>!['trails','cycle','pistes'].includes(layer.id)).map(layer=>layer.id);
  const all=byId('osm-all'),range=byId('osm-opacity'),status=byId('osm-status');
  const streets=byId('osm-street-names'),tunnels=byId('osm-tunnel-names');
  const params=new URLSearchParams(location.search),initial=osmSettings(params);
  streets.checked=params.get('streetNames')!=='0';tunnels.checked=params.get('tunnelNames')!=='0';
  streets.onchange=tunnels.onchange=()=>update(true);
  range.value=initial.opacity;
  const publicInputs={trails:'osm-trails',cycle:'cycle-routes',pistes:'ski-pistes'};
  const inputs=osmLayers.map(layer=>{
    const row=document.createElement('label'),input=publicInputs[layer.id]?byId(publicInputs[layer.id]):document.createElement('input'),sample=document.createElement('span');
    input.disabled=false;
    input.type='checkbox';if(!publicInputs[layer.id])input.id='osm-'+layer.id;input.value=layer.id;input.checked=initial.layers.includes(layer.id);
    sample.style.borderTop=layer.width+'px '+(layer.dash?'dashed':'solid')+' '+layer.color;
    sample.style.opacity=layer.alpha??1;
    if(!publicInputs[layer.id]){
      row.className='checkbox-label';row.append(input,layer.label,sample);byId('osm-layers').append(row);
    }
    input.onchange=()=>update(true);
    return input;
  });
  function update(save){
    const layers=inputs.filter(input=>input.checked).map(input=>input.value);
    transport.checked=transportLayers.every(id=>layers.includes(id));
    transport.indeterminate=!transport.checked&&transportLayers.some(id=>layers.includes(id));
    all.checked=layers.length===inputs.length;all.indeterminate=layers.length>0&&!all.checked;
    byId('osm-opacity-value').textContent=range.value+'%';
    streets.disabled=!layers.some(id=>streetLayers.includes(id));
    tunnels.disabled=!layers.includes('tunnels');
    renderer.setOsm(layers,+range.value/100,streets.checked,tunnels.checked);
    setCredit(layers.length>0);
    if(!save)return;
    const url=new URL(location.href);
    if(layers.length)url.searchParams.set('osm',all.checked?'all':layers.join(','));
    else url.searchParams.delete('osm');
    url.searchParams.set('osmOpacity',range.value);
    for(const [key,input] of [['streetNames',streets],['tunnelNames',tunnels]]){
      if(input.checked)url.searchParams.delete(key);else url.searchParams.set(key,'0');
    }
    history.replaceState(null,'',url);
  }
  function selectAll(checked){
    for(const input of inputs)input.checked=checked;
    update(true);
  }
  all.onchange=()=>selectAll(all.checked);
  range.oninput=()=>update(false);range.onchange=()=>update(true);
  transport.disabled=false;
  transport.onchange=()=>{
    for(const input of inputs)if(transportLayers.includes(input.value))input.checked=transport.checked;
    if(transport.checked){streets.checked=true;tunnels.checked=true;}
    update(true);
  };
  update(false);
  byId('osm-panel').hidden=false;
  return state=>{
    const message=state.error?'OSM-Daten nicht verfügbar.':state.loading?'Karte wird geladen …':'';
    if(status.textContent!==message)status.textContent=message;
  };
}
