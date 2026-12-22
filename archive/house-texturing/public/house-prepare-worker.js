import {optimizeHouse} from './house-optimize.js';
import {compactHouse} from './house-layout.js';
import {loadVendorModule} from '../../../public/vendor-modules.js';

self.onmessage=async({data})=>{
  try {
    const [{default:create},response]=await Promise.all([
      loadVendorModule('/vendor/xatlas/index.js'),
      fetch('/vendor/xatlas/xatlas.wasm',{credentials:'include',redirect:'error'}),
    ]);
    if(!response.ok)throw Error('Could not load the texture layout engine. Reload and try again.');
    const wasmBinary=await response.arrayBuffer();
    const house=await optimizeHouse(data.triangles,{
      budgetMs:12000,createXAtlas:options=>create({...options,wasmBinary}),
      progress:stage=>self.postMessage({stage}),
    });
    self.postMessage({house:compactHouse(house)});
  }catch(error){self.postMessage({error:error.message});}
};
