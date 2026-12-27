// Clean Take backdrop: a forested mountain lake at golden hour, mirrored in still water. The nearest ridge is
// drawn from the loudness of the sample recording: jagged and misty before cleanup, even and clear after.
// Scrolling the hero runs the cleanup.
// Build: esbuild lake-entry.js --bundle --minify --format=iife --target=es2019 --outfile=scene.js
import {
  Scene, PerspectiveCamera, WebGLRenderer, Mesh, PlaneGeometry, MeshStandardMaterial, MeshBasicMaterial,
  DirectionalLight, HemisphereLight, Fog, Color, Vector3, CanvasTexture, RepeatWrapping, ACESFilmicToneMapping,
  SRGBColorSpace, Float32BufferAttribute, MathUtils, DoubleSide, PCFSoftShadowMap, LinearMipmapLinearFilter
} from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import ENV from './clean-env.json';

// ---------- small seeded noise ----------
function makeNoise(seed) {
  var p = new Uint8Array(512), r = seed >>> 0;
  function rnd() { r = (r * 1664525 + 1013904223) >>> 0; return r / 4294967296; }
  var base = []; for (var i = 0; i < 256; i++) base.push(i);
  for (i = 255; i > 0; i--) { var j = Math.floor(rnd() * (i + 1)), t = base[i]; base[i] = base[j]; base[j] = t; }
  for (i = 0; i < 512; i++) p[i] = base[i & 255];
  function fade(t) { return t * t * t * (t * (t * 6 - 15) + 10); }
  function h(ix, iy) { return p[(p[ix & 255] + iy) & 511] / 255; }
  function value(x, y) {
    var ix = Math.floor(x), iy = Math.floor(y), fx = fade(x - ix), fy = fade(y - iy);
    var a = h(ix, iy), b = h(ix + 1, iy), c = h(ix, iy + 1), d = h(ix + 1, iy + 1);
    return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
  }
  return {
    fbm: function (x, y, o) { var s = 0, a = 0.5, f = 1; for (var k = 0; k < (o || 5); k++) { s += a * value(x * f, y * f); f *= 2.03; a *= 0.5; } return s; },
    ridged: function (x, y, o) { var s = 0, a = 0.5, f = 1, w = 1; for (var k = 0; k < (o || 5); k++) { var v = 1 - Math.abs(value(x * f, y * f) * 2 - 1); v *= v * w; w = Math.min(1, v * 2); s += a * v; f *= 2.1; a *= 0.5; } return s; }
  };
}
var N = makeNoise(7);
function smooth(a, b, x) { var t = MathUtils.clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
function envAt(env, u) {
  u = MathUtils.clamp(u, 0, 1) * (env.length - 1);
  var i = Math.floor(u), f = u - i, a = env[i], b = env[Math.min(env.length - 1, i + 1)];
  return a + (b - a) * (f * f * (3 - 2 * f));
}
function soften(env) { return env.map(function (v, i) { var a = env[Math.max(0, i - 1)], c = env[Math.min(env.length - 1, i + 1)]; return (a + 2 * v + c) / 4; }); }

var RIDGE_Z = -270, RIDGE_W = 760;
// everything except the voice ridge
function baseHeight(x, z) {
  var wx = x + (N.fbm(x * 0.002 + 11, z * 0.002, 3) - 0.5) * 320, wz = z + (N.fbm(x * 0.002, z * 0.002 + 7, 3) - 0.5) * 320;
  var r = N.ridged(wx * 0.0019 + 3, wz * 0.0019, 8);
  var far = Math.pow(r, 1.2) * 170 * smooth(-380, -640, z) + N.fbm(x * 0.0012, z * 0.0012, 4) * 90 * smooth(-450, -760, z);
  var ax = Math.abs(x), side = smooth(170, 430, ax + N.fbm(z * 0.008, x * 0.003, 3) * 90) * smooth(60, -200, z);
  var hills = side * (26 + N.ridged(x * 0.008, z * 0.008, 7) * 80 + N.fbm(x * 0.03, z * 0.03, 4) * 8);
  var shore = N.fbm(x * 0.02, z * 0.02, 4) * 6 * smooth(-150, -230, z);
  return -7 + far + hills + shore;
}
// the voice ridge, shaped by a loudness envelope
function ridgeHeight(x, z, env) {
  var dz0 = (z - RIDGE_Z) / 60; if (dz0 * dz0 > 9) return 0;
  var u = (x + RIDGE_W / 2) / RIDGE_W, inside = smooth(0, 0.05, u) * smooth(1, 0.95, u);
  var e = envAt(env, u), crest = MathUtils.lerp(16, 6 + 50 * Math.pow(e, 1.7), inside);
  var dz = (z - RIDGE_Z) / (34 + 14 * N.fbm(x * 0.008, 4, 2)), prof = Math.exp(-dz * dz * (dz > 0 ? 0.6 : 1));
  return (crest * (0.72 + 0.56 * N.ridged(x * 0.02, z * 0.02, 7)) + N.ridged(x * 0.06, z * 0.06, 5) * 7) * prof;
}

// tileable ripple normals from periodic value noise, stretched along the wind
function waterNormals(size) {
  var c = document.createElement('canvas'); c.width = c.height = size;
  var g = c.getContext('2d'), img = g.createImageData(size, size), hgt = new Float32Array(size * size);
  var seed = 12345; function rnd() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }
  var oct = [[8, 3, 1], [16, 6, 0.5], [32, 12, 0.27], [64, 24, 0.14], [128, 48, 0.07]];
  oct.forEach(function (o) {
    var px = o[0], py = o[1], lat = new Float32Array(px * py); for (var i = 0; i < lat.length; i++) lat[i] = rnd();
    for (var y = 0; y < size; y++) {
      var fy = y / size * py, iy = Math.floor(fy), ty = fy - iy; ty = ty * ty * (3 - 2 * ty);
      for (var x = 0; x < size; x++) {
        var fx = x / size * px, ix = Math.floor(fx), tx = fx - ix; tx = tx * tx * (3 - 2 * tx);
        var x1 = (ix + 1) % px, y1 = (iy + 1) % py;
        var a = lat[iy * px + ix], b = lat[iy * px + x1], cc = lat[y1 * px + ix], d = lat[y1 * px + x1];
        hgt[y * size + x] += ((a + (b - a) * tx) * (1 - ty) + (cc + (d - cc) * tx) * ty) * o[2];
      }
    }
  });
  for (var y = 0; y < size; y++) for (var x = 0; x < size; x++) {
    var dx = hgt[y * size + (x + 1) % size] - hgt[y * size + (x - 1 + size) % size];
    var dy = hgt[((y + 1) % size) * size + x] - hgt[((y - 1 + size) % size) * size + x];
    var nx = -dx * 9, ny = -dy * 9, nz = 1, l = Math.hypot(nx, ny, nz), o = (y * size + x) * 4;
    img.data[o] = (nx / l * 0.5 + 0.5) * 255; img.data[o + 1] = (ny / l * 0.5 + 0.5) * 255; img.data[o + 2] = (nz / l * 0.5 + 0.5) * 255; img.data[o + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  var t = new CanvasTexture(c); t.wrapS = t.wrapT = RepeatWrapping; t.minFilter = LinearMipmapLinearFilter; return t;
}

function mistTexture() {
  var w = 512, h = 128, c = document.createElement('canvas'); c.width = w; c.height = h;
  var g = c.getContext('2d');
  for (var i = 0; i < 110; i++) {
    var x = Math.random() * w, y = h * (0.44 + Math.random() * 0.12), r = 14 + Math.random() * 34;
    for (var dx = -w; dx <= w; dx += w) {
      var gr = g.createRadialGradient(x + dx, y, 0, x + dx, y, r);
      gr.addColorStop(0, 'rgba(255,255,255,' + (0.06 + Math.random() * 0.08) + ')'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.fillRect(x + dx - r, y - r, r * 2, r * 2);
    }
  }
  var t = new CanvasTexture(c); t.wrapS = RepeatWrapping; t.colorSpace = SRGBColorSpace; return t;
}

var NOISE_GLSL = [
  'float ctHash(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }',
  'float ctNoise(vec3 x){ vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);',
  '  return mix(mix(mix(ctHash(i), ctHash(i + vec3(1,0,0)), f.x), mix(ctHash(i + vec3(0,1,0)), ctHash(i + vec3(1,1,0)), f.x), f.y),',
  '             mix(mix(ctHash(i + vec3(0,0,1)), ctHash(i + vec3(1,0,1)), f.x), mix(ctHash(i + vec3(0,1,1)), ctHash(i + vec3(1,1,1)), f.x), f.y), f.z); }',
  // fbm that drops octaves smaller than a few pixels, so distant slopes do not shimmer
  'float ctFbm(vec3 p, float f, float dist){ float s = 0.0, a = 0.5; for (int k = 0; k < 5; k++){',
  '  float fade = 1.0 - smoothstep(0.12, 0.35, f * dist * uPix); s += a * fade * (ctNoise(p * f) - 0.5); f *= 2.07; a *= 0.5; } return s; }',
  'float ctRidge(vec3 p, float f, float dist){ float s = 0.0, a = 0.5; for (int k = 0; k < 4; k++){',
  '  float fade = 1.0 - smoothstep(0.12, 0.35, f * dist * uPix); float v = 1.0 - abs(ctNoise(p * f) * 2.0 - 1.0); s += a * fade * v * v; f *= 2.13; a *= 0.5; } return s; }',
  'vec3 ctLin(vec3 c){ return pow(c, vec3(2.2)); }'
].join('\n');

var WATER_SHADER = {
  name: 'CleanTakeWater',
  uniforms: {
    color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null },
    tNormal: { value: null }, time: { value: 0 }, ripple: { value: 1 },
    sunDir: { value: new Vector3() }, sunColor: { value: new Color() }, deepColor: { value: new Color() },
    fogColor: { value: new Color() }, fogNear: { value: 0 }, fogFar: { value: 1 }
  },
  vertexShader: [
    'uniform mat4 textureMatrix;', 'varying vec4 vUvR;', 'varying vec3 vWP;',
    'void main(){ vUvR = textureMatrix * vec4(position, 1.0); vec4 wp = modelMatrix * vec4(position, 1.0); vWP = wp.xyz;',
    '  gl_Position = projectionMatrix * viewMatrix * wp; }'
  ].join('\n'),
  fragmentShader: [
    'uniform sampler2D tDiffuse; uniform sampler2D tNormal; uniform float time; uniform float ripple;',
    'uniform vec3 sunDir; uniform vec3 sunColor; uniform vec3 deepColor; uniform vec3 fogColor; uniform float fogNear; uniform float fogFar;',
    'varying vec4 vUvR; varying vec3 vWP;',
    'vec2 slopeAt(vec2 uv){ vec3 n = texture2D(tNormal, uv).xyz * 2.0 - 1.0; return n.xy / max(n.z, 0.3); }',
    'void main(){',
    '  vec2 p = vWP.xz; float dist = length(cameraPosition - vWP);',
    '  vec2 s = slopeAt(p * vec2(0.010, 0.022) + vec2(time * 0.006, time * 0.002)) * 0.55',
    '         + slopeAt(p * vec2(0.031, 0.060) + vec2(-time * 0.010, time * 0.006)) * 0.30',
    '         + slopeAt(p * vec2(0.090, 0.150) + vec2(time * 0.017, -time * 0.011)) * 0.15;',
    // calmer far away, where a pixel already averages many ripples
    '  s *= ripple * 0.11 * mix(1.0, 0.45, smoothstep(80.0, 700.0, dist));',
    '  vec3 Nn = normalize(vec3(s.x, 1.0, s.y)); vec3 V = normalize(cameraPosition - vWP);',
    '  float cosT = clamp(dot(Nn, V), 0.0, 1.0); float F = 0.02 + 0.98 * pow(1.0 - cosT, 5.0);',
    '  vec2 uv = vUvR.xy / vUvR.w + vec2(s.x * 0.5, s.y) * 0.22;',
    '  vec3 refl = texture2D(tDiffuse, uv).rgb;',
    '  float f = clamp((dist - fogNear) / (fogFar - fogNear), 0.0, 1.0);',
    '  vec3 deep = mix(deepColor, fogColor, f);',
    '  vec3 col = mix(deep, refl, clamp(F * 1.05, 0.0, 1.0));',
    '  vec3 R = reflect(-V, Nn); float sd = max(dot(R, sunDir), 0.0);',
    '  col += sunColor * (pow(sd, 900.0) * 14.0 + pow(sd, 90.0) * 0.12) * (1.0 - f);',
    '  gl_FragColor = vec4(col, 1.0);',
    '  #include <tonemapping_fragment>',
    '  #include <colorspace_fragment>',
    '}'
  ].join('\n')
};

function mount(canvas, opts) {
  opts = opts || {};
  var small = Math.min(innerWidth, innerHeight) < 700;
  var renderer = new WebGLRenderer({ canvas: canvas, antialias: !small, powerPreference: 'high-performance' });
  // quality drops by itself if frames run slow (see frame())
  var prMax = Math.min(devicePixelRatio || 1, small ? 1 : 1.25), quality = 1, pr = prMax;
  renderer.setPixelRatio(pr);
  renderer.toneMapping = ACESFilmicToneMapping; renderer.toneMappingExposure = 0.6;
  renderer.outputColorSpace = SRGBColorSpace;
  if (!small) { renderer.shadowMap.enabled = true; renderer.shadowMap.type = PCFSoftShadowMap; }

  var scene = new Scene();
  var horizon = new Color('#8d9caa');
  scene.fog = new Fog(horizon, 180, 2500);
  var camera = new PerspectiveCamera(42, 1, 1, 20000);

  // late sun from behind the viewer, on the left: it lights the slopes facing the lake
  var el = MathUtils.degToRad(7), az = MathUtils.degToRad(-122);
  var sunDir = new Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();

  var sky = new Sky(); sky.scale.setScalar(10000); scene.add(sky);
  var su = sky.material.uniforms;
  su.turbidity.value = 6; su.rayleigh.value = 2.6; su.mieCoefficient.value = 0.008; su.mieDirectionalG.value = 0.86;
  if (su.cloudCoverage) { su.cloudCoverage.value = 0.28; su.cloudDensity.value = 0.5; su.cloudElevation.value = 0.55; su.cloudScale.value = 0.00025; }
  su.sunPosition.value.copy(sunDir);

  var sun = new DirectionalLight('#ffbf86', 4.2);
  sun.position.copy(sunDir).multiplyScalar(2200).add(new Vector3(0, 0, -600)); sun.target.position.set(0, 0, -600);
  scene.add(sun); scene.add(sun.target);
  if (!small) {
    sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
    var sc = sun.shadow.camera; sc.left = -1350; sc.right = 1350; sc.top = 900; sc.bottom = -900; sc.near = 200; sc.far = 4600;
    sun.shadow.bias = -0.0004; sun.shadow.normalBias = 2.5; sun.shadow.radius = 3;
  }
  scene.add(new HemisphereLight('#a8bcd6', '#2f3a2a', 1.05));

  // terrain with two height sets (before / after); the vertex shader blends them
  var before = soften(soften(ENV.before)), after = soften(soften(ENV.after));
  var sx = small ? 300 : 640, sz = small ? 190 : 400;
  var geo = new PlaneGeometry(2300, 1400, sx, sz); geo.rotateX(-Math.PI / 2); geo.translate(0, 0, -620);
  var pos = geo.attributes.position, n = pos.count, hB = new Float32Array(n), hA = new Float32Array(n);
  for (var i = 0; i < n; i++) {
    var x = pos.getX(i), z = pos.getZ(i), b = baseHeight(x, z);
    hB[i] = b + ridgeHeight(x, z, before); hA[i] = b + ridgeHeight(x, z, after);
  }
  function normalsFor(h) { for (var k = 0; k < n; k++) pos.setY(k, h[k]); geo.computeVertexNormals(); return Float32Array.from(geo.attributes.normal.array); }
  var nA = normalsFor(hA), nB = normalsFor(hB);
  geo.setAttribute('hB', new Float32BufferAttribute(hB, 1)); geo.setAttribute('hA', new Float32BufferAttribute(hA, 1));
  geo.setAttribute('nB', new Float32BufferAttribute(nB, 3)); geo.setAttribute('nA', new Float32BufferAttribute(nA, 3));
  geo.computeBoundingSphere();
  var morph = { value: 0 }, uPix = { value: 0.001 };
  var mat = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.93, metalness: 0 });
  mat.onBeforeCompile = function (sh) {
    sh.uniforms.uMorph = morph; sh.uniforms.uPix = uPix;
    sh.vertexShader = 'uniform float uMorph;\nattribute float hB;\nattribute float hA;\nattribute vec3 nB;\nattribute vec3 nA;\nvarying vec3 vWP;\nvarying vec3 vWN;\n' + sh.vertexShader
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = normalize(mix(nB, nA, uMorph));\n#ifdef USE_TANGENT\nvec3 objectTangent = vec3( tangent.xyz );\n#endif')
      .replace('#include <begin_vertex>', 'vec3 transformed = vec3(position.x, mix(hB, hA, uMorph), position.z);')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWP = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvWN = normalize(mat3(modelMatrix) * objectNormal);');
    sh.fragmentShader = 'uniform float uPix;\nvarying vec3 vWP;\nvarying vec3 vWN;\n' + NOISE_GLSL + '\n' + [
      'vec3 ctBump(vec3 pos, vec3 nrm, vec2 dH, float fd){ vec3 sx = dFdx(pos), sy = dFdy(pos); vec3 r1 = cross(sy, nrm), r2 = cross(nrm, sx);',
      '  float det = dot(sx, r1) * fd; vec3 g = sign(det) * (dH.x * r1 + dH.y * r2); return normalize(abs(det) * nrm - g); }'
    ].join('\n') + '\n' + sh.fragmentShader
      .replace('#include <color_fragment>', [
        'float cDist = length(vViewPosition); vec3 wp = vWP; vec3 wn = normalize(vWN);',
        'float big = ctNoise(wp * 0.004) ; float mid = ctFbm(wp, 0.03, cDist);',
        'float canopy = ctFbm(wp, 0.22, cDist);',
        'float gully = ctRidge(wp * vec3(1.0, 0.22, 1.0), 0.035, cDist);',   // rain channels down the slopes; canopy above = tree crowns and gaps
        'float steep = 1.0 - smoothstep(0.28, 0.52, wn.y);',
        'float treeline = 205.0 + big * 70.0 + mid * 60.0;',
        'float rockAmt = clamp(max(steep * 0.85, smoothstep(treeline, treeline + 45.0, wp.y)) + mid * 0.35, 0.0, 1.0);',
        'float snowAmt = smoothstep(225.0, 265.0, wp.y + mid * 80.0 + big * 30.0) * smoothstep(0.45, 0.72, wn.y);',
        'vec3 fA = ctLin(vec3(0.080, 0.150, 0.090)), fB = ctLin(vec3(0.125, 0.215, 0.105)), fC = ctLin(vec3(0.205, 0.240, 0.120));',
        'vec3 forest = mix(fA, fB, smoothstep(0.25, 0.75, big + mid * 1.2));',
        'forest = mix(forest, fC, smoothstep(0.6, 0.95, wn.y) * smoothstep(0.55, 0.8, big) * 0.6);',   // lighter meadows on flats
        'forest *= (0.45 + 1.1 * clamp(canopy + 0.5, 0.0, 1.0)) * (1.0 - gully * 0.35);',
        'vec3 rock = ctLin(vec3(0.30, 0.29, 0.27)) * (0.7 + 0.6 * clamp(ctFbm(wp, 0.11, cDist) + 0.5, 0.0, 1.0));',
        'vec3 alb = mix(forest, rock, rockAmt); alb = mix(alb, ctLin(vec3(0.62, 0.64, 0.67)), snowAmt * 0.7);',
        'alb = mix(alb, ctLin(vec3(0.16, 0.15, 0.12)), 1.0 - smoothstep(-0.5, 2.5, wp.y + mid * 3.0));', // wet stones at the waterline
        'diffuseColor.rgb *= alb;',
        'float tH = -gully * 9.0 + mix(canopy * 4.5 + mid * 4.0, ctRidge(wp, 0.06, cDist) * 7.0 + mid * 6.0, rockAmt);'
      ].join('\n'))
      .replace('#include <normal_fragment_maps>', 'normal = ctBump(-vViewPosition, normal, vec2(dFdx(tH), dFdy(tH)), faceDirection);');
  };
  var land = new Mesh(geo, mat); land.frustumCulled = false; land.castShadow = !small; land.receiveShadow = !small; scene.add(land);

  // still lake: a real planar mirror, fine ripples, fresnel and a sun glint
  var water = new Reflector(new PlaneGeometry(8000, 8000), { textureWidth: 512, textureHeight: 512, clipBias: 0.002, shader: WATER_SHADER, multisample: 0 });
  water.rotation.x = -Math.PI / 2;
  var wu = water.material.uniforms;
  wu.tNormal.value = waterNormals(512); wu.tNormal.value.anisotropy = renderer.capabilities.getMaxAnisotropy();
  wu.sunDir.value.copy(sunDir); wu.sunColor.value.set('#ffd2a0');
  wu.deepColor.value.set('#0a1714'); wu.fogColor.value.copy(horizon); wu.fogNear.value = scene.fog.near; wu.fogFar.value = scene.fog.far;
  var reflectOnce = water.onBeforeRender;
  water.onBeforeRender = function (r, s, c) { mists.forEach(function (p) { p.visible = false; }); reflectOnce.call(this, r, s, c); mists.forEach(function (p) { p.visible = true; }); };
  scene.add(water);

  // mist = the noise: thin bands at the foot of the ridges
  var mtex = mistTexture(), mists = [];
  // [z, y, width, height, opacity, lying flat]
  [[-225, 8, 1500, 30, 0.42, 0], [-345, 20, 2000, 55, 0.32, 0]].forEach(function (m, k) {
    var mm = new MeshBasicMaterial({ map: mtex.clone(), transparent: true, depthWrite: false, color: '#ffe9d6', opacity: 0, side: DoubleSide, fog: true });
    mm.map.repeat.set(1.5 + k * 0.4, 1); mm.map.needsUpdate = true;
    var plane = new Mesh(new PlaneGeometry(m[2], m[3]), mm); plane.position.set(0, m[1], m[0]);
    if (m[5]) plane.rotation.x = -Math.PI / 2;
    plane.userData = { base: m[4], speed: 0.004 + k * 0.002 };
    scene.add(plane); mists.push(plane);
  });

  var mouse = { x: 0, y: 0, tx: 0, ty: 0 }, prog = 0, page = 0, shown = true, still = !!opts.still, raf = 0, last = 0, t0 = performance.now();
  function size() {
    var w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight;
    pr = prMax * quality; renderer.setPixelRatio(pr);
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.fov = camera.aspect < 0.8 ? 62 : 42; camera.updateProjectionMatrix();
    var rs = small ? 0.45 : 0.55;
    water.getRenderTarget().setSize(Math.round(w * pr * rs), Math.round(h * pr * rs));
    uPix.value = MathUtils.degToRad(camera.fov) / (h * pr);
  }
  addEventListener('resize', size); size();
  if (!still) addEventListener('pointermove', function (e) { mouse.tx = e.clientX / innerWidth * 2 - 1; mouse.ty = e.clientY / innerHeight * 2 - 1; }, { passive: true });

  var shadowFrames = 0, slow = 0, counted = 0, drawnKey = '';
  // animate only while the hero is on screen; further down the picture sits still behind the content
  function live() { return !still && shown && !document.hidden && prog < 1; }
  function frame(now) {
    raf = 0;
    var rawDt = last ? (now - last) / 1000 : 0, dt = Math.min(0.05, rawDt); last = now;
    if (live() && rawDt > 0 && rawDt < 0.5) {
      counted++; if (rawDt > 1 / 42) slow++;
      if (counted >= 45) { if (slow > 22 && quality > 0.55) { quality = Math.max(0.55, quality - 0.15); size(); } counted = slow = 0; }
    }
    mouse.x += (mouse.tx - mouse.x) * (1 - Math.exp(-dt * 3)); mouse.y += (mouse.ty - mouse.y) * (1 - Math.exp(-dt * 3));
    var m = smooth(0.08, 0.75, prog);
    // the land only moves while the cleanup runs, so shadows are redrawn only then
    if (Math.abs(m - morph.value) > 1e-4 || shadowFrames < 2) { renderer.shadowMap.needsUpdate = true; shadowFrames++; }
    morph.value = m;
    var narrow = camera.aspect < 0.8;
    camera.position.set(mouse.x * 4, 7 + prog * 5 - mouse.y * 1.5, (narrow ? 95 : 70) - prog * 22);
    camera.lookAt(narrow ? 0 : 30, 30 + prog * 2, -420);
    var t = (now - t0) / 1000;
    if (!still) wu.time.value = t;
    wu.ripple.value = 1 - m * 0.35;
    mists.forEach(function (p) { p.material.opacity = p.userData.base * (1 - m * 0.92); if (!still) p.material.map.offset.x = t * p.userData.speed; });
    if (su.time) su.time.value = still ? 0 : t;
    renderer.toneMappingExposure = 0.74 * (1 - smooth(0.0, 0.25, page) * 0.35);
    renderer.render(scene, camera);
    drawnKey = key();
    if (live()) raf = requestAnimationFrame(frame); else last = 0;
  }
  renderer.shadowMap.autoUpdate = false;
  function key() { return prog.toFixed(3) + '|' + Math.min(page, 0.25).toFixed(3) + '|' + shown; }
  function kick() { if (!raf && shown && (live() || key() !== drawnKey)) raf = requestAnimationFrame(frame); }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) kick(); });
  kick();
  return {
    setProgress: function (p, pg) { prog = MathUtils.clamp(p, 0, 1); page = MathUtils.clamp(pg || 0, 0, 1); kick(); },
    setVisible: function (v) { var was = shown; shown = !!v; if (shown && !was) kick(); }
  };
}

window.CTScene = { mount: mount };
