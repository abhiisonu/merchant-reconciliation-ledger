FROM node:24.22.3-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends imagemagick poppler-utils tesseract-ocr-eng tesseract-ocr-hin tesseract-ocr && rm -rf /var/lib/apt/lists/*
WORKDIR /srv/ocr
COPY server.mjs ./
ENV OMP_THREAD_LIMIT=1
USER node
CMD ["node", "server.mjs"]
