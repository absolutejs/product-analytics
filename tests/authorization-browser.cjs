const { chromium } = require('@playwright/test');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const assert = require('node:assert/strict');
(async () => {
  let status = 200;
  let calls = 0;
  const server = createServer((req, res) => {
    if (req.url === '/client.js') {
      res.setHeader('content-type', 'application/javascript');
      return res.end(readFileSync(require('node:path').join(__dirname, '../dist/client.js')));
    }
    if (req.url === '/collect') {
      calls++;
      req.resume();
      res.statusCode = status;
      return res.end(JSON.stringify({ accepted: status === 200 }));
    }
    res.setHeader('content-type', 'text/html');
    res.end('<button>Interact</button><script type="module">import {startProductAnalytics} from "/client.js";window.start=()=>window.stop=startProductAnalytics({identity:"test",endpoint:"/collect",getArea:()=>"dashboard"});</script>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.clock.install();
    await page.goto(`http://127.0.0.1:${server.address().port}/portal/dashboard`);
    await page.waitForFunction(() => typeof window.start === 'function');
    const pulse = async () => {
      await page.getByRole('button').click();
      await page.clock.runFor(15000);
      await page.waitForTimeout(100);
    };
    for (const denied of [401, 403]) {
      status = denied;
      const before = calls;
      await page.evaluate(() => window.start());
      await page.waitForTimeout(100);
      await pulse();
      await pulse();
      await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
      await page.waitForTimeout(100);
      assert.equal(calls, before + 1, `HTTP ${denied} must stop this collector`);
      status = 200;
      await page.evaluate(() => window.start());
      await page.waitForTimeout(100);
      assert.equal(calls, before + 2, 'A fresh authenticated collector can resume');
      await page.evaluate(() => window.stop());
    }
    status = 503;
    const before = calls;
    await page.evaluate(() => window.start());
    await page.waitForTimeout(100);
    status = 200;
    await pulse();
    await pulse();
    assert(calls >= before + 2, 'Temporary failures must recover after the bounded retry delay');
    await page.evaluate(() => window.stop());
    console.log('PASS: 401/403 stop heartbeat and event retries; fresh sign-in resumes; 503 recovers');
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
