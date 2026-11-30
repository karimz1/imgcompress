FROM ghcr.io/karimz1/devcontainer-image-only-for-devs:2026-11
#FROM my-base-image

# Install Python dependencies
ARG IMGCOMPRESS_OCR_LANGUAGES="eng deu"
RUN set --; for lang in $IMGCOMPRESS_OCR_LANGUAGES; do set -- "$@" "tesseract-ocr-$(printf '%s' "$lang" | tr '_' '-')"; done; \
    apt-get update && apt-get install -y --no-install-recommends libcairo2 tesseract-ocr "$@" && \
    rm -rf /var/lib/apt/lists/*
COPY requirements-dev.txt .
RUN pip install --upgrade pip && \
    pip install --no-cache-dir -r requirements-dev.txt

# Install Codex CLI
ENV PATH="/root/.local/bin:${PATH}"
RUN curl -fsSL https://chatgpt.com/codex/install.sh | sh
# Verify installation
RUN codex --version

ENTRYPOINT ["/bin/sh"]
