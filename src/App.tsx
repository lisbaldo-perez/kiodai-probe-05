import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createWebBarcodeScanner,
  type ActiveScannerEngine,
  type ScanDetection,
  type ScannerEngineChoice,
} from './probes/scanner';
import { compressToSquare280, type ProcessedPhotoResult } from './probes/photo';
import {
  inspectStorageAndPwa,
  requestPersistentStorage,
  writePersistenceStamp,
  type StorageDiagnostics,
} from './probes/storage';
import {
  exportDexieToZipDownload,
  importBackupZipIntoDexie,
  seed50DummyPhotosInDexie,
  type ImportZipResult,
} from './probes/zipBackup';
import {
  probeBcvJsonEndpoint,
  probeDolarApiDirect,
  readCachedBcvPayload,
  type BcvContractPayload,
  type BcvProbeResult,
} from './probes/bcv';
import {
  attachOfflineAuthLifecycle,
  flushProbeOutbox,
  getSupabaseConfig,
  listOutboxEntries,
  queueOfflineProbeEntry,
  readCachedOfflineSession,
  signInAssisted,
  signOutSafeKeepLocal,
  testPrivateStorageWebp,
  testRlsInsertAndSelect,
  type CachedOfflineSession,
} from './probes/supabaseProbe';
import { probeDb, type ProbeOutboxEntry } from './probes/db';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const BCV_CF_URL =
  (import.meta.env.VITE_BCV_CF_URL as string | undefined) ||
  'https://kiodai-bcv-rate.pages.dev/bcv-rate.json';
const BCV_GH_URL =
  (import.meta.env.VITE_BCV_GH_URL as string | undefined) ||
  'https://lisbaldo-perez.github.io/kiodai-bcv-rate/bcv-rate.json';

export function App() {
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  // Gate 1 & 4: Storage + PWA
  const [diag, setDiag] = useState<StorageDiagnostics | null>(null);
  const [diagMessage, setDiagMessage] = useState<string>('');

  // Gate 2: Scanner 1D + Linterna
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const scannerRef = useRef(createWebBarcodeScanner());
  const [scannerChoice, setScannerChoice] = useState<ScannerEngineChoice>('auto');
  const [scannerActive, setScannerActive] = useState<boolean>(false);
  const [activeEngine, setActiveEngine] = useState<ActiveScannerEngine | null>(null);
  const [torchSupported, setTorchSupported] = useState<boolean>(false);
  const [torchOn, setTorchOn] = useState<boolean>(false);
  const [cameraDims, setCameraDims] = useState<string>('');
  const [scannerError, setScannerError] = useState<string>('');
  const [scanHits, setScanHits] = useState<ScanDetection[]>([]);

  // Gate 3: Foto 280x280 WebP
  const [photoResult, setPhotoResult] = useState<ProcessedPhotoResult | null>(null);
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string>('');
  const [photoStatus, setPhotoStatus] = useState<string>('');

  // Gate 5: .zip fflate
  const [zipBusy, setZipBusy] = useState<boolean>(false);
  const [zipStatus, setZipStatus] = useState<string>('');
  const [restoredSampleUrls, setRestoredSampleUrls] = useState<string[]>([]);

  // Gate 6: BCV
  const [bcvResults, setBcvResults] = useState<BcvProbeResult[]>([]);
  const [cachedBcv, setCachedBcv] = useState<BcvContractPayload | null>(null);
  const [bcvBusy, setBcvBusy] = useState<boolean>(false);

  // Gate 7 & 8: Supabase + Offline > 65 min
  const [sbSession, setSbSession] = useState<CachedOfflineSession | null>(null);
  const [email, setEmail] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [sbBusy, setSbBusy] = useState<boolean>(false);
  const [sbStatus, setSbStatus] = useState<string>('');
  const [sbDownloadedPhotoUrl, setSbDownloadedPhotoUrl] = useState<string>('');
  const [outboxRows, setOutboxRows] = useState<ProbeOutboxEntry[]>([]);
  const [minutesSinceLogin, setMinutesSinceLogin] = useState<number>(0);

  const refreshDiagnostics = useCallback(async () => {
    const [d, bcv, sess, outbox] = await Promise.all([
      inspectStorageAndPwa(),
      readCachedBcvPayload(),
      readCachedOfflineSession(),
      listOutboxEntries(),
    ]);
    setDiag(d);
    setCachedBcv(bcv);
    setSbSession(sess);
    setOutboxRows(outbox);
  }, []);

  useEffect(() => {
    void refreshDiagnostics();

    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('beforeinstallprompt', onBeforeInstall);

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      scannerRef.current.stop();
    };
  }, [refreshDiagnostics]);

  // Limpieza estricta de ObjectURLs
  useEffect(() => {
    return () => {
      if (photoPreviewUrl) URL.revokeObjectURL(photoPreviewUrl);
    };
  }, [photoPreviewUrl]);

  useEffect(() => {
    return () => {
      if (sbDownloadedPhotoUrl) URL.revokeObjectURL(sbDownloadedPhotoUrl);
    };
  }, [sbDownloadedPhotoUrl]);

  useEffect(() => {
    return () => {
      for (const u of restoredSampleUrls) URL.revokeObjectURL(u);
    };
  }, [restoredSampleUrls]);

  // Blindaje de ciclo de vida Auth Offline + cronómetro > 65 min
  useEffect(() => {
    if (!sbSession) {
      setMinutesSinceLogin(0);
      return;
    }

    const updateTimer = () => {
      const diffMs = Date.now() - Date.parse(sbSession.loginAtIso);
      setMinutesSinceLogin(Math.max(0, Math.floor(diffMs / 60000)));
    };
    updateTimer();
    const timer = window.setInterval(updateTimer, 15000);

    let detach: (() => void) | null = null;
    void attachOfflineAuthLifecycle(
      () => {
        void flushProbeOutbox().then(async (res) => {
          const rows = await listOutboxEntries();
          setOutboxRows(rows);
          if (res.authExpiredWarning) {
            setSbStatus(res.authExpiredWarning);
          } else if (res.synced > 0) {
            setSbStatus(`Reconexión exitosa: ${res.synced} registros sincronizados automáticamente.`);
          }
        });
      },
      (msg) => setSbStatus(msg),
    )
      .then((fn) => {
        detach = fn;
      })
      .catch(() => {
        // Sin config Supabase no bloqueamos arranque local
      });

    return () => {
      window.clearInterval(timer);
      detach?.();
    };
  }, [sbSession]);

  // --- Handlers Gate 2: Escáner ---
  const handleStartScanner = async () => {
    if (!videoRef.current) return;
    setScannerError('');
    setTorchOn(false);
    try {
      const info = await scannerRef.current.start(
        videoRef.current,
        scannerChoice,
        (hit) => {
          setScanHits((prev) => [hit, ...prev.slice(0, 19)]);
        },
        (errMsg) => setScannerError(errMsg),
      );
      setScannerActive(true);
      setActiveEngine(info.engine);
      setTorchSupported(info.torchSupported);
      setCameraDims(`${info.videoWidth}×${info.videoHeight}`);
    } catch (err) {
      setScannerError(err instanceof Error ? err.message : String(err));
      setScannerActive(false);
    }
  };

  const handleStopScanner = () => {
    scannerRef.current.stop();
    setScannerActive(false);
    setTorchOn(false);
    setTorchSupported(false);
  };

  const handleToggleTorch = async () => {
    setScannerError('');
    const next = !torchOn;
    try {
      const ok = await scannerRef.current.setTorch(next);
      if (ok) {
        setTorchOn(next);
      } else {
        setScannerError('Esta cámara no reporta soporte de linterna (torch).');
      }
    } catch (err) {
      setTorchOn(false);
      setScannerError(err instanceof Error ? err.message : String(err));
    }
  };

  // --- Handlers Gate 3: Foto 280x280 ---
  const handlePhotoCapture = async (file: File | null) => {
    if (!file) return;
    setPhotoStatus('Procesando foto 280×280...');
    try {
      const res = await compressToSquare280(file);
      if (photoPreviewUrl) URL.revokeObjectURL(photoPreviewUrl);
      setPhotoPreviewUrl(URL.createObjectURL(res.blob));
      setPhotoResult(res);

      // Guardar también en Dexie como muestra real
      const id = 'real-camera-photo';
      const now = new Date().toISOString();
      await probeDb.transaction('rw', probeDb.probe_items, probeDb.probe_photos, async () => {
        await probeDb.probe_items.put({
          id,
          name: 'Foto real cámara trasera',
          barcode: null,
          price_usd_scaled: 15000,
          photo_hash: res.photoHash,
          created_at: now,
        });
        await probeDb.probe_photos.put({
          item_id: id,
          photo_hash: res.photoHash,
          blob: res.blob,
          mime_type: res.mimeType,
          byte_size: res.byteSize,
          updated_at: now,
        });
      });

      setPhotoStatus(
        `OK: ${res.mimeType} ${(res.byteSize / 1024).toFixed(1)} KB (desde ${res.originalWidth}×${res.originalHeight}, ${(res.originalBytes / 1024).toFixed(0)} KB) en ${res.elapsedMs} ms.`,
      );
      await refreshDiagnostics();
    } catch (err) {
      setPhotoStatus(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // --- Handlers Gate 4: PWA y Persistencia ---
  const handleInstallPwa = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    await installPrompt.userChoice;
    setInstallPrompt(null);
    await refreshDiagnostics();
  };

  const handleRequestPersist = async () => {
    const granted = await requestPersistentStorage();
    setDiagMessage(
      granted
        ? 'navigator.storage.persist() concedido (true).'
        : 'navigator.storage.persist() devolvió false (instala la PWA en pantalla principal y reintenta).',
    );
    await refreshDiagnostics();
  };

  const handleWriteStamp = async () => {
    const stamp = await writePersistenceStamp();
    setDiagMessage(`Escrito en IndexedDB (Dexie): ${stamp}. Cierra Chrome por completo y reabre para validar.`);
    await refreshDiagnostics();
  };

  // --- Handlers Gate 5: .zip fflate ---
  const handleSeed50 = async () => {
    setZipBusy(true);
    setZipStatus('Generando 50 fotos 280×280 WebP con textura realista...');
    try {
      const res = await seed50DummyPhotosInDexie();
      setZipStatus(
        `50 fotos dummy guardadas en Dexie. Promedio ${(res.avgBytes / 1024).toFixed(1)} KB/foto · Total ${(res.totalBytes / 1024).toFixed(0)} KB · ${res.elapsedMs} ms.`,
      );
      await refreshDiagnostics();
    } catch (err) {
      setZipStatus(`Error generando dummy: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setZipBusy(false);
    }
  };

  const handleExportZip = async () => {
    setZipBusy(true);
    setZipStatus('Empaquetando .zip con fflate (fotos en STORE)...');
    try {
      const res = await exportDexieToZipDownload();
      setZipStatus(
        `Descargado ${res.fileName} (${(res.zipBytes.byteLength / 1024).toFixed(0)} KB, ${res.manifest.counts.items} ítems, ${res.manifest.counts.photos} fotos) en ${res.elapsedMs} ms · SHA-256: ${res.manifest.sha256_data.slice(0, 16)}...`,
      );
    } catch (err) {
      setZipStatus(`Error exportando .zip: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setZipBusy(false);
    }
  };

  const handleImportZip = async (file: File | null) => {
    if (!file) return;
    setZipBusy(true);
    setZipStatus('Validando seguridad (Zip-Slip, Zip-Bomb, SHA-256, magic bytes) y restaurando...');
    try {
      const res: ImportZipResult = await importBackupZipIntoDexie(file);
      const samplePhotos = await probeDb.probe_photos.limit(4).toArray();
      setRestoredSampleUrls((prev) => {
        for (const u of prev) URL.revokeObjectURL(u);
        return samplePhotos.map((p) => URL.createObjectURL(p.blob));
      });
      setZipStatus(
        `Restaurado OK en ${res.elapsedMs} ms: ${res.itemsRestored} ítems y ${res.photosRestored} fotos verificadas (SHA-256 OK).`,
      );
      await refreshDiagnostics();
    } catch (err) {
      setZipStatus(`Rechazado / Error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setZipBusy(false);
    }
  };

  // --- Handlers Gate 6: BCV ---
  const handleProbeBcv = async () => {
    setBcvBusy(true);
    try {
      const results = await Promise.all([
        probeDolarApiDirect(),
        probeBcvJsonEndpoint('BCV Cloudflare Pages', BCV_CF_URL),
        probeBcvJsonEndpoint('BCV GitHub Pages', BCV_GH_URL),
      ]);
      setBcvResults(results);
      setCachedBcv(await readCachedBcvPayload());
    } finally {
      setBcvBusy(false);
    }
  };

  // --- Handlers Gate 7 & 8: Supabase + Offline > 65 min ---
  const handleSignIn = async () => {
    setSbBusy(true);
    setSbStatus('Iniciando sesión en Supabase...');
    try {
      const sess = await signInAssisted(email, password);
      setSbSession(sess);
      setPassword('');
      setSbStatus(`Sesión iniciada (${sess.email}). Ya puedes probar RLS, Storage y Modo Avión > 65 min.`);
    } catch (err) {
      setSbStatus(`Error de login: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSbBusy(false);
    }
  };

  const handleSignOut = async () => {
    setSbBusy(true);
    try {
      await signOutSafeKeepLocal();
      setSbSession(null);
      setSbStatus('Sesión cerrada de forma segura. Datos locales de Dexie conservados.');
    } finally {
      setSbBusy(false);
    }
  };

  const handleTestRls = async () => {
    if (!sbSession) return;
    setSbBusy(true);
    setSbStatus('Probando INSERT + SELECT protegido por RLS...');
    try {
      const res = await testRlsInsertAndSelect(sbSession.userId);
      setSbStatus(
        `RLS OK en ${res.latencyMs} ms · Fila insertada (${res.insertedId.slice(0, 8)}...) · Leídas ${res.totalRowsRead} filas propias.`,
      );
    } catch (err) {
      setSbStatus(`Fallo RLS: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSbBusy(false);
    }
  };

  const handleTestStorage = async () => {
    if (!sbSession) return;
    setSbBusy(true);
    setSbStatus('Subiendo y descargando foto WebP 280×280 en bucket privado probe-photos...');
    try {
      let blob = photoResult?.blob ?? null;
      if (!blob) {
        const stored = await probeDb.probe_photos.limit(1).first();
        blob = stored?.blob ?? null;
      }
      if (!blob) {
        throw new Error('Primero toma una foto en la Compuerta 3 o genera las 50 fotos dummy en la Compuerta 5.');
      }
      const res = await testPrivateStorageWebp(sbSession.userId, blob);
      if (sbDownloadedPhotoUrl) URL.revokeObjectURL(sbDownloadedPhotoUrl);
      setSbDownloadedPhotoUrl(URL.createObjectURL(res.downloadedBlob));
      setSbStatus(
        `Storage privado OK en ${res.latencyMs} ms · Subidos ${(res.uploadedBytes / 1024).toFixed(1)} KB -> Descargados ${(res.downloadedBytes / 1024).toFixed(1)} KB (${res.storagePath}).`,
      );
    } catch (err) {
      setSbStatus(`Fallo Storage privado: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSbBusy(false);
    }
  };

  const handleQueueOffline = async () => {
    if (!sbSession) return;
    const note = `offline-check-${isOnline ? 'online' : 'airplane'}-min${minutesSinceLogin}`;
    await queueOfflineProbeEntry(sbSession.userId, note);
    setOutboxRows(await listOutboxEntries());
    setSbStatus(`Guardado en cola local (${note}) sin bloquear UI.`);
  };

  const handleFlushOutbox = async () => {
    setSbBusy(true);
    try {
      const res = await flushProbeOutbox();
      setOutboxRows(await listOutboxEntries());
      if (res.authExpiredWarning) {
        setSbStatus(res.authExpiredWarning);
      } else {
        setSbStatus(`Sincronización manual: ${res.synced} subidos, ${res.pending} pendientes.`);
      }
    } catch (err) {
      setSbStatus(`Error sincronizando: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSbBusy(false);
    }
  };

  const sbConfig = getSupabaseConfig();
  const pendingOutboxCount = outboxRows.filter((r) => r.synced_at === null).length;

  return (
    <div className="mx-auto max-w-xl px-4 pb-16 pt-4">
      <header className="mb-4 rounded-xl bg-slate-900 p-4 text-white">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h1 className="text-xl font-bold">Kiodai — Prueba de Fuego 0.5</h1>
            <p className="text-sm text-slate-300">Prototipo desechable · 8 compuertas Go/No-Go</p>
          </div>
          <span
            className={`rounded-full px-3 py-1 text-sm font-semibold ${
              isOnline ? 'bg-emerald-600 text-white' : 'bg-amber-500 text-slate-950'
            }`}
          >
            {isOnline ? 'Con red' : 'Modo Avión'}
          </span>
        </div>
        <p className="mt-2 break-all text-xs text-slate-400">Origen: {diag?.currentOrigin ?? window.location.origin}</p>
      </header>

      {/* COMPUERTAS 1 Y 4: HOSTING, PWA, STORAGE.PERSIST Y DEXIE */}
      <section className="mb-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h2 className="text-lg font-bold text-slate-900">1 y 4. Hosting HTTPS, PWA y Persistencia</h2>
        <dl className="mt-2 grid grid-cols-2 gap-2 text-sm">
          <div className="rounded-lg bg-slate-50 p-2">
            <dt className="text-slate-500">Modo instalada</dt>
            <dd className="font-bold">{diag?.isStandalone ? 'SÍ (standalone)' : 'NO (pestaña)'}</dd>
          </div>
          <div className="rounded-lg bg-slate-50 p-2">
            <dt className="text-slate-500">Service Worker</dt>
            <dd className="font-bold">{diag?.swControlled ? 'Activo' : 'Sin controlar'}</dd>
          </div>
          <div className="rounded-lg bg-slate-50 p-2">
            <dt className="text-slate-500">WASM precacheado</dt>
            <dd className="font-bold">{diag?.wasmPrecached ? 'SÍ (offline listo)' : 'NO detectado'}</dd>
          </div>
          <div className="rounded-lg bg-slate-50 p-2">
            <dt className="text-slate-500">storage.persisted()</dt>
            <dd className="font-bold">
              {diag?.persisted === null ? 'N/D' : diag?.persisted ? 'true (protegido)' : 'false'}
            </dd>
          </div>
          <div className="rounded-lg bg-slate-50 p-2">
            <dt className="text-slate-500">Uso / Cuota</dt>
            <dd className="font-bold">
              {diag?.usageMB ?? '-'} / {diag?.quotaMB ?? '-'} MB
            </dd>
          </div>
          <div className="rounded-lg bg-slate-50 p-2">
            <dt className="text-slate-500">Dexie (ítems / fotos)</dt>
            <dd className="font-bold">
              {diag?.dexieItemsCount ?? 0} / {diag?.dexiePhotosCount ?? 0}
            </dd>
          </div>
        </dl>

        {diag?.lastPersistenceStamp && (
          <p className="mt-2 rounded bg-emerald-50 p-2 text-xs text-emerald-900">{diag.lastPersistenceStamp}</p>
        )}
        {diagMessage && <p className="mt-2 rounded bg-slate-100 p-2 text-sm text-slate-800">{diagMessage}</p>}

        <div className="mt-3 flex flex-wrap gap-2">
          {installPrompt && (
            <button
              type="button"
              onClick={handleInstallPwa}
              className="min-h-[56px] flex-1 rounded-lg bg-emerald-700 px-4 font-bold text-white"
            >
              Instalar PWA
            </button>
          )}
          <button
            type="button"
            onClick={handleRequestPersist}
            className="min-h-[48px] flex-1 rounded-lg bg-slate-900 px-3 text-sm font-semibold text-white"
          >
            Pedir storage.persist()
          </button>
          <button
            type="button"
            onClick={handleWriteStamp}
            className="min-h-[48px] flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900"
          >
            Escribir marca Dexie
          </button>
          <button
            type="button"
            onClick={() => void refreshDiagnostics()}
            className="min-h-[48px] rounded-lg border border-slate-300 bg-slate-100 px-3 text-sm font-semibold text-slate-900"
          >
            Recargar estado
          </button>
        </div>
      </section>

      {/* COMPUERTA 2: ESCÁNER 1D + LINTERNA */}
      <section className="mb-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h2 className="text-lg font-bold text-slate-900">2. Escáner 1D + Linterna Física</h2>
        <p className="mt-1 text-sm text-slate-600">
          Prueba 10 productos reales (mín. 3 envoltorios brillantes/curvos) y encendido/apagado físico del LED.
        </p>

        <div className="mt-3 flex gap-2">
          {(['auto', 'native', 'wasm'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => setScannerChoice(mode)}
              className={`min-h-[48px] flex-1 rounded-lg border px-2 text-sm font-semibold ${
                scannerChoice === mode
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-300 bg-slate-50 text-slate-800'
              }`}
            >
              {mode === 'auto' ? 'Auto' : mode === 'native' ? 'Nativo' : 'zxing-wasm'}
            </button>
          ))}
        </div>

        <div className="mt-3 overflow-hidden rounded-lg bg-black">
          <video ref={videoRef} muted playsInline className="aspect-video w-full object-cover" />
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          {!scannerActive ? (
            <button
              type="button"
              onClick={handleStartScanner}
              className="min-h-[56px] flex-1 rounded-lg bg-emerald-700 px-4 font-bold text-white"
            >
              Encender Escáner
            </button>
          ) : (
            <button
              type="button"
              onClick={handleStopScanner}
              className="min-h-[56px] flex-1 rounded-lg bg-rose-700 px-4 font-bold text-white"
            >
              Detener Cámara
            </button>
          )}
          {scannerActive && (
            <button
              type="button"
              onClick={handleToggleTorch}
              disabled={!torchSupported}
              className={`min-h-[56px] flex-1 rounded-lg px-4 font-bold ${
                !torchSupported
                  ? 'bg-slate-200 text-slate-500'
                  : torchOn
                    ? 'bg-amber-400 text-slate-950'
                    : 'bg-slate-800 text-white'
              }`}
            >
              {!torchSupported ? 'Sin linterna' : torchOn ? 'Apagar Linterna' : 'Encender Linterna'}
            </button>
          )}
        </div>

        {activeEngine && (
          <p className="mt-2 text-xs text-slate-600">
            Motor activo: <strong>{activeEngine}</strong> · Video: {cameraDims} · Lecturas únicas:{' '}
            <strong>{new Set(scanHits.map((h) => h.rawValue)).size}/10</strong>
          </p>
        )}
        {scannerError && <p className="mt-2 rounded bg-rose-50 p-2 text-sm text-rose-800">{scannerError}</p>}

        {scanHits.length > 0 && (
          <div className="mt-3">
            <div className="mb-1 flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-600">Últimas lecturas ({scanHits.length})</span>
              <button
                type="button"
                onClick={() => setScanHits([])}
                className="min-h-[48px] px-2 text-xs font-semibold text-slate-700 underline"
              >
                Limpiar lista
              </button>
            </div>
            <ul className="max-h-40 space-y-1 overflow-y-auto text-sm">
              {scanHits.map((h, i) => (
                <li
                  key={`${h.rawValue}-${h.timestampIso}-${i}`}
                  className="flex items-center justify-between rounded bg-slate-100 px-2 py-1 font-mono text-xs"
                >
                  <span>{h.rawValue}</span>
                  <span className="text-slate-600">
                    {h.format} · {h.engine} · {h.detectMs}ms
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* COMPUERTA 3: FOTO VERTICAL 280x280 WEBP */}
      <section className="mb-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h2 className="text-lg font-bold text-slate-900">3. Foto Vertical → 280×280 WebP</h2>
        <p className="mt-1 text-sm text-slate-600">
          Toma una foto en vertical con la cámara trasera. Verifica orientación EXIF, peso ~14–22 KB y cero cierre de RAM.
        </p>

        <label className="mt-3 flex min-h-[56px] cursor-pointer items-center justify-center rounded-lg bg-slate-900 px-4 font-bold text-white">
          Tomar foto trasera (280×280)
          <input
            type="file"
            accept="image/*"
            capture="environment"
            className="sr-only"
            onChange={(e) => {
              const file = e.target.files?.[0] ?? null;
              e.target.value = '';
              void handlePhotoCapture(file);
            }}
          />
        </label>

        {photoStatus && <p className="mt-2 rounded bg-slate-100 p-2 text-sm text-slate-800">{photoStatus}</p>}

        {photoPreviewUrl && photoResult && (
          <div className="mt-3 flex items-center gap-4">
            <img
              src={photoPreviewUrl}
              alt="Vista previa 280x280"
              className="h-32 w-32 rounded-lg border border-slate-300 object-cover"
            />
            <div className="text-xs text-slate-700">
              <p>
                <strong>MIME:</strong> {photoResult.mimeType}
              </p>
              <p>
                <strong>Peso:</strong> {(photoResult.byteSize / 1024).toFixed(2)} KB
              </p>
              <p>
                <strong>Hash:</strong> {photoResult.photoHash}
              </p>
              <p>
                <strong>Original:</strong> {photoResult.originalWidth}×{photoResult.originalHeight}
              </p>
            </div>
          </div>
        )}
      </section>

      {/* COMPUERTA 5: RESPALDO .ZIP CON FFLATE */}
      <section className="mb-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h2 className="text-lg font-bold text-slate-900">5. Respaldo .zip (50 fotos en 2 teléfonos)</h2>
        <p className="mt-1 text-sm text-slate-600">
          Genera 50 fotos dummy 280×280 WebP, exporta `.zip` (STORE + SHA-256), transfiere al segundo Android y restaura.
        </p>

        <div className="mt-3 flex flex-col gap-2">
          <button
            type="button"
            disabled={zipBusy}
            onClick={handleSeed50}
            className="min-h-[48px] rounded-lg border border-slate-300 bg-slate-100 px-4 font-semibold text-slate-900 disabled:opacity-50"
          >
            1. Generar 50 fotos dummy 280×280 en Dexie
          </button>
          <button
            type="button"
            disabled={zipBusy}
            onClick={handleExportZip}
            className="min-h-[56px] rounded-lg bg-emerald-700 px-4 font-bold text-white disabled:opacity-50"
          >
            2. Exportar copia .zip (fflate STORE)
          </button>
          <label className="flex min-h-[56px] cursor-pointer items-center justify-center rounded-lg bg-slate-900 px-4 font-bold text-white">
            3. Restaurar copia .zip desde archivo
            <input
              type="file"
              accept=".zip,application/zip"
              disabled={zipBusy}
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                e.target.value = '';
                void handleImportZip(file);
              }}
            />
          </label>
        </div>

        {zipStatus && <p className="mt-2 rounded bg-slate-100 p-2 text-sm text-slate-800">{zipStatus}</p>}

        {restoredSampleUrls.length > 0 && (
          <div className="mt-3">
            <p className="mb-1 text-xs font-semibold text-slate-600">Muestra de fotos restauradas:</p>
            <div className="grid grid-cols-4 gap-2">
              {restoredSampleUrls.map((url, idx) => (
                <img
                  key={`${url}-${idx}`}
                  src={url}
                  alt={`Foto restaurada ${idx + 1}`}
                  className="aspect-square w-full rounded border border-slate-300 object-cover"
                />
              ))}
            </div>
          </div>
        )}
      </section>

      {/* COMPUERTA 6: MICRO-SERVICIO BCV SIN VPN */}
      <section className="mb-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h2 className="text-lg font-bold text-slate-900">6. Tasa BCV sin VPN (VE)</h2>
        <p className="mt-1 text-sm text-slate-600">
          Valida `ve.dolarapi.com` y `bcv-rate.json` propio en Cloudflare Pages y GitHub Pages.
        </p>

        <button
          type="button"
          disabled={bcvBusy}
          onClick={handleProbeBcv}
          className="mt-3 min-h-[56px] w-full rounded-lg bg-slate-900 px-4 font-bold text-white disabled:opacity-50"
        >
          {bcvBusy ? 'Consultando endpoints BCV...' : 'Probar endpoints BCV en vivo'}
        </button>

        {bcvResults.length > 0 && (
          <ul className="mt-3 space-y-2 text-xs">
            {bcvResults.map((r) => (
              <li
                key={r.label}
                className={`rounded-lg border p-2 ${
                  r.ok ? 'border-emerald-300 bg-emerald-50 text-emerald-950' : 'border-rose-300 bg-rose-50 text-rose-950'
                }`}
              >
                <div className="flex justify-between font-bold">
                  <span>{r.label}</span>
                  <span>
                    {r.ok ? `HTTP ${r.httpStatus}` : 'FALLO'} · {r.latencyMs} ms
                  </span>
                </div>
                <p className="break-all text-slate-600">{r.url}</p>
                {r.ok ? (
                  <p className="mt-1 font-semibold">
                    Tasa: Bs. {r.rateStr} · Fecha: {r.effectiveDate} · Fuente: {r.source}
                  </p>
                ) : (
                  <p className="mt-1 font-semibold">{r.error}</p>
                )}
              </li>
            ))}
          </ul>
        )}

        {cachedBcv && (
          <p className="mt-2 rounded bg-slate-100 p-2 text-xs text-slate-700">
            Última tasa guardada offline en Dexie: <strong>Bs. {cachedBcv.rate_str}</strong> (entero{' '}
            {cachedBcv.rate_scaled}, fecha {cachedBcv.effective_date}).
          </p>
        )}
      </section>

      {/* COMPUERTAS 7 Y 8: SUPABASE SIN VPN + AUTH OFFLINE > 65 MIN */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h2 className="text-lg font-bold text-slate-900">7 y 8. Supabase RLS/Storage + Auth Offline &gt; 65 min</h2>
        <p className="mt-1 break-all text-xs text-slate-600">
          Endpoint: {sbConfig.url || 'Sin configurar (.env.local)'}
        </p>

        {!sbSession ? (
          <div className="mt-3 space-y-2">
            <label className="block text-sm font-semibold text-slate-800">
              Correo de prueba
              <input
                type="email"
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mt-1 min-h-[48px] w-full rounded-lg border border-slate-300 px-3 text-base"
                placeholder="pilota@ejemplo.com"
              />
            </label>
            <label className="block text-sm font-semibold text-slate-800">
              Contraseña
              <input
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1 min-h-[48px] w-full rounded-lg border border-slate-300 px-3 text-base"
              />
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="min-h-[48px] rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-800"
              >
                {showPassword ? 'Ocultar clave' : 'Mostrar clave'}
              </button>
              <button
                type="button"
                disabled={sbBusy || !email || !password}
                onClick={handleSignIn}
                className="min-h-[56px] flex-1 rounded-lg bg-emerald-700 px-4 font-bold text-white disabled:opacity-50"
              >
                Iniciar sesión
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-3 space-y-3">
            <div className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-950">
              <p className="font-bold">Sesión local activa: {sbSession.email}</p>
              <p className="text-xs">
                Tiempo desde login: <strong>{minutesSinceLogin} min</strong>{' '}
                {minutesSinceLogin >= 65 ? '(> 65 min cumplidos ✓)' : '(meta > 65 min en Modo Avión)'}
              </p>
              <p className="text-xs">Pendientes en cola local: {pendingOutboxCount}</p>
            </div>

            <div className="grid grid-cols-1 gap-2">
              <button
                type="button"
                disabled={sbBusy}
                onClick={handleTestRls}
                className="min-h-[48px] rounded-lg bg-slate-900 px-4 text-sm font-bold text-white disabled:opacity-50"
              >
                Probar INSERT + SELECT con RLS
              </button>
              <button
                type="button"
                disabled={sbBusy}
                onClick={handleTestStorage}
                className="min-h-[48px] rounded-lg bg-slate-800 px-4 text-sm font-bold text-white disabled:opacity-50"
              >
                Probar Subida/Descarga WebP (Bucket Privado)
              </button>
              <button
                type="button"
                onClick={handleQueueOffline}
                className="min-h-[56px] rounded-lg bg-amber-500 px-4 font-bold text-slate-950"
              >
                Registrar dato Offline (en Outbox local)
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={sbBusy}
                  onClick={handleFlushOutbox}
                  className="min-h-[48px] flex-1 rounded-lg bg-emerald-700 px-3 text-sm font-bold text-white disabled:opacity-50"
                >
                  Sincronizar ahora ({pendingOutboxCount})
                </button>
                <button
                  type="button"
                  disabled={sbBusy}
                  onClick={handleSignOut}
                  className="min-h-[48px] rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-800"
                >
                  Cerrar sesión
                </button>
              </div>
            </div>

            {sbDownloadedPhotoUrl && (
              <div className="flex items-center gap-3 rounded-lg border border-slate-200 p-2">
                <img
                  src={sbDownloadedPhotoUrl}
                  alt="Foto descargada desde bucket privado"
                  className="h-20 w-20 rounded object-cover"
                />
                <span className="text-xs font-semibold text-emerald-800">
                  Foto WebP descargada correctamente desde bucket privado `probe-photos`.
                </span>
              </div>
            )}

            {outboxRows.length > 0 && (
              <ul className="max-h-36 space-y-1 overflow-y-auto text-xs">
                {outboxRows.slice(0, 8).map((row) => (
                  <li key={row.id} className="flex justify-between rounded bg-slate-100 px-2 py-1">
                    <span className="truncate">{row.payload}</span>
                    <span className={row.synced_at ? 'font-bold text-emerald-700' : 'font-bold text-amber-700'}>
                      {row.synced_at ? 'Subido' : row.last_error ? 'Error' : 'Pendiente'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {sbStatus && <p className="mt-3 rounded bg-slate-100 p-2 text-sm text-slate-800">{sbStatus}</p>}
      </section>
    </div>
  );
}
