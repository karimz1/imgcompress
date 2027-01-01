# AI Remove

Build and run this branch from the repository root with BuildKit enabled.

```sh
docker build -t imgcompress:lama .
docker run --rm -p 127.0.0.1:3002:5000 imgcompress:lama
```

Open http://localhost:3002. The default Compose file uses the published latest image.
The local build downloads the [Carve LaMa FP32 model](https://huggingface.co/Carve/LaMa-ONNX/blob/main/lama_fp32.onnx)
(208 MB), checks its SHA-256 and runs a sample inference as the runtime user.
No model volume or runtime download is required. Outside Docker the server checks
`LAMA_MODEL_PATH` first, then `lama_fp32.onnx` in `IMGCOMPRESS_MODEL_HOME`
(default `.models`).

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
