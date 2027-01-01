/**
 * Zoomed second looks for a mobile phone with the COCO object model.
 *
 * On the whole 640x480 webcam frame a phone held at the ear, lying on the desk or held up
 * in front of the face is small, and the model often misses it, more so on a dim, low-contrast
 * camera. Enlarged, it is found far more often. Measured on 28 phone photos matched to a real
 * webcam's brightness, contrast and colour: 18 found on the whole frame alone, 24 with these
 * views added; on 93 phone-free frames from the same webcam they raised no false alarm.
 *
 * One kind of view is checked per object-detection run, in rotation (head, hands, a tile),
 * so the extra cost is one more small detection per run.
 */
export interface FaceBox { x0: number; y0: number; x1: number; y1: number }
export interface Point { x: number; y: number }

/** A source region of the frame (pixels) and the size it is drawn at for detection. */
export interface ZoomView { kind: 'head' | 'hand' | 'tile'; sx: number; sy: number; sw: number; sh: number; dw: number; dh: number }

/** A detection score below this in a zoomed view is ignored (the whole-frame pass uses 0.25). */
export const ZOOM_PHONE_MIN = 0.3;
const SQUARE = 320; // EfficientDet-Lite0's input size
const KINDS = ['head', 'hand', 'tile'] as const;
// Four overlapping tiles, each 60% of the frame.
const TILES: [number, number][] = [[0, 0], [0.4, 0], [0, 0.4], [0.4, 0.4]];

const square = (kind: ZoomView['kind'], cx: number, cy: number, side: number): ZoomView =>
  ({ kind, sx: cx - side / 2, sy: cy - side / 2, sw: side, sh: side, dw: SQUARE, dh: SQUARE });

/** Head and shoulders: a phone at the ear or held up in front of the face. */
export function headView(face: FaceBox, w: number, h: number): ZoomView {
  const fw = (face.x1 - face.x0) * w, fh = (face.y1 - face.y0) * h;
  return square('head', ((face.x0 + face.x1) / 2) * w, face.y0 * h + fh * 0.45, Math.max(fw * 2.2, fh * 1.9));
}

/** A square three times the hand's size around it: the phone it holds. */
export function handView(hand: Point[], w: number, h: number): ZoomView {
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
  for (const p of hand) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  return square('hand', ((x0 + x1) / 2) * w, ((y0 + y1) / 2) * h, Math.max((x1 - x0) * w, (y1 - y0) * h) * 3);
}

export function tileView(i: number, w: number, h: number): ZoomView {
  const [x, y] = TILES[i % TILES.length];
  return { kind: 'tile', sx: x * w, sy: y * h, sw: 0.6 * w, sh: 0.6 * h, dw: Math.round(0.6 * w), dh: Math.round(0.6 * h) };
}

/**
 * The views for one run. `turn` advances the rotation; a kind that is not possible right now
 * (no face, no hands) is skipped. Returns the views and the next turn.
 */
export function nextViews(turn: number, face: FaceBox | null, hands: Point[][], w: number, h: number): { views: ZoomView[]; turn: number } {
  for (let k = 0; k < KINDS.length; k++) {
    const t = turn + k;
    const kind = KINDS[t % KINDS.length];
    if (kind === 'head' && face) return { views: [headView(face, w, h)], turn: t + 1 };
    if (kind === 'hand' && hands.length) return { views: hands.slice(0, 2).map((hd) => handView(hd, w, h)), turn: t + 1 };
    if (kind === 'tile') return { views: [tileView(Math.floor(t / KINDS.length), w, h)], turn: t + 1 };
  }
  return { views: [], turn: turn + 1 };
}

/** A box found in the zoomed image, back in frame pixels. */
export function toFrame(box: { originX: number; originY: number; width: number; height: number }, v: ZoomView) {
  const kx = v.sw / v.dw, ky = v.sh / v.dh;
  return { originX: v.sx + box.originX * kx, originY: v.sy + box.originY * ky, width: box.width * kx, height: box.height * ky };
}
