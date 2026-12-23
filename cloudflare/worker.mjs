import {DurableObject} from 'cloudflare:workers';
import {createHash} from 'node:crypto';
import {createHouseStoreCore} from '../lib/house-store-core.mjs';
import {createCloudStorage} from './storage.mjs';
import {callHouseStore} from './http-adapter.mjs';
import {issueToken,readToken,cookie,guestCookie} from './identity.mjs';
import {ORIGINAL_MODEL,SWISSTOPO_MODEL} from '../public/models.js';
import catalog from '../.cloudflare/catalog.json';

const json=(data,status=200,headers={})=>Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}});

export class TextureStore extends DurableObject {
  constructor(ctx,env) {
    super(ctx,env);this.ctx=ctx;this.env=env;
    this.handler=createHouseStoreCore('/textures',{
      storage:createCloudStorage(ctx.storage),
      publicOrigin:env.PUBLIC_ORIGIN,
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
    const url=new URL(request.url),route=url.pathname.slice('/api/house-appearance'.length);
    const secret=this.env.SESSION_SECRET;
    if(!secret)return json({error:'House editor is not configured.'},503);
    const guest=readToken(request,guestCookie,'guest',secret);
    if(!['GET','HEAD'].includes(request.method)) {
      if(request.headers.get('origin')&&request.headers.get('origin')!==url.origin)return json({error:'Cross-origin writes are not allowed.'},403);
      if(!request.headers.get('content-type')?.startsWith('application/json'))return json({error:'Use application/json.'},415);
      const ip=createHash('sha256').update(request.headers.get('x-flytastic-ip')||'unknown').digest('hex');
      if(!guest)return json({error:'Reload the editor to renew your contribution session.'},401);
      if(!await this.rate('write:'+ip,60,3600)||!await this.rate('write:'+guest.id,60,3600))return json({error:'Contribution limit reached. Please try again later.'},429);
      if(Number(request.headers.get('content-length')||0)>64*1024)return json({error:'Save exceeds 64 KiB.'},413);
    }
    const response=await callHouseStore(this.handler,request);
    if(route==='/session'&&request.method==='GET'&&!guest)response.headers.append('Set-Cookie',cookie(guestCookie,issueToken('guest',secret,2592000),2592000));
    return response;
  }
}

export default {
  async fetch(request,env,ctx) {
    const url=new URL(request.url),pathname=url.pathname;
    try {
      if(pathname==='/api/house-textures'||pathname.startsWith('/api/house-textures/'))return json({error:'Photo and texture editing has been retired.'},410);
      if(pathname==='/api/house-appearance'||pathname.startsWith('/api/house-appearance/')) {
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
