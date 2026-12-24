// The city as a painted model. tools/bundle.py inlines this file into the script in app.html,
// so it shares that scope (M, S, C, scene, renderer, PHONE, REDUCED, ring(), area2() ...).
//
// Every texture here is made on the graphics card or in memory when the page loads. There are no
// image files, so index.html still works opened straight from disk, where browsers refuse them.
//
// What is data and what is invention: footprints, storeys, streets, water and bridges come from
// OpenStreetMap. Roof pitch, windows, colours, chimneys, paving and tree positions are invented.

var EXT = M.ext; // x0,y0,x1,y1
var EW = EXT[2] - EXT[0], EH = EXT[3] - EXT[1];
var EMB = 3.2; // embankment height, exaggerated a little
var landMesh, bridgeMesh, bldMesh, waterMesh, chimneyMesh, treeMesh;
var MAXH = 51; // metres at full scale in the baked height channel

var LMP = {}; S.landmarks.forEach(function (l) { LMP[l.id] = l.p; });
function hash(i) { var x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }
function reverseRing(r) { var o = []; for (var i = r.length - 2; i >= 0; i -= 2) o.push(r[i], r[i + 1]); return o; }
function lin(hex) { return new THREE.Color(hex).convertSRGBToLinear(); }
function shapesFrom(list) {
  var shapes = [];
  list.forEach(function (p) {
    var outer = ring(p[0]); if (outer.length < 6) return;
    if (area2(outer) < 0) outer = reverseRing(outer);
    var sh = new THREE.Shape(toV2(outer));
    for (var i = 1; i < p.length; i++) { var h = ring(p[i]); if (h.length < 6) continue; if (area2(h) > 0) h = reverseRing(h); sh.holes.push(new THREE.Path(toV2(h))); }
    shapes.push(sh);
  });
  return shapes;
}
function flatGeo(shapes, depth) {
  var geo = depth ? new THREE.ExtrudeGeometry(shapes, { depth: depth, bevelEnabled: false, curveSegments: 1 }) : new THREE.ShapeGeometry(shapes, 1);
  geo.rotateX(-Math.PI / 2); return geo;
}

// ---------- shared uniforms ----------
var U = {
  uExt: { value: new THREE.Vector4(EXT[0], EXT[1], EW, EH) },
  uMask: { value: null }, uAo: { value: null }, uNoise: { value: null }, uCobble: { value: null },
  uTime: { value: 0 }, uDetail: { value: 1 }, uBake: { value: 1 },
  uTop: skyUni.top, uHor: skyUni.horizon,
  uSunW: { value: new THREE.Vector3(0, 1, 0) }, uSunC: { value: new THREE.Color(1, 1, 1) }, uGlint: { value: 0 },
  uLit: { value: 0 }, uAttic: { value: new THREE.Vector4(0, 0, 0, 0) },
  uWet: { value: 0 }, uMist: { value: 0 }, uMistC: { value: new THREE.Color('#cfd3cb') }, uChop: { value: 1 },
  uWater: { value: lin('#66725c') }, uCamD: { value: 1000 },
  uEye: { value: camera.position }, // three.js r147 doesn't send cameraPosition to Lambert materials
  uAmb: { value: 1.3 }, // the sky's share of the light; the colours here are true sRGB, darker than the app's old ones
  uDirectAo: { value: PHONE ? 0.75 : 0.3 } // phones have no cast shadows, so the baked shade works harder there
};

// ---------- small tiling textures, made in memory ----------
function tiled(data, n) {
  var t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy()); t.needsUpdate = true; return t;
}
function noiseTexture() {
  // four independent fields of tileable value noise, four octaves each
  var n = 256, out = new Uint8Array(n * n * 4);
  for (var ch = 0; ch < 4; ch++) {
    var acc = new Float32Array(n * n), amp = 0.5;
    for (var o = 0, f = 8; o < 4; o++, f *= 2, amp *= 0.55) {
      var g = new Float32Array(f * f); for (var i = 0; i < g.length; i++) g[i] = hash(i * 1.37 + ch * 911 + o * 97);
      for (var y = 0; y < n; y++) {
        var fy = y / n * f, y0 = Math.floor(fy), ty = fy - y0; ty = ty * ty * (3 - 2 * ty); var y1 = (y0 + 1) % f;
        for (var x = 0; x < n; x++) {
          var fx = x / n * f, x0 = Math.floor(fx), tx = fx - x0; tx = tx * tx * (3 - 2 * tx); var x1 = (x0 + 1) % f;
          var a = g[y0 * f + x0], b = g[y0 * f + x1], c = g[y1 * f + x0], d = g[y1 * f + x1];
          acc[y * n + x] += amp * (a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty);
        }
      }
    }
    for (var k = 0; k < n * n; k++) out[k * 4 + ch] = Math.max(0, Math.min(255, (acc[k] - 0.12) / 0.86 * 255));
  }
  return tiled(out, n);
}
function cobbleTexture() {
  // rounded stones in jittered rows. R: stone tone, G: joint (0) to crown (1)
  var n = 256, cells = 14, out = new Uint8Array(n * n * 4);
  for (var y = 0; y < n; y++) for (var x = 0; x < n; x++) {
    var px = x / n * cells, py = y / n * cells, cx = Math.floor(px), cy = Math.floor(py), f1 = 9, f2 = 9, id = 0;
    for (var j = -1; j <= 1; j++) for (var i = -1; i <= 1; i++) {
      var gx = (cx + i + cells) % cells, gy = (cy + j + cells) % cells, s = gy * cells + gx;
      var dx = cx + i + 0.5 + (hash(s) - 0.5) * 0.55 + (gy % 2 ? 0.25 : -0.25) - px, dy = cy + j + 0.5 + (hash(s + 500) - 0.5) * 0.35 - py;
      var d = Math.sqrt(dx * dx + dy * dy * 1.25);
      if (d < f1) { f2 = f1; f1 = d; id = s; } else if (d < f2) f2 = d;
    }
    var e = Math.min(1, (f2 - f1) / 0.32), q = (y * n + x) * 4;
    out[q] = 90 + hash(id + 77) * 165; out[q + 1] = 255 * Math.sqrt(e); out[q + 2] = 128; out[q + 3] = 255;
  }
  return tiled(out, n);
}

// ---------- GLSL shared by the world's materials ----------
var W_PARS = [
  'varying vec3 vWp; varying vec3 vWn;',
  'uniform vec4 uExt; uniform sampler2D uMask, uAo, uNoise, uCobble;',
  'uniform float uTime, uDetail, uBake, uGlint, uLit, uWet, uMist, uChop, uCamD, uDirectAo, uAmb;',
  'uniform vec3 uEye, uTop, uHor, uSunW, uSunC, uMistC, uWater; uniform vec4 uAttic;',
  'vec3 lin(vec3 c){ return pow(c, vec3(2.2)); }',
  'vec2 buv(vec2 xz){ return vec2(xz.x - uExt.x, -xz.y - uExt.y) / uExt.zw; }',
  'vec3 skyRefl(vec3 R){ return lin(mix(uHor, uTop, pow(clamp(R.y, 0.0, 1.0), 0.55))); }',
  'float h11(float p){ p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }',
  // how much of [a,b] a pixel of width w centred at x covers: sharp close up, never aliased far off
  'float box(float x, float a, float b, float w){ w = max(w, 1e-4); return clamp((x - a) / w + 0.5, 0.0, 1.0) - clamp((x - b) / w + 0.5, 0.0, 1.0); }',
  // a line of width wd every per metres; fades to its average tone once it gets thinner than pixels
  'float rule(float x, float per, float wd){ float f = fwidth(x); float d = abs(fract(x / per + 0.5) - 0.5) * per; float c = 1.0 - smoothstep(wd * 0.5 - f, wd * 0.5 + f, d); return mix(c, wd / per, smoothstep(0.25, 0.7, f / per)); }'
].join('\n');
// opts: { pars, vpars, vmain, color, normal, light, out } GLSL inserted at the matching points
var patchId = 0;
function patch(mat, o) {
  // three.js caches programs by the text of onBeforeCompile, which is the same for every patch
  var key = 'world-' + (++patchId); mat.customProgramCacheKey = function () { return key; };
  mat.onBeforeCompile = function (sh) {
    Object.keys(U).forEach(function (k) { sh.uniforms[k] = U[k]; });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWp; varying vec3 vWn;\n' + (o.vpars || ''))
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + (o.vbegin || ''))
      .replace('#include <project_vertex>', [
        '#include <project_vertex>',
        'vec4 wq = vec4(transformed, 1.0); vec3 wn = normal;',
        '#ifdef USE_INSTANCING', 'wq = instanceMatrix * wq; wn = mat3(instanceMatrix) * wn;', '#endif',
        'vWp = (modelMatrix * wq).xyz; vWn = normalize(mat3(modelMatrix) * wn);', o.vmain || ''].join('\n'));
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + W_PARS + '\n' + (o.pars || ''))
      .replace('#include <color_fragment>', '#include <color_fragment>\nfloat ao = 1.0;\n' + (o.color || ''))
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + (o.normal || ''))
      .replace('#include <aomap_fragment>', 'reflectedLight.indirectDiffuse *= ao * uAmb; reflectedLight.directDiffuse *= mix(1.0, ao, uDirectAo) * 1.12;')
      .replace('#include <envmap_fragment>', o.out || '')
      .replace('#include <fog_fragment>', [
        '#include <fog_fragment>',
        'if (uMist > 0.001) { float md = uMist * exp(-max(vWp.y, 0.0) / 22.0) * smoothstep(0.15, 0.95, distance(uEye, vWp) / max(uCamD, 1.0));',
        '  gl_FragColor.rgb = mix(gl_FragColor.rgb, uMistC, clamp(md, 0.0, 0.9)); }'].join('\n'));
  };
  return mat;
}

// ---------- the bake: the city seen once from straight above ----------
// Mask, about a metre per pixel:  R roof height   G street, 0 at the kerb to 1 mid-road   B water   A park
// Shade, half that:               R open sky seen from the ground   G nearness of the opposite bank side
function bakeMaterial(body, attrs) {
  return new THREE.ShaderMaterial({
    uniforms: { uExt: U.uExt }, side: THREE.DoubleSide, depthTest: false, depthWrite: false, transparent: true,
    blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    vertexShader: 'uniform vec4 uExt; varying float vA; ' + (attrs || '') + ' void main(){ vec3 p = position; vA = ' + (attrs ? 'aAcross' : 'p.y') + ';' +
      ' gl_Position = vec4((p.x - uExt.x) / uExt.z * 2.0 - 1.0, (-p.z - uExt.y) / uExt.w * 2.0 - 1.0, 0.0, 1.0); }',
    fragmentShader: 'varying float vA; void main(){ gl_FragColor = ' + body + '; }'
  });
}
function streetGeometry() {
  // each street as a ribbon with round joints; widths follow the road class and are approximate
  var HALF = { 1: 4.6, 2: 6.2, 3: 8.6 }, P = [], A = [];
  function v(x, y, a) { P.push(x, 0, -y); A.push(a); }
  M.s.forEach(function (s) {
    var r = ring(s[1]), hw = HALF[s[0]] || 4.6;
    for (var i = 0; i + 1 < r.length; i += 2) {
      var x = r[i], y = r[i + 1];
      for (var k = 0; k < 8; k++) { var a0 = k * Math.PI / 4, a1 = a0 + Math.PI / 4; v(x, y, 0); v(x + Math.cos(a0) * hw, y + Math.sin(a0) * hw, 1); v(x + Math.cos(a1) * hw, y + Math.sin(a1) * hw, 1); }
      if (i + 3 >= r.length) continue;
      var X = r[i + 2], Y = r[i + 3], L = Math.hypot(X - x, Y - y); if (!L) continue;
      var nx = -(Y - y) / L * hw, ny = (X - x) / L * hw;
      v(x + nx, y + ny, 1); v(x - nx, y - ny, -1); v(X - nx, Y - ny, -1); v(x + nx, y + ny, 1); v(X - nx, Y - ny, -1); v(X + nx, Y + ny, 1);
    }
  });
  var g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('aAcross', new THREE.Float32BufferAttribute(A, 1));
  return g;
}
function bakeCity(waterGeo) {
  var cap = renderer.capabilities.maxTextureSize, big = Math.min(cap, PHONE ? 2048 : 4096), small = Math.min(cap, PHONE ? 1024 : 2048);
  function target(n, mip) {
    var t = new THREE.WebGLRenderTarget(n, n, { depthBuffer: false, minFilter: mip ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: !!mip });
    t.texture.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy()); return t;
  }
  var mask = target(big, true), shade = target(small, true), bs = new THREE.Scene(), cam = new THREE.Camera();
  var parkGeo = flatGeo(shapesFrom(M.parks)), stGeo = streetGeometry();
  [[bldMesh.geometry, 'vec4(vA / ' + MAXH.toFixed(1) + ', 0.0, 0.0, 0.0)'], [stGeo, 'vec4(0.0, 1.0 - abs(vA), 0.0, 0.0)', 'attribute float aAcross;'],
   [waterGeo, 'vec4(0.0, 0.0, 1.0, 0.0)'], [parkGeo, 'vec4(0.0, 0.0, 0.0, 1.0)']].forEach(function (q) {
    var m = new THREE.Mesh(q[0], bakeMaterial(q[1], q[2])); m.frustumCulled = false; bs.add(m);
  });
  var oldC = new THREE.Color(), oldA = renderer.getClearAlpha(); renderer.getClearColor(oldC);
  var shadows = renderer.shadowMap.autoUpdate; renderer.shadowMap.autoUpdate = false;
  renderer.setClearColor(0x000000, 0); renderer.setRenderTarget(mask); renderer.clear(); renderer.render(bs, cam);
  // sky visibility: for each of 12 directions, the steepest roofline within 40 m
  var q = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    uniforms: { uMask: { value: mask.texture }, uExt: U.uExt }, depthTest: false, depthWrite: false,
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: ['varying vec2 vUv; uniform sampler2D uMask; uniform vec4 uExt;',
      'void main(){ float sky = 0.0, bank = 0.0, me = texture2D(uMask, vUv).b;',
      ' for (int i = 0; i < 12; i++) { float a = (float(i) + 0.5) * 0.5235988; vec2 d = vec2(cos(a), sin(a)); float s2 = 0.0;',
      '  for (int j = 0; j < 5; j++) { float r = j == 0 ? 2.5 : j == 1 ? 6.0 : j == 2 ? 12.0 : j == 3 ? 22.0 : 38.0;',
      '   vec4 m = texture2D(uMask, vUv + d * r / uExt.zw); float h = m.r * ' + MAXH.toFixed(1) + '; s2 = max(s2, h * h / (h * h + r * r)); if (j < 3) bank += abs(m.b - me) / 36.0; }',
      '  sky += (1.0 - s2) / 12.0; }',
      ' gl_FragColor = vec4(sky, clamp(bank * 2.0, 0.0, 1.0), 0.0, 1.0); }'].join('\n')
  }));
  q.frustumCulled = false; var qs = new THREE.Scene(); qs.add(q);
  renderer.setRenderTarget(shade); renderer.render(qs, cam); renderer.setRenderTarget(null);
  renderer.setClearColor(oldC, oldA); renderer.shadowMap.autoUpdate = shadows;
  U.uMask.value = mask.texture; U.uAo.value = shade.texture;
  parkGeo.dispose(); stGeo.dispose(); q.geometry.dispose();
}

// ---------- ground ----------
var GROUND_COLOR = [
  'vec2 gp = buv(vWp.xz); vec4 gm = texture2D(uMask, gp); vec4 ga = texture2D(uAo, gp);',
  'vec4 n0 = texture2D(uNoise, vWp.xz / 410.0), n1 = texture2D(uNoise, vWp.xz / 61.0), n2 = texture2D(uNoise, vWp.zx / 11.0);',
  'float px = max(fwidth(vWp.x), fwidth(vWp.z)), near = uDetail * (1.0 - smoothstep(0.35, 1.3, px));',
  'float open = smoothstep(0.45, 0.8, ga.r);',
  // yards and lanes are trodden earth, open ground is worn paving
  'vec3 g = mix(lin(vec3(0.70, 0.60, 0.43)), lin(vec3(0.83, 0.765, 0.62)), open);',
  'float st = gm.g, road = smoothstep(0.02, 0.16, st);',
  'vec3 stone = lin(vec3(0.70, 0.665, 0.59));',
  'vec3 cob = texture2D(uCobble, vWp.xz / 9.0).rgb;',
  'stone *= mix(1.0, (0.72 + 0.42 * cob.r) * (0.55 + 0.5 * cob.g), near);',
  // two worn tracks and a dusty crown
  'stone *= 1.0 + 0.10 * (n1.r - 0.5) - 0.13 * box(st, 0.42, 0.62, 0.12) * (0.4 + n1.g);',
  'g = mix(g, stone, road);',
  // flagstones between the kerb and the house fronts
  'float o = 3.4; float wall = max(max(texture2D(uMask, gp + vec2(o, 0.0) / uExt.zw).r, texture2D(uMask, gp - vec2(o, 0.0) / uExt.zw).r), max(texture2D(uMask, gp + vec2(0.0, o) / uExt.zw).r, texture2D(uMask, gp - vec2(0.0, o) / uExt.zw).r));',
  'float walk = smoothstep(0.0, 0.06, wall) * smoothstep(0.40, 0.62, ga.r + 0.25 * road);',
  'float joints = max(rule(vWp.x, 1.5, 0.09), rule(vWp.z, 1.5, 0.09));',
  'g = mix(g, lin(vec3(0.885, 0.84, 0.735)) * (1.0 - 0.3 * joints * near), walk * 0.7);',
  // granite along the water
  'float quay = smoothstep(0.10, 0.34, ga.g) * (1.0 - gm.b); g = mix(g, lin(vec3(0.735, 0.665, 0.60)) * (1.0 - 0.25 * joints * near), quay * 0.75);',
  // parks: rough grass, worn at the edges
  'float park = smoothstep(0.35, 0.75, gm.a + (n2.r - 0.5) * 0.3) * (1.0 - road * 0.85);',
  'vec3 grass = mix(lin(vec3(0.47, 0.52, 0.295)), lin(vec3(0.60, 0.61, 0.36)), n1.b) * (0.86 + 0.28 * n2.g);',
  'g = mix(g, grass, park);',
  'g *= (0.82 + 0.36 * n0.g) * (0.90 + 0.20 * n1.a) * mix(1.0, 0.86 + 0.28 * n2.b, near);',
  'float puddle = uWet * smoothstep(0.52, 0.66, n1.g * 0.6 + n2.a * 0.4) * (1.0 - park);',
  'g *= mix(1.0, 0.5, uWet);',
  'diffuseColor.rgb = g; ao = mix(1.0, pow(clamp(ga.r, 0.0, 1.0), 0.65) * 0.85 + 0.15, uBake);'
].join('\n');
var GROUND_OUT = 'if (uWet > 0.01) { vec3 gv = normalize(uEye - vWp); outgoingLight = mix(outgoingLight, skyRefl(reflect(-gv, vec3(0.0, 1.0, 0.0))), puddle * 0.42 + uWet * 0.05); }';

function buildGround() {
  var landGeo = flatGeo(shapesFrom(M.land), EMB);
  var top = patch(new THREE.MeshLambertMaterial({ color: 0xffffff }), { color: GROUND_COLOR, out: GROUND_OUT });
  // the embankment: courses of granite, dark and wet at the waterline
  var quay = patch(new THREE.MeshLambertMaterial({ color: 0xffffff }), { color: [
    'float along = abs(vWn.x) > abs(vWn.z) ? vWp.z : vWp.x; vec4 qn = texture2D(uNoise, vec2(along, vWp.y * 3.0) / 17.0);',
    'float row = floor((vWp.y + 3.2) / 0.62); float cut = max(rule(vWp.y + 3.2, 0.62, 0.07), rule(along + row * 0.9, 1.9, 0.07));',
    'diffuseColor.rgb = lin(vec3(0.64, 0.565, 0.51)) * (0.75 + 0.5 * qn.r) * (1.0 - 0.45 * cut * uDetail);',
    'float damp = 1.0 - smoothstep(-2.5, -1.3, vWp.y + (qn.g - 0.5) * 0.7); diffuseColor.rgb = mix(diffuseColor.rgb, lin(vec3(0.24, 0.25, 0.20)), damp * 0.85) * mix(1.0, 0.6, uWet);',
    'ao = mix(0.55, 1.0, smoothstep(-3.0, 0.0, vWp.y));'].join('\n') });
  landMesh = new THREE.Mesh(landGeo, [top, quay]); landMesh.position.y = -EMB; landMesh.receiveShadow = true; scene.add(landMesh);

  var waterGeo = flatGeo(shapesFrom(M.water));
  waterMesh = new THREE.Mesh(waterGeo, waterMaterial()); waterMesh.position.y = -EMB + 0.6; waterMesh.receiveShadow = true; scene.add(waterMesh);

  // beyond the surveyed area the city simply goes on: a plain surround fading into the haze
  var B = 40000, outer = new THREE.Shape([new THREE.Vector2(EXT[0] - B, EXT[1] - B), new THREE.Vector2(EXT[2] + B, EXT[1] - B), new THREE.Vector2(EXT[2] + B, EXT[3] + B), new THREE.Vector2(EXT[0] - B, EXT[3] + B)]);
  outer.holes.push(new THREE.Path([new THREE.Vector2(EXT[0], EXT[1]), new THREE.Vector2(EXT[0], EXT[3]), new THREE.Vector2(EXT[2], EXT[3]), new THREE.Vector2(EXT[2], EXT[1])]));
  var surround = new THREE.Mesh(flatGeo([outer]), patch(new THREE.MeshLambertMaterial({ color: lin('#a8966c') }), {
    color: 'diffuseColor.rgb *= 0.8 + 0.4 * texture2D(uNoise, vWp.xz / 1900.0).g; diffuseColor.rgb *= mix(1.0, 0.5, uWet);' }));
  surround.position.y = -0.05; scene.add(surround);

  bridgeMesh = new THREE.Mesh(flatGeo(shapesFrom(M.br), 1.25), patch(new THREE.MeshLambertMaterial({ color: 0xffffff }), { color: [
    'vec4 bn = texture2D(uNoise, vWp.xz / 23.0); float bd = uDetail * (1.0 - smoothstep(0.35, 1.3, max(fwidth(vWp.x), fwidth(vWp.z))));',
    'vec3 bc = texture2D(uCobble, vWp.xz / 9.0).rgb; vec3 deck = lin(vec3(0.60, 0.555, 0.49)) * mix(1.0, (0.72 + 0.42 * bc.r) * (0.55 + 0.5 * bc.g), bd);',
    'diffuseColor.rgb = (vWn.y > 0.5 ? deck : lin(vec3(0.50, 0.44, 0.40))) * (0.8 + 0.4 * bn.r) * mix(1.0, 0.55, uWet);'].join('\n') }));
  bridgeMesh.position.y = -0.9; bridgeMesh.castShadow = bridgeMesh.receiveShadow = true; scene.add(bridgeMesh);
  return waterGeo;
}

// ---------- water ----------
function waterMaterial() {
  return patch(new THREE.MeshLambertMaterial({ color: 0xffffff }), {
    pars: 'vec3 wN;',
    color: [
      'vec2 wp = vWp.xz; float bank = texture2D(uAo, buv(wp)).g;',
      'vec4 s0 = texture2D(uNoise, wp / vec2(900.0, 520.0) + uTime * 0.0012), s1 = texture2D(uNoise, wp / vec2(150.0, 96.0) - uTime * vec2(0.004, 0.002));',
      'diffuseColor.rgb = uWater * (0.80 + 0.26 * s0.r + 0.20 * s1.g) * mix(1.0, 0.5, bank);'].join('\n'),
    normal: [
      'vec4 w1 = texture2D(uNoise, vWp.xz / 34.0 + uTime * vec2(0.011, 0.006)), w2 = texture2D(uNoise, vWp.zx / 13.0 - uTime * vec2(0.012, 0.019)), w3 = texture2D(uNoise, vWp.xz / 170.0 + uTime * vec2(0.003, -0.004));',
      'vec2 sl = ((w1.xy - 0.5) * 0.11 + (w2.xy - 0.5) * 0.10 + (w3.xy - 0.5) * 0.04) * uChop;',
      'wN = normalize(vec3(sl.x, 1.0, sl.y)); normal = normalize((viewMatrix * vec4(wN, 0.0)).xyz);'].join('\n'),
    out: [
      'vec3 wv = normalize(uEye - vWp); vec3 wr = reflect(-wv, wN); wr.y = abs(wr.y);',
      // more reflective than real water, so the sky's colour reads from this high up
      'float fr = 0.20 + 0.80 * pow(1.0 - clamp(dot(wv, wN), 0.0, 1.0), 4.0) + (wN.x + wN.z) * 1.1;',
      'outgoingLight = mix(outgoingLight, skyRefl(wr) * mix(1.0, 0.55, bank), clamp(fr, 0.0, 1.0));',
      'float gl = pow(max(dot(wr, normalize(uSunW)), 0.0), 140.0); outgoingLight += lin(uSunC) * gl * 1.6 * (1.0 - bank);'].join('\n')
  });
}

// ---------- buildings ----------
// Petersburg's sheet-iron roofs were painted, mostly red-brown or green, or left grey
var FACADE_HEX = ['#d9b35a', '#e0c070', '#e6cf8c', '#dcb861', '#e9dbb2', '#cf9f74', '#d6ab8e', '#c2bca0', '#b0b89e', '#e4c67c', '#d9bd8e', '#cbb07c'];
var ROOF_HEX = ['#96594a', '#8a5144', '#a06552', '#7f4f42', '#6f7f68', '#7d8a72', '#647562', '#8b877c', '#9a9384', '#78766f'];
var T_ROOF = 0, T_WALL = 1, T_CHURCH = 2, T_CAP = 3;

// The roof ring moved inward by d along each corner's bisector, or null if that folds any edge over.
// The roof's own area must lie to the left of the ring: outer rings run anticlockwise, holes clockwise.
function insetRing(r, d) {
  var n = r.length / 2, nx = [], ny = [], out = [], i, j;
  for (i = 0; i < n; i++) { j = (i + 1) % n; var ex = r[2 * j] - r[2 * i], ey = r[2 * j + 1] - r[2 * i + 1], L = Math.hypot(ex, ey); if (!L) return null; nx.push(-ey / L); ny.push(ex / L); }
  for (i = 0; i < n; i++) {
    j = (i + n - 1) % n; var k = 1 + nx[j] * nx[i] + ny[j] * ny[i]; if (k < 0.15) return null;
    out.push(r[2 * i] + (nx[j] + nx[i]) * d / k, r[2 * i + 1] + (ny[j] + ny[i]) * d / k);
  }
  for (i = 0; i < n; i++) {
    j = (i + 1) % n;
    if ((r[2 * j] - r[2 * i]) * (out[2 * j] - out[2 * i]) + (r[2 * j + 1] - r[2 * i + 1]) * (out[2 * j + 1] - out[2 * i + 1]) <= 0) return null;
  }
  return out;
}
function ringsCross(rings) {
  var E = [], i, j;
  rings.forEach(function (r) { var n = r.length / 2; for (var a = 0; a < n; a++) { var b = (a + 1) % n; E.push([r[2 * a], r[2 * a + 1], r[2 * b], r[2 * b + 1]]); } });
  function side(p, x, y) { return (p[2] - p[0]) * (y - p[1]) - (p[3] - p[1]) * (x - p[0]); }
  for (i = 0; i < E.length; i++) {
    var a = E[i], x0 = Math.min(a[0], a[2]), x1 = Math.max(a[0], a[2]), y0 = Math.min(a[1], a[3]), y1 = Math.max(a[1], a[3]);
    for (j = i + 1; j < E.length; j++) {
      var b = E[j];
      if ((b[0] > x1 && b[2] > x1) || (b[0] < x0 && b[2] < x0) || (b[1] > y1 && b[3] > y1) || (b[1] < y0 && b[3] < y0)) continue;
      if (side(a, b[0], b[1]) * side(a, b[2], b[3]) < 0 && side(b, a[0], a[1]) * side(b, a[2], a[3]) < 0) return true;
    }
  }
  return false;
}
function pitchRoof(rings) {
  var ds = [6, 5, 4, 3, 2, 1.2];
  for (var i = 0; i < ds.length; i++) {
    var o = rings.map(function (r) { return insetRing(r, ds[i]); });
    if (o.indexOf(null) >= 0 || area2(o[0]) <= 0 || ringsCross(o)) continue;
    return { d: ds[i], rings: o };
  }
  return null;
}
function cleanRing(r) { var o = [], n = r.length; for (var i = 0; i < n; i += 2) { var j = (i + n - 2) % n; if (r[i] !== r[j] || r[i + 1] !== r[j + 1]) o.push(r[i], r[i + 1]); } return o; }

var chimneys = [];
function buildBuildings() {
  var P = [], N = [], K = [], F = [], T = [], I = [], nv = 0;
  // F: metres along the wall or eave, its length, wall height or distance up the slope, slope length
  function vert(x, y, z, nx, ny, nz, c, rnd, u, L, h, d, type, floors) {
    P.push(x, y, z); N.push(nx * 127, ny * 127, nz * 127, 0); K.push(c.r * 255, c.g * 255, c.b * 255, rnd * 255);
    F.push(u * 10, Math.min(3276, L) * 10, h * 10, d * 10); T.push(type, floors, 0, 0); return nv++;
  }
  function face(a, b, c, d, flip) { if (flip) I.push(a, c, b, a, d, c); else I.push(a, b, c, a, c, d); }
  var isaac = LMP.isaac, FAC = FACADE_HEX.map(function (h) { return new THREE.Color(h); }), ROOF = ROOF_HEX.map(function (h) { return new THREE.Color(h); });
  var white = new THREE.Color('#ece3cf'), flats = 0;
  M.b.forEach(function (b, bi) {
    var lv = b[0], kind = b[1], outer = cleanRing(ring(b[2])); if (outer.length < 6) return;
    if (area2(outer) < 0) outer = reverseRing(outer);
    var rings = [outer];
    for (var i = 3; i < b.length; i++) { var h = cleanRing(ring(b[i])); if (h.length < 6) continue; if (area2(h) > 0) h = reverseRing(h); rings.push(h); }
    var hgt = lv * 3.7 + 1.2 + hash(bi) * 1.6, floors = Math.max(1, Math.round(lv)), type = T_WALL;
    if (kind === 1) { hgt = Math.max(hgt, 16); type = T_CHURCH; floors = 2; }
    if (isaac && Math.hypot(outer[0] - isaac[0], outer[1] - isaac[1]) < 75) { hgt = 38; type = T_CHURCH; floors = 2; }
    var fc = type === T_CHURCH ? white : FAC[Math.floor(hash(bi + 7) * FAC.length)], rc = ROOF[Math.floor(hash(bi + 13) * ROOF.length)], rnd = hash(bi + 29);
    rings.forEach(function (r) {
      var n = r.length / 2;
      for (var i = 0; i < n; i++) {
        var j = (i + 1) % n, ax = r[2 * i], ay = r[2 * i + 1], bx = r[2 * j], by = r[2 * j + 1], L = Math.hypot(bx - ax, by - ay);
        var nx = (by - ay) / L, nz = (bx - ax) / L;
        var a = vert(ax, 0, -ay, nx, 0, nz, fc, rnd, 0, L, hgt, 0, type, floors), c = vert(bx, 0, -by, nx, 0, nz, fc, rnd, L, L, hgt, 0, type, floors);
        var d = vert(bx, hgt, -by, nx, 0, nz, fc, rnd, L, L, hgt, 0, type, floors), e = vert(ax, hgt, -ay, nx, 0, nz, fc, rnd, 0, L, hgt, 0, type, floors);
        face(a, c, d, e);
      }
    });
    var roof = pitchRoof(rings), capR = roof ? roof.rings : rings, rise = roof ? roof.d * 0.46 : 0; if (!roof) flats++;
    if (roof) {
      var sl = Math.hypot(roof.d, rise), cn = roof.d / sl, sn = rise / sl;
      rings.forEach(function (r, ri) {
        var q = roof.rings[ri], n = r.length / 2;
        for (var i = 0; i < n; i++) {
          var j = (i + 1) % n, ax = r[2 * i], ay = r[2 * i + 1], bx = r[2 * j], by = r[2 * j + 1], L = Math.hypot(bx - ax, by - ay), tx = (bx - ax) / L, ty = (by - ay) / L;
          var nx = ty * sn, nz = tx * sn;
          var uc = function (x, y) { return (x - ax) * tx + (y - ay) * ty; };
          var a = vert(ax, hgt, -ay, nx, cn, nz, rc, rnd, 0, L, 0, sl, T_ROOF, floors), c = vert(bx, hgt, -by, nx, cn, nz, rc, rnd, L, L, 0, sl, T_ROOF, floors);
          var d = vert(q[2 * j], hgt + rise, -q[2 * j + 1], nx, cn, nz, rc, rnd, uc(q[2 * j], q[2 * j + 1]), L, sl, sl, T_ROOF, floors), e = vert(q[2 * i], hgt + rise, -q[2 * i + 1], nx, cn, nz, rc, rnd, uc(q[2 * i], q[2 * i + 1]), L, sl, sl, T_ROOF, floors);
          face(a, c, d, e);
        }
      });
    }
    var contour = toV2(capR[0]), hv = capR.slice(1).map(toV2), tris = THREE.ShapeUtils.triangulateShape(contour, hv), all = contour.concat.apply(contour, hv), base = nv;
    all.forEach(function (v) { vert(v.x, hgt + rise, -v.y, 0, 1, 0, rc, rnd, 0, 0, 0, 0, T_CAP, floors); });
    tris.forEach(function (t) {
      var a = all[t[0]], bb = all[t[1]], c = all[t[2]], up = (bb.x - a.x) * (c.y - a.y) - (bb.y - a.y) * (c.x - a.x) > 0;
      I.push(base + t[0], base + t[up ? 1 : 2], base + t[up ? 2 : 1]);
    });
    // chimneys stand on the ridge; a few per house, more on long ones
    if (type === T_WALL && lv >= 2) {
      var A = area2(outer), nc = Math.max(1, Math.min(8, Math.round(A / 260)));
      for (var k = 0; k < nc; k++) {
        var rr = capR[Math.floor(hash(bi * 3.1 + k) * capR.length)], m = rr.length / 2, s = Math.floor(hash(bi * 7.7 + k * 5.3) * m), s2 = (s + 1) % m, t = 0.2 + 0.6 * hash(bi * 1.9 + k * 11.1);
        var ex = rr[2 * s2] - rr[2 * s], ey = rr[2 * s2 + 1] - rr[2 * s + 1], el = Math.hypot(ex, ey); if (el < 3) continue;
        // half a metre inside the ridge ring
        chimneys.push([rr[2 * s] + ex * t - ey / el * 0.6, rr[2 * s + 1] + ey * t + ex / el * 0.6, hgt + rise, Math.atan2(ey, ex), hash(bi + k * 3.7)]);
      }
    }
  });
  var g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(P), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(N), 4, true));
  g.setAttribute('aCol', new THREE.BufferAttribute(new Uint8Array(K), 4, true));
  g.setAttribute('aFac', new THREE.BufferAttribute(new Int16Array(F), 4));
  g.setAttribute('aMeta', new THREE.BufferAttribute(new Uint8Array(T), 4));
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(I), 1));
  bldMesh = new THREE.Mesh(g, buildingMaterial());
  bldMesh.castShadow = bldMesh.receiveShadow = true; scene.add(bldMesh);
}
function buildingMaterial() {
  return patch(new THREE.MeshLambertMaterial({ color: 0xffffff }), {
    vpars: 'attribute vec4 aCol, aFac, aMeta; varying vec4 vCol, vFac; varying vec2 vMeta;',
    vmain: 'vCol = aCol; vFac = aFac * 0.1; vMeta = aMeta.xy;',
    pars: 'varying vec4 vCol, vFac; varying vec2 vMeta; float gPane, gRoof;',
    color: [
      'vec3 base = lin(vCol.rgb); float seed = floor(vCol.a * 255.0 + 0.5), type = floor(vMeta.x + 0.5); gPane = 0.0; gRoof = 0.0;',
      'float u = vFac.x, fu = fwidth(u);',
      'if (type < 0.5 || type > 2.5) {',
      // --- roofs: painted sheet iron, standing seams down the slope, a ridge that catches light
      '  vec4 r0 = texture2D(uNoise, vWp.xz / 47.0 + seed * 0.13), r1 = texture2D(uNoise, vWp.xz / 9.0);',
      '  base *= 0.80 + 0.26 * r0.r + 0.20 * r1.g; base = mix(base, base * vec3(1.12, 0.88, 0.74), smoothstep(0.55, 0.85, r0.b) * 0.6); gRoof = 1.0;',
      '  if (type < 0.5) { float v = vFac.z, d = vFac.w, fv = fwidth(v);',
      '    base *= 1.0 - 0.24 * uDetail * rule(u, 1.9, 0.16) - 0.10 * uDetail * rule(v, 2.4, 0.14);',
      '    base *= 1.0 - 0.38 * box(v, -1.0, 0.45, fv); base *= 1.0 + 0.30 * box(v, d - 0.4, d + 1.0, fv); }',
      '  else base *= 0.96 - 0.12 * uDetail * max(rule(vWp.x, 2.6, 0.16), rule(vWp.z, 2.6, 0.16));',
      '  base *= mix(1.0, 0.62, uWet);',
      '} else {',
      // --- walls
      '  float L = vFac.y, H = vFac.z, F = floor(vMeta.y + 0.5), y = vWp.y, fy = fwidth(y);',
      '  vec2 outp = buv(vWp.xz + vWn.xz * 2.8); float nb = texture2D(uMask, outp).r * ' + MAXH.toFixed(1) + '; float sky = texture2D(uAo, outp).r;',
      '  ao = mix(mix(1.0, sky, uBake), 1.0, smoothstep(0.0, 1.15, y / H)); ao = ao * 0.9 + 0.1;',
      '  float court = 1.0 - smoothstep(0.30, 0.52, sky);', // enclosed yards are plainer and dirtier than street fronts
      '  float blank = step(1.5, nb);',                     // a neighbour stands against this wall: a bare firewall above its roof
      '  vec4 p0 = texture2D(uNoise, vec2(u + seed * 7.0, y) / 19.0), p1 = texture2D(uNoise, vec2(u, y + seed) / 4.3);',
      '  base = mix(base, lin(vec3(0.66, 0.575, 0.425)), court * 0.45 + blank * 0.4);',
      '  vec3 trim = mix(base, lin(vec3(0.94, 0.905, 0.82)), type > 1.5 ? 0.3 : 0.62 * (1.0 - court * 0.7));',
      '  vec3 w = base * (0.86 + 0.20 * p0.r + 0.10 * p1.g);',
      // soot below the cornice, splash and damp above the pavement
      '  w *= 1.0 - 0.20 * smoothstep(0.5, 0.9, p0.b) * smoothstep(H - 7.0, H, y) - 0.24 * (1.0 - smoothstep(0.6, 3.2, y + p0.g * 1.6));',
      '  if (blank < 0.5) {',
      '    float y0 = 0.9, fh = (H - y0 - 1.1) / F, bay = type > 1.5 ? 5.0 : 2.75, nB = floor((L - 0.8) / bay);',
      '    float yy = (y - y0) / fh, fl = floor(yy), wy = fy / fh, body = box(y, y0, H - 1.1, fy);',
      '    w = mix(w, w * 0.92 * (1.0 - 0.22 * rule(y, 0.62, 0.09) * uDetail), (1.0 - court) * box(yy, -1.0, 1.0, wy));',
      '    if (nB > 0.5) {',
      '      float bw = (L - 0.8) / nB, x = (u - 0.4) / bw, wx = fu / bw, bi = floor(x), inr = step(0.0, x) * step(x, nB);',
      '      float cx = fract(x), cy = fract(yy), id = bi + fl * 53.0 + seed * 311.0, r = h11(id + 0.5);',
      '      float half_ = type > 1.5 ? 0.15 : 0.19, lo = 0.24, hi = type > 1.5 ? 0.82 : 0.74;',
      '      float win = box(cx, 0.5 - half_, 0.5 + half_, wx) * box(cy, lo, hi, wy), frame = box(cx, 0.42 - half_, 0.58 + half_, wx) * box(cy, lo - 0.07, hi + 0.09, wy);',
      '      float far = smoothstep(0.32, 0.8, max(wx, wy)); float mw = 2.0 * half_ * (hi - lo), mf = (2.0 * half_ + 0.16) * (hi - lo + 0.16);',
      '      win = mix(win, mw, far); frame = mix(frame, mf, far) * (1.0 - win);',
      // one carriage gate into the yard on each long street front, and the odd door
      '      float gate = step(16.0, L) * step(abs(bi - floor(nB * fract(seed * 0.37))), 0.1) * step(fl, 0.5) * (1.0 - court) * step(type, 1.5);',
      '      float gx = gate * box(cx, 0.08, 0.92, wx) * box(cy, -0.3, 0.80 - 0.9 * pow(abs(cx - 0.5), 2.0), wy) * (1.0 - far);',
      '      win *= 1.0 - gate; frame *= 1.0 - gate; win *= inr * body * uDetail; frame *= inr * body * uDetail;',
      '      w = mix(w, trim, frame * 0.85);',
      '      vec3 pane = mix(lin(vec3(0.19, 0.21, 0.225)), lin(vec3(0.42, 0.41, 0.37)), r * r * 0.7);',
      '      float bars = max(box(cx, 0.485, 0.515, wx), box(cy, 0.56, 0.585, wy)) * (1.0 - smoothstep(0.04, 0.14, wx)); pane = mix(pane, trim, bars * 0.7);',
      '      w = mix(w, pane, win); gPane = win * (1.0 - bars);',
      '      w = mix(w, lin(vec3(0.12, 0.10, 0.085)), gx * inr);',
      // lamplight and candles: which windows are lit is arbitrary, how many follows the hour
      '      float on = mix(step(1.0 - uLit, h11(id * 1.7 + 9.0)), uLit, far); vec3 lamp = mix(vec3(1.0, 0.50, 0.16), vec3(1.0, 0.72, 0.36), r);',
      '      totalEmissiveRadiance += lamp * on * win * (0.55 + 0.6 * r);',
      // II.6: "one distant attic window on the left bank, flashing as though on fire"
      '      float at = uAttic.w * step(distance(vWp.xz, uAttic.xy), uAttic.z) * step(F - 1.5, fl) * step(abs(bi - floor(nB * 0.5)), 0.1); totalEmissiveRadiance += vec3(3.2, 1.25, 0.35) * at * win;',
      '    }',
      '    w = mix(w, trim * 0.96, box(y, y0 + fh - 0.16, y0 + fh + 0.16, fy) * (1.0 - court) * 0.8);',
      '    w = mix(w, trim, box(y, H - 0.95, H + 1.0, fy) * (1.0 - court * 0.6)); w *= 1.0 - 0.34 * box(y, H - 1.4, H - 0.95, fy);',
      '    w = mix(w, lin(vec3(0.56, 0.52, 0.47)) * (0.8 + 0.4 * p1.r), box(y, -1.0, y0, fy));',
      '  } else w *= 0.9 - 0.14 * rule(y, 0.5, 0.1) * uDetail;',
      '  base = w * mix(1.0, 0.78, uWet);',
      '}',
      'diffuseColor.rgb = base;'].join('\n'),
    out: [
      'vec3 bv = normalize(uEye - vWp);',
      'if (gRoof > 0.5) { float sp = pow(max(dot(normalize(bv + normalize(uSunW)), vWn), 0.0), 22.0); outgoingLight += lin(uSunC) * sp * 0.10 * uGlint; outgoingLight = mix(outgoingLight, skyRefl(reflect(-bv, vWn)), 0.05 + uWet * 0.16); }',
      // panes take a little of the sky. Seen from above they could never mirror a low sun back at you, so the
      // flash is matched by compass direction only: a liberty, like the height of the walker
      'else if (gPane > 0.001) { vec2 br = normalize(reflect(-bv, vWn).xz), bs = normalize(uSunW.xz + 1e-4);',
      '  outgoingLight = mix(outgoingLight, lin(uHor), gPane * 0.10); outgoingLight += lin(uSunC) * vec3(1.0, 0.78, 0.5) * pow(max(dot(br, bs), 0.0), 26.0) * gPane * uGlint * 1.3; }'].join('\n')
  });
}
function buildChimneys() {
  var g = new THREE.BoxGeometry(1.5, 2.6, 0.95); g.translate(0, 1.0, 0);
  chimneyMesh = new THREE.InstancedMesh(g, patch(new THREE.MeshLambertMaterial({ color: 0xffffff }), {
    color: 'float ch = h11(floor(vWp.x * 0.5) + floor(vWp.z * 0.5) * 57.0); diffuseColor.rgb = mix(lin(vec3(0.62, 0.41, 0.33)), lin(vec3(0.80, 0.75, 0.66)), step(0.55, ch)) * (vWn.y > 0.5 ? 0.35 : 1.0) * mix(1.0, 0.7, uWet);' }), chimneys.length);
  var o = new THREE.Object3D();
  chimneys.forEach(function (c, i) { o.position.set(c[0], c[2], -c[1]); o.rotation.y = c[3]; o.scale.set(0.8 + c[4] * 0.9, 0.8 + c[4] * 0.6, 1); o.updateMatrix(); chimneyMesh.setMatrixAt(i, o.matrix); });
  chimneyMesh.frustumCulled = false; chimneyMesh.castShadow = !PHONE; scene.add(chimneyMesh);
}

// ---------- landmarks ----------
var goldMat = new THREE.MeshStandardMaterial({ color: C.gold, metalness: 0.75, roughness: 0.32, emissive: 0x3a2706 });
var whiteMat = new THREE.MeshLambertMaterial({ color: 0xece3cf });
function addAt(mesh, p, y) { mesh.position.set(p[0], y, -p[1]); mesh.castShadow = true; scene.add(mesh); return mesh; }
var ghost;
function buildLandmarks() {
  var p = LMP.isaac;
  addAt(new THREE.Mesh(new THREE.CylinderGeometry(17, 18, 22, 32), whiteMat), p, 38 + 11);
  var dome = new THREE.Mesh(new THREE.SphereGeometry(14.5, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2), goldMat); addAt(dome, p, 60);
  addAt(new THREE.Mesh(new THREE.CylinderGeometry(3, 3.4, 12, 16), goldMat), p, 80);
  addAt(new THREE.Mesh(new THREE.ConeGeometry(1.4, 9, 8), goldMat), p, 90);
  [[-28, -28], [28, -28], [-28, 28], [28, 28]].forEach(function (o) { addAt(new THREE.Mesh(new THREE.SphereGeometry(4, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), goldMat), [p[0] + o[0], p[1] + o[1]], 42); });
  p = LMP.admiralty;
  addAt(new THREE.Mesh(new THREE.BoxGeometry(22, 30, 22), whiteMat), [p[0], p[1] - 70], 15);
  addAt(new THREE.Mesh(new THREE.CylinderGeometry(6, 7, 14, 8), whiteMat), [p[0], p[1] - 70], 37);
  addAt(new THREE.Mesh(new THREE.ConeGeometry(2.6, 30, 8), goldMat), [p[0], p[1] - 70], 59);
  p = LMP.peterpaul;
  addAt(new THREE.Mesh(new THREE.BoxGeometry(14, 42, 14), whiteMat), [p[0] - 62, p[1]], 21);
  addAt(new THREE.Mesh(new THREE.CylinderGeometry(4.5, 6, 16, 8), goldMat), [p[0] - 62, p[1]], 50);
  addAt(new THREE.Mesh(new THREE.ConeGeometry(2.2, 64, 8), goldMat), [p[0] - 62, p[1]], 90);
  // the vanished Church of the Assumption on the Hay Market, drawn as a ghost
  p = LMP.assumption;
  var gm = new THREE.MeshLambertMaterial({ color: 0xf2ead8, transparent: true, opacity: 0.55, depthWrite: false });
  var gg = new THREE.MeshLambertMaterial({ color: C.gold, transparent: true, opacity: 0.6, depthWrite: false });
  ghost = new THREE.Group();
  var body = new THREE.Mesh(new THREE.BoxGeometry(34, 16, 26), gm); body.position.set(0, 8, 0); ghost.add(body);
  var bel = new THREE.Mesh(new THREE.BoxGeometry(10, 34, 10), gm); bel.position.set(-24, 17, 0); ghost.add(bel);
  var spire = new THREE.Mesh(new THREE.ConeGeometry(3, 14, 8), gg); spire.position.set(-24, 41, 0); ghost.add(spire);
  [[0, 0, 7], [-9, -7, 4.5], [9, -7, 4.5], [-9, 7, 4.5], [9, 7, 4.5]].forEach(function (d) {
    var dr = new THREE.Mesh(new THREE.CylinderGeometry(d[2] * 0.8, d[2] * 0.8, d[2] * 1.4, 12), gm); dr.position.set(d[0], 16 + d[2] * 0.7, d[1]); ghost.add(dr);
    var dm = new THREE.Mesh(new THREE.SphereGeometry(d[2], 14, 10), gg); dm.position.set(d[0], 16 + d[2] * 1.4 + d[2] * 0.5, d[1]); ghost.add(dm);
  });
  ghost.position.set(p[0], 0, -p[1]); ghost.rotation.y = 0.62; scene.add(ghost);
}


// ---------- hooks for the app ----------
function buildCity() {
  U.uNoise.value = noiseTexture(); U.uCobble.value = cobbleTexture();
  buildBuildings(); var waterGeo = buildGround(); bakeCity(waterGeo); buildChimneys();
}
// today's buildings step aside while the 1868 plan is on; the baked shade under them goes too
function cityLayers(on) {
  [bldMesh, chimneyMesh, treeMesh].forEach(function (m) { if (m) m.visible = on; }); U.uBake.value = on ? 1 : 0;
}
var litShare = [[-2, 0], [-4, 0.10], [-6.5, 0.24], [-9, 0.24]];
function cityLight(st, k, dir) {
  U.uSunW.value.copy(dir); U.uSunC.value.copy(k.sun);
  U.uGlint.value = Math.max(0, Math.min(1, (st.el + 3) / 4)) * Math.max(0.25, Math.min(1, (22 - st.el) / 14));
  var e = st.el, s = 0;
  for (var i = 1; i < litShare.length; i++) if (e <= litShare[i][0]) s = litShare[i][1]; else { var a = litShare[i - 1], b = litShare[i]; if (e < a[0]) s = a[1] + (b[1] - a[1]) * (e - a[0]) / (b[0] - a[0]); break; }
  U.uLit.value = s;
}
function cityFrame(now, camD) { if (!REDUCED) U.uTime.value = now / 1000 % 10000; U.uCamD.value = camD; }
