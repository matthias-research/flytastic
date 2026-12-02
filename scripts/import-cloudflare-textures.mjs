import {readFile} from 'node:fs/promises';

const origin='https://flytastic.matthi3010.workers.dev';
const directory=new URL('../.local/house-textures/',import.meta.url);
const key=(await readFile(new URL('owner-key',directory),'utf8')).trim();
const login=await fetch(origin+'/api/house-textures/owner/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({key})});
if(!login.ok)throw Error('Owner sign-in failed: '+login.status);
const cookie=login.headers.get('set-cookie')?.split(';')[0];if(!cookie)throw Error('Owner session was not issued.');
const index=JSON.parse(await readFile(new URL('index.json',directory),'utf8'));
const states=await Promise.all(Object.keys(index).map(async id=>JSON.parse(await readFile(new URL(id+'.json',directory),'utf8'))));
const response=await fetch(origin+'/api/house-textures/owner/import',{method:'POST',headers:{'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify({states})});
const result=await response.json();
if(!response.ok)throw Error(result.error||'Import failed.');
console.log('Imported '+result.imported+' saved houses, including their current draft and approval fallback.');
