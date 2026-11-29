import {mkdir,readFile,writeFile,rename} from 'node:fs/promises';
import path from 'node:path';
import {randomBytes,scryptSync,timingSafeEqual,createHash} from 'node:crypto';
import {frameCorners,homography,remapFaceEdits,geometrySignature} from '../public/house-geometry.js';
import {sourceKey,buildingUuid} from '../public/house-source.js';
import {validateAtlasLayout} from '../public/house-atlas-layout.js';
import {prepareHouseInWorker} from './house-preparation.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
export {sourceKey};
function validateSource(s) {
  if(!s||!/^https:\/\/3d\.geo\.admin\.ch\/ch\.swisstopo\.swissbuildings3d\.3d\/v1\/\d{8}\/[a-zA-Z0-9/_.-]+$/.test(s.tile?.url)||
    !Array.isArray(s.tile.frame)||s.tile.frame.length!==16||!s.tile.frame.every(Number.isFinite)||
    !Number.isInteger(s.part)||s.part<0||!Number.isInteger(s.feature)||s.feature<0)fail(400,'Invalid revisioned building source.');
  if(s.members!==undefined) {
    if(!Array.isArray(s.members)||!s.members.length||s.members.length>64||s.members.some(m=>!Number.isInteger(m.part)||m.part<0||!Number.isInteger(m.feature)||m.feature<0)||
      new Set(s.members.map(m=>`${m.part}:${m.feature}`)).size!==s.members.length||s.members[0].part!==s.part||s.members[0].feature!==s.feature||typeof s.buildingId!=='string'||buildingUuid(s.buildingId)!==s.buildingId)fail(400,'Invalid building components.');
  }
}
function validateHouse(h) {
  const vector=(p,n)=>Array.isArray(p)&&p.length===n&&p.every(v=>Number.isFinite(v)&&Math.abs(v)<1e8);
  if(![1,2,3].includes(h?.version)||h.size!==1024||!vector(h.origin,3)||!Array.isArray(h.mesh)||!h.mesh.length||h.mesh.length>50000||
    !Array.isArray(h.faces)||!h.faces.length||h.faces.length>800)fail(400,'Invalid house geometry.');
  for(const t of h.mesh)if(!Array.isArray(t.points)||t.points.length!==3||!t.points.every(p=>vector(p,3)))fail(400,'Invalid triangles.');
  const used=new Set();
  h.faces.forEach((f,i)=>{
    const r=f.rect;
    if(f.id!==`f${i}`||!Array.isArray(f.members)||!f.members.length||!Array.isArray(f.points)||f.points.length!==f.members.length||
      !Number.isFinite(f.width)||f.width<=0||!Number.isFinite(f.height)||f.height<=0||!r||![r.x,r.y,r.w,r.h].every(Number.isFinite)||r.x<0||r.y<0||r.w<=0||r.h<=0||r.x+r.w>1024||r.y+r.h>1024)fail(400,'Invalid UV layout.');
    if(!Array.isArray(f.boundary)||f.boundary.some(e=>!Array.isArray(e.points)||e.points.length!==2||!e.points.every(p=>vector(p,2))||!Array.isArray(e.world)||e.world.length!==2||!e.world.every(p=>vector(p,3)))||!vector(f.color,3))fail(400,'Invalid face boundary or color.');
    if(![0,90].includes(r.rotation??0))fail(400,'Invalid atlas rotation.');
    if(h.version<3)for(const other of h.faces.slice(0,i)){const b=other.rect;if(r.x<b.x+b.w&&r.x+r.w>b.x&&r.y<b.y+b.h&&r.y+r.h>b.y)fail(400,'Overlapping UV islands.');}
    if(h.version>=3&&(!Array.isArray(f.atlasTransform)||f.atlasTransform.length!==6||!f.atlasTransform.every(Number.isFinite)))fail(400,'Missing packed UV transform.');
    f.members.forEach((m,j)=>{if(!Number.isInteger(m)||m<0||m>=h.mesh.length||used.has(m)||!Array.isArray(f.points[j])||f.points[j].length!==3||!f.points[j].every(p=>vector(p,2)))fail(400,'Invalid face membership.');used.add(m);});
  });
  if(used.size!==h.mesh.length)fail(400,'Incomplete geometry.');
  if(h.version>=3)try{validateAtlasLayout(h,{gutter:3});}catch(e){fail(400,e.message);}
}
function imageBytes(data,atlas=false) {
  const m=/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(data||'');
  if(!m)fail(400,'Upload a JPEG, PNG, or WebP image.');
  const bytes=Buffer.from(m[2],'base64');if(bytes.length>10*1024*1024||bytes.length<12)fail(400,'Image must be under 10 MiB.');
  const type=m[1],ok=type==='jpeg'?bytes[0]===255&&bytes[1]===216:type==='png'?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP';
  if(!ok)fail(400,'Image signature does not match its type.');
  if(atlas) {
    if(type!=='jpeg')fail(400,'Atlas must be JPEG.');
    let size;
    for(let i=2;i+9<bytes.length;) {
      if(bytes[i]!==255)break;const marker=bytes[i+1];if(marker===0xda||marker===0xd9)break;
      const length=bytes.readUInt16BE(i+2);if(length<2)break;
      if([0xc0,0xc1,0xc2].includes(marker)){size=[bytes.readUInt16BE(i+7),bytes.readUInt16BE(i+5)];break;}i+=length+2;
    }
    if(!size||size[0]!==1024||size[1]!==1024)fail(400,'Atlas must be 1024 × 1024.');
  }
  return {bytes,type};
}

export function createHouseStore(directory) {
  const sessions=new Map(),preparations=new Map();let queue=Promise.resolve();
  const read=async(name,fallback)=>{try{return JSON.parse(await readFile(path.join(directory,name),'utf8'));}catch(e){if(e.code==='ENOENT')return fallback;throw e;}};
  async function atomic(name,value) {
    await mkdir(directory,{recursive:true});const target=path.join(directory,name),temp=`${target}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(temp,JSON.stringify(value));await rename(temp,target);
  }
  async function asset(data,atlas=false) {
    const {bytes,type}=imageBytes(data,atlas),id=hash(bytes),name=`${id}.${type}`;
    await mkdir(path.join(directory,'assets'),{recursive:true});await writeFile(path.join(directory,'assets',name),bytes);
    return `/api/house-textures/assets/${name}`;
  }
  const send=(res,status,value)=>{const body=JSON.stringify(value);res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(body);};
  async function body(req) {
    let length=0;const chunks=[];
    for await(const chunk of req){length+=chunk.length;if(length>26*1024*1024)fail(413,'Save exceeds 26 MiB.');chunks.push(chunk);}
    try{return JSON.parse(Buffer.concat(chunks));}catch{fail(400,'Invalid JSON.');}
  }
  async function handle(req,res,url) {
    const route=url.pathname.slice('/api/house-textures'.length),method=req.method;
    const session=sessions.get(/(?:^|; )house_session=([a-f0-9]+)/.exec(req.headers.cookie||'')?.[1]);
    const user=session&&session.expires>Date.now()?session.user:null;
    if(method!=='GET'&&method!=='HEAD') {
      // Require same-origin JSON writes, including login, to prevent cross-site requests.
      if(req.headers.origin&&req.headers.origin!==`http://${req.headers.host}`)fail(403,'Cross-origin writes are not allowed.');
      if(!req.headers['content-type']?.startsWith('application/json'))fail(415,'Use application/json.');
    }
    if(route==='/session'&&method==='GET')return send(res,200,{user,firstAccountIsOwner:!(await read('users.json',[])).length});
    if((route==='/register'||route==='/login')&&method==='POST') {
      const data=await body(req),name=String(data.name||'').trim();
      if(!/^[\w -]{2,40}$/.test(name)||typeof data.password!=='string'||data.password.length<8||data.password.length>256)fail(400,'Use a 2–40 character name and a password of at least 8 characters.');
      const users=await read('users.json',[]);let account=users.find(u=>u.name.toLowerCase()===name.toLowerCase());
      if(route==='/register') {
        if(account)fail(409,'Name already registered.');
        const salt=randomBytes(16).toString('hex');account={name,role:users.length?'contributor':'owner',salt,password:scryptSync(data.password,salt,32).toString('hex')};
        users.push(account);await atomic('users.json',users);
      }else if(!account||!timingSafeEqual(Buffer.from(account.password,'hex'),scryptSync(data.password,account.salt,32)))fail(401,'Incorrect name or password.');
      const token=randomBytes(32).toString('hex'),safe={name:account.name,role:account.role};sessions.set(token,{user:safe,expires:Date.now()+86400000});
      res.setHeader('Set-Cookie',`house_session=${token}; HttpOnly; SameSite=Strict; Path=/api/house-textures; Max-Age=86400`);return send(res,200,{user:safe});
    }
    if(route==='/logout'&&method==='POST'){sessions.delete(/house_session=([a-f0-9]+)/.exec(req.headers.cookie||'')?.[1]);res.setHeader('Set-Cookie','house_session=; HttpOnly; SameSite=Strict; Path=/api/house-textures; Max-Age=0');return send(res,200,{});}
    const preparing=/^\/preparation\/([a-f0-9]{64})$/.exec(route);
    if(preparing&&method==='GET'){const job=preparations.get(preparing[1]);return send(res,200,{preparing:Boolean(job),stage:job?.stage||''});}
    const assetMatch=/^\/assets\/([a-f0-9]{64})\.(jpeg|png|webp)$/.exec(route);
    if(assetMatch&&['GET','HEAD'].includes(method)) {
      const bytes=await readFile(path.join(directory,'assets',`${assetMatch[1]}.${assetMatch[2]}`));
      res.writeHead(200,{'Content-Type':`image/${assetMatch[2]}`,'Cache-Control':'private, max-age=31536000, immutable','X-Content-Type-Options':'nosniff'});res.end(method==='HEAD'?undefined:bytes);return;
    }
    const index=await read('index.json',{});
    if(route==='/prepare'&&method==='POST') {
      const data=await body(req);validateSource(data.source);const id=hash(sourceKey(data.source)),entry=index[id];
      let previous;
      if(entry){previous=await read(`${id}-${entry.latest}.json`,null);if(!data.upgrade)return send(res,200,{id,house:previous.house,cached:true});}
      if(data.upgrade&&(!user||!entry||data.baseRevision!==entry.latest))fail(user?409:401,'Sign in and reload the latest revision before optimizing its layout.');
      const cacheName=data.upgrade?`optimized-${id}-${entry.latest}.json`:`prepared-${id}.json`,cached=await read(cacheName,null);
      if(cached)return send(res,200,{id,house:cached.house,cached:true});
      const existing=preparations.get(id);
      if(existing){if(existing.cacheName!==cacheName)fail(409,'Another layout is being prepared. Retry after it finishes.');return send(res,200,{id,house:await existing.promise,cached:true});}
      if(preparations.size>=2)fail(429,'Two houses are already being prepared. Please retry shortly.');
      const triangles=previous?previous.house.mesh.map(t=>({...t,points:t.points.map(p=>p.map((v,i)=>v+previous.house.origin[i]))})):data.triangles;
      if(!Array.isArray(triangles)||!triangles.length||triangles.length>50000||triangles.some(t=>!Array.isArray(t.points)||t.points.length!==3||t.points.some(p=>!Array.isArray(p)||p.length!==3||p.some(v=>!Number.isFinite(v)||Math.abs(v)>1e8))||!Array.isArray(t.color)||t.color.length!==3||t.color.some(v=>!Number.isFinite(v)||v<0||v>1)))fail(400,'Invalid source triangles.');
      const job={cacheName,stage:'Preparing the building'};
      job.promise=(async()=>{
        const house=await prepareHouseInWorker(triangles,{progress:stage=>job.stage=stage});validateHouse(house);
        if(previous&&geometrySignature(previous.house)!==geometrySignature(house))fail(409,'Source geometry changed; the existing layout was retained.');
        await atomic(cacheName,{source:data.source,house});return house;
      })();
      preparations.set(id,job);
      try{return send(res,200,{id,house:await job.promise,cached:false});}finally{preparations.delete(id);}
    }
    if(route===''&&method==='GET')return send(res,200,Object.values(index).filter(x=>x.published).map(({id,source,published})=>({id,source,revision:published})));
    const match=/^\/([a-f0-9]{64})(?:\/(save|publish|history|layout))?$/.exec(route);
    if(!match)fail(404,'Unknown texture endpoint.');
    const [,id,action]=match,entry=index[id];
    if(!action&&method==='GET') {
      const revision=url.searchParams.get('revision')||(user?entry?.latest:entry?.published);
      if(!entry||!revision)return send(res,200,null);
      if(!/^\d+$/.test(String(revision)))fail(400,'Invalid revision.');
      const record=await read(`${id}-${revision}.json`,null);
      if(!record)fail(404,'Revision not found.');
      if(+revision!==entry.published&&!user)fail(401,'Sign in to view drafts.');
      return send(res,200,{...record,published:entry.published||0,latest:entry.latest});
    }
    if(!user)fail(401,'Sign in to edit textures.');
    if(action==='history'&&method==='GET') {
      const history=[];for(let r=entry?.latest||0;r>=1;r--){const record=await read(`${id}-${r}.json`,null);if(record)history.push({revision:r,author:record.author,date:record.date,note:record.note});}
      return send(res,200,{published:entry?.published||0,revisions:history});
    }
    if(action==='publish'&&method==='POST') {
      if(user.role!=='owner')fail(403,'Only the owner can publish or roll back.');
      const data=await body(req);
      if(!entry||data.baseRevision!==entry.latest)fail(409,'Building changed. Reload before publishing.');
      if(!Number.isInteger(data.revision)||data.revision<1||data.revision>entry.latest)fail(400,'Invalid revision.');
      const record=await read(`${id}-${data.revision}.json`,null);if(!record)fail(404,'Revision not found.');
      entry.published=data.revision;await atomic('index.json',index);return send(res,200,{published:entry.published});
    }
    if(action==='layout'&&method==='POST') {
      const data=await body(req);validateHouse(data.house);
      if(!entry||data.baseRevision!==entry.latest)fail(409,'Building changed. Reload before upgrading its UVs.');
      const previous=await read(`${id}-${entry.latest}.json`,null);
      const prepared=await read(`optimized-${id}-${entry.latest}.json`,null);
      if(data.house.version!==3||!prepared||JSON.stringify(prepared.house)!==JSON.stringify(data.house))fail(409,'Prepare the optimized layout before applying it.');
      const fingerprint=hash(JSON.stringify({origin:data.house.origin,mesh:data.house.mesh}));
      if(geometrySignature(previous.house)!==geometrySignature(data.house))fail(409,'Only duplicate geometry and the UV layout may change.');
      let edits;try{edits=remapFaceEdits(previous.house,data.house,previous.edits);}catch(e){fail(400,e.message);}
      const atlas=await asset(data.atlas,true),revision=entry.latest+1;
      const record={...previous,house:data.house,fingerprint,edits,atlas,revision,author:user.name,date:new Date().toISOString(),note:'Optimized texture layout and removed duplicate triangles'};
      await atomic(`${id}-${revision}.json`,record);entry.latest=revision;await atomic('index.json',index);
      return send(res,200,{...record,latest:revision,published:entry.published||0});
    }
    if(action==='save'&&method==='POST') {
      const data=await body(req);validateSource(data.source);validateHouse(data.house);
      if(hash(sourceKey(data.source))!==id)fail(400,'Building ID does not match source.');
      if(data.baseRevision!==(entry?.latest||0))fail(409,'Another edit was saved. Reload before saving.');
      const fingerprint=hash(JSON.stringify({origin:data.house.origin,mesh:data.house.mesh}));
      const previous=entry?await read(`${id}-${entry.latest}.json`,null):null;
      if(!previous){const prepared=await read(`prepared-${id}.json`,null);if((prepared&&JSON.stringify(prepared.house)!==JSON.stringify(data.house))||(data.house.version>=3&&!prepared))fail(409,'Use the building’s prepared texture layout. Reload before saving.');}
      if(previous&&(previous.fingerprint!==fingerprint||JSON.stringify(previous.house)!==JSON.stringify(data.house)))fail(409,'Geometry or UV layout changed. Existing edits cannot be reused.');
      const face=data.house.faces.find(f=>f.id===data.face);if(!face)fail(400,'Unknown face.');
      if(!Array.isArray(data.handles)||data.handles.length!==4||!data.handles.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)))fail(400,'Invalid alignment.');
      try{homography(frameCorners(face),data.handles);}catch(e){fail(400,e.message);}
      const image=await asset(data.image),atlas=await asset(data.atlas,true),revision=(entry?.latest||0)+1;
      const edits={...previous?.edits,[data.face]:{image,handles:data.handles,author:user.name,provenance:String(data.provenance||'').slice(0,2000)}};
      const record={id,source:data.source,house:data.house,fingerprint,edits,atlas,revision,author:user.name,date:new Date().toISOString(),note:String(data.note||`Updated ${data.face}`).slice(0,300)};
      await atomic(`${id}-${revision}.json`,record);index[id]={id,source:data.source,latest:revision,published:entry?.published||0};await atomic('index.json',index);
      return send(res,200,{...record,latest:revision,published:index[id].published});
    }
    fail(405,'Method not allowed.');
  }
  return async(req,res,url)=>{
    // Serialize all requests that change records: stale-save checks and commits are atomic.
    const run=async()=>{try{await handle(req,res,url);}catch(e){const status=e.status||(e.code==='ENOENT'?404:500);if(status===500)console.error(e);if(!res.headersSent)send(res,status,{error:status===500?'Texture storage failed. Previous revision retained.':e.message});}};
    if(['GET','HEAD'].includes(req.method)||url.pathname==='/api/house-textures/prepare')return run();
    const work=queue.then(run);queue=work.catch(()=>{});return work;
  };
}
