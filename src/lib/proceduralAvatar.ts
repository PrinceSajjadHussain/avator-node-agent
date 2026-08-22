import * as THREE from "three";
import type { AvatarAppearance, Emotion } from "../types";

export interface ProceduralAvatarHandle {
  setMouthOpen: (v: number) => void;
  setListening: (v: boolean) => void;
  setThinking: (v: boolean) => void;
  setEmotion: (e: Emotion) => void;
  setAppearance: (a: AvatarAppearance) => void;
  dispose: () => void;
}

/** Per-emotion animation targets; the neutral set is the resting baseline. */
interface EmotionParams {
  mouthX: number;
  mouthY: number;
  mouthEmissive: THREE.Color;
  mouthEmissiveIntensity: number;
  skinEmissive: THREE.Color;
  skinEmissiveIntensity: number;
  headPitch: number;
  eyeScale: number;
  bobAmp: number;
  breathAmp: number;
  particleColor: THREE.Color;
}

const EMOTION_PARAMS: Record<Emotion, EmotionParams> = {
  neutral: {
    mouthX: 1,
    mouthY: 0,
    mouthEmissive: new THREE.Color(0x6ea8ff),
    mouthEmissiveIntensity: 0.3,
    skinEmissive: new THREE.Color(0x0f2a4d),
    skinEmissiveIntensity: 0.55,
    headPitch: 0,
    eyeScale: 1,
    bobAmp: 1,
    breathAmp: 1,
    particleColor: new THREE.Color(0x6ea8ff),
  },
  happy: {
    mouthX: 1.5,
    mouthY: 0.45,
    mouthEmissive: new THREE.Color(0xa9ccff),
    mouthEmissiveIntensity: 0.6,
    skinEmissive: new THREE.Color(0x1a3a66),
    skinEmissiveIntensity: 0.75,
    headPitch: -0.06,
    eyeScale: 1,
    bobAmp: 1.2,
    breathAmp: 1.15,
    particleColor: new THREE.Color(0xa9ccff),
  },
  sad: {
    mouthX: 0.72,
    mouthY: -0.12,
    mouthEmissive: new THREE.Color(0x274b6b),
    mouthEmissiveIntensity: 0.18,
    skinEmissive: new THREE.Color(0x0a1f38),
    skinEmissiveIntensity: 0.4,
    headPitch: 0.14,
    eyeScale: 0.92,
    bobAmp: 0.75,
    breathAmp: 0.8,
    particleColor: new THREE.Color(0x274b6b),
  },
  angry: {
    mouthX: 0.85,
    mouthY: 0.2,
    mouthEmissive: new THREE.Color(0xc9502a),
    mouthEmissiveIntensity: 0.5,
    skinEmissive: new THREE.Color(0x6e1d14),
    skinEmissiveIntensity: 0.65,
    headPitch: 0.1,
    eyeScale: 1.06,
    bobAmp: 1.35,
    breathAmp: 1.3,
    particleColor: new THREE.Color(0xff6a45),
  },
  surprised: {
    mouthX: 1.15,
    mouthY: 0.8,
    mouthEmissive: new THREE.Color(0xa9ccff),
    mouthEmissiveIntensity: 0.72,
    skinEmissive: new THREE.Color(0x1a3a66),
    skinEmissiveIntensity: 0.8,
    headPitch: -0.12,
    eyeScale: 1.42,
    bobAmp: 1.1,
    breathAmp: 1.1,
    particleColor: new THREE.Color(0xa9ccff),
  },
  thinking: {
    mouthX: 0.95,
    mouthY: 0,
    mouthEmissive: new THREE.Color(0xb98bff),
    mouthEmissiveIntensity: 0.45,
    skinEmissive: new THREE.Color(0x2a1a4d),
    skinEmissiveIntensity: 0.6,
    headPitch: -0.06,
    eyeScale: 1,
    bobAmp: 0.9,
    breathAmp: 0.9,
    particleColor: new THREE.Color(0xb98bff),
  },
};

const SHOULDER_BASE_SCALE = new THREE.Vector3(1, 0.55, 0.7);

/**
 * A stylized, procedural 3D "hologram" avatar built from primitives only
 * (no external GLTF asset needed). Used as a fallback when TalkingHead or
 * its GLB assets fail to load. Drives appearance colors, emotion
 * expressions and idle animations (blink, breathing, head turning).
 */
export function createProceduralAvatar(
  container: HTMLElement,
  appearance: AvatarAppearance,
  getReducedMotion: () => boolean = () => false
): ProceduralAvatarHandle {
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
    color: new THREE.Color(appearance.skin),
    emissive: EMOTION_PARAMS.neutral.skinEmissive.clone(),
    emissiveIntensity: EMOTION_PARAMS.neutral.skinEmissiveIntensity,
    metalness: 0.3,
    roughness: 0.35,
    transparent: true,
    opacity: 0.88,
  });
  const outfitMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(appearance.outfit),
    emissive: EMOTION_PARAMS.neutral.skinEmissive.clone().multiplyScalar(0.45),
    emissiveIntensity: 0.45,
    metalness: 0.35,
    roughness: 0.4,
    transparent: true,
    opacity: 0.88,
  });
  const hairMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(appearance.hair),
    emissive: new THREE.Color(appearance.hair).multiplyScalar(0.6),
    emissiveIntensity: 0.35,
    metalness: 0.15,
    roughness: 0.85,
    transparent: true,
    opacity: 0.95,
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

  const hairGeo = new THREE.SphereGeometry(1, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2);
  hairGeo.scale(0.88, 0.34, 0.92);
  const hair = new THREE.Mesh(hairGeo, hairMat);
  hair.position.y = 1.95;
  hair.rotation.x = 0.06;
  group.add(hair);

  const neckGeo = new THREE.CylinderGeometry(0.22, 0.3, 0.4, 16);
  const neck = new THREE.Mesh(neckGeo, skinMat);
  neck.position.y = 0.55;
  group.add(neck);

  const shouldersGeo = new THREE.SphereGeometry(1.15, 24, 16, 0, Math.PI * 2, 0, Math.PI / 2);
  const shoulders = new THREE.Mesh(shouldersGeo, outfitMat);
  shoulders.position.y = -0.15;
  shoulders.scale.copy(SHOULDER_BASE_SCALE);
  group.add(shoulders);
  const shouldersWire = new THREE.Mesh(shouldersGeo.clone(), wireMat);
  shouldersWire.position.copy(shoulders.position);
  shouldersWire.scale.copy(SHOULDER_BASE_SCALE).multiplyScalar(1.02);
  group.add(shouldersWire);

  const eyeGeo = new THREE.SphereGeometry(0.09, 16, 16);
  const eyeMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(appearance.eye),
    emissive: new THREE.Color(appearance.eye),
    emissiveIntensity: 1.4,
  });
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
  const mouthMat = new THREE.MeshStandardMaterial({
    color: 0x08152a,
    emissive: EMOTION_PARAMS.neutral.mouthEmissive.clone(),
    emissiveIntensity: EMOTION_PARAMS.neutral.mouthEmissiveIntensity,
  });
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
  let emotion: Emotion = "neutral";
  let emotionK = 0;
  let blinkT = 0;
  let nextBlinkAt = 2 + Math.random() * 3;
  let lookT = 0;
  let nextLookAt = 3 + Math.random() * 4;
  let lookYaw = 0;
  let lookYawTarget = 0;
  const tmpColor = new THREE.Color();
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
  function setEmotion(e: Emotion) {
    emotion = e;
  }
  function setAppearance(a: AvatarAppearance) {
    appearance = a;
    skinMat.color.set(a.skin);
    outfitMat.color.set(a.outfit);
    hairMat.color.set(a.hair);
    hairMat.emissive.set(a.hair).multiplyScalar(0.6);
    eyeMat.color.set(a.eye);
    eyeMat.emissive.set(a.eye);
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
    const reduced = getReducedMotion();
    const amp = reduced ? 0.3 : 1;

    const engaged = listening || thinking || mouthOpen > 0.06;

    const targetK = emotion === "neutral" ? 0 : 1;
    emotionK += (targetK - emotionK) * Math.min(1, dt * 5);
    const n = EMOTION_PARAMS.neutral;
    const p = EMOTION_PARAMS[emotion];
    const k = emotionK;
    const mouthX = n.mouthX + (p.mouthX - n.mouthX) * k;
    const mouthY = n.mouthY + (p.mouthY - n.mouthY) * k;
    const headPitch = n.headPitch + (p.headPitch - n.headPitch) * k;
    const eyeScale = n.eyeScale + (p.eyeScale - n.eyeScale) * k;
    const bobAmp = n.bobAmp + (p.bobAmp - n.bobAmp) * k;
    const breathAmp = n.breathAmp + (p.breathAmp - n.breathAmp) * k;
    const mouthInt = n.mouthEmissiveIntensity + (p.mouthEmissiveIntensity - n.mouthEmissiveIntensity) * k;
    const skinInt = n.skinEmissiveIntensity + (p.skinEmissiveIntensity - n.skinEmissiveIntensity) * k;

    tmpColor.lerpColors(n.mouthEmissive, p.mouthEmissive, k);
    mouthMat.emissive.copy(tmpColor);
    mouthMat.emissiveIntensity = mouthInt;

    tmpColor.lerpColors(n.skinEmissive, p.skinEmissive, k);
    skinMat.emissive.copy(tmpColor);
    skinMat.emissiveIntensity = skinInt;
    outfitMat.emissive.copy(tmpColor).multiplyScalar(0.45);
    outfitMat.emissiveIntensity = skinInt * 0.85;

    tmpColor.lerpColors(n.particleColor, p.particleColor, k);
    particleMat.color.copy(tmpColor);

    // idle head turning: occasionally look to a side, then drift back
    if (!engaged) {
      lookT += dt;
      if (lookT > nextLookAt) {
        lookT = 0;
        nextLookAt = 3.5 + Math.random() * 4;
        lookYawTarget = (Math.random() < 0.5 ? -1 : 1) * (0.18 + Math.random() * 0.3) * amp;
      } else if (Math.random() < 0.012) {
        lookYawTarget = 0;
      }
    } else {
      lookT = 0;
      lookYawTarget = 0;
    }
    lookYaw += (lookYawTarget - lookYaw) * Math.min(1, dt * 2.2);

    // idle bob + sway
    group.position.y = Math.sin(t * 0.9) * 0.02 * bobAmp * amp;
    group.rotation.y = Math.sin(t * 0.35) * 0.08 * amp;
    head.rotation.x = Math.sin(t * 0.5) * 0.03 * amp + headPitch + lookYaw * 0.18;
    head.rotation.y = lookYaw;

    const leanTarget = listening ? 0.06 : 0;
    group.rotation.x += (leanTarget - group.rotation.x) * 0.05;

    if (thinking) {
      head.rotation.z = Math.sin(t * 2.2) * 0.04;
    } else {
      head.rotation.z *= 0.9;
    }

    // subtle breathing: shoulders rise and expand slowly
    const breath = Math.sin(t * 1.35);
    shoulders.scale.y = SHOULDER_BASE_SCALE.y * (1 + breath * 0.03 * breathAmp * amp);
    shoulders.scale.x = SHOULDER_BASE_SCALE.x * (1 + breath * 0.015 * breathAmp * amp);
    shoulders.scale.z = SHOULDER_BASE_SCALE.z * (1 + breath * 0.012 * breathAmp * amp);
    shoulders.position.y = -0.15 + breath * 0.01 * breathAmp * amp;

    mouthOpen += (targetMouthOpen - mouthOpen) * 0.35;
    mouth.scale.x = mouthX;
    mouth.scale.y = 1 + mouthOpen * 6 + mouthY * 1.2;
    mouth.position.y = 0.92 - mouthOpen * 0.05 - mouthY * 0.09;

    eyeL.scale.setScalar(eyeScale);
    eyeR.scale.setScalar(eyeScale);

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

  return { setMouthOpen, setListening, setThinking, setEmotion, setAppearance, dispose };
}
