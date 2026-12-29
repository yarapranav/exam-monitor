// Runs Google's Open Images V4 SSD MobileNet V2 detector (Apache-2.0; converted to
// ONNX by scripts/convert_openimages_model.py) off the main thread so inference never
// blocks the exam UI. Receives 300×300 ImageBitmaps, returns labelled boxes.
import * as ort from 'onnxruntime-web/webgpu';

const SIZE = 300;
const ANCHORS = 1917;
const CLASSES = 602;
const MODEL = 'oiv4-ssd-mobilenet-v2';
const TARGET_CLASSES = ['Headphones', 'Mobile phone'];

/** box: x, y, w, h as fractions of the input image */
export interface WorkerHit { label: string; score: number; box: [number, number, number, number] }
export interface WorkerResult { hits: WorkerHit[]; best: Record<string, number> }

type Request =
  | { id: number; type: 'init'; base: string }
  | { id: number; type: 'detect'; bitmap: ImageBitmap; threshold: number };

const scope = self as unknown as DedicatedWorkerGlobalScope;

let session: ort.InferenceSession | null = null;
let targets: { col: number; label: string }[] = [];
let ctx: OffscreenCanvasRenderingContext2D | null = null;

async function init(base: string): Promise<string> {
  ort.env.wasm.wasmPaths = `${base}/ort/`;
  ort.env.wasm.numThreads = 1; // threads need cross-origin isolation, which the dev server doesn't set

  const { columns }: { columns: string[] } = await (await fetch(`${base}/models/${MODEL}.classes.json`)).json();
  targets = TARGET_CLASSES.map((label) => ({ col: columns.indexOf(label), label })).filter((t) => t.col >= 0);
  if (!targets.length) throw new Error('Target classes not found in model');

  const modelUrl = `${base}/models/${MODEL}.onnx`;
  const gpu = (scope.navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  const hasGpu = !!gpu && !!(await gpu.requestAdapter().catch(() => null));
  for (const backend of hasGpu ? ['webgpu', 'wasm'] : ['wasm']) {
    try {
      const s = await ort.InferenceSession.create(modelUrl, { executionProviders: [backend], graphOptimizationLevel: 'all' });
      // The first run compiles GPU shaders (~4 s on integrated graphics): do it now, not mid-exam.
      await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', new Float32Array(SIZE * SIZE * 3), [1, SIZE, SIZE, 3]) });
      session = s;
      ctx = new OffscreenCanvas(SIZE, SIZE).getContext('2d', { willReadFrequently: true });
      return backend;
    } catch (err) {
      if (backend === 'wasm') throw err;
      console.warn('[open-images] WebGPU failed, falling back to WASM', err);
    }
  }
  throw new Error('No ONNX backend available');
}

const iou = (a: WorkerHit['box'], b: WorkerHit['box']) => {
  const ix = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
  const iy = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
  const inter = ix * iy;
  return inter / (a[2] * a[3] + b[2] * b[3] - inter || 1);
};

async function detect(bitmap: ImageBitmap, threshold: number): Promise<WorkerResult> {
  if (!session || !ctx) throw new Error('Not initialised');
  ctx.drawImage(bitmap, 0, 0, SIZE, SIZE);
  bitmap.close();
  // NHWC, scaled to [-1, 1] as the model was trained.
  const px = ctx.getImageData(0, 0, SIZE, SIZE).data;
  const input = new Float32Array(SIZE * SIZE * 3);
  for (let i = 0, j = 0; j < px.length; j += 4) {
    input[i++] = px[j] / 127.5 - 1;
    input[i++] = px[j + 1] / 127.5 - 1;
    input[i++] = px[j + 2] / 127.5 - 1;
  }
  const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, SIZE, SIZE, 3]) });
  const boxes = out[session.outputNames.find((n) => n.startsWith('boxes'))!].data as Float32Array; // [1, 1917, 4] ymin, xmin, ymax, xmax
  const scores = out[session.outputNames.find((n) => n.startsWith('scores'))!].data as Float32Array; // [1, 1917, 602]

  const kept: WorkerHit[] = [];
  const best: Record<string, number> = {};
  for (const { col, label } of targets) {
    const hits: WorkerHit[] = [];
    let max = 0;
    for (let a = 0; a < ANCHORS; a++) {
      const s = scores[a * CLASSES + col];
      if (s > max) max = s;
      if (s >= threshold) {
        const [y0, x0, y1, x1] = [boxes[a * 4], boxes[a * 4 + 1], boxes[a * 4 + 2], boxes[a * 4 + 3]];
        hits.push({ label, score: s, box: [x0, y0, x1 - x0, y1 - y0] });
      }
    }
    best[label] = max; // reported even below threshold, for calibration
    hits.sort((x, y) => y.score - x.score);
    const perClass: WorkerHit[] = [];
    for (const h of hits) if (perClass.every((k) => iou(k.box, h.box) < 0.5)) perClass.push(h);
    kept.push(...perClass.slice(0, 5));
  }
  return { hits: kept, best };
}

scope.onmessage = async (e: MessageEvent<Request>) => {
  const m = e.data;
  try {
    if (m.type === 'init') scope.postMessage({ id: m.id, ok: true, backend: await init(m.base) });
    else scope.postMessage({ id: m.id, ok: true, result: await detect(m.bitmap, m.threshold) });
  } catch (err) {
    scope.postMessage({ id: m.id, ok: false, error: String((err as Error)?.message ?? err) });
  }
};
