const api='/api/house-textures';

async function request(url,options) {
  const response=await fetch(url,options),data=await response.json();
  if(!response.ok)throw Error(data.error||'Anfrage fehlgeschlagen.');
  return data;
}
const json=(method,data)=>({method,headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});

// Re-encoding applies phone orientation, limits upload size and omits EXIF data.
export async function photoData(file) {
  if(file.size>30*1024*1024)throw Error('Das Foto darf höchstens 30 MiB gross sein.');
  if(!/^image\/(jpeg|jpg|png|webp)$/.test(file.type||({jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp'}[file.name?.split('.').pop().toLowerCase()]||'')))throw Error('Bitte ein JPEG-, PNG- oder WebP-Foto auswählen.');
  const url=URL.createObjectURL(file),image=new Image();
  try {
    image.src=url;await image.decode();
    const scale=Math.min(1,4096/Math.max(image.naturalWidth,image.naturalHeight)),canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
    const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
    return canvas.toDataURL('image/jpeg',.94);
  }finally{URL.revokeObjectURL(url);}
}

export function createHousePhotos({getSource,onChoose,onCount=()=>{},blocked=()=>false}) {
  const dialog=document.createElement('dialog');dialog.className='house-photos';dialog.setAttribute('aria-label','Hausfotos');
  dialog.innerHTML='<div class="house-photos-heading"><strong>Hausfotos</strong><button type="button" aria-label="Hausfotos schliessen">×</button></div><p>Gemeinsam für alle: Fotos können ohne Anmeldung verwendet und gelöscht werden.</p><p class="house-photos-status" role="status" aria-live="polite"></p><div class="house-photos-grid"></div>';
  document.body.append(dialog);
  const status=dialog.querySelector('[role=status]'),grid=dialog.querySelector('.house-photos-grid');
  let generation=0,operation=false;
  dialog.querySelector('button').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>{generation++;});
  const show=()=>{if(!dialog.open)dialog.showModal();};
  async function gallery(source) {
    const version=++generation;grid.replaceChildren();status.textContent='Fotos werden geladen …';
    const photos=await request(`${api}/photos?source=${encodeURIComponent(JSON.stringify(source))}`);
    if(version!==generation||!dialog.open)return;
    onCount(source,photos.length);status.textContent=photos.length?'Foto auswählen oder löschen.':'Für dieses Haus sind noch keine Fotos gespeichert.';
    for(const photo of photos) {
      const card=document.createElement('div'),select=document.createElement('button'),img=document.createElement('img'),remove=document.createElement('button');
      card.className='house-photo';select.className='house-photo-select';img.src=photo.url;img.alt=`Hausfoto vom ${new Date(photo.date).toLocaleString('de-CH')}`;img.loading='lazy';select.append(img);
      select.title=onChoose?'Zum Texturieren verwenden':'Foto öffnen';
      select.onclick=async()=>{
        if(operation||blocked())return;
        if(!onChoose){window.open(photo.url,'_blank','noopener');return;}
        operation=true;select.disabled=true;status.textContent='Foto wird geladen …';
        try{const response=await fetch(photo.url);if(!response.ok)throw Error('Das Foto ist nicht mehr verfügbar.');await onChoose(new File([await response.blob()],'hausfoto.jpeg',{type:'image/jpeg'}));dialog.close();}
        catch(e){status.textContent=e.message;}finally{operation=false;select.disabled=false;}
      };
      remove.textContent='Löschen';remove.onclick=async()=>{
        if(operation||!confirm('Dieses Foto für alle löschen? Bereits gespeicherte Texturen bleiben erhalten.'))return;
        operation=true;remove.disabled=true;
        try{await request(photo.url,json('DELETE',{}));await gallery(source);}catch(e){status.textContent=e.message;}finally{operation=false;remove.disabled=false;}
      };
      card.append(select,remove);grid.append(card);
    }
  }
  function picker(camera) {
    const input=document.createElement('input');input.type='file';input.accept=camera?'image/*':'image/jpeg,image/png,image/webp';input.hidden=true;
    if(camera)input.setAttribute('capture','environment');else input.multiple=true;
    document.body.append(input);let source;
    input.onchange=async()=>{
      const files=[...input.files];input.value='';if(!files.length)return;
      const selected=source;show();generation++;grid.replaceChildren();operation=true;
      let saved=0;
      try {
        await request(`${api}/session`);
        for(const file of files){status.textContent=`Foto ${saved+1} von ${files.length} wird hochgeladen …`;await request(`${api}/photos`,json('POST',{source:selected,image:await photoData(file)}));saved++;}
        if(dialog.open){await gallery(selected);status.textContent=`${saved} Foto(s) gespeichert. Sie sind auf anderen Geräten bei diesem Haus verfügbar.`;}
      }catch(e){status.textContent=`${saved} von ${files.length} Foto(s) gespeichert. ${e.message}`;}
      finally{operation=false;try{const photos=await request(`${api}/photos?source=${encodeURIComponent(JSON.stringify(selected))}`);onCount(selected,photos.length);}catch{}}
    };
    return ()=>{if(operation||blocked())return;source=getSource();if(source)input.click();};
  }
  return {add:picker(false),capture:picker(true),open:async()=>{
    const source=getSource();if(!source||operation||blocked())return;show();
    try{await gallery(source);}catch(e){status.textContent=e.message;}
  },async count(source){try{const photos=await request(`${api}/photos?source=${encodeURIComponent(JSON.stringify(source))}`);onCount(source,photos.length);}catch{}}};
}
