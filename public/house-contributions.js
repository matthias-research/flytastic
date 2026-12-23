const api='/api/house-appearance';
let loading;
function loadWidget(){
  if(window.turnstile)return Promise.resolve(window.turnstile);
  return loading??=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    const timeout=setTimeout(()=>script.onerror(),15000);
    script.onload=()=>{clearTimeout(timeout);resolve(window.turnstile);};
    script.onerror=()=>{clearTimeout(timeout);loading=null;script.remove();reject(Error('Sicherheitsprüfung konnte nicht geladen werden.'));};
    document.head.append(script);
  });
}

// Use a fresh challenge for each write. Show the dialog only if the
// managed widget needs interaction, including on small touch screens.
async function challenge(sitekey){
  const widget=await loadWidget(),dialog=document.createElement('dialog');
  dialog.className='house-verification';
  dialog.innerHTML='<strong>Sicherheitsprüfung</strong><div></div><button type="button">Abbrechen</button>';
  document.body.append(dialog);
  let id,timeout;
  try{
    return await new Promise((resolve,reject)=>{
      const fail=()=>reject(Error('Sicherheitsprüfung fehlgeschlagen. Bitte erneut versuchen.'));
      timeout=setTimeout(fail,120000);
      dialog.oncancel=dialog.querySelector('button').onclick=()=>reject(Error('Sicherheitsprüfung abgebrochen.'));
      id=widget.render(dialog.querySelector('div'),{
        sitekey,action:'house_save',size:'compact',appearance:'interaction-only',callback:resolve,
        'before-interactive-callback':()=>{if(!dialog.open)dialog.showModal();},
        'error-callback':fail,'expired-callback':fail,'timeout-callback':fail,
      });
    });
  }finally{
    clearTimeout(timeout);if(id!==undefined)widget.remove(id);dialog.remove();
  }
}

export async function houseRequest(route,data,signal){
  const headers={};
  if(data!==undefined){
    headers['Content-Type']='application/json';
    if(route.endsWith('/save')){
      const {siteKey}=await houseRequest('/session',undefined,signal);
      if(siteKey)headers['X-Turnstile-Token']=await challenge(siteKey);
    }
  }
  const response=await fetch(api+route,{signal,headers,method:data===undefined?'GET':'POST',body:JSON.stringify(data)});
  const result=await response.json();
  if(!response.ok)throw Object.assign(Error(result.error||'Anfrage fehlgeschlagen.'),{status:response.status});
  return result;
}
