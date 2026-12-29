// Copies / downloads the ML models used for proctoring into public/ so the app
// works fully offline once installed. Safe to re-run; existing files are kept.
import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pub = join(root, 'public');
const modelsDir = join(pub, 'models');
const faceApiDir = join(modelsDir, 'face-api');
const wasmDir = join(pub, 'mediapipe-wasm');

for (const d of [modelsDir, faceApiDir, wasmDir]) mkdirSync(d, { recursive: true });

// 1. MediaPipe WASM runtime
const wasmSrc = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
if (existsSync(wasmSrc)) {
  cpSync(wasmSrc, wasmDir, { recursive: true });
  console.log('[models] copied MediaPipe wasm runtime');
} else {
  console.warn('[models] @mediapipe/tasks-vision not installed yet, skipping wasm copy');
}

// 1b. onnxruntime-web runtime (headphone detector)
const ortSrc = join(root, 'node_modules', 'onnxruntime-web', 'dist');
const ortDir = join(pub, 'ort');
if (existsSync(ortSrc)) {
  mkdirSync(ortDir, { recursive: true });
  for (const f of readdirSync(ortSrc)) {
    if (/^ort-wasm.*\.(wasm|mjs)$/.test(f)) cpSync(join(ortSrc, f), join(ortDir, f));
  }
  console.log('[models] copied onnxruntime-web runtime');
}
if (!existsSync(join(modelsDir, 'oiv4-ssd-mobilenet-v2.onnx'))) {
  console.warn('[models] Open Images model missing — run `python scripts/convert_openimages_model.py` (headphone detection is disabled until then)');
}

// 2. face-api models (identity verification)
const faceApiSrc = join(root, 'node_modules', '@vladmandic', 'face-api', 'model');
const wanted = ['tiny_face_detector_model', 'face_landmark_68_tiny_model', 'face_recognition_model'];
if (existsSync(faceApiSrc)) {
  for (const f of readdirSync(faceApiSrc)) {
    const dest = join(faceApiDir, f);
    if (wanted.some((w) => f.startsWith(w)) && !existsSync(dest)) cpSync(join(faceApiSrc, f), dest);
  }
  console.log('[models] face-api models ready');
} else {
  console.warn('[models] @vladmandic/face-api not installed yet, skipping');
}

// 3. MediaPipe task models
const downloads = [
  ['face_landmarker.task', 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task'],
  ['hand_landmarker.task', 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task'],
  ['efficientdet_lite0.tflite', 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite'],
];

for (const [name, url] of downloads) {
  const dest = join(modelsDir, name);
  if (existsSync(dest) && statSync(dest).size > 0) continue;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
    console.log(`[models] downloaded ${name}`);
  } catch (err) {
    console.warn(`[models] could not download ${name} (${err.message}); the app will load it from the CDN at runtime`);
  }
}
