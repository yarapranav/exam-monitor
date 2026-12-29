"""
Builds public/models/oiv4-ssd-mobilenet-v2.onnx (+ .classes.json), the headphone and
phone detector used by the exam monitor.

Source model: Google "openimages_v4/ssd/mobilenet_v2" (Kaggle Models / TF Hub),
licensed Apache-2.0, trained on Open Images V4 (annotations CC BY 4.0). It detects
600 object classes, including Headphones and Mobile phone.

What this script does:
  1. downloads the TF1 Hub module,
  2. cuts out the network between image pre-processing and non-max suppression
     (input 1x300x300x3 scaled to [-1, 1]; outputs decoded boxes [1,1917,4] and
     sigmoid scores [1,1917,602]) and converts it to ONNX with tf2onnx,
  3. stores the weights as float16 with a Cast back to float32 (half the download,
     same results; ONNX Runtime folds the casts when the model loads),
  4. writes the class table. Non-max suppression runs in the browser worker.

Requirements (Python 3.10):
    pip install "tensorflow==2.15.1" "tf2onnx==1.16.1" "onnx==1.16.2" "numpy<2"

Usage (from the client folder):
    python scripts/convert_openimages_model.py
"""
import json
import tarfile
import tempfile
import urllib.request
from pathlib import Path

import numpy as np
import onnx
import tensorflow as tf
import tf2onnx
from onnx import TensorProto, helper, numpy_helper

URL = "https://tfhub.dev/google/openimages_v4/ssd/mobilenet_v2/1?tf-hub-format=compressed"
OUT_DIR = Path(__file__).resolve().parent.parent / "public" / "models"
NAME = "oiv4-ssd-mobilenet-v2"


def download(dest: Path) -> Path:
    archive = dest / "model.tar.gz"
    urllib.request.urlretrieve(URL, archive)
    out = dest / "model"
    with tarfile.open(archive) as t:
        try:
            t.extractall(out, filter="data")
        except TypeError:  # Python < 3.10.12 has no extraction filters: check paths by hand
            for member in t.getmembers():
                target = (out / member.name).resolve()
                if not member.isfile() or out.resolve() not in target.parents:
                    raise RuntimeError(f"unexpected archive entry: {member.name}")
            t.extractall(out)
    return out


def convert(src: Path, out_onnx: Path) -> dict:
    tf.compat.v1.disable_eager_execution()
    g = tf.Graph()
    with g.as_default(), tf.compat.v1.Session(graph=g) as sess:
        tf.compat.v1.saved_model.loader.load(sess, [], str(src))
        graph_def = g.as_graph_def()
        a, b = sess.run(["hub_input/Const:0", "hub_input/Const_1:0"])
    dec = lambda arr: [v.decode("utf-8") for v in arr]
    a, b = dec(a), dec(b)
    names, mids = (b, a) if a[1].startswith("/m/") else (a, b)

    g2 = tf.Graph()
    with g2.as_default():
        x = tf.compat.v1.placeholder(tf.float32, [1, 300, 300, 3], name="images")
        boxes, scores = tf.compat.v1.import_graph_def(
            graph_def, input_map={"Preprocessor/sub:0": x},
            return_elements=["Postprocessor/Reshape_2:0", "Postprocessor/Slice:0"], name="m")
        tf.identity(tf.reshape(boxes, [1, 1917, 4]), name="boxes")
        tf.identity(tf.reshape(scores, [1, 1917, 602]), name="scores")
        sub = tf.compat.v1.graph_util.extract_sub_graph(g2.as_graph_def(), ["boxes", "scores"])
    tf2onnx.convert.from_graph_def(sub, input_names=["images:0"], output_names=["boxes:0", "scores:0"],
                                   opset=13, output_path=str(out_onnx))
    # Output column c is class label c + 1 (label 0 is the background).
    return {"source": "google/openimages_v4/ssd/mobilenet_v2 (Apache-2.0), Open Images V4 (annotations CC BY 4.0)",
            "columns": [names[c + 1] for c in range(602)], "mids": [mids[c + 1] for c in range(602)]}


def weights_to_fp16(path: Path) -> None:
    m = onnx.load(str(path))
    g = m.graph
    inits, casts = [], []
    for init in g.initializer:
        if init.data_type == TensorProto.FLOAT and np.prod(init.dims) >= 256:
            h = numpy_helper.from_array(numpy_helper.to_array(init).astype(np.float16), init.name + "__fp16")
            inits.append(h)
            casts.append(helper.make_node("Cast", [h.name], [init.name], to=TensorProto.FLOAT, name=init.name + "__cast"))
        else:
            inits.append(init)
    del g.initializer[:]
    g.initializer.extend(inits)
    nodes = casts + list(g.node)
    del g.node[:]
    g.node.extend(nodes)
    m.producer_name = "exam-monitor (from google/openimages_v4/ssd/mobilenet_v2, Apache-2.0)"
    onnx.checker.check_model(m)
    onnx.save(m, str(path))


if __name__ == "__main__":
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        src = download(Path(tmp))
        out = OUT_DIR / f"{NAME}.onnx"
        classes = convert(src, out)
    weights_to_fp16(out)
    (OUT_DIR / f"{NAME}.classes.json").write_text(json.dumps(classes), encoding="utf-8")
    print(f"Wrote {out} ({out.stat().st_size / 1e6:.1f} MB)")
