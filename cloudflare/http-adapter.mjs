import {Buffer} from 'node:buffer';

// Keep the local and hosted texture workflow identical while adapting Fetch
// requests to the small IncomingMessage/ServerResponse surface the store uses.
export async function callHouseStore(handler,request,authorizedUser) {
  const headers=Object.fromEntries(request.headers);
  const req={method:request.method,headers,authorizedUser,
    async *[Symbol.asyncIterator]() {
      if(!request.body)return;
      const reader=request.body.getReader();
      try{while(true){const {value,done}=await reader.read();if(done)break;yield Buffer.from(value);}}
      finally{reader.releaseLock();}
    },
  };
  const outputHeaders=new Headers();let status=200,responseBody;
  const res={headersSent:false,
    setHeader(name,value){outputHeaders.set(name,value);},
    writeHead(code,values={}){status=code;for(const [name,value]of Object.entries(values))outputHeaders.set(name,String(value));this.headersSent=true;return this;},
    end(value){responseBody=value;return this;},
  };
  await handler(req,res,new URL(request.url));
  return new Response(request.method==='HEAD'?null:responseBody,{status,headers:outputHeaders});
}
