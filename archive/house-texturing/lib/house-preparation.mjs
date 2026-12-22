import {Worker} from 'node:worker_threads';

export function prepareHouseInWorker(triangles,{progress=()=>{},budgetMs=12000}={}) {
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./house-prepare-worker.mjs',import.meta.url),{workerData:{triangles,budgetMs},execArgv:[]});
    const timer=setTimeout(()=>finish(Error('Texture layout preparation timed out. Retry to prepare it again.')),45000);let settled=false;
    function finish(error,house){if(settled)return;settled=true;clearTimeout(timer);worker.terminate();error?reject(error):resolve(house);}
    worker.on('message',data=>{if(data.stage)progress(data.stage);else if(data.error)finish(Object.assign(Error(data.error),{status:422}));else if(data.house)finish(null,data.house);});
    worker.on('error',finish);worker.on('exit',code=>{if(!settled)finish(Error(`Texture layout worker exited (${code}).`));});
  });
}
