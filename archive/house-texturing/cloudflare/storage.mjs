import {Buffer} from 'node:buffer';

const missing=()=>Object.assign(Error('Not found'),{code:'ENOENT'});

// Metadata is strongly consistent SQLite-backed Durable Object storage. Only
// baked JPEGs and shared source photos live in R2; owner keys stay separate.
export function createCloudStorage(storage,bucket) {
  const pending=new Map();
  const key=name=>name.replaceAll('\\','/').replace(/^\/textures\//,'');
  const asset=name=>/^(assets|photos)\//.test(key(name));
  return {
    mkdir:async()=>{},
    async readFile(name,encoding) {
      const file=key(name);let value;
      if(asset(name)){const object=await bucket.get('textures/'+file);if(object)value=Buffer.from(await object.arrayBuffer());}
      else value=pending.get(file)??await storage.get('file:'+file);
      if(value===undefined)throw missing();
      return encoding?Buffer.from(value).toString(encoding):Buffer.from(value);
    },
    async writeFile(name,value) {
      const file=key(name);
      if(file.endsWith('.tmp')){pending.set(file,value);return;}
      if(asset(name)){await bucket.put('textures/'+file,value,{httpMetadata:{contentType:'image/jpeg',cacheControl:file.startsWith('photos/')?'no-store':'public, max-age=31536000, immutable'}});await storage.put((file.startsWith('photos/')?'photo:':'asset:')+file.slice(7),true);return;}
      await storage.put('file:'+file,typeof value==='string'?value:Buffer.from(value).toString());
    },
    async rename(from,to) {
      const file=key(from),value=pending.get(file);
      if(value===undefined)throw missing();
      await storage.put('file:'+key(to),value);pending.delete(file);
    },
    async readdir(name) {
      const directory=key(name).replace(/\/$/,'');
      if(directory==='assets') {
        // The authoritative asset list is kept alongside metadata. Avoid a
        // bucket listing per save and its eventually paginated cleanup path.
        return [...(await storage.list({prefix:'asset:'})).keys()].map(name=>name.slice(6));
      }
      const files=await storage.list({prefix:'file:'});
      return [...files.keys()].map(name=>name.slice(5)).filter(name=>!name.includes('/'));
    },
    async unlink(name) {
      const file=key(name);pending.delete(file);
      if(asset(name)){await bucket.delete('textures/'+file);await storage.delete((file.startsWith('photos/')?'photo:':'asset:')+file.slice(7));}
      else await storage.delete('file:'+file);
    },
  };
}
