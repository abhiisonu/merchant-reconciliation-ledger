# Document OCR Engine & Preprocessing Evaluation

## Evaluated Options Under Self-Hosted Constraints

| Engine | Container Footprint | Idle / Measured RAM | Multilingual Coverage | Skew / Dim Photo Accuracy | Architectural Trade-off |
| --- | --- | --- | --- | --- | --- |
| **Tesseract 5 + ImageMagick (`eng` + `eng+hin`)** (Selected) | Minimal (~45 MB added over `bookworm-slim` + `poppler-utils`) | **`19.35 MiB`** measured post-benchmark (`21.25 MiB` idle) | `eng` + `hin` (Devanagari + Latin) natively | **`30/30` (`100.0%`)** after line-skew detection + bounded `-negate -lat 55x55+6% -negate` fallback | No Python/CUDA/ONNX runtime attack surface; deterministic memory ceiling (`OMP_THREAD_LIMIT=1`, explicit `png:-`/`jpeg:-` coders, non-root `read_only` sandbox + bounded `/tmp` `tmpfs`) |
| **RapidOCR (ONNX Runtime)** | ~350–500 MB (`python3` + `onnxruntime` + PP-OCRv4 weights) | ~250–450 MiB est. | Multilingual Latin/CJK/Devanagari | Strong native robustness on curved scene text | Adds Python dependency tree + model weight supply chain; ~13× higher container RAM for self-hosted single-host workloads |
| **PaddleOCR (Full Framework)** | ~1.5–2.2 GB (`paddlepaddle`) | ~600+ MiB est. | Broad | Highest on arbitrary unconstrained scene photography | Excessive cold-start and RAM footprint for self-hosted accounting containers |

## Preprocessing & Calibration Design (`services/ocr/server.mjs`)

1. Raw PNG/JPEG payloads pass `imageDimensions()` safety gates (`20..5000` px per side, `<= 12 MP`, `<= 5 MB`) and execute `tesseract stdin stdout --psm 3 tsv`.
2. Because Tesseract LSTM scores remain falsely high (`93.48%` median) on moderately skewed lines while splitting or misreading tilted numbers (observed: `ORD-51 02` and `2026-12-14` vs `2026-12-11` on a `3.5°` rotated fixture), `detectLineSkew(rawDetected)` inspects multi-word vertical slope (`|dy|/dx > 0.025`).
3. When `!rawDetected.length || medianConfidence(rawDetected) < 82 || rawDetected.length < 6 || skewed`, `preprocessImage` runs bounded ImageMagick (`-limit memory 64MiB -limit map 64MiB -limit disk 16MiB -limit area 16MP -limit thread 1 -limit time 5`, locked down by `services/ocr/policy.xml` to PNG/JPEG coders only) with explicit `png:-`/`jpeg:-` coders, conditional 2× upscaling (`width,height <= 1800`), `-deskew 40%`, and local adaptive thresholding (`-negate -lat 55x55+6% -negate`). When preprocessing wins, the response returns the enhanced image (`preview`) and `recognizedDimensions` so word bounding boxes match the displayed image. Note: archived background OCR jobs strip `preview` to avoid storing raster images in PostgreSQL.
4. All extracted fields require manual operator review in `DocumentReview.tsx` before entering CSV/invoice staging; OCR output never directly mutates `invoices` or `journals`.

## Measured Benchmark Results (`node scripts/ocr-benchmark.mjs`)

Executed against live `rupeetrace-ocr-1` (Chromium-rendered synthetic fixtures; physical handheld camera-paper corpus remains an external data collection boundary):

- **Clean Digital GST (`eng`)**: `5/5` fields · `400 ms` · `preprocessed: false` · `medianConf: 95.31`
- **Skewed Mobile Receipt (`3.5°`, `eng`)**: `5/5` fields (rescued from `3/5`) · `1,324 ms` · `preprocessed: true` · `medianConf: 92.69`
- **Low-Contrast Dim Photo (`eng`)**: `5/5` fields · `350 ms` · `preprocessed: false` · `medianConf: 95.96`
- **Noisy Compressed JPEG (`q=42`, `blur(0.5px)`, `eng`)**: `5/5` fields · `341 ms` · `preprocessed: false` · `medianConf: 96.25`
- **Bilingual Hindi + English (`eng+hin`)**: `5/5` fields · `688 ms` · `preprocessed: false` · `medianConf: 91.93`
- **Degraded Blur + Dim + Skew JPEG (`4.2°`, `blur(1.1px)`, `q=35`, `eng`)**: `5/5` fields (rescued from `422 Empty page`) · `1,282 ms` · `preprocessed: true` · `medianConf: 92.51`
- **Adversarial Input Rejections**: `svg-polyglot-as-png` -> `422`, `truncated-pdf` -> `422`
- **Total Field Recall**: **`30/30 (100.0%)`**, post-benchmark container memory **`19.35 MiB`**
