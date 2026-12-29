# Exam Monitor

A web app for running camera-proctored online exams. Colleges create exams in the **admin portal**; students take them in the **candidate portal** while the app watches the camera, microphone and browser for cheating. All video analysis happens in the student's browser. Only incidents, snapshots and counters reach the server.

## What it does

- **Admin portal:** create exams (multiple-choice and coding questions), add candidates, watch candidates live, view results and a report per candidate.
- **Candidate portal:** rules → system check (camera, mic, lighting, one face) → face photo → **Assessment 1** → **45-minute break (not monitored)** → identity re-check → **Assessment 2**.
- **Detects:** phone (even shown for 1 second), a second person, the candidate leaving the frame, looking away, headphones, books, another person's voice, a different person taking the exam, a covered or virtual camera, switching tab or minimising, leaving full screen, copy/paste, right-click, developer tools and print keys, a second monitor, and an unplugged camera or microphone.
- **Candidate sees** only a warning bar at the top ("Violation 1 of 5: Mobile phone detected") and the counters. **The admin sees** every incident with a time, snapshot and confidence.
- **Auto-submit** when time runs out, or when the violation limit set by the college is reached. Looking away for 2 s is a warning, and every 5 warnings make 1 violation.
- **Report:** rule-based summary (no AI), risk score 0–100, verdict (Clean / Review / Flagged), timeline, graded answers and **time spent per question**.

## Models used

All run in the candidate's browser and are open source, free for commercial use, with no licence fee.

| Model | What it does | Licence |
|---|---|---|
| MediaPipe Face Landmarker (Google) | Counts faces; tracks head direction, eyes and mouth (looking away, talking) | Apache-2.0 |
| MediaPipe Hand Landmarker (Google) | Finds hands, for hand-over-face and to zoom in on a phone in the hand | Apache-2.0 |
| EfficientDet-Lite0, COCO (Google) | Spots people, phones, books, laptops and extra screens | Apache-2.0 |
| SSD MobileNet V2, Open Images (Google) | Spots headphones and phones, including partly visible ones | Apache-2.0 |
| face-api.js detector + dlib face recognition | Checks that the person matches the enrolled photo | MIT / public domain |

Sound (talking, another voice, loud noise) uses the browser's built-in audio analysis; no model is needed.

### How the two object detectors work together

| Object | EfficientDet-Lite0 | SSD MobileNet V2 (Open Images) |
|---|---|---|
| Mobile phone | ✅ | ✅ |
| Headphones / earphones | ❌ (doesn't know this object) | ✅ |
| People, books, laptops, extra screens | ✅ | not used |

- **EfficientDet** checks the whole camera image about twice a second on the exam page. It's fast and good at clearly visible objects.
- **SSD** runs in the background (a Web Worker), so it never slows the page. About 4 times a second it looks at a **zoomed-in part** of the image, picked from where the face and hands are: hands, head & shoulders, ears, or the whole frame. This catches phones that are small, partly hidden or held low, and earphones.
- **Phones get two independent checks**, and the sightings are combined (see thresholds below).
- **They check each other:** big over-ear headphones can look like a phone to EfficientDet. A "phone" right beside the head waits 0.7 s for SSD and is dropped if SSD sees headphones there and no phone.

### Model files

All are in `client/public/models/`. None are `.pth` (PyTorch's training format, which browsers can't run).

| File | Format |
|---|---|
| `face_landmarker.task`, `hand_landmarker.task` | MediaPipe bundle: a zip of several TensorFlow Lite models run as a pipeline (detect, then place 478 face / 21 hand points) |
| `efficientdet_lite0.tflite` | TensorFlow Lite: one model, with its label list built in |
| `oiv4-ssd-mobilenet-v2.onnx` (+ `.classes.json`) | ONNX, run by ONNX Runtime Web. Converted from Google's original by `client/scripts/convert_openimages_model.py` |
| `face-api/*.bin` + `*.json` | TensorFlow.js weights |

Only the ONNX model is stored in git. `npm run setup` downloads the others from Google's model storage and copies the face-api ones from its npm package.

## Detection thresholds

Two kinds of numbers decide when something becomes an incident:

- **Confidence:** how sure a model is, from 0% to 100%.
- **Duration:** how long it must last, so a blink or a brief glance isn't reported.

Model thresholds are kept low enough to catch brief or partly visible objects; the duration and repeat rules stop false alarms. In the automated mock exam, an honest candidate working for 25 s raised no incidents.

| Incident | Rule | Must last | Violation? |
|---|---|---|---|
| Mobile phone | EfficientDet "cell phone" ≥ 25% (or "remote" ≥ 40%). SSD "Mobile phone" ≥ 25% (whole frame, head), ≥ 30% (ears), ≥ 20% (hands). Raised by **one sighting ≥ 40%, or 2 sightings within 3 s** | instant | ✅ |
| Headphones / earphones | SSD "Headphones" ≥ 25%. Raised by **one sighting ≥ 50%, or 2 within 8 s** | instant | ✅ |
| Multiple people | 2+ faces (face detection ≥ 50%) or 2+ bodies (EfficientDet "person" ≥ 50%) | 1.5 s | ✅ |
| Not in frame | No face and no body | 4 s | ✅ |
| Different person | Face distance from the enrolled photo > 0.55, in 2 checks in a row (one check every 12 s) | ~24 s | ✅ |
| Looking away | Head turned left/right (nose moved > 15% of the face width from the calibrated straight-ahead position) or up; or eyes looking left/right (> 55%) or up (> 50%); or face turned out of view | 2 s → warning | every 5 warnings = 1 |
| Looking down | Head tilted down (allowed for typing) | 8 s → warning | as above |
| Camera covered | Brightness < 18/255 or almost no contrast | 2 s | ✅ |
| Frozen camera | Image almost unchanged (average change < 0.05) | 4 s | ✅ |
| Virtual camera | Camera name matches OBS, ManyCam, DroidCam, Snap Camera, etc. | instant | ✅ |
| Switched tab / minimised | Exam page hidden | instant | ✅ |
| Second monitor | Browser reports an extended display | instant | ✅ |
| Book / paper | EfficientDet "book" ≥ 35% | 1.9 s | — |
| Laptop / extra screen | EfficientDet "laptop" or "tv" ≥ 50% | 2.9 s | — |
| Another person's voice | Voice heard while the candidate's jaw is still (opening range < 0.06) | 2 s | — |
| Voice / speech | Sound > −50 dBFS, ≥ 14 dB above the room's noise, > 55% of it in the speech band (300–3400 Hz) | 1.5 s | — |
| Talking | Jaw opening varies by > 0.12 | 2.5 s | — |
| Loud noise | Sound > −12 dBFS (at most one per 15 s) | instant | — |
| Eyes closed | Eye-blink score > 55% | 4 s | — |
| Hand over face | 3+ hand points inside the face area | 4 s | — |
| Low light | Brightness < 50/255 | 5 s | — |
| Camera / microphone unplugged | Track stopped | 1.5 s / instant | — (may be a hardware fault) |
| Clicked into another window | Focus lost | 0.3 s | — |
| Left full screen | Not in full screen (also checked 2.5 s after start) | instant | — |
| Split screen / small window | Window < 80% of screen width or < 70% of height | instant | — |
| Copy / paste, right-click, F12 / Ctrl+Shift+I / Ctrl+P / Ctrl+U / Ctrl+S / PrintScreen | Blocked and recorded (at most once per 3 s per kind) | instant | — |

**Violations and verdict**
- ✅ means high severity. These count toward the exam's auto-submit limit (default 5, set per exam; 0 = off).
- **Risk score:** each incident type has a weight in `shared/eventTypes.json`; long incidents count up to 2×. The total is capped at 100.
- **Verdict:** **Review** from 20, **Flagged** from 50. Also Flagged on any phone, different person, multiple people or virtual camera incident, or when the violation limit is reached.

## How to run

Requirements: **Node.js 20+**, **Chrome or Edge**, a webcam and a microphone.

```bash
npm run setup   # first time only: installs packages, downloads models, creates demo data
npm run dev     # starts everything
```

Open **http://localhost:5173** and sign in:

| Account | Email | Password |
|---|---|---|
| Admin | `admin@exam.local` | `admin123` |
| Candidate | `candidate@exam.local` | `candidate123` |

- The admin and candidate can be signed in at the same time, in different tabs.
- To skip the 45-minute break while testing: **End break now** on the admin Live monitor or Results page.
- To start fresh: delete `server/data/` and run `npm run seed`.
- The API runs on port 4580; change it with the `API_PORT` environment variable.
- Hosting it on a server for real exams: set `JWT_SECRET` to a long random value (it signs logins). If it isn't set, a random one is created in `server/data/jwt-secret` on first start.

## Tech

React, TypeScript, Vite and Tailwind (`client/`); Node, Express and SQLite (`server/`); incident types and weights in `shared/eventTypes.json`.

Full details (every incident type, scoring rules, project layout, all licences, limits): [docs/DETAILS.md](docs/DETAILS.md)

## Licence

MIT, see [LICENSE](LICENSE). The bundled models and libraries keep their own permissive licences (Apache-2.0, MIT, BSD, public domain, OFL), listed in [docs/DETAILS.md](docs/DETAILS.md#licences).
