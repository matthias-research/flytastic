import path from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {buildingUuid} from '../public/house-source.js';
import {appearanceKey,validateAppearance} from '../public/house-appearance.js';

const hash=value=>createHash('sha256').update(value).digest('hex');
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
function validateSource(s) {
  if(!s||!/^https:\/\/3d\.geo\.admin\.ch\/ch\.swisstopo\.swissbuildings3d\.3d\/v1\/\d{8}\/[a-zA-Z0-9/_.-]+$/.test(s.tile?.url)||
    !Array.isArray(s.tile.frame)||s.tile.frame.length!==16||!s.tile.frame.every(Number.isFinite)||!Number.isInteger(s.part)||s.part<0||!Number.isInteger(s.feature)||s.feature<0)fail(400,'Invalid revisioned building source.');
  if(s.members!==undefined&&(!Array.isArray(s.members)||!s.members.length||s.members.length>64||s.members.some(m=>!Number.isInteger(m.part)||m.part<0||!Number.isInteger(m.feature)||m.feature<0)||
    new Set(s.members.map(m=>`${m.part}:${m.feature}`)).size!==s.members.length||s.members[0].part!==s.part||s.members[0].feature!==s.feature||typeof s.buildingId!=='string'||buildingUuid(s.buildingId)!==s.buildingId))fail(400,'Invalid building components.');
}

export function createHouseStoreCore(directory,{publicOrigin,storage}={}) {
  const {mkdir,readFile,writeFile,rename,unlink}=storage;
  const publicUrl=publicOrigin?new URL(publicOrigin):null;
  if(publicUrl&&(!['http:','https:'].includes(publicUrl.protocol)||publicUrl.username||publicUrl.password||publicUrl.pathname!=='/'||publicUrl.search||publicUrl.hash))throw Error('FLYTASTIC_PUBLIC_ORIGIN must be an HTTP(S) origin without a path.');
  let queue=Promise.resolve(),initializing;
  const read=async(name,fallback)=>{try{return JSON.parse(await readFile(path.join(directory,name),'utf8'));}catch(e){if(e.code==='ENOENT')return fallback;throw e;}};
  const remove=async name=>{try{await unlink(path.join(directory,name));}catch(e){if(e.code!=='ENOENT')throw e;}};
  async function atomic(name,value) {
    await mkdir(directory,{recursive:true});const target=path.join(directory,name),temp=`${target}.${randomBytes(6).toString('hex')}.tmp`;
    try{await writeFile(temp,JSON.stringify(value));await rename(temp,target);}catch(e){await remove(path.basename(temp));throw e;}
  }
  const send=(res,status,value)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value));};
  // Store the small parameter payload in the index so a scenery load is
  // one storage read regardless of the number of edited buildings.
  const entryFor=({id,source,revision,appearance})=>({id,source,revision,appearance:true,settings:appearance});
  async function initialize() {
    const current=await read('appearances.json',null);
    const index=current??Object.fromEntries(Object.entries(await read('index.json',{})).filter(([,item])=>item?.appearance===true));
    let changed=!current;
    // The viewer always showed the draft. Keep that appearance and its
    // concurrency token. Write the index last so interrupted upgrades can resume.
    for(const [id,entry] of Object.entries(index)){
      if(entry.settings)continue;
      const file=id+'.json',state=await read(file,null);
      if(!state)continue;
      if(state.draft){
        const record={id,source:state.source,revision:state.sequence??state.draft.revision,appearance:state.draft.appearance};
        await atomic(file,record);
        index[id]=entryFor(record);
      }else index[id]=entryFor(state);
      changed=true;
    }
    if(changed)await atomic('appearances.json',index);
  }
  async function body(req) {
    let length=0;const chunks=[];for await(const chunk of req){length+=chunk.length;if(length>64*1024)fail(413,'Save exceeds 64 KiB.');chunks.push(chunk);}
    try{return JSON.parse(Buffer.concat(chunks));}catch{fail(400,'Invalid JSON.');}
  }
  async function handle(req,res,url) {
    await(initializing||=initialize());
    const route=url.pathname.slice('/api/house-appearance'.length),method=req.method;
    if(route==='/photos'||route.startsWith('/photos/')||route.startsWith('/assets/')||route==='/prepare'||route.startsWith('/preparation/')||route.endsWith('/layout')||route==='/owner/import')fail(410,'Photo and texture editing has been retired.');
    if(method!=='GET'&&method!=='HEAD') {
      if(req.headers.origin&&req.headers.origin!==`http://${req.headers.host}`&&req.headers.origin!==publicUrl?.origin)fail(403,'Cross-origin writes are not allowed.');
      if(!req.headers['content-type']?.startsWith('application/json'))fail(415,'Use application/json.');
    }
    if(route==='/session'&&method==='GET')return send(res,200,{});
    const index=await read('appearances.json',{});
    if(route==='/batch'&&method==='GET'){
      const batch=Object.values(index).filter(item=>item.appearance===true&&item.settings)
        .map(({source,settings})=>[appearanceKey(source),settings]);
      return send(res,200,batch);
    }
    if(route===''&&method==='GET')return send(res,200,Object.values(index).map(({settings,...entry})=>entry));
    const match=/^\/([a-f0-9]{64})(?:\/(save))?$/.exec(route);if(!match)fail(404,'Unknown appearance endpoint.');
    const [,id,action]=match,state=index[id]&&await read(id+'.json',null);
    if(!action&&method==='GET')return send(res,200,state??null);
    if(action==='save'&&method==='POST'){
      const data=await body(req);
      if(!data||typeof data!=='object'||Array.isArray(data))fail(400,'Invalid house settings.');
      if(data.appearance===undefined)fail(410,'Only appearance parameters can be saved.');
      validateSource(data.source||state?.source);
      if(Object.keys(data).some(k=>!['source','baseRevision','appearance'].includes(k)))fail(400,'Save only house appearance parameters.');
      const source=data.source||state.source;
      if(hash(appearanceKey(source))!==id)fail(400,'Building ID does not match source.');
      let appearance;try{appearance=validateAppearance(data.appearance);}catch(e){fail(400,e.message);}
      if(data.baseRevision!==(state?.revision??0))fail(409,'Another edit was saved. Reload before saving.');
      const record={id,source,revision:data.baseRevision+1,appearance};
      await atomic(id+'.json',record);
      index[id]=entryFor(record);
      await atomic('appearances.json',index);
      return send(res,200,record);
    }
    fail(405,'Method not allowed.');
  }
  return async(req,res,url)=>{
    const run=async()=>{try{await handle(req,res,url);}catch(e){const status=e.status||(e.code==='ENOENT'?404:500);if(status===500)console.error(e);if(!res.headersSent)send(res,status,{error:status===500?'Could not access house settings.':e.message});}};
    if(['GET','HEAD'].includes(req.method))return run();const work=queue.then(run);queue=work.catch(()=>{});return work;
  };
}
