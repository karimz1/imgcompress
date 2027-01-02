# AI Remove

Build and run this branch from the repository root with BuildKit enabled.

```sh
docker build -t imgcompress:lama .
docker run --rm -p 127.0.0.1:3002:5000 imgcompress:lama
```

Open http://localhost:3002. The default Compose file uses the published latest image.
The container build downloads and checksum-verifies the inpainting weights automatically
and runs a startup inference check as the runtime user. No model volume or runtime
download is required. Outside Docker, the container checks `LAMA_MODEL_PATH` first,
then `lama_fp32.onnx` in `IMGCOMPRESS_MODEL_HOME` (default `.models`).

## How to use

1. Open a still JPEG, PNG or WebP in the image editor.
2. Open the **AI Remove** tab next to **Crop** and draw a tight box around the object,
   logo, watermark or text you want to remove. On small screens, use **AI Remove**
   in the bottom bar. Drag the box to move it, or use its corner handles to resize it.
   The removal selection is independent of the Crop selection.
3. Choose a removal preset:
   - **Remove logo**: tight margin for crisp logo edges and drop shadows.
   - **Remove watermark**: native-resolution strip processing for overlays and long watermarks.
   - **Remove text**: minimal margin to keep nearby details sharp.
   - **Remove object**: balanced margin and smooth edge blend for everyday objects.
   - **Remove person**: wider margin and context for silhouettes and cast shadows.
4. Click **Remove** and wait for the high-quality pass to finish.
5. Compare the result with the original, inspect the full-resolution preview and download the edited PNG.

Only the selected area (plus the small preset margin) is modified. Every pixel outside
that margin stays identical to the original file. Other editor adjustments and layers
are excluded; reopen the downloaded PNG if you want to run another pass.

## Privacy, limits and performance

The browser sends the source file only to your own imgcompress container. Inference
runs locally on CPU without any third-party service. High-quality processing prioritizes
clean, detailed fills over speed and can take several seconds on large selections.
One inference pass runs at a time per process. Cancelling stops the browser from
waiting, though an in-flight CPU pass finishes in the background. The input limit is
the smaller of 32 MP and the configured upscale output limit.

The model is loaded lazily on the first AI Remove request (not at container startup) and
unloaded automatically after 5 minutes of idle time (`LAMA_IDLE_UNLOAD_SECONDS`, set `0`
to keep it loaded). Measured peak memory is roughly 1.05 GB even on 24 MP photos with
large selections, so a container with at least 2 GB of available RAM (for example on a
6 GB NAS shared with other containers) can run it safely.

To include real-model regression tests locally, set `LAMA_MODEL_PATH` and run:

```sh
python -m pytest tests/unit/test_lama.py
```

## Technical note

AI Remove uses the Apache-2.0 licensed `big-lama` ONNX export (`lama_fp32.onnx`,
208 MB, SHA-256 verified at build time) running on ONNX Runtime CPU (linux/amd64 and
linux/arm64). Small selections run at native 1:1 pixel scale inside a 512 x 512 context
window, long thin selections use overlapping 512 x 512 strip tiles, and large selections
use a two-stage coarse-to-fine tiled refinement pass with feathered compositing.
