export const RETAIL_1D_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'] as const;
export type Retail1DFormat = (typeof RETAIL_1D_FORMATS)[number];
export type ScannerEngineChoice = 'auto' | 'native' | 'wasm';
export type ActiveScannerEngine = 'native' | 'zxing-wasm';

export interface ScanDetection {
  rawValue: string;
  format: string;
  engine: ActiveScannerEngine;
  detectMs: number;
  timestampIso: string;
}

export interface ScannerStartResult {
  engine: ActiveScannerEngine;
  torchSupported: boolean;
  videoWidth: number;
  videoHeight: number;
}

export interface ScannerAdapter {
  start(
    videoEl: HTMLVideoElement,
    engineChoice: ScannerEngineChoice,
    onDetected: (hit: ScanDetection) => void,
    onError: (msg: string) => void,
  ): Promise<ScannerStartResult>;
  setTorch(enabled: boolean): Promise<boolean>;
  stop(): void;
}

interface DetectorLike {
  detect(source: HTMLCanvasElement | HTMLVideoElement | ImageBitmap): Promise<Array<{ rawValue: string; format: string }>>;
}

interface NativeBarcodeDetectorCtor {
  new (options?: { formats?: string[] }): DetectorLike;
  getSupportedFormats(): Promise<string[]>;
}

function getNativeBarcodeDetector(): NativeBarcodeDetectorCtor | null {
  const win = window as unknown as { BarcodeDetector?: NativeBarcodeDetectorCtor };
  return typeof win.BarcodeDetector === 'function' ? win.BarcodeDetector : null;
}

async function createDetector(
  choice: ScannerEngineChoice,
): Promise<{ detector: DetectorLike; engine: ActiveScannerEngine }> {
  const NativeCtor = getNativeBarcodeDetector();

  if (choice !== 'wasm' && NativeCtor) {
    try {
      const supported = await NativeCtor.getSupportedFormats();
      const usable = RETAIL_1D_FORMATS.filter((f) => supported.includes(f));
      if (usable.length >= 2) {
        return {
          detector: new NativeCtor({ formats: [...usable] }),
          engine: 'native',
        };
      }
    } catch {
      if (choice === 'native') {
        throw new Error('BarcodeDetector nativo no disponible o falló en este navegador');
      }
    }
  } else if (choice === 'native') {
    throw new Error('window.BarcodeDetector nativo no existe en este navegador');
  }

  // Fallback / forzado: barcode-detector ponyfill con zxing_reader.wasm auto-hospedado
  const ponyfill = await import('barcode-detector/ponyfill');
  const baseUrl = import.meta.env.BASE_URL.endsWith('/')
    ? import.meta.env.BASE_URL
    : `${import.meta.env.BASE_URL}/`;

  await ponyfill.prepareZXingModule({
    overrides: {
      locateFile: (path: string) => `${baseUrl}wasm/${path}`,
    },
    fireImmediately: true,
  });

  const detector = new ponyfill.BarcodeDetector({
    formats: [...RETAIL_1D_FORMATS],
  }) as unknown as DetectorLike;

  return {
    detector,
    engine: 'zxing-wasm',
  };
}

export function createWebBarcodeScanner(): ScannerAdapter {
  let stream: MediaStream | null = null;
  let videoTrack: MediaStreamTrack | null = null;
  let timerId: number | null = null;
  let running = false;
  let busy = false;
  let lastCode = '';
  let lastHitMs = 0;

  const roiCanvas = document.createElement('canvas');
  const roiCtx = roiCanvas.getContext('2d', { willReadFrequently: true });

  const stop = () => {
    running = false;
    if (timerId !== null) {
      window.clearInterval(timerId);
      timerId = null;
    }
    // Workaround HAL de Android: siempre detener todas las pistas para apagar LED físico
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      stream = null;
    }
    videoTrack = null;
    roiCanvas.width = 0;
    roiCanvas.height = 0;
  };

  const setTorch = async (enabled: boolean): Promise<boolean> => {
    if (!videoTrack) {
      throw new Error('No hay cámara activa');
    }
    const caps = videoTrack.getCapabilities?.() as MediaTrackCapabilities & { torch?: boolean };
    if (!caps?.torch) {
      return false;
    }
    try {
      await videoTrack.applyConstraints({
        advanced: [{ torch: enabled } as MediaTrackConstraintSet],
      });
      return true;
    } catch (err) {
      // Workaround HAL: si falla apagar torch, detenemos la pista para garantizar apagado físico del LED
      if (!enabled) {
        stop();
      }
      throw err instanceof Error ? err : new Error('No se pudo cambiar el estado de la linterna');
    }
  };

  const start: ScannerAdapter['start'] = async (videoEl, engineChoice, onDetected, onError) => {
    stop();

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('getUserMedia no disponible (requiere HTTPS)');
    }

    const { detector, engine } = await createDetector(engineChoice);

    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    });

    videoTrack = stream.getVideoTracks()[0] ?? null;
    videoEl.srcObject = stream;
    videoEl.setAttribute('playsinline', 'true');
    await videoEl.play();

    const caps = videoTrack?.getCapabilities?.() as (MediaTrackCapabilities & { torch?: boolean }) | undefined;
    const torchSupported = Boolean(caps?.torch);
    const settings = videoTrack?.getSettings?.();

    running = true;
    // Throttling 5–8 FPS (cada 150 ms ≈ 6.6 FPS) sobre ROI central horizontal
    timerId = window.setInterval(() => {
      if (!running || busy || videoEl.readyState < 2 || !roiCtx) {
        return;
      }
      const vw = videoEl.videoWidth;
      const vh = videoEl.videoHeight;
      if (vw === 0 || vh === 0) return;

      busy = true;
      const roiW = Math.floor(vw * 0.85);
      const roiH = Math.floor(vh * 0.45);
      const roiX = Math.floor((vw - roiW) / 2);
      const roiY = Math.floor((vh - roiH) / 2);

      if (roiCanvas.width !== roiW || roiCanvas.height !== roiH) {
        roiCanvas.width = roiW;
        roiCanvas.height = roiH;
      }

      roiCtx.drawImage(videoEl, roiX, roiY, roiW, roiH, 0, 0, roiW, roiH);
      const t0 = performance.now();

      void detector
        .detect(roiCanvas)
        .then((results) => {
          const hit = results[0];
          if (!hit || !hit.rawValue) return;
          const now = Date.now();
          if (hit.rawValue === lastCode && now - lastHitMs < 1200) {
            return;
          }
          lastCode = hit.rawValue;
          lastHitMs = now;
          onDetected({
            rawValue: hit.rawValue,
            format: hit.format,
            engine,
            detectMs: Math.round(performance.now() - t0),
            timestampIso: new Date(now).toISOString(),
          });
        })
        .catch((err) => {
          onError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          busy = false;
        });
    }, 150);

    return {
      engine,
      torchSupported,
      videoWidth: settings?.width ?? videoEl.videoWidth,
      videoHeight: settings?.height ?? videoEl.videoHeight,
    };
  };

  return { start, setTorch, stop };
}
