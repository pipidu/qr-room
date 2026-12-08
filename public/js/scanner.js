// C5 camera scanner: thin wrapper around `barcode-detector` (native BarcodeDetector when the
// browser has it, otherwise zxing-wasm). The wasm binary is served same-origin from /vendor.
// getUserMedia is ONLY called from start(), which the UI wires to the 「开始扫描」 button (C01).

let detectorPromise = null;

async function getDetector() {
  if (!detectorPromise) {
    detectorPromise = (async () => {
      const mod = await import("/vendor/barcode-detector.mjs");
      try {
        mod.prepareZXingModule({
          overrides: {
            locateFile: (path, prefix) =>
              path.endsWith(".wasm") ? "/vendor/zxing_reader.wasm" : prefix + path,
          },
        });
      } catch {
        /* native detector path does not need wasm */
      }
      return new mod.BarcodeDetector({ formats: ["qr_code"] });
    })();
  }
  return detectorPromise;
}

export class QrScanner {
  /**
   * @param {{ video: HTMLVideoElement, onDetect: (text: string) => void, onError?: (kind: "denied"|"unavailable"|"insecure", err?: any) => void, intervalMs?: number }} opts
   */
  constructor(opts) {
    this.video = opts.video;
    this.onDetect = opts.onDetect;
    this.onError = opts.onError || (() => {});
    this.intervalMs = opts.intervalMs ?? 220;
    this.stream = null;
    this.timer = null;
    this.busy = false;
    this.running = false;
  }

  get active() {
    return this.running;
  }

  static supported() {
    return !!(window.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  /** Must be called from a user gesture. */
  async start() {
    if (this.running) return true;
    if (!QrScanner.supported()) {
      this.onError("insecure");
      return false;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
    } catch (err) {
      const name = err && err.name;
      if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") {
        this.onError("denied", err);
      } else {
        this.onError("unavailable", err);
      }
      return false;
    }
    this.stream = stream;
    this.video.srcObject = stream;
    this.video.setAttribute("playsinline", "");
    this.video.muted = true;
    try {
      await this.video.play();
    } catch {
      /* autoplay may be deferred; frames still arrive */
    }
    let detector;
    try {
      detector = await getDetector();
    } catch (err) {
      this.stop();
      this.onError("unavailable", err);
      return false;
    }
    this.detector = detector;
    this.running = true;
    this.schedule();
    return true;
  }

  /** Digital zoom: detect on the centre crop (1/zoom of width/height) so decoding follows the preview. */
  detectSource() {
    const z = this.digitalZoom || 1;
    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    if (z <= 1.01 || !vw || !vh || typeof document === "undefined") return this.video;
    const cw = Math.round(vw / z);
    const ch = Math.round(vh / z);
    if (!this.cropCanvas) this.cropCanvas = document.createElement("canvas");
    const c = this.cropCanvas;
    if (c.width !== cw || c.height !== ch) {
      c.width = cw;
      c.height = ch;
    }
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(this.video, Math.round((vw - cw) / 2), Math.round((vh - ch) / 2), cw, ch, 0, 0, cw, ch);
    return c;
  }

  schedule() {
    clearTimeout(this.timer);
    if (!this.running) return;
    this.timer = setTimeout(() => this.tick(), this.intervalMs);
  }

  async tick() {
    if (!this.running || this.busy) return this.schedule();
    if (this.video.readyState < 2 || !this.video.videoWidth) return this.schedule();
    this.busy = true;
    try {
      const results = await this.detector.detect(this.detectSource());
      if (this.running && results && results.length) {
        const qr = results.find((r) => r.format === "qr_code") || null;
        if (qr && typeof qr.rawValue === "string" && qr.rawValue.length) this.onDetect(qr.rawValue);
      }
    } catch {
      /* transient decode errors are ignored */
    } finally {
      this.busy = false;
      this.schedule();
    }
  }

  /**
   * Zoom capability. Hardware zoom when the track exposes a `zoom` capability; otherwise a
   * digital fallback (CSS scale of the preview + cropped centre region passed to the detector).
   * Returns { mode: "hardware"|"digital", min, max, step, value }.
   */
  zoomInfo() {
    const track = this.stream?.getVideoTracks?.()[0];
    const caps = track?.getCapabilities?.();
    if (caps && caps.zoom && typeof caps.zoom.max === "number" && caps.zoom.max > (caps.zoom.min ?? 1)) {
      const settings = track.getSettings?.() || {};
      return {
        mode: "hardware",
        min: caps.zoom.min ?? 1,
        max: caps.zoom.max,
        step: caps.zoom.step || 0.1,
        value: typeof settings.zoom === "number" ? settings.zoom : caps.zoom.min ?? 1,
      };
    }
    return { mode: "digital", min: 1, max: 4, step: 0.1, value: this.digitalZoom || 1 };
  }

  async setZoom(value) {
    const info = this.zoomInfo();
    const v = Math.min(info.max, Math.max(info.min, Number(value) || info.min));
    if (info.mode === "hardware") {
      const track = this.stream?.getVideoTracks?.()[0];
      try {
        await track.applyConstraints({ advanced: [{ zoom: v }] });
        this.digitalZoom = 1;
        this.video.style.transform = "";
        return { ...info, value: v };
      } catch {
        /* fall through to digital */
      }
    }
    this.digitalZoom = Math.min(4, Math.max(1, v));
    this.video.style.transform = this.digitalZoom > 1 ? `scale(${this.digitalZoom})` : "";
    return { mode: "digital", min: 1, max: 4, step: 0.1, value: this.digitalZoom };
  }

  /** Torch capability (optional flashlight). */
  torchSupported() {
    const track = this.stream?.getVideoTracks?.()[0];
    const caps = track?.getCapabilities?.();
    return !!(caps && "torch" in caps && caps.torch);
  }

  async setTorch(on) {
    const track = this.stream?.getVideoTracks?.()[0];
    if (!track) return false;
    try {
      await track.applyConstraints({ advanced: [{ torch: !!on }] });
      return true;
    } catch {
      return false;
    }
  }

  stop() {
    this.running = false;
    this.digitalZoom = 1;
    this.video.style.transform = "";
    clearTimeout(this.timer);
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop();
      this.stream = null;
    }
    try {
      this.video.srcObject = null;
    } catch {
      /* ignore */
    }
  }
}
