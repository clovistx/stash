import * as THREE from './three.module.min.js';

var $ = function (s) { return document.querySelector(s); };
var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
var finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
var heroEl = $('.cover'), stageEl = $('#hero-stage'), heroCanvas = $('#hero-3d-canvas');
var tlCanvas = $('#timeline-3d-canvas'), tlEl = $('.tl'), video = $('video');
var isSmall = function () { return window.innerWidth < 768; };
var DPR = function () { return Math.min(window.devicePixelRatio || 1, 2); };
var clamp = THREE.MathUtils.clamp;
var smooth = function (a, b, x) { var t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

function glOK() {
  try {
    var c = document.createElement('canvas');
    var gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return false;
    var e = gl.getExtension('WEBGL_lose_context');
    if (e) e.loseContext();
    return true;
  } catch (_) { return false; }
}

/* ---------- shaders ---------- */
var HERO_VS = [
  'uniform float uTime; uniform float uPx;',
  'attribute float aSeed; attribute float aSize;',
  'varying float vA; varying vec3 vC;',
  'void main(){',
  '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
  '  gl_Position = projectionMatrix * mv;',
  '  gl_PointSize = aSize * uPx * (60.0 / -mv.z);',
  '  float tw = 0.65 + 0.35 * sin(uTime * (0.8 + aSeed * 1.6) + aSeed * 40.0);',
  '  vA = tw * (0.35 + 0.5 * fract(aSeed * 7.7));',
  '  vC = mix(vec3(1.0, 0.83, 0.0), vec3(0.78, 0.8, 0.86), step(0.82, fract(aSeed * 13.1)));',
  '}'
].join('\n');
var DOT_FS = [
  'varying float vA; varying vec3 vC;',
  'void main(){',
  '  float d = length(gl_PointCoord - 0.5);',
  '  float a = smoothstep(0.5, 0.0, d); a = a * a;',
  '  gl_FragColor = vec4(vC, a * vA);',
  '}'
].join('\n');
var TL_VS = [
  'uniform float uTime, uP, uPx, uScroll, uAxisX, uCamZ; uniform vec2 uHalf;',
  'attribute float aSeed, aKind, aSize;',
  'varying float vA; varying vec3 vC;',
  'void main(){',
  '  float band = step(0.5, aKind) * (1.0 - step(1.5, aKind));',
  '  float spark = step(1.5, aKind);',
  '  float isAxis = max(band, spark);',
  '  float z = mix(position.z, (aSeed - 0.5) * 0.8, isAxis);',
  '  float depth = mix(0.25 + 0.75 * (z + 5.0) / 10.0, 1.0, isAxis);',
  '  float H2 = uHalf.y * 2.0;',
  '  float speed = 0.10 + aSeed * 0.18;',
  '  speed *= 1.0 + band * 2.0 + spark * 5.0;',
  '  speed *= 1.0 + uP * 1.2;',
  '  float y = position.y * H2 + uTime * speed + uScroll * depth * 0.9;',
  '  y = mod(y, H2) - uHalf.y;',
  '  float x = (position.x - 0.5) * 2.0 * uHalf.x;',
  '  float spread = mix(0.55, 0.28, spark);',
  '  float ax = uAxisX + (position.x - 0.5) * 2.0 * spread + sin(uTime * 0.6 + y * 0.9 + aSeed * 20.0) * 0.16;',
  '  x = mix(x, ax, isAxis);',
  '  float ny = (y / uHalf.y) * 0.5 + 0.5;',
  '  float fade = smoothstep(0.0, 0.14, ny) * smoothstep(1.0, 0.86, ny);',
  '  vec4 mv = modelViewMatrix * vec4(x, y, z, 1.0);',
  '  gl_Position = projectionMatrix * mv;',
  '  float h = fract(aSeed * 13.37);',
  '  float goldP = mix(smooth(0.30, 0.95, uP), smooth(0.12, 0.75, uP), band);',
  '  float isGold = max(step(h, goldP * 0.95), spark);',
  '  float isLime = step(0.90, h) * (1.0 - smooth(0.45, 0.75, uP)) * (1.0 - isAxis);',
  '  vec3 silver = vec3(0.545, 0.553, 0.588);',
  '  vec3 lime = vec3(0.839, 1.0, 0.29);',
  '  vec3 gold = vec3(1.0, 0.831, 0.0);',
  '  vC = mix(mix(silver, lime, isLime), gold, isGold);',
  '  float tw = 0.7 + 0.3 * sin(uTime * 2.0 + aSeed * 50.0);',
  '  float a = mix(0.30, 0.78, isGold) * (0.45 + 0.55 * depth);',
  '  a = mix(a, 0.6, band * 0.5);',
  '  a *= mix(1.0, smooth(0.78, 0.95, uP), spark);',
  '  vA = a * fade * tw;',
  '  float sz = aSize * (1.0 + isGold * 0.45) * (1.0 + spark * 1.4);',
  '  gl_PointSize = sz * uPx * (uCamZ / -mv.z);',
  '}'
].join('\n').replace(/smooth\(/g, 'smoothstep(');

/* ---------- hero 3D ---------- */
function superEllipse(rx, ry, n, seg) {
  var pts = [];
  for (var i = 0; i < seg; i++) {
    var t = (i / seg) * Math.PI * 2, c = Math.cos(t), s = Math.sin(t);
    var x = Math.sign(c) * Math.pow(Math.abs(c), 2 / n) * rx;
    var y = Math.sign(s) * Math.pow(Math.abs(s), 2 / n) * ry;
    pts.push(new THREE.Vector2(x, y));
  }
  return pts;
}

function makeHero() {
  var renderer = new THREE.WebGLRenderer({ canvas: heroCanvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  var scene = new THREE.Scene();
  var camera = new THREE.PerspectiveCamera(32, 1, 0.1, 120);
  camera.position.set(0, 0, 24);

  /* environment for polished metal */
  var pm = new THREE.PMREMGenerator(renderer);
  var envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x08080a);
  function panel(w, h, color, k, pos) {
    var m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(k), side: THREE.DoubleSide }));
    m.position.set(pos[0], pos[1], pos[2]); m.lookAt(0, 0, 0); envScene.add(m);
  }
  panel(12, 3, 0xffd400, 7, [-9, 3, 4]);
  panel(9, 2, 0xffffff, 4, [7, 7, 3]);
  panel(14, 2, 0xffd400, 6, [0, -7, -5]);
  panel(7, 7, 0x8b8d96, 1.6, [9, -2, 6]);
  panel(12, 2, 0xffffff, 2.2, [0, 9, -6]);
  panel(14, 6, 0xffffff, 5, [0, 4, 9]);
  panel(6, 12, 0xb8bcc8, 3, [-10, -1, 3]);
  panel(4, 10, 0xffd400, 3, [10, 0, -6]);
  scene.environment = pm.fromScene(envScene, 0.04).texture;
  pm.dispose();

  var root = new THREE.Group();
  scene.add(root);
  var sculpt = new THREE.Group();
  root.add(sculpt);

  var depth = 1.15;
  var extrude = { depth: depth, bevelEnabled: true, bevelThickness: 0.16, bevelSize: 0.13, bevelOffset: 0, bevelSegments: 6, steps: 1, curveSegments: 12 };
  var one = new THREE.Shape([
    new THREE.Vector2(-0.5, -2), new THREE.Vector2(0.55, -2), new THREE.Vector2(0.55, 2),
    new THREE.Vector2(-0.2, 2), new THREE.Vector2(-1.45, 0.95), new THREE.Vector2(-0.85, 0.28),
    new THREE.Vector2(-0.5, 0.62)
  ]);
  var zero = new THREE.Shape(superEllipse(1.6, 2.05, 2.7, 120));
  zero.holes.push(new THREE.Path(superEllipse(0.66, 1.22, 2.7, 120).reverse()));

  var mat = new THREE.MeshPhysicalMaterial({
    color: 0x30323a, metalness: 0.9, roughness: 0.3, clearcoat: 0.8, clearcoatRoughness: 0.15,
    envMapIntensity: 1.9, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1
  });
  var edgeMat = new THREE.LineBasicMaterial({ color: 0xffd400, transparent: true, opacity: 0.95 });

  function digit(shape, cx, shiftX) {
    var g = new THREE.ExtrudeGeometry(shape, extrude);
    g.translate(shiftX, 0, -depth / 2);
    var m = new THREE.Mesh(g, mat);
    var e = new THREE.LineSegments(new THREE.EdgesGeometry(g, 38), edgeMat);
    var grp = new THREE.Group();
    grp.add(m); grp.add(e); grp.position.x = cx;
    sculpt.add(grp);
  }
  digit(one, -3.9, 0.45);
  digit(zero, -0.65, 0);
  digit(zero, 3.25, 0);
  var box = new THREE.Box3().setFromObject(sculpt);
  var cxm = (box.min.x + box.max.x) / 2;
  sculpt.position.x = -cxm;
  var sculptW = box.max.x - box.min.x;
  sculpt.rotation.set(0.06, -0.22, 0);

  /* rim lights */
  scene.add(new THREE.AmbientLight(0xffffff, 0.35));
  var rimL = new THREE.DirectionalLight(0xffd400, 3.2); rimL.position.set(-7, 4, -7); scene.add(rimL);
  var rimR = new THREE.DirectionalLight(0xffd400, 2.4); rimR.position.set(8, -3, -6); scene.add(rimR);
  var key = new THREE.DirectionalLight(0xffffff, 1.6); key.position.set(2, 5, 9); scene.add(key);
  var glow = new THREE.PointLight(0xffd400, 40, 30, 2); glow.position.set(0, -2.5, 4); scene.add(glow);

  /* rings */
  var rings = new THREE.Group();
  root.add(rings);
  var ringMat = new THREE.MeshBasicMaterial({ color: 0xffd400, transparent: true, opacity: 0.85 });
  var r1 = new THREE.Mesh(new THREE.TorusGeometry(7.4, 0.022, 6, 220), ringMat);
  r1.rotation.set(1.25, 0.1, 0.2); rings.add(r1);
  var r2 = new THREE.Mesh(new THREE.TorusGeometry(8.6, 0.016, 6, 220), ringMat.clone());
  r2.material.opacity = 0.5; r2.rotation.set(0.35, 0.55, 0.0); rings.add(r2);
  var wire = new THREE.LineSegments(new THREE.WireframeGeometry(new THREE.TorusGeometry(6.3, 0.55, 8, 72)),
    new THREE.LineBasicMaterial({ color: 0xffd400, transparent: true, opacity: 0.13 }));
  wire.rotation.set(1.0, -0.3, 0.4); rings.add(wire);

  /* dust */
  var N = isSmall() ? 150 : 340;
  var pos = new Float32Array(N * 3), seed = new Float32Array(N), size = new Float32Array(N);
  for (var i = 0; i < N; i++) {
    var rad = 5.5 + Math.random() * 9, th = Math.random() * Math.PI * 2, ph = Math.acos(2 * Math.random() - 1);
    pos[i * 3] = rad * Math.sin(ph) * Math.cos(th) * 1.5;
    pos[i * 3 + 1] = rad * Math.sin(ph) * Math.sin(th) * 0.8;
    pos[i * 3 + 2] = rad * Math.cos(ph) * 0.8;
    seed[i] = Math.random(); size[i] = 1.2 + Math.random() * 2.4;
  }
  var dg = new THREE.BufferGeometry();
  dg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  dg.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
  dg.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  var dustMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uPx: { value: 1 } }, vertexShader: HERO_VS, fragmentShader: DOT_FS,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
  });
  var dust = new THREE.Points(dg, dustMat);
  dust.frustumCulled = false;
  root.add(dust);

  var mx = 0, my = 0, tx = 0, ty = 0;
  if (finePointer) {
    window.addEventListener('pointermove', function (e) {
      tx = e.clientX / window.innerWidth - 0.5; ty = e.clientY / window.innerHeight - 0.5;
    }, { passive: true });
  }

  var W = 1, H = 1, visible = true;
  function layout() {
    var r = heroEl.getBoundingClientRect();
    W = Math.max(1, r.width); H = Math.max(1, r.height);
    renderer.setPixelRatio(DPR());
    renderer.setSize(W, H, false);
    dustMat.uniforms.uPx.value = DPR();
    camera.aspect = W / H; camera.updateProjectionMatrix();
    var s = stageEl.getBoundingClientRect();
    var cx = s.left - r.left + s.width / 2, cy = s.top - r.top + s.height / 2;
    var vh = 2 * camera.position.z * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    var wpp = vh / H;
    root.position.set((cx - W / 2) * wpp, -(cy - H / 2) * wpp, 0);
    root.scale.setScalar((s.width * wpp * 0.9) / sculptW);
  }
  layout();
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(function () { layout(); if (reduce) render(3); }).observe(heroEl);
  if (typeof IntersectionObserver !== 'undefined') new IntersectionObserver(function (en) { visible = en[0].isIntersecting; }, { rootMargin: '80px' }).observe(heroEl);

  function render(t) {
    mx += (tx - mx) * 0.06; my += (ty - my) * 0.06;
    if (finePointer) {
      sculpt.rotation.y = -0.22 + mx * 0.75 + Math.sin(t * 0.35) * 0.06;
      sculpt.rotation.x = 0.06 + my * 0.35;
      sculpt.position.y = Math.sin(t * 0.8) * 0.12;
    } else {
      sculpt.rotation.y = -0.22 + Math.sin(t * 0.5) * 0.34;
      sculpt.rotation.x = 0.06 + Math.sin(t * 0.37 + 1.0) * 0.09;
      sculpt.position.y = Math.sin(t * 0.9) * 0.18;
    }
    rings.rotation.y = t * 0.12; rings.rotation.z = Math.sin(t * 0.2) * 0.1;
    r1.rotation.z = 0.2 + t * 0.08; r2.rotation.x = 0.35 + Math.sin(t * 0.25) * 0.12;
    dust.rotation.y = t * 0.02;
    dustMat.uniforms.uTime.value = t;
    renderer.render(scene, camera);
  }
  return { render: render, layout: layout, isVisible: function () { return visible; } };
}

/* ---------- timeline particle trail ---------- */
function makeTimeline() {
  var renderer = new THREE.WebGLRenderer({ canvas: tlCanvas, antialias: false, alpha: true, powerPreference: 'low-power' });
  renderer.setClearColor(0x000000, 0);
  var scene = new THREE.Scene();
  var camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
  var CAMZ = 14;
  camera.position.set(0, 0, CAMZ);

  var small = isSmall();
  var nGen = small ? 230 : 560, nBand = small ? 100 : 240, nSpark = small ? 50 : 100;
  var N = nGen + nBand + nSpark;
  var pos = new Float32Array(N * 3), seed = new Float32Array(N), kind = new Float32Array(N), size = new Float32Array(N);
  for (var i = 0; i < N; i++) {
    pos[i * 3] = Math.random(); pos[i * 3 + 1] = Math.random(); pos[i * 3 + 2] = (Math.random() - 0.5) * 10;
    seed[i] = Math.random();
    kind[i] = i < nGen ? 0 : (i < nGen + nBand ? 1 : 2);
    size[i] = 1.6 + Math.random() * 2.6;
  }
  var g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
  g.setAttribute('aKind', new THREE.BufferAttribute(kind, 1));
  g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  var U = {
    uTime: { value: 0 }, uP: { value: 0 }, uPx: { value: 1 }, uScroll: { value: 0 }, uAxisX: { value: -6 },
    uCamZ: { value: CAMZ }, uHalf: { value: new THREE.Vector2(8, 5) }
  };
  var pmat = new THREE.ShaderMaterial({ uniforms: U, vertexShader: TL_VS, fragmentShader: DOT_FS, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  var pts = new THREE.Points(g, pmat); pts.frustumCulled = false; scene.add(pts);

  /* subtle network segments between nearby points */
  var NN = small ? 34 : 64, MAXSEG = 220, LINK = 2.6;
  var home = [];
  for (var k = 0; k < NN; k++) home.push({ x: Math.random(), y: Math.random(), ph: Math.random() * 6.28, ax: k % 5 === 0 });
  var lpos = new Float32Array(MAXSEG * 6), lcol = new Float32Array(MAXSEG * 6);
  var lg = new THREE.BufferGeometry();
  lg.setAttribute('position', new THREE.BufferAttribute(lpos, 3));
  lg.setAttribute('color', new THREE.BufferAttribute(lcol, 3));
  lg.setDrawRange(0, 0);
  var lines = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
  lines.frustumCulled = false; scene.add(lines);
  var np = [];
  for (var q = 0; q < NN; q++) np.push({ x: 0, y: 0 });

  var W = 1, H = 1, wpp = 0.01, halfW = 8, halfH = 5;
  function layout() {
    W = window.innerWidth; H = window.innerHeight;
    renderer.setPixelRatio(DPR());
    renderer.setSize(W, H, false);
    U.uPx.value = DPR();
    camera.aspect = W / H; camera.updateProjectionMatrix();
    var vh = 2 * CAMZ * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    wpp = vh / H; halfW = (W * wpp) / 2 * 1.05; halfH = (H * wpp) / 2 * 1.1;
    U.uHalf.value.set(halfW, halfH);
    var r = tlEl.getBoundingClientRect();
    var axisPx = r.left + (window.innerWidth > 760 ? 226 : 14);
    U.uAxisX.value = (axisPx - W / 2) * wpp;
  }
  layout();

  var silver = new THREE.Color(0x8b8d96), lime = new THREE.Color(0xd6ff4a), gold = new THREE.Color(0xffd400);
  var lc = new THREE.Color();
  function render(t, p, scrollPx) {
    var sw = scrollPx * wpp;
    U.uTime.value = t; U.uP.value = p; U.uScroll.value = sw;
    lc.copy(silver).lerp(lime, 0.18 * (1 - smooth(0.45, 0.75, p))).lerp(gold, smooth(0.28, 0.95, p));
    var n = 0, ax = U.uAxisX.value, H2 = halfH * 2;
    for (var i2 = 0; i2 < NN; i2++) {
      var h = home[i2];
      var x = h.ax ? ax + (h.x - 0.5) * 1.6 : (h.x - 0.5) * 2 * halfW;
      x += Math.sin(t * 0.25 + h.ph) * 0.5;
      var y = (((h.y * H2 + sw * 0.7 + t * 0.03) % H2) + H2) % H2 - halfH;
      np[i2].x = x; np[i2].y = y;
    }
    for (var a = 0; a < NN && n < MAXSEG; a++) {
      for (var b = a + 1; b < NN && n < MAXSEG; b++) {
        var dx = np[a].x - np[b].x, dy = np[a].y - np[b].y, d = Math.sqrt(dx * dx + dy * dy);
        if (d < LINK) {
          var f = (1 - d / LINK) * (0.11 + 0.12 * p);
          var o = n * 6;
          lpos[o] = np[a].x; lpos[o + 1] = np[a].y; lpos[o + 2] = 0;
          lpos[o + 3] = np[b].x; lpos[o + 4] = np[b].y; lpos[o + 5] = 0;
          lcol[o] = lc.r * f; lcol[o + 1] = lc.g * f; lcol[o + 2] = lc.b * f;
          lcol[o + 3] = lc.r * f; lcol[o + 4] = lc.g * f; lcol[o + 5] = lc.b * f;
          n++;
        }
      }
    }
    lg.setDrawRange(0, n * 2);
    lg.attributes.position.needsUpdate = true; lg.attributes.color.needsUpdate = true;
    renderer.render(scene, camera);
  }
  return { render: render, layout: layout };
}

/* ---------- bootstrap ---------- */
var hero = null, tl = null;
if (glOK()) {
  try { hero = makeHero(); } catch (e) { hero = null; }
  try { tl = makeTimeline(); } catch (e2) { tl = null; }
}
if (hero) { heroEl.classList.add('has-3d'); heroEl.classList.remove('no-webgl'); } else heroEl.classList.add('no-webgl');
if (!tl && tlCanvas) tlCanvas.style.display = 'none';

if (hero || tl) {
  var pS = 0, time = 0, last = 0, raf = 0, videoPlaying = false;
  var targetP = function () {
    var max = document.documentElement.scrollHeight - window.innerHeight;
    return max > 0 ? clamp(window.scrollY / max, 0, 1) : 0;
  };
  var draw = function () {
    if (hero && hero.isVisible()) hero.render(time);
    if (tl) tl.render(time, pS, window.scrollY);
  };
  var runnable = function () { return !document.hidden && !videoPlaying; };
  var frame = function (now) {
    raf = 0;
    if (!runnable()) return;
    var dt = Math.min((now - last) / 1000, 0.05); last = now; time += dt;
    pS += (targetP() - pS) * 0.08;
    draw();
    raf = requestAnimationFrame(frame);
  };
  var start = function () {
    if (reduce || raf || !runnable()) return;
    last = performance.now(); raf = requestAnimationFrame(frame);
  };
  var stop = function () { if (raf) cancelAnimationFrame(raf); raf = 0; };

  if (reduce) {
    time = 3;
    var pending = 0;
    var still = function () { pending = 0; pS = targetP(); draw(); };
    var schedule = function () { if (!pending) pending = requestAnimationFrame(still); };
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', function () { if (hero) hero.layout(); if (tl) tl.layout(); schedule(); });
    still();
  } else {
    pS = targetP();
    draw();
    start();
    document.addEventListener('visibilitychange', function () { if (document.hidden) stop(); else start(); });
    if (video) {
      video.addEventListener('play', function () { videoPlaying = true; stop(); });
      video.addEventListener('pause', function () { videoPlaying = false; start(); });
      video.addEventListener('ended', function () { videoPlaying = false; start(); });
    }
    var lastW = window.innerWidth, lastH = window.innerHeight, rt = 0;
    window.addEventListener('resize', function () {
      clearTimeout(rt);
      rt = setTimeout(function () {
        var w = window.innerWidth, h = window.innerHeight;
        if (w === lastW && Math.abs(h - lastH) < 150) return;
        lastW = w; lastH = h;
        if (hero) hero.layout(); if (tl) tl.layout();
      }, 150);
    });
  }
}
