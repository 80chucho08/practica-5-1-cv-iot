// Punto de entrada público del simulador 3D de la excavadora (reutilizable en otras apps, p. ej. CONTROL).
//
//   import { createCraneSim } from './crane-sim/index.js';
//   const sim = createCraneSim(contenedor, { theme: 'dark' });
//   sim.setActive('GRUA_IZQUIERDA');   // símbolo sostenido del controlador
//   sim.stop();                        // DETENER
//   sim.toggleLight();                 // comando Luz (toggle)
//
// La página debe declarar un import map para 'three' y 'three/addons/' (ver docs/grua-3d.md).
export { createCraneSim } from './scene.js';
export { createCraneState, forwardKinematics, solveGroundBoom, cycleTarget } from './state.js';
export { DIMS, MATERIALS, KINEMATICS, CYCLES, SYMBOL_ACTIONS, SCENE, BUCKET_PROFILE } from './config.js';
