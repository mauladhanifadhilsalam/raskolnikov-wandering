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
  uWet: { value: 0 }, uMist: { value: 0 }, uMistC: { value: new THREE.Color('#cfd3cb') }, uChop: { value: 1 }, uGust: { value: 1 }, uShine: { value: 0 },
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
  'uniform float uTime, uDetail, uBake, uGlint, uLit, uWet, uMist, uChop, uCamD, uDirectAo, uAmb, uGust, uShine;',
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
// Mask, about a metre per pixel:  R roof height   G street, 0 at the kerb to 1 mid-road   B water   A green, 1 garden, 0.6 meadow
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
  var parkGeo = flatGeo(shapesFrom(M.parks)), meadGeo = flatGeo(shapesFrom(M.mead)), stGeo = streetGeometry();
  var tall = 'vec4(vA / ' + MAXH.toFixed(1) + ', 0.0, 0.0, 0.0)';
  bldMesh.children.map(function (m) { return [m.geometry, tall]; }).concat([[lmStone.geometry, tall], [stGeo, 'vec4(0.0, 1.0 - abs(vA), 0.0, 0.0)', 'attribute float aAcross;'],
   [waterGeo, 'vec4(0.0, 0.0, 1.0, 0.0)'], [parkGeo, 'vec4(0.0, 0.0, 0.0, 1.0)'], [meadGeo, 'vec4(0.0, 0.0, 0.0, 0.6)']]).forEach(function (q) {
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
  parkGeo.dispose(); meadGeo.dispose(); stGeo.dispose(); q.geometry.dispose();
}

// ---------- ground ----------
var GROUND_COLOR = [
  'vec2 gp = buv(vWp.xz); vec4 gm = texture2D(uMask, gp); vec4 ga = texture2D(uAo, gp);',
  'vec4 n0 = texture2D(uNoise, vWp.xz / 410.0), n1 = texture2D(uNoise, vWp.xz / 61.0), n2 = texture2D(uNoise, vWp.zx / 11.0);',
  'float px = max(fwidth(vWp.x), fwidth(vWp.z)), near = uDetail * (1.0 - smoothstep(0.35, 1.3, px));',
  'float open = smoothstep(0.45, 0.8, ga.r);',
  // yards and lanes are trodden earth, open ground is worn paving
  'vec3 g = mix(lin(vec3(0.625, 0.55, 0.425)), lin(vec3(0.70, 0.655, 0.565)), open);',
  'float st = gm.g, road = smoothstep(0.02, 0.16, st);',
  'vec3 stone = lin(vec3(0.655, 0.63, 0.57));',
  'vec3 cob = texture2D(uCobble, vWp.xz / 9.0).rgb;',
  'stone *= mix(1.0, (0.72 + 0.42 * cob.r) * (0.55 + 0.5 * cob.g), near);',
  // two worn tracks and a dusty crown
  'stone *= 1.0 + 0.10 * (n1.r - 0.5) - 0.13 * box(st, 0.42, 0.62, 0.12) * (0.4 + n1.g);',
  'g *= mix(1.0, (0.80 + 0.30 * cob.r) * (0.72 + 0.32 * cob.g), near * open * 0.8); g *= 1.0 - 0.16 * smoothstep(0.45, 0.75, n1.g) * open;',
  'g = mix(g, stone, road);',
  // flagstones between the kerb and the house fronts
  'float o = 3.4; float wall = max(max(texture2D(uMask, gp + vec2(o, 0.0) / uExt.zw).r, texture2D(uMask, gp - vec2(o, 0.0) / uExt.zw).r), max(texture2D(uMask, gp + vec2(0.0, o) / uExt.zw).r, texture2D(uMask, gp - vec2(0.0, o) / uExt.zw).r));',
  'float walk = smoothstep(0.0, 0.06, wall) * smoothstep(0.40, 0.62, ga.r + 0.25 * road);',
  'float joints = max(rule(vWp.x, 1.5, 0.09), rule(vWp.z, 1.5, 0.09));',
  'g = mix(g, lin(vec3(0.80, 0.765, 0.685)) * (1.0 - 0.3 * joints * near), walk * 0.7);',
  // granite along the water
  'float quay = smoothstep(0.10, 0.34, ga.g) * (1.0 - gm.b); g = mix(g, lin(vec3(0.735, 0.665, 0.60)) * (1.0 - 0.25 * joints * near), quay * 0.75);',
  // parks: rough grass, worn at the edges
  'float park = smoothstep(0.24, 0.5, gm.a + (n2.r - 0.5) * 0.24) * (1.0 - road * 0.85);',
  'vec3 grass = mix(lin(vec3(0.47, 0.52, 0.295)), lin(vec3(0.60, 0.61, 0.36)), n1.b) * (0.86 + 0.28 * n2.g);',
  'grass = mix(lin(vec3(0.655, 0.625, 0.40)) * (0.8 + 0.4 * n2.g), grass, smoothstep(0.65, 0.95, gm.a));',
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

// ---------- tiles: only the parts of the city in view are drawn ----------
var TILE = 900;
function tileKey(x, y) { return Math.floor(x / TILE) + ',' + Math.floor(y / TILE); }
function tileSphere(key) { var k = key.split(','); return new THREE.Sphere(new THREE.Vector3((+k[0] + 0.5) * TILE, 15, -(+k[1] + 0.5) * TILE), TILE * 1.1); }
// one instanced mesh per tile; three.js culls by the geometry's sphere, so each tile gets its own copy of that
function instanced(geo, mat, list, place) {
  var by = {}, grp = new THREE.Group(), o = new THREE.Object3D();
  list.forEach(function (t, i) { var k = tileKey(t[0], t[1]); (by[k] = by[k] || []).push(i); });
  Object.keys(by).forEach(function (k) {
    var g = new THREE.BufferGeometry(); Object.keys(geo.attributes).forEach(function (n) { g.setAttribute(n, geo.attributes[n]); }); if (geo.index) g.setIndex(geo.index);
    g.boundingSphere = tileSphere(k); var m = new THREE.InstancedMesh(g, mat, by[k].length);
    by[k].forEach(function (i, j) { o.rotation.set(0, 0, 0); place(list[i], o, i); o.updateMatrix(); m.setMatrixAt(j, o.matrix); }); grp.add(m);
  });
  scene.add(grp); return grp;
}

// ---------- buildings ----------
// Petersburg's sheet-iron roofs were painted, mostly red-brown or green, or left grey
var FACADE_HEX = ['#d9b35a', '#e0c070', '#e6cf8c', '#dcb861', '#e9dbb2', '#cf9f74', '#d6ab8e', '#c2bca0', '#b0b89e', '#e4c67c', '#d9bd8e', '#cbb07c'];
var ROOF_HEX = ['#96594a', '#8a5144', '#a06552', '#7f4f42', '#6f7f68', '#7d8a72', '#647562', '#8b877c', '#9a9384', '#78766f'];
var T_ROOF = 0, T_WALL = 1, T_CHURCH = 2, T_CAP = 3, T_FORT = 4;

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
  var P = [], N = [], K = [], F = [], T = [], I = null, tiles = {}, nv = 0;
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
    var tk = tileKey(outer[0], outer[1]); I = tiles[tk] = tiles[tk] || [];
    var rings = [outer];
    for (var i = 3; i < b.length; i++) { var h = cleanRing(ring(b[i])); if (h.length < 6) continue; if (area2(h) > 0) h = reverseRing(h); rings.push(h); }
    var hgt = lv * 3.7 + 1.2 + hash(bi) * 1.6, floors = Math.max(1, Math.round(lv)), type = T_WALL;
    if (kind === 1) { hgt = Math.max(hgt, 16); type = T_CHURCH; floors = 2; }
    if (inRing(isaac[0], isaac[1], outer)) return; // buildLandmarks() models St Isaac's
    if (area2(outer) > 1e5 && inRing(LMP.peterpaul[0], LMP.peterpaul[1], outer)) { hgt = 11; type = T_FORT; } // the fortress curtain wall, not a tenement
    var fc = type === T_CHURCH ? white : type === T_FORT ? new THREE.Color('#a87a64') : FAC[Math.floor(hash(bi + 7) * FAC.length)], rc = ROOF[Math.floor(hash(bi + 13) * ROOF.length)], rnd = hash(bi + 29);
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
  var at = {
    position: new THREE.BufferAttribute(new Float32Array(P), 3), normal: new THREE.BufferAttribute(new Int8Array(N), 4, true),
    aCol: new THREE.BufferAttribute(new Uint8Array(K), 4, true), aFac: new THREE.BufferAttribute(new Int16Array(F), 4), aMeta: new THREE.BufferAttribute(new Uint8Array(T), 4)
  }, mat = buildingMaterial();
  bldMesh = new THREE.Group();
  Object.keys(tiles).forEach(function (k) {
    var g = new THREE.BufferGeometry(); Object.keys(at).forEach(function (n) { g.setAttribute(n, at[n]); });
    g.setIndex(new THREE.BufferAttribute(new Uint32Array(tiles[k]), 1)); g.boundingSphere = tileSphere(k);
    var m = new THREE.Mesh(g, mat); m.castShadow = m.receiveShadow = true; bldMesh.add(m);
  });
  scene.add(bldMesh);
}
function buildingMaterial() {
  return patch(new THREE.MeshLambertMaterial({ color: 0xffffff }), {
    vpars: 'attribute vec4 aCol, aFac, aMeta; varying vec4 vCol, vFac; varying vec2 vMeta;',
    vmain: 'vCol = aCol; vFac = aFac * 0.1; vMeta = aMeta.xy;',
    pars: 'varying vec4 vCol, vFac; varying vec2 vMeta; float gPane, gRoof;',
    color: [
      'vec3 base = lin(vCol.rgb); float seed = floor(vCol.a * 255.0 + 0.5), type = floor(vMeta.x + 0.5); gPane = 0.0; gRoof = 0.0;',
      'float u = vFac.x, fu = fwidth(u);',
      'if (type < 0.5 || (type > 2.5 && type < 3.5)) {',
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
      '  float blank = max(step(1.5, nb), step(3.5, type));',                     // a neighbour stands against this wall: a bare firewall above its roof
      '  vec4 p0 = texture2D(uNoise, vec2(u + seed * 7.0, y) / 19.0), p1 = texture2D(uNoise, vec2(u, y + seed) / 4.3);',
      '  base = mix(base, lin(vec3(0.66, 0.575, 0.425)), court * 0.45 + blank * 0.4 * step(type, 3.5));',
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
  var mat = patch(new THREE.MeshLambertMaterial({ color: 0xffffff }), {
    color: 'float ch = h11(floor(vWp.x * 0.5) + floor(vWp.z * 0.5) * 57.0); diffuseColor.rgb = mix(lin(vec3(0.62, 0.41, 0.33)), lin(vec3(0.80, 0.75, 0.66)), step(0.55, ch)) * (vWn.y > 0.5 ? 0.35 : 1.0) * mix(1.0, 0.7, uWet);' });
  chimneyMesh = instanced(g, mat, chimneys, function (c, o) { o.position.set(c[0], c[2], -c[1]); o.rotation.y = c[3]; o.scale.set(0.8 + c[4] * 0.9, 0.8 + c[4] * 0.6, 1); });
  chimneyMesh.children.forEach(function (m) { m.castShadow = !PHONE; });
}

// ---------- landmarks ----------
// Overall heights are published figures: St Isaac's 101.5 m (dome 25.8 m across, 48 portico columns
// of 17 m), the fortress cathedral 122.5 m, the Admiralty 72.5 m with a 23 m spire. The tiers in
// between are drawn by eye. Positions and axes come from the OpenStreetMap footprints.
var LM_TOP = {}; // where each label hangs
function rectOf(r) { // smallest enclosing rectangle: centre and angle of its first side
  var best = null, n = r.length / 2;
  for (var i = 0; i < n; i++) {
    var j = (i + 1) % n, t = Math.atan2(r[2 * j + 1] - r[2 * i + 1], r[2 * j] - r[2 * i]), c = Math.cos(t), s = Math.sin(t), a = 1e9, b = -1e9, e = 1e9, f = -1e9;
    for (var k = 0; k < n; k++) { var u = r[2 * k] * c + r[2 * k + 1] * s, v = -r[2 * k] * s + r[2 * k + 1] * c; a = Math.min(a, u); b = Math.max(b, u); e = Math.min(e, v); f = Math.max(f, v); }
    if (!best || (b - a) * (f - e) < best.A) { var U0 = (a + b) / 2, V0 = (e + f) / 2; best = { A: (b - a) * (f - e), t: t, x: U0 * c - V0 * s, y: U0 * s + V0 * c, w: b - a, h: f - e }; }
  }
  return best;
}
function inRing(x, y, r) {
  var c = false, n = r.length;
  for (var i = 0, j = n - 2; i < n; j = i, i += 2) if ((r[i + 1] > y) !== (r[j + 1] > y) && x < (r[j] - r[i]) * (y - r[i + 1]) / (r[j + 1] - r[i + 1]) + r[i]) c = !c;
  return c;
}
function Parts() { // collects shapes for one material into a single mesh
  var P = [], N = [], K = [];
  this.tint = new THREE.Color(1, 1, 1);
  this.add = function (g, m) {
    g = g.index ? g.toNonIndexed() : g; g.applyMatrix4(m); var p = g.attributes.position.array, n = g.attributes.normal.array;
    for (var i = 0; i < p.length; i++) { P.push(p[i]); N.push(n[i]); }
    for (i = 0; i < p.length; i += 3) K.push(this.tint.r, this.tint.g, this.tint.b); g.dispose();
  };
  this.mesh = function (mat) {
    var g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(K, 3));
    var m = new THREE.Mesh(g, mat); m.castShadow = m.receiveShadow = true; scene.add(m); return m;
  };
}
function stoneMat() {
  return patch(new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true }), { color: [
    'vec4 sn = texture2D(uNoise, vec2(vWp.x + vWp.z, vWp.y) / 21.0); diffuseColor.rgb *= (0.84 + 0.32 * sn.r) * (vWn.y > 0.7 ? 0.7 : 1.0) * mix(1.0, 0.75, uWet);',
    'ao = mix(0.6, 1.0, smoothstep(0.0, 14.0, vWp.y));'].join('\n') });
}
function goldMat() {
  // gilding: mostly a warm mirror of the scene's own sky, so it is dull at dawn and blazes at noon
  return patch(new THREE.MeshLambertMaterial({ color: lin('#c98f2c') }), { out: [
    'vec3 gv = normalize(uEye - vWp), gr = reflect(-gv, normalize(vWn)); outgoingLight = mix(outgoingLight, skyRefl(gr) * vec3(1.35, 0.92, 0.36), 0.42);',
    'float gs = max(dot(gr, normalize(uSunW)), 0.0); outgoingLight += lin(uSunC) * vec3(1.0, 0.8, 0.4) * (pow(gs, 60.0) * 2.4 + pow(gs, 6.0) * 0.35) * uShine;'].join('\n') });
}
var ghost, lmStone, lmGold, isaacRing = null;
function buildLandmarks() {
  var st = new Parts(), gd = new Parts(), o = new THREE.Object3D(), base = new THREE.Matrix4();
  // local frame: u along the footprint's first axis, v across it, y up
  function at(x, y, t) { o.position.set(x, 0, -y); o.rotation.set(0, t, 0); o.scale.set(1, 1, 1); o.updateMatrix(); base.copy(o.matrix); }
  function put(to, g, u, y, v, ry) { var m = new THREE.Matrix4().makeRotationY(ry || 0); m.setPosition(u, y, -v); to.add(g, m.premultiply(base)); }
  function box(to, w, h, d, u, y, v) { put(to, new THREE.BoxGeometry(w, h, d), u, y + h / 2, v); }
  function cyl(to, r1, r0, h, u, y, v, n) { put(to, new THREE.CylinderGeometry(r1, r0, h, n || 20), u, y + h / 2, v); }
  function dome(to, r, k, u, y, v) { var g = new THREE.SphereGeometry(r, 24, 10, 0, Math.PI * 2, 0, Math.PI / 2); g.scale(1, k, 1); put(to, g, u, y, v); }
  function pediment(w, h, d, u, y, v, ry) { // a gable: triangular prism, ridge along the portico's depth
    var g = new THREE.CylinderGeometry(1, 1, 1, 3, 1).toNonIndexed(); g.rotateX(-Math.PI / 2); g.translate(0, 0.5, 0); g.scale(w / 1.732, h / 1.5, d);
    g.computeVertexNormals(); put(st, g, u, y, v, ry); // flat faces: the cylinder's own normals would round the gable off
  }
  function footprint(p) { for (var i = 0; i < M.b.length; i++) { var r = ring(M.b[i][2]); if (r.length >= 6 && area2(r) && inRing(p[0], p[1], r)) return r; } return null; }
  var i, k, s, R, GREY = lin('#c9c0ad'), PALE = lin('#ebe2cd'), GRANITE = lin('#8f6a5b'), YELLOW = lin('#dcb45e'), STRAW = lin('#e2c987'), SHADE = lin('#7d7364');

  // St Isaac's: four porticoes, a ringed drum, the great dome, four bell towers
  isaacRing = footprint(LMP.isaac); R = rectOf(isaacRing);
  var long = R.h >= R.w; at(R.x, R.y, long ? R.t : R.t + Math.PI / 2); var W = Math.min(R.w, R.h) - 23, L = Math.max(R.w, R.h) - 23;
  st.tint = GREY; box(st, W, 30, L, 0, 0, 0); box(st, W + 2, 1.6, L + 2, 0, 27, 0); box(st, W - 8, 3.5, L - 8, 0, 30, 0);
  for (s = -1; s <= 1; s += 2) {
    box(st, 11.5, 2.6, 42, s * (W / 2 + 5.75), 0, 0); box(st, 11.5, 4.4, 40, s * (W / 2 + 5.75), 19.6, 0); pediment(40, 7, 11.5, s * (W / 2 + 5.75), 24, 0, Math.PI / 2);
    box(st, 42, 2.6, 11.5, 0, 0, s * (L / 2 + 5.75)); box(st, 40, 4.4, 11.5, 0, 19.6, s * (L / 2 + 5.75)); pediment(40, 7, 11.5, 0, 24, s * (L / 2 + 5.75), 0);
    st.tint = SHADE; box(st, 0.4, 17, 38, s * (W / 2 + 0.1), 2.6, 0); box(st, 38, 17, 0.4, 0, 2.6, s * (L / 2 + 0.1)); st.tint = GRANITE; // the porch wall lies in deep shade behind the columns
    for (i = 0; i < 8; i++) { var q = -17.5 + i * 5; cyl(st, 0.95, 1.1, 17, s * (W / 2 + 10.4), 2.6, q, 8); cyl(st, 0.95, 1.1, 17, s * (W / 2 + 5.2), 2.6, q, 8); cyl(st, 0.95, 1.1, 17, q, 2.6, s * (L / 2 + 10.4), 8); }
    st.tint = GREY;
    for (k = -1; k <= 1; k += 2) { box(st, 9, 12, 9, s * (W / 2 - 7), 30, k * (L / 2 - 9)); cyl(gd, 3.9, 3.9, 1, s * (W / 2 - 7), 42, k * (L / 2 - 9)); dome(gd, 3.9, 1.1, s * (W / 2 - 7), 43, k * (L / 2 - 9)); cyl(gd, 0.12, 0.5, 5, s * (W / 2 - 7), 47, k * (L / 2 - 9), 6); }
  }
  box(st, 31, 7, 31, 0, 33, 0); cyl(st, 11.2, 11.2, 17, 0, 40, 0, 32); st.tint = GRANITE; for (i = 0; i < 24; i++) { var a = i * Math.PI / 12; cyl(st, 0.7, 0.8, 13, Math.cos(a) * 14.2, 41, Math.sin(a) * 14.2, 6); } st.tint = GREY;
  cyl(st, 15.4, 15.4, 1.6, 0, 54, 0, 32); cyl(st, 12.4, 12.4, 9, 0, 55.6, 0, 32); cyl(st, 13.4, 13.4, 1.2, 0, 64.4, 0, 32);
  dome(gd, 12.9, 1.16, 0, 65.6, 0); cyl(gd, 2.7, 3.1, 8, 0, 80, 0, 12); dome(gd, 2.9, 1.1, 0, 88, 0); cyl(gd, 0.2, 0.9, 10.3, 0, 91.2, 0, 6);
  LM_TOP.isaac = [R.x, R.y, 106];

  // the Admiralty: gate tower, open colonnade, gilt cupola and needle
  R = rectOf(footprint(LMP.admiralty)); var w2 = R.w >= R.h, at2 = w2 ? R.t : R.t + Math.PI / 2, dep = Math.min(R.w, R.h) / 2 - 12;
  var nx = Math.sin(at2), ny = -Math.cos(at2); if (ny > 0) { nx = -nx; ny = -ny; } // the front faces the city, south of the river
  at(R.x + nx * dep, R.y + ny * dep, at2); LM_TOP.admiralty = [R.x + nx * dep, R.y + ny * dep, 77];
  st.tint = YELLOW; box(st, 28, 24, 28, 0, 0, 0); box(st, 12.5, 12, 12.5, 0, 24, 0); st.tint = SHADE; box(st, 8, 14, 28.6, 0, 0, 0); st.tint = PALE; box(st, 29.5, 1.6, 29.5, 0, 22.4, 0); box(st, 29, 0.9, 29, 0, 9, 0);
  for (i = 0; i < 28; i++) { k = Math.floor(i / 7); var g7 = -9.1 + (i % 7) * 2.6, e = [[g7, -9.1], [9.1, g7], [-g7, 9.1], [-9.1, -g7]][k]; cyl(st, 0.55, 0.65, 11, e[0], 24, e[1], 6); }
  box(st, 21, 1.8, 21, 0, 35, 0); st.tint = YELLOW; box(st, 11.5, 6.2, 11.5, 0, 36.8, 0); st.tint = PALE; box(st, 12.4, 0.8, 12.4, 0, 42.4, 0); dome(gd, 6.2, 0.95, 0, 43, 0); cyl(gd, 2.0, 2.4, 2.6, 0, 47.4, 0, 8); cyl(gd, 0.12, 1.7, 21.6, 0, 49.5, 0, 8); box(gd, 2.0, 1.1, 0.5, 0, 71.2, 0);

  // the fortress cathedral: stepped west tower and the needle with its angel
  R = rectOf(footprint2(LMP.peterpaul)); w2 = R.w >= R.h; at2 = w2 ? R.t : R.t + Math.PI / 2; var len = Math.max(R.w, R.h), dx = Math.cos(at2), dy = Math.sin(at2); if (dx > 0) { dx = -dx; dy = -dy; } // the tower is at the west end
  at(R.x + dx * (len / 2 - 8), R.y + dy * (len / 2 - 8), at2); LM_TOP.peterpaul = [R.x + dx * (len / 2 - 8), R.y + dy * (len / 2 - 8), 127];
  st.tint = STRAW; box(st, 19, 25, 25, 0, 0, 0); box(st, 13, 12, 13, 0, 26.2, 0); box(st, 10, 10, 10, 0, 39.3, 0); st.tint = PALE; box(st, 20, 1.2, 26, 0, 25, 0); box(st, 14.2, 1.1, 14.2, 0, 38.2, 0); box(st, 11, 1, 11, 0, 49.3, 0); st.tint = STRAW;
  dome(gd, 5.6, 1.25, 0, 50.3, 0); cyl(gd, 2.3, 2.7, 8, 0, 56.6, 0, 8); dome(gd, 2.7, 0.9, 0, 64.6, 0); cyl(gd, 0.16, 1.7, 51, 0, 66.6, 0, 8); dome(gd, 0.9, 1, 0, 117.6, 0); box(gd, 2.6, 0.7, 0.5, 0, 119, 0); cyl(gd, 0.1, 0.25, 4.3, 0, 118.2, 0, 5);
  at(R.x - dx * len * 0.27, R.y - dy * len * 0.27, at2); cyl(st, 4.2, 4.2, 9, 0, 18, 0, 8); dome(gd, 4.4, 1.05, 0, 27, 0); cyl(gd, 0.1, 0.9, 6, 0, 31, 0, 6);

  lmStone = st.mesh(stoneMat()); lmGold = gd.mesh(goldMat());

  // the vanished Church of the Assumption on the Hay Market, drawn as a ghost
  var p = LMP.assumption;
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
// the cathedral stands inside the fortress ring, so take the smallest footprint around the point
function footprint2(p) {
  var best = null, ba = 1e12;
  M.b.forEach(function (b) { var r = ring(b[2]); if (r.length < 6 || !inRing(p[0], p[1], r)) return; var a = Math.abs(area2(r)); if (a < ba) { ba = a; best = r; } });
  return best;
}

// ---------- trees ----------
// Only in the gardens the 1868 plan confirms. Which tree stands where is invented.
function buildTrees() {
  var budget = PHONE ? 1500 : 4500, polys = M.parks.map(function (p) { return p.map(ring); }).filter(function (p) { return p[0].length >= 6; }), total = 0;
  polys.forEach(function (p) { p.a = Math.abs(area2(p[0])); for (var i = 1; i < p.length; i++) p.a -= Math.abs(area2(p[i])); total += p.a; });
  // building footprints on a coarse grid, so no tree grows through a roof
  var cell = 60, grid = {};
  M.b.forEach(function (b) {
    var r = ring(b[2]), x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (var i = 0; i < r.length; i += 2) { x0 = Math.min(x0, r[i]); x1 = Math.max(x1, r[i]); y0 = Math.min(y0, r[i + 1]); y1 = Math.max(y1, r[i + 1]); }
    if ((x1 - x0) * (y1 - y0) > 150000) return; // the fortress ring encloses its own gardens
    for (var gx = Math.floor((x0 - 4) / cell); gx <= Math.floor((x1 + 4) / cell); gx++) for (var gy = Math.floor((y0 - 4) / cell); gy <= Math.floor((y1 + 4) / cell); gy++) (grid[gx + ',' + gy] = grid[gx + ',' + gy] || []).push(r);
  });
  function built(x, y) { var l = grid[Math.floor(x / cell) + ',' + Math.floor(y / cell)]; if (!l) return false; for (var i = 0; i < l.length; i++) if (inRing(x, y, l[i]) || inRing(x + 3.5, y, l[i]) || inRing(x - 3.5, y, l[i]) || inRing(x, y + 3.5, l[i]) || inRing(x, y - 3.5, l[i])) return true; return false; }
  var step = Math.sqrt(total / budget) * 0.98, spots = [], seed = 0;
  polys.forEach(function (p) {
    var r = p[0], x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9, i;
    for (i = 0; i < r.length; i += 2) { x0 = Math.min(x0, r[i]); x1 = Math.max(x1, r[i]); y0 = Math.min(y0, r[i + 1]); y1 = Math.max(y1, r[i + 1]); }
    // long thin strips are avenues: a closer grid, or most of it would miss them
    var s = p.a / Math.max(x1 - x0, y1 - y0) < 26 ? Math.min(step, 8) : step;
    for (var y = y0 + s / 2; y < y1; y += s) for (var x = x0 + s / 2; x < x1; x += s) {
      seed++; var X = x + (hash(seed) - 0.5) * s * 0.8, Y = y + (hash(seed + 0.37) - 0.5) * s * 0.8;
      if (!inRing(X, Y, r) || built(X, Y)) continue;
      for (i = 1; i < p.length; i++) if (inRing(X, Y, p[i])) break; if (i < p.length) continue;
      spots.push([X, Y, hash(seed + 0.71)]);
    }
  });
  var crown = new THREE.IcosahedronGeometry(1, PHONE ? 0 : 1), q = crown.attributes.position, i;
  for (i = 0; i < q.count; i++) { var k = 0.86 + 0.3 * hash(Math.round(q.getX(i) * 50) * 3.1 + Math.round(q.getY(i) * 50) * 7.7 + Math.round(q.getZ(i) * 50)); q.setXYZ(i, q.getX(i) * k, q.getY(i) * k, q.getZ(i) * k); }
  crown.computeVertexNormals();
  var mat = patch(new THREE.MeshLambertMaterial({ color: 0xffffff }), {
    vpars: 'varying float vTone, vUp; uniform float uTime, uGust;',
    vbegin: 'float tid = instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.71; vTone = fract(sin(tid) * 43.7); vUp = position.y; transformed.x += (sin(uTime * 1.7 + tid) * 0.05 + sin(uTime * 4.1 + tid * 1.9) * 0.03) * uGust * (1.0 + position.y);',
    pars: 'varying float vTone, vUp;',
    color: 'vec4 tn = texture2D(uNoise, (vWp.xz + vWp.y) / 6.5); diffuseColor.rgb = mix(lin(vec3(0.335, 0.385, 0.225)), lin(vec3(0.53, 0.53, 0.31)), vTone * 0.75 + tn.r * 0.35) * (0.72 + 0.5 * tn.g) * mix(1.0, 0.7, uWet); ao = 0.42 + 0.58 * smoothstep(-0.9, 0.7, vUp);' });
  treeMesh = instanced(crown, mat, spots, function (t, o, i) { var r = 2.6 + t[2] * 2.3, h = r * (1.05 + 0.5 * hash(i)); o.position.set(t[0], h * 0.95 + 1.6, -t[1]); o.rotation.y = t[2] * 40; o.scale.set(r, h, r); });
  treeMesh.children.forEach(function (m) { m.castShadow = !PHONE; m.receiveShadow = true; });
}

// ---------- hooks for the app ----------
function buildCity() {
  U.uNoise.value = noiseTexture(); U.uCobble.value = cobbleTexture();
  buildLandmarks(); buildBuildings(); var waterGeo = buildGround(); bakeCity(waterGeo); buildChimneys(); buildTrees(); buildWeather();
}
// today's buildings step aside while the 1868 plan is on; the baked shade under them goes too
function cityLayers(on) {
  [bldMesh, chimneyMesh, treeMesh].forEach(function (m) { if (m) m.visible = on; }); U.uBake.value = on ? 1 : 0;
}
// for slow devices: every other tree and chimney, and neither casts a shadow
function thinCity() {
  [chimneyMesh, treeMesh].forEach(function (g) { g.children.forEach(function (m) {
    var a = m.instanceMatrix.array, n = Math.ceil(m.count / 2);
    for (var i = 1; i < n; i++) a.copyWithin(i * 16, i * 32, i * 32 + 16);
    m.count = n; m.castShadow = false; m.instanceMatrix.needsUpdate = true;
  }); });
}

// ---------- weather ----------
// A scene has weather only where the novel gives it some; its "air" field in data/story.json holds the
// kind and the verified quotation. Everything else gets the plain computed sky.
var AIR0 = { near: 1, far: 1, wet: 0, rain: 0, mist: 0, storm: 0, blue: 0, gust: 1, chop: 1, shine: 1, attic: 0, lit: 0 };
var AIRS = {
  //        haze                    sky colours pulled toward                              light
  dust:  { near: 0.35, far: 0.72, top: ['#b9b08e', 0.5], hor: ['#e6cd96', 0.55], fog: ['#e0c98f', 0.7], si: 1.0, hi: 1.02 },
  clear: { near: 1.5, far: 1.4, blue: 1, shine: 1.7, top: ['#6a97bf', 0.7], hor: ['#dbe3dc', 0.6], fog: ['#dcdfcf', 0.6], si: 1.14, hi: 1.02 },
  pink:  { attic: 1, chop: 0.6, top: ['#a27f97', 0.55], hor: ['#ee9585', 0.75], fog: ['#c08a86', 0.5], si: 1.3, hi: 0.95 },
  storm: { near: 0.3, far: 0.7, wet: 1, rain: 1, storm: 1, gust: 3, chop: 2, top: ['#1b2230', 0.8], hor: ['#39414f', 0.8], fog: ['#2b323f', 0.8], si: 0.2, hi: 1.25 },
  rain:  { near: 0.3, far: 0.72, wet: 1, rain: 0.75, gust: 2, chop: 1.6, top: ['#1f2734', 0.7], hor: ['#3b4350', 0.7], fog: ['#2f3743', 0.7], si: 0.2, hi: 1.25 },
  wind:  { near: 0.7, far: 0.9, wet: 0.85, gust: 5, chop: 3, top: ['#222b3b', 0.5], hor: ['#434b5c', 0.5], fog: ['#343c4b', 0.5], si: 0.4, hi: 1.2 },
  mist:  { near: 0.1, far: 0.62, mist: 0.9, wet: 0.7, chop: 0.4, gust: 0.4, shine: 0.25, top: ['#c3c9c4', 0.85], hor: ['#d9dbd2', 0.85], fog: ['#d3d6cd', 0.92], si: 0.45, hi: 1.2 },
  fresh: { near: 1.4, far: 1.35, wet: 0.18, blue: 0.45, shine: 1.3, top: ['#7aa6c9', 0.55], hor: ['#f0d9a4', 0.4], fog: ['#dfd8b4', 0.5], si: 1.15, hi: 1.04 }
};
var airNow = AIR0;
// how many windows are lit: none by day, most in the late evening, almost none before dawn
var LIT_HOURS = [[20, 0.20], [22, 0.26], [23, 0.22], [24, 0.13], [25, 0.07], [27, 0.03], [29, 0.03], [30, 0.0]];
function litAt(e, el) {
  var h = +e.t.split(':')[0] + e.t.split(':')[1] / 60; if (h < 12) h += 24;
  var dusk = Math.max(0, Math.min(1, (-el - 0.5) / 5)), s = LIT_HOURS[0][1];
  for (var i = 1; i < LIT_HOURS.length; i++) if (h >= LIT_HOURS[i - 1][0]) { var a = LIT_HOURS[i - 1], b = LIT_HOURS[i]; s = a[1] + (b[1] - a[1]) * Math.min(1, (h - a[0]) / (b[0] - a[0])); }
  return s * dusk;
}
function withAir(k, e, el) {
  var w = e.air && AIRS[e.air.k], air = {}, o = {}, n; for (n in AIR0) air[n] = w && w[n] != null ? w[n] : AIR0[n];
  for (n in k) o[n] = k[n];
  if (e.day !== 99) air.lit = litAt(e, el) * (air.attic ? 0.25 : 1); // on that evening one window has to stand out
  if (w) { ['top', 'hor', 'fog'].forEach(function (f) { o[f] = k[f].clone().lerp(new THREE.Color(w[f][0]), w[f][1]); }); o.si = k.si * w.si; o.hi = k.hi * w.hi; }
  o.air = air; return o;
}
function blendAir(a, b, t) { a = a || AIR0; b = b || AIR0; var o = {}; for (var n in AIR0) o[n] = a[n] + (b[n] - a[n]) * t; return o; }

// The attic window of II.6. The house is my choice: a real frontage on the left bank, 300 m up the canal
// from the bridge, facing the sunset.
var ATTIC = { x: -336, y: -134, h: 13.4, view: -2.45 }, atticFlare = null, rainMesh = null;
function buildWeather() {
  var cv = document.createElement('canvas'); cv.width = cv.height = 64; var cx = cv.getContext('2d'), gr = cx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,236,190,1)'); gr.addColorStop(0.12, 'rgba(255,170,80,0.85)'); gr.addColorStop(0.45, 'rgba(255,110,40,0.22)'); gr.addColorStop(1, 'rgba(255,90,30,0)');
  cx.fillStyle = gr; cx.fillRect(0, 0, 64, 64);
  atticFlare = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(cv), blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, fog: false, opacity: 0 }));
  atticFlare.position.set(ATTIC.x, ATTIC.h, -ATTIC.y - 2.5); atticFlare.scale.setScalar(34); atticFlare.visible = false; scene.add(atticFlare);

  // rain: streaks in a box that travels with the view but stays put in the world as you pan
  var n = PHONE ? 1600 : 5000, P = new Float32Array(n * 6), E = new Float32Array(n * 2);
  for (var i = 0; i < n; i++) { for (var j = 0; j < 3; j++) P[i * 6 + j] = P[i * 6 + 3 + j] = hash(i * 3.3 + j * 17.7); E[i * 2 + 1] = 1; }
  var g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(P, 3)); g.setAttribute('aEnd', new THREE.BufferAttribute(E, 1));
  rainMesh = new THREE.LineSegments(g, new THREE.ShaderMaterial({
    uniforms: { uTime: U.uTime, uMid: { value: new THREE.Vector3() }, uBox: { value: 500 }, uAmt: { value: 0 }, uGust: U.uGust }, transparent: true, depthWrite: false,
    vertexShader: 'attribute float aEnd; uniform float uTime, uBox, uGust; uniform vec3 uMid; varying float vA; void main(){ vec3 lean = vec3(0.05 * uGust, -1.0, 0.03 * uGust); float sp = 0.85 + 0.5 * fract(position.x * 7.0 + position.z * 3.0);' +
      ' vec3 p = (fract(position + lean * mod(uTime * sp, 64.0) - uMid / uBox) - 0.5) * uBox + uMid; p -= lean * aEnd * uBox * 0.045; vA = 1.0 - aEnd; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); }',
    fragmentShader: 'uniform float uAmt; varying float vA; void main(){ gl_FragColor = vec4(0.74, 0.79, 0.86, uAmt * 0.34 * vA); }'
  }));
  rainMesh.frustumCulled = false; rainMesh.renderOrder = 7; rainMesh.visible = false; scene.add(rainMesh);
}

var WATER_PLAIN = lin('#66725c'), WATER_BLUE = lin('#4f7f9f'), flash = 0, nextFlash = 0, viewDir = new THREE.Vector3();
function cityLight(st, k, dir) {
  var a = airNow = k.air || AIR0;
  U.uSunW.value.copy(dir); U.uSunC.value.copy(k.sun);
  U.uShine.value = Math.max(0, Math.min(1, (st.el + 1) / 4)) * a.shine * (1 - a.storm);
  // panes catch the sun when it is low
  U.uGlint.value = Math.max(0, Math.min(1, (st.el + 3) / 4)) * Math.max(0.2, Math.min(1, (22 - st.el) / 14)) * (1 - 0.8 * a.mist);
  U.uLit.value = a.lit; U.uWet.value = a.wet; U.uMist.value = a.mist; U.uGust.value = a.gust; U.uChop.value = a.chop;
  U.uAttic.value.set(ATTIC.x, -ATTIC.y, 7, a.attic);
  U.uWater.value.copy(WATER_PLAIN).lerp(WATER_BLUE, a.blue);
  if (atticFlare) { atticFlare.visible = a.attic > 0.02 && bldMesh.visible; atticFlare.material.opacity = a.attic; }
}
function cityFrame(now, camD, dt) {
  if (!REDUCED) U.uTime.value = now / 1000 % 10000;
  U.uCamD.value = camD; atticFlare.visible = airNow.attic > 0.02 && bldMesh.visible;
  rainMesh.visible = airNow.rain > 0.02 && !REDUCED;
  if (rainMesh.visible) {
    var u = rainMesh.material.uniforms; camera.getWorldDirection(viewDir);
    u.uBox.value = camD * 0.85; u.uMid.value.copy(camera.position).addScaledVector(viewDir, camD * 0.5); u.uAmt.value = airNow.rain;
  }
  // VI.6 has lightning "every minute"; here it is one soft pulse at a time, well apart, and none with reduced motion
  if (airNow.storm > 0.6 && !REDUCED) { if (!nextFlash) nextFlash = now + 3500; if (now > nextFlash) { flash = 1; nextFlash = now + 11000 + 9000 * Math.random(); } } else nextFlash = 0;
  flash = Math.max(0, flash - dt / 0.9);
  U.uAmb.value = 1.3 * (1 + 1.1 * flash * flash);
}
