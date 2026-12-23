import path from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {equalSecret,issueToken,readToken} from '../cloudflare/identity.mjs';
import {createHouseLimits} from './house-limits.mjs';
import {buildingUuid} from '../public/house-source.js';
import {appearanceKey,validateAppearance} from '../public/house-appearance.js';

const hash=value=>createHash('sha256').update(value).digest('hex');
const publicRecord=({id,source,revision,appearance})=>({id,source,revision,appearance});
const modified=({appearance,backup})=>Object.keys(appearance).length!==Object.keys(backup).length||
  Object.keys(appearance).some(k=>appearance[k]!==backup[k]);
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
function validateSource(s) {
  if(typeof s?.tile?.url!=='string'||s.tile.url.length>2048||!/^https:\/\/3d\.geo\.admin\.ch\/ch\.swisstopo\.swissbuildings3d\.3d\/v1\/\d{8}\/[a-zA-Z0-9/_.-]+$/.test(s.tile?.url)||
    !Array.isArray(s.tile.frame)||s.tile.frame.length!==16||!s.tile.frame.every(Number.isFinite)||!Number.isInteger(s.part)||s.part<0||!Number.isInteger(s.feature)||s.feature<0)fail(400,'Invalid revisioned building source.');
  if(s.members!==undefined&&(!Array.isArray(s.members)||!s.members.length||s.members.length>64||s.members.some(m=>!m||!Number.isInteger(m.part)||m.part<0||!Number.isInteger(m.feature)||m.feature<0)||
    new Set(s.members.map(m=>`${m.part}:${m.feature}`)).size!==s.members.length||s.members[0].part!==s.part||s.members[0].feature!==s.feature||typeof s.buildingId!=='string'||buildingUuid(s.buildingId)!==s.buildingId))fail(400,'Invalid building components.');
  // The source is public and sent to the geometry worker. Keep only its
  // identifiers and transform, even if the client attached other fields.
  const {url,frame,upAxis}=s.tile;
  const tile={url,frame};
  if(['X','Y','Z'].includes(upAxis))tile.upAxis=upAxis;
  const source={tile,part:s.part,feature:s.feature};
  if(buildingUuid(s.buildingId))source.buildingId=buildingUuid(s.buildingId);
  if(s.members)source.members=s.members.map(({part,feature})=>({part,feature}));
  return source;
}

export function createHouseStoreCore(directory,{publicOrigin,storage,ownerKey,sessionSecret=randomBytes(32),hosted=false,limits=createHouseLimits()}={}) {
  const {mkdir,readFile,writeFile,rename,unlink}=storage;
  const publicUrl=publicOrigin?new URL(publicOrigin):null;
  if(publicUrl&&(!['http:','https:'].includes(publicUrl.protocol)||publicUrl.username||publicUrl.password||publicUrl.pathname!=='/'||publicUrl.search||publicUrl.hash))throw Error('FLYTASTIC_PUBLIC_ORIGIN must be an HTTP(S) origin without a path.');
  const secure=hosted||publicUrl?.protocol==='https:';
  const ownerCookie=secure?'__Host-flytastic_review':'flytastic_review';
  const setOwner=(res,token,seconds)=>res.setHeader('Set-Cookie',`${ownerCookie}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${seconds}${secure?'; Secure':''}`);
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
  const entryFor=state=>({id:state.id,source:state.source,revision:state.revision,appearance:true,settings:state.appearance,modified:modified(state)});
  async function initialize() {
    if(!hosted&&!ownerKey){
      try{ownerKey=(await readFile(path.join(directory,'owner-key'),'utf8')).trim();}
      catch(e){if(e.code!=='ENOENT')throw e;}
    }
    const current=await read('appearances.json',null);
    const index=current??Object.fromEntries(Object.entries(await read('index.json',{})).filter(([,item])=>item?.appearance===true));
    let changed=!current;
    // Trust the currently visible settings once, including pre-upgrade edits.
    // If interrupted, preserve every backup already written on the first pass.
    for(const [id,entry] of Object.entries(index)){
      if(entry.modified!==undefined)continue;
      const file=id+'.json',state=await read(file,null);
      if(!state)continue;
      const current=state.draft?{id,source:state.source,revision:state.sequence??state.draft.revision,appearance:state.draft.appearance}:publicRecord(state);
      const record={...current,backup:state.backup??current.appearance};
      if(!state.backup)await atomic(file,record);
      index[id]=entryFor(record);
      changed=true;
    }
    if(changed)await atomic('appearances.json',index);
  }
  async function body(req) {
    let length=0;const chunks=[];for await(const chunk of req){length+=chunk.length;if(length>64*1024)fail(413,'Save exceeds 64 KiB.');chunks.push(chunk);}
    try{return JSON.parse(Buffer.concat(chunks));}catch{fail(400,'Invalid JSON.');}
  }
  async function commit(record,index){
    await atomic(record.id+'.json',record);
    index[record.id]=entryFor(record);
    await atomic('appearances.json',index);
  }
  const isOwner=req=>Boolean(ownerKey&&readToken(req,ownerCookie,'review',sessionSecret));
  async function handle(req,res,url,verified) {
    await(initializing||=initialize());
    const route=url.pathname.slice('/api/house-appearance'.length),method=req.method;
    if(route==='/photos'||route.startsWith('/photos/')||route.startsWith('/assets/')||route==='/prepare'||route.startsWith('/preparation/')||route.endsWith('/layout')||route==='/owner/import')fail(410,'Photo and texture editing has been retired.');
    if(method!=='GET'&&method!=='HEAD') {
      if(req.headers.origin&&req.headers.origin!==`http://${req.headers.host}`&&req.headers.origin!==publicUrl?.origin)fail(403,'Cross-origin writes are not allowed.');
      if(!req.headers['content-type']?.startsWith('application/json'))fail(415,'Use application/json.');
    }
    const ip=req.client?.ip||req.socket?.remoteAddress||'local';
    const owner=isOwner(req);
    if(route==='/session'&&method==='GET')return send(res,200,{owner,siteKey:owner?undefined:req.client?.siteKey});
    if(route==='/owner/login'&&method==='POST'){
      if(!ownerKey)fail(503,'Administratorschlüssel fehlt.');
      const count=await limits('login',ip),data=await body(req);
      if(!equalSecret(data?.key,ownerKey)){await count();fail(401,'Ungültiger Schlüssel.');}
      setOwner(res,issueToken('review',sessionSecret,28800),28800);
      return send(res,200,{owner:true});
    }
    if(route==='/logout'&&method==='POST'){setOwner(res,'',0);return send(res,200,{});}
    if((route==='/reviews'||/\/(backup|accept|reject)$/.test(route))&&!owner)fail(403,'Administratorzugriff erforderlich.');
    const index=await read('appearances.json',{});
    if(route==='/reviews'&&method==='GET')return send(res,200,Object.values(index)
      .filter(item=>item.modified).map(({id,source,revision,settings})=>({id,source,revision,appearance:settings})));
    if(route==='/batch'&&method==='GET'){
      const batch=Object.values(index).filter(item=>item.appearance===true&&item.settings)
        .map(({source,settings})=>[appearanceKey(source),settings]);
      return send(res,200,batch);
    }
    if(route===''&&method==='GET')return send(res,200,Object.values(index).map(({id,source,revision,appearance})=>({id,source,revision,appearance})));
    const match=/^\/([a-f0-9]{64})(?:\/(save|backup|accept|reject))?$/.exec(route);if(!match)fail(404,'Unknown appearance endpoint.');
    const [,id,action]=match,state=index[id]&&await read(id+'.json',null);
    if(!action&&method==='GET')return send(res,200,state?publicRecord(state):null);
    if(action==='backup'&&method==='GET'){
      if(!state)fail(404,'Haus nicht gefunden.');
      return send(res,200,{revision:state.revision,appearance:state.backup});
    }
    if((action==='accept'||action==='reject')&&method==='POST'){
      const data=await body(req);
      if(!state||state.revision!==data?.baseRevision||!modified(state))fail(409,'Haus wurde inzwischen geändert. Bitte erneut prüfen.');
      const appearance=action==='accept'?state.appearance:state.backup;
      const record={...state,revision:state.revision+1,appearance,backup:appearance};
      await commit(record,index);
      return send(res,200,publicRecord(record));
    }
    if(action==='save'&&method==='POST'){
      const data=await body(req);
      if(!data||typeof data!=='object'||Array.isArray(data))fail(400,'Invalid house settings.');
      if(data.appearance===undefined)fail(410,'Only appearance parameters can be saved.');
      const source=validateSource(data.source||state?.source);
      if(Object.keys(data).some(k=>!['source','baseRevision','appearance'].includes(k)))fail(400,'Save only house appearance parameters.');
      if(hash(appearanceKey(source))!==id)fail(400,'Building ID does not match source.');
      let appearance;try{appearance=validateAppearance(data.appearance);}catch(e){fail(400,e.message);}
      if(data.baseRevision!==(state?.revision??0))fail(409,'Another edit was saved. Reload before saving.');
      // Empty overrides mean sampled roof and procedural facade defaults.
      const record={id,source:state?.source??source,revision:data.baseRevision+1,appearance,backup:state?.backup??{}};
      if(!modified({appearance,backup:state?.appearance??{}}))
        return send(res,200,state?publicRecord(state):{id,source,revision:0,appearance});
      const count=await limits('edit',ip,req.client?.guest);
      if(hosted&&!owner&&!verified)fail(403,'Sicherheitsprüfung fehlgeschlagen. Bitte erneut versuchen.');
      await commit(record,index);
      await count();
      return send(res,200,publicRecord(record));
    }
    fail(405,'Method not allowed.');
  }
  return async(req,res,url)=>{
    try{
      if(['GET','HEAD'].includes(req.method))return await handle(req,res,url);
      // Network verification for one guest must never stall other writers.
      // The revision and quota checks still run inside the serialized commit.
      let verified=false;
      if(hosted&&req.method==='POST'&&url.pathname.endsWith('/save')&&!isOwner(req)&&req.headers['x-turnstile-token']){
        verified=await req.client.verify();
      }
      const work=queue.then(()=>handle(req,res,url,verified));
      queue=work.catch(()=>{});
      await work;
    }catch(e){
      if(e.retry)res.setHeader('Retry-After',String(e.retry));
      const status=e.status||(e.code==='ENOENT'?404:500);
      if(status===500)console.error(e);
      if(!res.headersSent)send(res,status,{error:status===500?'Could not access house settings.':e.message});
    }
  };
}
