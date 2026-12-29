# Exam Monitor

Exam Monitor is a web application for running proctored online examinations. Examiners create exams and review results in the admin portal. Candidates take exams in the candidate portal while the application monitors the camera, microphone and browser. Video is analysed in the candidate's browser; only incidents, snapshots and summary counters are sent to the server.

## Features

- Admin portal: exam editor (multiple-choice and coding questions), candidate management, live monitoring, results and per-candidate reports.
- Candidate portal: rules and consent, system check, identity enrollment, two timed assessments separated by an unmonitored break.
- On-device proctoring: people in frame, identity, mobile phones, headphones, books and extra screens, head and eye direction, voices, camera tampering and browser activity.
- Automatic submission when the time limit or the exam's violation limit is reached.
- Rule-based reporting: risk score, verdict, incident timeline with snapshots, graded answers and time spent per question.
- Candidates see only a warning banner and their warning and violation counters; incident details are visible to examiners only.

## Exam flow

1. Rules and consent
2. System check: camera, microphone, lighting, a single face and browser checks
3. Identity enrollment: reference photo and face descriptor
4. Assessment 1 (monitored, full screen)
5. Break, 45 minutes by default (camera off, not monitored)
6. Identity re-verification
7. Assessment 2 (monitored)
8. Report for the examiner

## Getting started

### Requirements

- Node.js 20 or later
- Chrome or Edge
- A webcam and a microphone

### Installation

```bash
git clone https://github.com/yarapranav/exam-monitor.git
cd exam-monitor
npm run setup   # installs dependencies and creates demo data
npm run dev     # starts the API and the web app
```

Open http://localhost:5173.

### Demo accounts

| Role | Email | Password |
|---|---|---|
| Admin | `admin@exam.local` | `admin123` |
| Candidate | `candidate@exam.local` | `candidate123` |

These accounts are for local evaluation only. Admin and candidate sessions are stored separately, so both portals can be open in the same browser. To skip the break while testing, use **End break now** on the admin Live monitor or Results page.

### Configuration

| Variable | Default | Description |
|---|---|---|
| `API_PORT` | `4580` | Port for the API server |
| `JWT_SECRET` | generated | Key used to sign login tokens. Set it in production. If unset, a random key is created on first start and stored in `server/data/jwt-secret`. |

Browsers allow camera access only on `https://` origins and on `localhost`, so a deployment used by remote candidates must be served over HTTPS.

### Resetting data

The SQLite database and snapshots are stored in `server/data/`. Delete the folder and run `npm run seed` to start again with demo data.

## Detection models

All models run in the candidate's browser and are published under permissive licenses that allow commercial use.

| Model | Purpose | Format | License |
|---|---|---|---|
| MediaPipe Face Landmarker | Face count, head direction, eyes and mouth | `.task` | Apache-2.0 |
| MediaPipe Hand Landmarker | Hand position, used for hand-over-face and to locate a phone held in the hand | `.task` | Apache-2.0 |
| EfficientDet-Lite0 (COCO) | People, mobile phones, books, laptops and monitors | `.tflite` | Apache-2.0 |
| SSD MobileNet V2 (Open Images V4) | Headphones and mobile phones, including partly visible ones | `.onnx` | Apache-2.0 |
| face-api.js with dlib face recognition | Matching the candidate against the enrolled photo | TensorFlow.js | MIT, public domain |

Speech and noise detection use the Web Audio API and do not require a model.

The two object detectors are used together. EfficientDet-Lite0 analyses the full camera frame about twice per second. SSD MobileNet V2 runs in a Web Worker and analyses one region at a time (hands, head and shoulders, ears, or the full frame), located from the face and hand landmarks, which improves detection of small or partly hidden objects. Mobile phones are checked by both models and their results are combined. Because over-ear headphones can resemble a phone to the COCO model, a phone reported next to the head is accepted only if the Open Images model does not identify headphones there.

All model files are included in the repository in `client/public/models/`, with their sources and licenses listed in [client/public/models/NOTICE.md](client/public/models/NOTICE.md). The ONNX model can be rebuilt from the original TensorFlow model with `client/scripts/convert_openimages_model.py`.

## Detection rules

An incident is recorded when a detector's confidence exceeds its threshold and the condition lasts for the minimum duration. High-severity incidents count as violations towards the exam's automatic submission limit.

| Incident | Condition | Minimum duration | Violation |
|---|---|---|---|
| Mobile phone | EfficientDet "cell phone" ≥ 25% or "remote" ≥ 40%; SSD "Mobile phone" ≥ 20–30% depending on the region. Raised by one sighting ≥ 40% or two sightings within 3 s. | none | Yes |
| Headphones | SSD "Headphones" ≥ 25%. Raised by one sighting ≥ 50% or two sightings within 8 s. | none | Yes |
| Multiple people | Two or more faces (≥ 50%) or bodies (EfficientDet "person" ≥ 50%) | 1.5 s | Yes |
| Candidate not in frame | No face and no body detected | 4 s | Yes |
| Identity mismatch | Face descriptor distance from the enrolled photo > 0.55 in two consecutive checks (every 12 s) | about 24 s | Yes |
| Looking away | Head turned left, right or up (nose offset > 15% of face width from the calibrated position), eyes turned away, or face turned out of view | 2 s (warning) | Every 5 warnings |
| Looking down | Head tilted down | 8 s (warning) | Every 5 warnings |
| Camera covered | Brightness < 18/255 or very low contrast | 2 s | Yes |
| Frozen camera | Mean frame change < 0.05 | 4 s | Yes |
| Virtual camera | Device name matches known virtual camera software | none | Yes |
| Tab switch or minimised window | Page hidden | none | Yes |
| Multiple monitors | Extended display reported by the browser | none | Yes |
| Book or paper | EfficientDet "book" ≥ 35% | 1.9 s | No |
| Laptop or extra monitor | EfficientDet "laptop" or "tv" ≥ 50% | 2.9 s | No |
| Another person's voice | Speech detected while the candidate's mouth is still | 2 s | No |
| Speech | Level > −50 dBFS, ≥ 14 dB above background noise, > 55% of energy in 300–3400 Hz | 1.5 s | No |
| Talking | Repeated jaw movement | 2.5 s | No |
| Loud noise | Level > −12 dBFS | none | No |
| Eyes closed | Eye-blink score > 55% | 4 s | No |
| Hand over face | Three or more hand landmarks within the face area | 4 s | No |
| Low light | Brightness < 50/255 | 5 s | No |
| Camera or microphone disconnected | Media track ended | 1.5 s | No |
| Focus left the window | Window lost focus | 0.3 s | No |
| Full screen exited | Document not in full screen | none | No |
| Window resized | Window narrower than 80% or shorter than 70% of the screen | none | No |
| Copy, paste, right-click, developer tools or print shortcut | Action blocked and recorded | none | No |

The automatic submission limit is configured per exam (default 5; 0 disables it). Each incident type has a weight in `shared/eventTypes.json`; the risk score is the sum of the weights, with long incidents counting up to twice, capped at 100. A score of 20 or more gives the verdict Review and 50 or more gives Flagged. Any mobile phone, identity mismatch, multiple people or virtual camera incident, or reaching the violation limit, also gives Flagged.

## Project structure

```
client/          React, TypeScript and Vite web application
  src/proctoring/  detection engine and model loading
  src/pages/       admin and candidate pages
  public/models/   detection models
server/          Node.js, Express and SQLite API
shared/          incident types, severities and weights
docs/            detailed documentation
```

See [docs/DETAILS.md](docs/DETAILS.md) for the full technical documentation.

## License

Released under the [MIT License](LICENSE). Third-party models, libraries and fonts are distributed under their own licenses, listed in [docs/DETAILS.md](docs/DETAILS.md#licenses).
