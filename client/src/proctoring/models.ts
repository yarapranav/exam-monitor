import { FaceLandmarker, FilesetResolver, HandLandmarker, ObjectDetector } from '@mediapipe/tasks-vision';
import * as faceapi from '@vladmandic/face-api';
import { OpenImagesDetector } from './OpenImagesDetector';

// Models are copied into /public by scripts/fetch-models.mjs on install; if a
// file is missing we fall back to Google's model CDN.
const MP_CDN = 'https://storage.googleapis.com/mediapipe-models';
const MODELS = {
  face: ['/models/face_landmarker.task', `${MP_CDN}/face_landmarker/face_landmarker/float16/1/face_landmarker.task`],
  hands: ['/models/hand_landmarker.task', `${MP_CDN}/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task`],
  // Lite0 (320 px) rather than Lite2 (448 px): it runs on the page's main thread, and
  // Lite2 took ~200 ms per frame on integrated graphics, which made the exam page stutter.
  // Phones are mainly caught by the Open Images model in its worker.
  objects: ['/models/efficientdet_lite0.tflite', `${MP_CDN}/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite`],
} as const;

export const OBJECT_CLASSES = ['person', 'cell phone', 'remote', 'book', 'laptop', 'tv'];

export interface VisionModels {
  face: FaceLandmarker;
  objects: ObjectDetector;
  hands: HandLandmarker | null;
  /** headphones + phones (Open Images); null if the model is unavailable */
  openImages: OpenImagesDetector | null;
}

async function resolveModel([local, remote]: readonly [string, string]) {
  try {
    const r = await fetch(local, { method: 'HEAD' });
    // Vite answers unknown paths with index.html, so check the content type too.
    if (r.ok && !(r.headers.get('content-type') || '').includes('text/html')) return local;
  } catch { /* fall through */ }
  return remote;
}

// GPU is much faster but not available everywhere; retry on CPU if it fails.
async function withDelegate<T>(create: (delegate: 'GPU' | 'CPU') => Promise<T>): Promise<T> {
  try {
    return await create('GPU');
  } catch (err) {
    console.warn('[proctor] GPU delegate unavailable, using CPU', err);
    return create('CPU');
  }
}

// Clears a cached promise on failure so the next call retries.
function once<T>(load: () => Promise<T>) {
  let p: Promise<T> | null = null;
  return () => {
    p ??= load();
    p.catch(() => { p = null; });
    return p;
  };
}

const loadFileset = once(() => FilesetResolver.forVisionTasks('/mediapipe-wasm'));

/** Loaded on its own so the system check can count faces before the heavier models are ready. */
export const loadFaceLandmarker = once(async () => {
  const [fileset, facePath] = await Promise.all([loadFileset(), resolveModel(MODELS.face)]);
  return withDelegate((delegate) =>
    FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: facePath, delegate },
      runningMode: 'VIDEO',
      numFaces: 4,
      outputFaceBlendshapes: true,
      minFaceDetectionConfidence: 0.5,
      minFacePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    }),
  );
});

let visionPromise: Promise<VisionModels> | null = null;

export function loadVisionModels(): Promise<VisionModels> {
  visionPromise ??= (async () => {
    const [fileset, handPath, objectPath] = await Promise.all([
      loadFileset(), resolveModel(MODELS.hands), resolveModel(MODELS.objects),
    ]);
    const face = await loadFaceLandmarker();
    const objects = await withDelegate((delegate) =>
      ObjectDetector.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: objectPath, delegate },
        runningMode: 'VIDEO',
        scoreThreshold: 0.2, // per-class thresholds are applied in ProctorEngine
        maxResults: 10,
        categoryAllowlist: OBJECT_CLASSES,
      }),
    );
    // Hand tracking only powers the "hand over face" signal, so it is optional.
    const hands = await withDelegate((delegate) =>
      HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: handPath, delegate },
        runningMode: 'VIDEO',
        numHands: 2,
      }),
    ).catch((err) => {
      console.warn('[proctor] hand landmarker failed to load', err);
      return null;
    });
    // Optional as well: COCO has no headphone class and is weak on partly
    // visible phones, so an Open Images model covers both.
    const openImages = await OpenImagesDetector.load();
    return { face, objects, hands, openImages };
  })();
  visionPromise.catch(() => { visionPromise = null; });
  return visionPromise;
}

const warmed = new WeakSet<object>();

/**
 * Runs each model once on the camera image. A GPU model compiles its shaders on its first
 * run, which froze the page for several seconds on integrated graphics (face ~3 s, objects
 * ~5 s, hands ~2.5 s). Doing it here, while "loading" is still shown, keeps that freeze out
 * of the exam. It uses the live camera because the face-landmark stage only runs when a
 * face is in view. Each model is warmed once per page load.
 */
export async function warmUpVision(models: VisionModels, video: HTMLVideoElement): Promise<void> {
  if (video.readyState < 2) {
    await Promise.race([
      new Promise((res) => video.addEventListener('loadeddata', res, { once: true })),
      new Promise((res) => setTimeout(res, 5000)),
    ]);
  }
  if (video.readyState < 2) return;
  const steps: [object, () => unknown][] = [
    [models.face, () => models.face.detectForVideo(video, performance.now())],
    [models.objects, () => models.objects.detectForVideo(video, performance.now())],
  ];
  const hands = models.hands;
  if (hands) steps.push([hands, () => hands.detectForVideo(video, performance.now())]);
  for (const [model, run] of steps) {
    if (warmed.has(model)) continue;
    await new Promise((res) => setTimeout(res, 0)); // let the page repaint between models
    try {
      run();
      warmed.add(model);
    } catch (err) {
      console.warn('[proctor] warm-up failed', err);
    }
  }
}

let faceApiPromise: Promise<void> | null = null;

export function loadFaceApi(): Promise<void> {
  faceApiPromise ??= (async () => {
    // The bundled tfjs has these at runtime; face-api's typings only declare a subset.
    const tf = faceapi.tf as unknown as {
      setBackend?(b: string): Promise<boolean>;
      ready?(): Promise<void>;
    };
    // WebGL is fastest but fails on some GPUs/drivers; fall back to CPU.
    let ok = false;
    try { ok = !!(await tf.setBackend?.('webgl')); } catch { /* fall through */ }
    if (!ok) {
      console.warn('[proctor] face-api WebGL backend unavailable, using CPU');
      await tf.setBackend?.('cpu');
    }
    await tf.ready?.();
    const uri = '/models/face-api';
    await Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri(uri),
      faceapi.nets.faceLandmark68TinyNet.loadFromUri(uri),
      faceapi.nets.faceRecognitionNet.loadFromUri(uri),
    ]);
  })();
  faceApiPromise.catch(() => { faceApiPromise = null; });
  return faceApiPromise;
}

export const loadAllModels = () => Promise.all([loadVisionModels(), loadFaceApi()]);
