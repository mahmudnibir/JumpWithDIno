# Pulse Gate

A responsive 3-lane, 3-stance active movement arcade game built with React, TypeScript, HTML5 Canvas, and on-device MediaPipe Vision. Designed specifically around reliable, sustained body positions rather than fragile split-second jump spikes—so every squat, overhead reach, and side-step locks cleanly.

## How to Play

Steer across **Left / Center / Right** lanes and switch between **Squat / Stand / Reach High** stances as gates and gems rush down the track:

- **Amber Overhead Beams (`↓ SQUAT`)**: Squat down (or make a fist / bow head) to slide cleanly underneath.
- **Coral Ground Hurdles (`↑ REACH`)**: Raise your arms overhead, jump, or pinch thumb + index finger to vault over.
- **Slate Pillars**: Step or lean left/right into an open lane to dodge.
- **Emerald Gems & Sky Shields**: Collect gems to build up to a `x5` score multiplier, and grab shields (`+`) to recover lost shields (3 shields per workout run).

## Movement Modes

Switch modes anytime from the **Movement Mode** bar:

| Mode | Steer Lanes (Left / Right) | Reach High (Up) | Squat (Low) | Best For |
| --- | --- | --- | --- | --- |
| **Full Workout** | Step or lean Left / Right | Raise arms overhead or jump | Squat down | Full-body cardio & legs/shoulders |
| **Squat & Reach** | Locked to Center lane | Raise arms overhead or jump | Squat down | Tight spaces & in-place workouts |
| **Thumb Pinch** | Move hand Left / Right | Pinch thumb & index finger | Close hand into a fist | Desk, couch, or quiet play |
| **Head Tilt** | Tilt head Left / Right | Lift chin/head upward | Bow head downward | Hands-free desk play |
| **Touch / Keys** | Swipe, buttons, or `←`/`→`/`A`/`D` | Tap/hold **Reach High** or `↑`/`W` | Hold **Squat** or `↓`/`S` | Any device without a camera |

## Features

- **Locked Posture Tracking**: Uses continuous body proportions (wrist-above-shoulder overhead reach, shoulder-drop squats, and horizontal torso offset) with a 1-tap **Recenter** button for instant calibration.
- **Live Rep & Calorie Tracking**: Counts Squats, Overhead Reaches, Lane Dodges, Active Seconds, and estimated kcal burned, with best score saved locally.
- **1:1 Mirrored Avatar & Skeleton Overlay**: The foreground runner visibly mirrors your posture—throwing arms up in a V-reach, dropping into an athletic squat, and dashing between lanes—while the tracker panel renders your sculpted body or 21-point hand skeleton.
- **Responsive Mobile & Desktop Layout**: Adapts arena aspect ratio, high-DPI canvas scaling, front/rear camera switching, sensitivity presets (`Low`, `Medium`, `High`), and thumb-friendly touch buttons.

## Getting Started

```bash
npm install
npm run dev
```

Open `http://localhost:3000`, enable your camera (or choose **Play Touch / Keys**), stand upright, and tap **Start Workout**.

```bash
npm run build
npm run preview
```

## Privacy

All camera frames and MediaPipe pose/hand inference run locally in your browser. No video or landmark data is recorded or uploaded.


## Deploy to GitHub Pages

This project is configured to build as a static Vite site under the repository path:

`https://mahmudnibir.github.io/JumpWithDIno/`

The GitHub Actions workflow in `.github/workflows/deploy.yml` builds the app and publishes the `dist` folder whenever changes reach the `main` branch.

To enable it once in the repository:

1. Open **Settings → Pages**.
2. Under **Build and deployment**, select **GitHub Actions**.
3. Merge the deployment workflow into `main`. Future pushes to `main` will publish automatically.

Camera access requires a secure context, so use the HTTPS GitHub Pages URL. Camera frames and MediaPipe inference remain local to the browser.
