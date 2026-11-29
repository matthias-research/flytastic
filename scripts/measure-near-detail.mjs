import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {mkdir,writeFile,appendFile} from 'node:fs/promises';
import {wgsToSwiss} from '../public/swiss-coordinates.js';
import {cameraHash} from '../public/camera-state.js';

const port=process.env.TEST_PORT||'3040',base=`http://127.0.0.1:${port}`,seconds=Number(process.env.FLIGHT_SECONDS||60);
const profile=process.env.DETAIL_PROFILE==='1';
const surface=process.env.DETAIL_SURFACE==='1';
const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:port},windowsHide:true,stdio:'ignore'});
const report={seconds,runs:[]};let browser;
await mkdir('.local/near-detail',{recursive:true});await writeFile('.local/near-detail/flight-progress.ndjson','');
try {
  for(let i=0;i<60;i++){try{if((await fetch(`${base}/api/models`)).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
  browser=await chromium.launch({channel:'chrome',headless:true});
  for(const enabled of profile?[true]:[false,true]) {
    const context=await browser.newContext({viewport:{width:1440,height:960},deviceScaleFactor:1}),page=await context.newPage(),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const [east,north]=wgsToSwiss(8.541347,47.373),pose={eye:[east/1000,.62,-north/1000],yaw:155*Math.PI/180,pitch:-.35,roll:0,speed:180,destination:'interlaken'};
    await page.goto(`${base}/?model=swisstopo&flattened=${surface?0:1}&detailSurface=${surface?1:0}&detail=${enabled?1:0}${cameraHash(pose)}`);
    await page.waitForFunction(()=>window.flytastic?.ready,null,{timeout:120000});await page.waitForTimeout(5000);
    const before=await page.evaluate(()=>({state:window.flytastic,diagnostics:window.flytasticSession.diagnostics()}));
    let client;
    if(profile){client=await context.newCDPSession(page);await client.send('Profiler.enable');await client.send('Profiler.setSamplingInterval',{interval:500});await client.send('Profiler.start');}
    await page.click('#fly');await page.evaluate(()=>window.flytasticMetrics.reset());
    const samples=[];
    for(let elapsed=0;elapsed<seconds;elapsed+=5) {
      await page.waitForTimeout(Math.min(5,seconds-elapsed)*1000);
      const sample=await page.evaluate(()=>({state:window.flytastic,metrics:window.flytasticMetrics.snapshot()}));samples.push(sample);
      await appendFile('.local/near-detail/flight-progress.ndjson',JSON.stringify({enabled,elapsed:Math.min(seconds,elapsed+5),...sample})+'\n');
    }
    const after=await page.evaluate(()=>({state:window.flytastic,metrics:window.flytasticMetrics.snapshot()}));
    if(client){const {profile}=await client.send('Profiler.stop');await writeFile('.local/near-detail/flight.cpuprofile',JSON.stringify(profile));await client.detach();}
    await page.click('#fly');await page.screenshot({path:`.local/near-detail/flight-${enabled?'on':'off'}.png`});
    const distanceMeters=Math.hypot(...after.state.eye.map((v,i)=>(v-before.state.eye[i])*1000));
    const result={enabled,before,after,distanceMeters,samples,errors};report.runs.push(result);
    console.log(JSON.stringify({enabled,distanceMeters,metrics:after.metrics,detail:after.state.nearDetail,errors}));
    await context.close();
  }
} finally {await writeFile(`.local/near-detail/${surface?'surface-':''}${profile?'profile-report':'flight-report'}.json`,JSON.stringify(report,null,2));await browser?.close();server.kill();}
