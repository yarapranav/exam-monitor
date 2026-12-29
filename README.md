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

## Tech

React, TypeScript, Vite and Tailwind (`client/`); Node, Express and SQLite (`server/`); incident types and weights in `shared/eventTypes.json`.

Full details (every incident type, scoring rules, project layout, all licences, limits): [docs/DETAILS.md](docs/DETAILS.md)
