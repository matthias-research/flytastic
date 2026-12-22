import {parentPort,workerData} from 'node:worker_threads';
import {optimizeHouse} from './house-optimize.mjs';
try {
  const house=await optimizeHouse(workerData.triangles,{budgetMs:workerData.budgetMs,progress:stage=>parentPort.postMessage({stage})});
  parentPort.postMessage({house});
}catch(e){parentPort.postMessage({error:e.message});}
parentPort.close();
