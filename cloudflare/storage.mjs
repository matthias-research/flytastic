import {Buffer} from 'node:buffer';

const missing=()=>Object.assign(Error('Not found'),{code:'ENOENT'});

// Keep the existing Durable Object and its metadata keys. Appearance
// settings are JSON only and require no access to the R2 image bucket.
export function createCloudStorage(storage) {
  const pending=new Map();
  const key=name=>name.replaceAll('\\','/').replace(/^\/textures\//,'');
  return {
    mkdir:async()=>{},
    async readFile(name,encoding) {
      const file=key(name),value=pending.get(file)??await storage.get('file:'+file);
      if(value===undefined)throw missing();
      return encoding?Buffer.from(value).toString(encoding):Buffer.from(value);
    },
    async writeFile(name,value) {
      const file=key(name);
      if(file.endsWith('.tmp'))pending.set(file,value);
      else await storage.put('file:'+file,value);
    },
    async rename(from,to) {
      const file=key(from),value=pending.get(file);
      if(value===undefined)throw missing();
      await storage.put('file:'+key(to),value);pending.delete(file);
    },
    async unlink(name) {
      const file=key(name);
      if(!pending.delete(file))await storage.delete('file:'+file);
    },
  };
}
