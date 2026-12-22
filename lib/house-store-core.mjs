import path from 'node:path';
import {randomBytes,timingSafeEqual,createHash} from 'node:crypto';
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

export function createHouseStoreCore(directory,{ownerKey,publicOrigin,storage}={}) {
  const {mkdir,readFile,writeFile,rename,unlink}=storage;
  const publicUrl=publicOrigin?new URL(publicOrigin):null;
  if(publicUrl&&(!['http:','https:'].includes(publicUrl.protocol)||publicUrl.username||publicUrl.password||publicUrl.pathname!=='/'||publicUrl.search||publicUrl.hash))throw Error('FLYTASTIC_PUBLIC_ORIGIN must be an HTTP(S) origin without a path.');
  const sessions=new Map();let queue=Promise.resolve(),initializing,key;
  const read=async(name,fallback)=>{try{return JSON.parse(await readFile(path.join(directory,name),'utf8'));}catch(e){if(e.code==='ENOENT')return fallback;throw e;}};
  const remove=async name=>{try{await unlink(path.join(directory,name));}catch(e){if(e.code!=='ENOENT')throw e;}};
  async function atomic(name,value) {
    await mkdir(directory,{recursive:true});const target=path.join(directory,name),temp=`${target}.${randomBytes(6).toString('hex')}.tmp`;
    try{await writeFile(temp,JSON.stringify(value));await rename(temp,target);}catch(e){await remove(path.basename(temp));throw e;}
  }
  const send=(res,status,value)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value));};
  const entryFor=state=>({id:state.id,source:state.source,latest:state.sequence||state.draft.revision,published:state.rendered.revision,finalized:state.finalized,
    pendingReview:!state.finalized||state.draft.revision!==state.rendered.revision,appearance:true,author:state.draft.author,date:state.draft.date});
  const responseFor=(state,slot)=>({...state[slot],id:state.id,source:state.source,slot,latest:state.sequence||state.draft.revision,published:state.rendered.revision,finalized:state.finalized,
    pendingReview:!state.finalized||state.draft.revision!==state.rendered.revision,approvedBy:state.approvedBy||null});
  async function initialize() {
    key=ownerKey;
    if(!key){try{key=(await readFile(path.join(directory,'owner-key'),'utf8')).trim();}catch(e){if(e.code!=='ENOENT')throw e;key=randomBytes(32).toString('hex');await mkdir(directory,{recursive:true});await writeFile(path.join(directory,'owner-key'),key,{mode:0o600,flag:'wx'});console.log(`House editor owner key: ${path.resolve(directory,'owner-key')}`);}}
    // Import only the index entries for existing parameter edits. Leave the
    // previous index, photos, assets and all legacy records untouched.
    if(!await read('appearances.json',null)){
      const old=await read('index.json',{});
      const entries=Object.entries(old).filter(([,item])=>item?.appearance===true);
      await atomic('appearances.json',Object.fromEntries(entries));
    }
  }
  async function body(req) {
    let length=0;const chunks=[];for await(const chunk of req){length+=chunk.length;if(length>64*1024)fail(413,'Save exceeds 64 KiB.');chunks.push(chunk);}
    try{return JSON.parse(Buffer.concat(chunks));}catch{fail(400,'Invalid JSON.');}
  }
  async function commit(state,index) {
    await atomic(`${state.id}.json`,state);index[state.id]=entryFor(state);await atomic('appearances.json',index);
  }
  async function handle(req,res,url) {
    await(initializing||=initialize());
    const route=url.pathname.slice('/api/house-appearance'.length),method=req.method;
    if(route==='/photos'||route.startsWith('/photos/')||route.startsWith('/assets/')||route==='/prepare'||route.startsWith('/preparation/')||route.endsWith('/layout')||route==='/owner/import')fail(410,'Photo and texture editing has been retired.');
    const secureCookie=publicUrl?.protocol==='https:'&&(req.headers.host===publicUrl.host||req.headers.origin===publicUrl.origin)?'; Secure':'';
    const session=sessions.get(/(?:^|; )house_session=([a-f0-9]+)/.exec(req.headers.cookie||'')?.[1]),user=req.authorizedUser||(session&&session.expires>Date.now()?session.user:null);
    if(method!=='GET'&&method!=='HEAD') {
      if(req.headers.origin&&req.headers.origin!==`http://${req.headers.host}`&&req.headers.origin!==publicUrl?.origin)fail(403,'Cross-origin writes are not allowed.');
      if(!req.headers['content-type']?.startsWith('application/json'))fail(415,'Use application/json.');
    }
    if(route==='/session'&&method==='GET')return send(res,200,{user});
    if(route==='/owner/login'&&method==='POST') {
      const data=await body(req);if(typeof data.key!=='string'||data.key.length>1024||!timingSafeEqual(Buffer.from(hash(data.key),'hex'),Buffer.from(hash(key),'hex')))fail(401,'Incorrect owner key.');
      const token=randomBytes(32).toString('hex'),safe={name:'Hosting owner',role:'owner'};sessions.set(token,{user:safe,expires:Date.now()+86400000});
      res.setHeader('Set-Cookie',`house_session=${token}; HttpOnly; SameSite=Strict; Path=/api/house-appearance; Max-Age=86400${secureCookie}`);return send(res,200,{user:safe});
    }
    if(route==='/logout'&&method==='POST'){sessions.delete(/house_session=([a-f0-9]+)/.exec(req.headers.cookie||'')?.[1]);res.setHeader('Set-Cookie',`house_session=; HttpOnly; SameSite=Strict; Path=/api/house-appearance; Max-Age=0${secureCookie}`);return send(res,200,{});}
    const index=await read('appearances.json',{});
    if(route==='/reviews'&&method==='GET'){
      if(!user)fail(403,'Owner access is required to review all drafts.');
      return send(res,200,Object.values(index).filter(x=>x.pendingReview));
    }
    if(route===''&&method==='GET')return send(res,200,Object.values(index).map(({id,source,published,finalized,pendingReview,appearance})=>({id,source,revision:index[id].latest,finalized,pendingReview,appearance})));
    const match=/^\/([a-f0-9]{64})(?:\/(save|publish|discard|history))?$/.exec(route);if(!match)fail(404,'Unknown appearance endpoint.');
    const [,id,action]=match,entry=index[id],state=entry&&await read(`${id}.json`,null);
    if(!action&&method==='GET') {
      if(!state)return send(res,200,url.searchParams.has('baseline')?{latest:(await read(`discarded-${id}.json`,null))?.sequence||0}:null);let slot=url.searchParams.get('slot')||'draft';if(!['draft','rendered'].includes(slot))fail(400,'Unknown appearance slot.');
      const revision=url.searchParams.get('revision');if(revision){slot=+revision===state.rendered.revision?'rendered':+revision===state.draft.revision?'draft':null;if(!slot)fail(404,'This appearance version is no longer retained.');}
      return send(res,200,responseFor(state,slot));
    }
    if(action==='history'&&method==='GET')return send(res,200,{finalized:state?.finalized||false,published:state?.rendered.revision||0,revisions:state?['draft','rendered'].map(slot=>({slot,revision:state[slot].revision,author:state[slot].author,date:state[slot].date})):[]});
    if(action==='publish'&&method==='POST') {
      if(!user)fail(403,'Only the hosting owner can finalize a draft.');const data=await body(req);
      if(!state||data.baseRevision!==(state.sequence||state.draft.revision)||data.revision!==state.draft.revision)fail(409,'The draft changed. Reload and review the latest draft before finalizing.');
      state.rendered=structuredClone(state.draft);state.finalized=true;state.approvedBy=user.name;await commit(state,index);return send(res,200,responseFor(state,'draft'));
    }
    if(action==='discard'&&method==='POST') {
      if(!user)fail(403,'Only the hosting owner can discard a draft.');const data=await body(req);
      if(!state||data.revision!==state.draft.revision||data.baseRevision!==(state.sequence||state.draft.revision))fail(409,'The draft changed. Reload and review it before discarding.');
      if(state.finalized){state.sequence=(state.sequence||state.draft.revision)+1;state.draft=structuredClone(state.rendered);await commit(state,index);return send(res,200,responseFor(state,'draft'));}
      // Keep a monotonic revision tombstone so an old browser cannot recreate a discarded draft.
      await atomic(`discarded-${id}.json`,{sequence:(state.sequence||state.draft.revision)+1});
      delete index[id];await atomic('appearances.json',index);await remove(`${id}.json`);
      return send(res,200,{removed:true});
    }
    if(action==='save'&&method==='POST'){
      const data=await body(req);
      if(!data||typeof data!=='object'||Array.isArray(data))fail(400,'Invalid house settings.');
      if(data.appearance===undefined)fail(410,'Only appearance parameters can be saved.');
      validateSource(data.source||state?.source);
      if(Object.keys(data).some(k=>!['source','baseRevision','appearance'].includes(k)))fail(400,'Save only house appearance parameters.');
      const source=data.source||state.source;
      if(hash(appearanceKey(source))!==id)fail(400,'Building ID does not match source.');
      let appearance;try{appearance=validateAppearance(data.appearance);}catch(e){fail(400,e.message);}
      if(data.baseRevision!==(state?.sequence||state?.draft.revision||(await read(`discarded-${id}.json`,null))?.sequence||0))fail(409,'Another edit was saved. Reload before saving.');
      const draft={appearance,revision:data.baseRevision+1,author:user?'Hosting owner':'Community',date:new Date().toISOString(),note:'Updated house appearance'};
      const next={schema:2,id,source,draft,rendered:state?.finalized?state.rendered:structuredClone(draft),finalized:state?.finalized||false,...(state?.approvedBy?{approvedBy:state.approvedBy}:{})};
      await commit(next,index);return send(res,200,responseFor(next,'draft'));
    }
    fail(405,'Method not allowed.');
  }
  return async(req,res,url)=>{
    const run=async()=>{try{await handle(req,res,url);}catch(e){const status=e.status||(e.code==='ENOENT'?404:500);if(status===500)console.error(e);if(!res.headersSent)send(res,status,{error:status===500?'Could not access house settings.':e.message});}};
    if(['GET','HEAD'].includes(req.method))return run();const work=queue.then(run);queue=work.catch(()=>{});return work;
  };
}
