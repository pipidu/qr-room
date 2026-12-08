// C6 receiver-side QR rendering with npm `qrcode` (bundled to /vendor/qrcode.mjs).
let libPromise = null;
function loadLib() {
  if (!libPromise) libPromise = import("/vendor/qrcode.mjs").then((m) => m.default || m);
  return libPromise;
}

/**
 * Render `payload` into `canvas` as a ~300px QR (error correction M, 4-module quiet zone).
 * @returns {Promise<boolean>} false when the content cannot be encoded (→ C10).
 */
export async function renderQr(canvas, payload, size = 300) {
  try {
    const QRCode = await loadLib();
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    await QRCode.toCanvas(canvas, [{ data: payload, mode: "byte" }], {
      errorCorrectionLevel: "M",
      margin: 4,
      width: Math.round(size * dpr),
      color: { dark: "#111827", light: "#ffffff" },
    });
    canvas.style.width = `${size}px`;
    canvas.style.height = `${size}px`;
    return true;
  } catch {
    return false;
  }
}
