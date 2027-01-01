# Exam Monitor: technical documentation

React + Node web app for camera-proctored exams. It has an **admin portal** (build exams, live monitor, results) and a **candidate portal** (system check, identity enrollment, two assessments with a 45-minute unmonitored break).

All video analysis runs **in the candidate's browser**. Only incidents, evidence snapshots and counters are sent to the server.

## Run locally

Requirements: Node 20+, Chrome or Edge, a webcam and a microphone.

```bash
npm run setup   # installs everything and seeds demo data (models are included in the repository)
npm run dev     # API on :4580, app on http://localhost:5173
```

| Account   | Email                    | Password       |
|-----------|--------------------------|----------------|
| Admin     | `admin@exam.local`     | `admin123`     |
| Candidate | `candidate@exam.local` | `candidate123` |

The demo-account buttons on the sign-in page appear only under `npm run dev`, not in a production build. Admin and candidate sign-ins are stored separately, so both portals can be open in the same browser at once.

The seed creates a sample exam with 5 + 5 MCQ and coding questions, 30 minutes per assessment, and assigns it to the demo candidate. To try the whole flow without waiting 45 minutes, use **End break now** on the admin Live monitor or Results page.

To change the API port, set `API_PORT` (default `4580`) before `npm run dev`.

Logins are random session tokens in `HttpOnly`, `SameSite=Strict` cookies (`em_admin`, `em_candidate`). Only a SHA-256 hash of each token is stored, in the `auth_sessions` table; signing out deletes it, so a copied cookie stops working. See the Security section of the README for headers and request checks.

## Exam flow

1. **Rules and consent**
2. **System check:** camera, mic, lighting, only one person in view (faces and bodies), no mobile phone, no headphones (each blocks the next step until resolved; same detectors and rules as the exam), single display, virtual-camera and browser checks
3. **Identity enrollment:** reference photo plus a 128-d face descriptor
4. **Start steps:** share the entire screen (when the exam requires it), then enter full screen, each with its own button
5. **Assessment 1:** fullscreen, monitored, server-enforced timer, autosave
6. **45-minute break:** camera released, **no monitoring** (the server rejects telemetry), countdown
7. **Identity re-verification:** face matched against the enrollment photo; a face that does not match cannot continue (Try again only)
8. **Assessment 2:** monitored
9. **Report** for the admin: rule-based summary, risk score, verdict, timeline, evidence and graded answers

If the browser closes mid-assessment, the candidate can resume while time remains. Once the deadline passes, the server auto-submits the saved answers.

### Auto-submit

- **Time limit:** when the timer reaches zero the client submits. If the browser is closed, the server submits the saved answers 30 s after the deadline. Warning banners appear at 5 minutes and at 1 minute.
- **Violation limit:** each exam has an "Auto-submit after N violations" setting (default 5, 0 = off). Every serious (high-severity) incident in an assessment counts toward it, including the camera being turned off and screen sharing being stopped.
  - The candidate sees a live "Violations x / N" counter and a warning on each one.
  - When the limit is reached, the server submits the assessment immediately.
- **Looking away:** not watching the screen for 2 s (head turned, eyes turned, or face turned out of view) is a **warning**. Every 5 warnings in an assessment add one violation ("Repeatedly looking away from the screen"). Looking down is excluded, because candidates look at the keyboard while typing; it counts only after 8 s. The candidate sees "Warnings x / 5" next to the violation counter.
- The reason (time or violations) is shown to the candidate and on the admin report. Hitting the violation limit makes the verdict **Flagged**.

## What is detected (8 categories, 31 incident types)

| Category | Signals | How |
|---|---|---|
| People in frame | person count, multiple people, nobody present (4 s out of frame counts as a violation) | MediaPipe Face Landmarker (up to 4 faces) + EfficientDet-Lite0 `person` |
| Identity | face ≠ enrolled candidate | face-api.js 128-d descriptors of the face MediaPipe tracks, taken from an enlarged crop around it (on the full frame the face was missed in most webcam frames); enrolment averaged over 5 frames; during the exam one frame up to every 0.5 s while the face is turned to the camera and the candidate is not talking or covering the face (about 80 ms each; with the other models running, about one a second lands); the incident is raised when every frame of the last 3 s (at least 3) is over the threshold, about 3–4 s after someone else appears, and ends as soon as a frame matches again; while it is open the exam is hidden behind a "Face does not match" notice (the timer keeps running), with the camera preview enlarged so the candidate can face the camera, and it reopens when the candidate is recognised; distance threshold 0.5 (measured: candidate 0.25–0.48, median 0.36; a different person 0.63) |
| Prohibited objects | book/paper, laptop/extra monitor | EfficientDet-Lite0 (COCO), about 2 checks per second |
| | mobile phone (including partly visible), headphones / earphones / earbuds | Two models fused together: EfficientDet-Lite0 (`cell phone`) plus Google's SSD MobileNet V2 trained on Open Images V4 (`Mobile phone`, `Headphones`) via onnxruntime-web in a Web Worker (~0.1 s per check with WebGPU, ~0.2 s on CPU). The Open Images model rotates through zoomed views located from the face and hand landmarks: **hands** (phone in hand), **head & shoulders** (headphones, phone at the ear), **ears** (earbuds) and the **whole frame**. EfficientDet-Lite0 also looks at one enlarged view per pass, in rotation (head and shoulders, each hand, or a quarter of the frame; `cell phone` ≥ 30%), because on a whole 640×480 webcam frame a phone at the ear, held up in front of the face or on the desk is small: on 28 phone photos matched to a dim webcam this raised detection from 18 to 24, with no false alarms on 93 phone-free frames from the same camera. For a phone, one sighting at 40% or more, or two weaker sightings within 3 s, raises an incident, so a phone shown for about a second is caught; after a first sighting EfficientDet runs on every tick for 2 s to confirm it quickly. Headphones can look like a phone to EfficientDet, so a sighting around the head waits until the Open Images head view has looked (run next, at most 2 s) and is dropped if it sees headphones; an upright phone over the face (held up in front of it, using the last known face position while the phone hides the face) counts at once. A phone with a blank screen is found mainly by EfficientDet (the Open Images model scored it below 14%): on a recording from a dim webcam it was flagged in 0.5–1.6 s in every position (in front of the face 0.5–1.2 s), with no false alarms on 72 phone-free frames. The incident snapshot is the frame the object was seen in. |
| Head & gaze | looking away for 2 s (head turned left/right/up, eyes off-screen, face turned out of view), looking down for 8 s, repeated looking away | face-mesh geometry vs a calibrated baseline + eye blendshapes |
| Face behaviour | talking (jaw movement), eyes closed, hand over face, face hidden | blendshapes + MediaPipe Hand Landmarker |
| Camera integrity | covered/black, "camera off" picture, finger over the lens, low light, frozen feed, turned off (privacy switch) or disconnected, virtual camera | frame luminance, contrast, edge detail and change; track state (ended, muted, disabled); device label |
| Audio | speech, another person's voice, loud noise, mic disconnected | Web Audio: level vs adaptive noise floor, speech-band energy. **Another person's voice** = speech heard for 2 s while the candidate's face is visible and their jaw is still (from the face landmarks), i.e. the sound is not coming from them. |
| Browser & screen | tab switch, window blur, fullscreen exit, copy/paste, right-click, devtools/print shortcuts, multiple monitors, split screen, screen sharing stopped | DOM events, `screen.isExtended`, window geometry, screen-share track state |

Each incident has a start and end time, duration, confidence, message and a JPEG snapshot.

### Screen sharing

A web page cannot see screen sharing or recording done by other apps or browser tabs, so exams that require it (the default) ask the candidate to share their **entire screen** with Exam Monitor before each assessment. Sharing a single window or tab is refused. During the assessment a screenshot (1280 px wide JPEG) is uploaded once a minute and 1.5 s after focus leaves the exam, at most one every 10 s; they appear in the report's **Screen captures** tab. If the candidate stops sharing, a "Screen sharing stopped" violation opens and the exam is hidden until the screen is shared again. The setting is in the exam editor. Detections are debounced: a condition must hold for a minimum time (e.g. 2 s looking away) before it becomes an incident.

The live monitor shows, per candidate: a thumbnail refreshed about every 6 s, the **number of people in frame**, face, head, gaze, identity, voice, objects, fullscreen and tab state, active alerts, and an incident feed.

## Summary and scoring (rule-based)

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

## Licenses

Everything the app uses is open source under permissive licenses: free to use, including commercially, with no fee and no permission needed. The only condition is keeping the copyright and license notices. Nothing is GPL/AGPL or "non-commercial".

**Models (all run in the candidate's browser)**

| Model | Used for | License |
|---|---|---|
| MediaPipe Face Landmarker (Google) | faces, head pose, eyes, mouth | Apache-2.0 |
| MediaPipe Hand Landmarker (Google) | hands | Apache-2.0 |
| MediaPipe EfficientDet-Lite0, COCO (Google) | people, phones, books, laptops | Apache-2.0 |
| SSD MobileNet V2, Open Images V4 (Google) | headphones, phones | Apache-2.0 (training data: Open Images, CC BY 4.0) |
| face-api.js tiny face detector and 68-point face landmark model (Vincent Mühler) | face box and alignment for identity checks | MIT |
| dlib face-recognition ResNet (Davis King), via face-api.js | identity check against the enrolled photo | Public domain (CC0) |

Voice and sound detection use the browser's Web Audio API; no model is involved.

**Libraries and fonts**

| | License |
|---|---|
| React, React Router, Vite, Tailwind CSS, CodeMirror, onnxruntime-web, face-api (@vladmandic), Express, better-sqlite3, bcryptjs and their dependencies | MIT, ISC, BSD or Apache-2.0 (checked with `npm ls` across every production dependency) |
| MediaPipe Tasks Vision, flatbuffers | Apache-2.0 |
| Inter and JetBrains Mono fonts (bundled via @fontsource, not loaded from Google) | SIL Open Font License 1.1 |

## Notes and limitations

- Detection accuracy depends on lighting and camera position. Every incident includes a snapshot so that an examiner makes the final decision.
- Each model is run once during the system check, so its initialisation cost is not incurred during an assessment. On integrated graphics (Intel UHD 630) a complete detection cycle takes about 0.1 s.
- Over-ear headphones are detected reliably. Small in-ear earbuds may be missed in low light or when covered by hair.
- All models are included in `client/public/models/` (sources and licenses in `NOTICE.md` there). If a MediaPipe model is missing, `npm run setup` downloads it from Google, and the app falls back to Google's model CDN at runtime. The Open Images model (`oiv4-ssd-mobilenet-v2.onnx`, 29 MB) can be rebuilt from the original with `python client/scripts/convert_openimages_model.py` (requires TensorFlow 2.15 and tf2onnx). Without it the application still runs, but headphone detection is disabled.
- Coding answers are evaluated with `node:vm`, which is suitable for local use only. Use an isolated execution service for public deployments.
