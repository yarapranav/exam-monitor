# Exam Monitor

Exam Monitor is a web application for running proctored online examinations. Examiners create exams and review results in the admin portal. Candidates take exams in the candidate portal while the application monitors the camera, microphone, screen and browser. Video is analysed in the candidate's browser; only incidents, snapshots, periodic screenshots and summary counters are sent to the server.

## Features

- Admin portal: exam editor (multiple-choice and coding questions), candidate management, live monitoring, results and per-candidate reports.
- Candidate portal: rules and consent, system check, identity enrollment, two timed assessments separated by an unmonitored break.
- On-device proctoring: people in frame, identity, mobile phones, headphones, books and extra screens, head and eye direction, voices, camera tampering and browser activity.
- Required screen sharing (per exam, on by default): the candidate shares their entire screen, screenshots are kept for the examiner, and stopping the share is a violation.
- Automatic submission when the time limit or the exam's violation limit is reached.
- Rule-based reporting: risk score, verdict, incident timeline with snapshots, graded answers and time spent per question.
- Candidates see only a warning banner and their warning and violation counters; incident details are visible to examiners only.

## Exam flow

1. Rules and consent
2. System check: camera, microphone, lighting, only one person in view, no mobile phone, no headphones (each blocks the next step; checked with the same detectors as the exam) and browser checks
3. Identity enrollment: reference photo and face descriptor
4. Share the entire screen and enter full screen
5. Assessment 1 (monitored)
6. Break, 45 minutes by default (camera and screen sharing off, not monitored)
7. Identity re-verification
8. Assessment 2 (monitored)
9. Report for the examiner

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

### Tests

```bash
npm test        # server and client unit tests
```

### Demo accounts

| Role | Email | Password |
|---|---|---|
| Admin | `admin@exam.local` | `admin123` |
| Candidate | `candidate@exam.local` | `candidate123` |

These accounts are for local evaluation only. Admin and candidate sessions are stored separately, so both portals can be open in the same browser. To skip the break while testing, use **End break now** on the admin Live monitor or Results page.

### Configuration

| Variable | Default | Description |
|---|---|---|
| `API_PORT` or `PORT` | `4580` | Port for the server |
| `DATA_DIR` | `server/data` | Folder for the database, snapshots and screenshots. On a host with an ephemeral disk, point it at a persistent volume. |
| `PUBLIC_URL` | from the request | Public address used in `robots.txt` and `sitemap.xml`, for example `https://exams.example.edu` |
| `TRUST_PROXY` | private networks | Proxies whose `X-Forwarded-*` headers are trusted (Express `trust proxy` setting). Needed for secure cookies and HSTS behind a hosting proxy. |

### Hosting

```bash
npm run setup
npm run build   # builds the web app into client/dist
npm start       # serves the web app and the API on one port
```

Browsers allow camera and screen access only on `https://` origins and on `localhost`, so a deployment used by remote candidates must be served over HTTPS. On HTTPS the server marks login cookies `Secure` and sends `Strict-Transport-Security`.

### Security

- Logins are random session tokens kept in `HttpOnly`, `SameSite=Strict` cookies, separate for the admin and candidate portals. The server stores only a hash of each token. Sessions last 12 hours, and signing out ends the session on the server.
- Requests that change data must come from the app's own origin and carry the app's request header.
- Every response carries a Content-Security-Policy, `X-Frame-Options: DENY`, `X-Content-Type-Options`, `Referrer-Policy` and a `Permissions-Policy` limited to camera, microphone, screen capture and full screen.
- `robots.txt` allows search engines to index the sign-in page only. Unknown addresses return 404.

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

For identity checks, the face used is the one MediaPipe is tracking, so another face-like object in view cannot be compared by mistake. The enrolment descriptor is the average of 5 frames. During the exam the face is compared up to twice a second while it is turned to the camera (not while talking or with a hand over the face), and the verdict takes the best frame of the last 3 seconds.

Speech and noise detection use the Web Audio API and do not require a model.

The two object detectors are used together. EfficientDet-Lite0 analyses the full camera frame about twice per second and, on each pass, one enlarged view in rotation (head and shoulders, the hands, or a quarter of the frame), where a phone held at the ear, held up in front of the face or lying on the desk is found more reliably than in the full frame. SSD MobileNet V2 runs in a Web Worker and analyses one region at a time (hands, head and shoulders, ears, or the full frame), located from the face and hand landmarks, which improves detection of small or partly hidden objects. Mobile phones are checked by both models and their results are combined. Because over-ear headphones can resemble a phone to the COCO model, a phone reported next to the head is accepted only once the Open Images model has looked at the head and not identified headphones there; that check is run next, so the wait is short. A phone held upright in front of the face is accepted at once, because headphones are never there. After a first possible sighting, EfficientDet looks again on every tick for 2 seconds, so the confirming sighting follows quickly. A phone with its screen off is found mainly by EfficientDet: on a recording from a dim webcam it was flagged within 0.5 to 1.6 s in every position, with no false alarms on phone-free frames from the same camera.

All model files are included in the repository in `client/public/models/`, with their sources and licenses listed in [client/public/models/NOTICE.md](client/public/models/NOTICE.md). The ONNX model can be rebuilt from the original TensorFlow model with `client/scripts/convert_openimages_model.py`.

## Detection rules

An incident is recorded when a detector's confidence exceeds its threshold and the condition lasts for the minimum duration. High-severity incidents count as violations towards the exam's automatic submission limit.

| Incident | Condition | Minimum duration | Violation |
|---|---|---|---|
| Mobile phone | EfficientDet "cell phone" ≥ 25% or "remote" ≥ 40% in the full frame, "cell phone" ≥ 30% in an enlarged view; SSD "Mobile phone" ≥ 20–30% depending on the region. Raised by one sighting ≥ 40% or two sightings within 3 s. | none | Yes |
| Headphones | SSD "Headphones" ≥ 25%. Raised by one sighting ≥ 50% or two sightings within 8 s. | none | Yes |
| Multiple people | Two or more faces (≥ 50%) or bodies (EfficientDet "person" ≥ 50%) | 1.5 s | Yes |
| Candidate not in frame | No face and no body detected | 4 s | Yes |
| Identity mismatch | Face descriptor distance from the enrolled photo > 0.5 in every frame of the last 3 s (at least 3 frames; up to 2 frames a second) | about 3 to 4 s | Yes |
| Looking away | Head turned left, right or up (nose offset > 15% of face width from the calibrated position), eyes turned away, or face turned out of view | 2 s (warning) | Every 5 warnings |
| Looking down | Head tilted down | 8 s (warning) | Every 5 warnings |
| Camera covered or showing a "camera off" picture | Brightness < 18/255, contrast < 6, or (with no face found) edge detail < 3 | 2 s | Yes |
| Camera turned off or disconnected | Video track ended, muted (privacy switch) or disabled | 1.5 s | Yes |
| Screen sharing stopped | The shared screen's track ended | none | Yes |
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
| Microphone disconnected | Audio track ended | 1.5 s | No |
| Focus left the window | Window lost focus | 0.3 s | No |
| Full screen exited | Document not in full screen | none | No |
| Window resized | Window narrower than 80% or shorter than 70% of the screen | none | No |
| Copy, paste, right-click, developer tools or print shortcut | Action blocked and recorded | none | No |

While the camera is off, covered or frozen, the required screen share is stopped, or the face at the camera does not match the enrolled photo, the candidate's exam is hidden behind a notice until the problem is fixed; the timer keeps running. After a face mismatch the exam reopens as soon as the enrolled candidate is recognised again (about 1 to 2 s after they face the camera). A face that does not match at the identity check before an assessment (or when resuming after a reload) cannot continue; the candidate can only try again.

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
