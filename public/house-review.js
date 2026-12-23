import {appearanceKey} from './house-appearance.js';
import {houseRequest} from './house-contributions.js';

const $=id=>document.getElementById(id);
const preference='flytastic:review';
export function configureHouseReview(renderer,selected,controls){
  let owner=false,comparing=false,active,pending=new Map(),generation=0;
  const message=text=>{$('review-status').textContent=text;};
  function highlight(){
    const keys=new Set(pending.keys());
    // Keep the selected house in its real colors while inspecting it.
    if(active)keys.delete(active.key);
    renderer()?.highlightChanges?.(owner&&$('highlight-changes').checked?keys:undefined);
    $('review-count').textContent=`${pending.size} ${pending.size===1?'Haus':'Häuser'} zur Prüfung`;
  }
  function restore(){
    if(comparing)renderer()?.updateHouse(active.current);
    comparing=false;
  }
  function sync(){
    const selection=selected(),busy=Boolean(selection?.busy);
    $('review-tools').hidden=!owner;
    $('review-login').hidden=owner;
    $('selected-review').hidden=!active;
    $('comparison-status').textContent=comparing?'Sicherung · Vorschau':'Geändert · Aktuelle Ansicht';
    $('compare-house').textContent=comparing?'Aktuell anzeigen':'Vergleichen';
    $('compare-house').setAttribute('aria-pressed',String(comparing));
    for(const id of ['compare-house','accept-house','reject-house'])$(id).disabled=busy;
    highlight();
  }
  function reset(){
    restore();active=undefined;sync();
  }
  function lock(){
    owner=false;generation++;pending.clear();reset();controls();
    try{sessionStorage.removeItem(preference);}catch{}
  }
  function error(e){
    if(e.status===403)lock();
    message(e.message);
  }
  function select(){
    restore();
    const selection=selected();
    const key=selection&&appearanceKey(selection.source),item=pending.get(key);
    active=item?{key,id:item.id,revision:item.revision,current:{...item,source:selection.source}}:undefined;
    sync();
  }
  async function refresh(){
    const ticket=++generation;
    try{
      const items=await houseRequest('/reviews');
      if(ticket!==generation)return;
      const next=new Map(items.map(item=>[appearanceKey(item.source),item]));
      // Another reviewer or a contributor may already have restored a house.
      const removed=[...pending.keys()].filter(key=>!next.has(key));
      if(removed.length){
        const current=new Map(await houseRequest('/batch'));
        if(ticket!==generation)return;
        for(const key of removed)items.push({...pending.get(key),appearance:current.get(key)??{}});
      }
      restore();
      pending=next;
      for(const item of items)renderer()?.updateHouse(item);
      message('');select();controls();
    }catch(e){if(ticket===generation)error(e);}
  }
  function remember(){
    try{sessionStorage.setItem(preference,$('highlight-changes').checked?'on':'off');}catch{}
  }
  async function login(data){
    try{
      if(data)await houseRequest('/session');
      const session=await houseRequest(data?'/owner/login':'/session',data);
      if(!session.owner){lock();return;}
      owner=true;
      $('highlight-changes').checked=true;
      try{$('highlight-changes').checked=sessionStorage.getItem(preference)!=='off';}catch{}
      remember();sync();await refresh();
    }catch(e){error(e);}
  }
  $('review-menu').ontoggle=()=>{if($('review-menu').open&&!owner)login();};
  $('review-login').onsubmit=async e=>{
    e.preventDefault();
    const key=$('review-key').value;$('review-key').value='';
    await login({key});
  };
  $('review-logout').onclick=async()=>{
    try{await houseRequest('/logout',{});lock();message('Abgemeldet.');}catch(e){error(e);}
  };
  $('review-refresh').onclick=refresh;
  $('highlight-changes').onchange=()=>{remember();highlight();};
  async function decide(action){
    const selection=selected(),item=active;
    if(!item||!selection||selection.busy)return;
    selection.busy=true;selection.action=true;sync();controls();
    const status=text=>{if(selection===selected())$('house-geometry').textContent=text;};
    try{
      if(action==='backup'){
        if(comparing){restore();status('Aktuelle Einstellungen.');return;}
        const backup=await houseRequest(`/${item.id}/backup`);
        if(active!==item)return;
        if(backup.revision!==item.revision)throw Object.assign(Error('Haus wurde inzwischen geändert.'),{status:409});
        renderer()?.updateHouse({...item.current,appearance:backup.appearance});
        comparing=true;status('Gesicherte Einstellungen.');
      }else{
        const next=await houseRequest(`/${item.id}/${action}`,{baseRevision:item.revision});
        if(active===item){comparing=false;active=undefined;}
        generation++;pending.delete(item.key);
        renderer()?.updateHouse({...next,source:selection.source});
        status(action==='accept'?'Änderungen akzeptiert.':'Sicherung wiederhergestellt.');
      }
    }catch(e){
      status(e.message);
      if(e.status===409)await refresh();
      else if(e.status===403)lock();
    }finally{selection.busy=false;sync();controls();}
  }
  for(const [id,action] of [['compare','backup'],['accept','accept'],['reject','reject']]){
    $(id+'-house').onclick=()=>decide(action);
  }
  return {
    init(){try{if(sessionStorage.getItem(preference))login();}catch{}},
    select,reset,
    saved(){if(owner)refresh();},
    get comparing(){return comparing;},
    setBusy(busy){for(const id of ['compare-house','accept-house','reject-house'])$(id).disabled=busy;},
  };
}
