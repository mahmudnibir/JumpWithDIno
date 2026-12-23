import React, { useCallback, useEffect, useRef, useState } from 'react';

// --- TYPES & INTERFACES ---

interface ExtendedWindow extends Window {
  webkitAudioContext?: typeof AudioContext;
}

interface Landmark {
  x: number;
  y: number;
  z?: number;
  visibility?: number;
}

type ControlMode = 'workout' | 'vertical' | 'pinch' | 'head' | 'manual';
type Lane = -1 | 0 | 1; // -1 = Left, 0 = Center, 1 = Right
type Stance = 'low' | 'mid' | 'high'; // Squat, Stand, Overhead Reach / Jump
type SensitivityLevel = 'low' | 'medium' | 'high';
type TrackingQuality = 'none' | 'upper' | 'full' | 'hand' | 'manual';

type ObstacleKind = 'gate-squat' | 'hurdle-high' | 'pillar' | 'gem' | 'shield';

interface TrackItem {
  active: boolean;
  resolved: boolean;
  kind: ObstacleKind;
  lane: Lane;
  heightZone: Stance;
  z: number; // 1.0 (horizon) -> 0.0 (foreground)
  pulsePhase: number;
}

interface Particle {
  active: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  color: string;
  size: number;
}

interface Callout {
  active: boolean;
  text: string;
  x: number;
  y: number;
  life: number;
  color: string;
}

interface VisionState {
  visionFileset: any;
  poseLandmarker: any;
  handLandmarker: any;
  lastVideoTime: number;
  poseResults: { landmarks?: Landmark[][] } | undefined;
  handResults: { landmarks?: Landmark[][] } | undefined;
  // Calibrated standing reference
  baselineCenterX: number | null;
  baselineShoulderY: number | null;
  baselineTorsoScale: number;
  baselineHeadOffset: number | null;
  smoothedX: number;
  smoothedY: number;
  smoothedHeadX: number;
  smoothedHeadOffset: number;
  lastPredictionTime: number;
  // Detected live posture
  detectedLane: Lane;
  detectedStance: Stance;
}

interface WorkoutStats {
  squats: number;
  reaches: number;
  dodges: number;
  gems: number;
  activeSeconds: number;
}

interface EngineState {
  running: boolean;
  hasStarted: boolean;
  score: number;
  highScore: number;
  shields: number;
  combo: number;
  maxCombo: number;
  speed: number;
  lastTime: number;
  spawnTimer: number;
  patternStep: number;
  trackOffset: number;
  hitFlash: number;
  runnerCycle: number;
  // Smooth interpolated player state
  targetLane: Lane;
  targetStance: Stance;
  smoothLanePos: number;
  smoothHeightPos: number; // 0 = squat, 0.5 = stand, 1.0 = reach/high
  bodyTilt: number;
  camSway: number;
  prevLaneForDodge: Lane;
  // Pools
  items: TrackItem[];
  particles: Particle[];
  callouts: Callout[];
  animationId: number;
  visionAnimationId: number;
  cameraReady: boolean;
  world: { width: number; height: number };
  // Exercise reps
  stats: WorkoutStats;
  elapsedRunTime: number;
  lastRepSyncedTime: number;
}

// --- CONSTANTS ---

const BEST_SCORE_KEY = 'pulse_gate_best_score_v1';

const CONTROL_MODES: Array<{
  id: ControlMode;
  label: string;
  hint: string;
}> = [
  {
    id: 'workout',
    label: 'Full Workout',
    hint: 'Step Left/Right to steer · Squat for overhead gates · Raise arms overhead (or jump) over hurdles',
  },
  {
    id: 'vertical',
    label: 'Squat & Reach',
    hint: 'Great for small spaces: stay centered, Squat under beams and Raise Arms overhead over hurdles',
  },
  {
    id: 'pinch',
    label: 'Thumb Pinch',
    hint: 'Desk mode: move hand Left/Right to steer · Pinch thumb + index to boost High · Fist to Squat',
  },
  {
    id: 'head',
    label: 'Head Tilt',
    hint: 'Hands-free: tilt head Left/Right to steer · Lift chin up for High · Bow down to Squat',
  },
  {
    id: 'manual',
    label: 'Touch / Keys',
    hint: 'Swipe on screen, tap buttons below, or use Arrow / WASD keys anytime',
  },
];

const SENSITIVITY_CONFIG: Record<
  SensitivityLevel,
  {
    laneDeadzone: number;
    squatDropRatio: number;
    reachRiseRatio: number;
    pinchRatio: number;
    headTiltRatio: number;
    headLiftRatio: number;
  }
> = {
  low: {
    laneDeadzone: 0.62,
    squatDropRatio: 0.22,
    reachRiseRatio: 0.20,
    pinchRatio: 0.28,
    headTiltRatio: 0.22,
    headLiftRatio: 0.20,
  },
  medium: {
    laneDeadzone: 0.45,
    squatDropRatio: 0.16,
    reachRiseRatio: 0.15,
    pinchRatio: 0.37,
    headTiltRatio: 0.15,
    headLiftRatio: 0.14,
  },
  high: {
    laneDeadzone: 0.30,
    squatDropRatio: 0.11,
    reachRiseRatio: 0.10,
    pinchRatio: 0.46,
    headTiltRatio: 0.10,
    headLiftRatio: 0.09,
  },
};

const COLORS = {
  BG_SKY_TOP: '#0f172a',
  BG_SKY_BOTTOM: '#1e293b',
  TRACK_SURFACE: '#18181b',
  TRACK_BORDER: '#f59e0b',
  LANE_LINE: 'rgba(255, 255, 255, 0.14)',
  GATE_SQUAT: '#f59e0b',
  HURDLE_HIGH: '#f43f5e',
  PILLAR: '#475569',
  GEM: '#10b981',
  SHIELD: '#38bdf8',
  RUNNER_MAIN: '#f8fafc',
  RUNNER_ACCENT: '#f59e0b',
};

// --- AUDIO SYNTHESIS ---

const SoundFX = {
  ctx: null as AudioContext | null,

  init: () => {
    try {
      if (!SoundFX.ctx) {
        const Win = window as ExtendedWindow;
        const AudioCtx = window.AudioContext || Win.webkitAudioContext;
        if (!AudioCtx) return;
        SoundFX.ctx = new AudioCtx();
      }
      if (SoundFX.ctx.state === 'suspended') {
        SoundFX.ctx.resume();
      }
    } catch {
      // Ignore audio errors
    }
  },

  playTone: (freqStart: number, freqEnd: number, duration: number, type: OscillatorType, vol = 0.08) => {
    const ctx = SoundFX.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), t + duration);
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.002, t + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + duration);
  },

  playCollect: (combo: number) => {
    const pitch = Math.min(980, 440 + combo * 35);
    SoundFX.playTone(pitch, pitch * 1.35, 0.11, 'triangle', 0.09);
  },

  playClearGate: () => {
    SoundFX.playTone(320, 520, 0.09, 'sine', 0.06);
  },

  playShieldGain: () => {
    SoundFX.playTone(520, 880, 0.18, 'triangle', 0.09);
  },

  playHit: () => {
    SoundFX.playTone(170, 55, 0.25, 'sawtooth', 0.11);
  },
};

// --- PERSPECTIVE HELPERS ---

const depthScale = (z: number) => 0.16 + 0.84 * Math.pow(Math.max(0, Math.min(1, 1 - z)), 2.0);

const getTrackMetrics = (width: number, height: number, z: number, camSway = 0) => {
  const horizonY = height * 0.27;
  const playerFloorY = height * 0.89;
  const clampedZ = Math.max(0, Math.min(1, z));
  const norm = Math.pow(1 - clampedZ, 2.05);
  const scale = 0.15 + 0.85 * norm;
  const floorY = horizonY + (playerFloorY - horizonY) * norm;
  const trackHalfW = width * 0.44 * scale;
  const unitH = height * 0.42 * scale;
  // Subtle perspective parallax shift strongest near horizon, anchored at player
  const centerX = width / 2 + camSway * (1 - norm);
  return { floorY, trackHalfW, unitH, scale, horizonY, playerFloorY, centerX };
};

const getLaneCenterX = (centerX: number, trackHalfW: number, lanePos: number) =>
  centerX + lanePos * (trackHalfW * 0.64);

// --- HIGH-CRAFT VOLUMETRIC RUNNER SPRITE ---

const drawTaperedLimb = (
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  r1: number,
  x2: number,
  y2: number,
  r2: number,
  fill: string
) => {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 0.5) return;
  const nx = -dy / len;
  const ny = dx / len;

  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.moveTo(x1 + nx * r1, y1 + ny * r1);
  ctx.lineTo(x2 + nx * r2, y2 + ny * r2);
  ctx.arc(x2, y2, r2, Math.atan2(ny, nx), Math.atan2(-ny, -nx));
  ctx.lineTo(x1 - nx * r1, y1 - ny * r1);
  ctx.arc(x1, y1, r1, Math.atan2(-ny, -nx), Math.atan2(ny, nx));
  ctx.closePath();
  ctx.fill();
};

const drawRunner = (
  ctx: CanvasRenderingContext2D,
  x: number,
  floorY: number,
  unitH: number,
  heightPos: number, // 0 = squat, 0.5 = stand, 1.0 = reach/high
  cycle: number,
  hitFlash: number,
  tiltAngle: number,
  combo = 1
) => {
  const squatFactor = heightPos < 0.45 ? (0.45 - heightPos) / 0.45 : 0; // 0..1
  const reachFactor = heightPos > 0.55 ? (heightPos - 0.55) / 0.45 : 0; // 0..1
  const liftY = reachFactor * unitH * 0.36;

  const primarySuit = hitFlash > 0 ? '#fecdd3' : '#f8fafc';
  const shadedSuit = hitFlash > 0 ? '#fda4af' : '#cbd5e1';
  const rearLimb = hitFlash > 0 ? '#fb7185' : '#94a3b8';
  const darkTrim = '#0f172a';
  const armorMid = '#1e293b';
  const stanceGlow =
    hitFlash > 0
      ? '#ef4444'
      : reachFactor > 0.35
        ? '#10b981'
        : squatFactor > 0.35
          ? '#38bdf8'
          : '#f59e0b';

  // 1. Soft Ground Contact Shadow & Stance Energy Halo
  const shadowScale = 1 - reachFactor * 0.34 + squatFactor * 0.22;
  const shadowGrad = ctx.createRadialGradient(
    x,
    floorY + 2,
    2,
    x,
    floorY + 2,
    unitH * 0.3 * shadowScale
  );
  shadowGrad.addColorStop(0, 'rgba(0, 0, 0, 0.65)');
  shadowGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = shadowGrad;
  ctx.beginPath();
  ctx.ellipse(x, floorY + 2, unitH * 0.3 * shadowScale, unitH * 0.08 * shadowScale, 0, 0, Math.PI * 2);
  ctx.fill();

  // Concentric floor stance beacon
  ctx.strokeStyle = stanceGlow;
  ctx.globalAlpha = 0.42 + reachFactor * 0.35 + squatFactor * 0.3;
  ctx.lineWidth = Math.max(1.5, unitH * 0.024);
  ctx.beginPath();
  ctx.ellipse(x, floorY + 1, unitH * 0.22 * shadowScale, unitH * 0.056 * shadowScale, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 1;

  // Dynamic lane-banking afterimage ghosts on sharp turns or high combos
  const bankStrength = Math.abs(tiltAngle);
  if (bankStrength > 0.05 || combo >= 3) {
    const echoDir = tiltAngle !== 0 ? -Math.sign(tiltAngle) : -1;
    const echoSpread = Math.max(unitH * 0.055, bankStrength * unitH * 0.55);
    [1, 2].forEach((stepIdx) => {
      ctx.save();
      ctx.translate(x + echoDir * echoSpread * stepIdx, floorY - liftY + stepIdx * 1.5);
      ctx.rotate(tiltAngle * 0.7);
      ctx.globalAlpha = stepIdx === 1 ? 0.16 : 0.08;
      ctx.fillStyle = stanceGlow;
      ctx.beginPath();
      ctx.ellipse(0, -unitH * 0.42, unitH * 0.15, unitH * 0.34, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });
  }

  // Pivot around ground/foot anchor for athletic lane-turn banking
  ctx.save();
  ctx.translate(x, floorY - liftY);
  ctx.rotate(tiltAngle);

  // Boost Rings & Thruster Cones beneath boots when leaping in HIGH stance
  if (reachFactor > 0.2) {
    ctx.strokeStyle = `rgba(16, 185, 129, ${0.62 * reachFactor})`;
    ctx.lineWidth = Math.max(2, unitH * 0.028);
    ctx.beginPath();
    ctx.ellipse(0, unitH * 0.04, unitH * 0.2, unitH * 0.05, 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = `rgba(110, 231, 183, ${0.38 * reachFactor})`;
    ctx.lineWidth = Math.max(1.5, unitH * 0.018);
    ctx.beginPath();
    ctx.ellipse(0, unitH * 0.12, unitH * 0.13, unitH * 0.036, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Squat slide energy sparks fanning outward from cleats
  if (squatFactor > 0.42) {
    ctx.strokeStyle = `rgba(56, 189, 248, ${0.72 * squatFactor})`;
    ctx.lineWidth = Math.max(1.5, unitH * 0.02);
    ctx.lineCap = 'round';
    [-1, 1].forEach((side) => {
      const sparkBase = side * unitH * 0.18;
      const flicker = Math.sin(cycle * 2 + side) * unitH * 0.025;
      ctx.beginPath();
      ctx.moveTo(sparkBase, -unitH * 0.01);
      ctx.lineTo(sparkBase + side * unitH * 0.09, -unitH * 0.055 + flicker);
      ctx.moveTo(sparkBase * 0.9, -unitH * 0.03);
      ctx.lineTo(sparkBase + side * unitH * 0.06, -unitH * 0.08 - flicker);
      ctx.stroke();
    });
  }

  // Elastic Runner Proportions
  const bob = Math.abs(Math.sin(cycle)) * unitH * 0.026 * (1 - squatFactor * 0.8) * (1 - reachFactor * 0.7);
  const legHeight = unitH * (0.35 - squatFactor * 0.16 + reachFactor * 0.04);
  const torsoHeight = unitH * (0.28 - squatFactor * 0.045);
  const hipY = -legHeight - bob;
  const shoulderY = hipY - torsoHeight;
  const headRadius = unitH * 0.108;
  const headCenterY = shoulderY - headRadius * 1.3;

  const strideSin = Math.sin(cycle);
  const strideCos = Math.cos(cycle);
  const strideAmp = unitH * 0.085 * (1 - squatFactor * 0.75) * (1 - reachFactor * 0.55);
  const stanceSpread = unitH * (0.09 + squatFactor * 0.088);
  const kneeOut = squatFactor * unitH * 0.098;

  const thighR = Math.max(3, unitH * 0.048);
  const kneeR = Math.max(2.5, unitH * 0.037);
  const ankleR = Math.max(2, unitH * 0.028);
  const armUpperR = Math.max(2.5, unitH * 0.037);
  const armLowerR = Math.max(2, unitH * 0.028);

  const lFootX = -stanceSpread;
  const lFootY = -Math.max(0, strideSin * strideAmp) - reachFactor * unitH * 0.03;
  const lKneeX = -stanceSpread - kneeOut;
  const lKneeY = (hipY + lFootY) * 0.5 - strideSin * strideAmp * 0.35;

  const rFootX = stanceSpread;
  const rFootY = -Math.max(0, -strideSin * strideAmp) - reachFactor * unitH * 0.03;
  const rKneeX = stanceSpread + kneeOut;
  const rKneeY = (hipY + rFootY) * 0.5 + strideSin * strideAmp * 0.35;

  const shoulderHalfW = unitH * 0.145;
  const hipHalfW = unitH * 0.095;
  const leftIsBack = strideSin > 0;

  const drawLeg = (
    hx: number,
    kx: number,
    ky: number,
    fx: number,
    fy: number,
    isBack: boolean
  ) => {
    const thighCol = isBack ? rearLimb : primarySuit;
    const calfCol = isBack ? rearLimb : shadedSuit;
    drawTaperedLimb(ctx, hx, hipY, thighR, kx, ky, kneeR, thighCol);
    drawTaperedLimb(ctx, kx, ky, kneeR, fx, fy, ankleR, calfCol);

    // Athletic compression thigh stripe
    if (!isBack) {
      ctx.strokeStyle = stanceGlow;
      ctx.lineWidth = Math.max(1.2, unitH * 0.012);
      ctx.beginPath();
      ctx.moveTo(hx, hipY + (ky - hipY) * 0.18);
      ctx.lineTo(kx, hipY + (ky - hipY) * 0.72);
      ctx.stroke();
    }

    // Sculpted Knee Guard + Glowing Core Pin
    ctx.fillStyle = darkTrim;
    ctx.beginPath();
    ctx.arc(kx, ky, kneeR * 0.85, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = stanceGlow;
    ctx.beginPath();
    ctx.arc(kx, ky, kneeR * 0.34, 0, Math.PI * 2);
    ctx.fill();

    // Downward boot thruster flame when jumping/reaching high
    if (reachFactor > 0.28 && !isBack) {
      const jetLen = unitH * 0.11 * reachFactor + Math.sin(cycle * 3) * unitH * 0.015;
      const jetGrad = ctx.createLinearGradient(fx, fy, fx, fy + jetLen);
      jetGrad.addColorStop(0, '#ecfdf5');
      jetGrad.addColorStop(0.4, '#10b981');
      jetGrad.addColorStop(1, 'rgba(16, 185, 129, 0)');
      ctx.fillStyle = jetGrad;
      ctx.beginPath();
      ctx.moveTo(fx - unitH * 0.04, fy + unitH * 0.015);
      ctx.lineTo(fx + unitH * 0.04, fy + unitH * 0.015);
      ctx.lineTo(fx, fy + jetLen);
      ctx.closePath();
      ctx.fill();
    }

    // Aerodynamic Hover-Cleat Sneaker
    const shoeW = unitH * 0.092;
    const shoeH = unitH * 0.046;
    ctx.fillStyle = armorMid;
    ctx.beginPath();
    ctx.ellipse(fx, fy - shoeH * 0.22, shoeW, shoeH, 0, 0, Math.PI * 2);
    ctx.fill();

    // White upper vamp accent
    ctx.fillStyle = isBack ? rearLimb : primarySuit;
    ctx.beginPath();
    ctx.ellipse(fx, fy - shoeH * 0.38, shoeW * 0.56, shoeH * 0.42, 0, Math.PI, 0);
    ctx.fill();

    // Luminous sole trim
    ctx.fillStyle = stanceGlow;
    ctx.beginPath();
    ctx.ellipse(fx, fy + shoeH * 0.12, shoeW * 0.94, shoeH * 0.34, 0, 0, Math.PI * 2);
    ctx.fill();
  };

  const drawArm = (side: -1 | 1, isBack: boolean) => {
    const sX = side * shoulderHalfW * 0.94;
    const sY = shoulderY + unitH * 0.025;
    const swing = side * strideCos * unitH * 0.078 * (1 - reachFactor) * (1 - squatFactor);

    const eX =
      reachFactor > 0.2
        ? sX + side * unitH * 0.115 * (1 - reachFactor * 0.24)
        : sX + side * unitH * (0.088 + squatFactor * 0.085);
    const eY =
      reachFactor > 0.2
        ? shoulderY - unitH * 0.145 * (reachFactor * 1.25)
        : shoulderY + unitH * (0.11 - squatFactor * 0.05) + swing;

    const hX =
      reachFactor > 0.2
        ? eX + side * unitH * 0.042
        : eX - side * unitH * (squatFactor * 0.06);
    const hY =
      reachFactor > 0.2
        ? shoulderY - unitH * 0.35 * reachFactor
        : eY + unitH * (0.095 - squatFactor * 0.07) + swing * 0.55;

    const upperCol = isBack ? rearLimb : primarySuit;
    const foreCol = isBack ? rearLimb : shadedSuit;
    drawTaperedLimb(ctx, sX, sY, armUpperR, eX, eY, armLowerR, upperCol);
    drawTaperedLimb(ctx, eX, eY, armLowerR, hX, hY, armLowerR * 0.82, foreCol);

    // Elbow pad
    ctx.fillStyle = darkTrim;
    ctx.beginPath();
    ctx.arc(eX, eY, armLowerR * 0.88, 0, Math.PI * 2);
    ctx.fill();

    // Sculpted Athletic Glove + Wristband
    ctx.fillStyle = darkTrim;
    ctx.beginPath();
    ctx.arc(hX, hY, armLowerR * 1.24, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = stanceGlow;
    ctx.beginPath();
    ctx.arc(hX, hY, armLowerR * 0.82, 0, Math.PI * 2);
    ctx.fill();
  };

  // 2. Twin Flowing Energy Scarf Ribbons trailing from shoulders
  const scarfWave1 = Math.sin(cycle * 0.85) * unitH * 0.048;
  const scarfWave2 = Math.cos(cycle * 0.9 + 1.1) * unitH * 0.042;
  ctx.save();
  ctx.globalAlpha = 0.85;
  ctx.fillStyle = stanceGlow;
  ctx.beginPath();
  ctx.moveTo(-unitH * 0.04, shoulderY + 2);
  ctx.quadraticCurveTo(
    -unitH * 0.18,
    shoulderY - unitH * 0.06 + scarfWave1,
    -unitH * 0.28,
    shoulderY + unitH * 0.03 + scarfWave1 * 1.45
  );
  ctx.quadraticCurveTo(
    -unitH * 0.16,
    shoulderY + unitH * 0.075 + scarfWave1 * 0.6,
    -unitH * 0.03,
    shoulderY + unitH * 0.065
  );
  ctx.closePath();
  ctx.fill();

  ctx.globalAlpha = 0.55;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(unitH * 0.03, shoulderY + 3);
  ctx.quadraticCurveTo(
    -unitH * 0.12,
    shoulderY + unitH * 0.02 + scarfWave2,
    -unitH * 0.22,
    shoulderY + unitH * 0.09 + scarfWave2 * 1.2
  );
  ctx.quadraticCurveTo(
    -unitH * 0.1,
    shoulderY + unitH * 0.1 + scarfWave2 * 0.4,
    0,
    shoulderY + unitH * 0.075
  );
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // 3. Back Arm & Back Leg
  drawArm(leftIsBack ? -1 : 1, true);
  if (leftIsBack) {
    drawLeg(-unitH * 0.065, lKneeX, lKneeY, lFootX, lFootY, true);
  } else {
    drawLeg(unitH * 0.065, rKneeX, rKneeY, rFootX, rFootY, true);
  }

  // 4. Sculpted Exosuit Torso, Ballistic Vest, Utility Belt & Pulse Reactor
  const torsoGrad = ctx.createLinearGradient(-shoulderHalfW, shoulderY, shoulderHalfW, hipY);
  torsoGrad.addColorStop(0, primarySuit);
  torsoGrad.addColorStop(1, shadedSuit);

  ctx.fillStyle = torsoGrad;
  ctx.beginPath();
  ctx.moveTo(-shoulderHalfW, shoulderY + unitH * 0.02);
  ctx.quadraticCurveTo(0, shoulderY - unitH * 0.025, shoulderHalfW, shoulderY + unitH * 0.02);
  ctx.lineTo(hipHalfW, hipY + 2);
  ctx.quadraticCurveTo(0, hipY + unitH * 0.04, -hipHalfW, hipY + 2);
  ctx.closePath();
  ctx.fill();

  // Inner dark ballistic vest plate
  ctx.fillStyle = darkTrim;
  ctx.beginPath();
  ctx.moveTo(-shoulderHalfW * 0.66, shoulderY + torsoHeight * 0.1);
  ctx.lineTo(shoulderHalfW * 0.66, shoulderY + torsoHeight * 0.1);
  ctx.lineTo(hipHalfW * 0.7, hipY - torsoHeight * 0.06);
  ctx.lineTo(-hipHalfW * 0.7, hipY - torsoHeight * 0.06);
  ctx.closePath();
  ctx.fill();

  // Utility belt & glowing stance buckle
  ctx.fillStyle = armorMid;
  ctx.fillRect(-hipHalfW * 0.96, hipY - torsoHeight * 0.13, hipHalfW * 1.92, torsoHeight * 0.14);
  ctx.fillStyle = stanceGlow;
  ctx.fillRect(-hipHalfW * 0.28, hipY - torsoHeight * 0.12, hipHalfW * 0.56, torsoHeight * 0.12);

  // Layered Pulse Core Reactor
  ctx.fillStyle = stanceGlow;
  ctx.beginPath();
  ctx.moveTo(0, shoulderY + torsoHeight * 0.22);
  ctx.lineTo(shoulderHalfW * 0.3, shoulderY + torsoHeight * 0.43);
  ctx.lineTo(0, shoulderY + torsoHeight * 0.64);
  ctx.lineTo(-shoulderHalfW * 0.3, shoulderY + torsoHeight * 0.43);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(0, shoulderY + torsoHeight * 0.43, shoulderHalfW * 0.11, 0, Math.PI * 2);
  ctx.fill();

  // Contoured Shoulder Pauldrons
  ctx.fillStyle = primarySuit;
  ctx.beginPath();
  ctx.arc(-shoulderHalfW * 0.86, shoulderY + unitH * 0.032, armUpperR * 1.25, 0, Math.PI * 2);
  ctx.arc(shoulderHalfW * 0.86, shoulderY + unitH * 0.032, armUpperR * 1.25, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = stanceGlow;
  ctx.lineWidth = Math.max(1, unitH * 0.012);
  ctx.beginPath();
  ctx.arc(-shoulderHalfW * 0.86, shoulderY + unitH * 0.032, armUpperR * 1.25, Math.PI * 0.9, Math.PI * 1.9);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(shoulderHalfW * 0.86, shoulderY + unitH * 0.032, armUpperR * 1.25, Math.PI * 1.1, Math.PI * 0.1);
  ctx.stroke();

  // 5. Front Leg & Front Arm
  if (leftIsBack) {
    drawLeg(unitH * 0.065, rKneeX, rKneeY, rFootX, rFootY, false);
  } else {
    drawLeg(-unitH * 0.065, lKneeX, lKneeY, lFootX, lFootY, false);
  }
  drawArm(leftIsBack ? 1 : -1, false);

  // 6. Neck, Aerodynamic Sport Helmet, Side Ear-Pods & Panoramic Visor
  drawTaperedLimb(ctx, 0, shoulderY, unitH * 0.042, 0, headCenterY + headRadius * 0.6, unitH * 0.034, shadedSuit);

  // Illuminated Helmet Side Ear-Pods
  ctx.fillStyle = darkTrim;
  ctx.beginPath();
  ctx.roundRect(-headRadius * 1.12, headCenterY - headRadius * 0.25, headRadius * 0.26, headRadius * 0.56, 3);
  ctx.roundRect(headRadius * 0.86, headCenterY - headRadius * 0.25, headRadius * 0.26, headRadius * 0.56, 3);
  ctx.fill();
  ctx.fillStyle = stanceGlow;
  ctx.beginPath();
  ctx.arc(-headRadius * 0.99, headCenterY + headRadius * 0.03, headRadius * 0.09, 0, Math.PI * 2);
  ctx.arc(headRadius * 0.99, headCenterY + headRadius * 0.03, headRadius * 0.09, 0, Math.PI * 2);
  ctx.fill();

  // Helmet Main Shell
  const headGrad = ctx.createRadialGradient(
    -headRadius * 0.3,
    headCenterY - headRadius * 0.35,
    headRadius * 0.14,
    0,
    headCenterY,
    headRadius
  );
  headGrad.addColorStop(0, primarySuit);
  headGrad.addColorStop(1, shadedSuit);
  ctx.fillStyle = headGrad;
  ctx.beginPath();
  ctx.arc(0, headCenterY, headRadius, 0, Math.PI * 2);
  ctx.fill();

  // Aerodynamic Crown Fin
  ctx.fillStyle = stanceGlow;
  ctx.beginPath();
  ctx.roundRect(-headRadius * 0.14, headCenterY - headRadius * 1.12, headRadius * 0.28, headRadius * 0.36, 2);
  ctx.fill();

  // Curved Panoramic Visor
  const visorGrad = ctx.createLinearGradient(-headRadius, headCenterY, headRadius, headCenterY);
  visorGrad.addColorStop(0, '#020617');
  visorGrad.addColorStop(0.5, '#0f172a');
  visorGrad.addColorStop(1, '#334155');
  ctx.fillStyle = visorGrad;
  ctx.beginPath();
  ctx.roundRect(
    -headRadius * 0.88,
    headCenterY - headRadius * 0.34,
    headRadius * 1.76,
    headRadius * 0.58,
    headRadius * 0.26
  );
  ctx.fill();

  ctx.strokeStyle = stanceGlow;
  ctx.lineWidth = Math.max(1.3, unitH * 0.017);
  ctx.stroke();

  // Crisp Diagonal Specular Visor Glint
  ctx.fillStyle = 'rgba(255, 255, 255, 0.42)';
  ctx.beginPath();
  ctx.ellipse(
    -headRadius * 0.34,
    headCenterY - headRadius * 0.14,
    headRadius * 0.36,
    headRadius * 0.1,
    -0.25,
    0,
    Math.PI * 2
  );
  ctx.fill();

  ctx.restore();
};

// --- CAMERA POSE & HAND SKELETON SHAPING ---

const isLandmarkVisible = (lm?: Landmark, minVis = 0.42): lm is Landmark => {
  if (!lm) return false;
  return lm.visibility === undefined || lm.visibility >= minVis;
};

const drawSegment = (
  ctx: CanvasRenderingContext2D,
  a: Landmark,
  b: Landmark,
  w: number,
  h: number,
  thickness: number,
  color: string
) => {
  ctx.beginPath();
  ctx.moveTo(a.x * w, a.y * h);
  ctx.lineTo(b.x * w, b.y * h);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = thickness;
  ctx.strokeStyle = color;
  ctx.stroke();
};

const drawJoint = (
  ctx: CanvasRenderingContext2D,
  lm: Landmark,
  w: number,
  h: number,
  radius: number,
  fillColor: string,
  strokeColor: string
) => {
  ctx.beginPath();
  ctx.arc(lm.x * w, lm.y * h, radius, 0, Math.PI * 2);
  ctx.fillStyle = fillColor;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = strokeColor;
  ctx.stroke();
};

const drawBodySkeleton = (
  ctx: CanvasRenderingContext2D,
  landmarks: Landmark[],
  w: number,
  h: number,
  stance: Stance,
  mode: ControlMode
): TrackingQuality => {
  const nose = landmarks[0];
  const leftEar = landmarks[7];
  const rightEar = landmarks[8];
  const leftShoulder = landmarks[11];
  const rightShoulder = landmarks[12];
  const leftElbow = landmarks[13];
  const rightElbow = landmarks[14];
  const leftWrist = landmarks[15];
  const rightWrist = landmarks[16];
  const leftHip = landmarks[23];
  const rightHip = landmarks[24];
  const leftKnee = landmarks[25];
  const rightKnee = landmarks[26];
  const leftAnkle = landmarks[27];
  const rightAnkle = landmarks[28];

  const hasShoulders = isLandmarkVisible(leftShoulder) && isLandmarkVisible(rightShoulder);
  if (!hasShoulders) return 'none';

  const hasHips = isLandmarkVisible(leftHip) && isLandmarkVisible(rightHip);
  const shoulderPx = Math.hypot(
    (leftShoulder.x - rightShoulder.x) * w,
    (leftShoulder.y - rightShoulder.y) * h
  );

  const limbThickness = Math.max(3, Math.min(10, shoulderPx * 0.1));
  const jointRadius = Math.max(3, Math.min(6, shoulderPx * 0.065));

  const primaryStroke =
    stance === 'high' ? '#10b981' : stance === 'low' ? '#38bdf8' : '#f59e0b';
  const torsoFill =
    stance === 'high'
      ? 'rgba(16, 185, 129, 0.28)'
      : stance === 'low'
        ? 'rgba(56, 189, 248, 0.26)'
        : 'rgba(245, 158, 11, 0.20)';
  const limbColor =
    stance === 'high' ? '#6ee7b7' : stance === 'low' ? '#bae6fd' : '#fde68a';

  if (hasHips) {
    ctx.beginPath();
    ctx.moveTo(leftShoulder.x * w, leftShoulder.y * h);
    ctx.lineTo(rightShoulder.x * w, rightShoulder.y * h);
    ctx.lineTo(rightHip.x * w, rightHip.y * h);
    ctx.lineTo(leftHip.x * w, leftHip.y * h);
    ctx.closePath();
    ctx.fillStyle = torsoFill;
    ctx.fill();
    ctx.lineWidth = Math.max(2, limbThickness * 0.55);
    ctx.strokeStyle = primaryStroke;
    ctx.stroke();
  } else {
    drawSegment(ctx, leftShoulder, rightShoulder, w, h, limbThickness * 0.85, primaryStroke);
  }

  const neckX = ((leftShoulder.x + rightShoulder.x) / 2) * w;
  const neckY = ((leftShoulder.y + rightShoulder.y) / 2) * h;

  if (isLandmarkVisible(nose)) {
    const earDist =
      isLandmarkVisible(leftEar) && isLandmarkVisible(rightEar)
        ? Math.hypot((leftEar.x - rightEar.x) * w, (leftEar.y - rightEar.y) * h)
        : shoulderPx * 0.45;
    const headRadiusX = Math.max(10, Math.min(34, earDist * 0.58));
    const headRadiusY = headRadiusX * 1.18;
    const headCenterX = nose.x * w;
    const headCenterY = nose.y * h - headRadiusY * 0.1;

    ctx.beginPath();
    ctx.moveTo(neckX, neckY);
    ctx.lineTo(headCenterX, headCenterY + headRadiusY * 0.65);
    ctx.lineWidth = Math.max(2.5, limbThickness * 0.65);
    ctx.lineCap = 'round';
    ctx.strokeStyle = primaryStroke;
    ctx.stroke();

    ctx.beginPath();
    ctx.ellipse(headCenterX, headCenterY, headRadiusX, headRadiusY, 0, 0, Math.PI * 2);
    ctx.fillStyle = mode === 'head' ? 'rgba(245, 158, 11, 0.32)' : torsoFill;
    ctx.fill();
    ctx.lineWidth = Math.max(2, limbThickness * (mode === 'head' ? 0.65 : 0.45));
    ctx.strokeStyle = primaryStroke;
    ctx.stroke();
  }

  if (isLandmarkVisible(leftElbow)) {
    drawSegment(ctx, leftShoulder, leftElbow, w, h, limbThickness * 0.85, limbColor);
    if (isLandmarkVisible(leftWrist)) {
      drawSegment(ctx, leftElbow, leftWrist, w, h, limbThickness * 0.72, limbColor);
      drawJoint(ctx, leftWrist, w, h, jointRadius, primaryStroke, '#ffffff');
    }
    drawJoint(ctx, leftElbow, w, h, jointRadius * 0.85, limbColor, primaryStroke);
  }
  if (isLandmarkVisible(rightElbow)) {
    drawSegment(ctx, rightShoulder, rightElbow, w, h, limbThickness * 0.85, limbColor);
    if (isLandmarkVisible(rightWrist)) {
      drawSegment(ctx, rightElbow, rightWrist, w, h, limbThickness * 0.72, limbColor);
      drawJoint(ctx, rightWrist, w, h, jointRadius, primaryStroke, '#ffffff');
    }
    drawJoint(ctx, rightElbow, w, h, jointRadius * 0.85, limbColor, primaryStroke);
  }

  let hasLegs = false;
  if (hasHips) {
    if (isLandmarkVisible(leftKnee)) {
      hasLegs = true;
      drawSegment(ctx, leftHip, leftKnee, w, h, limbThickness, limbColor);
      if (isLandmarkVisible(leftAnkle)) {
        drawSegment(ctx, leftKnee, leftAnkle, w, h, limbThickness * 0.82, limbColor);
        drawJoint(ctx, leftAnkle, w, h, jointRadius * 0.85, primaryStroke, '#ffffff');
      }
      drawJoint(ctx, leftKnee, w, h, jointRadius * 0.9, limbColor, primaryStroke);
    }
    if (isLandmarkVisible(rightKnee)) {
      hasLegs = true;
      drawSegment(ctx, rightHip, rightKnee, w, h, limbThickness, limbColor);
      if (isLandmarkVisible(rightAnkle)) {
        drawSegment(ctx, rightKnee, rightAnkle, w, h, limbThickness * 0.82, limbColor);
        drawJoint(ctx, rightAnkle, w, h, jointRadius * 0.85, primaryStroke, '#ffffff');
      }
      drawJoint(ctx, rightKnee, w, h, jointRadius * 0.9, limbColor, primaryStroke);
    }
    drawJoint(ctx, leftHip, w, h, jointRadius, primaryStroke, '#ffffff');
    drawJoint(ctx, rightHip, w, h, jointRadius, primaryStroke, '#ffffff');
  }

  drawJoint(ctx, leftShoulder, w, h, jointRadius * 1.05, primaryStroke, '#ffffff');
  drawJoint(ctx, rightShoulder, w, h, jointRadius * 1.05, primaryStroke, '#ffffff');

  return hasHips && hasLegs ? 'full' : 'upper';
};

const HAND_CHAINS: number[][] = [
  [0, 1, 2, 3, 4],
  [0, 5, 6, 7, 8],
  [0, 9, 10, 11, 12],
  [0, 13, 14, 15, 16],
  [0, 17, 18, 19, 20],
];

const drawHandSkeleton = (
  ctx: CanvasRenderingContext2D,
  lm: Landmark[],
  w: number,
  h: number,
  stance: Stance
) => {
  const palmPx = Math.hypot((lm[0].x - lm[9].x) * w, (lm[0].y - lm[9].y) * h);
  const boneW = Math.max(2.5, Math.min(8, palmPx * 0.08));
  const nodeR = Math.max(3, Math.min(6, palmPx * 0.055));

  const primary = stance === 'high' ? '#10b981' : stance === 'low' ? '#38bdf8' : '#f59e0b';
  const fill =
    stance === 'high'
      ? 'rgba(16, 185, 129, 0.28)'
      : stance === 'low'
        ? 'rgba(56, 189, 248, 0.24)'
        : 'rgba(245, 158, 11, 0.18)';
  const boneColor =
    stance === 'high' ? '#6ee7b7' : stance === 'low' ? '#bae6fd' : '#fde68a';

  const palmIndices = [0, 1, 5, 9, 13, 17];
  ctx.beginPath();
  palmIndices.forEach((idx, i) => {
    const px = lm[idx].x * w;
    const py = lm[idx].y * h;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = Math.max(1.5, boneW * 0.5);
  ctx.strokeStyle = primary;
  ctx.stroke();

  HAND_CHAINS.forEach((chain) => {
    for (let i = 0; i < chain.length - 1; i++) {
      drawSegment(ctx, lm[chain[i]], lm[chain[i + 1]], w, h, boneW * 0.85, boneColor);
    }
  });

  for (let i = 0; i < lm.length; i++) {
    const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
    drawJoint(
      ctx,
      lm[i],
      w,
      h,
      isTip ? nodeR * 1.15 : nodeR * 0.75,
      isTip ? primary : boneColor,
      '#ffffff'
    );
  }

  // Pinch bridge between Thumb Tip (4) & Index Tip (8)
  const thumb = lm[4];
  const index = lm[8];
  ctx.beginPath();
  ctx.setLineDash([4, 4]);
  ctx.moveTo(thumb.x * w, thumb.y * h);
  ctx.lineTo(index.x * w, index.y * h);
  ctx.lineWidth = 2;
  ctx.strokeStyle = stance === 'high' ? '#10b981' : '#ffffff';
  ctx.stroke();
  ctx.setLineDash([]);
};

// --- COMPONENT ---

const ExerciseGame: React.FC = () => {
  const stageWrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const outputCanvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  const [isLoading, setIsLoading] = useState(true);
  const [modelError, setModelError] = useState<string | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [showTracker, setShowTracker] = useState(true);
  const [controlMode, setControlMode] = useState<ControlMode>('workout');
  const [sensitivity, setSensitivity] = useState<SensitivityLevel>('medium');
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [cameraReady, setCameraReady] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [videoAspect, setVideoAspect] = useState<number>(4 / 3);

  const [gameRunning, setGameRunning] = useState(false);
  const [hasStarted, setHasStarted] = useState(false);
  const [liveScore, setLiveScore] = useState(0);
  const [liveShields, setLiveShields] = useState(3);
  const [liveCombo, setLiveCombo] = useState(1);
  const [bestScore, setBestScore] = useState<number>(() => {
    try {
      const saved = localStorage.getItem(BEST_SCORE_KEY);
      return saved ? parseInt(saved, 10) || 0 : 0;
    } catch {
      return 0;
    }
  });
  const [stats, setStats] = useState<WorkoutStats>({
    squats: 0,
    reaches: 0,
    dodges: 0,
    gems: 0,
    activeSeconds: 0,
  });

  const [liveLane, setLiveLane] = useState<Lane>(0);
  const [liveStance, setLiveStance] = useState<Stance>('mid');
  const [trackingQuality, setTrackingQuality] = useState<TrackingQuality>('none');
  const [calibratedBanner, setCalibratedBanner] = useState(false);

  const mutedRef = useRef(false);
  const controlModeRef = useRef<ControlMode>('workout');
  const sensitivityRef = useRef<SensitivityLevel>('medium');
  const facingModeRef = useRef<'user' | 'environment'>('user');

  const engineRef = useRef<EngineState>({
    running: false,
    hasStarted: false,
    score: 0,
    highScore: bestScore,
    shields: 3,
    combo: 1,
    maxCombo: 1,
    speed: 0.42,
    lastTime: 0,
    spawnTimer: 0.4,
    patternStep: 0,
    trackOffset: 0,
    hitFlash: 0,
    runnerCycle: 0,
    targetLane: 0,
    targetStance: 'mid',
    smoothLanePos: 0,
    smoothHeightPos: 0.5,
    bodyTilt: 0,
    camSway: 0,
    prevLaneForDodge: 0,
    items: Array.from({ length: 28 }, () => ({
      active: false,
      resolved: false,
      kind: 'gem' as ObstacleKind,
      lane: 0 as Lane,
      heightZone: 'mid' as Stance,
      z: 1,
      pulsePhase: 0,
    })),
    particles: Array.from({ length: 45 }, () => ({
      active: false,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      life: 0,
      maxLife: 0.5,
      color: '#10b981',
      size: 4,
    })),
    callouts: Array.from({ length: 10 }, () => ({
      active: false,
      text: '',
      x: 0,
      y: 0,
      life: 0,
      color: '#ffffff',
    })),
    animationId: 0,
    visionAnimationId: 0,
    cameraReady: false,
    world: { width: 800, height: 480 },
    stats: { squats: 0, reaches: 0, dodges: 0, gems: 0, activeSeconds: 0 },
    elapsedRunTime: 0,
    lastRepSyncedTime: 0,
  });

  const visionRef = useRef<VisionState>({
    visionFileset: null,
    poseLandmarker: null,
    handLandmarker: null,
    lastVideoTime: -1,
    poseResults: undefined,
    handResults: undefined,
    baselineCenterX: null,
    baselineShoulderY: null,
    baselineTorsoScale: 0.25,
    baselineHeadOffset: null,
    smoothedX: 0.5,
    smoothedY: 0.45,
    smoothedHeadX: 0,
    smoothedHeadOffset: 0.45,
    lastPredictionTime: 0,
    detectedLane: 0,
    detectedStance: 'mid',
  });

  useEffect(() => {
    mutedRef.current = isMuted;
  }, [isMuted]);

  useEffect(() => {
    controlModeRef.current = controlMode;
    if (controlMode === 'vertical') {
      engineRef.current.targetLane = 0;
      setLiveLane(0);
    }
    if (controlMode === 'manual') {
      setTrackingQuality('manual');
    }
  }, [controlMode]);

  useEffect(() => {
    sensitivityRef.current = sensitivity;
  }, [sensitivity]);

  useEffect(() => {
    facingModeRef.current = facingMode;
  }, [facingMode]);

  // --- PARTICLE & CALLOUT HELPERS ---

  const spawnBurst = (x: number, y: number, color: string, count = 10) => {
    const pool = engineRef.current.particles;
    let spawned = 0;
    for (let i = 0; i < pool.length && spawned < count; i++) {
      if (!pool[i].active) {
        const angle = (Math.PI * 2 * spawned) / count + Math.random() * 0.4;
        const speed = 70 + Math.random() * 140;
        pool[i].active = true;
        pool[i].x = x;
        pool[i].y = y;
        pool[i].vx = Math.cos(angle) * speed;
        pool[i].vy = Math.sin(angle) * speed - 35;
        pool[i].life = 0.42;
        pool[i].maxLife = 0.42;
        pool[i].color = color;
        pool[i].size = 3 + Math.random() * 3.5;
        spawned++;
      }
    }
  };

  const spawnCallout = (text: string, x: number, y: number, color: string) => {
    const pool = engineRef.current.callouts;
    const item = pool.find((c) => !c.active) || pool[0];
    item.active = true;
    item.text = text;
    item.x = x;
    item.y = y;
    item.life = 0.85;
    item.color = color;
  };

  // --- WAVE / PATTERN SPAWNER ---

  const spawnTrackItem = (kind: ObstacleKind, lane: Lane, heightZone: Stance, z = 1.0) => {
    const item = engineRef.current.items.find((it) => !it.active);
    if (!item) return;
    item.active = true;
    item.resolved = false;
    item.kind = kind;
    item.lane = lane;
    item.heightZone = heightZone;
    item.z = z;
    item.pulsePhase = Math.random() * Math.PI * 2;
  };

  const spawnWave = () => {
    const engine = engineRef.current;
    const verticalOnly = controlModeRef.current === 'vertical';
    const step = engine.patternStep++;
    const lanes: Lane[] = [-1, 0, 1];
    const pickLane = (): Lane => (verticalOnly ? 0 : lanes[Math.floor(Math.random() * 3)]);

    // Periodically spawn a shield pickup when damaged
    if (engine.shields < 3 && step % 7 === 0) {
      spawnTrackItem('shield', pickLane(), 'mid', 1.0);
      engine.spawnTimer = 1.15;
      return;
    }

    if (verticalOnly) {
      // Focused Squat & Overhead Reach workout patterns on Center lane
      const pattern = step % 4;
      if (pattern === 0) {
        spawnTrackItem('gate-squat', 0, 'high', 1.0);
        spawnTrackItem('gem', 0, 'low', 1.0);
      } else if (pattern === 1) {
        spawnTrackItem('hurdle-high', 0, 'low', 1.0);
        spawnTrackItem('gem', 0, 'high', 1.0);
      } else if (pattern === 2) {
        spawnTrackItem('gate-squat', 0, 'high', 1.0);
        spawnTrackItem('gem', 0, 'low', 0.98);
      } else {
        spawnTrackItem('gem', 0, 'high', 1.0);
        spawnTrackItem('hurdle-high', 0, 'low', 1.0);
      }
      engine.spawnTimer = Math.max(1.25, 1.85 - engine.speed * 0.65);
      return;
    }

    // Full 3-lane x 3-height patterns
    const pattern = step % 6;
    if (pattern === 0) {
      // Overhead squat gate spanning 2 lanes + gem underneath
      const openOrSquatLane = pickLane();
      spawnTrackItem('gate-squat', openOrSquatLane, 'high', 1.0);
      spawnTrackItem('gem', openOrSquatLane, 'low', 1.0);
      const otherLane = lanes.find((l) => l !== openOrSquatLane) ?? 1;
      spawnTrackItem('pillar', otherLane, 'mid', 1.0);
    } else if (pattern === 1) {
      // Ground hurdle with high reward gem + side pillar
      const hurdleLane = pickLane();
      spawnTrackItem('hurdle-high', hurdleLane, 'low', 1.0);
      spawnTrackItem('gem', hurdleLane, 'high', 1.0);
    } else if (pattern === 2) {
      // Side-step slalom: 2 pillars forcing clean lateral step into open lane
      const safeLane = pickLane();
      lanes.forEach((l) => {
        if (l !== safeLane) spawnTrackItem('pillar', l, 'mid', 1.0);
        else spawnTrackItem('gem', l, 'mid', 1.0);
      });
    } else if (pattern === 3) {
      // Full-width Squat Gate wave (every lane has overhead beam -> Squat!)
      lanes.forEach((l) => spawnTrackItem('gate-squat', l, 'high', 1.0));
      spawnTrackItem('gem', pickLane(), 'low', 1.0);
    } else if (pattern === 4) {
      // Full-width Ground Hurdle wave (every lane has low hurdle -> Reach High / Jump!)
      lanes.forEach((l) => spawnTrackItem('hurdle-high', l, 'low', 1.0));
      spawnTrackItem('gem', pickLane(), 'high', 1.0);
    } else {
      // Mixed Gem Trail + Single Pillar
      const pillarLane = pickLane();
      spawnTrackItem('pillar', pillarLane, 'mid', 1.0);
      const gemLane = lanes.find((l) => l !== pillarLane) ?? 0;
      spawnTrackItem('gem', gemLane, Math.random() > 0.5 ? 'high' : 'low', 1.0);
    }

    engine.spawnTimer = Math.max(1.15, 1.8 - engine.speed * 0.65);
  };

  // --- HIGH-CRAFT 3D PERSPECTIVE ARENA RENDERER ---

  const renderArena = useCallback((ctx: CanvasRenderingContext2D, engine: EngineState) => {
    const { width, height } = engine.world;
    const verticalOnly = controlModeRef.current === 'vertical';
    const sway = engine.camSway;

    const horizon = getTrackMetrics(width, height, 1.0, sway);
    const playerMetrics = getTrackMetrics(width, height, 0.0, sway);

    // 1. Rich Multi-Stop Twilight Nebula Sky
    const skyGrad = ctx.createLinearGradient(0, 0, 0, horizon.horizonY + 24);
    skyGrad.addColorStop(0, '#030612');
    skyGrad.addColorStop(0.45, '#0d152d');
    skyGrad.addColorStop(0.8, '#231f46');
    skyGrad.addColorStop(1, '#442646');
    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, width, horizon.horizonY + 12);

    // Twinkling stars
    for (let s = 0; s < 24; s++) {
      const sx = ((s * 97 + 41) % 100) * 0.01 * width;
      const sy = ((s * 53 + 17) % 80) * 0.01 * horizon.horizonY;
      const sr = s % 4 === 0 ? 1.8 : 1.1;
      const twinkle = 0.35 + 0.45 * Math.sin(engine.runnerCycle * 0.3 + s);
      ctx.fillStyle = `rgba(226, 232, 240, ${twinkle.toFixed(2)})`;
      ctx.fillRect(sx, sy, sr, sr);
    }

    // Glowing Segmented Horizon Sun centered on vanishing point
    const sunX = horizon.centerX;
    const sunY = horizon.horizonY - height * 0.012;
    const sunR = Math.min(width, height) * 0.145;
    const sunBloom = ctx.createRadialGradient(sunX, sunY, sunR * 0.15, sunX, sunY, sunR * 2.5);
    sunBloom.addColorStop(0, 'rgba(251, 191, 36, 0.62)');
    sunBloom.addColorStop(0.42, 'rgba(245, 158, 11, 0.22)');
    sunBloom.addColorStop(1, 'rgba(245, 158, 11, 0)');
    ctx.fillStyle = sunBloom;
    ctx.beginPath();
    ctx.arc(sunX, sunY, sunR * 2.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.arc(sunX, sunY, sunR * 0.64, Math.PI, 0);
    ctx.closePath();
    ctx.clip();
    const sunDisc = ctx.createLinearGradient(0, sunY - sunR * 0.65, 0, sunY);
    sunDisc.addColorStop(0, '#fef08a');
    sunDisc.addColorStop(0.55, '#fbbf24');
    sunDisc.addColorStop(1, '#f97316');
    ctx.fillStyle = sunDisc;
    ctx.fillRect(sunX - sunR, sunY - sunR, sunR * 2, sunR);

    // Classic horizontal atmospheric slice cuts near lower sun edge
    ctx.fillStyle = 'rgba(42, 24, 58, 0.72)';
    [0.14, 0.27, 0.4].forEach((offsetRatio, idx) => {
      const cutY = sunY - sunR * offsetRatio;
      const cutH = Math.max(1.5, sunR * (0.045 - idx * 0.008));
      ctx.fillRect(sunX - sunR, cutY, sunR * 2, cutH);
    });
    ctx.restore();

    // Far Parallax Ridge Silhouette
    ctx.fillStyle = '#141c38';
    ctx.beginPath();
    ctx.moveTo(0, horizon.horizonY);
    const farPeaks = [0, 0.1, 0.22, 0.35, 0.48, 0.62, 0.74, 0.88, 1.0];
    const farH = [0.09, 0.15, 0.08, 0.17, 0.06, 0.16, 0.09, 0.14, 0.08];
    for (let i = 0; i < farPeaks.length; i++) {
      ctx.lineTo(farPeaks[i] * width + sway * 0.16, horizon.horizonY - farH[i] * height * 0.48);
    }
    ctx.lineTo(width, horizon.horizonY);
    ctx.closePath();
    ctx.fill();

    // Near Canyon / Skyline Silhouette along Horizon
    ctx.fillStyle = '#090e1c';
    ctx.beginPath();
    ctx.moveTo(0, horizon.horizonY);
    const peaks = [0, 0.08, 0.15, 0.24, 0.34, 0.44, 0.56, 0.66, 0.77, 0.87, 0.94, 1.0];
    const peakH = [0.06, 0.12, 0.05, 0.14, 0.07, 0.025, 0.025, 0.08, 0.15, 0.06, 0.11, 0.05];
    for (let i = 0; i < peaks.length; i++) {
      ctx.lineTo(peaks[i] * width + sway * 0.34, horizon.horizonY - peakH[i] * height * 0.44);
    }
    ctx.lineTo(width, horizon.horizonY);
    ctx.closePath();
    ctx.fill();

    // Warm Horizon Atmospheric Rim Line
    const horizonRim = ctx.createLinearGradient(0, 0, width, 0);
    horizonRim.addColorStop(0, 'rgba(245, 158, 11, 0.05)');
    horizonRim.addColorStop(0.5, 'rgba(251, 191, 36, 0.42)');
    horizonRim.addColorStop(1, 'rgba(245, 158, 11, 0.05)');
    ctx.strokeStyle = horizonRim;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, horizon.horizonY);
    ctx.lineTo(width, horizon.horizonY);
    ctx.stroke();

    // 2. Ground Backdrop & Flanking Perspective Cyber Grid
    const groundGrad = ctx.createLinearGradient(0, horizon.horizonY, 0, height);
    groundGrad.addColorStop(0, '#0f1629');
    groundGrad.addColorStop(1, '#04070e');
    ctx.fillStyle = groundGrad;
    ctx.fillRect(0, horizon.horizonY, width, height - horizon.horizonY);

    ctx.strokeStyle = 'rgba(245, 158, 11, 0.09)';
    ctx.lineWidth = 1;
    [-2.4, -1.8, -1.35, 1.35, 1.8, 2.4].forEach((mult) => {
      ctx.beginPath();
      ctx.moveTo(horizon.centerX + horizon.trackHalfW * mult, horizon.horizonY);
      ctx.lineTo(playerMetrics.centerX + playerMetrics.trackHalfW * mult, playerMetrics.playerFloorY + 40);
      ctx.stroke();
    });

    // Horizontal ground depth lines outside track
    for (let g = 0; g < 6; g++) {
      const gz = ((g / 6) - (engine.trackOffset % (1 / 6)) + 1) % 1;
      const gm = getTrackMetrics(width, height, gz, sway);
      ctx.strokeStyle = `rgba(56, 189, 248, ${(0.03 + (1 - gz) * 0.07).toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(0, gm.floorY);
      ctx.lineTo(gm.centerX - gm.trackHalfW, gm.floorY);
      ctx.moveTo(gm.centerX + gm.trackHalfW, gm.floorY);
      ctx.lineTo(width, gm.floorY);
      ctx.stroke();
    }

    // 3. Reflective Perspective Track Surface
    const trackGrad = ctx.createLinearGradient(0, horizon.horizonY, 0, playerMetrics.playerFloorY);
    trackGrad.addColorStop(0, '#1e293b');
    trackGrad.addColorStop(0.28, '#141824');
    trackGrad.addColorStop(1, '#090e1a');

    ctx.beginPath();
    ctx.moveTo(horizon.centerX - horizon.trackHalfW, horizon.horizonY);
    ctx.lineTo(horizon.centerX + horizon.trackHalfW, horizon.horizonY);
    ctx.lineTo(playerMetrics.centerX + playerMetrics.trackHalfW, playerMetrics.playerFloorY);
    ctx.lineTo(playerMetrics.centerX - playerMetrics.trackHalfW, playerMetrics.playerFloorY);
    ctx.closePath();
    ctx.fillStyle = trackGrad;
    ctx.fill();

    // Warm horizon reflection strip down track center
    const sheenGrad = ctx.createLinearGradient(0, horizon.horizonY, 0, height * 0.68);
    sheenGrad.addColorStop(0, 'rgba(251, 191, 36, 0.2)');
    sheenGrad.addColorStop(1, 'rgba(251, 191, 36, 0)');
    ctx.fillStyle = sheenGrad;
    ctx.beginPath();
    ctx.moveTo(horizon.centerX - horizon.trackHalfW * 0.6, horizon.horizonY);
    ctx.lineTo(horizon.centerX + horizon.trackHalfW * 0.6, horizon.horizonY);
    ctx.lineTo(playerMetrics.centerX + playerMetrics.trackHalfW * 0.26, height * 0.68);
    ctx.lineTo(playerMetrics.centerX - playerMetrics.trackHalfW * 0.26, height * 0.68);
    ctx.closePath();
    ctx.fill();

    // 4. Scrolling Track Ribs & Active-Lane Directional Speed Chevrons
    for (let i = 0; i < 9; i++) {
      const z = ((i / 9) - (engine.trackOffset % (1 / 9)) + 1) % 1;
      const m = getTrackMetrics(width, height, z, sway);
      ctx.beginPath();
      ctx.moveTo(m.centerX - m.trackHalfW, m.floorY);
      ctx.lineTo(m.centerX + m.trackHalfW, m.floorY);
      ctx.strokeStyle = `rgba(148, 163, 184, ${0.05 + (1 - z) * 0.14})`;
      ctx.lineWidth = 1 + (1 - z) * 1.1;
      ctx.stroke();

      // Subtle forward chevron on active lane
      if (z > 0.15 && z < 0.92) {
        const chevX = getLaneCenterX(m.centerX, m.trackHalfW, engine.smoothLanePos);
        const chevW = m.trackHalfW * 0.12;
        const chevH = m.unitH * 0.04;
        ctx.strokeStyle = `rgba(251, 191, 36, ${0.06 + (1 - z) * 0.14})`;
        ctx.lineWidth = Math.max(1, m.scale * 2);
        ctx.beginPath();
        ctx.moveTo(chevX - chevW, m.floorY + chevH);
        ctx.lineTo(chevX, m.floorY);
        ctx.lineTo(chevX + chevW, m.floorY + chevH);
        ctx.stroke();
      }
    }

    // Active Lane Spotlight Strip
    if (!verticalOnly) {
      const lTopX = getLaneCenterX(horizon.centerX, horizon.trackHalfW, engine.smoothLanePos);
      const lBotX = getLaneCenterX(playerMetrics.centerX, playerMetrics.trackHalfW, engine.smoothLanePos);
      const topHalf = horizon.trackHalfW * 0.28;
      const botHalf = playerMetrics.trackHalfW * 0.28;
      const laneGlow = ctx.createLinearGradient(0, horizon.horizonY, 0, playerMetrics.playerFloorY);
      laneGlow.addColorStop(0, 'rgba(245, 158, 11, 0.03)');
      laneGlow.addColorStop(1, 'rgba(245, 158, 11, 0.18)');
      ctx.fillStyle = laneGlow;
      ctx.beginPath();
      ctx.moveTo(lTopX - topHalf, horizon.horizonY);
      ctx.lineTo(lTopX + topHalf, horizon.horizonY);
      ctx.lineTo(lBotX + botHalf, playerMetrics.playerFloorY);
      ctx.lineTo(lBotX - botHalf, playerMetrics.playerFloorY);
      ctx.closePath();
      ctx.fill();
    }

    // Recessed Lane Dividers
    if (!verticalOnly) {
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.18)';
      ctx.lineWidth = 1.5;
      [-0.32, 0.32].forEach((offsetRatio) => {
        ctx.beginPath();
        ctx.moveTo(horizon.centerX + horizon.trackHalfW * offsetRatio, horizon.horizonY);
        ctx.lineTo(playerMetrics.centerX + playerMetrics.trackHalfW * offsetRatio, playerMetrics.playerFloorY);
        ctx.stroke();
      });
    }

    // Double-Layered Beveled Side Guardrails
    ctx.lineCap = 'round';
    [-1, 1].forEach((side) => {
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.34)';
      ctx.lineWidth = 9;
      ctx.beginPath();
      ctx.moveTo(horizon.centerX + side * horizon.trackHalfW, horizon.horizonY);
      ctx.lineTo(playerMetrics.centerX + side * playerMetrics.trackHalfW, playerMetrics.playerFloorY);
      ctx.stroke();

      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2.6;
      ctx.stroke();
    });

    // Passing Trackside Light Pylons rushing past both guardrails
    for (let p = 0; p < 6; p++) {
      const pz = ((p / 6) - (engine.trackOffset % (1 / 6)) + 1) % 1;
      if (pz < 0.04 || pz > 0.96) continue;
      const pm = getTrackMetrics(width, height, pz, sway);
      const postH = pm.unitH * 0.42;
      const postW = Math.max(2, pm.scale * 5.5);
      const postAlpha = Math.min(0.95, (1 - pz) * 1.4 + 0.15);

      ctx.save();
      ctx.globalAlpha = postAlpha;
      [-1, 1].forEach((side) => {
        const px = pm.centerX + side * (pm.trackHalfW + postW * 1.6);
        ctx.fillStyle = '#1e293b';
        ctx.fillRect(px - postW / 2, pm.floorY - postH, postW, postH);

        // Glowing beacon tip
        ctx.fillStyle = p % 2 === 0 ? '#fbbf24' : '#38bdf8';
        ctx.beginPath();
        ctx.arc(px, pm.floorY - postH, Math.max(1.8, postW * 0.72), 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.restore();
    }

    // 5. Sort & Render 3D Beveled Obstacles & Faceted Collectibles Back-to-Front
    const activeItems = engine.items.filter((it) => it.active).sort((a, b) => b.z - a.z);

    for (let i = 0; i < activeItems.length; i++) {
      const item = activeItems[i];
      const m = getTrackMetrics(width, height, item.z, sway);
      const cx = getLaneCenterX(m.centerX, m.trackHalfW, item.lane);
      const laneW = m.trackHalfW * 0.56;
      const alpha = Math.min(1, (1 - item.z) * 4.5 + 0.18);

      ctx.save();
      ctx.globalAlpha = alpha;

      // Ground depth shadow marker
      ctx.fillStyle = 'rgba(0, 0, 0, 0.48)';
      ctx.beginPath();
      ctx.ellipse(cx, m.floorY, laneW * 0.36, Math.max(2, m.unitH * 0.048), 0, 0, Math.PI * 2);
      ctx.fill();

      if (item.kind === 'gate-squat') {
        const beamTop = m.floorY - m.unitH * 0.96;
        const beamBottom = m.floorY - m.unitH * 0.44;
        const beamH = beamBottom - beamTop;
        const beamX = cx - laneW * 0.47;
        const beamW = laneW * 0.94;
        const postW = laneW * 0.09;

        // Safe squat clearance tunnel tint
        const tunnelGrad = ctx.createLinearGradient(0, beamBottom, 0, m.floorY);
        tunnelGrad.addColorStop(0, 'rgba(56, 189, 248, 0.06)');
        tunnelGrad.addColorStop(1, 'rgba(56, 189, 248, 0.18)');
        ctx.fillStyle = tunnelGrad;
        ctx.fillRect(beamX + postW, beamBottom, beamW - postW * 2, m.floorY - beamBottom);

        // Brushed steel gantry pillars + illuminated base pads
        ctx.fillStyle = '#334155';
        ctx.fillRect(beamX, beamTop, postW, m.floorY - beamTop);
        ctx.fillRect(beamX + beamW - postW, beamTop, postW, m.floorY - beamTop);
        ctx.fillStyle = '#64748b';
        ctx.fillRect(beamX, beamTop, postW * 0.35, m.floorY - beamTop);
        ctx.fillRect(beamX + beamW - postW, beamTop, postW * 0.35, m.floorY - beamTop);
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(beamX - postW * 0.15, m.floorY - Math.max(2, m.scale * 4), postW * 1.3, Math.max(2, m.scale * 4));
        ctx.fillRect(beamX + beamW - postW * 1.15, m.floorY - Math.max(2, m.scale * 4), postW * 1.3, Math.max(2, m.scale * 4));

        // Holographic amber overhead barrier with hazard bars
        const beamGrad = ctx.createLinearGradient(0, beamTop, 0, beamBottom);
        beamGrad.addColorStop(0, '#fde047');
        beamGrad.addColorStop(0.5, '#fbbf24');
        beamGrad.addColorStop(1, '#d97706');
        ctx.fillStyle = beamGrad;
        ctx.beginPath();
        ctx.roundRect(beamX, beamTop, beamW, beamH, Math.max(2, m.scale * 5));
        ctx.fill();

        ctx.save();
        ctx.beginPath();
        ctx.roundRect(beamX, beamTop, beamW, beamH, Math.max(2, m.scale * 5));
        ctx.clip();
        ctx.fillStyle = 'rgba(15, 23, 42, 0.24)';
        const stripeW = beamW * 0.12;
        for (let sx = -beamH; sx < beamW + beamH; sx += stripeW * 2) {
          ctx.beginPath();
          ctx.moveTo(beamX + sx, beamBottom);
          ctx.lineTo(beamX + sx + stripeW, beamBottom);
          ctx.lineTo(beamX + sx + stripeW + beamH * 0.6, beamTop);
          ctx.lineTo(beamX + sx + beamH * 0.6, beamTop);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();

        ctx.strokeStyle = '#fef3c7';
        ctx.lineWidth = Math.max(1, m.scale * 2);
        ctx.beginPath();
        ctx.roundRect(beamX, beamTop, beamW, beamH, Math.max(2, m.scale * 5));
        ctx.stroke();

        if (m.scale > 0.32) {
          ctx.fillStyle = '#09090b';
          ctx.font = `800 ${Math.max(9, Math.round(m.unitH * 0.14))}px "DM Sans", sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('↓ SQUAT', cx, beamTop + beamH / 2);
        }
      } else if (item.kind === 'hurdle-high') {
        const hurdleH = m.unitH * 0.36;
        const hurdleTop = m.floorY - hurdleH;
        const hX = cx - laneW * 0.45;
        const hW = laneW * 0.9;
        const bevelDepth = Math.max(2, hurdleH * 0.2);

        // 3D Top Bevel Face
        ctx.fillStyle = '#fb7185';
        ctx.beginPath();
        ctx.moveTo(hX, hurdleTop);
        ctx.lineTo(hX + hW, hurdleTop);
        ctx.lineTo(hX + hW * 0.94, hurdleTop - bevelDepth);
        ctx.lineTo(hX + hW * 0.06, hurdleTop - bevelDepth);
        ctx.closePath();
        ctx.fill();

        // Main Coral Energy Body
        const hGrad = ctx.createLinearGradient(0, hurdleTop, 0, m.floorY);
        hGrad.addColorStop(0, '#f43f5e');
        hGrad.addColorStop(1, '#881337');
        ctx.fillStyle = hGrad;
        ctx.fillRect(hX, hurdleTop, hW, hurdleH);

        // Side stanchions & Top Neon Rail
        ctx.fillStyle = '#4c0519';
        ctx.fillRect(hX, hurdleTop, hW * 0.07, hurdleH);
        ctx.fillRect(hX + hW * 0.93, hurdleTop, hW * 0.07, hurdleH);

        ctx.fillStyle = '#ffe4e6';
        ctx.fillRect(hX, hurdleTop, hW, Math.max(2, m.scale * 3.5));

        if (m.scale > 0.32) {
          ctx.fillStyle = '#ffffff';
          ctx.font = `800 ${Math.max(9, Math.round(m.unitH * 0.135))}px "DM Sans", sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('↑ REACH', cx, hurdleTop + hurdleH * 0.54);
        }
      } else if (item.kind === 'pillar') {
        const pillarH = m.unitH * 0.96;
        const pillarTop = m.floorY - pillarH;
        const pW = laneW * 0.74;
        const pX = cx - pW / 2;
        const sideW = pW * 0.18;

        // 3D Inner Side Face pointing toward track center
        if (item.lane !== 0) {
          ctx.fillStyle = '#1e293b';
          const sideX = item.lane === -1 ? pX + pW : pX - sideW;
          ctx.fillRect(sideX, pillarTop + sideW * 0.3, sideW, pillarH - sideW * 0.3);
        }

        // Front Metallic Monolith Gradient
        const pGrad = ctx.createLinearGradient(pX, pillarTop, pX + pW, m.floorY);
        pGrad.addColorStop(0, '#64748b');
        pGrad.addColorStop(0.5, '#475569');
        pGrad.addColorStop(1, '#1e293b');
        ctx.fillStyle = pGrad;
        ctx.fillRect(pX, pillarTop, pW, pillarH);

        // Recessed Visor Stripes + Subtle Hazard Amber LEDs
        ctx.fillStyle = '#090e1a';
        ctx.fillRect(pX + pW * 0.14, pillarTop + pillarH * 0.18, pW * 0.72, pillarH * 0.11);
        ctx.fillRect(pX + pW * 0.14, pillarTop + pillarH * 0.52, pW * 0.72, pillarH * 0.11);
        ctx.fillStyle = '#f43f5e';
        ctx.fillRect(pX + pW * 0.22, pillarTop + pillarH * 0.21, pW * 0.56, Math.max(1.5, pillarH * 0.03));

        ctx.fillStyle = 'rgba(248, 250, 252, 0.26)';
        ctx.fillRect(pX, pillarTop, Math.max(1.5, pW * 0.08), pillarH);

        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = Math.max(1, m.scale * 1.8);
        ctx.strokeRect(pX, pillarTop, pW, pillarH);
      } else if (item.kind === 'gem' || item.kind === 'shield') {
        const heightOffset =
          item.heightZone === 'high'
            ? m.unitH * 0.8
            : item.heightZone === 'low'
              ? m.unitH * 0.22
              : m.unitH * 0.48;
        const cy = m.floorY - heightOffset + Math.sin(item.pulsePhase) * m.unitH * 0.035;
        const r = Math.max(6, m.unitH * 0.135);

        if (item.kind === 'gem') {
          // Ground reflection shimmer
          ctx.fillStyle = 'rgba(16, 185, 129, 0.22)';
          ctx.beginPath();
          ctx.ellipse(cx, m.floorY, r * 0.9, Math.max(2, r * 0.24), 0, 0, Math.PI * 2);
          ctx.fill();

          // Outer emerald aura
          const glow = ctx.createRadialGradient(cx, cy, r * 0.2, cx, cy, r * 2);
          glow.addColorStop(0, 'rgba(16, 185, 129, 0.52)');
          glow.addColorStop(1, 'rgba(16, 185, 129, 0)');
          ctx.fillStyle = glow;
          ctx.beginPath();
          ctx.arc(cx, cy, r * 2, 0, Math.PI * 2);
          ctx.fill();

          // Faceted 3D Diamond Prism
          const spinW = r * (0.65 + 0.25 * Math.abs(Math.cos(item.pulsePhase * 0.7)));
          ctx.fillStyle = '#34d399';
          ctx.beginPath();
          ctx.moveTo(cx, cy - r);
          ctx.lineTo(cx, cy + r);
          ctx.lineTo(cx - spinW, cy);
          ctx.closePath();
          ctx.fill();

          ctx.fillStyle = '#059669';
          ctx.beginPath();
          ctx.moveTo(cx, cy - r);
          ctx.lineTo(cx + spinW, cy);
          ctx.lineTo(cx, cy + r);
          ctx.closePath();
          ctx.fill();

          // Bright center facet highlight
          ctx.fillStyle = '#ecfdf5';
          ctx.beginPath();
          ctx.moveTo(cx, cy - r * 0.55);
          ctx.lineTo(cx + spinW * 0.35, cy);
          ctx.lineTo(cx, cy + r * 0.45);
          ctx.lineTo(cx - spinW * 0.35, cy);
          ctx.closePath();
          ctx.fill();
        } else {
          // Energy Shield Orb with Rotating Orbital Ring
          const glow = ctx.createRadialGradient(cx, cy, r * 0.2, cx, cy, r * 2.1);
          glow.addColorStop(0, 'rgba(56, 189, 248, 0.55)');
          glow.addColorStop(1, 'rgba(56, 189, 248, 0)');
          ctx.fillStyle = glow;
          ctx.beginPath();
          ctx.arc(cx, cy, r * 2.1, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = 'rgba(186, 230, 253, 0.75)';
          ctx.lineWidth = Math.max(1.2, m.scale * 1.8);
          ctx.beginPath();
          ctx.ellipse(cx, cy, r * 1.35, r * 0.48, Math.sin(item.pulsePhase * 0.5) * 0.45, 0, Math.PI * 2);
          ctx.stroke();

          ctx.fillStyle = '#0ea5e9';
          ctx.beginPath();
          ctx.arc(cx, cy, r * 0.92, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#e0f2fe';
          ctx.lineWidth = Math.max(1.5, m.scale * 2.2);
          ctx.stroke();

          if (m.scale > 0.32) {
            ctx.fillStyle = '#ffffff';
            ctx.font = `800 ${Math.max(10, Math.round(r * 1.15))}px "DM Sans", sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('+', cx, cy + 0.5);
          }
        }
      }

      ctx.restore();
    }

    // 6. Foreground Articulated Volumetric Runner (at z = 0.08)
    const runnerMetrics = getTrackMetrics(width, height, 0.08, sway);
    const runnerX = getLaneCenterX(runnerMetrics.centerX, runnerMetrics.trackHalfW, engine.smoothLanePos);
    drawRunner(
      ctx,
      runnerX,
      runnerMetrics.floorY,
      runnerMetrics.unitH,
      engine.smoothHeightPos,
      engine.runnerCycle,
      engine.hitFlash,
      engine.bodyTilt,
      engine.combo
    );

    // 7. Particles
    for (let i = 0; i < engine.particles.length; i++) {
      const p = engine.particles[i];
      if (!p.active) continue;
      ctx.save();
      ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 8. Speed Wind Lines when Combo >= 2
    if (engine.running && engine.combo >= 2) {
      ctx.strokeStyle = `rgba(226, 232, 240, ${Math.min(0.28, engine.combo * 0.06)})`;
      ctx.lineWidth = 1.5;
      for (let w = 0; w < 6; w++) {
        const progress = (engine.trackOffset * 3.5 + w * 0.17) % 1;
        const side = w % 2 === 0 ? 1 : -1;
        const wx = width / 2 + side * width * (0.36 + (w % 3) * 0.06);
        const wy = horizon.horizonY + progress * (height - horizon.horizonY);
        ctx.beginPath();
        ctx.moveTo(wx, wy);
        ctx.lineTo(wx + side * 6, wy + 22);
        ctx.stroke();
      }
    }

    // 9. Floating Action Callouts
    for (let i = 0; i < engine.callouts.length; i++) {
      const c = engine.callouts[i];
      if (!c.active) continue;
      ctx.save();
      ctx.globalAlpha = Math.min(1, c.life * 1.5);
      ctx.fillStyle = '#09090b';
      ctx.font = `800 ${width < 560 ? 14 : 17}px "DM Sans", sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(c.text, c.x + 1, c.y + 1.5);
      ctx.fillStyle = c.color;
      ctx.fillText(c.text, c.x, c.y);
      ctx.restore();
    }

    // 10. Screen Damage Flash Tint
    if (engine.hitFlash > 0) {
      ctx.fillStyle = `rgba(244, 63, 94, ${engine.hitFlash * 0.28})`;
      ctx.fillRect(0, 0, width, height);
    }

    // 11. Crisp Top-Right Canvas Score HUD
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.font = `${width < 560 ? 11 : 13}px "Press Start 2P", monospace`;
    ctx.fillStyle = 'rgba(148, 163, 184, 0.9)';
    ctx.fillText(
      `HI ${String(Math.max(engine.highScore, Math.floor(engine.score))).padStart(5, '0')}`,
      width - 16,
      14
    );
    ctx.fillStyle = '#ffffff';
    ctx.fillText(String(Math.floor(engine.score)).padStart(5, '0'), width - 16, 34);
  }, []);

  // --- RESPONSIVE CANVAS RESIZE ---

  const syncCanvasSize = useCallback(() => {
    const wrapper = stageWrapperRef.current;
    const canvas = canvasRef.current;
    if (!wrapper || !canvas) return;

    const rect = wrapper.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const isNarrow = rect.width < 560;
    const logicalWidth = isNarrow ? 480 : 800;
    const logicalHeight = isNarrow ? 420 : 460;

    engineRef.current.world = { width: logicalWidth, height: logicalHeight };

    const backingW = Math.round(rect.width * dpr);
    const backingH = Math.round(rect.height * dpr);
    if (canvas.width !== backingW || canvas.height !== backingH) {
      canvas.width = backingW;
      canvas.height = backingH;
    }

    const ctx = canvas.getContext('2d', { alpha: false });
    if (ctx) {
      ctx.setTransform(backingW / logicalWidth, 0, 0, backingH / logicalHeight, 0, 0);
      if (!engineRef.current.running) {
        renderArena(ctx, engineRef.current);
      }
    }
  }, [renderArena]);

  useEffect(() => {
    syncCanvasSize();
    const observer = new ResizeObserver(() => syncCanvasSize());
    if (stageWrapperRef.current) observer.observe(stageWrapperRef.current);
    return () => observer.disconnect();
  }, [syncCanvasSize]);

  // Ambient idle animation on Start screen before first run
  useEffect(() => {
    if (hasStarted || gameRunning) return;
    let idleId = 0;
    let lastT = 0;
    const tickIdle = (t: number) => {
      const engine = engineRef.current;
      if (engine.running || engine.hasStarted) return;
      if (!lastT) lastT = t;
      const dt = Math.min((t - lastT) / 1000, 0.05);
      lastT = t;
      engine.trackOffset += 0.16 * dt;
      engine.runnerCycle += 6.2 * dt;

      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d', { alpha: false });
        if (ctx) {
          const { width, height } = engine.world;
          ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
          renderArena(ctx, engine);
        }
      }
      idleId = requestAnimationFrame(tickIdle);
    };
    idleId = requestAnimationFrame(tickIdle);
    return () => cancelAnimationFrame(idleId);
  }, [gameRunning, hasStarted, renderArena]);

  // --- MAIN GAME LOOP ---

  const runGameLoop = useCallback(
    (timestamp: number) => {
      const engine = engineRef.current;
      if (!engine.running) return;

      if (!engine.lastTime) engine.lastTime = timestamp;
      const dt = Math.min((timestamp - engine.lastTime) / 1000, 0.08);
      engine.lastTime = timestamp;

      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) return;

      const { width, height } = engine.world;
      ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);

      // Update timers & speed
      engine.elapsedRunTime += dt;
      engine.speed = Math.min(0.86, 0.42 + engine.elapsedRunTime * 0.0045);
      engine.trackOffset += engine.speed * dt;
      engine.runnerCycle += dt * (11 + engine.speed * 10);
      if (engine.hitFlash > 0) engine.hitFlash = Math.max(0, engine.hitFlash - dt * 2.5);

      // Frame-rate-independent exponential smoothing for silky 60/120fps motion
      const targetH = engine.targetStance === 'low' ? 0 : engine.targetStance === 'high' ? 1.0 : 0.5;
      const laneAlpha = 1 - Math.exp(-15 * dt);
      const heightAlpha = 1 - Math.exp(-17 * dt);
      const swayAlpha = 1 - Math.exp(-9 * dt);

      engine.smoothLanePos += (engine.targetLane - engine.smoothLanePos) * laneAlpha;
      engine.smoothHeightPos += (targetH - engine.smoothHeightPos) * heightAlpha;

      const desiredTilt = Math.max(-0.24, Math.min(0.24, (engine.targetLane - engine.smoothLanePos) * 0.28));
      engine.bodyTilt += (desiredTilt - engine.bodyTilt) * swayAlpha;

      const desiredCamSway = -engine.smoothLanePos * 22;
      engine.camSway += (desiredCamSway - engine.camSway) * swayAlpha;

      // Spawn waves
      engine.spawnTimer -= dt;
      if (engine.spawnTimer <= 0) {
        spawnWave();
      }

      // Runner foreground screen position for particle bursts
      const runnerM = getTrackMetrics(width, height, 0.08, engine.camSway);
      const runnerScreenX = getLaneCenterX(runnerM.centerX, runnerM.trackHalfW, engine.smoothLanePos);
      const runnerScreenY =
        runnerM.floorY -
        (engine.smoothHeightPos > 0.5
          ? runnerM.unitH * 0.65
          : engine.smoothHeightPos < 0.4
            ? runnerM.unitH * 0.2
            : runnerM.unitH * 0.45);

      // Update items & resolve collisions cleanly at z <= 0.11
      for (let i = 0; i < engine.items.length; i++) {
        const item = engine.items[i];
        if (!item.active) continue;

        item.z -= engine.speed * dt;
        item.pulsePhase += dt * 5;

        if (!item.resolved && item.z <= 0.11 && item.z >= -0.04) {
          item.resolved = true;
          const sameLane = Math.abs(engine.smoothLanePos - item.lane) < 0.52;
          const playerStance: Stance =
            engine.smoothHeightPos < 0.34
              ? 'low'
              : engine.smoothHeightPos > 0.66
                ? 'high'
                : 'mid';

          if (item.kind === 'gem') {
            if (sameLane && (playerStance === item.heightZone || item.heightZone === 'mid')) {
              const gained = 25 * engine.combo;
              engine.score += gained;
              engine.combo = Math.min(5, engine.combo + 1);
              engine.maxCombo = Math.max(engine.maxCombo, engine.combo);
              engine.stats.gems += 1;
              if (!mutedRef.current) SoundFX.playCollect(engine.combo);
              spawnBurst(runnerScreenX, runnerScreenY, COLORS.GEM, 10);
              spawnCallout(`+${gained}`, runnerScreenX, runnerScreenY - 24, '#34d399');
              item.active = false;
            }
          } else if (item.kind === 'shield') {
            if (sameLane) {
              engine.shields = Math.min(3, engine.shields + 1);
              engine.score += 40;
              if (!mutedRef.current) SoundFX.playShieldGain();
              spawnBurst(runnerScreenX, runnerScreenY, COLORS.SHIELD, 12);
              spawnCallout('SHIELD +1', runnerScreenX, runnerScreenY - 26, '#38bdf8');
              item.active = false;
            }
          } else if (item.kind === 'gate-squat') {
            if (sameLane) {
              if (playerStance === 'low') {
                engine.score += 30 * engine.combo;
                engine.stats.squats += 1;
                if (!mutedRef.current) SoundFX.playClearGate();
                spawnBurst(runnerScreenX, runnerScreenY, COLORS.GATE_SQUAT, 8);
                spawnCallout('NICE SQUAT!', runnerScreenX, runnerScreenY - 24, '#fbbf24');
              } else {
                engine.shields -= 1;
                engine.combo = 1;
                engine.hitFlash = 1;
                if (!mutedRef.current) SoundFX.playHit();
                spawnBurst(runnerScreenX, runnerScreenY, '#ef4444', 14);
                spawnCallout('SQUAT!', runnerScreenX, runnerScreenY - 24, '#fda4af');
              }
            }
          } else if (item.kind === 'hurdle-high') {
            if (sameLane) {
              if (playerStance === 'high') {
                engine.score += 30 * engine.combo;
                engine.stats.reaches += 1;
                if (!mutedRef.current) SoundFX.playClearGate();
                spawnBurst(runnerScreenX, runnerScreenY, '#10b981', 8);
                spawnCallout('GREAT REACH!', runnerScreenX, runnerScreenY - 24, '#6ee7b7');
              } else {
                engine.shields -= 1;
                engine.combo = 1;
                engine.hitFlash = 1;
                if (!mutedRef.current) SoundFX.playHit();
                spawnBurst(runnerScreenX, runnerScreenY, '#ef4444', 14);
                spawnCallout('REACH UP!', runnerScreenX, runnerScreenY - 24, '#fda4af');
              }
            }
          } else if (item.kind === 'pillar') {
            if (sameLane) {
              engine.shields -= 1;
              engine.combo = 1;
              engine.hitFlash = 1;
              if (!mutedRef.current) SoundFX.playHit();
              spawnBurst(runnerScreenX, runnerScreenY, '#ef4444', 14);
              spawnCallout('DODGE!', runnerScreenX, runnerScreenY - 24, '#fda4af');
            } else {
              engine.stats.dodges += 1;
              engine.score += 15;
            }
          }
        }

        if (item.z < -0.1) {
          item.active = false;
        }
      }

      // Passive distance score
      engine.score += dt * 12;

      // Particles & Callouts
      for (let i = 0; i < engine.particles.length; i++) {
        const p = engine.particles[i];
        if (!p.active) continue;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += 280 * dt;
        p.life -= dt;
        if (p.life <= 0) p.active = false;
      }

      for (let i = 0; i < engine.callouts.length; i++) {
        const c = engine.callouts[i];
        if (!c.active) continue;
        c.y -= 36 * dt;
        c.life -= dt;
        if (c.life <= 0) c.active = false;
      }

      // Sync React HUD periodically (~5x/sec) for zero GC/render lag
      if (engine.elapsedRunTime - engine.lastRepSyncedTime >= 0.2) {
        engine.lastRepSyncedTime = engine.elapsedRunTime;
        setLiveScore(Math.floor(engine.score));
        setLiveShields(Math.max(0, engine.shields));
        setLiveCombo(engine.combo);
        setStats({
          ...engine.stats,
          activeSeconds: Math.floor(engine.elapsedRunTime),
        });
      }

      // Check Game Over
      if (engine.shields <= 0) {
        engine.running = false;
        const finalScore = Math.floor(engine.score);
        setLiveScore(finalScore);
        setLiveShields(0);
        setStats({
          ...engine.stats,
          activeSeconds: Math.floor(engine.elapsedRunTime),
        });

        if (finalScore > engine.highScore) {
          engine.highScore = finalScore;
          setBestScore(finalScore);
          try {
            localStorage.setItem(BEST_SCORE_KEY, String(finalScore));
          } catch {
            // Ignore storage errors
          }
        }
        setGameRunning(false);
      }

      renderArena(ctx, engine);

      if (engine.running) {
        engine.animationId = requestAnimationFrame(runGameLoop);
      }
    },
    [renderArena]
  );

  const startNewRun = useCallback(() => {
    SoundFX.init();
    const engine = engineRef.current;
    cancelAnimationFrame(engine.animationId);

    engine.items.forEach((it) => (it.active = false));
    engine.particles.forEach((p) => (p.active = false));
    engine.callouts.forEach((c) => (c.active = false));

    engine.score = 0;
    engine.shields = 3;
    engine.combo = 1;
    engine.maxCombo = 1;
    engine.speed = 0.42;
    engine.spawnTimer = 0.35;
    engine.patternStep = 0;
    engine.hitFlash = 0;
    engine.elapsedRunTime = 0;
    engine.lastRepSyncedTime = 0;
    engine.lastTime = 0;
    engine.stats = { squats: 0, reaches: 0, dodges: 0, gems: 0, activeSeconds: 0 };
    engine.hasStarted = true;
    engine.running = true;

    setHasStarted(true);
    setGameRunning(true);
    setLiveScore(0);
    setLiveShields(3);
    setLiveCombo(1);
    setStats({ squats: 0, reaches: 0, dodges: 0, gems: 0, activeSeconds: 0 });

    engine.animationId = requestAnimationFrame(runGameLoop);
  }, [runGameLoop]);

  // --- RECALIBRATE STANDING CENTER ---

  const calibrateNeutral = useCallback(() => {
    const v = visionRef.current;
    v.baselineCenterX = v.smoothedX;
    v.baselineShoulderY = v.smoothedY;
    v.baselineHeadOffset = v.smoothedHeadOffset;
    setCalibratedBanner(true);
    window.setTimeout(() => setCalibratedBanner(false), 1400);
  }, []);

  // --- MANUAL / KEYBOARD / SWIPE CONTROLS ---

  const setManualStance = useCallback((stance: Stance) => {
    engineRef.current.targetStance = stance;
    setLiveStance(stance);
  }, []);

  const stepManualLane = useCallback((dir: -1 | 1) => {
    if (controlModeRef.current === 'vertical') return;
    const next = Math.max(-1, Math.min(1, engineRef.current.targetLane + dir)) as Lane;
    engineRef.current.targetLane = next;
    setLiveLane(next);
  }, []);

  const setManualLane = useCallback((lane: Lane) => {
    if (controlModeRef.current === 'vertical') return;
    engineRef.current.targetLane = lane;
    setLiveLane(lane);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'ArrowLeft' || e.code === 'KeyA') {
        e.preventDefault();
        stepManualLane(-1);
      } else if (e.code === 'ArrowRight' || e.code === 'KeyD') {
        e.preventDefault();
        stepManualLane(1);
      } else if (e.code === 'ArrowUp' || e.code === 'KeyW' || e.code === 'Space') {
        e.preventDefault();
        if (!engineRef.current.running) {
          startNewRun();
        } else {
          setManualStance('high');
        }
      } else if (e.code === 'ArrowDown' || e.code === 'KeyS') {
        e.preventDefault();
        setManualStance('low');
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (
        e.code === 'ArrowUp' ||
        e.code === 'KeyW' ||
        e.code === 'Space' ||
        e.code === 'ArrowDown' ||
        e.code === 'KeyS'
      ) {
        setManualStance('mid');
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [setManualStance, startNewRun, stepManualLane]);

  // --- HAND LANDMARKER LOADER ---

  const ensureHandLandmarker = useCallback(async () => {
    if (visionRef.current.handLandmarker || !visionRef.current.visionFileset) return;
    try {
      // @ts-ignore
      const { HandLandmarker } = await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.8/+esm');
      try {
        visionRef.current.handLandmarker = await HandLandmarker.createFromOptions(
          visionRef.current.visionFileset,
          {
            baseOptions: {
              modelAssetPath:
                'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
              delegate: 'GPU',
            },
            runningMode: 'VIDEO',
            numHands: 1,
          }
        );
      } catch {
        visionRef.current.handLandmarker = await HandLandmarker.createFromOptions(
          visionRef.current.visionFileset,
          {
            baseOptions: {
              modelAssetPath:
                'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
              delegate: 'CPU',
            },
            runningMode: 'VIDEO',
            numHands: 1,
          }
        );
      }
    } catch (err) {
      console.error(err);
    }
  }, []);

  // --- VISION TRACKING LOOP (LOCKED POSTURE DETECTION) ---

  const predictWebcam = useCallback(() => {
    const video = videoRef.current;
    const outCanvas = outputCanvasRef.current;
    const engine = engineRef.current;
    const mode = controlModeRef.current;

    if (mode === 'manual') return;

    const activeModel =
      mode === 'pinch' ? visionRef.current.handLandmarker : visionRef.current.poseLandmarker;

    if (!video || !outCanvas || !activeModel) {
      engine.visionAnimationId = requestAnimationFrame(predictWebcam);
      return;
    }

    const now = performance.now();
    if (now - visionRef.current.lastPredictionTime < 1000 / 30) {
      engine.visionAnimationId = requestAnimationFrame(predictWebcam);
      return;
    }
    visionRef.current.lastPredictionTime = now;

    const state = visionRef.current;
    const cfg = SENSITIVITY_CONFIG[sensitivityRef.current];

    if (video.videoWidth > 0 && video.videoHeight > 0) {
      if (outCanvas.width !== video.videoWidth || outCanvas.height !== video.videoHeight) {
        outCanvas.width = video.videoWidth;
        outCanvas.height = video.videoHeight;
        setVideoAspect(video.videoWidth / video.videoHeight);
      }
    }

    const outCtx = outCanvas.getContext('2d', { alpha: true });
    if (!outCtx) {
      engine.visionAnimationId = requestAnimationFrame(predictWebcam);
      return;
    }

    let didUpdate = false;
    if (video.readyState >= 2 && state.lastVideoTime !== video.currentTime) {
      state.lastVideoTime = video.currentTime;
      if (mode === 'pinch') {
        state.handResults = activeModel.detectForVideo(video, now);
      } else {
        state.poseResults = activeModel.detectForVideo(video, now);
      }
      didUpdate = true;
    }

    outCtx.clearRect(0, 0, outCanvas.width, outCanvas.height);

    // --- 1. THUMB PINCH + HAND LANE STEERING ---
    if (mode === 'pinch') {
      const hand = state.handResults?.landmarks?.[0];
      if (hand && hand.length >= 21) {
        const palmSize = Math.max(0.04, Math.hypot(hand[0].x - hand[9].x, hand[0].y - hand[9].y));
        const pinchRatio =
          Math.min(
            Math.hypot(hand[4].x - hand[8].x, hand[4].y - hand[8].y),
            Math.hypot(hand[4].x - hand[12].x, hand[4].y - hand[12].y) * 1.08
          ) / palmSize;

        const isCurled = (tipIdx: number, mcpIdx: number) =>
          Math.hypot(hand[tipIdx].x - hand[0].x, hand[tipIdx].y - hand[0].y) <
          Math.hypot(hand[mcpIdx].x - hand[0].x, hand[mcpIdx].y - hand[0].y) * 1.15;
        const curledCount =
          (isCurled(12, 9) ? 1 : 0) + (isCurled(16, 13) ? 1 : 0) + (isCurled(20, 17) ? 1 : 0);
        const isFist = curledCount >= 3 && isCurled(8, 5);

        const nextStance: Stance = isFist
          ? 'low'
          : pinchRatio < cfg.pinchRatio
            ? 'high'
            : 'mid';

        const handX = facingModeRef.current === 'user' ? 1 - hand[9].x : hand[9].x;
        const nextLane: Lane = handX < 0.37 ? -1 : handX > 0.63 ? 1 : 0;

        if (didUpdate) {
          engine.targetStance = nextStance;
          engine.targetLane = nextLane;
          setLiveStance(nextStance);
          setLiveLane(nextLane);
        }

        drawHandSkeleton(outCtx, hand, outCanvas.width, outCanvas.height, nextStance);
        setTrackingQuality('hand');
      } else {
        setTrackingQuality('none');
      }

      engine.visionAnimationId = requestAnimationFrame(predictWebcam);
      return;
    }

    // --- 2. FULL WORKOUT / SQUAT & REACH / HEAD TILT ---
    const lm = state.poseResults?.landmarks?.[0];
    if (lm && lm.length > 24) {
      const nose = lm[0];
      const leftShoulder = lm[11];
      const rightShoulder = lm[12];
      const leftElbow = lm[13];
      const rightElbow = lm[14];
      const leftWrist = lm[15];
      const rightWrist = lm[16];
      const leftHip = lm[23];
      const rightHip = lm[24];

      const hasShoulders = isLandmarkVisible(leftShoulder) && isLandmarkVisible(rightShoulder);
      const hasHips = isLandmarkVisible(leftHip) && isLandmarkVisible(rightHip);

      if (hasShoulders && didUpdate) {
        const rawMidX = (leftShoulder.x + rightShoulder.x) / 2;
        const mirroredMidX = facingModeRef.current === 'user' ? 1 - rawMidX : rawMidX;
        const midShoulderY = (leftShoulder.y + rightShoulder.y) / 2;
        const shoulderDist = Math.max(
          0.05,
          Math.hypot(leftShoulder.x - rightShoulder.x, leftShoulder.y - rightShoulder.y)
        );

        let torsoScale = shoulderDist * 1.65;
        if (hasHips) {
          const midHipY = (leftHip.y + rightHip.y) / 2;
          const torsoLen = Math.abs(midHipY - midShoulderY);
          if (torsoLen > 0.06) torsoScale = torsoLen;
        }

        state.smoothedX = state.smoothedX * 0.65 + mirroredMidX * 0.35;
        state.smoothedY = state.smoothedY * 0.65 + midShoulderY * 0.35;
        state.baselineTorsoScale = state.baselineTorsoScale * 0.9 + torsoScale * 0.1;

        if (state.baselineCenterX === null) state.baselineCenterX = state.smoothedX;
        if (state.baselineShoulderY === null) state.baselineShoulderY = state.smoothedY;

        let nextLane: Lane = 0;
        let nextStance: Stance = 'mid';

        if (mode === 'head' && isLandmarkVisible(nose)) {
          const noseMirroredX = facingModeRef.current === 'user' ? 1 - nose.x : nose.x;
          const headTiltX = (noseMirroredX - state.smoothedX) / shoulderDist;
          const headOffset = (midShoulderY - nose.y) / shoulderDist;

          state.smoothedHeadX = state.smoothedHeadX * 0.55 + headTiltX * 0.45;
          state.smoothedHeadOffset = state.smoothedHeadOffset * 0.6 + headOffset * 0.4;
          if (state.baselineHeadOffset === null) {
            state.baselineHeadOffset = state.smoothedHeadOffset;
          }

          nextLane =
            state.smoothedHeadX < -cfg.headTiltRatio
              ? -1
              : state.smoothedHeadX > cfg.headTiltRatio
                ? 1
                : 0;

          const headDelta = state.smoothedHeadOffset - state.baselineHeadOffset;
          nextStance =
            headDelta > cfg.headLiftRatio
              ? 'high'
              : headDelta < -cfg.headLiftRatio
                ? 'low'
                : 'mid';
        } else {
          // WORKOUT & VERTICAL MODES:
          // 1. Check Overhead Arms Reach OR Body Rise for HIGH stance (super reliable!)
          const leftHandRaised =
            isLandmarkVisible(leftWrist, 0.35) &&
            leftWrist.y < midShoulderY - shoulderDist * 0.12;
          const rightHandRaised =
            isLandmarkVisible(rightWrist, 0.35) &&
            rightWrist.y < midShoulderY - shoulderDist * 0.12;
          const elbowsRaised =
            (isLandmarkVisible(leftElbow, 0.35) && leftElbow.y < midShoulderY) ||
            (isLandmarkVisible(rightElbow, 0.35) && rightElbow.y < midShoulderY);

          const bodyDrop = (state.smoothedY - state.baselineShoulderY) / state.baselineTorsoScale;
          const bodyRise = (state.baselineShoulderY - state.smoothedY) / state.baselineTorsoScale;

          if (bodyDrop > cfg.squatDropRatio) {
            nextStance = 'low';
          } else if (
            (leftHandRaised && rightHandRaised) ||
            (leftHandRaised && elbowsRaised) ||
            (rightHandRaised && elbowsRaised) ||
            bodyRise > cfg.reachRiseRatio
          ) {
            nextStance = 'high';
          } else {
            nextStance = 'mid';
            // Slowly adapt standing baseline when calmly standing upright
            state.baselineShoulderY = state.baselineShoulderY * 0.992 + state.smoothedY * 0.008;
          }

          // 2. Horizontal Lane from smoothed shoulder center (disabled in vertical-only mode)
          if (mode === 'workout') {
            const xOffsetInShoulders = (state.smoothedX - state.baselineCenterX) / shoulderDist;
            nextLane =
              xOffsetInShoulders < -cfg.laneDeadzone
                ? -1
                : xOffsetInShoulders > cfg.laneDeadzone
                  ? 1
                  : 0;
          } else {
            nextLane = 0;
          }
        }

        state.detectedLane = nextLane;
        state.detectedStance = nextStance;
        engine.targetLane = nextLane;
        engine.targetStance = nextStance;
        setLiveLane(nextLane);
        setLiveStance(nextStance);
      }

      const quality = drawBodySkeleton(
        outCtx,
        lm,
        outCanvas.width,
        outCanvas.height,
        state.detectedStance,
        mode
      );
      setTrackingQuality(quality);
    } else {
      setTrackingQuality('none');
    }

    engine.visionAnimationId = requestAnimationFrame(predictWebcam);
  }, []);

  // --- CAMERA CONTROL ---

  const stopCameraStream = () => {
    cancelAnimationFrame(engineRef.current.visionAnimationId);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraReady(false);
    engineRef.current.cameraReady = false;
  };

  const enableCam = useCallback(
    async (targetFacing: 'user' | 'environment' = facingMode) => {
      SoundFX.init();
      setCameraError(null);

      if (controlModeRef.current === 'pinch') {
        await ensureHandLandmarker();
      }
      if (!visionRef.current.poseLandmarker && !visionRef.current.handLandmarker) return;

      cancelAnimationFrame(engineRef.current.visionAnimationId);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: targetFacing },
            width: { ideal: 640 },
            height: { ideal: 480 },
          },
          audio: false,
        });
        streamRef.current = stream;

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.onloadeddata = () => {
            videoRef.current?.play().catch(() => {});
            visionRef.current.baselineCenterX = null;
            visionRef.current.baselineShoulderY = null;
            visionRef.current.baselineHeadOffset = null;
            setCameraReady(true);
            engineRef.current.cameraReady = true;
            engineRef.current.visionAnimationId = requestAnimationFrame(predictWebcam);
          };
        }
      } catch (err) {
        console.error(err);
        setCameraError('Camera access was blocked or unavailable. You can play using Touch / Keys.');
      }
    },
    [ensureHandLandmarker, facingMode, predictWebcam]
  );

  const handleModeChange = async (nextMode: ControlMode) => {
    setCameraError(null);
    setControlMode(nextMode);
    if (nextMode === 'pinch') {
      await ensureHandLandmarker();
    }
    if (nextMode === 'manual') {
      setTrackingQuality('manual');
    } else if (cameraReady) {
      visionRef.current.baselineCenterX = null;
      visionRef.current.baselineShoulderY = null;
      visionRef.current.baselineHeadOffset = null;
    }
  };

  const handleFlipCamera = () => {
    const nextFacing = facingMode === 'user' ? 'environment' : 'user';
    setFacingMode(nextFacing);
    if (cameraReady) enableCam(nextFacing);
  };

  // --- INITIALIZE MEDIAPIPE ---

  useEffect(() => {
    let active = true;
    const initVision = async () => {
      try {
        // @ts-ignore
        const { PoseLandmarker, FilesetResolver } = await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.8/+esm');
        const vision = await FilesetResolver.forVisionTasks(
          'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.8/wasm'
        );
        visionRef.current.visionFileset = vision;

        try {
          visionRef.current.poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath:
                'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
              delegate: 'GPU',
            },
            runningMode: 'VIDEO',
            numPoses: 1,
          });
        } catch {
          visionRef.current.poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath:
                'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
              delegate: 'CPU',
            },
            runningMode: 'VIDEO',
            numPoses: 1,
          });
        }

        if (active) setIsLoading(false);
      } catch (err) {
        console.error(err);
        if (active) {
          setIsLoading(false);
          setModelError('Camera tracking AI failed to load. You can still play with Touch / Keys.');
        }
      }
    };

    initVision();

    return () => {
      active = false;
      cancelAnimationFrame(engineRef.current.animationId);
      cancelAnimationFrame(engineRef.current.visionAnimationId);
      stopCameraStream();
    };
  }, []);

  useEffect(() => {
    if (cameraReady && controlMode !== 'manual') {
      cancelAnimationFrame(engineRef.current.visionAnimationId);
      engineRef.current.visionAnimationId = requestAnimationFrame(predictWebcam);
    }
  }, [cameraReady, controlMode, predictWebcam]);

  const activeModeMeta = CONTROL_MODES.find((m) => m.id === controlMode)!;
  const estKcal = Math.max(
    0,
    Math.round((stats.squats * 0.35 + stats.reaches * 0.25 + stats.dodges * 0.15 + stats.activeSeconds * 0.08) * 10) / 10
  );

  const laneLabel = liveLane === -1 ? 'LEFT' : liveLane === 1 ? 'RIGHT' : 'CENTER';
  const stanceLabel = liveStance === 'high' ? 'REACH HIGH' : liveStance === 'low' ? 'SQUAT' : 'STAND';

  return (
    <div
      className={`w-full mx-auto grid gap-5 sm:gap-6 items-start ${
        showTracker && controlMode !== 'manual'
          ? 'lg:grid-cols-[minmax(0,1fr)_340px]'
          : 'max-w-4xl grid-cols-1'
      }`}
    >
      {/* MAIN ARENA COLUMN */}
      <section className="flex flex-col gap-3 sm:gap-4 min-w-0">
        {/* CONTROL MODE SELECTOR */}
        <div className="bg-slate-900/90 border border-slate-800/90 rounded-2xl p-2.5 sm:p-3 flex flex-col gap-2 shadow-lg shadow-black/30">
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="text-xs font-semibold text-slate-100 whitespace-nowrap">
              Movement Mode
            </span>
            <span className="text-[11px] font-medium text-amber-400/90 whitespace-nowrap tabular-nums">
              {laneLabel} · {stanceLabel}
            </span>
          </div>
          <div className="flex items-center gap-1 p-1 bg-slate-950/90 border border-slate-800/80 rounded-xl overflow-x-auto">
            {CONTROL_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => handleModeChange(m.id)}
                className={`flex-1 min-h-[40px] px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                  controlMode === m.id
                    ? 'bg-amber-400 text-slate-950 font-semibold shadow-sm'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/60'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
          <p className="text-[11px] sm:text-xs text-slate-400 px-1 leading-snug">
            {activeModeMeta.hint}
          </p>
        </div>

        {/* PERSPECTIVE GAME ARENA CANVAS */}
        <div
          ref={stageWrapperRef}
          onTouchStart={(e) => {
            const touch = e.touches[0];
            touchStartRef.current = { x: touch.clientX, y: touch.clientY };
          }}
          onTouchEnd={(e) => {
            if (!touchStartRef.current || !gameRunning) return;
            const touch = e.changedTouches[0];
            const dx = touch.clientX - touchStartRef.current.x;
            const dy = touch.clientY - touchStartRef.current.y;
            touchStartRef.current = null;
            if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 28) {
              stepManualLane(dx > 0 ? 1 : -1);
            } else if (Math.abs(dy) > 28) {
              setManualStance(dy < 0 ? 'high' : 'low');
              window.setTimeout(() => setManualStance('mid'), 450);
            }
          }}
          className="relative w-full aspect-[8/7] sm:aspect-[16/9] bg-[#050812] border border-slate-700/80 ring-1 ring-amber-400/10 rounded-2xl shadow-2xl shadow-black/60 overflow-hidden select-none touch-manipulation"
        >
          <canvas ref={canvasRef} className="block w-full h-full" />

          {/* TOP-LEFT HUD: MUTE + SHIELDS + COMBO */}
          <div className="absolute top-2.5 left-2.5 z-20 flex items-center gap-2">
            <button
              type="button"
              onClick={() => setIsMuted(!isMuted)}
              className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl bg-slate-900/80 border border-slate-700/70 text-slate-200 hover:text-white hover:bg-slate-800 active:scale-95 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
              aria-label={isMuted ? 'Unmute sound' : 'Mute sound'}
            >
              {isMuted ? (
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-5 h-5">
                  <path d="M11 5L6 9H2v6h4l5 4V5z" />
                  <line x1="23" y1="9" x2="17" y2="15" />
                  <line x1="17" y1="9" x2="23" y2="15" />
                </svg>
              ) : (
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-5 h-5">
                  <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                  <path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07" />
                </svg>
              )}
            </button>

            <div className="px-3 py-1.5 rounded-xl bg-slate-900/80 border border-slate-700/70 text-xs font-medium text-white flex items-center gap-2.5 tabular-nums">
              <span>Shields {liveShields}/3</span>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span className="text-amber-400 font-semibold">x{liveCombo}</span>
            </div>
          </div>

          {/* START / SETUP OVERLAY */}
          {!gameRunning && !hasStarted && (
            <div className="absolute inset-0 bg-slate-950/72 backdrop-blur-[2px] flex flex-col items-center justify-center z-10 p-4 text-center">
              {isLoading ? (
                <div className="flex flex-col items-center gap-3">
                  <div className="w-8 h-8 border-4 border-slate-700 border-t-amber-400 rounded-full animate-spin" />
                  <p className="font-press-start text-[11px] sm:text-xs text-slate-200">
                    Loading Body Tracking...
                  </p>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-3 max-w-md">
                  <h2 className="font-press-start text-base sm:text-xl text-white">
                    PULSE <span className="text-amber-400">GATE</span>
                  </h2>
                  <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                    Squat under amber beams, reach overhead over red hurdles, and step sideways around pillars.
                  </p>

                  <div className="flex flex-wrap items-center justify-center gap-2.5 mt-1">
                    {!cameraReady && controlMode !== 'manual' && !modelError && (
                      <button
                        type="button"
                        onClick={() => enableCam(facingMode)}
                        className="min-h-[48px] px-5 py-3 bg-amber-400 text-slate-950 font-press-start text-xs rounded-xl hover:bg-amber-300 active:scale-[0.98] transition-all whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                      >
                        ENABLE CAMERA
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={startNewRun}
                      className={`min-h-[48px] px-5 py-3 font-press-start text-xs rounded-xl active:scale-[0.98] transition-all whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                        cameraReady || controlMode === 'manual'
                          ? 'bg-amber-400 text-slate-950 hover:bg-amber-300'
                          : 'bg-slate-800/90 text-white hover:bg-slate-700 border border-slate-600'
                      }`}
                    >
                      {cameraReady || controlMode === 'manual' ? 'START WORKOUT' : 'PLAY TOUCH / KEYS'}
                    </button>
                  </div>

                  {(cameraError || modelError) && (
                    <p className="text-xs text-rose-300 font-medium px-2">
                      {cameraError || modelError}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* WORKOUT SUMMARY / GAME OVER OVERLAY */}
          {hasStarted && !gameRunning && (
            <div className="absolute inset-0 bg-slate-950/85 backdrop-blur-sm flex flex-col items-center justify-center z-10 text-center p-4">
              <div className="text-white text-base sm:text-xl font-press-start mb-2">
                WORKOUT COMPLETE
              </div>
              <div className="text-amber-300 text-xs sm:text-sm font-medium mb-4 tabular-nums">
                Score {liveScore} · Best {bestScore} · Est. {estKcal} kcal
              </div>
              <div className="grid grid-cols-4 gap-2 sm:gap-3 w-full max-w-md mb-5 text-white bg-slate-900/90 border border-slate-700 rounded-xl p-3 tabular-nums">
                <div>
                  <div className="text-sm sm:text-base font-bold text-amber-400">{stats.squats}</div>
                  <div className="text-[10px] sm:text-xs text-slate-400">Squats</div>
                </div>
                <div>
                  <div className="text-sm sm:text-base font-bold text-emerald-400">{stats.reaches}</div>
                  <div className="text-[10px] sm:text-xs text-slate-400">Reaches</div>
                </div>
                <div>
                  <div className="text-sm sm:text-base font-bold text-sky-400">{stats.dodges}</div>
                  <div className="text-[10px] sm:text-xs text-slate-400">Dodges</div>
                </div>
                <div>
                  <div className="text-sm sm:text-base font-bold text-white">{stats.activeSeconds}s</div>
                  <div className="text-[10px] sm:text-xs text-slate-400">Time</div>
                </div>
              </div>
              <button
                type="button"
                onClick={startNewRun}
                className="min-h-[48px] px-6 py-3 bg-amber-400 text-slate-950 font-press-start text-xs rounded-xl hover:bg-amber-300 active:scale-[0.98] transition-all whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                PLAY AGAIN
              </button>
            </div>
          )}
        </div>

        {/* LIVE WORKOUT COUNTERS (Unboxed, clean tabular numerals) */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs sm:text-sm text-slate-400 tabular-nums">
          <div className="flex items-center gap-3 flex-wrap">
            <span>
              <strong className="text-amber-400">{stats.squats}</strong> Squats
            </span>
            <span aria-hidden="true" className="text-slate-700">·</span>
            <span>
              <strong className="text-emerald-400">{stats.reaches}</strong> Reaches
            </span>
            <span aria-hidden="true" className="text-slate-700">·</span>
            <span>
              <strong className="text-sky-400">{stats.dodges}</strong> Dodges
            </span>
            <span aria-hidden="true" className="text-slate-700">·</span>
            <span>
              <strong className="text-slate-100">{estKcal}</strong> kcal
            </span>
          </div>
          <span className="text-xs text-slate-400">
            {stats.activeSeconds}s active
          </span>
        </div>

        {/* ERGONOMIC MOBILE / TOUCH STANCE & LANE PAD */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <button
            type="button"
            disabled={controlMode === 'vertical'}
            onPointerDown={(e) => {
              e.preventDefault();
              stepManualLane(-1);
            }}
            className="min-h-[48px] px-3 py-2 bg-slate-900/95 border border-slate-700/90 text-slate-100 rounded-xl font-semibold text-xs sm:text-sm hover:bg-slate-800 hover:border-slate-600 active:scale-[0.97] disabled:opacity-40 transition-all touch-manipulation whitespace-nowrap"
          >
            ← Left Lane
          </button>

          <button
            type="button"
            onPointerDown={(e) => {
              e.preventDefault();
              SoundFX.init();
              if (!gameRunning) startNewRun();
              else setManualStance('high');
            }}
            onPointerUp={() => setManualStance('mid')}
            onPointerLeave={() => setManualStance('mid')}
            onPointerCancel={() => setManualStance('mid')}
            className={`min-h-[48px] px-3 py-2 rounded-xl font-bold text-xs sm:text-sm transition-all touch-manipulation whitespace-nowrap ${
              liveStance === 'high'
                ? 'bg-emerald-500 text-slate-950 scale-[0.97]'
                : 'bg-amber-400 text-slate-950 hover:bg-amber-300'
            }`}
          >
            ↑ Reach High
          </button>

          <button
            type="button"
            onPointerDown={(e) => {
              e.preventDefault();
              SoundFX.init();
              setManualStance('low');
            }}
            onPointerUp={() => setManualStance('mid')}
            onPointerLeave={() => setManualStance('mid')}
            onPointerCancel={() => setManualStance('mid')}
            className={`min-h-[48px] px-3 py-2 rounded-xl font-semibold text-xs sm:text-sm border transition-all touch-manipulation whitespace-nowrap ${
              liveStance === 'low'
                ? 'bg-sky-500 border-sky-400 text-slate-950 font-bold scale-[0.97]'
                : 'bg-slate-900/95 border-slate-700/90 text-slate-100 hover:bg-slate-800'
            }`}
          >
            ↓ Squat
          </button>

          <button
            type="button"
            disabled={controlMode === 'vertical'}
            onPointerDown={(e) => {
              e.preventDefault();
              stepManualLane(1);
            }}
            className="min-h-[48px] px-3 py-2 bg-slate-900/95 border border-slate-700/90 text-slate-100 rounded-xl font-semibold text-xs sm:text-sm hover:bg-slate-800 hover:border-slate-600 active:scale-[0.97] disabled:opacity-40 transition-all touch-manipulation whitespace-nowrap"
          >
            Right Lane →
          </button>
        </div>

        {/* SETTINGS BAR */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-900/90 border border-slate-800/90 rounded-2xl p-3 sm:px-4 shadow-lg shadow-black/30">
          <div className="flex flex-wrap items-center gap-2">
            {controlMode !== 'manual' && (
              <button
                type="button"
                onClick={() => setShowTracker(!showTracker)}
                className="min-h-[44px] px-3.5 py-2 text-xs sm:text-sm font-medium rounded-xl border border-slate-700 bg-slate-800/90 text-slate-200 hover:bg-slate-700/90 transition-colors whitespace-nowrap"
              >
                {showTracker ? 'Hide Camera' : 'Show Camera'}
              </button>
            )}

            {!cameraReady && controlMode !== 'manual' && !isLoading && !modelError && (
              <button
                type="button"
                onClick={() => enableCam(facingMode)}
                className="min-h-[44px] px-3.5 py-2 text-xs sm:text-sm font-semibold rounded-xl bg-amber-400 text-slate-950 hover:bg-amber-300 transition-colors whitespace-nowrap"
              >
                Enable Camera
              </button>
            )}

            {cameraReady && controlMode !== 'manual' && (
              <>
                <button
                  type="button"
                  onClick={calibrateNeutral}
                  className="min-h-[44px] px-3.5 py-2 text-xs sm:text-sm font-medium rounded-xl border border-slate-700 bg-slate-800/90 text-slate-200 hover:bg-slate-700/90 transition-colors whitespace-nowrap"
                >
                  {calibratedBanner ? 'Centered!' : 'Recenter'}
                </button>
                <button
                  type="button"
                  onClick={handleFlipCamera}
                  className="min-h-[44px] px-3.5 py-2 text-xs sm:text-sm font-medium rounded-xl border border-slate-700 bg-slate-800/90 text-slate-200 hover:bg-slate-700/90 transition-colors whitespace-nowrap"
                >
                  {facingMode === 'user' ? 'Front Cam' : 'Rear Cam'}
                </button>
              </>
            )}

            {controlMode !== 'vertical' && (
              <button
                type="button"
                onClick={() => setManualLane(0)}
                className="min-h-[44px] px-3 py-2 text-xs font-medium rounded-xl text-slate-300 hover:text-white hover:bg-slate-800 transition-colors whitespace-nowrap sm:hidden"
              >
                Center Lane
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-400 font-medium whitespace-nowrap">
              Sensitivity
            </span>
            <div className="flex items-center p-1 bg-slate-950/90 border border-slate-800 rounded-xl">
              {(['low', 'medium', 'high'] as SensitivityLevel[]).map((level) => (
                <button
                  key={level}
                  type="button"
                  onClick={() => setSensitivity(level)}
                  className={`min-h-[36px] px-2.5 py-1 text-xs font-medium rounded-lg capitalize transition-colors whitespace-nowrap ${
                    sensitivity === level
                      ? 'bg-slate-800 text-amber-300 border border-amber-400/30 shadow-sm'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  {level}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* BODY / HAND TRACKER SIDEBAR */}
      {showTracker && controlMode !== 'manual' && (
        <aside className="flex flex-col gap-3 w-full">
          <div className="bg-slate-900/90 border border-slate-800/90 rounded-2xl p-3 shadow-lg shadow-black/30 flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2 px-1">
              <span className="text-xs font-semibold text-slate-100 whitespace-nowrap">
                {controlMode === 'pinch' ? 'Hand Tracker' : 'Posture Tracker'}
              </span>
              <span className="text-xs font-medium text-slate-400 whitespace-nowrap">
                {cameraReady
                  ? `${laneLabel} · ${stanceLabel}`
                  : 'Camera Standby'}
              </span>
            </div>

            <div
              className={`relative w-full max-w-[380px] mx-auto lg:max-w-none bg-slate-950 rounded-xl overflow-hidden border border-slate-800 ${
                videoAspect < 0.9
                  ? 'aspect-[3/4]'
                  : videoAspect > 1.5
                    ? 'aspect-video'
                    : 'aspect-[4/3]'
              }`}
            >
              <video
                ref={videoRef}
                autoPlay
                muted
                playsInline
                className={`w-full h-full object-contain ${
                  facingMode === 'user' ? 'scale-x-[-1]' : ''
                }`}
              />
              <canvas
                ref={outputCanvasRef}
                className={`absolute inset-0 w-full h-full object-contain pointer-events-none ${
                  facingMode === 'user' ? 'scale-x-[-1]' : ''
                }`}
              />

              {!cameraReady && (
                <div className="absolute inset-0 flex flex-col items-center justify-center p-4 text-center bg-slate-950/95 text-slate-200">
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-10 h-10 mb-2 text-amber-400/80">
                    <path d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" />
                  </svg>
                  <p className="text-xs font-medium text-slate-100 mb-1">
                    {activeModeMeta.label}
                  </p>
                  <p className="text-[11px] text-slate-400 max-w-[240px]">
                    {activeModeMeta.hint}
                  </p>
                </div>
              )}

              {cameraReady && (
                <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-black/65 backdrop-blur-sm text-[11px] text-white font-medium pointer-events-none">
                  <span>
                    {trackingQuality === 'hand'
                      ? 'Hand locked'
                      : trackingQuality === 'full'
                        ? 'Full body locked'
                        : trackingQuality === 'upper'
                          ? 'Upper body locked'
                          : 'Step into view'}
                  </span>
                  <span
                    className={
                      liveStance === 'high'
                        ? 'text-emerald-400 font-semibold'
                        : liveStance === 'low'
                          ? 'text-sky-400 font-semibold'
                          : 'text-amber-300 font-semibold'
                    }
                  >
                    {stanceLabel}
                  </span>
                </div>
              )}
            </div>

            <p className="text-[11px] text-slate-400 leading-relaxed px-1">
              Tip: Stand upright and tap <strong className="text-slate-200">Recenter</strong> if your lane or standing height feels off. All video runs locally on your device.
            </p>
          </div>
        </aside>
      )}
    </div>
  );
};

export default ExerciseGame;
