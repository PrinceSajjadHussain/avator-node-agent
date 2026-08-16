import * as THREE from "three";

export interface ProceduralAvatarHandle {
  setMouthOpen: (v: number) => void;
  setListening: (v: boolean) => void;
  setThinking: (v: boolean) => void;
  dispose: () => void;
}

/**
 * A stylized, procedural 3D "hologram" avatar built from primitives only
 * (no external GLTF asset needed). Used as a fallback when TalkingHead or
 * its GLB assets fail to load.
 */
export function createProceduralAvatar(container: HTMLElement): ProceduralAvatarHandle {
  const scene = new THREE.Scene();

  const camera = new THREE.PerspectiveCamera(32, container.clientWidth / container.clientHeight, 0.1, 100);
  camera.position.set(0, 0.15, 6.4);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(container.clientWidth, container.clientHeight);
  renderer.setClearColor(0x000000, 0);
  container.appendChild(renderer.domElement);

  const cyan = 0x6ea8ff;
  const cyanBright = 0xa9ccff;

  const rim = new THREE.DirectionalLight(cyanBright, 1.1);
  rim.position.set(-2, 2, 3);
  scene.add(rim);
  const fill = new THREE.PointLight(cyan, 0.7, 10);
  fill.position.set(2, -1, 3);
  scene.add(fill);
  scene.add(new THREE.AmbientLight(0x334466, 0.55));

  const skinMat = new THREE.MeshStandardMaterial({
    color: 0x1a2740,
    emissive: 0x0f2a4d,
    emissiveIntensity: 0.55,
    metalness: 0.3,
    roughness: 0.35,
    transparent: true,
    opacity: 0.88,
  });
  const wireMat = new THREE.MeshBasicMaterial({ color: cyanBright, wireframe: true, transparent: true, opacity: 0.25 });

  const group = new THREE.Group();
  scene.add(group);

  const headGeo = new THREE.SphereGeometry(1, 32, 32);
  headGeo.scale(0.82, 1, 0.86);
  const head = new THREE.Mesh(headGeo, skinMat);
  head.position.y = 1.15;
  group.add(head);
  const headWire = new THREE.Mesh(headGeo.clone(), wireMat);
  headWire.position.copy(head.position);
  headWire.scale.setScalar(1.015);
  group.add(headWire);

  const neckGeo = new THREE.CylinderGeometry(0.22, 0.3, 0.4, 16);
  const neck = new THREE.Mesh(neckGeo, skinMat);
  neck.position.y = 0.55;
  group.add(neck);

  const shouldersGeo = new THREE.SphereGeometry(1.15, 24, 16, 0, Math.PI * 2, 0, Math.PI / 2);
  const shoulders = new THREE.Mesh(shouldersGeo, skinMat);
  shoulders.position.y = -0.15;
  shoulders.scale.set(1, 0.55, 0.7);
  group.add(shoulders);
  const shouldersWire = new THREE.Mesh(shouldersGeo.clone(), wireMat);
  shouldersWire.position.copy(shoulders.position);
  shouldersWire.scale.copy(shoulders.scale).multiplyScalar(1.02);
  group.add(shouldersWire);

  const eyeGeo = new THREE.SphereGeometry(0.09, 16, 16);
  const eyeMat = new THREE.MeshStandardMaterial({ color: cyanBright, emissive: cyanBright, emissiveIntensity: 1.4 });
  const eyeL = new THREE.Mesh(eyeGeo, eyeMat);
  eyeL.position.set(-0.27, 1.22, 0.72);
  const eyeR = new THREE.Mesh(eyeGeo, eyeMat);
  eyeR.position.set(0.27, 1.22, 0.72);
  group.add(eyeL, eyeR);

  const lidGeo = new THREE.BoxGeometry(0.2, 0.02, 0.12);
  const lidMat = new THREE.MeshBasicMaterial({ color: 0x0a1428 });
  const lidL = new THREE.Mesh(lidGeo, lidMat);
  lidL.position.set(-0.27, 1.22, 0.74);
  lidL.visible = false;
  const lidR = new THREE.Mesh(lidGeo, lidMat);
  lidR.position.set(0.27, 1.22, 0.74);
  lidR.visible = false;
  group.add(lidL, lidR);

  const mouthGeo = new THREE.BoxGeometry(0.22, 0.05, 0.08);
  const mouthMat = new THREE.MeshStandardMaterial({ color: 0x08152a, emissive: cyan, emissiveIntensity: 0.3 });
  const mouth = new THREE.Mesh(mouthGeo, mouthMat);
  mouth.position.set(0, 0.92, 0.74);
  group.add(mouth);

  const particleCount = 140;
  const particleGeo = new THREE.BufferGeometry();
  const positions = new Float32Array(particleCount * 3);
  for (let i = 0; i < particleCount; i++) {
    const r = 2.2 + Math.random() * 1.4;
    const theta = Math.random() * Math.PI * 2;
    const y = (Math.random() - 0.3) * 3.2;
    positions[i * 3] = Math.cos(theta) * r;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = Math.sin(theta) * r - 1;
  }
  particleGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  const particleMat = new THREE.PointsMaterial({ color: cyan, size: 0.02, transparent: true, opacity: 0.5 });
  const particles = new THREE.Points(particleGeo, particleMat);
  scene.add(particles);

  let mouthOpen = 0;
  let targetMouthOpen = 0;
  let listening = false;
  let thinking = false;
  let blinkT = 0;
  let nextBlinkAt = 2 + Math.random() * 3;
  const clock = new THREE.Clock();
  let rafId = 0;
  let disposed = false;

  function setMouthOpen(v: number) {
    targetMouthOpen = Math.max(0, Math.min(1, v));
  }
  function setListening(v: boolean) {
    listening = v;
  }
  function setThinking(v: boolean) {
    thinking = v;
  }

  function doBlink() {
    lidL.visible = true;
    lidR.visible = true;
    setTimeout(() => {
      lidL.visible = false;
      lidR.visible = false;
    }, 110);
  }

  function animate() {
    if (disposed) return;
    rafId = requestAnimationFrame(animate);
    const dt = clock.getDelta();
    const t = clock.elapsedTime;

    group.position.y = Math.sin(t * 0.9) * 0.02;
    group.rotation.y = Math.sin(t * 0.35) * 0.08;
    head.rotation.x = Math.sin(t * 0.5) * 0.03;

    const leanTarget = listening ? 0.06 : 0;
    group.rotation.x += (leanTarget - group.rotation.x) * 0.05;

    if (thinking) {
      head.rotation.z = Math.sin(t * 2.2) * 0.04;
    } else {
      head.rotation.z *= 0.9;
    }

    mouthOpen += (targetMouthOpen - mouthOpen) * 0.35;
    mouth.scale.y = 1 + mouthOpen * 6;
    mouth.position.y = 0.92 - mouthOpen * 0.05;

    blinkT += dt;
    if (blinkT > nextBlinkAt) {
      blinkT = 0;
      nextBlinkAt = 2.5 + Math.random() * 3.5;
      doBlink();
    }

    particles.rotation.y = t * (listening || thinking ? 0.12 : 0.04);
    particleMat.opacity = thinking ? 0.75 : 0.4;

    renderer.render(scene, camera);
  }

  function handleResize() {
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (w === 0 || h === 0) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  }
  window.addEventListener("resize", handleResize);

  animate();

  function dispose() {
    disposed = true;
    cancelAnimationFrame(rafId);
    window.removeEventListener("resize", handleResize);
    renderer.dispose();
    if (renderer.domElement.parentNode === container) container.removeChild(renderer.domElement);
  }

  return { setMouthOpen, setListening, setThinking, dispose };
}
