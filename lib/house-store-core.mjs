import path from 'node:path';
import {randomBytes,timingSafeEqual,createHash} from 'node:crypto';
import {SIZE,MAX_FACES,ATLAS_ALGORITHM} from '../public/house-geometry.js';
import {compactHouse,expandHouse} from '../public/house-layout.js';
import {sourceKey,buildingUuid} from '../public/house-source.js';
import {validateAtlasLayout} from '../public/house-atlas-layout.js';

const hash=value=>createHash('sha256').update(value).digest('hex');
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
const geometryKey=h=>[...new Set(h.triangles)].sort().join('|');
const photoKey=source=>hash(buildingUuid(source.buildingId)||sourceKey(source));
export {sourceKey};
function validateSource(s) {
  if(!s||!/^https:\/\/3d\.geo\.admin\.ch\/ch\.swisstopo\.swissbuildings3d\.3d\/v1\/\d{8}\/[a-zA-Z0-9/_.-]+$/.test(s.tile?.url)||
    !Array.isArray(s.tile.frame)||s.tile.frame.length!==16||!s.tile.frame.every(Number.isFinite)||!Number.isInteger(s.part)||s.part<0||!Number.isInteger(s.feature)||s.feature<0)fail(400,'Invalid revisioned building source.');
  if(s.members!==undefined&&(!Array.isArray(s.members)||!s.members.length||s.members.length>64||s.members.some(m=>!Number.isInteger(m.part)||m.part<0||!Number.isInteger(m.feature)||m.feature<0)||
    new Set(s.members.map(m=>`${m.part}:${m.feature}`)).size!==s.members.length||s.members[0].part!==s.part||s.members[0].feature!==s.feature||typeof s.buildingId!=='string'||buildingUuid(s.buildingId)!==s.buildingId))fail(400,'Invalid building components.');
}
function validateTriangles(triangles) {
  if(!Array.isArray(triangles)||!triangles.length||triangles.length>50000||triangles.some(t=>!Array.isArray(t.points)||t.points.length!==3||t.points.some(p=>!Array.isArray(p)||p.length!==3||p.some(v=>!Number.isFinite(v)||Math.abs(v)>1e8))||!Array.isArray(t.color)||t.color.length!==3||t.color.some(v=>!Number.isFinite(v)||v<0||v>1)))fail(400,'Invalid source triangles.');
}
function checkedLayout(h) {
  if(!h||![1,2,3,4].includes(h.version)||![1024,SIZE].includes(h.size)||!Array.isArray(h.faces)||!h.faces.length||h.faces.length>(h.version===4?MAX_FACES:800))fail(400,'Invalid UV layout.');
  if(h.version===4) {
    const length=h.mesh?.length??h.triangles?.length;
    if(!Array.isArray(h.uvs)||!h.uvs.length||h.uvs.length>150000||h.uvs.some(p=>!Array.isArray(p)||p.length!==2||p.some(v=>!Number.isFinite(v)||v<0||v>h.size))||
      !Array.isArray(h.uvIndices)||h.uvIndices.length!==length||h.uvIndices.some(t=>!Array.isArray(t)||t.length!==3||t.some(i=>!Number.isInteger(i)||i<0||i>=h.uvs.length))||
      !Array.isArray(h.uvCharts)||h.uvCharts.length!==length||h.uvCharts.some(i=>!Number.isInteger(i)||i<0||i>=length))fail(400,'Invalid indexed UV layout.');
    const members=h.faces.flatMap(f=>f.members||[]);
    if(members.length!==length||new Set(members).size!==length)fail(400,'Invalid UV surface membership.');
  }
  if(h.compact) {
    const numbers=(a,n)=>Array.isArray(a)&&a.length===n&&a.every(Number.isFinite);
    if(!numbers(h.origin,3)||!Array.isArray(h.triangles)||!h.triangles.length||h.triangles.length>50000||
      h.faces.some(f=>typeof f.id!=='string'||!Array.isArray(f.members)||!f.members.length||f.members.some(i=>!Number.isInteger(i)||i<0||i>=h.triangles.length)||
        !numbers(f.projection,8)||!Number.isFinite(f.width)||f.width<=0||!Number.isFinite(f.height)||f.height<=0||
        !f.rect||['x','y','w','h'].some(k=>!Number.isFinite(f.rect[k]))||f.rect.w<=0||f.rect.h<=0||
        (f.atlasTransform&&!numbers(f.atlasTransform,6)))||new Set(h.faces.map(f=>f.id)).size!==h.faces.length)fail(400,'Invalid frozen UV layout.');
  }
  if(h.mesh){validateTriangles(h.mesh);try{validateAtlasLayout(h,{gutter:h.gutter??3});}catch(e){fail(400,e.message);}}
  try {
    const result=compactHouse(h);
    if(!Array.isArray(result.triangles)||!result.triangles.length||result.triangles.length>50000||result.triangles.some(id=>!/^[a-f0-9]{16}$/.test(id)))throw Error();
    return result;
  }catch{fail(400,'Invalid frozen UV layout.');}
}
function atlasBytes(data,photo=false) {
  const match=/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(data||'');if(!match)fail(400,'Atlas must be JPEG.');
  const bytes=Buffer.from(match[1],'base64');if(bytes.length>20*1024*1024||bytes.length<12)fail(400,'Atlas must be under 20 MiB.');
  if(bytes[0]!==255||bytes[1]!==216)fail(400,'Invalid JPEG.');
  let size;
  for(let i=2;i+9<bytes.length;) {
    if(bytes[i]!==255)break;const marker=bytes[i+1];if(marker===0xda||marker===0xd9)break;
    const length=bytes.readUInt16BE(i+2);if(length<2||i+2+length>bytes.length)break;
    if([0xc0,0xc1,0xc2].includes(marker)){size=[bytes.readUInt16BE(i+7),bytes.readUInt16BE(i+5)];break;}i+=length+2;
  }
  if(photo?(!size||size.some(n=>n<1||n>4096)):(!size||size[0]!==SIZE||size[1]!==SIZE))fail(400,photo?'Photo dimensions must be between 1 and 4096 pixels.':`Atlas must be ${SIZE} × ${SIZE}.`);return bytes;
}

export function createHouseStoreCore(directory,{ownerKey,publicOrigin,storage,prepareHouseInWorker,clientPreparation=false}={}) {
  const {mkdir,readFile,writeFile,rename,readdir,unlink}=storage;
  const publicUrl=publicOrigin?new URL(publicOrigin):null;
  if(publicUrl&&(!['http:','https:'].includes(publicUrl.protocol)||publicUrl.username||publicUrl.password||publicUrl.pathname!=='/'||publicUrl.search||publicUrl.hash))throw Error('FLYTASTIC_PUBLIC_ORIGIN must be an HTTP(S) origin without a path.');
  const sessions=new Map(),preparations=new Map();let queue=Promise.resolve(),initializing,key;
  const read=async(name,fallback)=>{try{return JSON.parse(await readFile(path.join(directory,name),'utf8'));}catch(e){if(e.code==='ENOENT')return fallback;throw e;}};
  const list=async name=>{try{return await readdir(path.join(directory,name));}catch(e){if(e.code==='ENOENT')return [];throw e;}};
  const remove=async name=>{try{await unlink(path.join(directory,name));}catch(e){if(e.code!=='ENOENT')throw e;}};
  async function atomic(name,value) {
    await mkdir(directory,{recursive:true});const target=path.join(directory,name),temp=`${target}.${randomBytes(6).toString('hex')}.tmp`;
    try{await writeFile(temp,JSON.stringify(value));await rename(temp,target);}catch(e){await remove(path.basename(temp));throw e;}
  }
  const send=(res,status,value)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value));};
  const entryFor=state=>({id:state.id,source:state.source,latest:state.sequence||state.draft.revision,published:state.rendered.revision,finalized:state.finalized,
    pendingReview:!state.finalized||state.draft.revision!==state.rendered.revision,author:state.draft.author,date:state.draft.date});
  const responseFor=(state,slot)=>({...state[slot],id:state.id,source:state.source,slot,latest:state.sequence||state.draft.revision,published:state.rendered.revision,finalized:state.finalized,
    pendingReview:!state.finalized||state.draft.revision!==state.rendered.revision,approvedBy:state.approvedBy||null});
  async function pruneAssets(index) {
    const keep=new Set();
    for(const id of Object.keys(index)){const state=await read(`${id}.json`,null);if(!state)throw Error('Missing texture state.');for(const slot of ['draft','rendered'])keep.add(state[slot].atlas.split('/').pop());}
    for(const name of await list('assets'))if(/^[a-f0-9]{64}\.(jpeg|png|webp)$/.test(name)&&!keep.has(name))await remove(path.join('assets',name));
  }
  async function initialize() {
    key=ownerKey;
    if(!key){try{key=(await readFile(path.join(directory,'owner-key'),'utf8')).trim();}catch(e){if(e.code!=='ENOENT')throw e;key=randomBytes(32).toString('hex');await mkdir(directory,{recursive:true});await writeFile(path.join(directory,'owner-key'),key,{mode:0o600,flag:'wx'});console.log(`Texture owner key: ${path.resolve(directory,'owner-key')}`);}}
    const index=await read('index.json',{});let changed=false;
    const strip=record=>({house:checkedLayout(record.house),atlas:record.atlas,revision:record.revision,author:record.author,date:record.date,note:record.note||'',
      edits:Object.fromEntries(Object.entries(record.edits||{}).map(([id,e])=>[id,{author:e.author,provenance:e.provenance||''}]))});
    for(const [id,entry]of Object.entries(index)) {
      let state=await read(`${id}.json`,null);
      if(!state){const draft=await read(`${id}-${entry.latest}.json`,null),rendered=entry.published?await read(`${id}-${entry.published}.json`,null):draft;if(!draft||!rendered)throw Error('Missing legacy texture revision.');
        state={schema:2,id,source:entry.source,draft:strip(draft),rendered:strip(rendered),finalized:Boolean(entry.published)};await atomic(`${id}.json`,state);changed=true;}
      const fresh=entryFor(state);if(JSON.stringify(entry)!==JSON.stringify(fresh))changed=true;index[id]=fresh;
    }
    if(changed)await atomic('index.json',index);
    // Finish committed migrations before removing any originals or obsolete records.
    for(const name of await list('')) {
      const revision=/^([a-f0-9]{64})-\d+\.json$/.exec(name),cache=/^(?:prepared-|optimized-)([a-f0-9]{64})(?:-\d+)?\.json$/.exec(name);
      if(revision&&index[revision[1]])await remove(name);
      if(cache){if(index[cache[1]])await remove(name);else{const prepared=await read(name,null);if(prepared?.house?.mesh)await atomic(name,{...prepared,house:checkedLayout(prepared.house)});}}
    }
    await pruneAssets(index);
    await remove('users.json');
  }
  async function body(req) {
    let length=0;const chunks=[];for await(const chunk of req){length+=chunk.length;if(length>30*1024*1024)fail(413,'Save exceeds 30 MiB.');chunks.push(chunk);}
    try{return JSON.parse(Buffer.concat(chunks));}catch{fail(400,'Invalid JSON.');}
  }
  async function commit(state,index) {
    await atomic(`${state.id}.json`,state);index[state.id]=entryFor(state);await atomic('index.json',index);
    try{await pruneAssets(index);for(const name of await list(''))if(name===`prepared-${state.id}.json`||name.startsWith(`optimized-${state.id}-`))await remove(name);}catch(e){console.error('Texture cleanup will retry after restart:',e.message);}
  }
  async function handle(req,res,url) {
    await(initializing||=initialize());
    const route=url.pathname.slice('/api/house-textures'.length),method=req.method;
    const secureCookie=publicUrl?.protocol==='https:'&&(req.headers.host===publicUrl.host||req.headers.origin===publicUrl.origin)?'; Secure':'';
    const session=sessions.get(/(?:^|; )house_session=([a-f0-9]+)/.exec(req.headers.cookie||'')?.[1]),user=req.authorizedUser||(session&&session.expires>Date.now()?session.user:null);
    if(method!=='GET'&&method!=='HEAD') {
      if(req.headers.origin&&req.headers.origin!==`http://${req.headers.host}`&&req.headers.origin!==publicUrl?.origin)fail(403,'Cross-origin writes are not allowed.');
      if(!req.headers['content-type']?.startsWith('application/json'))fail(415,'Use application/json.');
    }
    if(route==='/session'&&method==='GET')return send(res,200,{user,...(clientPreparation?{preparation:"browser"}:{})});
    if(route==='/owner/login'&&method==='POST') {
      const data=await body(req);if(typeof data.key!=='string'||data.key.length>1024||!timingSafeEqual(Buffer.from(hash(data.key),'hex'),Buffer.from(hash(key),'hex')))fail(401,'Incorrect owner key.');
      const token=randomBytes(32).toString('hex'),safe={name:'Hosting owner',role:'owner'};sessions.set(token,{user:safe,expires:Date.now()+86400000});
      res.setHeader('Set-Cookie',`house_session=${token}; HttpOnly; SameSite=Strict; Path=/api/house-textures; Max-Age=86400${secureCookie}`);return send(res,200,{user:safe});
    }
    if(route==='/logout'&&method==='POST'){sessions.delete(/house_session=([a-f0-9]+)/.exec(req.headers.cookie||'')?.[1]);res.setHeader('Set-Cookie',`house_session=; HttpOnly; SameSite=Strict; Path=/api/house-textures; Max-Age=0${secureCookie}`);return send(res,200,{});}
    const preparing=/^\/preparation\/([a-f0-9]{64})$/.exec(route);
    if(preparing&&method==='GET'){const job=preparations.get(preparing[1]);return send(res,200,{preparing:Boolean(job),stage:job?.stage||''});}
    const assetMatch=/^\/assets\/([a-f0-9]{64})\.jpeg$/.exec(route);
    if(assetMatch&&['GET','HEAD'].includes(method)){const bytes=await readFile(path.join(directory,'assets',`${assetMatch[1]}.jpeg`));res.writeHead(200,{'Content-Type':'image/jpeg','Cache-Control':'public, max-age=31536000, immutable','X-Content-Type-Options':'nosniff'});res.end(method==='HEAD'?undefined:bytes);return;}
    // Source photos have independent records and assets: texture cleanup and
    // discarded drafts must never remove a house's photo collection.
    if(route==='/photos'&&['GET','POST'].includes(method)) {
      const data=method==='POST'?await body(req):null;
      let source=data?.source;
      if(method==='GET'){try{source=JSON.parse(url.searchParams.get('source'));}catch{fail(400,'Invalid building source.');}}
      validateSource(source);
      const houseId=photoKey(source),name=`photos-${houseId}.json`,photos=await read(name,[]);
      if(method==='GET')return send(res,200,photos);
      const bytes=atlasBytes(data.image,true),photoId=randomBytes(16).toString('hex');
      const photo={id:photoId,url:`/api/house-textures/photos/${houseId}/${photoId}`,date:new Date().toISOString()};
      const file=path.join('photos',`${houseId}-${photoId}.jpeg`);
      await mkdir(path.join(directory,'photos'),{recursive:true});await writeFile(path.join(directory,file),bytes);
      try{await atomic(name,[...photos,photo]);}catch(e){await remove(file);throw e;}
      return send(res,201,photo);
    }
    const photoMatch=/^\/photos\/([a-f0-9]{64})\/([a-f0-9]{32})$/.exec(route);
    if(photoMatch) {
      const [,houseId,photoId]=photoMatch,name=`photos-${houseId}.json`,photos=await read(name,[]);
      if(!photos.some(p=>p.id===photoId))fail(404,'Photo no longer exists.');
      const file=path.join('photos',`${houseId}-${photoId}.jpeg`);
      if(['GET','HEAD'].includes(method)) {
        const bytes=await readFile(path.join(directory,file));
        res.writeHead(200,{'Content-Type':'image/jpeg','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(method==='HEAD'?undefined:bytes);return;
      }
      if(method==='DELETE'){await remove(file);await atomic(name,photos.filter(p=>p.id!==photoId));return send(res,200,{});}
      fail(405,'Method not allowed.');
    }
    const index=await read('index.json',{});
    if(route==='/reviews'&&method==='GET'){if(!user)fail(403,'Owner access is required to review all drafts.');return send(res,200,Object.values(index).filter(x=>x.pendingReview));}
    if(route==='/prepare'&&method==='POST') {
      const data=await body(req);validateSource(data.source);const id=hash(sourceKey(data.source)),entry=index[id],previous=entry&&await read(`${id}.json`,null);
      if(previous&&!data.upgrade)return send(res,200,{id,house:previous.draft.house,cached:true});
      if(data.upgrade&&(!entry||data.baseRevision!==entry.latest))fail(409,'Reload the latest draft before optimizing its layout.');
      const cacheName=data.upgrade?`optimized-${id}-${entry.latest}.json`:`prepared-${id}.json`,cached=await read(cacheName,null);
      // Unsaved v4 caches may come from the overlap/density bug. Regenerate
      // them with the current algorithm; saved layouts above stay frozen.
      if(cached&&(cached.house.version!==4||cached.house.optimization?.algorithm===ATLAS_ALGORITHM))return send(res,200,{id,house:cached.house,cached:true});
      if(clientPreparation) {
        if(!data.house)return send(res,200,{id,requiresPreparation:true});
        validateTriangles(data.triangles);
        const house=checkedLayout(data.house);
        try{validateAtlasLayout(expandHouse(house,data.triangles),{gutter:house.gutter??3});}catch(e){fail(400,'Invalid prepared layout: '+e.message);}
        if(previous&&geometryKey(previous.draft.house)!==geometryKey(house))fail(409,'Source geometry changed; the existing layout was retained.');
        await atomic(cacheName,{source:data.source,house});return send(res,200,{id,house,cached:false});
      }
      const existing=preparations.get(id);if(existing){if(existing.cacheName!==cacheName)fail(409,'Another layout is being prepared. Retry when it finishes.');return send(res,200,{id,house:await existing.promise,cached:true});}
      if(preparations.size>=2)fail(429,'Two houses are already being prepared. Please retry shortly.');validateTriangles(data.triangles);
      const job={cacheName,stage:'Preparing the building'};
      job.promise=(async()=>{const house=checkedLayout(await prepareHouseInWorker(data.triangles,{progress:stage=>job.stage=stage}));
        if(previous&&geometryKey(previous.draft.house)!==geometryKey(house))fail(409,'Source geometry changed; the existing layout was retained.');await atomic(cacheName,{source:data.source,house});return house;})();
      preparations.set(id,job);try{return send(res,200,{id,house:await job.promise,cached:false});}finally{preparations.delete(id);}
    }
    if(route===''&&method==='GET')return send(res,200,Object.values(index).map(({id,source,published,finalized,pendingReview})=>({id,source,revision:index[id].latest,finalized,pendingReview})));
    const match=/^\/([a-f0-9]{64})(?:\/(save|publish|discard|history|layout))?$/.exec(route);if(!match)fail(404,'Unknown texture endpoint.');
    const [,id,action]=match,entry=index[id],state=entry&&await read(`${id}.json`,null);
    if(!action&&method==='GET') {
      if(!state)return send(res,200,url.searchParams.has('baseline')?{latest:(await read(`discarded-${id}.json`,null))?.sequence||0}:null);let slot=url.searchParams.get('slot')||'draft';if(!['draft','rendered'].includes(slot))fail(400,'Unknown texture slot.');
      const revision=url.searchParams.get('revision');if(revision){slot=+revision===state.rendered.revision?'rendered':+revision===state.draft.revision?'draft':null;if(!slot)fail(404,'This texture version is no longer retained.');}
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
      delete index[id];await atomic('index.json',index);await remove(`${id}.json`);
      for(const name of await list(''))if(name===`prepared-${id}.json`||name.startsWith(`optimized-${id}-`))await remove(name);
      await pruneAssets(index);return send(res,200,{removed:true});
    }
    if((action==='save'||action==='layout')&&method==='POST') {
      const data=await body(req);validateSource(data.source||state?.source);if(hash(sourceKey(data.source||state.source))!==id)fail(400,'Building ID does not match source.');
      if(data.baseRevision!==(state?.sequence||state?.draft.revision||(await read(`discarded-${id}.json`,null))?.sequence||0))fail(409,'Another edit was saved. Reload before saving.');
      const house=checkedLayout(data.house),previous=state?.draft;
      if(action==='layout') {
        const prepared=await read(`optimized-${id}-${entry.latest}.json`,null);if(!previous||!prepared||JSON.stringify(prepared.house)!==JSON.stringify(house)||geometryKey(previous.house)!==geometryKey(house))fail(409,'Prepare the optimized layout before applying it.');
      }else {
        const prepared=previous||await read(`prepared-${id}.json`,null);
        if(prepared&&JSON.stringify(prepared.house)!==JSON.stringify(house))fail(409,'Geometry or UV layout changed. Reload before saving.');
        if(!prepared)fail(409,'Prepare the frozen texture layout before saving.');
        const faces=data.faces??[data.face];
        if(!Array.isArray(faces)||!faces.length||faces.length>house.faces.length||new Set(faces).size!==faces.length||faces.some(id=>!house.faces.some(f=>f.id===id)))fail(400,'Unknown face selection.');
      }
      // Photos and handle coordinates stay in the browser; only the baked JPEG is uploaded.
      if(data.image!==undefined||data.handles!==undefined)fail(400,'Upload only the baked texture, not the source photo or alignment.');
      const bytes=atlasBytes(data.atlas),name=`${hash(bytes)}.jpeg`;await mkdir(path.join(directory,'assets'),{recursive:true});await writeFile(path.join(directory,'assets',name),bytes);
      const edits={...previous?.edits};if(action==='save')for(const face of data.faces??[data.face])edits[face]={provenance:String(data.provenance||'').slice(0,2000)};
      const draft={house,atlas:`/api/house-textures/assets/${name}`,revision:(state?.sequence||previous?.revision||(await read(`discarded-${id}.json`,null))?.sequence||0)+1,author:user?'Hosting owner':'Community',date:new Date().toISOString(),edits,note:action==='layout'?'Optimized UV layout':`Updated ${(data.faces??[data.face]).join(', ')}`};
      const next={schema:2,id,source:data.source||state.source,draft,rendered:state?.finalized?state.rendered:structuredClone(draft),finalized:state?.finalized||false,...(state?.approvedBy?{approvedBy:state.approvedBy}:{})};
      await commit(next,index);return send(res,200,responseFor(next,'draft'));
    }
    fail(405,'Method not allowed.');
  }
  return async(req,res,url)=>{
    const run=async()=>{try{await handle(req,res,url);}catch(e){const status=e.status||(e.code==='ENOENT'?404:500);if(status===500)console.error(e);if(!res.headersSent)send(res,status,{error:status===500?'Texture storage failed. Previous texture retained.':e.message});}};
    if(['GET','HEAD'].includes(req.method)||url.pathname==='/api/house-textures/prepare')return run();const work=queue.then(run);queue=work.catch(()=>{});return work;
  };
}
