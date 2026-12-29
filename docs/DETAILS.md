# Exam Monitor — Full details

React + Node web app for camera-proctored exams. It has an **admin portal** (build exams, live monitor, results) and a **candidate portal** (system check, identity enrollment, two assessments with a 45-minute unmonitored break).

All video analysis runs **in the candidate's browser**. Only incidents, evidence snapshots and counters are sent to the server.

## Run locally

Requirements: Node 20+, Chrome or Edge, a webcam and a microphone.

```bash
npm run setup   # installs everything, downloads ML models (~19 MB), seeds demo data
npm run dev     # API on :4580, app on http://localhost:5173
```

| Account   | Email                    | Password       |
|-----------|--------------------------|----------------|
| Admin     | `admin@exam.local`     | `admin123`     |
| Candidate | `candidate@exam.local` | `candidate123` |

The demo-account buttons on the sign-in page appear only under `npm run dev`, not in a production build. Admin and candidate sign-ins are stored separately, so both portals can be open in the same browser at once.

The seed creates a sample exam with 5 + 5 MCQ and coding questions, 30 minutes per assessment, and assigns it to the demo candidate. To try the whole flow without waiting 45 minutes, use **End break now** on the admin Live monitor or Results page.

To change the API port, set `API_PORT` (default `4580`) before `npm run dev`.

Logins are signed with `JWT_SECRET`. Set it when hosting; if it isn't set, a random secret is generated on first start and stored in `server/data/jwt-secret`.

## Exam flow

1. **Rules and consent**
2. **System check:** camera, mic, lighting, exactly one face, single display, virtual-camera and browser checks
3. **Identity enrollment:** reference photo plus a 128-d face descriptor
4. **Assessment 1:** fullscreen, monitored, server-enforced timer, autosave
5. **45-minute break:** camera released, **no monitoring** (the server rejects telemetry), countdown
6. **Identity re-verification:** face matched against the enrollment photo
7. **Assessment 2:** monitored
8. **Report** for the admin: rule-based summary, risk score, verdict, timeline, evidence and graded answers

If the browser closes mid-assessment, the candidate can resume while time remains. Once the deadline passes, the server auto-submits the saved answers.

### Auto-submit

- **Time limit:** when the timer reaches zero the client submits. If the browser is closed, the server submits the saved answers 30 s after the deadline. Warning banners appear at 5 minutes and at 1 minute.
- **Violation limit:** each exam has an "Auto-submit after N violations" setting (default 5, 0 = off). Every serious (high-severity) incident in an assessment counts toward it; a camera disconnect doesn't, since it can be a hardware fault.
  - The candidate sees a live "Violations x / N" counter and a warning on each one.
  - When the limit is reached, the server submits the assessment immediately.
- **Looking away:** not watching the screen for 2 s (head turned, eyes turned, or face turned out of view) is a **warning**. Every 5 warnings in an assessment add one violation ("Repeatedly looking away from the screen"). Looking down is excluded, because candidates look at the keyboard while typing; it counts only after 8 s. The candidate sees "Warnings x / 5" next to the violation counter.
- The reason (time or violations) is shown to the candidate and on the admin report. Hitting the violation limit makes the verdict **Flagged**.

## What is detected (8 categories, 30 incident types)

| Category | Signals | How |
|---|---|---|
| People in frame | person count, multiple people, nobody present (4 s out of frame counts as a violation) | MediaPipe Face Landmarker (up to 4 faces) + EfficientDet-Lite0 `person` |
| Identity | face ≠ enrolled candidate | face-api.js 128-d descriptors, checked every 12 s |
| Prohibited objects | book/paper, laptop/extra monitor | EfficientDet-Lite0 (COCO), about 2 checks per second |
| | mobile phone (including partly visible), headphones / earphones / earbuds | Two models fused together: EfficientDet-Lite0 (`cell phone`) plus Google's SSD MobileNet V2 trained on Open Images V4 (`Mobile phone`, `Headphones`) via onnxruntime-web in a Web Worker (~0.1 s per check with WebGPU, ~0.2 s on CPU). The Open Images model rotates through zoomed views located from the face and hand landmarks: **hands** (phone in hand), **head & shoulders** (headphones, phone at the ear), **ears** (earbuds) and the **whole frame**. For a phone, one sighting at 40% or more, or two weaker sightings within 3 s, raises an incident, so a phone shown for about a second is caught. The incident snapshot is the frame the object was seen in. |
| Head & gaze | looking away for 2 s (head turned left/right/up, eyes off-screen, face turned out of view), looking down for 8 s, repeated looking away | face-mesh geometry vs a calibrated baseline + eye blendshapes |
| Face behaviour | talking (jaw movement), eyes closed, hand over face, face hidden | blendshapes + MediaPipe Hand Landmarker |
| Camera integrity | covered/black, low light, frozen feed, disconnected, virtual camera | frame luminance/contrast/diff, track state, device label |
| Audio | speech, another person's voice, loud noise, mic disconnected | Web Audio: level vs adaptive noise floor, speech-band energy. **Another person's voice** = speech heard for 2 s while the candidate's face is visible and their jaw is still (from the face landmarks), i.e. the sound is not coming from them. |
| Browser & screen | tab switch, window blur, fullscreen exit, copy/paste, right-click, devtools/print shortcuts, multiple monitors, split screen | DOM events, `screen.isExtended`, window geometry |

Each incident has a start and end time, duration, confidence, message and a JPEG snapshot. Detections are debounced: a condition must hold for a minimum time (e.g. 2 s looking away) before it becomes an incident.

The live monitor shows, per candidate: a thumbnail refreshed about every 6 s, the **number of people in frame**, face, head, gaze, identity, voice, objects, fullscreen and tab state, active alerts, and an incident feed.

## Summary and scoring (rule-based, no AI)

- Each incident type has a weight in `shared/eventTypes.json`. Long incidents count up to 2x.
- Risk score = sum of the weights, capped at 100. A score of 20 or more is **Review** and 50 or more is **Flagged**.
- Any identity mismatch, phone, multiple-people or virtual-camera incident forces **Flagged**.
- The summary is written from the data: time used, % of time the face was visible, max people seen, identity checks passed, and one line per incident type with count, first occurrence and total duration.

## Grading

- **MCQ:** auto-graded.
- **Coding:** JavaScript is auto-graded on the server against visible and hidden test cases. Candidates can run the visible examples in a sandboxed Web Worker. Python, Java and C++ answers are saved for manual scoring on the report page.

## Project layout

```
shared/eventTypes.json      incident catalogue (labels, categories, severities, weights)
server/                     Express + SQLite (better-sqlite3)
  routes/candidate.js       exam flow, answers, telemetry (events, heartbeat)
  routes/admin.js           exams, questions, candidates, sessions, reports, SSE
  sessions.js               state machine, deadlines, auto-submit, grading
  summary.js                rule-based risk score and summary
client/src/proctoring/      on-device detection engine
  ProctorEngine.ts          orchestrates all detectors (~4 Hz)
  ConditionTracker.ts       debouncing into start/end incidents
  BrowserMonitor.ts / AudioMonitor.ts / FrameAnalyzer.ts / identity.ts / models.ts
client/src/pages/admin      live monitor, exams editor, candidates, results, report
client/src/pages/candidate  system check, assessment UI, break room
```

Data (SQLite database and snapshots) lives in `server/data/`. Delete it and run `npm run seed` to start fresh.

## Licences

Everything the app uses is open source under permissive licences: free to use, including commercially, with no fee and no permission needed. The only condition is keeping the copyright and licence notices. Nothing is GPL/AGPL or "non-commercial".

**Models (all run in the candidate's browser)**

| Model | Used for | Licence |
|---|---|---|
| MediaPipe Face Landmarker (Google) | faces, head pose, eyes, mouth | Apache-2.0 |
| MediaPipe Hand Landmarker (Google) | hands | Apache-2.0 |
| MediaPipe EfficientDet-Lite0, COCO (Google) | people, phones, books, laptops | Apache-2.0 |
| SSD MobileNet V2, Open Images V4 (Google) | headphones, phones | Apache-2.0 (training data: Open Images, CC BY 4.0) |
| face-api.js tiny face detector and 68-point landmark model (Vincent Mühler) | face box and alignment for identity checks | MIT |
| dlib face-recognition ResNet (Davis King), via face-api.js | identity check against the enrolled photo | Public domain (CC0) |

Voice and sound detection use the browser's Web Audio API; no model is involved.

**Libraries and fonts**

| | Licence |
|---|---|
| React, React Router, Vite, Tailwind CSS, CodeMirror, onnxruntime-web, face-api (@vladmandic), Express, better-sqlite3, jsonwebtoken, bcryptjs and their dependencies | MIT, ISC, BSD or Apache-2.0 (checked with `npm ls` across every production dependency) |
| MediaPipe Tasks Vision, flatbuffers | Apache-2.0 |
| Inter and JetBrains Mono fonts (bundled via @fontsource, not loaded from Google) | SIL Open Font License 1.1 |

## Notes / limits

- Detection quality depends on lighting and camera angle. Every incident carries a snapshot so a human makes the final call.
- Speed: every model runs once during the system check ("Preparing detection models…") so its one-time start-up cost (several seconds on integrated graphics) is never paid during an assessment. During the exam a full check takes about 0.1 s on an Intel UHD 630, and a phone shown for one second is flagged within about half a second.
- Large over-ear headphones can look like a phone to the general object model. A "phone" right beside the head is therefore confirmed by the Open Images model, which knows both, before it is reported.
- Over-ear headphones are detected reliably. Small in-ear earbuds are harder and can be missed in low light or under hair. One hit at 50% or more, or two weaker hits within 8 s, raises an incident.
- The Open Images model (`client/public/models/oiv4-ssd-mobilenet-v2.onnx`, 29 MB) is included. To rebuild it from Google's original, run `python client/scripts/convert_openimages_model.py` (needs TensorFlow 2.15 and tf2onnx). Without it the app still works, but headphone detection is disabled.
- Coding answers run in `node:vm`, which is fine for local use. Move them to an isolated runner before hosting publicly.
