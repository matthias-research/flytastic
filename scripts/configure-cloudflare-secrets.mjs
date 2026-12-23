import {randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

// Run once when provisioning, not on each deployment. Values travel only over
// stdin to Wrangler; keys never enter command arguments or build artifacts.
const wrangler=fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js',import.meta.url));
await new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,[wrangler,'secret','bulk'],{windowsHide:true,stdio:['pipe','pipe','pipe']});
  child.stdout.pipe(process.stdout);child.stderr.pipe(process.stderr);child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(Error('Secret configuration failed.')));
  child.stdin.end(JSON.stringify({SESSION_SECRET:randomBytes(48).toString('hex')}));
});
