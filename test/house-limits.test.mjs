import test from 'node:test';
import {ensureTurnstile} from '../scripts/ensure-turnstile.mjs';
import assert from 'node:assert/strict';
import {createHouseLimits} from '../lib/house-limits.mjs';
import {verifyTurnstile} from '../cloudflare/turnstile.mjs';

test('only successful edits count in rolling session and IP windows',async()=>{
  let clock=0;
  const check=createHouseLimits(undefined,()=>clock);
  const edit=async(ip='a',guest='one')=>(await check('edit',ip,guest))();
  for(let i=0;i<15;i++)await check('edit','a','one');
  for(let i=0;i<10;i++){await edit();clock+=1000;}
  await assert.rejects(edit('b','one'),{status:429,retry:50});
  await assert.rejects(edit('a','two'),{status:429,retry:50});
  await edit('b','two');
  clock=59999;await assert.rejects(edit(),{status:429,retry:1});
  clock++;await edit();
  await assert.rejects(edit(),{status:429,retry:1});
  for(let i=0;i<100;i++){clock+=6001;await edit();}
});

test('login failures are limited independently of edits',async()=>{
  let clock=0;
  const check=createHouseLimits(undefined,()=>clock);
  for(let i=0;i<10;i++)await (await check('login','a'))();
  await assert.rejects(check('login','a'),{status:429,retry:900});
  await check('edit','a','one');
  clock=900000;await check('login','a');
});

test('Turnstile requires a valid response for the deployment hostname and house save action',async t=>{
  const env={PUBLIC_ORIGIN:'https://example.org',TURNSTILE_SECRET:'test',TURNSTILE_SITE_KEY:'site'};
  const success={success:true,hostname:'example.org',action:'house_save'};
  let result=success;
  const endpoint=t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'https://challenges.cloudflare.com/turnstile/v0/siteverify');
    assert.deepEqual(JSON.parse(options.body),{response:'token',secret:'test',remoteip:'192.0.2.4'});
    return result?Response.json(result):new Response(null,{status:503});
  });
  const verify=()=>verifyTurnstile(env,'token','192.0.2.4');
  await assert.rejects(verifyTurnstile({},'token'),{status:503});
  assert.equal(await verifyTurnstile(env,''),false);
  assert.equal(await verifyTurnstile(env,'x'.repeat(2049)),false);
  assert.equal(endpoint.mock.callCount(),0);
  assert.equal(await verify(),true);
  for(const failure of [{success:false},{hostname:'other.example.org'},{action:'other'}]){
    result={...success,...failure};assert.equal(await verify(),false);
  }
  result=null;await assert.rejects(verify(),{status:503});
});

test('deployment prepares only missing widget keys and reuses them on subsequent deployments',async()=>{
  const names=['OWNER_KEY','SESSION_SECRET'];
  const widget={name:'Flytastic house edits',domains:['example.org'],mode:'managed',sitekey:'test',secret:'private'};
  let created=0,configured=0;
  async function execute(args,input){
    assert.ok(!args.includes(widget.secret));
    if(args[0]==='secret'&&args[1]==='list')return names.map(name=>({name}));
    if(args[0]==='turnstile'){
      if(args[2]==='list')return created?[widget]:[];
      if(args[2]==='create')created++;
      return widget;
    }
    assert.deepEqual(args,['secret','bulk']);
    assert.deepEqual(input,{TURNSTILE_SITE_KEY:'test',TURNSTILE_SECRET:'private'});
    names.push(...Object.keys(input));configured++;
  }
  await ensureTurnstile('example.org',execute);
  await ensureTurnstile('example.org',execute);
  assert.equal(created,1);assert.equal(configured,1);
  names.pop();
  await assert.rejects(ensureTurnstile('example.org',execute),/Incomplete/);
  names.pop();
  await ensureTurnstile('example.org',execute);
  assert.equal(created,1);assert.equal(configured,2);
});
