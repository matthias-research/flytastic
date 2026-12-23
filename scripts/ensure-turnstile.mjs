import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';

const wrangler=fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js',import.meta.url));

// The create and get commands return the private key. Never echo their
// output, pass secrets as arguments or write them to the assets directory.
async function run(args,input){
  const output=await new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[wrangler,...args],{windowsHide:true,stdio:['pipe','pipe','ignore']});
    let data='';
    child.stdout.setEncoding('utf8').on('data',chunk=>data+=chunk);
    child.on('error',reject);
    child.on('close',code=>code===0?resolve(data):reject(Error('Wrangler failed during '+args.slice(0,3).join(' ')+'. Check Cloudflare access.')));
    child.stdin.end(input&&JSON.stringify(input));
  });
  if(!input){
    try{return JSON.parse(output);}catch{throw Error('Unexpected Wrangler response.');}
  }
}

export async function ensureTurnstile(hostname,execute=run){
  const names=new Set((await execute(['secret','list','--format','json'])).map(secret=>secret.name));
  if(!names.has('OWNER_KEY')||!names.has('SESSION_SECRET'))throw Error('Configure OWNER_KEY and SESSION_SECRET first.');
  if(names.has('TURNSTILE_SITE_KEY')&&names.has('TURNSTILE_SECRET'))return;
  if(names.has('TURNSTILE_SITE_KEY')||names.has('TURNSTILE_SECRET'))throw Error('Incomplete Turnstile configuration. Check the existing key pair.');
  const name='Flytastic house edits';
  const widget=(...args)=>execute(['turnstile','widget',...args,'--json']);
  const existing=(await widget('list')).find(w=>w.name===name&&w.domains.includes(hostname));
  const keys=existing?await widget('get',existing.sitekey):await widget('create',name,'--domain',hostname,'--mode','managed');
  if(!keys.sitekey||!keys.secret||keys.mode!=='managed'||!keys.domains.includes(hostname))throw Error('Invalid Turnstile widget configuration.');
  await execute(['secret','bulk'],{TURNSTILE_SITE_KEY:keys.sitekey,TURNSTILE_SECRET:keys.secret});
  console.log('Configured managed verification for '+hostname+'.');
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const config=JSON.parse(await readFile(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
  await ensureTurnstile(new URL(config.vars.PUBLIC_ORIGIN).hostname);
}
