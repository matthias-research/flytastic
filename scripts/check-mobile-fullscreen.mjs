import assert from 'node:assert/strict';
import http from 'node:http';
import {readFile,mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';

const portrait={width:390,height:844},landscape={width:844,height:390};
const fixture='<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/mobile-fullscreen.css"><input id="work" value="unsaved photo alignment"><script type="module" src="/mobile-fullscreen.js"></script>';
const server=http.createServer(async(req,res)=>{
  try{const stylesheet=req.url.endsWith('.css'),body=req.url==='/'?fixture:await readFile(new URL('../public'+req.url,import.meta.url));res.writeHead(200,{'Content-Type':req.url==='/'?'text/html':stylesheet?'text/css':'text/javascript'});res.end(body);}catch{res.writeHead(404).end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({channel:process.env.FLYTASTIC_TEST_BROWSER||'msedge',headless:true});
async function phone({supported=true,result='success',viewport=portrait,touch=true}={}) {
  const context=await browser.newContext({viewport,screen:portrait,hasTouch:touch,isMobile:touch});
  await context.addInitScript(({supported,result})=>{
    let active=false;window.fullscreenRequests=[];window.fullscreenExits=0;
    Object.defineProperty(document,'fullscreenEnabled',{get:()=>supported});
    Object.defineProperty(document,'fullscreenElement',{get:()=>active?document.documentElement:null});
    window.setFullscreen=value=>{active=value;document.dispatchEvent(new Event('fullscreenchange'));};
    Element.prototype.requestFullscreen=options=>{
      window.fullscreenRequests.push({options,active:navigator.userActivation.isActive,promptOpen:Boolean(document.querySelector('#mobile-fullscreen[open]'))});
      if(result==='throws')throw Error('Unavailable');
      if(result==='reject')return Promise.reject(Error('Denied'));
      if(result==='pending')return new Promise(resolve=>window.grantFullscreen=()=>{window.setFullscreen(true);resolve();});
      window.setFullscreen(true);return Promise.resolve();
    };
    document.exitFullscreen=()=>{window.fullscreenExits++;window.setFullscreen(false);return Promise.resolve();};
  },{supported,result});
  const page=await context.newPage();await page.goto(base);return {context,page};
}
const prompt='#mobile-fullscreen[open]';
async function shown(page){await page.locator(prompt).waitFor({state:'visible'});}
async function hidden(page){await page.locator(prompt).waitFor({state:'hidden'});}
try {
  {
    const {context,page}=await phone();await hidden(page);
    await page.setViewportSize(landscape);await shown(page);
    assert.equal(await page.locator('#mobile-fullscreen-title').textContent(),'Vollbild einschalten?');
    assert.deepEqual(await page.evaluate(()=>window.fullscreenRequests),[],'Rotation offers fullscreen without requesting it automatically');
    await mkdir('.local/fullscreen-check',{recursive:true});await page.screenshot({path:'.local/fullscreen-check/prompt.png'});
    await page.getByRole('button',{name:'Vollbild einschalten',exact:true}).click();await hidden(page);
    assert.deepEqual(await page.evaluate(()=>window.fullscreenRequests),[{options:{navigationUI:'hide'},active:true,promptOpen:false}]);
    await page.setViewportSize(portrait);await page.waitForFunction(()=>window.fullscreenExits===1);
    assert.equal(await page.locator('#work').inputValue(),'unsaved photo alignment');await context.close();
  }
  {
    const {context,page}=await phone();await page.setViewportSize(landscape);await shown(page);
    await page.getByRole('button',{name:'Nicht jetzt'}).click();await hidden(page);
    await page.setViewportSize({width:850,height:390});await hidden(page);
    // Let the browser deliver the portrait change before rotating back.
    await page.setViewportSize(portrait);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await page.setViewportSize(landscape);await shown(page);
    await page.keyboard.press('Escape');await hidden(page);assert.deepEqual(await page.evaluate(()=>window.fullscreenRequests),[]);
    await context.close();
  }
  {
    const {context,page}=await phone();await page.setViewportSize(landscape);await shown(page);
    await page.getByRole('button',{name:'Vollbild einschalten',exact:true}).click();await page.evaluate(()=>window.setFullscreen(false));
    await page.setViewportSize({width:850,height:390});await hidden(page);await context.close();
  }
  for(const result of ['reject','throws']) {
    const {context,page}=await phone({result});await page.setViewportSize(landscape);await shown(page);
    await page.getByRole('button',{name:'Vollbild einschalten',exact:true}).click();await page.getByRole('alert').waitFor({state:'visible'});
    await page.getByRole('button',{name:'Nicht jetzt'}).click();await hidden(page);await context.close();
  }
  {
    const {context,page}=await phone({result:'pending'});await page.setViewportSize(landscape);await shown(page);
    await page.getByRole('button',{name:'Vollbild einschalten',exact:true}).click();await page.setViewportSize(portrait);await hidden(page);
    await page.evaluate(()=>window.grantFullscreen());await page.waitForFunction(()=>window.fullscreenExits===1);await context.close();
  }
  for(const options of [{supported:false},{touch:false}]) {
    const {context,page}=await phone(options);await page.setViewportSize(landscape);await hidden(page);assert.deepEqual(await page.evaluate(()=>window.fullscreenRequests),[]);await context.close();
  }
  {
    const {context,page}=await phone({viewport:landscape});await shown(page);await context.close();
  }
  console.log('Phone fullscreen checks passed: portrait/landscape, explicit gesture, dismissal, manual exit, unsupported browser, desktop, request failure, delayed grant, and preserved work.');
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
