import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const root = new URL('../demo/studio/',import.meta.url);
const headers = await readFile(new URL('_headers',root),'utf8');
const policy = headers.split('\n/robot/\n')[1].split('\n\n')[0];
const server = createServer(async (req,res)=>{
  const path = req.url === '/robot/' ? 'robot/index.html' : req.url === '/robot/lab/' ? 'robot/lab/index.html' : req.url.slice(1);
  if (!/^(robot\/(?:lab\/)?[a-z0-9.-]+|app.webmanifest|favicon\.svg|fonts\/geist.woff2)$/.test(path)) return res.writeHead(404).end();
  try {
    const data = await readFile(new URL(path,root));
    if (path === 'robot/index.html') {
      for (const [,name,value] of policy.matchAll(/^  ([\w-]+): (.*)$/gm)) res.setHeader(name,value);
    }
    const types = {js:'text/javascript',css:'text/css',html:'text/html',webmanifest:'application/manifest+json',png:'image/png',svg:'image/svg+xml',woff2:'font/woff2'};
    res.writeHead(200,{'Content-Type':types[path.split('.').pop()]}).end(data);
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try {
  browser = await chromium.launch({executablePath:process.env.STUDIO_SMOKE_CHROME || undefined,
    args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
  const url = 'http://127.0.0.1:'+server.address().port+'/robot/';
  for (const width of [320,390,1280]) {
    const page = await browser.newPage({viewport:{width,height:844}});
    const errors = [];
    page.on('pageerror',err=>errors.push(err.message));
    page.setDefaultTimeout(10000);
    await page.goto(url);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
    await page.click('#toggle');
    await page.getByText('Live',{exact:true}).waitFor();
    await page.click('video');
    await page.click('#compare');
    await page.click('#heat');
    await page.waitForSelector('#map:visible');
    assert.equal(await page.textContent('#scope'),'Valt område');
    await page.click('#toggle');
    assert.ok(await page.evaluate(()=>!document.querySelector('video').srcObject));
    await page.waitForFunction(async()=>!!(await navigator.serviceWorker.getRegistration())?.active);
    await page.context().setOffline(true);
    await page.reload();
    await page.getByText('Starta kamera',{exact:true}).waitFor();
    assert.deepEqual(errors,[]);
    await page.close();
  }
} finally {
  await browser?.close();
  server.close();
}
