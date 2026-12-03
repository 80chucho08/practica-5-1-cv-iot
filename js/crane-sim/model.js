// Modelo 3D procedural de la excavadora "970" (sin modelos externos). Solo construye geometría:
// la pose la aplica scene.js con applyPose() a partir del estado de state.js.
//
// Jerarquía (los orígenes de las piezas articuladas coinciden con sus pasadores):
//   ExcavatorRoot
//   ├─ Undercarriage (Chassis, LeftTrack, RightTrack, eslabones instanciados, ruedas)
//   ├─ RotatingPlatform
//   └─ UpperBody  (rotation.y = giro)
//      ├─ Body, Counterweight, Cabin, EngineCover, Railings, VentilationGrilles, Decals, Lamp
//      ├─ Boom (rotation.z = brazo)  └─ Stick (rotation.z)  └─ Bucket (rotation.z)
//      └─ HydraulicAssembly (3 cilindros que se reorientan cada cuadro)
import { BUCKET_PROFILE, DIMS, MATERIALS } from './config.js';
import { upperBaseY } from './state.js';

/**
 * @param {typeof import('three')} THREE
 * @param {{dims?:object, materials?:object, profile?:object}} [opts]
 */
export function buildExcavator(THREE, { dims = DIMS, materials = MATERIALS, profile = BUCKET_PROFILE } = {}) {
  const disposables = [];
  const track = (x) => { disposables.push(x); return x; };

  // ---------- materiales ----------
  const mats = {};
  for (const [name, m] of Object.entries(materials)) {
    mats[name] = track(new THREE.MeshStandardMaterial({
      color: m.color, metalness: m.metalness ?? 0.2, roughness: m.roughness ?? 0.6,
      emissive: m.emissive ? new THREE.Color(m.emissive) : undefined, emissiveIntensity: 0
    }));
  }
  mats.bodyDark = track(new THREE.MeshStandardMaterial({ color: '#8f6517', metalness: 0.35, roughness: 0.5 }));
  mats.grille = track(new THREE.MeshStandardMaterial({ color: '#1c1c1c', metalness: 0.3, roughness: 0.7 }));
  mats.bucketShell = track(new THREE.MeshStandardMaterial({ ...pickMat(materials.bucket), side: THREE.DoubleSide }));

  function pickMat(m) { return { color: m.color, metalness: m.metalness, roughness: m.roughness }; }

  const mesh = (geo, mat, name) => {
    const m = new THREE.Mesh(track(geo), typeof mat === 'string' ? mats[mat] : mat);
    m.castShadow = true; m.receiveShadow = true;
    if (name) m.name = name;
    return m;
  };
  const group = (name) => { const g = new THREE.Group(); g.name = name; return g; };

  /** Caja con bordes biselados, centrada en el origen (w = x, h = y, d = z). */
  function bevelBox(w, h, d, b = 0.05) {
    b = Math.min(b, w / 4, h / 4, d / 4);
    const s = new THREE.Shape();
    const x = w / 2 - b; const y = h / 2 - b;
    s.moveTo(-x, -y); s.lineTo(x, -y); s.lineTo(x, y); s.lineTo(-x, y); s.lineTo(-x, -y);
    const g = new THREE.ExtrudeGeometry(s, { depth: d - 2 * b, bevelEnabled: true, bevelSize: b, bevelThickness: b, bevelSegments: 2, curveSegments: 4 });
    g.translate(0, 0, -(d - 2 * b) / 2);
    return g;
  }

  /** Perfil 2D (x,y) extruido a lo ancho (z), centrado en z. */
  function extrudeProfile(shape, depth, bevel = 0.05) {
    const g = new THREE.ExtrudeGeometry(shape, {
      depth: Math.max(0.01, depth - 2 * bevel), bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel,
      bevelSegments: 2, curveSegments: 18
    });
    g.translate(0, 0, -(depth - 2 * bevel) / 2);
    return g;
  }

  /** Vista superior (x al frente, z a la derecha) extruida hacia arriba desde y = 0. */
  function extrudeTop(shape, height, bevel = 0.05) {
    const g = new THREE.ExtrudeGeometry(shape, {
      depth: Math.max(0.01, height - 2 * bevel), bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel,
      bevelSegments: 2, curveSegments: 14
    });
    g.rotateX(-Math.PI / 2); // (x, s, e) → (x, e, −s): la forma se dibuja con s = −z
    g.translate(0, bevel, 0);
    return g;
  }

  /** Pasador metálico a lo largo de z. */
  function pin(parent, x, y, length, z = 0, r = dims.pin.diameter / 2) {
    const p = mesh(new THREE.CylinderGeometry(r, r, length, 14), 'pin');
    p.rotation.x = Math.PI / 2; p.position.set(x, y, z);
    parent.add(p);
    return p;
  }

  const root = group('ExcavatorRoot');

  // =====================================================================
  // Tren inferior: chasis + dos orugas
  // =====================================================================
  const under = group('Undercarriage');
  root.add(under);
  const T = dims.track;
  const r = T.height / 2;
  const trackZ = T.innerGap / 2 + T.width / 2;

  const ch = dims.chassis;
  const chassis = mesh(bevelBox(ch.length, ch.height, ch.width, 0.08), 'chassis', 'Chassis');
  chassis.position.y = ch.y + ch.height / 2;
  under.add(chassis);

  // Perfil de oruga: alargado con extremos semicirculares.
  const trackShape = new THREE.Shape();
  trackShape.moveTo(-T.length / 2 + r, 0);
  trackShape.lineTo(T.length / 2 - r, 0);
  trackShape.absarc(T.length / 2 - r, r, r, -Math.PI / 2, Math.PI / 2, false);
  trackShape.lineTo(-T.length / 2 + r, T.height);
  trackShape.absarc(-T.length / 2 + r, r, r, Math.PI / 2, Math.PI * 1.5, false);
  // Inset: el cuerpo de la oruga queda un poco dentro del contorno de los eslabones.
  const trackGeo = extrudeProfile(trackShape, T.width * 0.92, 0.06);
  trackGeo.scale(0.985, 0.95, 1); trackGeo.translate(0, T.height * 0.025, 0);

  const wheelR = r * 0.82;
  const sides = [{ name: 'LeftTrack', z: -trackZ, s: -1 }, { name: 'RightTrack', z: trackZ, s: 1 }];
  for (const side of sides) {
    const tg = group(side.name);
    tg.position.z = side.z;
    tg.add(mesh(trackGeo, 'track', `${side.name}Body`));
    const outer = side.s * (T.width / 2 + 0.005);
    // Ruedas visibles en cada extremo (cara exterior) con detalles concéntricos. Sin ruedas intermedias.
    for (const wx of [-(T.length / 2 - r), T.length / 2 - r]) {
      const disk = mesh(new THREE.CylinderGeometry(wheelR, wheelR, 0.1, 28), 'wheel');
      disk.rotation.x = Math.PI / 2; disk.position.set(wx, r, outer);
      const ring = mesh(new THREE.TorusGeometry(wheelR * 0.68, 0.045, 8, 28), 'chassis');
      ring.position.set(wx, r, outer + side.s * 0.05);
      const hub = mesh(new THREE.CylinderGeometry(wheelR * 0.3, wheelR * 0.3, 0.16, 16), 'pin');
      hub.rotation.x = Math.PI / 2; hub.position.set(wx, r, outer + side.s * 0.04);
      tg.add(disk, ring, hub);
    }
    // Panel lateral central con relieves mecánicos.
    const panelLen = T.length - 2 * r - wheelR * 1.1;
    const panel = mesh(bevelBox(panelLen, T.height * 0.42, 0.08, 0.025), 'chassis');
    panel.position.set(0, r, outer);
    tg.add(panel);
    for (let i = 0; i < 4; i += 1) {
      const bolt = mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.06, 10), 'wheel');
      bolt.rotation.x = Math.PI / 2;
      bolt.position.set(-panelLen / 2 + 0.35 + i * (panelLen - 0.7) / 3, r, outer + side.s * 0.06);
      tg.add(bolt);
    }
    under.add(tg);
  }

  // Eslabones con relieve transversal alrededor de todo el perímetro (instanciados).
  const straight = T.length - 2 * r;
  const perimeter = 2 * straight + 2 * Math.PI * r;
  const linkGeo = track(new THREE.BoxGeometry(perimeter / T.links * 0.55, 0.09, T.width * 1.02));
  const links = new THREE.InstancedMesh(linkGeo, mats.track, T.links * 2);
  links.name = 'TrackLinks'; links.castShadow = true; links.receiveShadow = true;
  under.add(links);
  const tmpM = new THREE.Matrix4(); const tmpQ = new THREE.Quaternion(); const tmpP = new THREE.Vector3();
  const one = new THREE.Vector3(1, 1, 1); const zAxis = new THREE.Vector3(0, 0, 1);
  /** Punto del perímetro: abajo (frente→atrás), arco trasero, arriba (atrás→frente), arco frontal. */
  function perimeterPoint(sv) {
    let u = ((sv % perimeter) + perimeter) % perimeter;
    const arc = Math.PI * r;
    if (u < straight) return { x: T.length / 2 - r - u, y: 0, a: -Math.PI / 2 };
    u -= straight;
    if (u < arc) { const a = -Math.PI / 2 - u / r; return { x: -T.length / 2 + r + r * Math.cos(a), y: r + r * Math.sin(a), a }; }
    u -= arc;
    if (u < straight) return { x: -T.length / 2 + r + u, y: T.height, a: Math.PI / 2 };
    u -= straight;
    const a = Math.PI / 2 - u / r;
    return { x: T.length / 2 - r + r * Math.cos(a), y: r + r * Math.sin(a), a };
  }
  function updateTracks(offsetL, offsetR) {
    let n = 0;
    for (const side of sides) {
      const offset = side.s < 0 ? offsetL : offsetR;
      for (let i = 0; i < T.links; i += 1) {
        const p = perimeterPoint((i / T.links) * perimeter + offset);
        tmpP.set(p.x + Math.cos(p.a) * 0.035, p.y + Math.sin(p.a) * 0.035, side.z);
        tmpQ.setFromAxisAngle(zAxis, p.a - Math.PI / 2);
        tmpM.compose(tmpP, tmpQ, one);
        links.setMatrixAt(n, tmpM); n += 1;
      }
    }
    links.instanceMatrix.needsUpdate = true;
  }
  updateTracks(0, 0);

  // =====================================================================
  // Plataforma giratoria
  // =====================================================================
  const tt = dims.turntable;
  const platform = group('RotatingPlatform');
  const disc = mesh(new THREE.CylinderGeometry(tt.diameter / 2, tt.diameter / 2, tt.height, 36), 'chassis');
  disc.position.y = T.height + tt.height / 2;
  const discRing = mesh(new THREE.TorusGeometry(tt.diameter / 2 * 0.75, 0.03, 6, 36), 'wheel');
  discRing.rotation.x = Math.PI / 2; discRing.position.y = T.height + tt.height;
  platform.add(disc, discRing);
  root.add(platform);

  // =====================================================================
  // Carrocería superior (gira)
  // =====================================================================
  const U = dims.upper;
  const upper = group('UpperBody');
  upper.position.y = upperBaseY(dims);
  root.add(upper);
  const xR = -U.length / 2; const xF = U.length / 2; const zW = U.width / 2;
  const C = dims.cabin;
  const cabX0 = xF - C.length; const cabZ1 = -zW + C.width;

  /** Contorno superior (s = −z) con esquinas traseras curvas. */
  function topOutline(x0, x1, z0, z1, rearR) {
    const s = new THREE.Shape();
    s.moveTo(x1, -z0);
    s.lineTo(x1, -z1);
    s.lineTo(x0 + rearR, -z1);
    s.quadraticCurveTo(x0, -z1, x0, -z1 + rearR);
    s.lineTo(x0, -z0 - rearR);
    s.quadraticCurveTo(x0, -z0, x0 + rearR, -z0);
    s.lineTo(x1, -z0);
    return s;
  }

  const body = group('Body');
  upper.add(body);
  // Base inferior gris oscura (toda la planta).
  const base = mesh(extrudeTop(topOutline(xR, xF, -zW, zW, U.rearRadius), U.baseHeight, 0.04), 'chassis', 'BodyBase');
  body.add(base);
  // Bloque trasero amarillo (motor + contrapeso integrado, esquinas traseras curvas).
  const rearH = U.height - U.baseHeight;
  const rear = mesh(extrudeTop(topOutline(xR, U.frontDeckX, -zW, zW, U.rearRadius), rearH, 0.08), 'body', 'Counterweight');
  rear.position.y = U.baseHeight;
  body.add(rear);
  // Línea de contrapeso: franja ligeramente más oscura en la parte trasera.
  const cwBand = mesh(extrudeTop(topOutline(xR - 0.01, xR + 1.3, -zW - 0.01, zW + 0.01, U.rearRadius), 0.12, 0.02), mats.bodyDark);
  cwBand.position.y = U.baseHeight + rearH * 0.42;
  body.add(cwBand);
  // Cubierta frontal baja (a la derecha de la cabina), donde se apoya el pie del brazo.
  const deck = mesh(bevelBox(xF - U.frontDeckX, U.deckHeight, zW - cabZ1, 0.06), 'body', 'FrontDeck');
  deck.position.set((xF + U.frontDeckX) / 2, U.baseHeight + U.deckHeight / 2, (zW + cabZ1) / 2);
  body.add(deck);
  // Caja con rejilla al frente derecho (visible en la foto frontal).
  const boxW = 0.85; const boxD = 0.95; const boxH = 0.85;
  const toolbox = mesh(bevelBox(boxW, boxH, boxD, 0.05), 'grille', 'ToolBox');
  toolbox.position.set(xF - boxW / 2 - 0.05, U.baseHeight + U.deckHeight + boxH / 2, zW - boxD / 2 - 0.05);
  body.add(toolbox);
  const gridMat = mats.wheel;
  for (let i = 0; i < 4; i += 1) {
    const bar = mesh(new THREE.BoxGeometry(0.03, boxH * 0.8, boxD * 0.85), gridMat);
    bar.position.set(xF - 0.04, toolbox.position.y, toolbox.position.z);
    bar.position.z += -boxD * 0.34 + i * boxD * 0.23;
    bar.scale.z = 0.08;
    body.add(bar);
    const hb = mesh(new THREE.BoxGeometry(0.03, 0.03, boxD * 0.85), gridMat);
    hb.position.set(xF - 0.04, toolbox.position.y - boxH * 0.3 + i * boxH * 0.2, toolbox.position.z);
    body.add(hb);
  }

  // Paneles de mantenimiento: ranuras finas en los costados.
  for (const zs of [-1, 1]) {
    for (const px of [-1.75, -0.45]) {
      const seam = mesh(new THREE.BoxGeometry(0.03, rearH * 0.7, 0.02), mats.bodyDark);
      seam.position.set(px, U.baseHeight + rearH * 0.5, zs * (zW + 0.005));
      body.add(seam);
    }
  }

  // Rejillas de ventilación laterales y trasera.
  const vents = group('VentilationGrilles');
  body.add(vents);
  for (const zs of [-1, 1]) {
    for (let i = 0; i < 6; i += 1) {
      const slat = mesh(new THREE.BoxGeometry(0.06, 0.55, 0.03), 'grille');
      slat.position.set(-1.55 + i * 0.16, U.baseHeight + rearH * 0.6, zs * (zW + 0.012));
      vents.add(slat);
    }
  }
  for (let i = 0; i < 7; i += 1) {
    const slat = mesh(new THREE.BoxGeometry(0.03, 0.05, 1.5), 'grille');
    slat.position.set(xR - 0.012, U.baseHeight + rearH * 0.55 + i * 0.1, 0);
    vents.add(slat);
  }

  // Inscripción "970" en ambos costados.
  const decals = group('Decals');
  body.add(decals);
  const decalTex = make970Texture(THREE);
  if (decalTex) {
    disposables.push(decalTex);
    const decalMat = track(new THREE.MeshStandardMaterial({
      map: decalTex, transparent: true, metalness: 0, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -2
    }));
    for (const zs of [-1, 1]) {
      const d = new THREE.Mesh(track(new THREE.PlaneGeometry(1.25, 0.5)), decalMat);
      d.position.set(-0.55, U.baseHeight + rearH * 0.38, zs * (zW + 0.02));
      if (zs < 0) d.rotation.y = Math.PI;
      decals.add(d);
    }
  }

  // Tapa del motor: oscura, elevada, con ranuras longitudinales.
  const ec = dims.engineCover;
  const engine = group('EngineCover');
  engine.position.set(-1.15, U.height + ec.height / 2, 0.35);
  engine.add(mesh(bevelBox(ec.length, ec.height, ec.width, 0.05), 'engineCover'));
  for (let i = 0; i < 5; i += 1) {
    const slot = mesh(new THREE.BoxGeometry(ec.length * 0.78, 0.03, 0.06), 'grille');
    slot.position.set(0, ec.height / 2 + 0.005, -ec.width * 0.32 + i * ec.width * 0.16);
    engine.add(slot);
  }
  for (const [sx, sz] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
    const bolt = mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.04, 8), 'pin');
    bolt.position.set(sx * ec.length * 0.44, ec.height / 2 + 0.02, sz * ec.width * 0.42);
    engine.add(bolt);
  }
  upper.add(engine);

  // Barandales negros sobre la superficie superior.
  const railings = group('Railings');
  upper.add(railings);
  const railY = U.height + 0.32;
  const railPaths = [
    [[-2.3, railY, zW - 0.12], [-0.2, railY, zW - 0.12], [0.6, railY, zW - 0.12]],
    [[-2.3, railY, -zW + 0.12], [-1.2, railY, -zW + 0.12], [0.3, railY, -zW + 0.12]]
  ];
  for (const pts of railPaths) {
    const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
    railings.add(mesh(new THREE.TubeGeometry(curve, 12, 0.035, 6, false), 'railing'));
    for (const p of [pts[0], pts[pts.length - 1]]) {
      const post = mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.32, 6), 'railing');
      post.position.set(p[0], U.height + 0.16, p[2]);
      railings.add(post);
    }
  }

  // ---------- Cabina (frontal izquierda) ----------
  const cabin = group('Cabin');
  cabin.position.set(cabX0, U.baseHeight, (-zW + cabZ1) / 2);
  upper.add(cabin);
  const cabH = C.height;
  const cabShape = new THREE.Shape();
  cabShape.moveTo(0, 0);
  cabShape.lineTo(C.length, 0);
  cabShape.lineTo(C.length, cabH * 0.55);
  cabShape.lineTo(C.length - 0.14, cabH);
  cabShape.lineTo(0.12, cabH);
  cabShape.quadraticCurveTo(0, cabH, 0, cabH - 0.12);
  cabShape.lineTo(0, 0);
  cabin.add(mesh(extrudeProfile(cabShape, C.width, 0.05), 'cabin', 'CabinShell'));
  // Techo oscuro con relieves.
  const roof = mesh(bevelBox(C.length - 0.1, C.roof, C.width + 0.06, 0.03), 'cabinRoof', 'CabinRoof');
  roof.position.set((C.length - 0.14) / 2 + 0.02, cabH + C.roof / 2, 0);
  cabin.add(roof);
  for (let i = 0; i < 3; i += 1) {
    const rib = mesh(new THREE.BoxGeometry(C.length * 0.75, 0.03, 0.05), 'chassis');
    rib.position.set(C.length / 2 - 0.05, cabH + C.roof + 0.015, -0.3 + i * 0.3);
    cabin.add(rib);
  }
  // Ventana frontal amplia sobre la cara inclinada.
  const frontSlope = Math.atan2(0.14, cabH * 0.45);
  const fw = mesh(new THREE.BoxGeometry(0.03, cabH * 0.4, C.width * 0.8), 'window', 'FrontWindow');
  fw.position.set(C.length - 0.06 + 0.012, cabH * 0.77, 0);
  fw.rotation.z = frontSlope;
  cabin.add(fw);
  const fwFrameMat = mats.cabin;
  const fwLow = mesh(new THREE.BoxGeometry(0.03, cabH * 0.3, C.width * 0.8), 'window');
  fwLow.position.set(C.length + 0.012, cabH * 0.36, 0);
  cabin.add(fwLow);
  const sill = mesh(new THREE.BoxGeometry(0.05, 0.06, C.width * 0.86), fwFrameMat);
  sill.position.set(C.length + 0.015, cabH * 0.53, 0);
  cabin.add(sill);
  // Ventanas laterales con forma irregular (marco visible = borde de la cabina alrededor).
  const sideWin = new THREE.Shape();
  sideWin.moveTo(0.18, cabH * 0.5);
  sideWin.lineTo(C.length - 0.18, cabH * 0.5);
  sideWin.lineTo(C.length - 0.24, cabH * 0.9);
  sideWin.lineTo(0.22, cabH * 0.9);
  sideWin.lineTo(0.18, cabH * 0.5);
  const sideWinGeo = new THREE.ShapeGeometry(sideWin);
  for (const zs of [-1, 1]) {
    const w = mesh(sideWinGeo, 'window');
    w.position.z = zs * (C.width / 2 + 0.006);
    // Del lado izquierdo la ventana mira a −Z: se gira 180° y se recoloca sobre la misma franja en x.
    if (zs < 0) { w.rotation.y = Math.PI; w.position.x = C.length; }
    cabin.add(w);
  }
  // Puerta lateral (lado exterior izquierdo): contorno, manija y detalles negros inferiores.
  const doorZ = -(C.width / 2 + 0.008);
  const door = mesh(new THREE.BoxGeometry(0.7, cabH * 0.44, 0.012), mats.cabin);
  door.material = track(new THREE.MeshStandardMaterial({ color: '#b3b4ad', metalness: 0.25, roughness: 0.45 }));
  door.position.set(0.75, cabH * 0.25, doorZ);
  cabin.add(door);
  const handle = mesh(new THREE.BoxGeometry(0.14, 0.03, 0.03), 'railing');
  handle.position.set(1.0, cabH * 0.3, doorZ - 0.015);
  cabin.add(handle);
  const step = mesh(new THREE.BoxGeometry(0.75, 0.06, 0.04), 'railing');
  step.position.set(0.75, 0.05, doorZ - 0.015);
  cabin.add(step);

  // Faro de trabajo en el techo de la cabina (comando Luz).
  const lampGroup = group('Lamp');
  lampGroup.position.set(cabX0 + C.length - 0.25, U.baseHeight + cabH + C.roof + 0.1, (-zW + cabZ1) / 2);
  const housing = mesh(new THREE.BoxGeometry(0.2, 0.16, 0.34), 'chassis');
  const lens = mesh(new THREE.BoxGeometry(0.02, 0.11, 0.28), 'lamp');
  lens.position.x = 0.11;
  lampGroup.add(housing, lens);
  const spot = new THREE.SpotLight('#ffe7a8', 0, 45, Math.PI / 5, 0.45, 1.2);
  spot.position.set(0.12, 0, 0);
  spot.target.position.set(8, -3.5, 0);
  spot.castShadow = false;
  lampGroup.add(spot, spot.target);
  upper.add(lampGroup);

  // =====================================================================
  // Brazo principal (Boom): perfil curvo extruido
  // =====================================================================
  const Bm = dims.boom;
  const boom = group('Boom');
  boom.position.set(Bm.footX, Bm.footY, Bm.footZ);
  upper.add(boom);
  const L1 = Bm.pivotDistance; const tb = Bm.thicknessBase / 2; const tTip = Bm.thicknessTip / 2;
  const kx = Bm.kneeAt; const ky = Bm.kneeRise;
  const boomShape = new THREE.Shape();
  boomShape.moveTo(0, -tb);
  boomShape.quadraticCurveTo(kx * 0.85, ky - 0.75, kx + 0.45, ky - 0.62);
  boomShape.lineTo(L1, -tTip);
  boomShape.absarc(L1, 0, tTip, -Math.PI / 2, Math.PI / 2, false);
  boomShape.lineTo(kx + 0.4, ky + 0.5);
  boomShape.quadraticCurveTo(kx - 0.35, ky + 0.72, 0, tb);
  boomShape.absarc(0, 0, tb, Math.PI / 2, Math.PI * 1.5, false);
  boom.add(mesh(extrudeProfile(boomShape, Bm.width, 0.06), 'body', 'BoomMesh'));
  // Detalles oscuros laterales y placas de refuerzo.
  for (const zs of [-1, 1]) {
    const plate = mesh(new THREE.BoxGeometry(1.1, 0.42, 0.02), mats.bodyDark);
    plate.position.set(kx - 0.2, ky - 0.05, zs * (Bm.width / 2 + 0.01));
    plate.rotation.z = Math.atan2(ky, kx) * 0.6;
    boom.add(plate);
  }
  pin(boom, 0, 0, Bm.width + 0.25);
  pin(boom, L1, 0, Bm.width + 0.25);
  // Soportes del pie del brazo sobre la cubierta.
  for (const zs of [-1, 1]) {
    const bracket = mesh(bevelBox(0.75, 0.55, 0.1, 0.03), 'chassis');
    bracket.position.set(Bm.footX, Bm.footY - 0.2, Bm.footZ + zs * (Bm.width / 2 + 0.07));
    upper.add(bracket);
  }

  // =====================================================================
  // Brazo secundario (Stick)
  // =====================================================================
  const S = dims.stick;
  const stick = group('Stick');
  stick.position.set(L1, 0, 0);
  boom.add(stick);
  const back = S.totalLength - S.pivotDistance; // tramo detrás del pasador B
  const sTh = S.thickness / 2;
  const stickShape = new THREE.Shape();
  stickShape.moveTo(-back + 0.45, -sTh * 0.75);
  stickShape.lineTo(S.pivotDistance, -0.28);
  stickShape.absarc(S.pivotDistance, 0, 0.28, -Math.PI / 2, Math.PI / 2, false);
  stickShape.lineTo(0.6, sTh * 1.05);
  stickShape.lineTo(-back + 0.5, sTh * 1.15);
  stickShape.absarc(-back + 0.45, sTh * 0.2, sTh * 0.95, Math.PI / 2, Math.PI * 1.5, false);
  stick.add(mesh(extrudeProfile(stickShape, S.width, 0.05), 'body', 'StickMesh'));
  pin(stick, 0, 0, S.width + 0.5);
  pin(stick, S.pivotDistance, 0, S.width + 0.3);
  pin(stick, -back + 0.4, sTh * 0.35, S.width + 0.2);

  // =====================================================================
  // Cucharón (Bucket): hueco, con fondo curvo, paredes laterales y 5 dientes
  // =====================================================================
  const K = dims.bucket;
  const bucket = group('Bucket');
  bucket.position.set(S.pivotDistance, 0, 0);
  stick.add(bucket);
  const halfW = K.width / 2;
  const shell = profile.shell;
  // Concha curva (fondo + espalda) como franja de cuadriláteros a lo ancho.
  {
    const curve = new THREE.CatmullRomCurve3(shell.map(([x, y]) => new THREE.Vector3(x, y, 0)));
    const pts = curve.getPoints(28);
    const pos = []; const idx = [];
    pts.forEach((p) => { pos.push(p.x, p.y, -halfW + 0.06, p.x, p.y, halfW - 0.06); });
    for (let i = 0; i < pts.length - 1; i += 1) {
      const a = i * 2; const b = a + 1; const c = a + 2; const d = a + 3;
      idx.push(a, c, b, b, c, d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    bucket.add(mesh(g, mats.bucketShell, 'BucketMesh'));
    // Costillas exteriores de refuerzo sobre la espalda.
    for (const zr of [-0.45, 0, 0.45]) {
      const rib = new THREE.TubeGeometry(curve, 24, 0.04, 5, false);
      const m = mesh(rib, 'bucket');
      m.position.z = zr; m.scale.set(1.025, 1.025, 1);
      bucket.add(m);
    }
  }
  // Paredes laterales: perfil cerrado por la línea de la boca.
  {
    const side = new THREE.Shape();
    const curve = new THREE.SplineCurve(shell.map(([x, y]) => new THREE.Vector2(x, y)));
    const pts = curve.getPoints(28);
    side.moveTo(pts[0].x, pts[0].y);
    pts.slice(1).forEach((p) => side.lineTo(p.x, p.y));
    side.lineTo(pts[0].x, pts[0].y);
    const g = new THREE.ExtrudeGeometry(side, { depth: 0.08, bevelEnabled: false });
    for (const zs of [-1, 1]) {
      const wall = mesh(g, 'bucket');
      wall.position.z = zs > 0 ? halfW - 0.08 : -halfW;
      bucket.add(wall);
    }
  }
  // Borde frontal reforzado y dientes trapezoidales.
  const [lx, ly] = profile.lip; const [tx, ty] = profile.tip;
  const lipBar = mesh(new THREE.BoxGeometry(0.16, 0.1, K.width), 'bucket');
  lipBar.position.set(lx, ly, 0);
  lipBar.rotation.z = Math.atan2(ty - ly, tx - lx);
  bucket.add(lipBar);
  const teeth = group('BucketTeeth');
  bucket.add(teeth);
  const toothLen = Math.hypot(tx - lx, ty - ly);
  const tooth = new THREE.Shape();
  tooth.moveTo(0, -0.09); tooth.lineTo(toothLen, -0.03); tooth.lineTo(toothLen, 0.02); tooth.lineTo(0, 0.09); tooth.lineTo(0, -0.09);
  const toothGeo = new THREE.ExtrudeGeometry(tooth, { depth: 0.18, bevelEnabled: true, bevelSize: 0.02, bevelThickness: 0.02, bevelSegments: 1 });
  toothGeo.translate(0, 0, -0.09);
  for (let i = 0; i < K.teeth; i += 1) {
    const t = mesh(toothGeo, 'bucket');
    t.position.set(lx, ly, -halfW + 0.2 + i * (K.width - 0.4) / (K.teeth - 1));
    t.rotation.z = Math.atan2(ty - ly, tx - lx);
    teeth.add(t);
  }
  // Soporte superior de conexión con pasadores.
  for (const zs of [-1, 1]) {
    const ear = mesh(bevelBox(0.55, 0.45, 0.08, 0.02), 'bucket');
    ear.position.set(0.05, 0.12, zs * (S.width / 2 + 0.06));
    bucket.add(ear);
  }
  pin(bucket, 0, 0, S.width + 0.32);
  const cavity = new THREE.Object3D();
  cavity.name = 'BucketCavity';
  cavity.position.set(profile.cavity[0], profile.cavity[1], 0);
  bucket.add(cavity);
  const tipAnchor = new THREE.Object3D();
  tipAnchor.position.set(tx, ty, 0);
  bucket.add(tipAnchor);

  // =====================================================================
  // Cilindros hidráulicos: se reorientan entre sus anclajes cada cuadro
  // =====================================================================
  const H = dims.hydraulic;
  const hydraulics = group('HydraulicAssembly');
  upper.add(hydraulics);
  const anchor = (parent, x, y, z = 0) => { const o = new THREE.Object3D(); o.position.set(x, y, z); parent.add(o); return o; };
  const barrelGeo = track(new THREE.CylinderGeometry(H.barrelDiameter / 2, H.barrelDiameter / 2, 1, 16));
  barrelGeo.translate(0, 0.5, 0);
  const rodGeo = track(new THREE.CylinderGeometry(H.rodDiameter / 2, H.rodDiameter / 2, 1, 12));
  rodGeo.translate(0, 0.5, 0);
  const capGeo = track(new THREE.CylinderGeometry(H.barrelDiameter * 0.62, H.barrelDiameter * 0.62, 0.12, 16));
  function cylinder(name, a, b, barrelLen) {
    const g = group(name);
    const barrel = mesh(barrelGeo, 'barrel');
    const rod = mesh(rodGeo, 'rod');
    const cap = mesh(capGeo, 'barrel');
    g.add(barrel, rod, cap);
    hydraulics.add(g);
    return { g, barrel, rod, cap, a, b, barrelLen };
  }
  const cylinders = [
    // Brazo: de la cubierta frontal a la parte inferior del brazo, cerca del codo.
    cylinder('BoomCylinder', anchor(upper, Bm.footX + 1.0, U.baseHeight + U.deckHeight * 0.6, Bm.footZ), anchor(boom, kx * 0.95, ky - 0.9), H.barrelLength),
    // Brazo secundario: del lomo del brazo principal al extremo trasero del secundario.
    cylinder('StickCylinder', anchor(boom, kx - 0.2, ky + 0.85), anchor(stick, -back + 0.4, sTh * 0.35), H.barrelLength * 1.1),
    // Cucharón: del secundario (lado superior) a la orejeta del cucharón.
    cylinder('BucketCylinder', anchor(stick, 0.25, sTh + 0.18), anchor(bucket, -0.18, 0.55), H.barrelLength)
  ];
  for (const c of cylinders) {
    pin(c.a.parent, c.a.position.x, c.a.position.y, 0.62, c.a.position.z, 0.09);
    pin(c.b.parent, c.b.position.x, c.b.position.y, 0.62, c.b.position.z, 0.09);
  }
  const va = new THREE.Vector3(); const vb = new THREE.Vector3(); const dir = new THREE.Vector3();
  const yAxis = new THREE.Vector3(0, 1, 0);
  function updateHydraulics() {
    root.updateMatrixWorld(true);
    for (const c of cylinders) {
      c.a.getWorldPosition(va); c.b.getWorldPosition(vb);
      upper.worldToLocal(va); upper.worldToLocal(vb);
      dir.subVectors(vb, va);
      const d = dir.length();
      if (d < 1e-4) continue;
      dir.divideScalar(d);
      c.g.position.copy(va);
      c.g.quaternion.setFromUnitVectors(yAxis, dir);
      const bl = Math.min(c.barrelLen, d * 0.72);
      c.barrel.scale.set(1, bl, 1);
      c.cap.position.y = bl;
      c.rod.scale.set(1, d, 1);
    }
  }

  // =====================================================================
  // API del modelo
  // =====================================================================
  function applyPose(p) {
    root.position.set(p.x, 0, p.z);
    root.rotation.y = p.heading;
    upper.rotation.y = p.swing;
    boom.rotation.z = p.boom;
    stick.rotation.z = p.stick;
    bucket.rotation.z = p.bucket;
    updateTracks(p.trackL, p.trackR);
    updateHydraulics();
  }

  function setLamp(on) {
    mats.lamp.emissiveIntensity = on ? 2.2 : 0;
    spot.intensity = on ? 260 : 0;
  }

  return {
    root, upper, boom, stick, bucket, cavity, tipAnchor, lamp: lampGroup,
    applyPose, setLamp,
    dispose() { for (const d of disposables) d.dispose?.(); }
  };
}

/** Textura transparente con el número "970" (CanvasTexture). Devuelve null fuera del navegador. */
function make970Texture(THREE) {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 256; c.height = 102;
  const g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  g.fillStyle = '#151515';
  g.font = 'italic 900 78px "Arial Black", Arial, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('970', c.width / 2, c.height / 2 + 4);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
