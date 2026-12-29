import * as faceapi from '@vladmandic/face-api';

// Euclidean distance between 128-d face descriptors; < ~0.5 is the same person.
export const MATCH_THRESHOLD = 0.55;

// The tiny detector is only used to crop faces for recognition (MediaPipe does
// presence/counting), so favour recall: a 0.5 threshold misses many real webcam faces.
const detectorOptions = () => new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.3 });

/** Descriptors for every face found, largest (closest to the camera) first. */
export async function describeFaces(input: HTMLVideoElement): Promise<Float32Array[]> {
  const results = await faceapi.detectAllFaces(input, detectorOptions()).withFaceLandmarks(true).withFaceDescriptors();
  return results
    .sort((a, b) => b.detection.box.area - a.detection.box.area)
    .map((r) => r.descriptor);
}

export function faceDistance(a: ArrayLike<number>, b: ArrayLike<number>): number {
  return faceapi.euclideanDistance(Array.from(a), Array.from(b));
}

// Best (smallest) distance of any face in the frame to the reference descriptor.
export function bestMatch(descriptors: Float32Array[], reference: ArrayLike<number>): number | null {
  if (!descriptors.length) return null;
  return Math.min(...descriptors.map((d) => faceDistance(d, reference)));
}
