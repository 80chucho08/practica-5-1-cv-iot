// Escena Three.js del simulador: renderer, cámara orbitable, piso con cuadrícula, cajas y bucle de animación.
// Recibe SÍMBOLOS del controlador (GRUA_IZQUIERDA, GARRA_ARRIBA, …) y no sabe nada de gestos, REST ni WSS.
// Requiere que la página resuelva 'three' y 'three/addons/' (import map), ver docs/grua-3d.md.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { DIMS, SCENE, SYMBOL_ACTIONS } from './config.js';
import { createCraneState, upperBaseY } from './state.js';
import { buildExcavator } from './model.js';
import { resolvePushes } from './physics.js';

const RAD = Math.PI / 180;
const THEMES = Object.freeze({
  dark: { floor: '#171a21', grid1: '#3b4150', grid2: '#262a34', hemiSky: '#cfd8ff', hemiGround: '#2a2620', fog: '#0f1116' },
  light: { floor: '#e6e8ee', grid1: '#aab1c0', grid2: '#cfd4de', hemiSky: '#ffffff', hemiGround: '#b9ae9c', fog: '#eef0f5' }
});
const LIMIT_TEXT = Object.freeze({
  swing: 'Límite de giro de la cabina (±90°)',
  drive: 'Orilla del área de trabajo',
  stick: 'Límite del brazo secundario'
});

/**
 * Monta el simulador dentro de `container` (un elemento con tamaño definido por CSS).
 * @param {HTMLElement} container
 * @param {{theme?:'dark'|'light', symbolActions?:object, hud?:boolean}} [opts]
 */
export function createCraneSim(container, { theme = 'dark', symbolActions = SYMBOL_ACTIONS, hud = true } = {}) {
  const listeners = new Set();
  const emit = (evt) => { for (const fn of listeners) { try { fn(evt); } catch { /* un oyente no rompe el bucle */ } } };

  // ---------- renderer ----------
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, SCENE.maxPixelRatio));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = SCENE.shadows;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.setClearColor(0x000000, 0);
  renderer.domElement.className = 'crane-canvas';
  renderer.domElement.setAttribute('aria-label', 'Simulación 3D de la excavadora');
  renderer.domElement.setAttribute('role', 'img');
  container.append(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(SCENE.camera.fov, 1, 0.5, 400);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 7;
  controls.maxDistance = 85;
  controls.maxPolarAngle = Math.PI / 2 - 0.04; // no se mete debajo del piso
  controls.screenSpacePanning = true;
  // La vista sigue a la excavadora cuando avanza o retrocede (se desplaza igual que ella).
  const followed = new THREE.Vector3();
  function resetView() {
    camera.position.set(...SCENE.camera.position).add(followed);
    controls.target.set(...SCENE.camera.target).add(followed);
    controls.update();
  }
  resetView();

  // ---------- luces ----------
  const hemi = new THREE.HemisphereLight('#ffffff', '#444444', 1.1);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight('#fff4e0', 2.6);
  sun.position.set(14, 26, 10);
  sun.castShadow = SCENE.shadows;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = -32; sc.right = 32; sc.top = 32; sc.bottom = -32; sc.near = 1; sc.far = 80;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  scene.add(sun, sun.target);
  const fill = new THREE.DirectionalLight('#bcd2ff', 0.55);
  fill.position.set(-12, 8, -14);
  scene.add(fill);

  // ---------- piso con cuadrícula ----------
  const floorMat = new THREE.MeshStandardMaterial({ color: THEMES.dark.floor, roughness: 0.95, metalness: 0 });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(SCENE.floorSize, SCENE.floorSize), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);
  let grid = null;
  function buildGrid(t) {
    if (grid) { scene.remove(grid); grid.geometry.dispose(); grid.material.dispose(); }
    grid = new THREE.GridHelper(SCENE.floorSize, SCENE.gridDivisions, t.grid1, t.grid2);
    grid.position.y = 0.005;
    scene.add(grid);
  }

  // ---------- excavadora ----------
  const model = buildExcavator(THREE);
  scene.add(model.root);
  const state = createCraneState();
  let lampOn = false;

  // ---------- cajas y material suelto ----------
  const B = SCENE.box;
  const boxGeo = new THREE.BoxGeometry(B.size, B.size, B.size);
  const boxMats = B.colors.map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.7, metalness: 0.05 }));
  const boxEdgeMat = new THREE.LineBasicMaterial({ color: '#000000', transparent: true, opacity: 0.25 });
  const boxEdgeGeo = new THREE.EdgesGeometry(boxGeo);
  /** @type {{mesh:THREE.Mesh, carried:boolean, falling:boolean, vy:number}[]} */
  let boxes = [];
  let colorIdx = 0;
  const dirtMat = new THREE.MeshStandardMaterial({ color: '#7a5a3a', roughness: 1, metalness: 0 });
  const loadGeo = new THREE.SphereGeometry(0.62, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2);
  const pileGeo = new THREE.ConeGeometry(0.55, 0.38, 14);
  const load = new THREE.Mesh(loadGeo, dirtMat); // carga de "tierra" cuando no hay caja que tomar
  load.scale.set(1.15, 0.7, 1.35);
  load.castShadow = true;
  load.visible = false;
  model.cavity.add(load);
  const piles = [];
  let carrying = null; // null | 'tierra' | box

  function addBox(x, z) {
    if (x === undefined) {
      // En un punto alcanzable frente a la excavadora, considerando su posición y giro actuales.
      const p = state.pose;
      const ang = p.heading + (Math.random() - 0.5) * Math.PI * 0.9;
      const rad = 5.8 + Math.random() * 1.6;
      x = p.x + Math.cos(ang) * rad; z = p.z - Math.sin(ang) * rad;
    }
    const lim = SCENE.floorSize / 2 - B.size;
    const mesh = new THREE.Mesh(boxGeo, boxMats[colorIdx++ % boxMats.length]);
    mesh.add(new THREE.LineSegments(boxEdgeGeo, boxEdgeMat));
    mesh.castShadow = true; mesh.receiveShadow = true;
    mesh.position.set(THREE.MathUtils.clamp(x, -lim, lim), B.size / 2 + 4, THREE.MathUtils.clamp(z, -lim, lim));
    mesh.rotation.y = Math.random() * Math.PI;
    scene.add(mesh);
    const box = { mesh, carried: false, falling: true, vy: 0 };
    boxes.push(box);
    return box;
  }

  function clearObjects() {
    for (const b of boxes) b.mesh.removeFromParent();
    boxes = [];
    for (const p of piles) p.removeFromParent();
    piles.length = 0;
    carrying = null; load.visible = false; colorIdx = 0;
  }

  function seedBoxes() {
    for (const b of SCENE.initialBoxes) {
      const box = addBox(Math.cos(-b.angleDeg * RAD) * b.radius, Math.sin(-b.angleDeg * RAD) * b.radius);
      box.mesh.position.y = B.size / 2; box.falling = false;
    }
  }

  const tmp = new THREE.Vector3();
  const tmp2 = new THREE.Vector3();
  function tryGrab() {
    if (carrying) return;
    model.cavity.getWorldPosition(tmp);
    let best = null; let bestD = Infinity;
    for (const b of boxes) {
      if (b.carried || b.falling) continue;
      const d = Math.hypot(b.mesh.position.x - tmp.x, b.mesh.position.z - tmp.z);
      if (d < B.grabRadius && b.mesh.position.y - tmp.y < B.size * 1.6 && d < bestD) { best = b; bestD = d; }
    }
    if (best) {
      model.cavity.attach(best.mesh);
      best.carried = true;
      carrying = best;
      emit({ type: 'grab', what: 'caja' });
    } else {
      carrying = 'tierra';
      load.visible = true;
      emit({ type: 'grab', what: 'tierra' });
    }
  }

  function release() {
    if (!carrying) return;
    if (carrying === 'tierra') {
      load.visible = false;
      model.cavity.getWorldPosition(tmp);
      const pile = new THREE.Mesh(pileGeo, dirtMat);
      pile.position.set(tmp.x, 0.19, tmp.z);
      pile.rotation.y = Math.random() * Math.PI;
      pile.castShadow = true; pile.receiveShadow = true;
      scene.add(pile);
      piles.push(pile);
      while (piles.length > 14) piles.shift().removeFromParent();
      emit({ type: 'release', what: 'tierra' });
    } else {
      const b = carrying;
      scene.attach(b.mesh);
      b.carried = false; b.falling = true; b.vy = 0;
      emit({ type: 'release', what: 'caja' });
    }
    carrying = null;
  }

  /** Altura de apoyo (cm) bajo una caja: piso o la cara superior de otra caja. */
  function supportY(box) {
    let y = 0;
    const p = box.mesh.position;
    for (const o of boxes) {
      if (o === box || o.carried || o.falling) continue;
      const q = o.mesh.position;
      if (Math.abs(q.x - p.x) < B.size * 0.85 && Math.abs(q.z - p.z) < B.size * 0.85 && q.y < p.y) y = Math.max(y, q.y + B.size / 2);
    }
    return y;
  }

  // ---------- contacto excavadora → cajas (empuje) ----------
  const Y0 = upperBaseY(DIMS);
  const trackHalfZ = DIMS.track.innerGap / 2 + DIMS.track.width;
  const upperTop = DIMS.upper.height + DIMS.cabin.height * 0.3; // la cabina sobresale un poco
  const vLocal = new THREE.Vector3();
  const sphereAt = (x2d, y2d, r, out) => {
    vLocal.set(x2d, y2d - Y0, DIMS.boom.footZ);
    model.upper.localToWorld(vLocal);
    out.push({ x: vLocal.x, y: vLocal.y, z: vLocal.z, r });
  };
  function buildColliders() {
    const p = state.pose;
    const obbs = [
      // Orugas + chasis.
      { cx: p.x, cz: p.z, hx: DIMS.track.length / 2, hz: trackHalfZ, yaw: p.heading, y0: 0, y1: DIMS.track.height },
      // Carrocería + cabina (gira con la tornamesa).
      { cx: p.x, cz: p.z, hx: DIMS.upper.length / 2, hz: DIMS.upper.width / 2, yaw: p.heading + p.swing, y0: Y0, y1: Y0 + upperTop }
    ];
    const arm = [];
    const fk = state.kinematics();
    // Brazo principal (A→B) y secundario (B→C) muestreados con esferas.
    for (let i = 0; i <= 6; i += 1) {
      const t = i / 6;
      sphereAt(fk.A[0] + (fk.B[0] - fk.A[0]) * t, fk.A[1] + (fk.B[1] - fk.A[1]) * t, 0.5 - 0.15 * t, arm);
    }
    for (let i = 1; i <= 4; i += 1) {
      const t = i / 4;
      sphereAt(fk.B[0] + (fk.C[0] - fk.B[0]) * t, fk.B[1] + (fk.C[1] - fk.B[1]) * t, 0.35, arm);
    }
    // Cucharón: contorno, dientes y cavidad (ancho 2 cm → esferas a los lados también).
    const bucket = [];
    for (const [hx, hy] of fk.hull) {
      for (const dz of [-0.6, 0, 0.6]) {
        vLocal.set(hx, hy - Y0, DIMS.boom.footZ + dz);
        model.upper.localToWorld(vLocal);
        bucket.push({ x: vLocal.x, y: vLocal.y, z: vLocal.z, r: 0.38 });
      }
    }
    // Lo que va cargando también empuja.
    if (carrying && carrying !== 'tierra') {
      carrying.mesh.getWorldPosition(tmp);
      bucket.push({ x: tmp.x, y: tmp.y, z: tmp.z, r: B.size * 0.6 });
    }
    return { obbs, arm, bucket, center: [p.x, p.z] };
  }

  function pushBoxes() {
    const free = boxes.filter((b) => !b.carried && !b.falling);
    if (!free.length) return;
    const c = buildColliders();
    // Mientras el cucharón baja a recoger, no aparta la caja que tiene justo debajo: la deja entrar.
    let spheres = [...c.arm, ...c.bucket];
    if (state.cycle?.name === 'recoger' && !carrying) {
      model.cavity.getWorldPosition(tmp);
      const target = free.some((b) => Math.hypot(b.mesh.position.x - tmp.x, b.mesh.position.z - tmp.z) < B.grabRadius);
      if (target) spheres = c.arm;
    }
    const bodies = free.map((b) => ({ x: b.mesh.position.x, y: b.mesh.position.y, z: b.mesh.position.z, yaw: b.mesh.rotation.y }));
    const moved = resolvePushes(bodies, { obbs: c.obbs, spheres, center: c.center }, { size: B.size, limit: SCENE.floorSize / 2 - B.size / 2 });
    let any = false;
    free.forEach((b, i) => {
      if (!moved[i]) return;
      any = true;
      b.mesh.position.x = bodies[i].x; b.mesh.position.z = bodies[i].z;
      b.mesh.rotation.set(0, bodies[i].yaw, 0);
    });
    // Una caja que quedó sin apoyo (le sacaron la de abajo) cae.
    if (any) {
      for (const b of boxes) {
        if (b.carried || b.falling) continue;
        if (b.mesh.position.y - B.size / 2 > supportY(b) + 0.02) { b.falling = true; b.vy = 0; }
      }
    }
  }

  function updateObjects(dt) {
    const k = 1 - Math.exp(-12 * dt);
    for (const b of boxes) {
      if (b.carried) {
        // Se acomoda en la cavidad del cucharón.
        b.mesh.position.lerp(tmp2.set(0, B.size * 0.2, 0), k);
      } else if (b.falling) {
        b.vy -= 600 * dt;
        b.mesh.position.y += b.vy * dt;
        const floorY = supportY(b) + B.size / 2;
        if (b.mesh.position.y <= floorY) {
          b.mesh.position.y = floorY;
          b.falling = false; b.vy = 0;
          // Queda asentada: conserva solo el giro sobre el eje vertical.
          const e = new THREE.Euler().setFromQuaternion(b.mesh.quaternion, 'YXZ');
          b.mesh.rotation.set(0, e.y, 0);
        }
      }
    }
  }

  // ---------- tema ----------
  function setTheme(name) {
    const t = THEMES[name] ?? THEMES.dark;
    floorMat.color.set(t.floor);
    hemi.color.set(t.hemiSky); hemi.groundColor.set(t.hemiGround);
    scene.fog = new THREE.Fog(t.fog, 70, 160);
    buildGrid(t);
  }
  setTheme(theme);

  // ---------- HUD (solo texto, sin innerHTML) ----------
  let hudEl = null; let hudAction = null; let hudInfo = null; let hudWarn = null;
  if (hud) {
    hudEl = document.createElement('div');
    hudEl.className = 'crane-hud';
    hudEl.setAttribute('aria-live', 'polite');
    hudAction = document.createElement('strong');
    hudInfo = document.createElement('span');
    hudWarn = document.createElement('span');
    hudWarn.className = 'crane-hud-warn';
    hudEl.append(hudAction, hudInfo, hudWarn);
    container.append(hudEl);
  }
  let warnUntil = 0;
  let lastHud = '';
  function updateHud(now) {
    if (!hudEl) return;
    const p = state.pose;
    const a = state.action;
    const carga = carrying === null ? 'vacío' : carrying === 'tierra' ? 'tierra' : 'caja';
    const txt = `${a?.label ?? 'Detenida'}|Rumbo ${Math.round(p.heading / RAD)}° · Cabina ${Math.round(p.swing / RAD)}° · Cucharón: ${carga}${lampOn ? ' · Luz' : ''}|${now < warnUntil ? hudWarn.dataset.text : ''}`;
    if (txt === lastHud) return;
    lastHud = txt;
    const [x, y, z] = txt.split('|');
    hudAction.textContent = x; hudInfo.textContent = y; hudWarn.textContent = z;
    hudEl.dataset.active = a ? 'true' : 'false';
  }

  // ---------- tamaño ----------
  function resize() {
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  resize();

  // ---------- bucle ----------
  let visible = true;
  let rafId = 0;
  let last = performance.now();
  function frame(now) {
    rafId = 0;
    if (!visible || document.hidden) return;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    for (const e of state.step(dt)) {
      if (e.type === 'grab') tryGrab();
      else if (e.type === 'release') release();
      else if (e.type === 'limit') {
        const message = LIMIT_TEXT[e.kind] ?? 'Límite';
        if (hudWarn) hudWarn.dataset.text = message;
        warnUntil = now + 2500;
        emit({ type: 'limit', kind: e.kind, message });
      }
    }
    const pose = state.pose;
    model.applyPose(pose);
    if (pose.x !== followed.x || pose.z !== followed.z) {
      const dx = pose.x - followed.x; const dz = pose.z - followed.z;
      camera.position.x += dx; camera.position.z += dz;
      controls.target.x += dx; controls.target.z += dz;
      followed.set(pose.x, 0, pose.z);
    }
    pushBoxes();
    updateObjects(dt);
    controls.update();
    updateHud(now);
    renderer.render(scene, camera);
    rafId = requestAnimationFrame(frame);
  }
  function start() { if (!rafId && visible && !document.hidden) { last = performance.now(); rafId = requestAnimationFrame(frame); } }
  const onVisibility = () => { if (!document.hidden) start(); };
  document.addEventListener('visibilitychange', onVisibility);

  seedBoxes();
  model.applyPose(state.pose);
  start();

  return {
    /** Símbolo sostenido activo del controlador, o null para detener todo. */
    setActive(symbol) {
      const action = symbol ? symbolActions[symbol] ?? null : null;
      state.setAction(action);
      return action;
    },
    /** DETENER: congela todo en la posición actual. */
    stop() { state.setAction(null); },
    toggleLight() { lampOn = !lampOn; model.setLamp(lampOn); return lampOn; },
    setLight(on) { lampOn = Boolean(on); model.setLamp(lampOn); },
    addBox() { addBox(); },
    resetScene() {
      state.reset(); clearObjects(); seedBoxes();
      lampOn = false; model.setLamp(false);
      model.applyPose(state.pose);
      followed.set(0, 0, 0);
      resetView();
    },
    resetView,
    setTheme,
    /** Pausa el render (panel oculto). El estado no avanza mientras está oculto. */
    setVisible(v) {
      visible = Boolean(v);
      if (visible) { resize(); start(); } else { state.setAction(null); }
    },
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    get status() {
      const p = state.pose;
      return { action: state.action?.label ?? null, headingDeg: p.heading / RAD, swingDeg: p.swing / RAD, x: p.x, z: p.z, carrying: carrying === null ? null : carrying === 'tierra' ? 'tierra' : 'caja', lampOn, boxes: boxes.length,
        boxPositions: boxes.map((b) => b.mesh.getWorldPosition(new THREE.Vector3()).toArray().map((v) => Math.round(v * 100) / 100)) };
    },
    dispose() {
      visible = false;
      if (rafId) cancelAnimationFrame(rafId);
      document.removeEventListener('visibilitychange', onVisibility);
      ro.disconnect();
      controls.dispose();
      clearObjects();
      model.dispose();
      [boxGeo, boxEdgeGeo, loadGeo, pileGeo, floor.geometry].forEach((g) => g.dispose());
      [...boxMats, boxEdgeMat, dirtMat, floorMat].forEach((m) => m.dispose());
      if (grid) { grid.geometry.dispose(); grid.material.dispose(); }
      renderer.dispose();
      renderer.domElement.remove();
      hudEl?.remove();
      listeners.clear();
    }
  };
}

