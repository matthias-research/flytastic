// Fullscreen must be requested directly from a user gesture. Rotation offers
// that gesture once; dismissing it never interrupts the current landscape view.
const landscape=matchMedia('(orientation: landscape)'),coarse=matchMedia('(pointer: coarse)');
const supported=()=>Boolean(document.fullscreenEnabled&&document.documentElement.requestFullscreen);
const eligible=()=>coarse.matches&&Math.min(screen.width,screen.height)<=600&&landscape.matches;
let horizontal=false,prompt;

async function exitFullscreen() {
  if(document.fullscreenElement&&document.exitFullscreen)try{await document.exitFullscreen();}catch{}
}
function dismiss() {if(prompt){prompt.close();prompt.remove();prompt=undefined;}}
function offer() {
  dismiss();
  const dialog=document.createElement('dialog');dialog.id='mobile-fullscreen';
  dialog.setAttribute('aria-labelledby','mobile-fullscreen-title');dialog.setAttribute('aria-describedby','mobile-fullscreen-description');
  dialog.innerHTML=`<h2 id="mobile-fullscreen-title">Vollbild einschalten?</h2>
    <p id="mobile-fullscreen-description">Im Querformat hast du im Vollbild mehr Platz für die Landschaft.</p>
    <p class="fullscreen-error" role="alert" hidden></p>
    <div class="fullscreen-actions"><button type="button" data-dismiss>Nicht jetzt</button><button type="button" data-enter>Vollbild einschalten</button></div>`;
  dialog.addEventListener('cancel',event=>{event.preventDefault();dismiss();});
  dialog.addEventListener('keydown',event=>event.stopPropagation());
  dialog.querySelector('[data-dismiss]').onclick=dismiss;
  dialog.querySelector('[data-enter]').onclick=async()=>{
    dismiss();
    if(!eligible()||document.fullscreenElement||!supported())return;
    try {
      await document.documentElement.requestFullscreen({navigationUI:'hide'});
      if(!eligible())await exitFullscreen();
    }catch{
      if(!eligible())return;
      offer();const error=prompt.querySelector('.fullscreen-error');
      error.textContent='Vollbild konnte nicht aktiviert werden. Versuche es erneut oder fahre ohne Vollbild fort.';error.hidden=false;
    }
  };
  document.body.append(dialog);prompt=dialog;
  // Reuse the viewer's normal blur handling so opening the modal pauses flight.
  window.dispatchEvent(new Event('blur'));
  dialog.showModal();
}
function update() {
  const next=eligible();if(next===horizontal)return;
  const previous=horizontal;horizontal=next;
  if(next){if(!document.fullscreenElement&&supported()&&!document.querySelector('dialog[open]'))offer();}
  else {dismiss();if(previous)void exitFullscreen();}
}
landscape.addEventListener('change',update);coarse.addEventListener('change',update);
window.addEventListener('resize',update);
window.addEventListener('pageshow',update);
document.addEventListener('fullscreenchange',()=>{if(document.fullscreenElement)dismiss();});
update();
