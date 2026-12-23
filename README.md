# Dino Jump

A responsive, body-controlled arcade runner built with React, TypeScript, HTML5 Canvas, and on-device MediaPipe pose tracking. Jump and squat in front of your camera—or use touch and keyboard controls—to dodge cacti and flying pterodactyls.

## Features

- **Real-Time Body Tracking**: Uses MediaPipe Pose Landmarker (`pose_landmarker_lite`) to detect upward jump velocity and squat/crouch posture directly in the browser.
- **Full-Body Skeleton Overlay**: Draws an aspect-matched anatomical skeleton (head, torso, arms, and legs) over the live camera feed with visual feedback for jump and duck states.
- **Responsive Mobile & Desktop Stage**: Dynamically adapts the game canvas aspect ratio and high-DPI rendering between portrait mobile viewports and widescreen desktops.
- **Mobile-Ready Camera & Touch Controls**: Includes front/rear camera switching (`user` / `environment`), jump sensitivity presets (`Low`, `Medium`, `High`), and ergonomic **Tap to Jump** / **Duck** touch controls.
- **Sculpted Pixel Entities & Synth Audio**: Features a multi-pose T-Rex sprite (standing, running, jumping, ducking, and crashed), multi-branch cacti, animated pterodactyls, drifting clouds, Web Audio API sound effects, and local high-score persistence.

## Controls

| Input Method | Jump / Start / Restart | Duck / Crouch |
| --- | --- | --- |
| **Camera (Body)** | Jump upward in frame | Squat down below standing baseline |
| **Touch / Mobile** | Tap **Tap to Jump** or tap the game canvas | Press and hold **Duck** |
| **Keyboard** | `Space`, `ArrowUp`, or `W` | Hold `ArrowDown` or `S` |

## Tech Stack

- **Frontend**: React 19, TypeScript, Vite
- **Styling**: Tailwind CSS
- **Computer Vision**: `@mediapipe/tasks-vision` (Pose Landmarker)
- **Graphics & Audio**: HTML5 2D Canvas, Web Audio API

## Getting Started

### Prerequisites

- Node.js 18+ (or Bun)

### Installation & Local Development

```bash
npm install
npm run dev
```

Open `http://localhost:3000` in a modern browser and grant camera permission when prompted, or choose **Play with Touch / Keyboard** to play without a camera.

### Production Build

```bash
npm run build
npm run preview
```

## Privacy

All camera frames and pose-estimation inference stay completely local on your device. No video or pose data is recorded or sent to any server.
