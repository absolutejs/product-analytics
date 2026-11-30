const { chromium } = require('@playwright/test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const assert = require('node:assert/strict');
(async () => {
 const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,args:['--no-sandbox']});
 try {
  const page = await browser.newPage();
  await page.clock.install();
  const requests=[];
  const waiting=[];
  await page.route('http://localhost:32139/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path==='/client.js')return route.fulfill({contentType:'application/javascript',body:readFileSync(join(__dirname,'../dist/client.js'),'utf8')});
   if(path==='/collect'){requests.push(route.request().postDataJSON());waiting.push(route);return;}
   return route.fulfill({contentType:'text/html',body:'<button>Interact</button><script type="module">import{startProductAnalytics}from"/client.js";window.start=()=>window.stop=startProductAnalytics({identity:"test",endpoint:"/collect",getArea:()=>location.pathname.slice(1)});</script>'});
  });
  await page.goto('http://localhost:32139/dashboard');
  await page.waitForFunction(()=>typeof window.start==='function');
  await page.getByRole('button').click();
  await page.evaluate(()=>window.start());
  await page.waitForTimeout(100);
  await page.evaluate(()=>{for(let i=0;i<20;i++){window.dispatchEvent(new Event('focus'));window.dispatchEvent(new Event('absolute:product-navigation'));}});
  await page.waitForTimeout(100);
  assert.equal(requests.length,1,'Slow responses must not cause duplicate in-flight snapshots');
  await waiting.shift().fulfill({status:401,json:{}});
  await page.waitForTimeout(100);
  await page.clock.runFor(30000);
  await page.waitForTimeout(100);
  assert.equal(requests.length,1,'Authorization failure must discard queued telemetry and stop');
  await page.evaluate(()=>window.start());
  await page.waitForTimeout(100);
  await page.evaluate(()=>{history.pushState(null,'','/matches');window.dispatchEvent(new Event('absolute:product-navigation'));history.pushState(null,'','/files');window.dispatchEvent(new Event('absolute:product-navigation'));});
  await page.clock.runFor(1000);
  await page.evaluate(()=>window.dispatchEvent(new Event('absolute:product-navigation')));
  await page.waitForTimeout(100);
  assert.equal(requests.length,2,'Distinct snapshots must wait for the active request');
  for(let i=0;i<5&&waiting.length;i++){
   await waiting.shift().fulfill({json:{accepted:true}});
   await page.waitForTimeout(100);
  }
  const resumed=requests.slice(1);
  assert.deepEqual([...new Set(resumed.map(r=>r.area))],['dashboard','matches','files'],'Every queued page must survive');
  assert(resumed.at(-1).activeMs>=1000,'Keep the latest cumulative snapshot for the current page');
  assert.equal(waiting.length,0,'No acknowledged duplicate remains queued');
  await page.evaluate(()=>window.stop());
  console.log('PASS: one request in flight; slow 401 stops; distinct page snapshots preserved; latest cumulative snapshot retained');
 } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
