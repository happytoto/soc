/* Rocket Security landing, local cinematic sequence and WebGL optics. */
(() => {
  'use strict';
  const story = document.getElementById('launch-story');
  if (!story) return;
  const stage = story.querySelector('.launch-stage');
  const pin = story.querySelector('.launch-pin');
  const plate = document.getElementById('launch-frames');
  const surface = document.getElementById('launch-particles');
  const poster = document.getElementById('launch-poster');
  if (!stage || !pin || !plate || !poster) return;

  const scriptURL = document.currentScript.src;
  const sequenceURL = new URL('../sequence/', scriptURL);
  const panels = Array.from(story.querySelectorAll('[data-launch-step]'));
  const seeks = Array.from(story.querySelectorAll('[data-launch-seek]'));
  const readout = document.getElementById('launch-position');
  const quality = document.getElementById('launch-quality');
  const sound = document.getElementById('launch-sound');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const fine = window.matchMedia('(pointer: fine)');
  const saveData = Boolean(navigator.connection?.saveData);
  const limit = (x, low = 0, high = 1) => Math.min(high, Math.max(low, x));
  const total = 300;
  let restricted = reduced.matches || saveData;
  let tier = pickTier();
  let goal = 1;
  let progress = 0;
  let chapter = -1;
  let moving = 0;
  let pointerX = 0, pointerY = 0, lookX = 0, lookY = 0;
  let width = 1, height = 1;
  let visible = true, animation = 0, lastPaint = 0;
  let picture = null, pictureIndex = 0, dirty = true;
  let trigger, gpu, loadingGPU = false;
  let serial = 0, busy = 0, direction = 1;
  let failCount = 0;
  const cache = new Map();
  const failed = new Set();
  const pending = new Set();
  const ctx = plate.getContext('2d', { alpha: false });
  if (readout) readout.setAttribute('aria-live', 'off');

  function pickTier() {
    return Math.min(window.innerWidth, screen.width) < 720 ? 'mobile' : 'web';
  }
  function frameURL(n) {
    const filename = String(n).padStart(4, '0') + (tier === '4k' ? '.jpg' : '.webp');
    return new URL(tier + '/' + filename, sequenceURL).href;
  }
  function showPicture(img, n) {
    if (picture === img) return;
    picture = img;
    pictureIndex = n;
    dirty = true;
    wake();
  }
  function closest() {
    const current = cache.get(goal);
    if (current) {
      cache.delete(goal);
      cache.set(goal, current);
      showPicture(current, goal);
      return;
    }
    let distance = picture ? Math.abs(goal - pictureIndex) : Infinity;
    for (const [n, img] of cache) {
      if (Math.abs(n - goal) < distance) {
        distance = Math.abs(n - goal);
        showPicture(img, n);
      }
    }
  }
  function loadFrame(n) {
    const generation = serial;
    pending.add(n);
    busy++;
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (generation !== serial) return;
      pending.delete(n);
      busy--;
      failCount = 0;
      cache.set(n, img);
      // Full-resolution decoded RGBA is ~32 MiB per frame.
      const slots = tier === '4k' ? 3 : tier === 'web' ? 10 : 14;
      while (cache.size > slots) cache.delete(cache.keys().next().value);
      closest();
      pump();
    };
    img.onerror = () => {
      if (generation !== serial) return;
      pending.delete(n);
      busy--;
      failed.add(n);
      failCount++;
      if (failCount < 3) pump();
      else {
        story.dataset.frames = 'poster';
        if (quality && tier === '4k') setTier(pickTier());
      }
    };
    img.src = frameURL(n);
  }
  function pump() {
    if (restricted || !visible || document.hidden || failCount >= 3) return;
    const max = tier === '4k' ? 1 : 3;
    const offsets = tier === '4k' ? [0, direction] : [0, direction, -direction, 2*direction, 3*direction];
    for (const delta of offsets) {
      if (busy >= max) break;
      const n = goal + delta;
      if (n < 1 || n > total || cache.has(n) || pending.has(n) || failed.has(n)) continue;
      loadFrame(n);
    }
  }
  function setTier(next) {
    if (tier === next) return;
    tier = next;
    resetRequests();
    if (quality) quality.setAttribute('aria-pressed', String(tier === '4k'));
    story.dataset.quality = tier;
    resize();
    pump();
  }
  function resetRequests() {
    serial++;
    busy = 0;
    failCount = 0;
    pending.clear();
    failed.clear();
    cache.clear();
  }
  function setProgress(value, velocity = 0) {
    progress = limit(value);
    const film = progress <= .60 ? progress / .60 : (1 - progress) / .40;
    const next = 1 + Math.round(film * (total - 1));
    if (next !== goal) direction = next < goal ? -1 : 1;
    goal = next;
    moving = limit(Math.abs(velocity) / 2000, 0, 2.5);
    const current = progress < .30 ? 0 : progress < .70 ? 1 : 2;
    if (current !== chapter) {
      if (chapter >= 0) chime(current);
      chapter = current;
      story.dataset.chapter = String(current);
      panels.forEach((panel, i) => {
        panel.dataset.active = String(i === current);
        panel.inert = i !== current;
        panel.setAttribute('aria-hidden', String(i !== current));
      });
      seeks.forEach((button, i) => button.setAttribute('aria-pressed', String(i === current)));
    }
    // Keep the lettering readable even when the visitor stops exactly on a cut.
    const sinceEntry = current === 0 ? 1 : limit((progress - (current === 1 ? .30 : .70)) / .10);
    const depth = 1 - sinceEntry;
    panels.forEach((panel, i) => {
      panel.style.opacity = i === current ? String(1 - depth * .13) : '0';
      panel.style.transform = 'perspective(900px) translateZ(' + (-27 * depth) +
        'px) translateY(' + (7 * depth) + 'px) rotateY(calc(var(--launch-x, 0) * 1.2deg)) rotateX(calc(var(--launch-y, 0) * -.9deg))';
    });
    story.style.setProperty('--launch-bloom', String(1 - limit(Math.min(Math.abs(progress-.30), Math.abs(progress-.70)) / .11)));

    story.style.setProperty('--launch-progress', String(progress));
    if (readout) readout.value = String(Math.round(progress * 100)) + '%';
    closest();
    pump();
    wake();
  }
  function sizeOf(img) { return [img?.naturalWidth || 0, img?.naturalHeight || 0]; }
  function fallbackPaint(img) {
    const [iw, ih] = sizeOf(img);
    if (!iw || !ih || !ctx) return;
    const scale = Math.min(plate.width / iw, plate.height / ih);
    const w = iw * scale, h = ih * scale;
    ctx.fillStyle = '#050505';
    ctx.fillRect(0, 0, plate.width, plate.height);
    ctx.drawImage(img, (plate.width-w)/2, (plate.height-h)/2, w, h);
    story.dataset.frames = 'ready';
    plate.style.opacity = '1';
  }
  function resize() {
    if(tier!=='4k' && tier!==pickTier()) { setTier(pickTier()); return; }
    const box = stage.getBoundingClientRect();
    width = Math.max(1, Math.round(box.width));
    height = Math.max(1, Math.round(box.height));
    const dpr = Math.min(devicePixelRatio || 1, tier === '4k' ? 3 : 1.8);
    // Keep a hard cap even on ultra-wide/multi-display setups.
    const scale = Math.min(dpr, 3840/width, 2160/height);
    plate.width = Math.max(1, Math.round(width*scale));
    plate.height = Math.max(1, Math.round(height*scale));
    gpu?.resize(width, height, scale);
    dirty = true;
    wake();
  }
  async function prepareGPU() {
    if (!surface || restricted || gpu || loadingGPU || !visible ||
        !window.WebGL2RenderingContext || story.dataset.gpu === 'fallback') return;
    loadingGPU = true;
    try {
      const gl = surface.getContext('webgl2', {
        alpha:true, antialias:false, powerPreference:'low-power', premultipliedAlpha:false
      });
      if (!gl) throw new Error('WebGL unavailable');
      const T = await import(new URL('vendor/three.module.min.js', scriptURL).href);
      if (restricted) return;
      gpu = makeGPU(T, gl);
      story.dataset.gpu = 'ready';
      surface.addEventListener('webglcontextlost', event => {
        event.preventDefault();
        story.dataset.gpu = 'fallback';
        surface.style.opacity = '0';
        gpu = null;
        dirty = true;
        wake();
      }, {once:true});
      resize();
    } catch {
      story.dataset.gpu = 'fallback';
      surface.style.opacity = '0';
    } finally {
      loadingGPU = false;
      dirty = true;
      wake();
    }
  }
  function makeGPU(T, gl) {
    const renderer = new T.WebGLRenderer({canvas:surface, context:gl, alpha:true, antialias:false});
    renderer.setClearColor(0x050505, 0);
    const scene = new T.Scene();
    const camera = new T.PerspectiveCamera(44, 1, .1, 50);
    camera.position.z = 5;
    const texture = new T.Texture();
    texture.minFilter = T.LinearFilter;
    texture.magFilter = T.LinearFilter;
    texture.generateMipmaps = false;
    let textureW = 0, textureH = 0;
    const uniforms = {
      film:{value:texture}, fit:{value:new T.Vector2(1,1)}, pointer:{value:new T.Vector2(0,0)},
      pixel:{value:new T.Vector2(1/1440,1/810)}, bloom:{value:.2}, t:{value:0}
    };
    const screenMat = new T.ShaderMaterial({
      depthTest:false, depthWrite:false, uniforms,
      vertexShader: 'varying vec2 coord; void main(){coord=uv; gl_Position=vec4(position.xy,0.999,1.0);}',
      fragmentShader: `
        varying vec2 coord;
        uniform sampler2D film;
        uniform vec2 fit, pointer, pixel;
        uniform float bloom, t;
        float hash(vec2 p) { return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453); }
        vec3 bright(vec2 uv) {
          vec3 c=texture2D(film,clamp(uv,0.0,1.0)).rgb;
          return c*smoothstep(.48,.9,max(c.r,max(c.g,c.b)));
        }
        void main(){
          vec2 uv=(coord-0.5)/fit+0.5;
          vec3 color=vec3(.0196);
          if(all(greaterThanEqual(uv,vec2(0.0))) && all(lessThanEqual(uv,vec2(1.0)))){
            vec2 bend=pointer*.0025*sin(uv.x*3.14159)*sin(uv.y*3.14159);
            uv=clamp(uv+bend,0.0,1.0);
            color=texture2D(film,uv).rgb;
            vec2 radius=pixel*(3.0+7.0*bloom);
            vec3 halo=bright(uv+vec2(radius.x,0.))+bright(uv-vec2(radius.x,0.))
              +bright(uv+vec2(0.,radius.y))+bright(uv-vec2(0.,radius.y))
              +bright(uv+radius*.72)+bright(uv-radius*.72)
              +bright(uv+vec2(radius.x,-radius.y)*.72)+bright(uv+vec2(-radius.x,radius.y)*.72);
            color+=halo*(.010+.026*bloom);
            float spec=smoothstep(.27,.86,max(color.b,max(color.r,color.g)));
            color+=spec*.022*vec3(max(0.,pointer.x),.12,max(0.,-pointer.x));
          }
          float edge=smoothstep(.20,.72,distance(coord,vec2(.5)));
          color*=1.-edge*.13;
          color+=(hash(gl_FragCoord.xy+floor(t*12.))-0.5)*(.0015+.008*edge);
          gl_FragColor=vec4(color,1.);
        }`
    });
    const screenQuad = new T.Mesh(new T.PlaneGeometry(2,2), screenMat);
    screenQuad.frustumCulled=false;
    screenQuad.renderOrder=-5;
    screenQuad.visible=false;
    scene.add(screenQuad);
    // Fixed seed keeps the studio dust composition stable between visits.
    let seed=72618;
    const rnd=() => (seed=(Math.imul(1664525,seed)+1013904223)>>>0)/4294967296;
    const count=window.innerWidth<700?75:145;
    const dots=[], colors=[], lines=[];
    for(let i=0;i<count;i++){
      const x=(rnd()-.5)*13, y=(rnd()-.5)*7, z=rnd()*5-3;
      dots.push(x,y,z);
      colors.push(.18+rnd()*.15,.28+rnd()*.35,.58+rnd()*.3);
      if(i%6===0) lines.push(x,y,z,x+.04+rnd()*.09,y+.015,z-.12);
    }
    const geo=new T.BufferGeometry();
    geo.setAttribute('position',new T.Float32BufferAttribute(dots,3));
    geo.setAttribute('color',new T.Float32BufferAttribute(colors,3));
    const dustMaterial=new T.PointsMaterial({size:.012,vertexColors:true,sizeAttenuation:true,transparent:true,opacity:.38,depthWrite:false,blending:T.AdditiveBlending});
    const dust=new T.Points(geo,dustMaterial);
    const tracesGeo=new T.BufferGeometry();
    tracesGeo.setAttribute('position',new T.Float32BufferAttribute(lines,3));
    const tracesMat=new T.LineBasicMaterial({color:0x749bff,transparent:true,opacity:.035,depthWrite:false,blending:T.AdditiveBlending});
    const trails=new T.LineSegments(tracesGeo,tracesMat);
    const field=new T.Group();
    field.add(dust,trails);
    scene.add(field);
    let current=null;
    return {
      resize(w,h,dpr) {
        renderer.setPixelRatio(dpr);
        renderer.setSize(w,h,false);
        camera.aspect=w/h;
        camera.updateProjectionMatrix();
      },
      paint(img,time) {
        const [iw,ih]=sizeOf(img);
        if(iw && ih) {
          if(current!==img) {
            if(textureW && (textureW!==iw || textureH!==ih)) texture.dispose();
            texture.image=img;
            texture.needsUpdate=true;
            current=img; textureW=iw; textureH=ih;
          }
          const factor=Math.min(width/iw,height/ih);
          uniforms.fit.value.set(iw*factor/width,ih*factor/height);
          uniforms.pixel.value.set(1/iw,1/ih);
          screenQuad.visible=true;
          const state=picture?'ready':'poster';
          if(story.dataset.frames!==state) story.dataset.frames=state;
        }
        uniforms.pointer.value.set(lookX,lookY);
        const seam=Math.max(0,1-Math.min(Math.abs(progress-.30),Math.abs(progress-.70))/.11);
        uniforms.bloom.value=.13+.70*seam+.10*Math.min(1,moving);
        uniforms.t.value=time;
        field.rotation.y=lookX*.036+Math.sin(time*.06)*.009;
        field.rotation.x=lookY*.035;
        field.position.set(lookX*.045,lookY*.04+Math.sin(time*.15)*.017,progress*.13);
        trails.scale.z=1+moving*.6;
        trails.position.x=Math.sin(time*.11)*.025;
        tracesMat.opacity=.018+.15*Math.min(1,moving);
        renderer.render(scene,camera);
        surface.style.opacity='1';
      }
    };
  }
  function wake() {
    if (!animation && visible && !document.hidden && !restricted) animation=requestAnimationFrame(tick);
  }
  function tick(ms) {
    animation=0;
    if (!visible || document.hidden || restricted) return;
    const pointerMoving=Math.abs(lookX-pointerX)+Math.abs(lookY-pointerY)>.006;
    const animate=dirty || moving>.025 || pointerMoving;
    if (!animate && ms-lastPaint<42) { if(gpu) wake(); return; }
    lookX+=(pointerX-lookX)*.11;
    lookY+=(pointerY-lookY)*.11;
    moving*=.91;
    const img=picture || (poster.complete?poster:null);
    if(gpu) gpu.paint(img,ms*.001);
    else if(dirty && img) fallbackPaint(img);
    dirty=false;
    lastPaint=ms;
    if (gpu || moving>.025 || pointerMoving) wake();
  }
  function setPointer(x,y) {
    pointerX=x; pointerY=y;
    story.style.setProperty('--launch-x',x.toFixed(3));
    story.style.setProperty('--launch-y',y.toFixed(3));
    story.style.setProperty('--launch-pointer-x',((x+1)*50).toFixed(1)+'%');
    story.style.setProperty('--launch-pointer-y',((1-y)*50).toFixed(1)+'%');
    wake();
  }
  story.addEventListener('pointermove',event=>{
    if (restricted || !fine.matches) return;
    const rect=pin.getBoundingClientRect();
    setPointer(limit((event.clientX-rect.left)/rect.width*2-1,-1,1),limit(1-(event.clientY-rect.top)/rect.height*2,-1,1));
  },{passive:true});
  story.addEventListener('pointerleave',()=>setPointer(0,0));

  let audio=null, master=null, sounding=false, audioTurn=0;
  function volume(target) {
    if (!audio || !master) return;
    const now=audio.currentTime;
    master.gain.cancelScheduledValues(now);
    master.gain.setTargetAtTime(target,now,.07);
  }
  function chime(i) {
    if(!audio || !sounding || document.hidden) return;
    const osc=audio.createOscillator(), envelope=audio.createGain();
    const now=audio.currentTime;
    osc.type='sine';
    osc.frequency.setValueAtTime([332.23,392,493.88][i] || 392,now);
    envelope.gain.setValueAtTime(.0001,now);
    envelope.gain.exponentialRampToValueAtTime(.27,now+.025);
    envelope.gain.exponentialRampToValueAtTime(.0001,now+.37);
    osc.connect(envelope).connect(master);
    osc.start(now); osc.stop(now+.4);
    osc.onended=()=>{osc.disconnect();envelope.disconnect();};
  }
  if (sound) sound.addEventListener('click',async()=>{
    const turn=++audioTurn;
    if(sounding) {
      sounding=false;
      sound.setAttribute('aria-pressed','false');
      volume(0);
      if(audio) await audio.suspend().catch(()=>{});
      return;
    }
    const A=window.AudioContext || window.webkitAudioContext;
    if(!A){sound.disabled=true;return;}
    try {
      if(!audio) {
        audio=new A();
        master=audio.createGain();
        master.gain.value=0;
        master.connect(audio.destination);
        for(const [hz,level] of [[65.406,.62],[98,.22],[130.812,.11]]) {
          const osc=audio.createOscillator(), amp=audio.createGain();
          osc.frequency.value=hz; osc.type='sine'; amp.gain.value=level;
          osc.connect(amp).connect(master); osc.start();
        }
      }
      await audio.resume();
      if(turn!==audioTurn) return;
      sounding=true; sound.setAttribute('aria-pressed','true');
      volume(.055); chime(0);
    } catch { sounding=false; sound.setAttribute('aria-pressed','false'); }
  });
  if(quality) quality.addEventListener('click',()=>{
    if(!restricted) setTier(tier==='4k'?pickTier():'4k');
  });
  seeks.forEach((button,i)=>button.addEventListener('click',()=>{
    if(restricted || !trigger) {
      panels[i]?.scrollIntoView({behavior:'instant',block:'center'});
      return;
    }
    const stops=[0,.60,.975];
    window.scrollTo({top: trigger.start+(trigger.end-trigger.start)*stops[i],behavior:'instant'});
    setProgress(stops[i]); 
  }));
  function setup() {
    restricted=reduced.matches || saveData || !window.ScrollTrigger || !window.gsap;
    trigger?.kill();
    trigger=null;
    cancelAnimationFrame(animation); animation=0;
    story.dataset.enhanced=String(!restricted);
    story.dataset.quality=tier;
    if(quality) {quality.disabled=restricted;quality.setAttribute('aria-pressed',String(!restricted && tier==='4k'));}
    if (restricted) {
      resetRequests();
      if(surface) surface.style.opacity='0';
      plate.style.opacity='0';
      chapter=-1;
      panels.forEach(panel=>{
        panel.dataset.active='true'; panel.inert=false; panel.removeAttribute('aria-hidden');
        panel.style.removeProperty('opacity'); panel.style.removeProperty('transform');
      });
      return;
    }
    window.gsap.registerPlugin(window.ScrollTrigger);
    trigger=window.ScrollTrigger.create({
      trigger:story, start:'top top', end:()=>'+='+Math.max(1,story.offsetHeight-pin.offsetHeight),
      invalidateOnRefresh:true,
      onUpdate:self=>setProgress(self.progress,self.getVelocity()),
      onRefresh:self=>setProgress(self.progress)
    });
    resize();
    prepareGPU();
    setProgress(trigger.progress || 0);
  }
  if ('ResizeObserver' in window) new ResizeObserver(resize).observe(stage);
  else window.addEventListener('resize',resize,{passive:true});
  if('IntersectionObserver' in window) new IntersectionObserver(entries=>{
    visible=entries[0].isIntersecting;
    if(visible){prepareGPU();pump();wake();}
    if(sounding) volume(visible && !document.hidden ? .055 : 0);
  },{rootMargin:'150px'}).observe(story);
  document.addEventListener('visibilitychange',()=>{
    if(sounding) volume(document.hidden || !visible?0:.055);
    if(!document.hidden){pump();wake();}
  });
  window.addEventListener('online',()=>{failed.clear();failCount=0;pump();});
  poster.addEventListener('load',()=>{dirty=true;wake();});
  reduced.addEventListener('change',setup);
  setup();
})();
