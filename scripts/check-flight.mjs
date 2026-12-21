import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {chromium} from 'playwright';
import {cameraHash} from '../public/camera-state.js';
import {wgsToSwiss} from '../public/swiss-coordinates.js';

const port=process.env.TEST_PORT||'3076',base='http://127.0.0.1:'+port;
const [east,north]=wgsToSwiss(8.541347,47.373);
const zurich=cameraHash({eye:[east/1000,.62,-north/1000],yaw:155*Math.PI/180,pitch:-.35,roll:0,speed:180,destination:'interlaken'});
const routes=[['Alps',20,''],['Zurich',60,zurich]];
const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:port},windowsHide:true,stdio:'ignore'});
let browser;
const failures=[];
try{
  for(let i=0;i<80;i++){
    try{if((await fetch(base+'/api/models')).ok)break;}catch{}
    await new Promise(r=>setTimeout(r,100));
  }
  browser=await chromium.launch({channel:'chrome',headless:true});
  for(const [name,seconds,hash] of routes){
    const page=await browser.newPage({viewport:{width:1440,height:960},deviceScaleFactor:1});
    page.on('pageerror',error=>failures.push(error.message));
    page.on('console',m=>{if(m.text().includes('incremental terrain checks'))failures.push(m.text());});
    await page.goto(base+'/?model=swisstopo'+hash);
    await page.waitForFunction(()=>window.flytastic?.ready,null,{timeout:90000});
    await page.waitForTimeout(5000);
    const start=await page.evaluate(()=>{
      document.getElementById('fly').click();
      window.flytasticMetrics.reset();
      return window.flytastic.eye;
    });
    const samples=[];
    for(let i=0;i<seconds;i+=5){
      await page.waitForTimeout(5000);
      samples.push(await page.evaluate(()=>{
        const {eye,labels,flightActive,error,nearDetail}=window.flytastic;
        return {eye,shown:labels.shown,flightActive,error:error||nearDetail.error||labels.errors.peaks,
          custom:nearDetail.customHouses,completed:nearDetail.completed,metrics:window.flytasticMetrics.snapshot()};
      }));
    }
    const {eye,metrics}=samples.at(-1);
    const distance=Math.round(1000*Math.hypot(start[0]-eye[0],start[2]-eye[2]));
    console.log(name,{seconds,distance,labels:samples.map(s=>s.shown),customHouses:Math.max(...samples.map(s=>s.custom)),
      stallsBy5s:samples.map((s,i)=>s.metrics.framesOver50-(samples[i-1]?.metrics.framesOver50??0)),...metrics});
    if(samples.some(s=>!s.flightActive||s.error)||distance<seconds*45||!samples.some(s=>s.shown)||!samples.at(-1).completed)
      failures.push(name+' invalid flight, missing scenery or missing labels');
    if(metrics.p99FrameMs>33.34||metrics.framesOver50>seconds/10||metrics.framesOver100)failures.push(name+' missed frame budget');
    await page.close();
  }
  assert.deepEqual(failures,[]);
}finally{await browser?.close();server.kill();}
