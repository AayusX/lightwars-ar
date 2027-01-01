/**
 * Marker scanner: finds player QR markers in the live camera feed.
 *
 * First choice is the native BarcodeDetector API (Chrome on Android) —
 * zero JavaScript weight and hardware-accelerated where available.
 * Fallback is a lazily-imported jsQR, only downloaded when needed and
 * only run on a downscaled frame, throttled, to stay smooth on 2 GB
 * phones.
 */

export interface MarkerDetection {
  playerId: string;
  raw: string;
  /** detection centre, normalized 0..1 across the frame */
  nx: number;
  ny: number;
  /** detection width, normalized */
  nw: number;
}

interface DetectedCode {
  rawValue: string;
  boundingBox: { x: number; y: number; width: number; height: number };
}

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<DetectedCode[]>;
}

declare global {
  interface Window {
    BarcodeDetector?: new (options?: { formats: string[] }) => BarcodeDetectorLike;
  }
}

const SCAN_INTERVAL_MS = 160;
const SCAN_WIDTH = 320;

export class MarkerScanner {
  private detector: BarcodeDetectorLike | null = null;
  private jsQr: ((data: Uint8ClampedArray, w: number, h: number) => {
    data: string;
    location?: {
      topLeftCorner: { x: number; y: number };
      topRightCorner: { x: number; y: number };
      bottomLeftCorner: { x: number; y: number };
      bottomRightCorner: { x: number; y: number };
    };
  } | null) | null = null;
  private jsQrLoading = false;
  private lastScanAt = 0;
  private scratch: HTMLCanvasElement | null = null;

  constructor(private onDetect: (hits: MarkerDetection[]) => void) {
    try {
      if (typeof window !== 'undefined' && window.BarcodeDetector) {
        this.detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      }
    } catch {
      this.detector = null;
    }
  }

  get native(): boolean {
    return this.detector !== null;
  }

  /** Scan one video frame if the throttle allows. Never throws. */
  async scan(video: HTMLVideoElement, now: number): Promise<void> {
    if (now - this.lastScanAt < SCAN_INTERVAL_MS) return;
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    this.lastScanAt = now;
    try {
      if (this.detector) {
        const codes = await this.detector.detect(video);
        this.onDetect(
          codes.map((c) => ({
            playerId: '',
            raw: c.rawValue,
            nx: clamp01((c.boundingBox.x + c.boundingBox.width / 2) / video.videoWidth),
            ny: clamp01((c.boundingBox.y + c.boundingBox.height / 2) / video.videoHeight),
            nw: clamp01(c.boundingBox.width / Math.max(video.videoWidth, 1)),
          })),
        );
        return;
      }
      await this.scanWithJsQr(video);
    } catch {
      /* a dropped frame is fine; the next scan is 160 ms away */
    }
  }

  private async scanWithJsQr(video: HTMLVideoElement): Promise<void> {
    if (!this.jsQr) {
      if (this.jsQrLoading) return;
      this.jsQrLoading = true;
      const mod = await import('jsqr');
      this.jsQr = mod.default as unknown as NonNullable<MarkerScanner['jsQr']>;
      this.jsQrLoading = false;
    }
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return;
    const scale = SCAN_WIDTH / vw;
    const w = SCAN_WIDTH;
    const h = Math.max(1, Math.round(vh * scale));
    this.scratch ??= document.createElement('canvas');
    this.scratch.width = w;
    this.scratch.height = h;
    const sctx = this.scratch.getContext('2d', { willReadFrequently: true });
    if (!sctx) return;
    sctx.drawImage(video, 0, 0, w, h);
    const frame = sctx.getImageData(0, 0, w, h);
    const detect = this.jsQr;
    if (!detect) return;
    const result = detect(frame.data, w, h);
    if (!result?.data) {
      this.onDetect([]);
      return;
    }
    const loc = result.location;
    if (!loc) {
      this.onDetect([{ playerId: '', raw: result.data, nx: 0.5, ny: 0.5, nw: 0.3 }]);
      return;
    }
    const cx = (loc.topLeftCorner.x + loc.topRightCorner.x + loc.bottomLeftCorner.x + loc.bottomRightCorner.x) / 4;
    const widthPx = Math.abs(loc.topRightCorner.x - loc.topLeftCorner.x);
    this.onDetect([{
      playerId: '',
      raw: result.data,
      nx: clamp01(cx / w),
      ny: clamp01(((loc.topLeftCorner.y + loc.bottomLeftCorner.y) / 2) / h),
      nw: clamp01(widthPx / w),
    }]);
  }
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}
