import createXAtlas from 'xatlas-wasm';
import {optimizeHouse as optimize} from '../public/house-optimize.js';
export const optimizeHouse=(triangles,options={})=>optimize(triangles,{...options,createXAtlas});
