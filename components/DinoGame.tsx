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

type ControlMode = 'body' | 'pinch' | 'head' | 'hand' | 'voice';
type TrackingQuality = 'none' | 'upper' | 'full' | 'hand' | 'mic';
type SensitivityLevel = 'low' | 'medium' | 'high';

interface VisionState {
  visionFileset: any;
  poseLandmarker: any;
  handLandmarker: any;
  lastVideoTime: number;
  poseResults: { landmarks?: Landmark[][] } | undefined;
  handResults: { landmarks?: Landmark[][] } | undefined;
  // Body vertical tracking
  prevY: number;
  prevTime: number;
  baselineY: number;
  smoothedScale: number;
  smoothedVelocity: number;
  // Head lift tracking
  prevHeadOffset: number;
  headBaselineOffset: number;
  smoothedHeadVelocity: number;
  // Hand flick tracking
  prevWristY: number;
  smoothedWristVelocity: number;
  // Hand pinch hysteresis
  wasPinching: boolean;
  // Common timing & threshold
  lastPredictionTime: number;
  lastJumpTriggerTime: number;
  isPoseDucking: boolean;
}

interface WorldMetrics {
  width: number;
  height: number;
  groundY: number;
}

interface GameEngineState {
  gameRunning: boolean;
  canRestart: boolean;
  score: number;
  highScore: number;
  gameSpeed: number;
  lastTime: number;
  obstaclePool: Obstacle[];
  groundPool: GroundDetail[];
  cloudPool: CloudDetail[];
  spawnTimer: number;
  groundSpawnTimer: number;
  cloudSpawnTimer: number;
  animationId: number;
  visionAnimationId: number;
  micAnimationId: number;
  dino: DinoEntity;
  hasStarted: boolean;
  cameraReady: boolean;
  crashed: boolean;
  world: WorldMetrics;
  manualDucking: boolean;
}

interface DinoEntity {
  x: number;
  y: number;
  width: number;
  height: number;
  standWidth: number;
  standHeight: number;
  duckWidth: number;
  duckHeight: number;
  dy: number;
  grounded: boolean;
  ducking: boolean;
  jumpTimer: number;
  legState: boolean;
  animTimer: number;
  jump: () => boolean;
  setDucking: (duck: boolean, groundY: number) => void;
  update: (dt: number, groundY: number, onStep?: () => void) => void;
  draw: (ctx: CanvasRenderingContext2D, crashed: boolean) => void;
  reset: (groundY: number) => void;
}

// --- CONSTANTS ---

const HIGH_SCORE_STORAGE_KEY = 'dino_jump_high_score_v1';

const CONTROL_MODES: Array<{
  id: ControlMode;
  label: string;
  hint: string;
}> = [
  {
    id: 'pinch',
    label: 'Thumb Pinch',
    hint: 'Close thumb & index finger together to jump · Make a fist to duck',
  },
  {
    id: 'head',
    label: 'Head Nod',
    hint: 'Quickly lift/nod your head up to jump · Tilt head down to duck',
  },
  {
    id: 'hand',
    label: 'Hand Flick',
    hint: 'Flick either hand upward from your desk or lap to jump',
  },
  {
    id: 'body',
    label: 'Body Jump',
    hint: 'Jump in real life to leap · Squat down to duck',
  },
  {
    id: 'voice',
    label: 'Clap / Voice',
    hint: 'Clap, snap, or say "Jump!" into your mic — no camera needed',
  },
];

const BODY_THRESHOLDS: Record<SensitivityLevel, number> = {
  low: 2.8,
  medium: 2.0,
  high: 1.4,
};

const PINCH_THRESHOLDS: Record<SensitivityLevel, number> = {
  low: 0.28,
  medium: 0.36,
  high: 0.45,
};

const HEAD_THRESHOLDS: Record<SensitivityLevel, number> = {
  low: 1.35,
  medium: 0.95,
  high: 0.65,
};

const WRIST_THRESHOLDS: Record<SensitivityLevel, number> = {
  low: 3.4,
  medium: 2.4,
  high: 1.6,
};

const MIC_THRESHOLDS: Record<SensitivityLevel, number> = {
  low: 0.24,
  medium: 0.14,
  high: 0.08,
};

const GAME_COLORS = {
  PRIMARY: '#3f3f46',
  PRIMARY_DARK: '#18181b',
  GROUND: '#71717a',
  CLOUD: '#d4d4d8',
  ACCENT: '#f59e0b',
  DANGER: '#ef4444',
  WHITE: '#ffffff',
};

const PHYSICS = {
  GRAVITY: 3800,
  JUMP_FORCE: 980,
  INITIAL_SPEED: 380,
  MAX_SPEED: 1120,
  SPEED_INCREMENT: 10,
  VISION_FPS: 30,
};

// --- AUDIO SYNTHESIS ---

const SoundSynth = {
  ctx: null as AudioContext | null,
  bufferCache: {} as Record<string, AudioBuffer>,

  init: () => {
    try {
      if (!SoundSynth.ctx) {
        const Win = window as ExtendedWindow;
        const AudioCtx = window.AudioContext || Win.webkitAudioContext;
        if (!AudioCtx) return;
        SoundSynth.ctx = new AudioCtx();
      }
      if (SoundSynth.ctx.state === 'suspended') {
        SoundSynth.ctx.resume();
      }
      if (!SoundSynth.bufferCache['step']) {
        SoundSynth.bufferCache['step'] = SoundSynth.createNoiseBuffer(0.035);
      }
      if (!SoundSynth.bufferCache['roar']) {
        SoundSynth.bufferCache['roar'] = SoundSynth.createNoiseBuffer(0.5);
      }
    } catch {
      // Ignore audio init errors in restricted environments
    }
  },

  createNoiseBuffer: (duration: number): AudioBuffer => {
    const ctx = SoundSynth.ctx!;
    const bufferSize = Math.max(1, Math.floor(ctx.sampleRate * duration));
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  },

  playJump: () => {
    const ctx = SoundSynth.ctx;
    if (!ctx) return;

    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.type = 'square';
    osc.frequency.setValueAtTime(180, t);
    osc.frequency.exponentialRampToValueAtTime(580, t + 0.09);

    gain.gain.setValueAtTime(0.08, t);
    gain.gain.exponentialRampToValueAtTime(0.005, t + 0.09);

    osc.start(t);
    osc.stop(t + 0.09);
  },

  playStep: () => {
    const ctx = SoundSynth.ctx;
    if (!ctx || !SoundSynth.bufferCache['step']) return;

    const t = ctx.currentTime;
    const noise = ctx.createBufferSource();
    noise.buffer = SoundSynth.bufferCache['step'];

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1000, t);
    filter.frequency.exponentialRampToValueAtTime(120, t + 0.035);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.18, t);
    gain.gain.exponentialRampToValueAtTime(0.005, t + 0.035);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    noise.start(t);
  },

  playRoar: () => {
    const ctx = SoundSynth.ctx;
    if (!ctx || !SoundSynth.bufferCache['roar']) return;

    const t = ctx.currentTime;
    const noise = ctx.createBufferSource();
    noise.buffer = SoundSynth.bufferCache['roar'];

    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = 'lowpass';
    noiseFilter.frequency.setValueAtTime(750, t);
    noiseFilter.frequency.linearRampToValueAtTime(100, t + 0.45);

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.08, t);
    noiseGain.gain.linearRampToValueAtTime(0, t + 0.45);

    noise.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseGain.connect(ctx.destination);

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(150, t);
    osc.frequency.linearRampToValueAtTime(55, t + 0.45);

    const oscGain = ctx.createGain();
    oscGain.gain.setValueAtTime(0.07, t);
    oscGain.gain.linearRampToValueAtTime(0, t + 0.45);

    osc.connect(oscGain);
    oscGain.connect(ctx.destination);

    noise.start(t);
    osc.start(t);
    noise.stop(t + 0.45);
    osc.stop(t + 0.45);
  },
};

// --- GAME ENTITIES ---

class CloudDetail {
  active = false;
  x = 0;
  y = 0;
  scale = 1;

  spawn(startX: number, maxSkyY: number) {
    this.x = startX;
    this.y = 26 + Math.random() * Math.max(40, maxSkyY - 80);
    this.scale = 0.8 + Math.random() * 0.5;
    this.active = true;
  }

  update(dt: number, speed: number) {
    if (!this.active) return;
    this.x -= speed * 0.18 * dt;
    if (this.x < -70) this.active = false;
  }

  draw(ctx: CanvasRenderingContext2D) {
    if (!this.active) return;
    const ix = Math.floor(this.x);
    const iy = Math.floor(this.y);
    const s = this.scale;

    ctx.fillStyle = GAME_COLORS.CLOUD;
    ctx.fillRect(ix, iy + Math.round(6 * s), Math.round(42 * s), Math.round(8 * s));
    ctx.fillRect(ix + Math.round(8 * s), iy + Math.round(2 * s), Math.round(26 * s), Math.round(10 * s));
    ctx.fillRect(ix + Math.round(14 * s), iy, Math.round(14 * s), Math.round(6 * s));
  }
}

class GroundDetail {
  active = false;
  x = 0;
  yOffset = 0;
  width = 0;
  height = 2;

  spawn(startX: number) {
    this.x = startX;
    this.yOffset = 4 + Math.random() * 28;
    this.width = Math.random() > 0.6 ? 8 : Math.random() > 0.3 ? 4 : 2;
    this.height = 2;
    this.active = true;
  }

  update(dt: number, speed: number) {
    if (!this.active) return;
    this.x -= speed * dt;
    if (this.x < -this.width) this.active = false;
  }

  draw(ctx: CanvasRenderingContext2D, groundY: number) {
    if (!this.active) return;
    ctx.fillStyle = GAME_COLORS.GROUND;
    ctx.fillRect(Math.floor(this.x), Math.floor(groundY + this.yOffset), this.width, this.height);
  }
}

class Obstacle {
  active = false;
  kind: 'cactus-sm' | 'cactus-lg' | 'ptero' = 'cactus-sm';
  x = 0;
  y = 0;
  width = 0;
  height = 0;
  groundOffset = 0;
  wingTimer = 0;
  wingUp = false;

  spawnCactus(startX: number, groundY: number, large: boolean) {
    this.kind = large ? 'cactus-lg' : 'cactus-sm';
    this.width = large ? 26 : 18;
    this.height = large ? 50 : 36;
    this.x = startX;
    this.groundOffset = this.height;
    this.y = groundY - this.height;
    this.active = true;
  }

  spawnPtero(startX: number, groundY: number, high: boolean) {
    this.kind = 'ptero';
    this.width = 42;
    this.height = 28;
    this.x = startX;
    this.groundOffset = high ? 62 : 34;
    this.y = groundY - this.groundOffset;
    this.wingTimer = 0;
    this.wingUp = false;
    this.active = true;
  }

  update(dt: number, speed: number, groundY: number) {
    if (!this.active) return;
    const speedFactor = this.kind === 'ptero' ? 1.12 : 1;
    this.x -= speed * speedFactor * dt;
    this.y = groundY - this.groundOffset;

    if (this.kind === 'ptero') {
      this.wingTimer += dt;
      if (this.wingTimer > 0.14) {
        this.wingUp = !this.wingUp;
        this.wingTimer = 0;
      }
    }

    if (this.x < -this.width - 10) this.active = false;
  }

  draw(ctx: CanvasRenderingContext2D) {
    if (!this.active) return;
    const ix = Math.floor(this.x);
    const iy = Math.floor(this.y);
    ctx.fillStyle = GAME_COLORS.PRIMARY;

    if (this.kind === 'ptero') {
      ctx.fillRect(ix, iy + 10, 10, 4);
      ctx.fillRect(ix + 6, iy + 6, 10, 6);
      ctx.fillRect(ix + 12, iy + 4, 6, 4);
      ctx.fillStyle = GAME_COLORS.WHITE;
      ctx.fillRect(ix + 9, iy + 8, 2, 2);
      ctx.fillStyle = GAME_COLORS.PRIMARY;
      ctx.fillRect(ix + 14, iy + 12, 18, 8);
      ctx.fillRect(ix + 32, iy + 14, 10, 4);
      if (this.wingUp) {
        ctx.fillRect(ix + 16, iy, 12, 12);
        ctx.fillRect(ix + 18, iy - 4, 6, 4);
      } else {
        ctx.fillRect(ix + 16, iy + 18, 12, 10);
        ctx.fillRect(ix + 18, iy + 26, 6, 4);
      }
      return;
    }

    const w = this.width;
    const h = this.height;
    const stemW = Math.max(6, Math.floor(w * 0.34));
    const stemX = ix + Math.floor((w - stemW) / 2);

    ctx.fillRect(stemX + 1, iy, stemW - 2, 3);
    ctx.fillRect(stemX, iy + 3, stemW, h - 3);

    const leftArmW = Math.max(4, Math.floor(w * 0.24));
    const leftArmTop = iy + Math.floor(h * 0.24);
    const leftArmJoin = iy + Math.floor(h * 0.52);
    ctx.fillRect(ix + 1, leftArmTop, leftArmW - 1, 2);
    ctx.fillRect(ix, leftArmTop + 2, leftArmW, leftArmJoin - leftArmTop);
    ctx.fillRect(ix + leftArmW, leftArmJoin - 4, stemX - (ix + leftArmW) + 1, 5);

    const rightArmW = Math.max(4, Math.floor(w * 0.24));
    const rightArmX = ix + w - rightArmW;
    const rightArmTop = iy + Math.floor(h * 0.16);
    const rightArmJoin = iy + Math.floor(h * 0.44);
    ctx.fillRect(rightArmX, rightArmTop, rightArmW - 1, 2);
    ctx.fillRect(rightArmX, rightArmTop + 2, rightArmW, rightArmJoin - rightArmTop);
    ctx.fillRect(stemX + stemW - 1, rightArmJoin - 4, rightArmX - (stemX + stemW) + 2, 5);
  }
}

const getFromPool = <T extends { active: boolean }>(pool: T[], factory: () => T): T => {
  const item = pool.find((p) => !p.active);
  if (item) return item;
  const newItem = factory();
  pool.push(newItem);
  return newItem;
};

const createDino = (groundY: number): DinoEntity => ({
  x: 44,
  y: groundY - 48,
  width: 44,
  height: 48,
  standWidth: 44,
  standHeight: 48,
  duckWidth: 56,
  duckHeight: 30,
  dy: 0,
  grounded: true,
  ducking: false,
  jumpTimer: 0,
  legState: false,
  animTimer: 0,

  reset(gY: number) {
    this.ducking = false;
    this.width = this.standWidth;
    this.height = this.standHeight;
    this.y = gY - this.height;
    this.dy = 0;
    this.grounded = true;
    this.jumpTimer = 0;
    this.legState = false;
    this.animTimer = 0;
  },

  setDucking(duck: boolean, gY: number) {
    if (duck === this.ducking) return;
    if (duck && this.grounded) {
      this.ducking = true;
      this.width = this.duckWidth;
      this.height = this.duckHeight;
      this.y = gY - this.height;
    } else if (!duck && this.ducking) {
      this.ducking = false;
      this.width = this.standWidth;
      this.height = this.standHeight;
      if (this.grounded) {
        this.y = gY - this.height;
      } else {
        this.y = Math.min(this.y, gY - this.height);
      }
    }
  },

  draw(ctx: CanvasRenderingContext2D, crashed: boolean) {
    const ix = Math.floor(this.x);
    const iy = Math.floor(this.y);
    ctx.fillStyle = GAME_COLORS.PRIMARY_DARK;

    if (this.ducking && !crashed) {
      ctx.fillRect(ix, iy + 6, 6, 4);
      ctx.fillRect(ix + 4, iy + 8, 10, 6);
      ctx.fillRect(ix + 12, iy + 6, 22, 14);
      ctx.fillRect(ix + 16, iy + 4, 16, 4);
      ctx.fillRect(ix + 32, iy + 18, 5, 3);
      ctx.fillRect(ix + 35, iy + 19, 2, 4);
      ctx.fillRect(ix + 34, iy + 2, 18, 11);
      ctx.fillRect(ix + 36, iy, 14, 3);
      ctx.fillRect(ix + 36, iy + 13, 14, 4);
      ctx.fillStyle = GAME_COLORS.WHITE;
      ctx.fillRect(ix + 42, iy + 4, 3, 3);
      ctx.fillStyle = GAME_COLORS.PRIMARY_DARK;
      if (this.legState) {
        ctx.fillRect(ix + 16, iy + 20, 5, 10);
        ctx.fillRect(ix + 16, iy + 28, 8, 2);
        ctx.fillRect(ix + 25, iy + 20, 5, 6);
        ctx.fillRect(ix + 25, iy + 24, 7, 2);
      } else {
        ctx.fillRect(ix + 16, iy + 20, 5, 6);
        ctx.fillRect(ix + 16, iy + 24, 7, 2);
        ctx.fillRect(ix + 25, iy + 20, 5, 10);
        ctx.fillRect(ix + 25, iy + 28, 8, 2);
      }
      return;
    }

    ctx.fillRect(ix + 22, iy, 18, 2);
    ctx.fillRect(ix + 20, iy + 2, 22, 11);
    ctx.fillRect(ix + 20, iy + 13, 10, 4);
    ctx.fillRect(ix + 30, iy + 14, 9, 3);

    ctx.fillStyle = GAME_COLORS.WHITE;
    if (crashed) {
      ctx.fillRect(ix + 25, iy + 4, 5, 5);
      ctx.fillStyle = GAME_COLORS.DANGER;
      ctx.fillRect(ix + 27, iy + 6, 2, 2);
    } else {
      ctx.fillRect(ix + 26, iy + 4, 3, 3);
    }
    ctx.fillStyle = GAME_COLORS.PRIMARY_DARK;

    ctx.fillRect(ix + 16, iy + 14, 12, 8);
    ctx.fillRect(ix + 10, iy + 20, 18, 16);
    ctx.fillRect(ix + 12, iy + 18, 14, 4);
    ctx.fillRect(ix + 14, iy + 34, 12, 3);

    ctx.fillRect(ix + 6, iy + 22, 6, 11);
    ctx.fillRect(ix + 3, iy + 20, 5, 9);
    ctx.fillRect(ix, iy + 16, 4, 8);

    ctx.fillRect(ix + 28, iy + 22, 6, 3);
    ctx.fillRect(ix + 32, iy + 24, 2, 4);

    if (!this.grounded) {
      ctx.fillRect(ix + 12, iy + 36, 6, 8);
      ctx.fillRect(ix + 12, iy + 43, 8, 2);
      ctx.fillRect(ix + 22, iy + 36, 6, 8);
      ctx.fillRect(ix + 22, iy + 43, 8, 2);
    } else if (this.legState) {
      ctx.fillRect(ix + 12, iy + 36, 6, 12);
      ctx.fillRect(ix + 12, iy + 46, 9, 2);
      ctx.fillRect(ix + 22, iy + 36, 6, 7);
      ctx.fillRect(ix + 22, iy + 41, 8, 2);
    } else {
      ctx.fillRect(ix + 12, iy + 36, 6, 7);
      ctx.fillRect(ix + 12, iy + 41, 8, 2);
      ctx.fillRect(ix + 22, iy + 36, 6, 12);
      ctx.fillRect(ix + 22, iy + 46, 9, 2);
    }
  },

  jump() {
    if (this.grounded && this.jumpTimer <= 0) {
      if (this.ducking) {
        this.ducking = false;
        this.width = this.standWidth;
        this.height = this.standHeight;
        this.y -= this.standHeight - this.duckHeight;
      }
      this.dy = -PHYSICS.JUMP_FORCE;
      this.grounded = false;
      this.jumpTimer = 0.08;
      return true;
    }
    return false;
  },

  update(dt: number, groundY: number, onStep?: () => void) {
    if (this.jumpTimer > 0) this.jumpTimer -= dt;

    this.animTimer += dt;
    if (this.animTimer > 0.095) {
      this.legState = !this.legState;
      this.animTimer = 0;
      if (this.grounded && onStep) onStep();
    }

    const extraGravity = this.ducking && !this.grounded ? 1.8 : 1;
    this.dy += PHYSICS.GRAVITY * extraGravity * dt;
    this.y += this.dy * dt;

    const floorY = groundY - this.height;
    if (this.y >= floorY) {
      this.y = floorY;
      this.dy = 0;
      this.grounded = true;
    } else {
      this.grounded = false;
    }
  },
});

// --- VISION SHAPING HELPERS ---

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

const drawBodyShape = (
  ctx: CanvasRenderingContext2D,
  landmarks: Landmark[],
  w: number,
  h: number,
  isJumpingFlash: boolean,
  isDucking: boolean,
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
  const leftFoot = landmarks[31];
  const rightFoot = landmarks[32];

  const hasShoulders = isLandmarkVisible(leftShoulder) && isLandmarkVisible(rightShoulder);
  if (!hasShoulders) return 'none';

  const hasHips = isLandmarkVisible(leftHip) && isLandmarkVisible(rightHip);
  const shoulderPx = Math.hypot(
    (leftShoulder.x - rightShoulder.x) * w,
    (leftShoulder.y - rightShoulder.y) * h
  );

  const limbThickness = Math.max(3, Math.min(10, shoulderPx * 0.1));
  const jointRadius = Math.max(3, Math.min(6, shoulderPx * 0.065));

  const primaryStroke = isJumpingFlash
    ? '#22c55e'
    : isDucking
      ? '#38bdf8'
      : '#f59e0b';
  const torsoFill = isJumpingFlash
    ? 'rgba(34, 197, 94, 0.28)'
    : isDucking
      ? 'rgba(56, 189, 248, 0.26)'
      : 'rgba(245, 158, 11, 0.20)';
  const limbColor = isJumpingFlash ? '#86efac' : isDucking ? '#bae6fd' : '#fde68a';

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

    const midShoulderX = ((leftShoulder.x + rightShoulder.x) / 2) * w;
    const midShoulderY = ((leftShoulder.y + rightShoulder.y) / 2) * h;
    const midHipX = ((leftHip.x + rightHip.x) / 2) * w;
    const midHipY = ((leftHip.y + rightHip.y) / 2) * h;
    ctx.beginPath();
    ctx.moveTo(midShoulderX, midShoulderY);
    ctx.lineTo(midHipX, midHipY);
    ctx.lineWidth = Math.max(1.5, limbThickness * 0.35);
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

    if (mode === 'head') {
      drawJoint(ctx, nose, w, h, jointRadius * 1.15, primaryStroke, '#ffffff');
    }
  }

  if (isLandmarkVisible(leftElbow)) {
    drawSegment(ctx, leftShoulder, leftElbow, w, h, limbThickness * 0.85, limbColor);
    if (isLandmarkVisible(leftWrist)) {
      drawSegment(ctx, leftElbow, leftWrist, w, h, limbThickness * 0.72, limbColor);
      drawJoint(
        ctx,
        leftWrist,
        w,
        h,
        mode === 'hand' ? jointRadius * 1.5 : jointRadius * 0.85,
        primaryStroke,
        '#ffffff'
      );
    }
    drawJoint(ctx, leftElbow, w, h, jointRadius * 0.85, limbColor, primaryStroke);
  }
  if (isLandmarkVisible(rightElbow)) {
    drawSegment(ctx, rightShoulder, rightElbow, w, h, limbThickness * 0.85, limbColor);
    if (isLandmarkVisible(rightWrist)) {
      drawSegment(ctx, rightElbow, rightWrist, w, h, limbThickness * 0.72, limbColor);
      drawJoint(
        ctx,
        rightWrist,
        w,
        h,
        mode === 'hand' ? jointRadius * 1.5 : jointRadius * 0.85,
        primaryStroke,
        '#ffffff'
      );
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
        if (isLandmarkVisible(leftFoot)) {
          drawSegment(ctx, leftAnkle, leftFoot, w, h, limbThickness * 0.7, primaryStroke);
        }
        drawJoint(ctx, leftAnkle, w, h, jointRadius * 0.85, primaryStroke, '#ffffff');
      }
      drawJoint(ctx, leftKnee, w, h, jointRadius * 0.9, limbColor, primaryStroke);
    }
    if (isLandmarkVisible(rightKnee)) {
      hasLegs = true;
      drawSegment(ctx, rightHip, rightKnee, w, h, limbThickness, limbColor);
      if (isLandmarkVisible(rightAnkle)) {
        drawSegment(ctx, rightKnee, rightAnkle, w, h, limbThickness * 0.82, limbColor);
        if (isLandmarkVisible(rightFoot)) {
          drawSegment(ctx, rightAnkle, rightFoot, w, h, limbThickness * 0.7, primaryStroke);
        }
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

const drawHandShape = (
  ctx: CanvasRenderingContext2D,
  lm: Landmark[],
  w: number,
  h: number,
  isPinching: boolean,
  isFist: boolean
) => {
  const palmPx = Math.hypot((lm[0].x - lm[9].x) * w, (lm[0].y - lm[9].y) * h);
  const boneW = Math.max(2.5, Math.min(8, palmPx * 0.08));
  const nodeR = Math.max(3, Math.min(6, palmPx * 0.055));

  const primary = isPinching ? '#22c55e' : isFist ? '#38bdf8' : '#f59e0b';
  const fill = isPinching
    ? 'rgba(34, 197, 94, 0.26)'
    : isFist
      ? 'rgba(56, 189, 248, 0.24)'
      : 'rgba(245, 158, 11, 0.18)';
  const boneColor = isPinching ? '#86efac' : isFist ? '#bae6fd' : '#fde68a';

  // Sculpted palm polygon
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

  // Finger bone chains
  HAND_CHAINS.forEach((chain) => {
    for (let i = 0; i < chain.length - 1; i++) {
      drawSegment(ctx, lm[chain[i]], lm[chain[i + 1]], w, h, boneW * 0.85, boneColor);
    }
  });

  // Joints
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

  // Highlight pinch bridge between Thumb Tip (4) & Index Tip (8)
  const thumb = lm[4];
  const index = lm[8];
  ctx.beginPath();
  ctx.setLineDash([4, 4]);
  ctx.moveTo(thumb.x * w, thumb.y * h);
  ctx.lineTo(index.x * w, index.y * h);
  ctx.lineWidth = 2;
  ctx.strokeStyle = isPinching ? '#22c55e' : '#ffffff';
  ctx.stroke();
  ctx.setLineDash([]);

  const midX = ((thumb.x + index.x) / 2) * w;
  const midY = ((thumb.y + index.y) / 2) * h;
  ctx.beginPath();
  ctx.arc(midX, midY, Math.max(8, palmPx * 0.14), 0, Math.PI * 2);
  ctx.lineWidth = 2;
  ctx.strokeStyle = isPinching ? '#22c55e' : 'rgba(255,255,255,0.6)';
  ctx.stroke();
};

// --- COMPONENT ---

const DinoGame: React.FC = () => {
  const stageWrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const outputCanvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micAnalyserRef = useRef<{
    ctx: AudioContext;
    analyser: AnalyserNode;
    data: Uint8Array<ArrayBuffer>;
    noiseFloor: number;
  } | null>(null);

  const [isLoading, setIsLoading] = useState(true);
  const [handModelLoading, setHandModelLoading] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);
  const [sensorError, setSensorError] = useState<string | null>(null);
  const [showVision, setShowVision] = useState(true);
  const [controlMode, setControlMode] = useState<ControlMode>('pinch');
  const [gameRunning, setGameRunning] = useState(false);
  const [canRestart, setCanRestart] = useState(false);
  const [hasStarted, setHasStarted] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [micReady, setMicReady] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [sensitivity, setSensitivity] = useState<SensitivityLevel>('medium');
  const [trackingQuality, setTrackingQuality] = useState<TrackingQuality>('none');
  const [jumpActive, setJumpActive] = useState(false);
  const [duckActive, setDuckActive] = useState(false);
  const [videoAspect, setVideoAspect] = useState<number>(4 / 3);
  const [lastScore, setLastScore] = useState(0);
  const [highScore, setHighScore] = useState<number>(() => {
    try {
      const saved = localStorage.getItem(HIGH_SCORE_STORAGE_KEY);
      return saved ? parseInt(saved, 10) || 0 : 0;
    } catch {
      return 0;
    }
  });

  const mutedRef = useRef(false);
  const controlModeRef = useRef<ControlMode>('pinch');
  const sensitivityRef = useRef<SensitivityLevel>('medium');
  const jumpFlashTimeoutRef = useRef<number | null>(null);

  const engineRef = useRef<GameEngineState>({
    gameRunning: false,
    canRestart: false,
    score: 0,
    highScore: highScore,
    gameSpeed: PHYSICS.INITIAL_SPEED,
    lastTime: 0,
    obstaclePool: Array.from({ length: 10 }, () => new Obstacle()),
    groundPool: Array.from({ length: 50 }, () => new GroundDetail()),
    cloudPool: Array.from({ length: 6 }, () => new CloudDetail()),
    spawnTimer: 0,
    groundSpawnTimer: 0,
    cloudSpawnTimer: 0,
    animationId: 0,
    visionAnimationId: 0,
    micAnimationId: 0,
    dino: createDino(246),
    hasStarted: false,
    cameraReady: false,
    crashed: false,
    world: { width: 800, height: 300, groundY: 246 },
    manualDucking: false,
  });

  const visionRef = useRef<VisionState>({
    visionFileset: null,
    poseLandmarker: null,
    handLandmarker: null,
    lastVideoTime: -1,
    poseResults: undefined,
    handResults: undefined,
    prevY: 0,
    prevTime: 0,
    baselineY: 0,
    smoothedScale: 0.25,
    smoothedVelocity: 0,
    prevHeadOffset: 0,
    headBaselineOffset: 0,
    smoothedHeadVelocity: 0,
    prevWristY: 0,
    smoothedWristVelocity: 0,
    wasPinching: false,
    lastPredictionTime: 0,
    lastJumpTriggerTime: 0,
    isPoseDucking: false,
  });

  useEffect(() => {
    mutedRef.current = isMuted;
  }, [isMuted]);

  useEffect(() => {
    controlModeRef.current = controlMode;
    visionRef.current.isPoseDucking = false;
    visionRef.current.wasPinching = false;
    visionRef.current.prevTime = 0;
    visionRef.current.baselineY = 0;
    visionRef.current.headBaselineOffset = 0;
    setDuckActive(engineRef.current.manualDucking);
  }, [controlMode]);

  useEffect(() => {
    sensitivityRef.current = sensitivity;
  }, [sensitivity]);

  // --- RESPONSIVE CANVAS SIZING & IDLE RENDER ---

  const renderFrame = useCallback((ctx: CanvasRenderingContext2D, engine: GameEngineState) => {
    const { width, height, groundY } = engine.world;

    ctx.fillStyle = GAME_COLORS.WHITE;
    ctx.fillRect(0, 0, width, height);

    for (let i = 0; i < engine.cloudPool.length; i++) {
      if (engine.cloudPool[i].active) {
        engine.cloudPool[i].draw(ctx);
      }
    }

    ctx.strokeStyle = GAME_COLORS.GROUND;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, groundY);
    ctx.lineTo(width, groundY);
    ctx.stroke();

    for (let i = 0; i < engine.groundPool.length; i++) {
      if (engine.groundPool[i].active) {
        engine.groundPool[i].draw(ctx, groundY);
      }
    }

    for (let i = 0; i < engine.obstaclePool.length; i++) {
      if (engine.obstaclePool[i].active) {
        engine.obstaclePool[i].draw(ctx);
      }
    }

    engine.dino.draw(ctx, engine.crashed);

    const currentPoints = Math.floor(engine.score / 10);
    const displayHi = Math.max(engine.highScore, currentPoints);
    const currentDisplay = String(currentPoints).padStart(5, '0');
    const hiDisplay = String(displayHi).padStart(5, '0');
    const fontSize = width < 600 ? 11 : 13;
    ctx.font = `${fontSize}px "Press Start 2P", monospace`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#a1a1aa';
    ctx.fillText(`HI ${hiDisplay}`, width - (width < 600 ? 86 : 108), 16);
    ctx.fillStyle = GAME_COLORS.PRIMARY_DARK;
    ctx.fillText(currentDisplay, width - 16, 16);
  }, []);

  const syncCanvasDimensions = useCallback(() => {
    const wrapper = stageWrapperRef.current;
    const canvas = canvasRef.current;
    if (!wrapper || !canvas) return;

    const rect = wrapper.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const isNarrow = rect.width < 600;
    const logicalWidth = isNarrow ? 520 : 800;
    const logicalHeight = isNarrow ? 340 : 300;
    const groundY = logicalHeight - 54;

    const engine = engineRef.current;
    const prevGroundY = engine.world.groundY;
    engine.world = { width: logicalWidth, height: logicalHeight, groundY };
    engine.dino.x = isNarrow ? 32 : 48;

    if (engine.dino.grounded) {
      engine.dino.y = groundY - engine.dino.height;
    } else {
      engine.dino.y += groundY - prevGroundY;
    }

    const backingW = Math.round(rect.width * dpr);
    const backingH = Math.round(rect.height * dpr);
    if (canvas.width !== backingW || canvas.height !== backingH) {
      canvas.width = backingW;
      canvas.height = backingH;
    }

    const ctx = canvas.getContext('2d', { alpha: false });
    if (ctx) {
      ctx.setTransform(backingW / logicalWidth, 0, 0, backingH / logicalHeight, 0, 0);
      if (!engine.gameRunning) {
        renderFrame(ctx, engine);
      }
    }
  }, [renderFrame]);

  useEffect(() => {
    const engine = engineRef.current;
    for (let x = 0; x < 800; x += 38 + Math.random() * 60) {
      const detail = getFromPool(engine.groundPool, () => new GroundDetail());
      detail.spawn(x);
    }
    for (let i = 0; i < 2; i++) {
      const cloud = getFromPool(engine.cloudPool, () => new CloudDetail());
      cloud.spawn(180 + i * 320, 190);
    }

    syncCanvasDimensions();
    const observer = new ResizeObserver(() => syncCanvasDimensions());
    if (stageWrapperRef.current) {
      observer.observe(stageWrapperRef.current);
    }
    return () => observer.disconnect();
  }, [syncCanvasDimensions]);

  // --- GAME LOOP ---

  const spawnObstacle = (dt: number) => {
    const engine = engineRef.current;
    engine.spawnTimer -= dt;
    if (engine.spawnTimer > 0) return;

    const { width, groundY } = engine.world;
    const scoreSteps = Math.floor(engine.score / 10);

    if (scoreSteps >= 150 && Math.random() < 0.24) {
      const ptero = getFromPool(engine.obstaclePool, () => new Obstacle());
      ptero.spawnPtero(width + 10, groundY, Math.random() > 0.45);
      engine.spawnTimer = 1.05 + Math.random() * 0.9;
    } else {
      const r = Math.random();
      const count = r > 0.82 ? 3 : r > 0.5 ? 2 : 1;
      let nextX = width + 10;

      for (let i = 0; i < count; i++) {
        const cactus = getFromPool(engine.obstaclePool, () => new Obstacle());
        cactus.spawnCactus(nextX, groundY, Math.random() > 0.45);
        nextX += cactus.width + (4 + Math.random() * 8);
      }

      const speedFactor = Math.max(0.65, PHYSICS.INITIAL_SPEED / engine.gameSpeed);
      engine.spawnTimer = (0.95 + count * 0.28 + Math.random() * 0.85) * speedFactor;
    }

    if (engine.gameSpeed < PHYSICS.MAX_SPEED) {
      engine.gameSpeed = Math.min(PHYSICS.MAX_SPEED, engine.gameSpeed + PHYSICS.SPEED_INCREMENT);
    }
  };

  const spawnDetails = (dt: number) => {
    const engine = engineRef.current;
    engine.groundSpawnTimer -= dt;
    if (engine.groundSpawnTimer <= 0) {
      const detail = getFromPool(engine.groundPool, () => new GroundDetail());
      detail.spawn(engine.world.width + 5);
      engine.groundSpawnTimer = 0.06 + Math.random() * 0.18;
    }

    engine.cloudSpawnTimer -= dt;
    if (engine.cloudSpawnTimer <= 0) {
      const cloud = getFromPool(engine.cloudPool, () => new CloudDetail());
      cloud.spawn(engine.world.width + 20, engine.world.groundY);
      engine.cloudSpawnTimer = 2.6 + Math.random() * 2.5;
    }
  };

  const triggerGameOver = () => {
    const engine = engineRef.current;
    engine.gameRunning = false;
    engine.canRestart = false;
    engine.crashed = true;

    const finalScore = Math.floor(engine.score / 10);
    setLastScore(finalScore);

    if (finalScore > engine.highScore) {
      engine.highScore = finalScore;
      setHighScore(finalScore);
      try {
        localStorage.setItem(HIGH_SCORE_STORAGE_KEY, String(finalScore));
      } catch {
        // Ignore storage errors
      }
    }

    setGameRunning(false);
    setCanRestart(false);

    if (!mutedRef.current) {
      SoundSynth.playRoar();
    }

    window.setTimeout(() => {
      engine.canRestart = true;
      setCanRestart(true);
    }, 650);
  };

  const runGameLoop = useCallback(
    (timestamp: number) => {
      const engine = engineRef.current;
      if (!engine.gameRunning) return;

      if (!engine.lastTime) engine.lastTime = timestamp;
      const dt = Math.min((timestamp - engine.lastTime) / 1000, 0.08);
      engine.lastTime = timestamp;

      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) return;

      const { width, height, groundY } = engine.world;
      ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);

      spawnDetails(dt);
      for (let i = 0; i < engine.cloudPool.length; i++) {
        if (engine.cloudPool[i].active) engine.cloudPool[i].update(dt, engine.gameSpeed);
      }
      for (let i = 0; i < engine.groundPool.length; i++) {
        if (engine.groundPool[i].active) engine.groundPool[i].update(dt, engine.gameSpeed);
      }

      const shouldDuck = engine.manualDucking || visionRef.current.isPoseDucking;
      engine.dino.setDucking(shouldDuck, groundY);

      engine.dino.update(dt, groundY, () => {
        if (!mutedRef.current) SoundSynth.playStep();
      });

      spawnObstacle(dt);
      const dino = engine.dino;
      const padX = 9;
      const padY = 7;

      for (let i = 0; i < engine.obstaclePool.length; i++) {
        const obs = engine.obstaclePool[i];
        if (!obs.active) continue;
        obs.update(dt, engine.gameSpeed, groundY);

        if (
          dino.x + padX < obs.x + obs.width - 4 &&
          dino.x + dino.width - padX > obs.x + 4 &&
          dino.y + padY < obs.y + obs.height - 4 &&
          dino.y + dino.height - 4 > obs.y + padY
        ) {
          triggerGameOver();
          break;
        }
      }

      if (engine.gameRunning) {
        engine.score += 65 * dt;
      }

      renderFrame(ctx, engine);

      if (engine.gameRunning) {
        engine.animationId = requestAnimationFrame(runGameLoop);
      }
    },
    [renderFrame]
  );

  const resetGame = useCallback(() => {
    const engine = engineRef.current;
    cancelAnimationFrame(engine.animationId);

    engine.obstaclePool.forEach((p) => (p.active = false));
    engine.groundPool.forEach((p) => (p.active = false));

    for (let x = 0; x < engine.world.width; x += 36 + Math.random() * 54) {
      const detail = getFromPool(engine.groundPool, () => new GroundDetail());
      detail.spawn(x);
    }

    engine.score = 0;
    engine.canRestart = false;
    engine.crashed = false;
    engine.gameSpeed = PHYSICS.INITIAL_SPEED;
    engine.spawnTimer = 0.6;
    engine.groundSpawnTimer = 0;
    engine.dino.reset(engine.world.groundY);
    engine.lastTime = 0;
    engine.gameRunning = true;

    setGameRunning(true);
    setCanRestart(false);

    engine.animationId = requestAnimationFrame(runGameLoop);
  }, [runGameLoop]);

  const manualStart = useCallback(() => {
    SoundSynth.init();
    setHasStarted(true);
    engineRef.current.hasStarted = true;
    resetGame();
  }, [resetGame]);

  const handleJumpSignal = useCallback(() => {
    const now = performance.now();
    if (now - visionRef.current.lastJumpTriggerTime < 170) return;
    visionRef.current.lastJumpTriggerTime = now;

    setJumpActive(true);
    if (jumpFlashTimeoutRef.current) {
      window.clearTimeout(jumpFlashTimeoutRef.current);
    }
    jumpFlashTimeoutRef.current = window.setTimeout(() => setJumpActive(false), 200);

    const engine = engineRef.current;
    if (engine.gameRunning) {
      const jumped = engine.dino.jump();
      if (jumped && !mutedRef.current) {
        SoundSynth.playJump();
      }
    } else if (!engine.gameRunning && engine.canRestart) {
      resetGame();
    } else if (!engine.hasStarted) {
      manualStart();
    }
  }, [manualStart, resetGame]);

  const setManualDuck = useCallback((duck: boolean) => {
    engineRef.current.manualDucking = duck;
    setDuckActive(duck || visionRef.current.isPoseDucking);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'KeyW') {
        e.preventDefault();
        SoundSynth.init();
        handleJumpSignal();
      } else if (e.code === 'ArrowDown' || e.code === 'KeyS') {
        e.preventDefault();
        setManualDuck(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'ArrowDown' || e.code === 'KeyS') {
        setManualDuck(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [handleJumpSignal, setManualDuck]);

  // --- HAND LANDMARKER LAZY LOADER ---

  const ensureHandLandmarker = useCallback(async () => {
    if (visionRef.current.handLandmarker || !visionRef.current.visionFileset) return;
    setHandModelLoading(true);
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
            minHandDetectionConfidence: 0.5,
            minHandPresenceConfidence: 0.5,
            minTrackingConfidence: 0.5,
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
            minHandDetectionConfidence: 0.5,
            minHandPresenceConfidence: 0.5,
            minTrackingConfidence: 0.5,
          }
        );
      }
    } catch (err) {
      console.error(err);
      setSensorError('Hand tracking AI failed to load. Try Head Nod, Hand Flick, or Touch.');
    } finally {
      setHandModelLoading(false);
    }
  }, []);

  // --- VISION & MULTI-MODE DETECTION LOOP ---

  const predictWebcam = useCallback(() => {
    const video = videoRef.current;
    const outCanvas = outputCanvasRef.current;
    const engine = engineRef.current;
    const mode = controlModeRef.current;

    if (mode === 'voice') {
      return;
    }

    const activeModel =
      mode === 'pinch' ? visionRef.current.handLandmarker : visionRef.current.poseLandmarker;

    if (!video || !outCanvas || !activeModel) {
      engine.visionAnimationId = requestAnimationFrame(predictWebcam);
      return;
    }

    const now = performance.now();
    if (now - visionRef.current.lastPredictionTime < 1000 / PHYSICS.VISION_FPS) {
      engine.visionAnimationId = requestAnimationFrame(predictWebcam);
      return;
    }
    visionRef.current.lastPredictionTime = now;

    const state = visionRef.current;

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
    const sens = sensitivityRef.current;

    // --- MODE A: THUMB PINCH & FIST (HandLandmarker) ---
    if (mode === 'pinch') {
      const hand = state.handResults?.landmarks?.[0];
      if (hand && hand.length >= 21) {
        const palmSize = Math.max(
          0.04,
          Math.hypot(hand[0].x - hand[9].x, hand[0].y - hand[9].y)
        );
        const thumbToIndex = Math.hypot(hand[4].x - hand[8].x, hand[4].y - hand[8].y) / palmSize;
        const thumbToMid = Math.hypot(hand[4].x - hand[12].x, hand[4].y - hand[12].y) / palmSize;
        const pinchRatio = Math.min(thumbToIndex, thumbToMid * 1.08);

        // Detect closed fist (middle, ring, pinky curled toward wrist)
        const isCurled = (tipIdx: number, mcpIdx: number) => {
          const tipDist = Math.hypot(hand[tipIdx].x - hand[0].x, hand[tipIdx].y - hand[0].y);
          const mcpDist = Math.hypot(hand[mcpIdx].x - hand[0].x, hand[mcpIdx].y - hand[0].y);
          return tipDist < mcpDist * 1.15;
        };
        const curledCount =
          (isCurled(12, 9) ? 1 : 0) + (isCurled(16, 13) ? 1 : 0) + (isCurled(20, 17) ? 1 : 0);
        const isFist = curledCount >= 3 && isCurled(8, 5);

        const closeThresh = PINCH_THRESHOLDS[sens];
        const releaseThresh = closeThresh + 0.14;

        if (didUpdate) {
          if (isFist) {
            state.wasPinching = false;
            if (!state.isPoseDucking) {
              state.isPoseDucking = true;
              setDuckActive(true);
            }
          } else {
            if (state.isPoseDucking) {
              state.isPoseDucking = false;
              setDuckActive(engine.manualDucking);
            }
            if (!state.wasPinching && pinchRatio < closeThresh) {
              state.wasPinching = true;
              handleJumpSignal();
            } else if (state.wasPinching && pinchRatio > releaseThresh) {
              state.wasPinching = false;
            }
          }
        }

        drawHandShape(outCtx, hand, outCanvas.width, outCanvas.height, state.wasPinching, isFist);
        setTrackingQuality('hand');
      } else {
        setTrackingQuality('none');
        state.wasPinching = false;
        if (state.isPoseDucking) {
          state.isPoseDucking = false;
          setDuckActive(engine.manualDucking);
        }
      }

      engine.visionAnimationId = requestAnimationFrame(predictWebcam);
      return;
    }

    // --- MODES B / C / D: BODY JUMP, HEAD NOD, HAND FLICK (PoseLandmarker) ---
    const landmarks = state.poseResults?.landmarks?.[0];
    if (landmarks && landmarks.length > 24) {
      const nose = landmarks[0];
      const leftShoulder = landmarks[11];
      const rightShoulder = landmarks[12];
      const leftWrist = landmarks[15];
      const rightWrist = landmarks[16];
      const leftHip = landmarks[23];
      const rightHip = landmarks[24];

      const hasShoulders = isLandmarkVisible(leftShoulder) && isLandmarkVisible(rightShoulder);
      const hasHips = isLandmarkVisible(leftHip) && isLandmarkVisible(rightHip);

      if (hasShoulders && didUpdate) {
        const midShoulderY = (leftShoulder.y + rightShoulder.y) / 2;
        const shoulderDist = Math.max(
          0.04,
          Math.hypot(leftShoulder.x - rightShoulder.x, leftShoulder.y - rightShoulder.y)
        );
        const currentTime = video.currentTime;
        const dt = state.prevTime > 0 && currentTime > state.prevTime
          ? Math.min(currentTime - state.prevTime, 0.2)
          : 0;

        if (mode === 'body') {
          let rawScale = shoulderDist * 1.65;
          let trackedY = midShoulderY;

          if (hasHips) {
            const midHipY = (leftHip.y + rightHip.y) / 2;
            const torsoLen = Math.abs(midHipY - midShoulderY);
            if (torsoLen > 0.06) rawScale = torsoLen;
            trackedY = midShoulderY * 0.65 + midHipY * 0.35;
          }

          state.smoothedScale = state.smoothedScale * 0.8 + Math.max(0.05, rawScale) * 0.2;
          let currentVelocity = 0;
          if (dt > 0.005) {
            currentVelocity = (state.prevY - trackedY) / state.smoothedScale / dt;
          }

          state.smoothedVelocity = state.smoothedVelocity * 0.45 + currentVelocity * 0.55;
          if (state.baselineY === 0) {
            state.baselineY = trackedY;
          } else if (Math.abs(state.smoothedVelocity) < 0.7 && !state.isPoseDucking) {
            state.baselineY = state.baselineY * 0.96 + trackedY * 0.04;
          }
          state.prevY = trackedY;

          if (state.smoothedVelocity > BODY_THRESHOLDS[sens]) {
            state.isPoseDucking = false;
            setDuckActive(engine.manualDucking);
            handleJumpSignal();
          } else {
            const isSquatting = trackedY - state.baselineY > state.smoothedScale * 0.24;
            if (isSquatting !== state.isPoseDucking) {
              state.isPoseDucking = isSquatting;
              setDuckActive(isSquatting || engine.manualDucking);
            }
          }
        } else if (mode === 'head' && isLandmarkVisible(nose)) {
          // Head lift relative to shoulders (positive = head higher above shoulders)
          const headOffset = (midShoulderY - nose.y) / shoulderDist;
          let headVel = 0;
          if (dt > 0.005 && state.prevHeadOffset !== 0) {
            headVel = (headOffset - state.prevHeadOffset) / dt;
          }
          state.smoothedHeadVelocity = state.smoothedHeadVelocity * 0.4 + headVel * 0.6;

          if (state.headBaselineOffset === 0) {
            state.headBaselineOffset = headOffset;
          } else if (Math.abs(state.smoothedHeadVelocity) < 0.4 && !state.isPoseDucking) {
            state.headBaselineOffset = state.headBaselineOffset * 0.96 + headOffset * 0.04;
          }
          state.prevHeadOffset = headOffset;

          if (state.smoothedHeadVelocity > HEAD_THRESHOLDS[sens]) {
            state.isPoseDucking = false;
            setDuckActive(engine.manualDucking);
            handleJumpSignal();
          } else {
            const isBowing = state.headBaselineOffset - headOffset > 0.22;
            if (isBowing !== state.isPoseDucking) {
              state.isPoseDucking = isBowing;
              setDuckActive(isBowing || engine.manualDucking);
            }
          }
        } else if (mode === 'hand') {
          const leftVis = isLandmarkVisible(leftWrist, 0.35);
          const rightVis = isLandmarkVisible(rightWrist, 0.35);

          if (leftVis || rightVis) {
            const activeWristY =
              leftVis && rightVis
                ? Math.min(leftWrist.y, rightWrist.y)
                : leftVis
                  ? leftWrist.y
                  : rightWrist.y;

            let wristVel = 0;
            if (dt > 0.005 && state.prevWristY > 0) {
              wristVel = (state.prevWristY - activeWristY) / shoulderDist / dt;
            }
            state.smoothedWristVelocity = state.smoothedWristVelocity * 0.4 + wristVel * 0.6;
            state.prevWristY = activeWristY;

            if (state.smoothedWristVelocity > WRIST_THRESHOLDS[sens]) {
              handleJumpSignal();
            }
          }
        }

        state.prevTime = currentTime;
      }

      const quality = drawBodyShape(
        outCtx,
        landmarks,
        outCanvas.width,
        outCanvas.height,
        jumpActive,
        state.isPoseDucking,
        mode
      );
      setTrackingQuality(quality);
    } else {
      setTrackingQuality('none');
      if (state.isPoseDucking) {
        state.isPoseDucking = false;
        setDuckActive(engine.manualDucking);
      }
    }

    engine.visionAnimationId = requestAnimationFrame(predictWebcam);
  }, [handleJumpSignal, jumpActive]);

  // --- CAMERA & MICROPHONE MANAGEMENT ---

  const stopCameraStream = () => {
    cancelAnimationFrame(engineRef.current.visionAnimationId);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraReady(false);
    engineRef.current.cameraReady = false;
  };

  const stopMicStream = () => {
    cancelAnimationFrame(engineRef.current.micAnimationId);
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
    if (micAnalyserRef.current) {
      micAnalyserRef.current.ctx.close().catch(() => {});
      micAnalyserRef.current = null;
    }
    setMicReady(false);
    setMicLevel(0);
  };

  const runMicLoop = useCallback(() => {
    const mic = micAnalyserRef.current;
    if (!mic || controlModeRef.current !== 'voice') return;

    mic.analyser.getByteTimeDomainData(mic.data);
    let sumSq = 0;
    for (let i = 0; i < mic.data.length; i++) {
      const normalized = (mic.data[i] - 128) / 128;
      sumSq += normalized * normalized;
    }
    const rms = Math.sqrt(sumSq / mic.data.length);
    mic.noiseFloor = mic.noiseFloor * 0.96 + Math.min(rms, 0.08) * 0.04;
    const delta = Math.max(0, rms - mic.noiseFloor);
    const thresh = MIC_THRESHOLDS[sensitivityRef.current];

    setMicLevel(Math.min(1, delta / (thresh * 1.4)));
    setTrackingQuality('mic');

    if (delta > thresh) {
      handleJumpSignal();
    }

    engineRef.current.micAnimationId = requestAnimationFrame(runMicLoop);
  }, [handleJumpSignal]);

  const enableMic = useCallback(async () => {
    SoundSynth.init();
    setSensorError(null);
    stopCameraStream();
    stopMicStream();

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
      micStreamRef.current = stream;

      const Win = window as ExtendedWindow;
      const AudioCtx = window.AudioContext || Win.webkitAudioContext;
      const ctx = new AudioCtx();
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);

      micAnalyserRef.current = {
        ctx,
        analyser,
        data: new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount)),
        noiseFloor: 0.02,
      };

      setMicReady(true);
      setTrackingQuality('mic');
      engineRef.current.micAnimationId = requestAnimationFrame(runMicLoop);
    } catch (err) {
      console.error(err);
      setSensorError('Microphone access was blocked or unavailable. You can still use touch or keyboard.');
    }
  }, [runMicLoop]);

  const enableCam = useCallback(
    async (targetFacing: 'user' | 'environment' = facingMode) => {
      SoundSynth.init();
      setSensorError(null);
      stopMicStream();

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
            visionRef.current.prevTime = 0;
            visionRef.current.baselineY = 0;
            setCameraReady(true);
            engineRef.current.cameraReady = true;
            engineRef.current.visionAnimationId = requestAnimationFrame(predictWebcam);
          };
        }
      } catch (err) {
        console.error(err);
        setSensorError('Camera access is blocked or unavailable. Try Clap/Voice mode or Touch/Keyboard.');
      }
    },
    [ensureHandLandmarker, facingMode, predictWebcam]
  );

  const handleModeChange = async (nextMode: ControlMode) => {
    setSensorError(null);
    setControlMode(nextMode);

    if (nextMode === 'voice') {
      stopCameraStream();
      setTrackingQuality('none');
      return;
    }

    stopMicStream();
    if (nextMode === 'pinch') {
      await ensureHandLandmarker();
    }
  };

  const handleFlipCamera = () => {
    const nextFacing = facingMode === 'user' ? 'environment' : 'user';
    setFacingMode(nextFacing);
    if (cameraReady) {
      enableCam(nextFacing);
    }
  };

  // --- INITIALIZE MEDIAPIPE ---

  useEffect(() => {
    let active = true;
    const initMediaPipe = async () => {
      try {
        // @ts-ignore
        const { PoseLandmarker, HandLandmarker, FilesetResolver } = await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.8/+esm');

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

        // Preload HandLandmarker for default Thumb Pinch mode
        try {
          visionRef.current.handLandmarker = await HandLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath:
                'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
              delegate: 'GPU',
            },
            runningMode: 'VIDEO',
            numHands: 1,
            minHandDetectionConfidence: 0.5,
            minHandPresenceConfidence: 0.5,
            minTrackingConfidence: 0.5,
          });
        } catch {
          try {
            visionRef.current.handLandmarker = await HandLandmarker.createFromOptions(vision, {
              baseOptions: {
                modelAssetPath:
                  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
                delegate: 'CPU',
              },
              runningMode: 'VIDEO',
              numHands: 1,
              minHandDetectionConfidence: 0.5,
              minHandPresenceConfidence: 0.5,
              minTrackingConfidence: 0.5,
            });
          } catch {
            // HandLandmarker can retry lazily if user selects pinch
          }
        }

        if (active) {
          setIsLoading(false);
        }
      } catch (err) {
        console.error(err);
        if (active) {
          setIsLoading(false);
          setModelError('AI tracking failed to load. You can still play with Clap/Voice, Touch, or Keyboard.');
        }
      }
    };

    initMediaPipe();

    return () => {
      active = false;
      cancelAnimationFrame(engineRef.current.animationId);
      cancelAnimationFrame(engineRef.current.visionAnimationId);
      cancelAnimationFrame(engineRef.current.micAnimationId);
      stopCameraStream();
      stopMicStream();
    };
  }, []);

  useEffect(() => {
    if (cameraReady && controlMode !== 'voice') {
      cancelAnimationFrame(engineRef.current.visionAnimationId);
      engineRef.current.visionAnimationId = requestAnimationFrame(predictWebcam);
    }
  }, [cameraReady, controlMode, predictWebcam]);

  useEffect(() => {
    if (micReady && controlMode === 'voice') {
      cancelAnimationFrame(engineRef.current.micAnimationId);
      engineRef.current.micAnimationId = requestAnimationFrame(runMicLoop);
    }
  }, [micReady, controlMode, runMicLoop]);

  const activeModeMeta = CONTROL_MODES.find((m) => m.id === controlMode)!;
  const isSensorReady = controlMode === 'voice' ? micReady : cameraReady;

  const trackingMessage =
    controlMode === 'voice'
      ? micReady
        ? 'Mic active · Clap, snap, or speak sharply to jump'
        : 'Mic standby · Enable microphone or tap Jump'
      : !cameraReady
        ? 'Camera off · Enable camera or tap Jump'
        : controlMode === 'pinch'
          ? trackingQuality === 'hand'
            ? 'Hand locked · Pinch thumb & index to jump'
            : 'Hold your hand in view of the camera'
          : trackingQuality === 'full'
            ? 'Full body locked · Ready'
            : trackingQuality === 'upper'
              ? 'Upper body locked · Ready'
              : 'Step into frame so your shoulders are visible';

  return (
    <div
      className={`w-full mx-auto grid gap-5 sm:gap-6 items-start ${
        showVision ? 'lg:grid-cols-[minmax(0,1fr)_340px]' : 'max-w-4xl grid-cols-1'
      }`}
    >
      {/* PRIMARY GAME STAGE COLUMN */}
      <section className="flex flex-col gap-3 sm:gap-4 min-w-0">
        {/* JUMP MODE SELECTOR */}
        <div className="bg-white border border-stone-200 rounded-2xl p-2.5 sm:p-3 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="text-xs font-semibold text-stone-700 whitespace-nowrap">
              Jump Control Mode
            </span>
            <span className="text-[11px] text-stone-500 truncate">
              {activeModeMeta.label}
            </span>
          </div>
          <div className="flex items-center gap-1 p-1 bg-stone-100 rounded-xl overflow-x-auto">
            {CONTROL_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => handleModeChange(m.id)}
                className={`flex-1 min-h-[40px] px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                  controlMode === m.id
                    ? 'bg-white text-stone-900 shadow-sm'
                    : 'text-stone-600 hover:text-stone-900'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
          <p className="text-[11px] sm:text-xs text-stone-500 px-1 leading-snug">
            {activeModeMeta.hint}
          </p>
        </div>

        {/* GAME CANVAS */}
        <div
          ref={stageWrapperRef}
          onClick={(e) => {
            if ((e.target as HTMLElement).closest('button, a')) return;
            if (gameRunning) {
              SoundSynth.init();
              handleJumpSignal();
            }
          }}
          className="relative w-full aspect-[4/3] sm:aspect-[8/3] bg-white border border-stone-300 rounded-2xl shadow-sm overflow-hidden select-none touch-manipulation"
        >
          <canvas ref={canvasRef} className="block w-full h-full" />

          {/* MUTE BUTTON */}
          <button
            type="button"
            onClick={() => setIsMuted(!isMuted)}
            className="absolute top-2 left-2 z-20 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-stone-600 hover:text-stone-900 hover:bg-stone-100/90 active:scale-95 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            aria-label={isMuted ? 'Unmute sound' : 'Mute sound'}
            title={isMuted ? 'Unmute' : 'Mute'}
          >
            {isMuted ? (
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="w-5 h-5"
              >
                <path d="M11 5L6 9H2v6h4l5 4V5z" />
                <line x1="23" y1="9" x2="17" y2="15" />
                <line x1="17" y1="9" x2="23" y2="15" />
              </svg>
            ) : (
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="w-5 h-5"
              >
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07" />
              </svg>
            )}
          </button>

          {/* START / SETUP OVERLAY */}
          {!gameRunning && !canRestart && !hasStarted && (
            <div className="absolute inset-0 bg-white/85 backdrop-blur-[2px] flex flex-col items-center justify-center z-10 p-4 text-center">
              {isLoading || handModelLoading ? (
                <div className="flex flex-col items-center gap-3">
                  <div className="w-8 h-8 border-4 border-stone-200 border-t-stone-700 rounded-full animate-spin" />
                  <p className="font-press-start text-[11px] sm:text-xs text-stone-700">
                    {handModelLoading ? 'Loading Hand AI...' : 'Loading Tracking AI...'}
                  </p>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-3 max-w-sm">
                  {!isSensorReady && !modelError && (
                    <button
                      type="button"
                      onClick={() =>
                        controlMode === 'voice' ? enableMic() : enableCam(facingMode)
                      }
                      className="min-h-[48px] px-5 py-3 bg-stone-900 text-white font-press-start text-xs sm:text-sm rounded-xl hover:bg-amber-500 hover:text-stone-950 active:scale-[0.98] transition-all whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2"
                    >
                      {controlMode === 'voice' ? 'ENABLE MIC' : 'ENABLE CAMERA'}
                    </button>
                  )}

                  {isSensorReady ? (
                    <>
                      <button
                        type="button"
                        onClick={manualStart}
                        className="min-h-[48px] px-6 py-3 bg-stone-900 text-white font-press-start text-xs sm:text-sm rounded-xl hover:bg-amber-500 hover:text-stone-950 active:scale-[0.98] transition-all whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2"
                      >
                        START GAME
                      </button>
                      <p className="text-xs sm:text-sm font-medium text-stone-600">
                        {activeModeMeta.label} ready · Trigger jump or press Space
                      </p>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={manualStart}
                      className="min-h-[44px] px-4 py-2 text-xs sm:text-sm font-semibold text-stone-700 bg-stone-100 hover:bg-stone-200 rounded-xl transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                    >
                      Play with Touch / Keyboard
                    </button>
                  )}

                  {(sensorError || modelError) && (
                    <p className="text-xs text-red-600 font-medium leading-relaxed px-2">
                      {sensorError || modelError}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* GAME OVER OVERLAY */}
          {hasStarted && !gameRunning && (
            <div className="absolute inset-0 bg-stone-950/65 backdrop-blur-[2px] flex flex-col items-center justify-center z-10 text-center p-4">
              <div className="text-white text-lg sm:text-2xl font-press-start mb-2 drop-shadow">
                GAME OVER
              </div>
              <div className="text-stone-200 text-xs sm:text-sm font-medium mb-4 tabular-nums">
                Score {lastScore} · Best {highScore}
              </div>
              <button
                type="button"
                disabled={!canRestart}
                onClick={resetGame}
                className="min-h-[44px] px-5 py-2.5 bg-amber-400 text-stone-950 font-press-start text-xs rounded-xl hover:bg-amber-300 active:scale-[0.98] disabled:opacity-50 transition-all whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                {canRestart ? 'PLAY AGAIN' : 'READY...'}
              </button>
              <p className="mt-2.5 text-[11px] sm:text-xs text-stone-200">
                {canRestart
                  ? `Trigger ${activeModeMeta.label} or press Space to restart`
                  : 'Hold steady...'}
              </p>
            </div>
          )}
        </div>

        {/* MOBILE & TOUCH ERGONOMIC CONTROLS */}
        <div className="grid grid-cols-[1fr_auto] gap-3">
          <button
            type="button"
            onPointerDown={(e) => {
              e.preventDefault();
              SoundSynth.init();
              handleJumpSignal();
            }}
            className="min-h-[52px] px-5 py-3 bg-stone-900 text-white rounded-xl font-press-start text-xs sm:text-sm flex items-center justify-center gap-2 hover:bg-stone-800 active:scale-[0.98] active:bg-amber-500 active:text-stone-950 transition-all select-none touch-manipulation whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
          >
            {hasStarted && !gameRunning && canRestart ? 'TAP TO RESTART' : 'TAP TO JUMP'}
          </button>

          <button
            type="button"
            onPointerDown={(e) => {
              e.preventDefault();
              SoundSynth.init();
              setManualDuck(true);
            }}
            onPointerUp={() => setManualDuck(false)}
            onPointerLeave={() => setManualDuck(false)}
            onPointerCancel={() => setManualDuck(false)}
            className={`min-h-[52px] min-w-[96px] px-4 py-3 rounded-xl font-press-start text-xs border transition-all select-none touch-manipulation whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
              duckActive
                ? 'bg-sky-500 border-sky-500 text-white scale-[0.98]'
                : 'bg-white border-stone-300 text-stone-800 hover:bg-stone-100'
            }`}
          >
            DUCK
          </button>
        </div>

        {/* SETTINGS & CONTROLS ROW */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-stone-200 rounded-2xl p-3 sm:px-4">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowVision(!showVision)}
              className="min-h-[44px] px-3.5 py-2 text-xs sm:text-sm font-medium rounded-xl border border-stone-200 bg-stone-50 text-stone-800 hover:bg-stone-100 transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            >
              {showVision
                ? controlMode === 'voice'
                  ? 'Hide Mic Meter'
                  : 'Hide Tracker'
                : controlMode === 'voice'
                  ? 'Show Mic Meter'
                  : 'Show Tracker'}
            </button>

            {!isSensorReady && !isLoading && !modelError && (
              <button
                type="button"
                onClick={() => (controlMode === 'voice' ? enableMic() : enableCam(facingMode))}
                className="min-h-[44px] px-3.5 py-2 text-xs sm:text-sm font-semibold rounded-xl bg-amber-400 text-stone-950 hover:bg-amber-300 transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
              >
                {controlMode === 'voice' ? 'Enable Mic' : 'Enable Camera'}
              </button>
            )}

            {cameraReady && controlMode !== 'voice' && (
              <button
                type="button"
                onClick={handleFlipCamera}
                className="min-h-[44px] px-3.5 py-2 text-xs sm:text-sm font-medium rounded-xl border border-stone-200 bg-white text-stone-700 hover:bg-stone-100 transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
              >
                {facingMode === 'user' ? 'Front Cam' : 'Rear Cam'}
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs text-stone-500 font-medium whitespace-nowrap">
              Sensitivity
            </span>
            <div className="flex items-center p-1 bg-stone-100 rounded-xl">
              {(['low', 'medium', 'high'] as SensitivityLevel[]).map((level) => (
                <button
                  key={level}
                  type="button"
                  onClick={() => setSensitivity(level)}
                  className={`min-h-[36px] px-2.5 py-1 text-xs font-medium rounded-lg capitalize transition-colors whitespace-nowrap ${
                    sensitivity === level
                      ? 'bg-white text-stone-900 shadow-sm'
                      : 'text-stone-600 hover:text-stone-900'
                  }`}
                >
                  {level}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* CLEAN UNBOXED STATUS & SHORTCUTS METADATA */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-stone-500">
          <span>{trackingMessage}</span>
          <span>Space / ↑ Jump · ↓ Duck</span>
        </div>
      </section>

      {/* SENSOR / POSE TRACKER PANEL */}
      <aside className={`${showVision ? 'flex' : 'hidden'} flex-col gap-3 w-full`}>
        <div className="bg-white border border-stone-200 rounded-2xl p-3 shadow-sm flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="text-xs font-semibold text-stone-800 whitespace-nowrap">
              {controlMode === 'voice'
                ? 'Sound Trigger Meter'
                : controlMode === 'pinch'
                  ? 'Hand Pinch Tracker'
                  : 'Body Pose Tracker'}
            </span>
            <span className="text-xs text-stone-500 whitespace-nowrap">
              {jumpActive
                ? 'Jump Detected'
                : duckActive
                  ? 'Ducking'
                  : trackingQuality === 'hand'
                    ? 'Hand Locked'
                    : trackingQuality === 'full'
                      ? 'Full Body'
                      : trackingQuality === 'upper'
                        ? 'Upper Body'
                        : trackingQuality === 'mic'
                          ? 'Mic Live'
                          : isSensorReady
                            ? 'Searching...'
                            : 'Standby'}
            </span>
          </div>

          {controlMode === 'voice' ? (
            <div className="w-full rounded-xl bg-stone-950 border border-stone-200 p-4 flex flex-col gap-3">
              <div className="flex items-center justify-between text-xs text-stone-300">
                <span>Input Level</span>
                <span className={jumpActive ? 'text-emerald-400 font-semibold' : 'text-stone-400'}>
                  {jumpActive ? 'JUMP!' : micReady ? 'Listening' : 'Mic Off'}
                </span>
              </div>
              <svg
                viewBox="0 0 100 12"
                preserveAspectRatio="none"
                className="w-full h-3.5 rounded-full overflow-hidden"
                aria-label="Microphone input level"
              >
                <rect x="0" y="0" width="100" height="12" rx="6" fill="#292524" />
                <rect
                  x="0"
                  y="0"
                  width={Math.max(0, Math.min(100, Math.round(micLevel * 100)))}
                  height="12"
                  rx="6"
                  fill={jumpActive ? '#34d399' : '#fbbf24'}
                />
              </svg>
              {!micReady ? (
                <button
                  type="button"
                  onClick={enableMic}
                  className="min-h-[44px] w-full rounded-xl bg-amber-400 text-stone-950 text-xs font-semibold hover:bg-amber-300 transition-colors"
                >
                  Enable Microphone
                </button>
              ) : (
                <p className="text-[11px] text-stone-400 leading-relaxed">
                  Clap your hands, snap your fingers, tap your desk, or say &ldquo;Jump!&rdquo; to leap.
                </p>
              )}
            </div>
          ) : (
            <div
              className={`relative w-full max-w-[380px] mx-auto lg:max-w-none bg-stone-950 rounded-xl overflow-hidden border border-stone-200 ${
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
                <div className="absolute inset-0 flex flex-col items-center justify-center p-4 text-center bg-stone-900/90 text-stone-200">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    className="w-10 h-10 mb-2 text-stone-400"
                  >
                    <path d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" />
                  </svg>
                  <p className="text-xs font-medium text-stone-200 mb-1">
                    {activeModeMeta.label}
                  </p>
                  <p className="text-[11px] text-stone-400 max-w-[240px]">
                    {activeModeMeta.hint}
                  </p>
                </div>
              )}

              {cameraReady && (
                <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-black/55 backdrop-blur-sm text-[11px] text-white font-medium pointer-events-none">
                  <span>
                    {trackingQuality === 'hand'
                      ? 'Hand tracked'
                      : trackingQuality === 'full'
                        ? 'Full body locked'
                        : trackingQuality === 'upper'
                          ? 'Upper body locked'
                          : controlMode === 'pinch'
                            ? 'Show hand in frame'
                            : 'No pose in frame'}
                  </span>
                  <span
                    className={
                      jumpActive
                        ? 'text-emerald-400 font-semibold'
                        : duckActive
                          ? 'text-sky-400 font-semibold'
                          : 'text-stone-300'
                    }
                  >
                    {jumpActive ? 'JUMP' : duckActive ? 'DUCK' : 'READY'}
                  </span>
                </div>
              )}
            </div>
          )}

          <p className="text-[11px] text-stone-500 leading-relaxed px-1">
            Powered by{' '}
            <a
              href="https://ai.google.dev/edge/mediapipe/solutions/vision/pose_landmarker"
              target="_blank"
              rel="noopener noreferrer"
              className="text-stone-700 underline underline-offset-2 hover:text-amber-600"
            >
              MediaPipe Vision
            </a>
            . All camera and mic processing runs locally on your device.
          </p>
        </div>
      </aside>
    </div>
  );
};

export default DinoGame;