const $=id=>document.getElementById(id);

// Sample at native resolution. The video is centered with object-fit: cover
// and zoomed about the same point as the fixed, circular viewfinder.
export function sampleCameraColor(video,diameter,zoom,context){
  const {videoWidth:w,videoHeight:h,clientWidth,clientHeight}=video;
  if(!w||!h||!clientWidth||!clientHeight||video.readyState<2)return;
  const scale=Math.max(clientWidth/w,clientHeight/h)*zoom;
  const radius=Math.max(1,diameter/(2*scale));
  const x=Math.max(0,Math.floor(w/2-radius)),y=Math.max(0,Math.floor(h/2-radius));
  const width=w-2*x,height=h-2*y;
  const {canvas}=context;
  if(canvas.width!==width)canvas.width=width;
  if(canvas.height!==height)canvas.height=height;
  context.drawImage(video,x,y,width,height,0,0,width,height);
  const {data}=context.getImageData(0,0,width,height);
  let red=0,green=0,blue=0,count=0;
  for(let row=0;row<height;row++){
    const dy=row+.5-height/2;
    for(let col=0;col<width;col++){
      const dx=col+.5-width/2;
      if(dx*dx+dy*dy>radius*radius)continue;
      const i=(row*width+col)*4;
      red+=data[i];green+=data[i+1];blue+=data[i+2];count++;
    }
  }
  return '#'+[red,green,blue].map(v=>Math.round(v/count).toString(16).padStart(2,'0')).join('');
}

export function addCameraButton(surface,apply){
  const smallTouchScreen=navigator.maxTouchPoints>0&&Math.min(screen.width,screen.height)<=700;
  if(!smallTouchScreen&&!matchMedia('(pointer: coarse)').matches)return;
  const input=$(surface+'-color'),label=input.labels[0].textContent;
  const button=$('camera-button').content.firstElementChild.cloneNode(true);
  button.id=surface+'-camera';
  button.title=label+' mit der Kamera aufnehmen';
  button.setAttribute('aria-label',button.title);
  button.onclick=()=>openCamera(label,apply);
  input.parentElement.classList.add('with-camera');
  input.parentElement.append(button);
}

async function openCamera(label,apply){
  const dialog=$('color-camera'),video=dialog.querySelector('video');
  const status=$('camera-status'),target=$('camera-target'),tools=$('camera-tools');
  const events=new AbortController(),options={signal:events.signal};
  const context=document.createElement('canvas').getContext('2d',{willReadFrequently:true});
  let stream,timer,zoom=1,pinch;
  function release(){
    clearInterval(timer);
    stream?.getTracks().forEach(track=>track.stop());
    video.srcObject=null;
    context.canvas.width=0;
  }
  function close(){
    events.abort();
    release();
    dialog.close();
  }
  function fail(reason){
    if(events.signal.aborted)return;
    release();
    tools.hidden=target.hidden=true;
    status.hidden=false;
    status.textContent=reason;
  }
  function sample(capture=false){
    try{
      const color=sampleCameraColor(video,target.offsetWidth,zoom,context);
      if(!color)return;
      if(capture){close();apply(color);return;}
      $('camera-swatch').style.backgroundColor=color;
      $('camera-hex').textContent=color.toUpperCase();
      status.hidden=true;tools.hidden=false;
    }catch{fail('Farbe konnte nicht gemessen werden. Bitte erneut versuchen.');}
  }
  function setZoom(value){
    zoom=Math.max(1,Math.min(6,value));
    video.style.transform='scale('+zoom+')';
    $('camera-zoom').textContent=zoom.toFixed(1).replace('.',',')+'×';
  }
  const distance=touches=>Math.hypot(touches[0].clientX-touches[1].clientX,touches[0].clientY-touches[1].clientY);
  dialog.addEventListener('touchstart',e=>{
    pinch=e.touches.length===2?{distance:distance(e.touches),zoom}:null;
  },options);
  dialog.addEventListener('touchmove',e=>{
    if(e.touches.length===2&&pinch?.distance){
      e.preventDefault();
      setZoom(pinch.zoom*distance(e.touches)/pinch.distance);
    }
  },{...options,passive:false});
  $('camera-title').textContent=label;
  status.textContent='Kamera wird geöffnet …';
  status.hidden=false;target.hidden=tools.hidden=true;
  setZoom(1);
  $('camera-capture').addEventListener('click',()=>sample(true),options);
  $('camera-cancel').addEventListener('click',close,options);
  dialog.addEventListener('cancel',e=>{e.preventDefault();close();},options);
  window.addEventListener('pagehide',close,options);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)close();},options);
  dialog.showModal();
  if(!navigator.mediaDevices?.getUserMedia){
    fail('Kamera nicht verfügbar. Bitte öffne die Seite über HTTPS in einem Browser mit Kamerazugriff.');
    return;
  }
  try{
    stream=await navigator.mediaDevices.getUserMedia({
      video:{facingMode:{ideal:'environment'},width:{ideal:1920},height:{ideal:1080}},audio:false,
    });
    // Permission may have arrived after Cancel or after opening another camera.
    if(events.signal.aborted){stream.getTracks().forEach(track=>track.stop());return;}
    stream.getVideoTracks()[0].addEventListener('ended',()=>fail('Die Kamera wurde getrennt.'),options);
    video.srcObject=stream;
    await video.play();
    if(events.signal.aborted)return;
    target.hidden=false;
    timer=setInterval(()=>sample(),125);
    sample();
  }catch(e){
    fail(e.name==='NotAllowedError'
      ?'Kamerazugriff blockiert. Erlaube den Zugriff in den Website-Einstellungen oder verwende das Farbfeld.'
      :'Kamera nicht verfügbar. Bitte versuche es erneut oder verwende das Farbfeld.');
  }
}
