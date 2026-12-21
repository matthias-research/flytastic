import {treeMesh,foliageTexture} from './tree-geometry.js';

const pixels=foliageTexture();
self.postMessage({pixels},[pixels.buffer]);
for(const close of [false,true])for(let variant=0;variant<4;variant++){
  const {vertices,indices}=treeMesh(variant,close);
  self.postMessage({variant,close,vertices,indices},[vertices.buffer,indices.buffer]);
}
self.close();
