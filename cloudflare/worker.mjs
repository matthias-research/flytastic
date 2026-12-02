import {DurableObject} from 'cloudflare:workers';
import {createHash} from 'node:crypto';
import {createHouseStoreCore} from '../lib/house-store-core.mjs';
import {createCloudStorage} from './storage.mjs';
import {callHouseStore} from './http-adapter.mjs';
import {equalSecret,issueToken,readToken,cookie,ownerCookie,guestCookie} from './identity.mjs';
import {ORIGINAL_MODEL,SWISSTOPO_MODEL} from '../public/models.js';
import catalog from '../.cloudflare/catalog.json';

const json=(data,status=200,headers={})=>Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}});
const owner={name:'Hosting owner',role:'owner'};

export class TextureStore extends DurableObject {
  constructor(ctx,env) {
    super(ctx,env);this.ctx=ctx;this.env=env;
    this.handler=createHouseStoreCore('/textures',{
      storage:createCloudStorage(ctx.storage,env.DATA),ownerKey:env.OWNER_KEY,
      publicOrigin:env.PUBLIC_ORIGIN,clientPreparation:true,
    });
  }
  async rate(key,maximum,seconds) {
    const now=Date.now(),record=await this.ctx.storage.get('rate:'+key);
    const next=record&&record.until>now?{...record,count:record.count+1}:{count:1,until:now+seconds*1000};
    if(next.count>maximum)return false;
    await this.ctx.storage.put('rate:'+key,next);
    if(!await this.ctx.storage.getAlarm())await this.ctx.storage.setAlarm(now+3600000);
    return true;
  }
  async alarm() {
    const rates=await this.ctx.storage.list({prefix:'rate:'});let remaining=false;
    for(const [key,value]of rates){if(value.until<=Date.now())await this.ctx.storage.delete(key);else remaining=true;}
    if(remaining)await this.ctx.storage.setAlarm(Date.now()+3600000);
  }
  async fetch(request) {
    const url=new URL(request.url),route=url.pathname.slice('/api/house-textures'.length);
    const secret=this.env.SESSION_SECRET;
    if(!secret||!this.env.OWNER_KEY)return json({error:'Texture service is not configured.'},503);
    const ownerSession=readToken(request,ownerCookie,'owner',secret),user=ownerSession?owner:null;
    let guest=readToken(request,guestCookie,'guest',secret);
    if(!['GET','HEAD'].includes(request.method)) {
      if(request.headers.get('origin')&&request.headers.get('origin')!==url.origin)return json({error:'Cross-origin writes are not allowed.'},403);
      if(!request.headers.get('content-type')?.startsWith('application/json'))return json({error:'Use application/json.'},415);
      const ip=createHash('sha256').update(request.headers.get('x-flytastic-ip')||'unknown').digest('hex');
      if(route==='/owner/login') {
        if(!await this.rate('login:'+ip,10,900))return json({error:'Too many sign-in attempts. Try again in 15 minutes.'},429);
        if(Number(request.headers.get('content-length')||0)>2048)return json({error:'Sign-in request too large.'},413);
        const raw=await limitedText(request,2048);if(raw instanceof Response)return raw;
        let data;try{data=JSON.parse(raw);}catch{return json({error:'Invalid JSON.'},400);}
        if(!equalSecret(data.key,this.env.OWNER_KEY))return json({error:'Incorrect owner key.'},401);
        return json({user:owner},200,{'Set-Cookie':cookie(ownerCookie,issueToken('owner',secret))});
      }
      if(route==='/logout')return json({},200,{'Set-Cookie':cookie(ownerCookie,'',0)});
      if(route==='/owner/import') {
        if(!user)return json({error:'Owner access is required.'},403);
        if(await this.ctx.storage.get('imported')||Object.keys(JSON.parse(await this.ctx.storage.get('file:index.json')||'{}')).length)return json({error:'Import is only allowed into an empty texture store.'},409);
        const raw=await limitedText(request,2*1024*1024);if(raw instanceof Response)return raw;
        let states;try{({states}=JSON.parse(raw));}catch{return json({error:'Invalid JSON.'},400);}
        if(!Array.isArray(states)||states.length>100||states.some(state=>state.schema!==2||!/^[a-f0-9]{64}$/.test(state.id)||!state.source||!state.draft?.house?.compact||!state.rendered?.house?.compact||
          ['draft','rendered'].some(slot=>!/^\/api\/house-textures\/assets\/[a-f0-9]{64}\.jpeg$/.test(state[slot].atlas))))return json({error:'Invalid texture import.'},400);
        for(const state of states)for(const slot of ['draft','rendered'])if(!await this.env.DATA.head('textures/assets/'+state[slot].atlas.split('/').pop()))return json({error:'Upload all texture assets before importing records.'},409);
        await this.ctx.storage.transaction(async tx=>{
          const index={};
          for(const state of states) {
            await tx.put('file:'+state.id+'.json',JSON.stringify(state));
            for(const slot of ['draft','rendered'])await tx.put('asset:'+state[slot].atlas.split('/').pop(),true);
            index[state.id]={id:state.id,source:state.source,latest:state.sequence||state.draft.revision,published:state.rendered.revision,finalized:state.finalized,
              pendingReview:!state.finalized||state.draft.revision!==state.rendered.revision,author:state.draft.author,date:state.draft.date};
          }
          await tx.put('file:index.json',JSON.stringify(index));await tx.put('imported',true);
        });
        return json({imported:states.length});
      }
      if(!guest&&!user)return json({error:'Reload the editor to renew your contribution session.'},401);
      const preparing=route==='/prepare',limit=preparing?30:60,window=preparing?600:3600;
      if(!await this.rate((preparing?'prepare:':'write:')+ip,limit,window)||!await this.rate((preparing?'prepare:':'write:')+(guest?.id||ownerSession.id),limit,window))return json({error:'Contribution limit reached. Please try again later.'},429);
      if(Number(request.headers.get('content-length')||0)>30*1024*1024)return json({error:'Save exceeds 30 MiB.'},413);
    }
    const response=await callHouseStore(this.handler,request,user);
    if(route==='/session'&&request.method==='GET'&&!guest)response.headers.append('Set-Cookie',cookie(guestCookie,issueToken('guest',secret,2592000),2592000));
    return response;
  }
}

async function limitedText(request,limit) {
  const reader=request.body?.getReader();if(!reader)return '';
  const chunks=[];let length=0;
  try {while(true){const {value,done}=await reader.read();if(done)break;length+=value.length;if(length>limit){await reader.cancel();return json({error:'Request too large.'},413);}chunks.push(value);}}
  finally{reader.releaseLock();}
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export default {
  async fetch(request,env,ctx) {
    const url=new URL(request.url),pathname=url.pathname;
    try {
      if(pathname==='/api/house-textures'||pathname.startsWith('/api/house-textures/')) {
        const asset=/^\/api\/house-textures\/assets\/([a-f0-9]{64}\.jpeg)$/.exec(pathname);
        if(asset&&['GET','HEAD'].includes(request.method))return objectResponse(env.DATA,'textures/assets/'+asset[1],request,'image/jpeg','public, max-age=31536000, immutable');
        const headers=new Headers(request.headers);headers.set('x-flytastic-ip',request.headers.get('CF-Connecting-IP')||'unknown');
        return env.TEXTURES.getByName('main').fetch(new Request(request,{headers}));
      }
      if(pathname.startsWith('/api/')) {
        if(!['GET','HEAD'].includes(request.method))return new Response('Method not allowed',{status:405});
        if(pathname==='/api/models')return json([{...ORIGINAL_MODEL,available:env.ORIGINAL_ENABLED==='true'},{...SWISSTOPO_MODEL,available:true}]);
        if(pathname==='/api/catalog')return json(env.ORIGINAL_ENABLED==='true'?catalog.map(({ranges,...pack})=>pack):[]);
        if(env.ORIGINAL_ENABLED==='true') {
          if(pathname==='/api/elevation'||pathname==='/api/tree')return objectResponse(env.DATA,'original/'+(pathname==='/api/elevation'?'elev100.dat':'elevtree.dat'),request,'application/octet-stream','public, max-age=86400');
          const tile=/^\/api\/tile\/([C-I])\/(\d+)\/(\d+)$/.exec(pathname);
          if(tile) {
            const pack=catalog.find(p=>p.id===tile[1]),x=Number(tile[2]),y=Number(tile[3]);
            if(!pack||x<pack.minX||x>pack.maxX||y<pack.minY||y>pack.maxY)return new Response('Not found',{status:404});
            const [offset,length]=pack.ranges[(x-pack.minX)+(y-pack.minY)*(pack.maxX-pack.minX+1)];
            if(!length)return new Response('Not found',{status:404});
            const bytes=await archiveRange(env.DATA,pack,offset,length);
            if(!bytes)return new Response('Not found',{status:404});
            for(let i=0;i<bytes.length;i++)bytes[i]^=0x59;
            return new Response(request.method==='HEAD'?null:bytes,{headers:{'Content-Type':'image/jpeg','Cache-Control':'public, max-age=86400','X-Content-Type-Options':'nosniff'}});
          }
        }
        return new Response('Not found',{status:404});
      }
      return env.ASSETS.fetch(pathname==='/'?new Request(new URL('/index.html',request.url),request):request);
    }catch(error){console.error('Request failed',error.message);return json({error:'The service is temporarily unavailable. Please try again.'},503);}
  },
};

async function archiveRange(bucket,pack,offset,length) {
  const first=Math.floor(offset/pack.chunkSize),last=Math.floor((offset+length-1)/pack.chunkSize),pieces=[];
  for(let part=first;part<=last;part++) {
    const start=part===first?offset%pack.chunkSize:0,end=Math.min(pack.chunkSize,offset+length-part*pack.chunkSize);
    const object=await bucket.get(`original/${pack.name}/${part}`,{range:{offset:start,length:end-start}});
    if(!object)return null;pieces.push(new Uint8Array(await object.arrayBuffer()));
  }
  const bytes=new Uint8Array(length);let at=0;for(const piece of pieces){bytes.set(piece,at);at+=piece.length;}return bytes;
}

async function objectResponse(bucket,key,request,type,cache) {
  const object=await bucket.get(key);if(!object)return new Response('Not found',{status:404});
  return new Response(request.method==='HEAD'?null:object.body,{headers:{'Content-Type':type,'Content-Length':String(object.size),'Cache-Control':cache,'ETag':object.httpEtag,'X-Content-Type-Options':'nosniff'}});
}
