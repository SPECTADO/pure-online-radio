import { useMemo } from "react";
import { qrShape } from "../lib/qr";

/** A QR code drawn as SVG elements (never an HTML string). The text it encodes can hold a secret: it only lives in
 * this render, nothing is stored or logged. */
export function QrCode({ value, label }: { value: string; label: string }) {
  const shape = useMemo(() => qrShape(value), [value]);
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${shape.size} ${shape.size}`}
      shapeRendering="crispEdges"
      className="h-48 w-48 rounded-md border border-slate-200"
    >
      <rect width={shape.size} height={shape.size} fill="#ffffff" />
      <path d={shape.path} fill="#000000" />
    </svg>
  );
}
