'use strict';
const {chromium} = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = 'http://127.0.0.1:18787/';
const dir = process.env.ARTIFACT_DIR;
const results = [];
const failures = [];
const external = new Set();
const waitOptions = {timeout: 15000};
function record(name, pass, info) {
  results.push({name,pass,info});
  console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(info));
  if (!pass) failures.push(name);
}
async function check(name,f) {
  try {record(name,true,await f());} catch(e) {record(name,false,String(e.message).split('\n').slice(0,4).join(' '));}
}
async function scenario(browser,name,options,run,flags={}) {
  const context = await browser.newContext({...options,locale:'ko-KR'});
  const page = await context.newPage();
  const errors=[], bad=[], frames=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error') errors.push(m.text());});
  page.on('response',resp=>{
    const u=new URL(resp.url());
    if(u.origin === new URL(root).origin && resp.status()>=400) bad.push(resp.status()+' '+u.pathname);
    if(/\/sequence\/(web|mobile|4k)\/\d+\./.test(u.pathname) && resp.ok()) frames.push(u.pathname);
  });
  page.on('request',r=>{if(/^https?:/.test(r.url()) && new URL(r.url()).origin!==new URL(root).origin)external.add(new URL(r.url()).origin);});
  await page.route('**/*',route=>route.request().method()==='GET' || route.request().method()==='HEAD' ? route.continue() : route.abort());
  if(flags.saveData) await page.addInitScript(()=>Object.defineProperty(navigator,'connection',{configurable:true,value:{saveData:true}}));
  if(flags.blockWebGL) await page.addInitScript(()=>{
    const original=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(type,...rest){
      if(/webgl/.test(type)) return null;
      return original.call(this,type,...rest);
    };
  });
  try {
    const response=await page.goto(root,{waitUntil:'domcontentloaded',timeout:25000});
    assert.equal(response.status(),200);
    await page.locator('#launch-story').waitFor({timeout:6000});
    await run(page,frames);
    await check(name+' no horizontal overflow',async()=>{
      const dims=await page.evaluate(()=>({page:document.documentElement.scrollWidth,viewport:innerWidth}));
      assert.ok(dims.page<=dims.viewport+1,JSON.stringify(dims));return dims;
    });
  } catch(e) {record(name+' setup',false,e.message);}
  if(flags.blockWebGL) {
    // Three.js reports unsupported WebGL to the console before returning to the 2D renderer.
    for(let i=errors.length-1;i>=0;i--) if(/Error creating WebGL context/.test(errors[i])) errors.splice(i,1);
  }
  record(name+' runtime errors',errors.length===0,errors);
  record(name+' resource HTTP errors',bad.length===0,[...new Set(bad)]);
  await context.close();
}
const waitState=(p,field,value)=>p.waitForFunction(([f,v])=>document.querySelector('#launch-story').dataset[f]===v,[field,value],waitOptions);
async function visiblePanels(p) {
  return p.locator('[data-launch-step]').evaluateAll(items=>items.filter(e=>{
    const c=getComputedStyle(e);
    return e.getClientRects().length && c.visibility!=='hidden' && c.display!=='none' && Number(c.opacity)>.1 && e.getAttribute('aria-hidden')!=='true';
  }).length);
}
async function sizes(p){
  return p.locator('#launch-particles,#launch-frames').evaluateAll(elements=>elements.map(el=>({
    id:el.id,w:el.width,h:el.height,rectWidth:Math.round(el.getBoundingClientRect().width),rectHeight:Math.round(el.getBoundingClientRect().height)
  })));
}
async function screenshot(p,name) {
  await p.screenshot({path:path.join(dir,name+'.png'),timeout:20000});
}
async function staticExperience(p,frames) {
  await waitState(p,'enhanced','false');
  await p.waitForFunction(()=>document.querySelector('#launch-poster').naturalWidth>0);
  const count=await visiblePanels(p);
  assert.equal(count,3);
  assert.equal(frames.length,0);
  assert.equal(await p.locator('#launch-quality').isEnabled(),false);
  return {panels:count,sequenceTransfers:frames.length};
}
async function linkAudit(p) {
  const q=await p.evaluate(()=>{
    const broken=[], urls=new Set(), applications=[];
    for(const a of document.querySelectorAll('a[href]')) {
      const href=a.getAttribute('href');
      if(!href || href==='javascript:void(0)') {broken.push('empty link');continue;}
      const url=new URL(href,location.href);
      const label=(a.textContent||a.getAttribute('aria-label')||'').trim();
      if(/신청/.test(label)) applications.push({label,url:url.href,header:!!a.closest('header, nav')});
      if(url.origin!==location.origin || !['http:','https:'].includes(url.protocol)) continue;
      if(url.pathname===location.pathname && url.hash && !document.getElementById(decodeURIComponent(url.hash.slice(1)))) broken.push(url.hash);
      if(url.pathname!==location.pathname) urls.add(url.pathname+url.search);
    }
    return {broken,urls:[...urls],applications};
  });
  assert.deepEqual(q.broken,[]);assert.ok(q.applications.some(x=>x.header),'Missing application link in header');
  for(const url of q.urls) {
    const res=await p.request.get(new URL(url,root).href,{timeout:12000});
    assert.ok(res.ok(),url+' '+res.status());
  }
  return {internalDestinations:q.urls.length,applications:q.applications};
}
(async()=>{
  fs.mkdirSync(dir,{recursive:true});
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true,args:[
    '--no-sandbox','--disable-dev-shm-usage','--use-angle=swiftshader','--enable-unsafe-swiftshader','--enable-webgl'
  ]});
  try {
    await scenario(browser,'desktop',{viewport:{width:1366,height:820},deviceScaleFactor:1},async(p,frames)=>{
      await check('Desktop decodes sequence and renders Three/WebGL',async()=>{
        await waitState(p,'frames','ready');await waitState(p,'gpu','ready');
        const dims=await sizes(p);
        assert.ok(dims.every(x=>x.w>=x.rectWidth-1 && x.h>=x.rectHeight-1 && x.rectWidth>150 && x.rectHeight>100),JSON.stringify(dims));
        assert.ok(frames.some(x=>x.includes('/web/')));assert.equal(await visiblePanels(p),1);
        const libraries=await p.evaluate(()=>({gsap:gsap.version,scrollTrigger:ScrollTrigger.version,canvas:document.querySelector('#launch-particles').getContext('webgl2').getParameter(WebGL2RenderingContext.VERSION)}));
        await screenshot(p,'desktop');return {dims,libraries};
      });
      await check('Header application, fragment targets and internal pages',()=>linkAudit(p));
      await check('Desktop report selections, FAQ disclosure and KRW estimate',async()=>{
        await p.locator('nav.desktop-nav a[href="#report"]').click();
        await p.locator('.pick button').nth(2).click(); assert.match(await p.locator('#finding-title').innerText(),/HttpOnly/);
        await p.locator('nav.desktop-nav a[href="#pricing"]').click();
        await p.locator('#count').selectOption('3'); assert.match(await p.locator('#total').innerText(),/300,000/);
        await p.locator('#count').selectOption('2'); assert.match(await p.locator('#total').innerText(),/200,000/);
        const disclosure=p.locator('#faq details').first();await disclosure.locator('summary').click();assert.equal(await disclosure.getAttribute('open'),'');
        await p.evaluate(()=>scrollTo({top:0,behavior:'instant'})); return 'report example 3, two pricing tiers, one FAQ answer';
      });
      await check('Sound opt-in and mute',async()=>{
        const b=p.locator('#launch-sound');
        assert.equal(await b.getAttribute('aria-pressed'),'false');await b.click();
        await p.waitForFunction(()=>document.querySelector('#launch-sound').getAttribute('aria-pressed')==='true',null,waitOptions);
        await b.click();assert.equal(await b.getAttribute('aria-pressed'),'false');return 'muted, enabled on click, muted again';
      });
      await check('Seek exploded core, keyboard access, 4K frame decode, return to start',async()=>{
        const stage=p.locator('[data-launch-seek="1"]');
        await stage.focus();await stage.press('Enter');await waitState(p,'chapter','1');
        await p.waitForFunction(()=>performance.getEntriesByType('resource').some(e=>e.name.includes('/web/0300.webp')),null,waitOptions);
        assert.equal(await visiblePanels(p),1);
        const d=await p.evaluate(()=>({position:document.querySelector('#launch-position').value,pinTop:Math.round(document.querySelector('.launch-pin').getBoundingClientRect().top)}));
        const quality=p.locator('#launch-quality');
        await quality.click();await waitState(p,'quality','4k');
        await p.waitForFunction(()=>performance.getEntriesByType('resource').some(e=>e.name.includes('/4k/0300.jpg')),null,waitOptions);
        const res=await p.evaluate(async()=>{
          const img=new Image();img.src='./assets/sequence/4k/0300.jpg';await img.decode();
          return [img.naturalWidth,img.naturalHeight];
        });
        assert.deepEqual(res,[3840,2160]);await screenshot(p,'exploded-4k');
        await quality.click();await waitState(p,'quality','web');
        await p.locator('[data-launch-seek="2"]').click();await waitState(p,'chapter','2');
        await p.locator('[data-launch-seek="0"]').click();await waitState(p,'chapter','0');
        assert.equal(await visiblePanels(p),1);return {mid:d,decoded:res};
      });
    });
    await scenario(browser,'mobile',{viewport:{width:390,height:844},screen:{width:390,height:844},deviceScaleFactor:2,isMobile:true,hasTouch:true},async(p,frames)=>{
      await check('Mobile responsive tier, touch navigation and visible application',async()=>{
        await waitState(p,'quality','mobile');await waitState(p,'frames','ready');
        assert.ok(frames.some(x=>x.includes('/mobile/')));
        const headerAction=p.locator('header a,nav a').filter({hasText:/신청/}).first();
        assert.ok(await headerAction.isVisible(),'header application is hidden on mobile');
        const bounds=await headerAction.boundingBox();assert.ok(bounds && bounds.x>=0 && bounds.x+bounds.width<=391);
        await screenshot(p,'mobile');
        const details=p.locator('#menu'), toggle=details.locator('summary');
        await toggle.tap();assert.equal(await details.getAttribute('open'),'');
        await details.locator('a[href="#pricing"]').tap();
        await p.waitForFunction(()=>location.hash==='#pricing' && !document.querySelector('#menu').open);
        await p.locator('#count').selectOption('3');assert.match(await p.locator('#total').innerText(),/300,000/);
        await p.evaluate(()=>scrollTo({top:0,behavior:'instant'}));
        await p.locator('[data-launch-seek="1"]').tap();await waitState(p,'chapter','1');
        assert.equal(await visiblePanels(p),1);return {canvas:await sizes(p),headerBounds:bounds};
      });
    });
    await scenario(browser,'reduced-motion',{viewport:{width:1000,height:750},reducedMotion:'reduce'},async(p,frames)=>{
      await check('Reduced motion: poster and three readable chapters',()=>staticExperience(p,frames));
      await screenshot(p,'reduced-motion');
    });
    await scenario(browser,'data-saver',{viewport:{width:390,height:844}},async(p,frames)=>{
      await check('Save-data: no cinematic frame downloads',()=>staticExperience(p,frames));
    },{saveData:true});
    await scenario(browser,'no-WebGL',{viewport:{width:1100,height:720}},async(p,frames)=>{
      await check('2D sequence fallback after WebGL is unavailable',async()=>{
        await waitState(p,'frames','ready');
        await p.waitForFunction(()=>Number(getComputedStyle(document.querySelector('#launch-frames')).opacity)>.9,null,waitOptions);
        assert.ok(frames.some(x=>x.includes('/web/')));return await sizes(p);
      });
    },{blockWebGL:true});
  } finally {await browser.close();}
  console.log('External runtime origins: '+JSON.stringify([...external]));
  fs.writeFileSync(path.join(dir,'qa.json'),JSON.stringify({results,external:[...external]},null,2));
  if(failures.length) process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1;});
