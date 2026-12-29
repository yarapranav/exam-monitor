# Third-party models

The files in this folder are pre-trained models distributed with Exam Monitor under their original licenses. They are not covered by the project's MIT license.

| File | Model | Source | Copyright | License |
|---|---|---|---|---|
| `face_landmarker.task` | MediaPipe Face Landmarker (float16, v1) | https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task | Google LLC | Apache-2.0 |
| `hand_landmarker.task` | MediaPipe Hand Landmarker (float16, v1) | https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task | Google LLC | Apache-2.0 |
| `efficientdet_lite0.tflite` | EfficientDet-Lite0 object detector, COCO (float16, v1) | https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite | Google LLC | Apache-2.0 |
| `oiv4-ssd-mobilenet-v2.onnx`, `oiv4-ssd-mobilenet-v2.classes.json` | SSD MobileNet V2 trained on Open Images V4, converted to ONNX with float16 weights (see `client/scripts/convert_openimages_model.py`) | https://tfhub.dev/google/openimages_v4/ssd/mobilenet_v2/1 (now hosted on Kaggle Models) | Google LLC | Apache-2.0. Training data: Open Images V4 annotations, CC BY 4.0 |
| `face-api/tiny_face_detector_model*`, `face-api/face_landmark_68_tiny_model*` | face-api.js tiny face detector and 68-point landmark model | https://github.com/vladmandic/face-api | Vincent Mühler, Vladimir Mandic | MIT |
| `face-api/face_recognition_model*` | Face recognition network based on the dlib ResNet model (128-d descriptors) | https://github.com/vladmandic/face-api, https://github.com/davisking/dlib-models | Davis E. King (original model); Vincent Mühler, Vladimir Mandic (port) | Original model: CC0 1.0 (public domain). Port: MIT |

License texts:

- Apache License 2.0: [LICENSE-Apache-2.0.txt](LICENSE-Apache-2.0.txt)
- MIT (face-api): [face-api/LICENSE](face-api/LICENSE)

The ONNX model is a modified version of the original: the network was exported to ONNX without its post-processing step, and its weights were stored as float16.
