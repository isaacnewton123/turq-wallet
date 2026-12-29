import QRCode from "qrcode";

/** Generates a crisp white-backed SVG QR code string for a wallet address. */
export async function generateQrSvg(text: string): Promise<string> {
  const clean = text.trim();
  if (!clean) {
    throw new Error("Cannot generate a QR code for an empty value");
  }
  const svg = await QRCode.toString(clean, {
    type: "svg",
    errorCorrectionLevel: "M",
    margin: 2,
    width: 208,
    color: {
      dark: "#070B0E",
      light: "#FFFFFF",
    },
  });
  return svg.replace(/<svg\b/, '<svg aria-hidden="true"');
}
