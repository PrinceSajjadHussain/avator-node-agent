import * as THREE from "three";
import type { AvatarAppearance, Emotion } from "../types";

export interface ProceduralAvatarHandle {
  setMouthOpen: (v: number) => void;
  setListening: (v: boolean) => void;
  setThinking: (v: boolean) => void;
  setEmotion: (e: Emotion, intensity?: number) => void;
  setAppearance: (a: AvatarAppearance) => void;
  /** nx/ny normalized -1..1 (x: left/right, y: down/up). Pass null to release gaze. */
  setGazeTarget: (nx: number | null, ny?: number) => void;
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
  /** Speed multipliers — how much faster/slower gestures play at full
   *  intensity of this emotion (e.g. excited/angry breathe & bob faster,
   *  sad slower). Blended by intensity alongside the magnitude fields
   *  above so "how strong" and "how fast" move together. */
  bobFreqMul: number;
  breathFreqMul: number;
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
    bobFreqMul: 1,
    breathFreqMul: 1,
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
    bobFreqMul: 1.15,
    breathFreqMul: 1.1,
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
    bobFreqMul: 0.8,
    breathFreqMul: 0.75,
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
    bobFreqMul: 1.4,
    breathFreqMul: 1.35,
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
    bobFreqMul: 1.2,
    breathFreqMul: 1.15,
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
    bobFreqMul: 0.9,
    breathFreqMul: 0.9,
  },
  excited: {
    // A punchier, faster variant of "happy" — wider mouth, brighter glow,
    // bigger bob/breath amplitude so idle motion reads as more energetic.
    mouthX: 1.65,
    mouthY: 0.55,
    mouthEmissive: new THREE.Color(0xc9e2ff),
    mouthEmissiveIntensity: 0.85,
    skinEmissive: new THREE.Color(0x224a80),
    skinEmissiveIntensity: 0.9,
    headPitch: -0.08,
    eyeScale: 1.15,
    bobAmp: 1.6,
    breathAmp: 1.4,
    particleColor: new THREE.Color(0xc9e2ff),
    bobFreqMul: 1.6,
    breathFreqMul: 1.5,
  },
  confused: {
    // Tilted, slightly asymmetric-reading mouth and dimmer glow — visually
    // distinct from "thinking" (which is calmer/more settled).
    mouthX: 0.8,
    mouthY: -0.05,
    mouthEmissive: new THREE.Color(0xd9a94a),
    mouthEmissiveIntensity: 0.35,
    skinEmissive: new THREE.Color(0x3a2a10),
    skinEmissiveIntensity: 0.5,
    headPitch: 0.05,
    eyeScale: 0.98,
    bobAmp: 0.85,
    breathAmp: 0.85,
    particleColor: new THREE.Color(0xd9a94a),
    bobFreqMul: 0.95,
    breathFreqMul: 0.95,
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
  let emotionIntensity = 1;
  let emotionK = 0;
  let bobPhase = 0;
  let breathPhase = 0;
  let blinkT = 0;
  let nextBlinkAt = 2 + Math.random() * 3;
  let lookT = 0;
  let nextLookAt = 3 + Math.random() * 4;
  let lookYaw = 0;
  let lookYawTarget = 0;
  // ---- gaze tracking (cursor / detected face) ----
  // When active, overrides the idle random look-around above so the avatar
  // visibly tracks a point instead of glancing around on its own timer.
  let gazeActive = false;
  let gazeYawTarget = 0;
  let gazePitchTarget = 0;
  let gazeYaw = 0;
  let gazePitch = 0;
  const tmpColor = new THREE.Color();
  const clock = new THREE.Clock();
  let rafId = 0;
  let disposed = false;

  // ---- idle micro-expressions ----
  // Breathing isn't perfectly metronomic: rate and depth drift slowly so the
  // avatar reads as alive rather than looped. A slow two-oscillator drift
  // keeps it smooth without ever repeating on a fixed period.
  let breathRateDrift = 0;
  let breathDepthDrift = 0;
  // Eye-widen "brow" accent: a brief, subtle widening of the eyes that reads
  // as an eyebrow raise on a rig with no brow mesh. Fires occasionally while
  // idle, never while speaking/listening/thinking (would read as distracting).
  let browT = 0;
  let nextBrowAt = 5 + Math.random() * 7;
  let browPulse = 0; // 0..1, eases in/out
  let browPulseDir = 0;
  // Occasional double-blink: after a normal blink, small chance of a quick
  // second blink shortly after — a common natural micro-pattern.
  let pendingDoubleBlinkAt: number | null = null;

  function setMouthOpen(v: number) {
    targetMouthOpen = Math.max(0, Math.min(1, v));
  }
  function setListening(v: boolean) {
    listening = v;
  }
  function setThinking(v: boolean) {
    thinking = v;
  }
  function setEmotion(e: Emotion, intensity = 1) {
    emotion = e;
    emotionIntensity = Math.max(0, Math.min(1, intensity));
  }
  function setGazeTarget(nx: number | null, ny = 0) {
    if (nx === null) {
      gazeActive = false;
      gazeYawTarget = 0;
      gazePitchTarget = 0;
      return;
    }
    gazeActive = true;
    // Clamp and scale down so the head doesn't snap fully toward extreme
    // cursor positions near the edge of the stage — reads as tracking
    // rather than a rigid puppet.
    const cx = Math.max(-1, Math.min(1, nx));
    const cy = Math.max(-1, Math.min(1, ny));
    gazeYawTarget = cx * 0.42;
    gazePitchTarget = -cy * 0.28;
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

    // Blend target is scaled by intensity rather than always snapping to 1
    // — a low-intensity emotion settles at a partial mix of neutral/full
    // params instead of the avatar discretely swapping poses. Gesture
    // speed (breath/bob rate below) rides on the same `k`, so it scales
    // together with expression magnitude instead of separately.
    const targetK = emotion === "neutral" ? 0 : emotionIntensity;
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
    const bobFreqMul = n.bobFreqMul + (p.bobFreqMul - n.bobFreqMul) * k;
    const breathFreqMul = n.breathFreqMul + (p.breathFreqMul - n.breathFreqMul) * k;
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

    // idle head turning: occasionally look to a side, then drift back.
    // Suppressed while a gaze target (cursor/face) is active, since that
    // takes over head yaw/pitch directly below.
    if (!engaged && !gazeActive) {
      lookT += dt;
      if (lookT > nextLookAt) {
        lookT = 0;
        nextLookAt = 3.5 + Math.random() * 4;
        lookYawTarget = (Math.random() < 0.5 ? -1 : 1) * (0.18 + Math.random() * 0.3) * amp;
      } else if (Math.random() < 0.012) {
        lookYawTarget = 0;
      }
    } else if (!gazeActive) {
      lookT = 0;
      lookYawTarget = 0;
    }
    lookYaw += (lookYawTarget - lookYaw) * Math.min(1, dt * 2.2);

    // gaze tracking: eases toward the target yaw/pitch a bit faster than
    // idle look-around so it reads as responsive rather than lazy, but
    // still not instant (avoids a robotic snap-to-cursor feel).
    gazeYaw += (gazeYawTarget - gazeYaw) * Math.min(1, dt * 4.5);
    gazePitch += (gazePitchTarget - gazePitch) * Math.min(1, dt * 4.5);

    // idle bob + sway. Uses an accumulated phase (rather than t*freq
    // directly) so bobFreqMul changing mid-animation as emotionK blends
    // never causes a phase jump — the oscillator just speeds up/slows
    // down smoothly, same as the amplitude does.
    bobPhase += dt * 0.9 * bobFreqMul * amp;
    group.position.y = Math.sin(bobPhase) * 0.02 * bobAmp * amp;
    group.rotation.y = Math.sin(t * 0.35) * 0.08 * amp;
    const effectiveYaw = gazeActive ? gazeYaw : lookYaw;
    head.rotation.x = Math.sin(t * 0.5) * 0.03 * amp + headPitch + effectiveYaw * 0.18 + (gazeActive ? gazePitch : 0);
    head.rotation.y = effectiveYaw;
    // subtle eye-only counter-shift on top of head rotation, like real gaze
    // where the eyes lead a head turn — cheap since the eyes are separate
    // meshes on this rig rather than a single face texture.
    const eyeGazeX = gazeActive ? gazeYawTarget * 0.6 : 0;
    const eyeGazeY = gazeActive ? -gazePitchTarget * 0.5 : 0;
    eyeL.position.x = -0.27 + eyeGazeX * 0.06;
    eyeR.position.x = 0.27 + eyeGazeX * 0.06;
    eyeL.position.y = 1.22 + eyeGazeY * 0.04;
    eyeR.position.y = 1.22 + eyeGazeY * 0.04;
    lidL.position.x = eyeL.position.x;
    lidR.position.x = eyeR.position.x;
    lidL.position.y = eyeL.position.y + 0.02;
    lidR.position.y = eyeR.position.y + 0.02;

    const leanTarget = listening ? 0.06 : 0;
    group.rotation.x += (leanTarget - group.rotation.x) * 0.05;

    if (thinking) {
      head.rotation.z = Math.sin(t * 2.2) * 0.04;
    } else {
      head.rotation.z *= 0.9;
    }

    // subtle breathing: shoulders rise and expand slowly, with slow drift in
    // rate and depth so it never reads as a perfectly looping animation
    breathRateDrift += dt * 0.05;
    breathDepthDrift += dt * 0.037;
    const breathRate = 1.35 + Math.sin(breathRateDrift) * 0.12;
    const breathDepthMul = 1 + Math.sin(breathDepthDrift) * 0.22;
    // Same accumulated-phase approach as bobPhase above, so breathFreqMul
    // (emotion-driven "how fast is it breathing") blends smoothly too.
    breathPhase += dt * breathRate * breathFreqMul;
    const breath = Math.sin(breathPhase);
    shoulders.scale.y = SHOULDER_BASE_SCALE.y * (1 + breath * 0.03 * breathAmp * breathDepthMul * amp);
    shoulders.scale.x = SHOULDER_BASE_SCALE.x * (1 + breath * 0.015 * breathAmp * breathDepthMul * amp);
    shoulders.scale.z = SHOULDER_BASE_SCALE.z * (1 + breath * 0.012 * breathAmp * breathDepthMul * amp);
    shoulders.position.y = -0.15 + breath * 0.01 * breathAmp * breathDepthMul * amp;

    mouthOpen += (targetMouthOpen - mouthOpen) * 0.35;
    mouth.scale.x = mouthX;
    mouth.scale.y = 1 + mouthOpen * 6 + mouthY * 1.2;
    mouth.position.y = 0.92 - mouthOpen * 0.05 - mouthY * 0.09;

    // brow-raise accent: only while genuinely idle, so it never competes
    // with speaking/listening/thinking motion
    if (!engaged) {
      browT += dt;
      if (browPulseDir === 0 && browT > nextBrowAt) {
        browT = 0;
        nextBrowAt = 6 + Math.random() * 9;
        browPulseDir = 1;
      }
      if (browPulseDir === 1) {
        browPulse += dt * 3.2;
        if (browPulse >= 1) {
          browPulse = 1;
          browPulseDir = -1;
        }
      } else if (browPulseDir === -1) {
        browPulse -= dt * 1.6;
        if (browPulse <= 0) {
          browPulse = 0;
          browPulseDir = 0;
        }
      }
    } else {
      browPulseDir = 0;
      browPulse = Math.max(0, browPulse - dt * 4);
    }
    const browEase = browPulse * browPulse * (3 - 2 * browPulse); // smoothstep
    const browEyeScale = eyeScale * (1 + browEase * 0.12 * amp);
    eyeL.scale.setScalar(browEyeScale);
    eyeR.scale.setScalar(browEyeScale);
    // pairs with a very slight head lift, like a real brow raise
    head.position.y = 1.15 + browEase * 0.012 * amp;

    blinkT += dt;
    if (blinkT > nextBlinkAt) {
      blinkT = 0;
      nextBlinkAt = 2.5 + Math.random() * 3.5;
      doBlink();
      // ~22% chance of a natural quick double-blink shortly after
      if (Math.random() < 0.22) {
        pendingDoubleBlinkAt = t + 0.18 + Math.random() * 0.12;
      }
    }
    if (pendingDoubleBlinkAt !== null && t >= pendingDoubleBlinkAt) {
      pendingDoubleBlinkAt = null;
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

  return { setMouthOpen, setListening, setThinking, setEmotion, setAppearance, setGazeTarget, dispose };
}
