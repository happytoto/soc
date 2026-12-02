import assert from 'node:assert/strict';
import { createServer } from 'node:https';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
const appRoot = process.cwd();
const publicRoot = resolve(appRoot, 'public');
const knownApis = new Set(['account', 'auth', 'billing','intake','intake-cleanup']);
const pendingErrors = [];
const rows = new Map();
let now = Date.now();
const {createIntakeHandler} = await import('file://' + resolve(appRoot, 'api/intake.js'));
const {createCleanupHandler} = await import('file://' + resolve(appRoot, 'api/intake-cleanup.js'));
const {cleanIntake} = await import('file://' + resolve(appRoot, 'lib/intake-retention.js'));
const {problem} = await import('file://' + resolve(appRoot, 'lib/platform.js'));
const fixture = {
  async getJSON(path){return rows.get(path)?.data || null;},
  async putJSON(path,data){
    if(rows.has(path)) throw problem(409,'record_exists');
    rows.set(path,{data,uploadedAt:new Date(now)});
  },
  async listJSON(prefix){return {items:[...rows].filter(([p])=>p.startsWith(prefix)).map(([pathname,r])=>({pathname,uploadedAt:r.uploadedAt})),hasMore:false};},
  async getSession(req){return req.headers['x-test-role']==='owner'? {isIntakeOwner:true}: null;}
};
const gc = {
  async list({prefix,mode}){
    const items = [...rows.keys()].filter(p=>p.startsWith(prefix));
    return mode==='folded' ? {folders:[...new Set(items.map(p=>prefix+p.slice(prefix.length).split('/')[0]+'/'))],hasMore:false}
      : {blobs:items.map(pathname=>({pathname,uploadedAt:rows.get(pathname).uploadedAt})),hasMore:false};
  },
  async del(paths){paths.forEach(p=>rows.delete(p));}
};
const intake = createIntakeHandler(fixture,()=>now);
const cleanup = createCleanupHandler(()=>cleanIntake(gc,now),()=> 'test-cleanup-token');
const receipts = new Set();

const tlsOptions={key:await readFile(process.env.QA_KEY),cert:await readFile(process.env.QA_CERT)};
const server = createServer(tlsOptions,async (req, res) => {
  try {
    const {pathname,searchParams} = new URL(req.url, 'http://127.0.0.1');
    if (pathname.startsWith('/api/')) {
      const route = pathname.slice('/api/'.length);
      if (!knownApis.has(route)) {res.writeHead(404).end(); return;}
      const handler = route==='intake' ? intake : route==='intake-cleanup' ? cleanup : (await import('file://' + resolve(appRoot, 'api', route + '.js'))).default;
      req.query = Object.fromEntries(searchParams);
      res.status = function(status) { this.statusCode = status; return this; };
      res.json = function(value) { this.setHeader('Content-Type','application/json'); this.end(JSON.stringify(value)); };
      if (['POST','PUT','PATCH'].includes(req.method)) { const chunks = []; for await (const chunk of req) chunks.push(chunk); req.body = Buffer.concat(chunks).toString('utf8'); }
      await handler(req, res);
      return;
    }
    const file = resolve(publicRoot, '.' + (pathname.endsWith('/') ? pathname+'index.html' : pathname));
    if (!file.startsWith(publicRoot + sep)) {res.writeHead(404).end(); return;}
    const mime={html:'text/html; charset=utf-8',css:'text/css',js:'text/javascript',woff2:'font/woff2',png:'image/png',svg:'image/svg+xml',webp:'image/webp'};
    res.setHeader('Content-Type', mime[file.split('.').pop()] || 'application/octet-stream');
    try {res.end(await readFile(file));} catch {res.writeHead(404).end();}
  } catch (err) {pendingErrors.push(err.message); res.writeHead(500).end();}
});
server.listen(0,'127.0.0.1');
await once(server, 'listening');
const origin = 'https://127.0.0.1:' + server.address().port;
process.env.ROCKET_ORIGIN = origin;
const check = async (path, expected, opts={}) => {
  const resp = await fetch(origin+path,{redirect:'manual',...opts});
  assert.equal(resp.status,expected,opts.method+' '+path);
  console.log((opts.method||'GET')+' '+path+' -> '+resp.status);
  return resp;
};
try {
  const html = await (await check('/',200)).text();
  assert.match(html, /로켓보안/); assert.match(html, /Google/);
  for(const match of html.matchAll(/(?:href|src)="(\/(?!\/)[^"]+)"/g)) {
    const path = match[1];
    if(!path.startsWith('/api/') && !path.includes('?')) await check(path,200);
  }
  const anonResponse = await check('/api/account',200);
  assert.match(anonResponse.headers.get('cache-control'),/no-store/);
  const anon = await anonResponse.json();
  assert.equal(anon.authenticated,false);
  assert.equal(anon.googleReady,false);
  assert.equal(anon.billingReady,false);
  await check('/api/account',405,{method:'POST'});
  await check('/api/billing?action=history',401);
  await check('/api/billing?action=order',403,{method:'POST',headers:{origin:'https://different.example.test'}});
  await check('/api/billing?action=order',401,{method:'POST',headers:{origin:process.env.ROCKET_ORIGIN}});
  await check('/api/auth?action=logout',405);
  await check('/api/auth?action=logout',403,{method:'POST',headers:{origin:'https://different.example.test'}});
  process.env.BLOB_READ_WRITE_TOKEN = 'only-used-by-the-in-memory-fixture';
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || '/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
  try {
    for(const [width,height] of [[1366,768],[390,844]]) {
      const page = await browser.newPage({ignoreHTTPSErrors:true,viewport:{width,height},deviceScaleFactor:1});
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.route('**/*',route=>new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      await page.goto(origin);
      await page.waitForFunction(()=>/준비|샘플/.test(document.getElementById('account-status')?.textContent ?? ''));
      assert.equal(await page.locator('#login').isVisible(),false);
      assert.equal(await page.locator('#order').isVisible(),false);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
      assert.deepEqual(errors,[]);
      console.log('Chrome '+width+'x'+height+' anonymous portal renders and unavailable controls stay hidden');
      const service = width>1000?'staffing':'pentest';
      await page.goto(origin+'/apply/?service='+service);
      assert.equal(await page.locator('input[name=service]:checked').inputValue(),service);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
      await page.locator('#organization').fill('QA '+service);
      await page.locator('#email').fill('test-'+service+'@example.test');
      await page.locator('#notes').fill('synthetic localhost QA');
      assert.equal(await page.locator('form').evaluate(f=>f.checkValidity()),false);
      await page.locator('#consent').check();
      assert.equal(await page.locator('form').evaluate(f=>f.checkValidity()),true);
      const sent = page.waitForRequest(req=>req.url().endsWith('/api/intake')&&req.method()==='POST');
      const reply = page.waitForResponse(r=>r.url().endsWith('/api/intake')&&r.request().method()==='POST');
      await page.locator('#submit').click();
      const submission = await sent;
      const response = await reply;
      assert.equal(response.status(),201);
      const submitted = submission.postDataJSON();
      const received = await response.json();
      assert.match(received.receipt,/^RS-[0-9]{8}-[A-F0-9]{16}$/);
      await page.locator('#received').waitFor({state:'visible'});
      assert.equal(await page.locator('#receipt-id').textContent(),received.receipt);
      receipts.add(received.receipt);
      const post = body=>({method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)});
      const replay = await (await check('/api/intake',200,post(submitted))).json();
      assert.deepEqual(replay,received);
      await check('/api/intake',409,post({...submitted,notes:'different request'}));
      await page.locator('#restart').click();
      assert.equal(await page.locator('#organization').inputValue(),'');
      await page.goto(origin+'/apply/?view=inbox');
      await page.locator('#owner-status').waitFor();
      assert.equal(await page.locator('#owner-items li').count(),0);
      assert.deepEqual(errors,[]);
      console.log('Chrome '+width+' '+service+' valid submission, receipt, replay, restart, inbox controls passed');
      await page.close();
    }
  } finally {await browser.close();}
  await check('/api/intake?action=list',401);
  const ownerOpts={headers:{'x-test-role':'owner'}};
  const owner=await (await check('/api/intake?action=list',200,ownerOpts)).json();
  assert.equal(receipts.size,2);
  assert.deepEqual(new Set(owner.items.map(i=>i.receipt)),receipts);
  assert.deepEqual(new Set(owner.items.map(i=>i.service)),new Set(['staffing','pentest']));
  await check('/api/intake-cleanup',401);
  const auth={headers:{authorization:'Bearer test-cleanup-token'}};
  const fresh=await(await check('/api/intake-cleanup',200,auth)).json();
  assert.equal(fresh.records.deleted,0);
  assert.equal(fresh.limits.deleted,0);
  now+=31*86400000;
  assert.equal((await(await check('/api/intake?action=list',200,ownerOpts)).json()).items.length,0);
  const expired=await(await check('/api/intake-cleanup',200,auth)).json();
  assert.equal(expired.records.deleted,2);
  assert.equal(expired.limits.deleted,2);
  assert.equal(rows.size,0);
  console.log('HTTP lifecycle passed: two receipts -> owner-only list -> 31-day expiration and deletion from fixture storage.');
  assert.deepEqual(pendingErrors,[]);
} finally {server.close(); server.closeAllConnections();}
