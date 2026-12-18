import { encode } from "uqr";

/** Blank modules around the code; the QR standard asks for four. */
export const QR_QUIET_ZONE = 4;

export interface QrShape {
  /** Side of the square view box, in modules, quiet zone included. */
  size: number;
  /** One SVG path of every dark module (runs of a row become one rectangle each). */
  path: string;
}

/** Turns a module matrix into a single path, so the code is drawn with React SVG elements and no HTML string. */
export function qrPathData(matrix: readonly (readonly boolean[])[], border = QR_QUIET_ZONE): QrShape {
  const parts: string[] = [];
  matrix.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (!row[x]) {
        x++;
        continue;
      }
      const start = x;
      while (x < row.length && row[x]) x++;
      parts.push(`M${start + border} ${y + border}h${x - start}v1h${start - x}z`);
    }
  });
  return { size: matrix.length + border * 2, path: parts.join("") };
}

/** The QR code of `text` (medium error correction: a screen is read straight on). */
export function qrShape(text: string): QrShape {
  return qrPathData(encode(text, { ecc: "M", border: 0 }).data);
}
