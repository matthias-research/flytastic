import {mkdir,readFile,writeFile,open,stat,readdir,unlink} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const root=fileURLToPath(new URL('../',import.meta.url)),bucket='flytastic-data';
const temporary=path.join(root,'.local/cloudflare-upload');await mkdir(temporary,{recursive:true});
const manifestPath=path.join(temporary,'uploaded.json');
let uploaded={};try{uploaded=JSON.parse(await readFile(manifestPath,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
const wrangler=fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js',import.meta.url));
const jobs=[],catalog=JSON.parse(await readFile(path.join(root,'.cloudflare/catalog.json'),'utf8'));
for(const pack of catalog) {
  const file=path.join(root,'models/original/GEODAT',pack.name),size=(await stat(file)).size;
  for(let offset=0,part=0;offset<size;offset+=pack.chunkSize,part++)jobs.push({key:`original/${pack.name}/${part}`,file,offset,length:Math.min(pack.chunkSize,size-offset)});
}
for(const name of ['elev100.dat','elevtree.dat'])jobs.push({key:'original/'+name,file:path.join(root,'models/original/GEODAT',name)});
for(const name of await readdir(path.join(root,'.local/house-textures/assets')))if(/^[a-f0-9]{64}\.jpeg$/.test(name))jobs.push({key:'textures/assets/'+name,file:path.join(root,'.local/house-textures/assets',name)});
for(const [index,job]of jobs.entries()) {
  let bytes;
  if(job.length!==undefined){const handle=await open(job.file);try{bytes=Buffer.alloc(job.length);const {bytesRead}=await handle.read(bytes,0,bytes.length,job.offset);if(bytesRead!==bytes.length)throw Error('Short archive read');}finally{await handle.close();}}
  else bytes=await readFile(job.file);
  const checksum=createHash('sha256').update(bytes).digest('hex');
  if(uploaded[job.key]===checksum){console.log(`Already uploaded ${index+1}/${jobs.length}: ${job.key}`);continue;}
  const chunkPath=path.join(temporary,'upload.bin');await writeFile(chunkPath,bytes);bytes=undefined;
  await new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[wrangler,'r2','object','put',bucket+'/'+job.key,'--file',chunkPath,'--remote'],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});let output='';
    child.stdout.on('data',chunk=>output+=chunk);child.stderr.on('data',chunk=>output+=chunk);child.on('error',reject);
    child.on('exit',code=>code===0?resolve():reject(Error('R2 upload failed: '+output.slice(-4000))));
  });
  uploaded[job.key]=checksum;await writeFile(manifestPath,JSON.stringify(uploaded,null,2));await unlink(chunkPath);
  console.log(`Uploaded ${index+1}/${jobs.length}: ${job.key}`);
}
console.log('Landscape and texture assets are uploaded. Local originals were retained.');
