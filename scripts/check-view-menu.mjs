import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {chromium} from 'playwright';

// Exercise menu wiring without terrain downloads or external services.
const server=createServer(async(req,res)=>{
  try{
    const path=new URL(req.url,'http://localhost').pathname;
    const file=path==='/'?'index.html':path.slice(1);
    if(!['index.html','style.css','osm.js'].includes(file)){res.writeHead(204);res.end();return;}
    const body=await readFile(new URL('../public/'+file,import.meta.url));
    res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html');res.end(body);
  }catch{res.writeHead(404);res.end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try{
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/?osm=primary`);
  await page.evaluate(async()=>{
    document.querySelector('#view-options').hidden=false;
    document.querySelector('#swisstopo-settings').hidden=false;
    const {configureOsmControls}=await import('/osm.js');
    configureOsmControls({setOsm(...args){window.selection=args;}},()=>{});
  });
  assert.deepEqual(await page.locator('.view-layers > label').allTextContents(),[
    ' Verkehrswege',' Ortschaften',' Berge',' Häuser und Bäume',' Hausnummern',' Wanderwege',' Velowege']);
  assert.ok(await page.locator('#transport-routes').evaluate(el=>el.indeterminate));
  assert.equal(await page.locator('#debug-panel').getAttribute('open'),null);
  assert.equal(await page.locator('#about-panel').getAttribute('open'),null);
  assert.equal(await page.locator('#osm-visit').count(),0);
  await page.check('#transport-routes');
  assert.deepEqual(await page.evaluate(()=>window.selection[0]),['motorway','primary','secondary','local','rail','tunnels']);
  assert.equal(await page.isChecked('#osm-trails'),false);
  await page.check('#osm-trails');await page.uncheck('#transport-routes');
  assert.deepEqual(await page.evaluate(()=>window.selection[0]),['trails']);
  await page.locator('#debug-panel > summary').click();
  await page.locator('#osm-panel > summary').click();
  await page.check('#osm-rail');
  assert.ok(await page.locator('#transport-routes').evaluate(el=>el.indeterminate));
  assert.ok(new URL(page.url()).searchParams.get('osm').includes('rail'));
  await page.locator('#debug-panel > summary').click();
  for(const viewport of [{width:1200,height:800},{width:390,height:844}]){
    await page.setViewportSize(viewport);
    assert.ok(await page.locator('#view-options').evaluate(el=>el.scrollWidth<=el.clientWidth));
    assert.ok(await page.locator('#osm-trails').isVisible());
  }
  assert.ok(await page.locator('#cycle-routes').isEnabled());
  await page.check('#cycle-routes');await page.check('#ski-pistes');
  assert.ok((await page.evaluate(()=>window.selection[0])).includes('cycle'));
  assert.ok((await page.evaluate(()=>window.selection[0])).includes('pistes'));
  await page.check('#transport-routes');await page.uncheck('#transport-routes');
  assert.ok(await page.isChecked('#cycle-routes'));assert.ok(await page.isChecked('#ski-pistes'));
  console.log('Menu grouping, independent trails, Debug synchronization, URL state and mobile layout passed.');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
