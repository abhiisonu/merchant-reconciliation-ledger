import { RotateCw, ZoomIn, ZoomOut } from "lucide-react";
import type { Page } from "./documentUtils.js";

export function DocumentViewport({
  page,
  selectedBox,
  zoomPct,
  rotDeg,
  onZoomChange,
  onRotate,
  onReset,
}: {
  page: Page;
  selectedBox?: [number, number, number, number];
  zoomPct: number;
  rotDeg: number;
  onZoomChange: (next: number) => void;
  onRotate: () => void;
  onReset: () => void;
}) {
  if (!page.preview) return null;
  return (
    <div className="document-preview-pane">
      <div className="document-toolbar">
        <div className="row-gap" style={{ gap: 4 }}>
          <button
            type="button"
            className="btn btn-sm btn-icon"
            aria-label="Zoom out document"
            disabled={zoomPct <= 75}
            onClick={() => onZoomChange(Math.max(75, zoomPct - 25))}
          >
            <ZoomOut size={13} />
          </button>
          <span className="mono" style={{ minWidth: 40, textAlign: "center" }}>
            {zoomPct}%
          </span>
          <button
            type="button"
            className="btn btn-sm btn-icon"
            aria-label="Zoom in document"
            disabled={zoomPct >= 200}
            onClick={() => onZoomChange(Math.min(200, zoomPct + 25))}
          >
            <ZoomIn size={13} />
          </button>
        </div>
        <div className="row-gap" style={{ gap: 4 }}>
          <button type="button" className="btn btn-sm" onClick={onRotate}>
            <RotateCw size={12} /> Rotate
          </button>
          {(zoomPct !== 100 || rotDeg !== 0) && (
            <button type="button" className="btn btn-sm" onClick={onReset}>
              Fit
            </button>
          )}
        </div>
      </div>
      <div className="document-viewport">
        <div
          className="document-source"
          style={{
            width: `${zoomPct}%`,
            transform: rotDeg ? `rotate(${rotDeg}deg)` : undefined,
          }}
        >
          <img src={page.preview} alt={`Invoice preview, page ${page.page}`} />
          {selectedBox && (
            <span
              aria-hidden="true"
              style={{
                left: (100 * selectedBox[0]) / page.dimensions[0] + "%",
                top: (100 * selectedBox[1]) / page.dimensions[1] + "%",
                width: (100 * selectedBox[2]) / page.dimensions[0] + "%",
                height: (100 * selectedBox[3]) / page.dimensions[1] + "%",
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
