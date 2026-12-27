# syntax=docker/dockerfile:1.7
# VARIANT=cpu (default) or cuda (AI denoise on an NVIDIA GPU, run with --runtime=nvidia)
ARG VARIANT=cpu

# ---------------------------------------------------------------- denoise model (build only)
# SCUNet real-noise weights (Apache-2.0, KAIR release) -> ONNX.  If this step
# fails the image is still built, just without AI denoise.
FROM python:3.13-slim AS model
RUN pip install --no-cache-dir torch==2.8.0 --index-url https://download.pytorch.org/whl/cpu \
 && pip install --no-cache-dir einops==0.8.1 onnx==1.19.0 onnxruntime==1.23.2 numpy
ADD --checksum=sha256:fa78899ba2caec9d235a900e91d96c689da71c42029230c2028b00f09f809c2e \
    https://github.com/cszn/KAIR/releases/download/v1.0/scunet_color_real_psnr.pth /build/scunet_color_real_psnr.pth
COPY tools/denoise_model /build/tools
RUN mkdir -p /out \
 && (python /build/tools/export_onnx.py /build/scunet_color_real_psnr.pth /out/scunet_real_256.onnx \
     || (echo "WARNING: denoise model export failed - image without AI denoise" && rm -f /out/*.onnx)) \
 && cp /build/tools/LICENSE-SCUNet /out/
# removing objects: LaMa inpainting (Apache-2.0), ONNX from opencv_zoo (Apache-2.0).  Its
# weights are block-quantized, which onnxruntime cannot run on the graphics card: store them
# as float32 (same network; if this fails, the original still works on the processor)
ADD --checksum=sha256:7df918ac3921d3daf0aae1d219776cf0dc4e4935f035af81841b40adcf74fdf2 \
    https://media.githubusercontent.com/media/opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/inpainting_lama/inpainting_lama_2025jan.onnx \
    /build/lama_q.onnx
COPY tools/lama_model /build/lama
RUN python /build/lama/dequantize.py /build/lama_q.onnx /out/lama_inpaint.onnx \
 && python -c "import onnxruntime as o; o.InferenceSession('/out/lama_inpaint.onnx', providers=['CPUExecutionProvider'])" \
 || (echo "WARNING: LaMa dequantize failed - using the quantized model (processor only)" && cp /build/lama_q.onnx /out/lama_inpaint.onnx)

# ---------------------------------------------------------------- app
FROM python:3.13-slim
ARG VARIANT

RUN apt-get update \
 && apt-get install -y --no-install-recommends libimage-exiftool-perl libgl1 libglib2.0-0 ffmpeg fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
 && if [ "$VARIANT" = "cuda" ]; then \
      # CUDA 12 build: the last line that still supports Pascal cards (GTX 10xx)
      pip install --no-cache-dir "onnxruntime-gpu[cuda,cudnn]==1.26.0" "nvidia-cudnn-cu12==9.8.0.87"; \
    else \
      pip install --no-cache-dir onnxruntime==1.32.0; \
    fi

COPY --from=model /out/ /app/models/
# depth model for the lens blur: Depth Anything V2 Small (Apache-2.0), ONNX
# export by fabio-sim/Depth-Anything-ONNX (MIT) - a data file, pinned by hash
ADD --chmod=644 --checksum=sha256:46c4e8eeda3a27f34701831b6a2ec7753d7b38779b215acb5633424703deed8f \
    https://github.com/fabio-sim/Depth-Anything-ONNX/releases/download/v2.0.0/depth_anything_v2_vits_dynamic.onnx \
    /app/models/depth_anything_v2_vits.onnx
# (LaMa comes from the model stage, see above)
# subject mask: ISNet / DIS general use (Apache-2.0), ONNX as published by rembg (MIT)
ADD --chmod=644 --checksum=sha256:60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a \
    https://github.com/danielgatis/rembg/releases/download/v0.0.0/isnet-general-use.onnx \
    /app/models/isnet_general.onnx
COPY app ./app
COPY static ./static
COPY LICENSE THIRD_PARTY_NOTICES.md ./
LABEL org.opencontainers.image.title="Darkroom for Immich" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.source="https://github.com/schgucke87/darkroom-for-immich" \
      org.opencontainers.image.description="Fotos aus Immich entwickeln - unabhängiges Projekt, nicht mit Immich/FUTO verbunden"

ENV DATA_DIR=/data \
    PROXY_SIZE=2048 \
    CACHE_MB=2000 \
    MEM_IMAGES=2 \
    DENOISE_MODEL=/app/models/scunet_real_256.onnx \
    DEPTH_MODEL=/app/models/depth_anything_v2_vits.onnx \
    LAMA_MODEL=/app/models/lama_inpaint.onnx \
    SUBJECT_MODEL=/app/models/isnet_general.onnx \
    DARKROOM_VARIANT=${VARIANT} \
    PYTHONUNBUFFERED=1
VOLUME /data
EXPOSE 8080

HEALTHCHECK --interval=60s --timeout=5s CMD python -c "import urllib.request,sys; urllib.request.urlopen('http://127.0.0.1:8080/healthz')" || exit 1

# starts uvicorn, and again after a crash (e.g. memory full)
CMD ["python", "-m", "app.serve"]
