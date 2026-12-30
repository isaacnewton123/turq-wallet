import QRCode from "qrcode";

export const DEFAULT_QR_MARGIN = 2;

export interface QrMatrix {
  /** Number of modules along each edge (excluding quiet-zone margin). */
  size: number;
  /** Quiet-zone margin in module units on each side. */
  margin: number;
  /** Row-major boolean grid of dark modules (size x size). */
  rows: boolean[][];
}

/** Generates a structured QR module matrix for declarative SVG rendering. */
export async function generateQrMatrix(text: string): Promise<QrMatrix> {
  const clean = text.trim();
  if (!clean) {
    throw new Error("Cannot generate a QR code for an empty value");
  }
  const qr = QRCode.create(clean, {
    errorCorrectionLevel: "M",
  });
  const size = qr.modules.size;
  const rows: boolean[][] = [];
  for (let row = 0; row < size; row += 1) {
    const line: boolean[] = [];
    for (let col = 0; col < size; col += 1) {
      line.push(Boolean(qr.modules.get(row, col)));
    }
    rows.push(line);
  }
  return {
    size,
    margin: DEFAULT_QR_MARGIN,
    rows,
  };
}

/** Generates a crisp white-backed SVG QR code string for a wallet address. */
export async function generateQrSvg(text: string): Promise<string> {
  const clean = text.trim();
  if (!clean) {
    throw new Error("Cannot generate a QR code for an empty value");
  }
  const svg = await QRCode.toString(clean, {
    type: "svg",
    errorCorrectionLevel: "M",
    margin: DEFAULT_QR_MARGIN,
    width: 208,
    color: {
      dark: "#070B0E",
      light: "#FFFFFF",
    },
  });
  return svg.replace(/<svg\b/, '<svg aria-hidden="true"');
}
