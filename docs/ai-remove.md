# AI Remove

From the repository root run `python scripts/download_lama.py` with Python 3.11 or later.
This downloads the [Carve LaMa FP32 model](https://huggingface.co/Carve/LaMa-ONNX/blob/main/lama_fp32.onnx)
(208 MB) and verifies its SHA-256 before installation. Alternatively set
`LAMA_MODEL_PATH` to an existing copy on the server. With Docker Compose add
`- ./.models/lama_fp32.onnx:/container/.models/lama_fp32.onnx:ro` under the app's
volumes after downloading. Restart the server after changing weights.

Open a still JPEG, PNG or WebP in the editor. In Crop, choose a free aspect ratio,
draw a rectangle around the object with a small margin and click **AI Remove**.
Click the preview to inspect it at full resolution and download the edited PNG
before changing the selection. The result uses the original file alone. Other
editor adjustments and layers are excluded. Reopen the PNG for another pass.

The browser sends the source file to your imgcompress server. ONNX Runtime runs
on its CPU without a third-party inference service. One request per process runs
at a time. Cancelling stops the browser waiting but cannot interrupt a running
ONNX call. The input limit is the smaller of 32 MP and the upscale output limit.
Large rectangles may look soft because LaMa processes a 512 × 512 context tile.

To include real inference in tests, set `LAMA_MODEL_PATH` and run
`python -m unittest tests.unit.test_lama`.
