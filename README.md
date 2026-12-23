# Dino Jump

A responsive, multi-mode Dino runner built with React, TypeScript, HTML5 Canvas, and on-device MediaPipe Vision + Web Audio. Play anywhere—whether standing in a room, sitting at a desk, or riding on mobile—by choosing your preferred jump & duck control method.

## Control Modes

Switch modes anytime from the **Jump Control Mode** bar:

| Mode | Jump Action | Duck Action | Best For |
| --- | --- | --- | --- |
| **Thumb Pinch** | Close thumb & index finger together | Make a closed fist | Sitting at a desk or holding a phone |
| **Head Nod** | Quickly lift / nod your head up | Tilt your head down | Hands-free desk play |
| **Hand Flick** | Flick either wrist/hand upward | Hold **Duck** or `↓` / `S` | Seated casual play |
| **Body Jump** | Jump in real life | Squat down | Full-body workout mode |
| **Clap / Voice** | Clap, snap, tap desk, or say "Jump!" | Hold **Duck** or `↓` / `S` | Zero-camera / low-light play |
| **Touch / Keyboard** | Tap **Tap to Jump**, canvas, `Space`, `↑`, or `W` | Hold **Duck**, `↓`, or `S` | Silent / on-the-go play |

## Features

- **Real-Time Hand & Body Shaping**: Renders a sculpted 21-point hand skeleton with pinch ring in **Thumb Pinch** mode and a full anatomical body skeleton (head, torso, arms, and legs) in pose modes, matched 1:1 to your camera aspect ratio.
- **Responsive Mobile & Desktop Stage**: Dynamically adapts the game canvas aspect ratio and high-DPI rendering between portrait mobile viewports and widescreen desktops.
- **Flexible Hardware Controls**: Supports front/rear camera flipping (`user` / `environment`), three sensitivity presets (`Low`, `Medium`, `High`), and ergonomic mobile touch targets.
- **Sculpted Pixel Entities & Synth Audio**: Features a multi-pose T-Rex sprite (standing, running, jumping, ducking, and crashed), multi-branch cacti, animated pterodactyls, drifting clouds, Web Audio API sound effects, and local high-score persistence.

## Tech Stack

- **Frontend**: React 19, TypeScript, Vite
- **Styling**: Tailwind CSS
- **Computer Vision**: `@mediapipe/tasks-vision` (Hand Landmarker & Pose Landmarker)
- **Graphics & Audio**: HTML5 2D Canvas, Web Audio API

## Getting Started

### Prerequisites

- Node.js 18+ (or Bun)

### Installation & Local Development

```bash
npm install
npm run dev
```

Open `http://localhost:3000` in a modern browser, pick any control mode, and grant camera or microphone access when prompted (or tap **Play with Touch / Keyboard** anytime).

### Production Build

```bash
npm run build
npm run preview
```

## Privacy

All camera frames, hand/pose inference, and microphone volume analysis run locally on your device. No video, audio, or landmark data is recorded or uploaded.
