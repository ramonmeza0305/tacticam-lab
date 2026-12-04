import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Crosshair,
  Film,
  Flag,
  Flame,
  FlipHorizontal,
  Layers,
  Pause,
  Play,
  RotateCcw,
  ScanLine,
  Sparkles,
  Square,
  Upload,
  Video,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  ActionHighlight,
  AnalysisEvent,
  AnalysisSourceKind,
  CameraAngleType,
  ClipAnalysisResponse,
  CourtCalibration,
  FrameAnalysisResponse,
  HeatPoint,
  InputSourceType,
  OverlayVisibility,
  SportType,
  TrajectorySegment,
} from '../types/sports';
import {
  ALL_ZONE_IDS,
  clampPct,
  getDefaultCalibrationForAngle,
  getZoneBounds,
  projectCourtToVideo,
} from '../utils/courtGeometry';
import {
  captureVideoFrame,
  generatePracticeClip,
  getSupportedVideoMimeType,
  MotionFlowTracker,
  preScanActiveTimestamps,
  type OpticalMotionCell,
} from '../utils/visionEngine';
import { inspectVideoFile, type VideoContainerInfo } from '../utils/mp4Inspector';

type CalibrationHandleKey =
  | 'topLeft'
  | 'topRight'
  | 'bottomRight'
  | 'bottomLeft'
  | 'netTop'
  | 'netBottom';

const CALIBRATION_HANDLES: Array<{
  key: CalibrationHandleKey;
  label: string;
  isNet?: boolean;
}> = [
  { key: 'topLeft', label: 'E1' },
  { key: 'topRight', label: 'E2' },
  { key: 'bottomRight', label: 'E3' },
  { key: 'bottomLeft', label: 'E4' },
  { key: 'netTop', label: 'Red A', isNet: true },
  { key: 'netBottom', label: 'Red B', isNet: true },
];

interface VideoAnalyzerProps {
  sport: SportType;
  source: InputSourceType;
  cameraAngle: CameraAngleType;
  courtCalibration?: CourtCalibration;
  onCalibrationChange?: (cal: CourtCalibration) => void;
  overlays: OverlayVisibility;
  onToggleOverlay: (key: keyof OverlayVisibility) => void;
  events: AnalysisEvent[];
  heatPoints: HeatPoint[];
  trajectories: TrajectorySegment[];
  highlights?: ActionHighlight[];
  selectedJersey: string | null;
  activeEvent: AnalysisEvent | null;
  seekToTimestamp: number | null;
  currentPeriodLabel?: string;
  onMarkPeriod?: (timestampSec: number) => void;
  onSelectHighlight?: (eventId: string, timestampSec: number) => void;
  onTimeSync?: (timeSec: number) => void;
  onFrameAnalyzed: (
    timestampSec: number,
    raw: FrameAnalysisResponse,
    durationSec: number,
    meta?: { motionScore?: number; sourceKind?: AnalysisSourceKind },
  ) => void;
  onClipAnalyzed?: (clipResult: ClipAnalysisResponse, durationSec: number) => void;
  onRecordedClipReady: (file: File) => void;
  onOpenBoard?: () => void;
  onError: (msg: string) => void;
}

const PHASE_LABELS: Record<AnalysisEvent['tacticalPhase'], string> = {
  attack: 'Fase: Ataque',
  defense: 'Fase: Defensa',
  transition: 'Fase: Transición',
  set_piece: 'Balón Parado / Saque',
};

export const VideoAnalyzer: React.FC<VideoAnalyzerProps> = ({
  sport,
  source,
  cameraAngle,
  courtCalibration,
  onCalibrationChange,
  overlays,
  onToggleOverlay,
  heatPoints,
  trajectories,
  highlights = [],
  selectedJersey,
  activeEvent,
  seekToTimestamp,
  currentPeriodLabel,
  onMarkPeriod,
  onSelectHighlight,
  onTimeSync,
  onFrameAnalyzed,
  onClipAnalyzed,
  onRecordedClipReady,
  onOpenBoard,
  onError,
}) => {
  const liveVideoRef = useRef<HTMLVideoElement | null>(null);
  const recordedVideoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const prevFrameRef = useRef<string | null>(null);
  const videoUrlRef = useRef<string | null>(null);
  const playPromiseRef = useRef<Promise<void> | null>(null);
  const scanAbortRef = useRef<AbortController | null>(null);
  const trackerRef = useRef<MotionFlowTracker>(new MotionFlowTracker());
  const playbackTrackerRef = useRef<MotionFlowTracker>(new MotionFlowTracker());
  const playbackLastAnalyzedAtRef = useRef<number>(0);
  const playbackInFlightRef = useRef<boolean>(false);
  const motionCellsRef = useRef<OpticalMotionCell[]>([]);

  const [isCalibrating, setIsCalibrating] = useState(false);
  const [draggingHandle, setDraggingHandle] = useState<CalibrationHandleKey | null>(null);
  const effectiveCalibration = courtCalibration ?? getDefaultCalibrationForAngle(cameraAngle);

  const [cameraActive, setCameraActive] = useState(false);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [isRecording, setIsRecording] = useState(false);
  const [autoAnalyzeLive, setAutoAnalyzeLive] = useState(false);
  const [autoAnalyzePlayback, setAutoAnalyzePlayback] = useState(false);
  const [playbackAnalysisCount, setPlaybackAnalysisCount] = useState(0);

  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoName, setVideoName] = useState<string>('');
  const [videoSizeMb, setVideoSizeMb] = useState<number>(0);
  const [videoReadyState, setVideoReadyState] = useState<number>(0);
  const [bufferedPct, setBufferedPct] = useState<number>(0);
  const [loadPhaseText, setLoadPhaseText] = useState<string>('');
  const [loadPercent, setLoadPercent] = useState<number>(0);
  const [showReadyBanner, setShowReadyBanner] = useState<boolean>(false);
  const [isLoadingVideo, setIsLoadingVideo] = useState(false);
  const [containerInfo, setContainerInfo] = useState<VideoContainerInfo | null>(null);
  const [codecErrorMsg, setCodecErrorMsg] = useState<string | null>(null);
  const [transcodeState, setTranscodeState] = useState<{
    phase: 'uploading' | 'converting' | 'downloading';
    progress: number;
    jobId?: string;
  } | null>(null);
  const videoFileRef = useRef<File | null>(null);
  const transcodeAbortRef = useRef<AbortController | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);

  const [scanRange, setScanRange] = useState<'full' | 'window'>('full');
  const [scanDensity, setScanDensity] = useState<number>(24);
  const [smartActivityScan, setSmartActivityScan] = useState<boolean>(true);
  const [clipWindowSec, setClipWindowSec] = useState<number>(30);
  const [analyzingFrame, setAnalyzingFrame] = useState(false);
  const [singleFrameInfo, setSingleFrameInfo] = useState<{
    timestampSec: number;
    stage: 'capturing' | 'ai';
    progress: number;
  } | null>(null);
  const [playbackStatus, setPlaybackStatus] = useState<{
    busy: boolean;
    motionPct: number;
    lastTs: number | null;
  }>({ busy: false, motionPct: 0, lastTs: null });
  const [scanState, setScanState] = useState<{
    mode: 'smart_scan' | 'uniform_scan' | 'clip';
    stage: 'prescan' | 'extracting' | 'analyzing' | 'clip';
    current: number;
    total: number;
    clipProgress?: number;
    rangeLabel?: string;
  } | null>(null);
  const [generatingClip, setGeneratingClip] = useState(false);
  const [practiceClipPct, setPracticeClipPct] = useState(0);
  const [liveSeconds, setLiveSeconds] = useState(0);
  const [analysisStatus, setAnalysisStatus] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const safePlay = useCallback(async (video: HTMLVideoElement): Promise<boolean> => {
    try {
      const p = video.play();
      playPromiseRef.current = p;
      await p;
      return true;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return false;
      }
      throw err;
    } finally {
      playPromiseRef.current = null;
    }
  }, []);

  const safePause = useCallback(async (video: HTMLVideoElement | null) => {
    if (!video) return;
    if (playPromiseRef.current) {
      try {
        await playPromiseRef.current;
      } catch {
        // Ignore interrupted play errors
      }
    }
    if (!video.paused) {
      video.pause();
    }
  }, []);

  const stopCamera = useCallback(() => {
    setAutoAnalyzeLive(false);
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    setIsRecording(false);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (liveVideoRef.current) {
      if (liveVideoRef.current.srcObject) {
        if (!liveVideoRef.current.paused) {
          liveVideoRef.current.pause();
        }
        liveVideoRef.current.srcObject = null;
      }
    }
    setCameraActive(false);
    trackerRef.current.reset();
    motionCellsRef.current = [];
  }, []);

  const startCamera = useCallback(
    async (mode: 'environment' | 'user' = facingMode) => {
      try {
        stopCamera();
        if (!navigator.mediaDevices?.getUserMedia) {
          onError('Este navegador no permite acceso a cámara. Usa el modo Video grabado.');
          return;
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: mode },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
        streamRef.current = stream;
        const video = liveVideoRef.current;
        if (video) {
          video.srcObject = stream;
          await new Promise<void>((resolve) => {
            if (video.readyState >= 1) {
              resolve();
              return;
            }
            const onLoaded = () => {
              video.removeEventListener('loadedmetadata', onLoaded);
              resolve();
            };
            video.addEventListener('loadedmetadata', onLoaded);
          });
          await safePlay(video);
        }
        setCameraActive(true);
        setLiveSeconds(0);
        prevFrameRef.current = null;
        trackerRef.current.reset();
      } catch (err) {
        stopCamera();
        const msg =
          err instanceof Error
            ? `No se pudo iniciar la cámara (${err.message}). Revisa los permisos del celular o navegador.`
            : 'Permiso de cámara denegado.';
        onError(msg);
      }
    },
    [facingMode, onError, safePlay, stopCamera],
  );

  useEffect(() => {
    if (source === 'recorded') {
      stopCamera();
    } else {
      void safePause(recordedVideoRef.current);
      setIsPlaying(false);
    }
  }, [safePause, source, stopCamera]);

  useEffect(() => {
    return () => {
      if (scanAbortRef.current) {
        scanAbortRef.current.abort();
      }
      if (transcodeAbortRef.current) {
        transcodeAbortRef.current.abort();
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
      if (videoUrlRef.current) {
        URL.revokeObjectURL(videoUrlRef.current);
        videoUrlRef.current = null;
      }
    };
  }, []);

  // Explicitly trigger load() when a new recorded blob URL mounts (critical for Android Chrome large MP4)
  useEffect(() => {
    const video = recordedVideoRef.current;
    if (!video || !videoUrl) return;
    video.muted = isMuted;
    video.load();
  }, [videoUrl]);

  useEffect(() => {
    if (recordedVideoRef.current) {
      recordedVideoRef.current.muted = isMuted;
    }
  }, [isMuted]);

  useEffect(() => {
    if (!cameraActive) return;
    const id = window.setInterval(() => {
      setLiveSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [cameraActive]);

  useEffect(() => {
    const video = recordedVideoRef.current;
    if (seekToTimestamp === null || source !== 'recorded' || !video || !videoUrl) return;
    if (video.readyState < 1) return;
    const safeTarget =
      Number.isFinite(duration) && duration > 0
        ? Math.max(0, Math.min(duration, seekToTimestamp))
        : Math.max(0, seekToTimestamp);
    video.currentTime = safeTarget;
    setCurrentTime(safeTarget);
  }, [duration, seekToTimestamp, source, videoUrl]);

  const getActiveVideoElement = useCallback((): HTMLVideoElement | null => {
    return source === 'live' ? liveVideoRef.current : recordedVideoRef.current;
  }, [source]);

  // Wait up to timeoutMs for a recorded MP4 to finish metadata/first-frame decoding (crucial on Android Chrome)
  const ensureVideoFrameReady = useCallback(async (video: HTMLVideoElement): Promise<boolean> => {
    if (video.readyState >= 2 && video.videoWidth > 0) {
      return true;
    }

    // If metadata hasn't arrived yet, wait up to 8s
    if (video.readyState < 1) {
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          video.removeEventListener('loadedmetadata', finish);
          video.removeEventListener('loadeddata', finish);
          video.removeEventListener('error', finish);
          window.clearTimeout(timer);
          resolve();
        };
        const timer = window.setTimeout(finish, 8000);
        video.addEventListener('loadedmetadata', finish);
        video.addEventListener('loadeddata', finish);
        video.addEventListener('error', finish);
      });
    }

    if (video.error) {
      return false;
    }

    if (video.readyState >= 2 && video.videoWidth > 0) {
      setVideoReadyState(video.readyState);
      return true;
    }

    // Force mobile hardware decoder to decode the current frame via muted play->pause or tiny seek
    if (video.readyState >= 1) {
      try {
        const wasMuted = video.muted;
        video.muted = true;
        await safePlay(video);
        await new Promise((r) => window.setTimeout(r, 120));
        await safePause(video);
        video.muted = wasMuted;
      } catch {
        // Fallback: seek slightly to trigger frame decode
        await new Promise<void>((resolve) => {
          const done = () => {
            video.removeEventListener('seeked', done);
            video.removeEventListener('loadeddata', done);
            window.clearTimeout(t);
            resolve();
          };
          const t = window.setTimeout(done, 2500);
          video.addEventListener('seeked', done);
          video.addEventListener('loadeddata', done);
          video.currentTime = Math.max(0.05, video.currentTime);
        });
      }
    }

    setVideoReadyState(video.readyState);
    return !video.error && video.readyState >= 2 && video.videoWidth > 0;
  }, [safePause, safePlay]);

  const analyzeSingleFrame = useCallback(
    async (timestampOverride?: number) => {
      const video = getActiveVideoElement();
      if (!video || analyzingFrame) return;

      const tsGuess =
        typeof timestampOverride === 'number'
          ? timestampOverride
          : source === 'live'
            ? liveSeconds
            : video.currentTime;

      setAnalyzingFrame(true);
      setAnalysisStatus(null);
      setSingleFrameInfo({ timestampSec: tsGuess, stage: 'capturing', progress: 22 });

      const aiTicker = window.setInterval(() => {
        setSingleFrameInfo((prev) =>
          prev && prev.stage === 'ai'
            ? { ...prev, progress: Math.min(93, prev.progress + 7) }
            : prev,
        );
      }, 350);

      try {
        if (source === 'recorded') {
          const ready = await ensureVideoFrameReady(video);
          if (!ready) {
            if (video.readyState >= 1 && video.videoWidth === 0) {
              throw new Error(
                'El navegador leyó el archivo pero no puede decodificar la pista de video (posible códec H.265/HEVC). Usa MP4 H.264.',
              );
            }
            throw new Error(
              'El video aún está cargando fotogramas desde el dispositivo. Presiona Reproducir un segundo y vuelve a intentar.',
            );
          }
        }

        const frame = captureVideoFrame(video, 720, 0.78);
        if (!frame) {
          throw new Error('Aún no hay señal de video lista para capturar.');
        }

        const ts =
          typeof timestampOverride === 'number'
            ? timestampOverride
            : source === 'live'
              ? liveSeconds
              : video.currentTime;

        setSingleFrameInfo({ timestampSec: ts, stage: 'ai', progress: 45 });

        const res = await fetch('/api/analyze/frame', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sport,
            cameraAngle,
            mode: source,
            timestampSec: ts,
            mimeType: 'image/jpeg',
            imageBase64: frame,
            previousFrameBase64: prevFrameRef.current || undefined,
            courtCalibration: courtCalibration || undefined,
          }),
        });

        const data = (await res.json()) as FrameAnalysisResponse & { error?: string };
        if (!res.ok) {
          if (res.status === 429 || res.status === 403) {
            setAutoAnalyzeLive(false);
          }
          throw new Error(data.error || 'Error analizando el fotograma.');
        }

        if (
          data.courtCalibration &&
          courtCalibration?.mode !== 'manual' &&
          onCalibrationChange
        ) {
          onCalibrationChange(data.courtCalibration);
        }

        prevFrameRef.current = frame;
        const { energy } = playbackTrackerRef.current.sampleWithEnergy(video);
        const safeDur =
          source === 'live'
            ? Math.max(liveSeconds, 1)
            : Number.isFinite(video.duration) && video.duration > 0
              ? video.duration
              : Math.max(duration, ts, 1);
        setSingleFrameInfo({ timestampSec: ts, stage: 'ai', progress: 100 });
        onFrameAnalyzed(ts, data, safeDur, { motionScore: energy, sourceKind: 'frame' });
        setAnalysisStatus({
          type: 'success',
          text: `Cuadro en ${formatSeconds(ts)} analizado (${data.players?.length ?? 0} jugadores, ${data.heatZones?.length ?? 0} puntos de calor).`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Error al procesar fotograma.';
        setAnalysisStatus({ type: 'error', text: msg });
        onError(msg);
      } finally {
        window.clearInterval(aiTicker);
        setAnalyzingFrame(false);
        setSingleFrameInfo(null);
      }
    },
    [
      analyzingFrame,
      cameraAngle,
      courtCalibration,
      duration,
      ensureVideoFrameReady,
      getActiveVideoElement,
      liveSeconds,
      onCalibrationChange,
      onError,
      onFrameAnalyzed,
      source,
      sport,
    ],
  );

  useEffect(() => {
    if (!cameraActive || !autoAnalyzeLive || source !== 'live') return;
    const timer = window.setInterval(() => {
      if (!analyzingFrame) {
        void analyzeSingleFrame();
      }
    }, 4500);
    return () => window.clearInterval(timer);
  }, [analyzeSingleFrame, analyzingFrame, autoAnalyzeLive, cameraActive, source]);

  // Continuous Playback Auto-Analysis for Recorded Video
  useEffect(() => {
    if (
      source !== 'recorded' ||
      !videoUrl ||
      !isPlaying ||
      !autoAnalyzePlayback ||
      Boolean(scanState) ||
      Boolean(codecErrorMsg) ||
      Boolean(transcodeState)
    ) {
      return;
    }

    const timer = window.setInterval(async () => {
      const video = recordedVideoRef.current;
      if (!video || video.paused || video.readyState < 2 || video.videoWidth === 0) return;
      if (playbackInFlightRef.current) return;

      const { energy } = playbackTrackerRef.current.sampleWithEnergy(video);
      setPlaybackStatus((prev) => ({ ...prev, motionPct: energy }));
      const now = Date.now();
      const elapsed = now - playbackLastAnalyzedAtRef.current;
      const shouldSample = elapsed >= 3200 || (energy >= 30 && elapsed >= 2000);
      if (!shouldSample) return;

      const frame = captureVideoFrame(video, 640, 0.72);
      if (!frame) return;

      playbackInFlightRef.current = true;
      playbackLastAnalyzedAtRef.current = now;
      const ts = video.currentTime;
      setPlaybackStatus({ busy: true, motionPct: energy, lastTs: ts });
      const safeDur =
        Number.isFinite(video.duration) && video.duration > 0
          ? video.duration
          : Math.max(duration, ts, 1);

      try {
        const res = await fetch('/api/analyze/frame', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sport,
            cameraAngle,
            mode: 'recorded',
            timestampSec: ts,
            mimeType: 'image/jpeg',
            imageBase64: frame,
            previousFrameBase64: prevFrameRef.current || undefined,
            courtCalibration: courtCalibration || undefined,
          }),
        });
        const data = (await res.json()) as FrameAnalysisResponse & { error?: string };
        if (res.ok) {
          if (
            data.courtCalibration &&
            courtCalibration?.mode !== 'manual' &&
            onCalibrationChange
          ) {
            onCalibrationChange(data.courtCalibration);
          }
          prevFrameRef.current = frame;
          onFrameAnalyzed(ts, data, safeDur, {
            motionScore: energy,
            sourceKind: 'continuous',
          });
          setPlaybackAnalysisCount((c) => c + 1);
        } else if (res.status === 429 || res.status === 403) {
          const errMsg = data?.error || 'Se alcanzó el límite de solicitudes de Gemini IA.';
          setAutoAnalyzePlayback(false);
          setAnalysisStatus({ type: 'error', text: errMsg });
          onError(errMsg);
        }
      } catch {
        // Silently continue playback loop on transient mobile network drop
      } finally {
        playbackInFlightRef.current = false;
        setPlaybackStatus((prev) => ({ ...prev, busy: false }));
      }
    }, 650);

    return () => window.clearInterval(timer);
  }, [
    autoAnalyzePlayback,
    cameraAngle,
    codecErrorMsg,
    courtCalibration,
    duration,
    isPlaying,
    onCalibrationChange,
    onError,
    onFrameAnalyzed,
    scanState,
    source,
    sport,
    transcodeState,
    videoUrl,
  ]);

  useEffect(() => {
    let rafId = 0;
    let lastFlowSample = 0;

    const renderLoop = (now: number) => {
      const video = source === 'live' ? liveVideoRef.current : recordedVideoRef.current;
      const canvas = overlayCanvasRef.current;
      if (video && canvas) {
        const rect = video.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          if (canvas.width !== Math.round(rect.width) || canvas.height !== Math.round(rect.height)) {
            canvas.width = Math.round(rect.width);
            canvas.height = Math.round(rect.height);
          }
        }

        const isActiveVideo =
          (source === 'live' && cameraActive) || (source === 'recorded' && Boolean(videoUrl));

        if (isActiveVideo && overlays.opticalFlow && now - lastFlowSample > 85) {
          if ((source === 'live' && cameraActive) || !video.paused) {
            motionCellsRef.current = trackerRef.current.sample(video);
          }
          lastFlowSample = now;
        }

        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          drawVideoOverlays(ctx, canvas.width, canvas.height, {
            overlays,
            motionCells: motionCellsRef.current,
            heatPoints,
            trajectories,
            activeEvent,
            selectedJersey,
            calibration: effectiveCalibration,
            showZones: (overlays.zones || isCalibrating) && isActiveVideo,
          });
        }
      }
      rafId = requestAnimationFrame(renderLoop);
    };

    rafId = requestAnimationFrame(renderLoop);
    return () => cancelAnimationFrame(rafId);
  }, [
    activeEvent,
    cameraActive,
    effectiveCalibration,
    heatPoints,
    isCalibrating,
    overlays,
    selectedJersey,
    source,
    trajectories,
    videoUrl,
  ]);

  const loadVideoFile = useCallback(
    async (file: File) => {
      if (scanAbortRef.current) {
        scanAbortRef.current.abort();
        scanAbortRef.current = null;
        setScanState(null);
      }
      if (transcodeAbortRef.current) {
        transcodeAbortRef.current.abort();
        transcodeAbortRef.current = null;
        setTranscodeState(null);
      }
      await safePause(recordedVideoRef.current);
      setIsPlaying(false);
      setAutoAnalyzePlayback(false);
      setPlaybackAnalysisCount(0);
      setPlaybackStatus({ busy: false, motionPct: 0, lastTs: null });
      playbackTrackerRef.current.reset();
      playbackLastAnalyzedAtRef.current = 0;
      setIsLoadingVideo(true);
      setVideoReadyState(0);
      setBufferedPct(0);
      setLoadPercent(15);
      setLoadPhaseText('Inspeccionando contenedor y códec de video...');
      setShowReadyBanner(false);
      setCodecErrorMsg(null);
      setContainerInfo(null);
      setAnalysisStatus(null);
      videoFileRef.current = file;

      let info: VideoContainerInfo | null = null;
      try {
        info = await inspectVideoFile(file);
        setContainerInfo(info);
      } catch {
        // ignore header inspect failures
      }

      setLoadPercent(38);
      setLoadPhaseText('Indexando metadatos y pistas del video...');

      if (videoUrlRef.current) {
        URL.revokeObjectURL(videoUrlRef.current);
      }
      // If Android Photo Picker omitted MIME type on an MP4 container, ensure video/mp4 MIME
      const sourceBlob =
        !file.type && info?.isMp4Header ? new Blob([file], { type: 'video/mp4' }) : file;
      const nextUrl = URL.createObjectURL(sourceBlob);
      videoUrlRef.current = nextUrl;
      setVideoUrl(nextUrl);
      setVideoName(file.name);
      setVideoSizeMb(Math.round((file.size / (1024 * 1024)) * 10) / 10);
      setCurrentTime(0);
      setDuration(0);
      prevFrameRef.current = null;
      trackerRef.current.reset();
      motionCellsRef.current = [];
    },
    [safePause],
  );

  const handleCancelTranscode = async () => {
    const jobId = transcodeState?.jobId;
    if (transcodeAbortRef.current) {
      transcodeAbortRef.current.abort();
      transcodeAbortRef.current = null;
    }
    setTranscodeState(null);
    if (jobId) {
      void fetch(`/api/video/transcode/${encodeURIComponent(jobId)}`, { method: 'DELETE' }).catch(
        () => {},
      );
    }
  };

  const handleConvertToH264 = async () => {
    const file = videoFileRef.current;
    if (!file || transcodeState) return;

    const abortCtrl = new AbortController();
    transcodeAbortRef.current = abortCtrl;
    let activeJobId = '';

    try {
      setTranscodeState({ phase: 'uploading', progress: 0 });
      const startRes = await fetch('/api/video/transcode/start', {
        method: 'POST',
        signal: abortCtrl.signal,
      });
      const startData = await startRes.json();
      if (!startRes.ok || !startData.jobId) {
        throw new Error(startData.error || 'No se pudo iniciar la conversión.');
      }
      activeJobId = startData.jobId;

      const chunkSize = 8 * 1024 * 1024; // 8 MB chunks (safe under Cloud Run 32 MB request limit)
      let offset = 0;
      while (offset < file.size) {
        if (abortCtrl.signal.aborted) return;
        const slice = file.slice(offset, Math.min(file.size, offset + chunkSize));
        const chunkRes = await fetch(
          `/api/video/transcode/${encodeURIComponent(activeJobId)}/chunk`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: slice,
            signal: abortCtrl.signal,
          },
        );
        const chunkData = await chunkRes.json();
        if (!chunkRes.ok) {
          throw new Error(chunkData.error || 'Error subiendo fragmento de video.');
        }
        offset += slice.size;
        const uploadPct = Math.min(100, Math.round((offset / Math.max(1, file.size)) * 100));
        setTranscodeState({ phase: 'uploading', progress: uploadPct, jobId: activeJobId });
      }

      setTranscodeState({ phase: 'converting', progress: 1, jobId: activeJobId });
      const runRes = await fetch(`/api/video/transcode/${encodeURIComponent(activeJobId)}/run`, {
        method: 'POST',
        signal: abortCtrl.signal,
      });
      const runData = await runRes.json();
      if (!runRes.ok) {
        throw new Error(runData.error || 'Error iniciando conversión H.264.');
      }

      // Poll conversion progress
      while (!abortCtrl.signal.aborted) {
        await new Promise((r) => window.setTimeout(r, 1200));
        if (abortCtrl.signal.aborted) return;
        const stRes = await fetch(
          `/api/video/transcode/${encodeURIComponent(activeJobId)}/status`,
          { signal: abortCtrl.signal },
        );
        const stData = await stRes.json();
        if (!stRes.ok) {
          throw new Error(stData.error || 'Se perdió el estado de conversión.');
        }
        if (stData.status === 'error') {
          throw new Error(stData.error || 'Falló la conversión a H.264.');
        }
        if (stData.status === 'ready') {
          break;
        }
        setTranscodeState({
          phase: 'converting',
          progress: Math.max(1, Math.min(99, Number(stData.progress) || 1)),
          jobId: activeJobId,
        });
      }

      if (abortCtrl.signal.aborted) return;

      setTranscodeState({ phase: 'downloading', progress: 95, jobId: activeJobId });
      const fileRes = await fetch(`/api/video/transcode/${encodeURIComponent(activeJobId)}/file`, {
        signal: abortCtrl.signal,
      });
      if (!fileRes.ok) {
        throw new Error('No se pudo descargar el video convertido.');
      }
      const convertedBlob = await fileRes.blob();
      const baseName = file.name.replace(/\.[^.]+$/, '');
      const convertedFile = new File([convertedBlob], `${baseName}_h264.mp4`, {
        type: 'video/mp4',
      });

      setTranscodeState(null);
      transcodeAbortRef.current = null;
      await loadVideoFile(convertedFile);
      setAnalysisStatus({
        type: 'success',
        text: 'Video convertido a MP4 H.264 compatible. Ya puedes reproducir y escanear.',
      });
    } catch (err) {
      if (activeJobId) {
        void fetch(`/api/video/transcode/${encodeURIComponent(activeJobId)}`, {
          method: 'DELETE',
        }).catch(() => {});
      }
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      const msg = err instanceof Error ? err.message : 'No se pudo convertir el archivo.';
      setCodecErrorMsg(msg);
      onError(msg);
      setTranscodeState(null);
      transcodeAbortRef.current = null;
    }
  };

  const handleToggleRecordLive = () => {
    if (!streamRef.current) return;
    if (isRecording && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
      return;
    }

    const mimeType = getSupportedVideoMimeType();
    const recorder = mimeType
      ? new MediaRecorder(streamRef.current, { mimeType })
      : new MediaRecorder(streamRef.current);
    const actualMime = recorder.mimeType || mimeType || 'video/webm';
    const ext = actualMime.includes('mp4') ? 'mp4' : 'webm';

    recordedChunksRef.current = [];
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) recordedChunksRef.current.push(e.data);
    };
    recorder.onstop = () => {
      const blob = new Blob(recordedChunksRef.current, { type: actualMime });
      if (blob.size > 0) {
        const file = new File([blob], `captura_${sport}_${Date.now()}.${ext}`, {
          type: actualMime,
        });
        void loadVideoFile(file);
        onRecordedClipReady(file);
      }
    };
    mediaRecorderRef.current = recorder;
    recorder.start(250);
    setIsRecording(true);
  };

  const isSupportedVideoFile = (file: File) => {
    if (file.type && file.type.startsWith('video/')) return true;
    return /\.(mp4|m4v|mov|webm|mkv|avi|3gp|ogv)$/i.test(file.name);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      if (!isSupportedVideoFile(file)) {
        onError(`El archivo "${file.name}" no parece ser un video compatible (MP4, MOV, WebM).`);
        return;
      }
      void loadVideoFile(file);
    }
  };

  const handleDropFile = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDraggingFile(false);
    if (source !== 'recorded') return;
    const file = e.dataTransfer.files?.[0];
    if (file && isSupportedVideoFile(file)) {
      void loadVideoFile(file);
    } else if (file) {
      onError('El archivo soltado no es un formato de video compatible (MP4, MOV, WebM).');
    }
  };

  const handleGeneratePractice = async () => {
    setGeneratingClip(true);
    setPracticeClipPct(2);
    try {
      const file = await generatePracticeClip(sport, (pct) => setPracticeClipPct(pct));
      await loadVideoFile(file);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'No se pudo generar el clip de práctica.');
    } finally {
      setGeneratingClip(false);
      setPracticeClipPct(0);
    }
  };

  // Never keep blocking overlay indefinitely on large Android files
  useEffect(() => {
    if (!isLoadingVideo) return;
    const id = window.setTimeout(() => {
      setIsLoadingVideo(false);
    }, 3500);
    return () => window.clearTimeout(id);
  }, [isLoadingVideo, videoUrl]);

  const updateBufferedState = useCallback((v: HTMLVideoElement) => {
    if (!Number.isFinite(v.duration) || v.duration <= 0 || v.buffered.length === 0) return;
    const end = v.buffered.end(v.buffered.length - 1);
    const pct = Math.max(0, Math.min(100, Math.round((end / v.duration) * 100)));
    setBufferedPct(pct);
  }, []);

  const markVideoSignalReady = useCallback(
    (v: HTMLVideoElement) => {
      setIsLoadingVideo(false);
      setVideoReadyState(v.readyState);
      updateBufferedState(v);
      if (v.readyState >= 2 && v.videoWidth > 0) {
        setLoadPercent(100);
        setLoadPhaseText('Señal de video lista para reproducir y analizar');
        setShowReadyBanner(true);
      }
    },
    [updateBufferedState],
  );

  useEffect(() => {
    if (!showReadyBanner) return;
    const id = window.setTimeout(() => setShowReadyBanner(false), 4500);
    return () => window.clearTimeout(id);
  }, [showReadyBanner]);

  const handleRecordedLoadedMetadata = () => {
    const video = recordedVideoRef.current;
    if (!video) return;
    video.playbackRate = playbackRate;
    setVideoReadyState(video.readyState);
    updateBufferedState(video);
    setIsLoadingVideo(false);
    if (video.readyState >= 2 && video.videoWidth > 0) {
      setLoadPercent(100);
      setLoadPhaseText('Señal de video lista para reproducir y analizar');
      setShowReadyBanner(true);
    } else {
      setLoadPercent(68);
      setLoadPhaseText('Metadatos indexados · Decodificando primer fotograma...');
    }

    if (video.videoWidth === 0 || video.videoHeight === 0) {
      const detectedLabel = containerInfo?.videoCodec
        ? `Códec detectado: ${containerInfo.videoCodec}`
        : 'Códec de video no soportado por el navegador';
      const msg = `${detectedLabel}. Chrome móvil no puede decodificar la imagen de "${videoName || 'este archivo'}".`;
      setCodecErrorMsg(msg);
      onError(msg);
    }

    if (Number.isFinite(video.duration) && video.duration > 0) {
      setDuration(video.duration);
      if (video.duration >= 900 && scanDensity < 48) {
        setScanDensity(48);
      }
      // Nudge first frame decode if browser stopped at HAVE_METADATA
      if (video.readyState < 2 && video.currentTime === 0) {
        video.currentTime = 0.05;
      }
      return;
    }

    const fixDuration = () => {
      video.removeEventListener('timeupdate', fixDuration);
      if (Number.isFinite(video.duration) && video.duration > 0) {
        setDuration(video.duration);
      } else {
        setDuration(5);
      }
      video.currentTime = 0;
    };
    video.addEventListener('timeupdate', fixDuration);
    video.currentTime = 1e10;
  };

  const handleCancelScan = () => {
    if (scanAbortRef.current) {
      scanAbortRef.current.abort();
      scanAbortRef.current = null;
    }
    setScanState(null);
  };

  const handleScanFullVideo = async () => {
    const video = recordedVideoRef.current;
    if (!video || !videoUrl || scanState) return;

    setAnalysisStatus(null);
    await safePause(video);
    setIsPlaying(false);

    const ready = await ensureVideoFrameReady(video);
    if (!ready) {
      const msg =
        video.readyState >= 1 && video.videoWidth === 0
          ? 'No se puede decodificar la pista de video de este MP4 (posible códec HEVC/H.265).'
          : 'El video todavía no entrega señal de imagen. Pulsa Play un momento y vuelve a escanear.';
      setAnalysisStatus({ type: 'error', text: msg });
      onError(msg);
      return;
    }

    const effectiveDuration =
      Number.isFinite(duration) && duration > 0
        ? duration
        : Number.isFinite(video.duration) && video.duration > 0
          ? video.duration
          : 5;

    let startSec = 0;
    let endSec = Math.max(0.2, effectiveDuration - 0.15);

    if (scanRange === 'window' && effectiveDuration > 240) {
      startSec = Math.max(0, currentTime - 90);
      endSec = Math.min(effectiveDuration - 0.15, currentTime + 90);
    }

    const totalSamples = Math.max(8, Math.min(96, scanDensity));
    const scanMode: 'smart_scan' | 'uniform_scan' = smartActivityScan ? 'smart_scan' : 'uniform_scan';
    const abortCtrl = new AbortController();
    scanAbortRef.current = abortCtrl;

    try {
      let targetSlots: Array<{ timestampSec: number; motionScore?: number }> = [];
      if (smartActivityScan) {
        setScanState({
          mode: scanMode,
          stage: 'prescan',
          current: 0,
          total: totalSamples * 2,
        });
        targetSlots = await preScanActiveTimestamps(
          video,
          startSec,
          endSec,
          totalSamples,
          abortCtrl.signal,
          (curr, total) =>
            setScanState({ mode: scanMode, stage: 'prescan', current: curr, total }),
        );
      } else {
        targetSlots = Array.from({ length: totalSamples }, (_, i) => ({
          timestampSec:
            totalSamples === 1
              ? startSec
              : startSec + (i / (totalSamples - 1)) * Math.max(0.1, endSec - startSec),
        }));
      }

      if (abortCtrl.signal.aborted || targetSlots.length === 0) return;

      const extractedFrames: Array<{ timestampSec: number; frame: string; motionScore?: number }> = [];
      setScanState({
        mode: scanMode,
        stage: 'extracting',
        current: 0,
        total: targetSlots.length,
      });

      for (let i = 0; i < targetSlots.length; i++) {
        if (abortCtrl.signal.aborted) return;
        const slot = targetSlots[i];
        await seekWithTimeout(video, slot.timestampSec, 4500, abortCtrl.signal);
        if (abortCtrl.signal.aborted) return;

        setCurrentTime(slot.timestampSec);
        const frame = captureVideoFrame(video, 640, 0.72);
        if (frame) {
          extractedFrames.push({
            timestampSec: slot.timestampSec,
            frame,
            motionScore: slot.motionScore,
          });
        }
        setScanState({
          mode: scanMode,
          stage: 'extracting',
          current: i + 1,
          total: targetSlots.length,
        });
      }

      if (extractedFrames.length === 0 || abortCtrl.signal.aborted) {
        const msg = 'No se pudieron extraer fotogramas de este video.';
        setAnalysisStatus({ type: 'error', text: msg });
        onError(msg);
        return;
      }

      setScanState({
        mode: scanMode,
        stage: 'analyzing',
        current: 0,
        total: extractedFrames.length,
      });

      // Group frames into chronological batches of 8 to cut Gemini API quota usage by ~8x
      // while preserving real multi-frame ball & player trajectory continuity.
      const batchSize = 8;
      const batches: Array<typeof extractedFrames> = [];
      for (let i = 0; i < extractedFrames.length; i += batchSize) {
        batches.push(extractedFrames.slice(i, i + batchSize));
      }

      let completedCount = 0;
      let successCount = 0;
      let lastErrorMsg = '';
      let fatalQuotaOrAuth = false;

      for (const batch of batches) {
        if (abortCtrl.signal.aborted || fatalQuotaOrAuth) break;

        try {
          if (batch.length === 1) {
            const single = batch[0];
            const res = await fetch('/api/analyze/frame', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: abortCtrl.signal,
              body: JSON.stringify({
                sport,
                cameraAngle,
                mode: 'recorded',
                timestampSec: single.timestampSec,
                mimeType: 'image/jpeg',
                imageBase64: single.frame,
                previousFrameBase64: prevFrameRef.current || undefined,
                courtCalibration: courtCalibration || undefined,
              }),
            });
            const data = (await res.json()) as FrameAnalysisResponse & { error?: string };
            if (!res.ok) {
              if (res.status === 429 || res.status === 403) fatalQuotaOrAuth = true;
              throw new Error(data.error || 'Error escaneando fotograma.');
            }
            if (
              data.courtCalibration &&
              courtCalibration?.mode !== 'manual' &&
              onCalibrationChange
            ) {
              onCalibrationChange(data.courtCalibration);
            }
            prevFrameRef.current = single.frame;
            onFrameAnalyzed(single.timestampSec, data, effectiveDuration, {
              motionScore: single.motionScore,
              sourceKind: 'frame',
            });
            successCount += 1;
          } else {
            const batchStart = batch[0].timestampSec;
            const batchEnd = batch[batch.length - 1].timestampSec;
            const res = await fetch('/api/analyze/clip', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: abortCtrl.signal,
              body: JSON.stringify({
                sport,
                cameraAngle,
                startSec: batchStart,
                endSec: batchEnd,
                courtCalibration: courtCalibration || undefined,
                frames: batch.map((f) => ({
                  timestampSec: f.timestampSec,
                  imageBase64: f.frame,
                  mimeType: 'image/jpeg',
                })),
              }),
            });
            const data = (await res.json()) as ClipAnalysisResponse & { error?: string };
            if (!res.ok) {
              if (res.status === 429 || res.status === 403) fatalQuotaOrAuth = true;
              throw new Error(data.error || 'Error analizando lote de fotogramas.');
            }

            if (
              data.courtCalibration &&
              courtCalibration?.mode !== 'manual' &&
              onCalibrationChange
            ) {
              onCalibrationChange(data.courtCalibration);
            }

            const batchEvents = Array.isArray(data.events) ? data.events : [];
            if (onClipAnalyzed && batchEvents.length > 0) {
              onClipAnalyzed(data, effectiveDuration);
            } else {
              for (let eIdx = 0; eIdx < batchEvents.length; eIdx++) {
                const ev = batchEvents[eIdx];
                onFrameAnalyzed(ev.timestampSec, ev, effectiveDuration, {
                  motionScore: batch[Math.min(eIdx, batch.length - 1)]?.motionScore,
                  sourceKind: 'frame',
                });
              }
            }
            prevFrameRef.current = batch[batch.length - 1].frame;
            successCount += Math.max(batchEvents.length, batch.length);
          }
        } catch (batchErr) {
          if (batchErr instanceof DOMException && batchErr.name === 'AbortError') {
            return;
          }
          lastErrorMsg =
            batchErr instanceof Error ? batchErr.message : 'Error analizando fotogramas con IA.';
        } finally {
          completedCount = Math.min(extractedFrames.length, completedCount + batch.length);
          setScanState({
            mode: scanMode,
            stage: 'analyzing',
            current: completedCount,
            total: extractedFrames.length,
          });
        }
      }

      if (!abortCtrl.signal.aborted) {
        if (successCount === 0) {
          const msg = lastErrorMsg || 'El servicio de análisis no devolvió resultados. Intenta de nuevo.';
          setAnalysisStatus({ type: 'error', text: msg });
          onError(msg);
        } else if (fatalQuotaOrAuth && lastErrorMsg) {
          const msg = `Escaneo parcial: se analizaron ${Math.min(successCount, extractedFrames.length)} cuadros en el Tablero 2D antes de alcanzar la cuota (${lastErrorMsg})`;
          setAnalysisStatus({ type: 'error', text: msg });
          onError(msg);
        } else {
          setAnalysisStatus({
            type: 'success',
            text: `Escaneo inteligente completado: ${Math.min(successCount, extractedFrames.length)} cuadros activos en el Tablero 2D.`,
          });
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      const msg = err instanceof Error ? err.message : 'Se interrumpió el escaneo del video.';
      setAnalysisStatus({ type: 'error', text: msg });
      onError(msg);
    } finally {
      scanAbortRef.current = null;
      setScanState(null);
    }
  };

  const handleAnalyzeClipWindow = async () => {
    const video = recordedVideoRef.current;
    if (!video || !videoUrl || scanState) return;

    setAnalysisStatus(null);
    await safePause(video);
    setIsPlaying(false);

    const ready = await ensureVideoFrameReady(video);
    if (!ready) {
      onError('El video aún no está listo para extraer el tramo continuo.');
      return;
    }

    const effectiveDuration =
      Number.isFinite(duration) && duration > 0
        ? duration
        : Number.isFinite(video.duration) && video.duration > 0
          ? video.duration
          : 15;

    const clipStart = Math.max(0, currentTime - Math.min(4, clipWindowSec * 0.15));
    const clipEnd = Math.min(effectiveDuration - 0.1, clipStart + clipWindowSec);
    const frameCount = 12;
    const rangeLabel = `${formatSeconds(clipStart)}–${formatSeconds(clipEnd)}`;

    const abortCtrl = new AbortController();
    scanAbortRef.current = abortCtrl;
    setScanState({
      mode: 'clip',
      stage: 'extracting',
      current: 0,
      total: frameCount,
      rangeLabel,
    });

    let clipTicker = 0;

    try {
      const frames: Array<{ timestampSec: number; imageBase64: string; mimeType: string }> = [];
      for (let i = 0; i < frameCount; i++) {
        if (abortCtrl.signal.aborted) return;
        const ts = clipStart + (i / (frameCount - 1)) * Math.max(0.5, clipEnd - clipStart);
        await seekWithTimeout(video, ts, 4000, abortCtrl.signal);
        if (abortCtrl.signal.aborted) return;
        setCurrentTime(ts);
        const frame = captureVideoFrame(video, 512, 0.68);
        if (frame) {
          frames.push({ timestampSec: ts, imageBase64: frame, mimeType: 'image/jpeg' });
        }
        setScanState({
          mode: 'clip',
          stage: 'extracting',
          current: i + 1,
          total: frameCount,
          rangeLabel,
        });
      }

      if (frames.length < 2) {
        throw new Error('No se pudieron extraer suficientes cuadros continuos del tramo.');
      }

      setScanState({
        mode: 'clip',
        stage: 'clip',
        current: 1,
        total: 1,
        clipProgress: 48,
        rangeLabel,
      });

      clipTicker = window.setInterval(() => {
        setScanState((prev) =>
          prev && prev.stage === 'clip'
            ? { ...prev, clipProgress: Math.min(94, (prev.clipProgress ?? 48) + 4) }
            : prev,
        );
      }, 450);

      const res = await fetch('/api/analyze/clip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abortCtrl.signal,
        body: JSON.stringify({
          sport,
          cameraAngle,
          startSec: clipStart,
          endSec: clipEnd,
          courtCalibration: courtCalibration || undefined,
          frames,
        }),
      });
      const data = (await res.json()) as ClipAnalysisResponse & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Error analizando el tramo continuo con IA.');
      }

      if (
        data.courtCalibration &&
        courtCalibration?.mode !== 'manual' &&
        onCalibrationChange
      ) {
        onCalibrationChange(data.courtCalibration);
      }

      setScanState({
        mode: 'clip',
        stage: 'clip',
        current: 1,
        total: 1,
        clipProgress: 100,
        rangeLabel,
      });

      if (onClipAnalyzed) {
        onClipAnalyzed(data, effectiveDuration);
      } else {
        for (const ev of data.events) {
          onFrameAnalyzed(ev.timestampSec, ev, effectiveDuration, {
            motionScore: 68,
            sourceKind: 'clip',
          });
        }
      }

      setAnalysisStatus({
        type: 'success',
        text: `Tramo ${rangeLabel} analizado: ${data.events?.length ?? 0} momentos encadenados en el Tablero 2D.`,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      const msg = err instanceof Error ? err.message : 'No se pudo analizar el tramo continuo.';
      setAnalysisStatus({ type: 'error', text: msg });
      onError(msg);
    } finally {
      if (clipTicker) window.clearInterval(clipTicker);
      scanAbortRef.current = null;
      setScanState(null);
    }
  };

  const stepFrame = async (delta: number) => {
    const video = recordedVideoRef.current;
    if (!video || !videoUrl || video.readyState < 1) return;
    await safePause(video);
    setIsPlaying(false);
    const maxDur = Number.isFinite(duration) && duration > 0 ? duration : 60;
    const nextTime = Math.max(0, Math.min(maxDur, video.currentTime + delta));
    video.currentTime = nextTime;
    setCurrentTime(nextTime);
    onTimeSync?.(nextTime);
  };

  const togglePlay = async () => {
    const video = recordedVideoRef.current;
    if (!video || !videoUrl) return;
    if (video.paused) {
      try {
        const started = await safePlay(video);
        if (started) setIsPlaying(true);
      } catch (err) {
        setIsPlaying(false);
        onError(
          err instanceof Error
            ? `No se pudo reproducir este video (${err.message}).`
            : 'No se pudo reproducir el video.',
        );
      }
    } else {
      await safePause(video);
      setIsPlaying(false);
    }
  };

  const hasMedia = (source === 'live' && cameraActive) || (source === 'recorded' && Boolean(videoUrl));
  const isLongVideo = duration >= 240;

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-3.5 sm:p-5 flex flex-col gap-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-slate-900">
            {source === 'live' ? 'Cámara en Vivo' : 'Reproductor de Video Grabado'}
          </h2>
          <p className="text-xs text-slate-500 mt-0.5 tabular-nums truncate">
            {source === 'live'
              ? cameraActive
                ? `Transmitiendo (${facingMode === 'environment' ? 'cámara trasera' : 'cámara frontal'}) · ${formatSeconds(liveSeconds)}`
                : 'Cámara en espera · Listo para captura en cancha'
              : videoName
                ? `${videoName}${videoSizeMb ? ` (${videoSizeMb} MB)` : ''}${containerInfo?.videoCodec ? ` · ${containerInfo.videoCodec}` : ''} · ${formatSeconds(currentTime)} / ${formatSeconds(duration)}`
                : 'Carga rápida · Compatible con MP4, MOV y WebM (+15 min)'}
          </p>
        </div>

        {source === 'live' && cameraActive && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const next = facingMode === 'environment' ? 'user' : 'environment';
                setFacingMode(next);
                void startCamera(next);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
            >
              <FlipHorizontal className="w-3.5 h-3.5" />
              <span>Cambiar cámara</span>
            </button>
            <button
              type="button"
              onClick={stopCamera}
              className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 rounded-lg transition-colors whitespace-nowrap"
            >
              <Square className="w-3.5 h-3.5" />
              <span>Detener</span>
            </button>
          </div>
        )}
      </div>

      {/* Main Video Viewport + Canvas Overlay + Drag & Drop */}
      <div
        ref={viewportRef}
        onDragOver={(e) => {
          if (source === 'recorded') {
            e.preventDefault();
            setIsDraggingFile(true);
          }
        }}
        onDragLeave={() => setIsDraggingFile(false)}
        onDrop={handleDropFile}
        className={`relative w-full aspect-video bg-slate-900 rounded-xl overflow-hidden border transition-colors ${
          isDraggingFile ? 'border-blue-600 ring-2 ring-blue-600/30' : 'border-slate-200'
        }`}
      >
        {/* Dedicated Live Camera Video Element */}
        <video
          ref={liveVideoRef}
          playsInline
          muted
          className={`w-full h-full object-contain ${source === 'live' && cameraActive ? 'block' : 'hidden'}`}
        />

        {/* Dedicated Recorded Video Element */}
        {videoUrl && (
          <video
            key={videoUrl}
            ref={recordedVideoRef}
            src={videoUrl}
            playsInline
            muted={isMuted}
            preload="auto"
            onLoadedMetadata={handleRecordedLoadedMetadata}
            onLoadedData={() => {
              if (recordedVideoRef.current) {
                markVideoSignalReady(recordedVideoRef.current);
              }
            }}
            onCanPlay={() => {
              if (recordedVideoRef.current) {
                markVideoSignalReady(recordedVideoRef.current);
              }
            }}
            onProgress={() => {
              if (recordedVideoRef.current) {
                updateBufferedState(recordedVideoRef.current);
              }
            }}
            onDurationChange={() => {
              const v = recordedVideoRef.current;
              if (v && Number.isFinite(v.duration) && v.duration > 0) {
                setDuration(v.duration);
                updateBufferedState(v);
              }
            }}
            onTimeUpdate={() => {
              const v = recordedVideoRef.current;
              if (v && source === 'recorded') {
                setCurrentTime(v.currentTime);
                onTimeSync?.(v.currentTime);
                if (v.readyState >= 2 && videoReadyState < 2) {
                  markVideoSignalReady(v);
                }
              }
            }}
            onPlay={() => setIsPlaying(true)}
            onPlaying={() => {
              setIsPlaying(true);
              if (recordedVideoRef.current) {
                markVideoSignalReady(recordedVideoRef.current);
              }
            }}
            onPause={() => setIsPlaying(false)}
            onEnded={() => setIsPlaying(false)}
            onError={(e) => {
              setIsLoadingVideo(false);
              setIsPlaying(false);
              const mediaErr = e.currentTarget.error;
              const code = mediaErr?.code;
              const codecTag = containerInfo?.videoCodec
                ? ` (${containerInfo.videoCodec})`
                : '';
              if (code === 4) {
                const msg = containerInfo?.isHevc
                  ? `Tu archivo "${videoName || 'MP4'}" está grabado en H.265 / HEVC y este navegador no lo reproduce directamente. Conviértelo abajo a H.264 compatible.`
                  : `Este navegador no soporta el formato${codecTag} de "${videoName || 'este MP4'}". Puedes convertirlo abajo a MP4 H.264 compatible.`;
                setCodecErrorMsg(msg);
                onError(msg);
              } else if (code === 3) {
                const msg = `Error al decodificar${codecTag} en "${videoName || 'el MP4'}". Puedes convertirlo abajo a H.264 limpio o probar otro archivo.`;
                setCodecErrorMsg(msg);
                onError(msg);
              } else {
                const msg = 'No se pudo cargar el archivo de video seleccionado.';
                setCodecErrorMsg(msg);
                onError(msg);
              }
            }}
            className={`w-full h-full object-contain ${source === 'recorded' ? 'block' : 'hidden'}`}
          />
        )}

        <canvas
          ref={overlayCanvasRef}
          className="absolute inset-0 w-full h-full pointer-events-none"
        />

        {/* Interactive Perspective & Net Calibration Drag Overlay */}
        {hasMedia && isCalibrating && (
          <div
            className="absolute inset-0 z-20 touch-none select-none"
            onPointerMove={(e) => {
              if (!draggingHandle || !viewportRef.current || !onCalibrationChange) return;
              const rect = viewportRef.current.getBoundingClientRect();
              if (rect.width <= 0 || rect.height <= 0) return;
              const nx = clampPct(((e.clientX - rect.left) / rect.width) * 100);
              const ny = clampPct(((e.clientY - rect.top) / rect.height) * 100);
              onCalibrationChange({
                ...effectiveCalibration,
                mode: 'manual',
                confidence: 100,
                [draggingHandle]: { x: nx, y: ny },
              });
            }}
            onPointerUp={() => setDraggingHandle(null)}
            onPointerCancel={() => setDraggingHandle(null)}
          >
            {CALIBRATION_HANDLES.map((h) => {
              const pt = effectiveCalibration[h.key];
              const isDraggingThis = draggingHandle === h.key;
              return (
                <button
                  key={h.key}
                  type="button"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    e.currentTarget.setPointerCapture(e.pointerId);
                    setDraggingHandle(h.key);
                  }}
                  style={{ left: `${pt.x}%`, top: `${pt.y}%` }}
                  aria-label={`Mover punto ${h.label}`}
                  className={`absolute -translate-x-1/2 -translate-y-1/2 w-11 h-11 rounded-full flex items-center justify-center cursor-grab active:cursor-grabbing transition-transform ${
                    isDraggingThis ? 'scale-110' : ''
                  }`}
                >
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono font-bold shadow border ${
                      h.isNet
                        ? 'bg-amber-400 text-slate-950 border-white'
                        : 'bg-sky-500 text-white border-white'
                    }`}
                  >
                    {h.label}
                  </span>
                </button>
              );
            })}

            <div className="absolute top-3 right-3 flex items-center gap-1.5 bg-slate-900/90 backdrop-blur-sm text-white px-2.5 py-1.5 rounded-lg border border-white/15">
              <button
                type="button"
                onClick={() => {
                  onCalibrationChange?.(getDefaultCalibrationForAngle(cameraAngle));
                }}
                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium bg-slate-800 hover:bg-slate-700 rounded text-slate-200 whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Auto-ajustar</span>
              </button>
              <button
                type="button"
                onClick={() => setIsCalibrating(false)}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-emerald-600 hover:bg-emerald-700 rounded text-white whitespace-nowrap"
              >
                <Check className="w-3 h-3" />
                <span>Listo</span>
              </button>
            </div>
          </div>
        )}

        {/* Codec Error & 1-Tap H.264 Server Conversion Overlay */}
        {source === 'recorded' && videoUrl && codecErrorMsg && (
          <div className="absolute inset-0 bg-slate-900/95 text-white p-4 sm:p-6 flex flex-col items-center justify-center text-center gap-3 overflow-y-auto">
            <div className="max-w-md space-y-1.5">
              <p className="text-sm font-semibold text-white">
                {containerInfo?.isHevc
                  ? 'Video en formato H.265 / HEVC no compatible con Chrome'
                  : 'Códec de video no soportado por el navegador'}
              </p>
              <p className="text-xs text-slate-300 leading-relaxed">
                {containerInfo?.summary ? `${containerInfo.summary}. ` : ''}
                {codecErrorMsg}
              </p>
            </div>

            {transcodeState ? (
              <div className="w-full max-w-xs space-y-2">
                <div className="w-full h-2 bg-slate-700 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-blue-500 transition-all duration-300"
                    style={{ width: `${transcodeState.progress}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-xs text-slate-300 tabular-nums">
                  <span>
                    {transcodeState.phase === 'uploading'
                      ? 'Subiendo video para convertir...'
                      : transcodeState.phase === 'converting'
                        ? 'Convirtiendo a MP4 H.264...'
                        : 'Cargando video convertido...'}
                  </span>
                  <span className="font-mono font-semibold text-white">
                    {transcodeState.progress}%
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCancelTranscode()}
                  className="px-3 py-1.5 text-xs font-medium text-red-300 hover:text-white bg-red-950/60 border border-red-700/50 rounded-lg"
                >
                  Cancelar conversión
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void handleConvertToH264()}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 min-h-[44px] text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-xl transition-colors whitespace-nowrap"
                >
                  <Sparkles className="w-4 h-4" />
                  <span>Convertir a MP4 H.264 compatible</span>
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 min-h-[44px] text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-xl transition-colors whitespace-nowrap"
                >
                  <Upload className="w-4 h-4" />
                  <span>Otro video</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* Waiting for Android/Browser frame decode hint (hidden when codec error is shown) */}
        {source === 'recorded' &&
          videoUrl &&
          !codecErrorMsg &&
          (isLoadingVideo || videoReadyState < 2) &&
          !isPlaying && (
          <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between gap-2 bg-slate-900/80 backdrop-blur-sm text-white px-3 py-2 rounded-lg text-xs border border-white/15">
            <span>
              {videoReadyState === 0
                ? `Leyendo archivo (${videoSizeMb} MB)...`
                : 'Video indexado · Toca Play si la vista previa aún no aparece'}
            </span>
            <button
              type="button"
              onClick={() => void togglePlay()}
              className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 rounded text-white font-medium shrink-0"
            >
              Play
            </button>
          </div>
        )}

        {/* Active Tactical Phase Overlay Badge */}
        {hasMedia && activeEvent && (
          <div className="absolute top-3 left-3 max-w-[85%] bg-slate-900/80 backdrop-blur-sm text-white px-3 py-2 rounded-lg border border-white/15">
            <div className="flex items-center gap-2 text-xs font-medium">
              <span
                className={`w-2 h-2 rounded-full ${
                  activeEvent.tacticalPhase === 'attack'
                    ? 'bg-emerald-400'
                    : activeEvent.tacticalPhase === 'defense'
                      ? 'bg-sky-400'
                      : 'bg-amber-400'
                }`}
              />
              <span>{PHASE_LABELS[activeEvent.tacticalPhase]}</span>
              <span className="text-slate-300 tabular-nums">
                · {activeEvent.phaseConfidence}%
              </span>
            </div>
            <p className="text-xs text-slate-200 mt-0.5 line-clamp-2">
              {activeEvent.tacticalNote}
            </p>
          </div>
        )}

        {/* Empty / Zero State inside Video Viewport */}
        {!hasMedia && (
          <div className="absolute inset-0 bg-slate-50 flex flex-col items-center justify-center p-6 text-center gap-4">
            {source === 'live' ? (
              <>
                <div className="w-12 h-12 rounded-xl bg-blue-50 border border-blue-100 flex items-center justify-center text-blue-700">
                  <Camera className="w-6 h-6" />
                </div>
                <div className="max-w-sm space-y-1">
                  <p className="text-sm font-semibold text-slate-900">
                    Análisis en vivo con cámara
                  </p>
                  <p className="text-xs text-slate-500">
                    Apunta a la cancha de {sport === 'volleyball' ? 'voleibol' : 'fútbol'} para detectar dorsales, zonas de calor y transiciones ataque/defensa.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void startCamera(facingMode)}
                  className="inline-flex items-center gap-2 px-5 py-2.5 min-h-[44px] text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-xl transition-colors"
                >
                  <Camera className="w-4 h-4" />
                  <span>Activar cámara</span>
                </button>
              </>
            ) : (
              <>
                <div className="w-12 h-12 rounded-xl bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-700">
                  <Video className="w-6 h-6" />
                </div>
                <div className="max-w-sm space-y-1">
                  <p className="text-sm font-semibold text-slate-900">
                    Carga o arrastra un video (incluso +15 min)
                  </p>
                  <p className="text-xs text-slate-500">
                    Apertura directa en el dispositivo sin subir archivos pesados; escaneo paralelo rápido por fotogramas clave.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-2 px-4 py-2.5 min-h-[44px] text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-xl transition-colors"
                  >
                    <Upload className="w-4 h-4" />
                    <span>Seleccionar video</span>
                  </button>
                  <button
                    type="button"
                    disabled={generatingClip}
                    onClick={() => void handleGeneratePractice()}
                    className="inline-flex items-center gap-2 px-4 py-2.5 min-h-[44px] text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-xl transition-colors disabled:opacity-60"
                  >
                    <Sparkles className="w-4 h-4" />
                    <span>{generatingClip ? 'Generando clip...' : 'Generar clip de práctica'}</span>
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="video/*,.mp4,.m4v,.mov,.webm,.mkv"
        onClick={(e) => {
          e.currentTarget.value = '';
        }}
        onChange={handleFileChange}
        className="hidden"
      />

      {/* Recorded Video Scrubber & Transport Controls */}
      {source === 'recorded' && videoUrl && (
        <div className="flex flex-col gap-3 pt-1">
          <div className="flex items-center gap-3">
            <span className="text-xs font-mono text-slate-600 tabular-nums w-14">
              {formatSeconds(currentTime)}
            </span>
            <input
              type="range"
              min={0}
              max={Number.isFinite(duration) && duration > 0 ? duration : 1}
              step={0.1}
              value={Math.min(currentTime, Number.isFinite(duration) && duration > 0 ? duration : 1)}
              onChange={(e) => {
                const next = Number(e.target.value);
                if (recordedVideoRef.current && recordedVideoRef.current.readyState >= 1) {
                  recordedVideoRef.current.currentTime = next;
                }
                setCurrentTime(next);
                onTimeSync?.(next);
              }}
              className="flex-1 accent-blue-700 h-2 cursor-pointer"
              aria-label="Línea de tiempo del video"
            />
            <span className="text-xs font-mono text-slate-500 tabular-nums w-14 text-right">
              {formatSeconds(duration)}
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void togglePlay()}
                className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] px-3 bg-slate-900 text-white hover:bg-slate-800 rounded-lg transition-colors"
                aria-label={isPlaying ? 'Pausar' : 'Reproducir'}
              >
                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              </button>
              <button
                type="button"
                onClick={() => setIsMuted((m) => !m)}
                className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 rounded-lg transition-colors"
                title={isMuted ? 'Activar audio' : 'Silenciar'}
                aria-label={isMuted ? 'Activar audio' : 'Silenciar'}
              >
                {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
              <button
                type="button"
                onClick={() => void stepFrame(-1 / 30)}
                className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 rounded-lg transition-colors"
                title="Cuadro anterior"
                aria-label="Cuadro anterior"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => void stepFrame(1 / 30)}
                className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 rounded-lg transition-colors"
                title="Cuadro siguiente"
                aria-label="Cuadro siguiente"
              >
                <ChevronRight className="w-4 h-4" />
              </button>

              <select
                value={playbackRate}
                onChange={(e) => {
                  const rate = Number(e.target.value);
                  setPlaybackRate(rate);
                  if (recordedVideoRef.current) recordedVideoRef.current.playbackRate = rate;
                }}
                className="min-h-[44px] px-2 text-xs font-mono bg-white border border-slate-200 rounded-lg text-slate-700"
                aria-label="Velocidad de reproducción"
              >
                <option value={0.25}>0.25x</option>
                <option value={0.5}>0.5x</option>
                <option value={1}>1.0x</option>
                <option value={1.5}>1.5x</option>
                <option value={2}>2.0x</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={Boolean(codecErrorMsg) || Boolean(transcodeState)}
                onClick={() => {
                  setAutoAnalyzePlayback((v) => !v);
                  playbackTrackerRef.current.reset();
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-2 min-h-[44px] text-xs font-medium rounded-lg border transition-colors whitespace-nowrap disabled:opacity-50 ${
                  autoAnalyzePlayback
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Activity className="w-3.5 h-3.5" />
                <span>
                  {autoAnalyzePlayback
                    ? `Auto-análisis al play (${playbackAnalysisCount})`
                    : 'Auto-análisis al play'}
                </span>
              </button>

              {onMarkPeriod && (
                <button
                  type="button"
                  onClick={() => onMarkPeriod(currentTime)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[44px] text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
                >
                  <Flag className="w-3.5 h-3.5" />
                  <span>
                    Marcar {sport === 'volleyball' ? 'Set' : 'Tiempo'}
                    {currentPeriodLabel ? ` (${currentPeriodLabel})` : ''}
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[44px] text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Otro video</span>
              </button>
            </div>
          </div>

          {/* Deep Analysis Mode Controls: Smart Sampling, Continuous Clip AI & Single Frame */}
          <div className="flex flex-col gap-2.5 pt-2.5 border-t border-slate-100 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-slate-500">Muestreo:</span>
                {[24, 48, 96].map((count) => (
                  <button
                    key={count}
                    type="button"
                    disabled={Boolean(scanState)}
                    onClick={() => setScanDensity(count)}
                    className={`px-2.5 py-1 min-h-[34px] font-mono rounded-md border transition-colors tabular-nums ${
                      scanDensity === count
                        ? 'bg-slate-900 border-slate-900 text-white'
                        : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {count}
                  </button>
                ))}

                <button
                  type="button"
                  disabled={Boolean(scanState)}
                  onClick={() => setSmartActivityScan((v) => !v)}
                  className={`px-2.5 py-1 min-h-[34px] rounded-md border font-medium transition-colors whitespace-nowrap ${
                    smartActivityScan
                      ? 'bg-blue-50 border-blue-200 text-blue-800'
                      : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {smartActivityScan ? 'Priorizar jugadas activas' : 'Muestreo uniforme'}
                </button>
              </div>

              {isLongVideo && (
                <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    disabled={Boolean(scanState)}
                    onClick={() => setScanRange('full')}
                    className={`px-2.5 py-1 min-h-[30px] rounded-md font-medium transition-colors ${
                      scanRange === 'full'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Partido completo
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(scanState)}
                    onClick={() => setScanRange('window')}
                    className={`px-2.5 py-1 min-h-[30px] rounded-md font-medium transition-colors ${
                      scanRange === 'window'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Tramo ±90s actual
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={analyzingFrame || Boolean(scanState) || Boolean(codecErrorMsg) || Boolean(transcodeState)}
                  onClick={() => void analyzeSingleFrame()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[42px] text-xs font-medium text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap disabled:opacity-50"
                >
                  <ScanLine className="w-3.5 h-3.5" />
                  <span>{analyzingFrame ? 'Analizando...' : 'Cuadro actual'}</span>
                </button>

                <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white overflow-hidden">
                  <select
                    value={clipWindowSec}
                    disabled={Boolean(scanState)}
                    onChange={(e) => setClipWindowSec(Number(e.target.value))}
                    aria-label="Duración del tramo continuo"
                    className="px-2 py-2 min-h-[40px] text-xs font-mono bg-slate-50 border-r border-slate-200 text-slate-700"
                  >
                    <option value={15}>15s</option>
                    <option value={30}>30s</option>
                    <option value={45}>45s</option>
                  </select>
                  <button
                    type="button"
                    disabled={analyzingFrame || Boolean(scanState) || Boolean(codecErrorMsg) || Boolean(transcodeState)}
                    onClick={() => void handleAnalyzeClipWindow()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] text-xs font-medium text-slate-900 hover:bg-slate-50 transition-colors whitespace-nowrap disabled:opacity-50"
                  >
                    <Film className="w-3.5 h-3.5 text-blue-700" />
                    <span>Analizar tramo con IA</span>
                  </button>
                </div>
              </div>

              {scanState ? (
                <button
                  type="button"
                  onClick={handleCancelScan}
                  className="inline-flex items-center gap-1.5 px-4 py-2 min-h-[42px] text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors whitespace-nowrap tabular-nums"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>
                    {scanState.stage === 'prescan'
                      ? `Detectando acción ${scanState.current}/${scanState.total} · Cancelar`
                      : scanState.stage === 'extracting'
                        ? `Extrayendo ${scanState.current}/${scanState.total} · Cancelar`
                        : scanState.stage === 'clip'
                          ? 'IA analizando secuencia · Cancelar'
                          : `Analizando ${scanState.current}/${scanState.total} · Cancelar`}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={analyzingFrame || Boolean(codecErrorMsg) || Boolean(transcodeState)}
                  onClick={() => void handleScanFullVideo()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 min-h-[42px] text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap disabled:opacity-50"
                >
                  <ScanLine className="w-3.5 h-3.5" />
                  <span>
                    {smartActivityScan ? `Escaneo inteligente (${scanDensity})` : `Escanear (${scanDensity})`}
                  </span>
                </button>
              )}
            </div>

            {highlights.length > 0 && (
              <div className="flex items-center gap-1.5 overflow-x-auto pt-1">
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 shrink-0">
                  <Flame className="w-3.5 h-3.5" />
                  <span>Claves:</span>
                </span>
                {highlights.slice(0, 8).map((hl) => (
                  <button
                    key={hl.eventId}
                    type="button"
                    onClick={() => {
                      if (recordedVideoRef.current && recordedVideoRef.current.readyState >= 1) {
                        recordedVideoRef.current.currentTime = hl.timestampSec;
                      }
                      setCurrentTime(hl.timestampSec);
                      onSelectHighlight?.(hl.eventId, hl.timestampSec);
                    }}
                    className="px-2.5 py-1 min-h-[30px] rounded-md bg-amber-50 hover:bg-amber-100 border border-amber-200 text-[11px] font-mono text-slate-800 whitespace-nowrap shrink-0 tabular-nums"
                  >
                    {formatSeconds(hl.timestampSec)} · {hl.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Live Camera Capture & Recording Actions */}
      {source === 'live' && cameraActive && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleToggleRecordLive}
              className={`inline-flex items-center gap-2 px-4 py-2 min-h-[44px] text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                isRecording
                  ? 'bg-red-600 text-white hover:bg-red-700'
                  : 'bg-slate-100 text-slate-800 hover:bg-slate-200'
              }`}
            >
              <CircleDot className="w-4 h-4" />
              <span>{isRecording ? 'Detener y revisar clip' : 'Grabar clip'}</span>
            </button>

            <button
              type="button"
              onClick={() => setAutoAnalyzeLive((v) => !v)}
              className={`inline-flex items-center gap-2 px-4 py-2 min-h-[44px] text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
                autoAnalyzeLive
                  ? 'bg-blue-50 border-blue-200 text-blue-800'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <ScanLine className="w-4 h-4" />
              <span>{autoAnalyzeLive ? 'Auto-análisis activo' : 'Activar auto-análisis'}</span>
            </button>
          </div>

          <button
            type="button"
            disabled={analyzingFrame}
            onClick={() => void analyzeSingleFrame()}
            className="inline-flex items-center gap-2 px-4 py-2 min-h-[44px] text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap disabled:opacity-50"
          >
            <ScanLine className="w-4 h-4" />
            <span>{analyzingFrame ? 'Analizando jugada...' : 'Analizar jugada ahora'}</span>
          </button>
        </div>
      )}

      {/* Dedicated Load & Analysis Progress Monitor */}
      {(() => {
        const loadBar = transcodeState
          ? {
              title: 'Carga y conversión a MP4 H.264',
              stage:
                transcodeState.phase === 'uploading'
                  ? 'Etapa 1/3 · Subiendo archivo para convertir'
                  : transcodeState.phase === 'converting'
                    ? 'Etapa 2/3 · Transcodificando a MP4 H.264 compatible'
                    : 'Etapa 3/3 · Descargando video convertido',
              percent: transcodeState.progress,
              done: false,
              onCancel: () => void handleCancelTranscode(),
            }
          : generatingClip
            ? {
                title: 'Carga de clip de práctica',
                stage: 'Generando escena deportiva de prueba en MP4/WebM...',
                percent: practiceClipPct,
                done: false,
              }
            : source === 'recorded' &&
                videoUrl &&
                !codecErrorMsg &&
                (isLoadingVideo || videoReadyState < 2 || showReadyBanner)
              ? {
                  title: `Carga de video${videoName ? ` · ${videoName}` : ''}`,
                  stage:
                    videoReadyState >= 2
                      ? `Señal lista para analizar (${bufferedPct > 0 ? `búfer ${bufferedPct}%` : `${videoSizeMb} MB`})`
                      : videoReadyState === 1
                        ? `Metadatos listos · Decodificando fotograma inicial${bufferedPct > 0 ? ` (búfer ${bufferedPct}%)` : ''}`
                        : loadPhaseText || `Leyendo archivo (${videoSizeMb} MB)...`,
                  percent:
                    videoReadyState >= 2
                      ? 100
                      : videoReadyState === 1
                        ? Math.max(65, Math.min(92, bufferedPct || 70))
                        : Math.max(15, loadPercent || 25),
                  done: videoReadyState >= 2,
                  onDismiss: videoReadyState >= 2 ? () => setShowReadyBanner(false) : undefined,
                }
              : null;

        let analysisBar: {
          title: string;
          stage: string;
          percent: number;
          badgeText?: string;
          tone: 'blue' | 'emerald';
          onCancel?: () => void;
        } | null = null;

        if (scanState) {
          if (scanState.mode === 'clip') {
            const pct =
              scanState.stage === 'extracting'
                ? Math.round((scanState.current / Math.max(1, scanState.total)) * 45)
                : scanState.clipProgress ?? 60;
            analysisBar = {
              title: `Análisis continuo de tramo (${clipWindowSec}s${scanState.rangeLabel ? ` · ${scanState.rangeLabel}` : ''})`,
              stage:
                scanState.stage === 'extracting'
                  ? `Etapa 1/2 · Extrayendo secuencia continua (${scanState.current}/${scanState.total} cuadros)`
                  : 'Etapa 2/2 · IA encadenando trayectorias del balón y dorsales...',
              percent: pct,
              tone: 'blue',
              onCancel: handleCancelScan,
            };
          } else if (scanState.mode === 'smart_scan') {
            const pct =
              scanState.stage === 'prescan'
                ? Math.round((scanState.current / Math.max(1, scanState.total)) * 25)
                : scanState.stage === 'extracting'
                  ? 25 + Math.round((scanState.current / Math.max(1, scanState.total)) * 25)
                  : 50 + Math.round((scanState.current / Math.max(1, scanState.total)) * 50);
            analysisBar = {
              title: `Escaneo inteligente de jugadas activas (${scanDensity} cuadros)`,
              stage:
                scanState.stage === 'prescan'
                  ? `Etapa 1/3 · Detectando acción por flujo óptico (${scanState.current}/${scanState.total})`
                  : scanState.stage === 'extracting'
                    ? `Etapa 2/3 · Extrayendo cuadros seleccionados (${scanState.current}/${scanState.total})`
                    : `Etapa 3/3 · Analizando jugadas, dorsales y calor (${scanState.current}/${scanState.total})`,
              percent: pct,
              tone: 'blue',
              onCancel: handleCancelScan,
            };
          } else {
            const pct =
              scanState.stage === 'extracting'
                ? Math.round((scanState.current / Math.max(1, scanState.total)) * 35)
                : 35 + Math.round((scanState.current / Math.max(1, scanState.total)) * 65);
            analysisBar = {
              title: `Escaneo uniforme (${scanDensity} cuadros)`,
              stage:
                scanState.stage === 'extracting'
                  ? `Etapa 1/2 · Extrayendo fotogramas (${scanState.current}/${scanState.total})`
                  : `Etapa 2/2 · Analizando jugadas con IA (${scanState.current}/${scanState.total})`,
              percent: pct,
              tone: 'blue',
              onCancel: handleCancelScan,
            };
          }
        } else if (singleFrameInfo) {
          analysisBar = {
            title: `Análisis de cuadro individual (${formatSeconds(singleFrameInfo.timestampSec)})`,
            stage:
              singleFrameInfo.stage === 'capturing'
                ? 'Etapa 1/2 · Capturando fotograma y movimiento local...'
                : 'Etapa 2/2 · Detectando dorsales, balón y fase táctica con IA...',
            percent: singleFrameInfo.progress,
            tone: 'blue',
          };
        } else if (autoAnalyzePlayback && source === 'recorded' && videoUrl) {
          const playbackPct =
            Number.isFinite(duration) && duration > 0
              ? Math.min(100, Math.round((currentTime / duration) * 100))
              : 0;
          analysisBar = {
            title: 'Auto-análisis continuo durante reproducción',
            stage: playbackStatus.busy
              ? `Analizando fotograma en ${formatSeconds(playbackStatus.lastTs ?? currentTime)} con IA · ${playbackAnalysisCount} completados`
              : isPlaying
                ? `Monitoreando movimiento (${playbackStatus.motionPct}% actividad) · ${playbackAnalysisCount} cuadros analizados`
                : `En pausa (${playbackAnalysisCount} cuadros analizados) · Presiona Play para continuar`,
            percent: playbackPct,
            badgeText: `${formatSeconds(currentTime)} / ${formatSeconds(duration)}`,
            tone: 'emerald',
            onCancel: () => setAutoAnalyzePlayback(false),
          };
        } else if (autoAnalyzeLive && source === 'live' && cameraActive) {
          analysisBar = {
            title: 'Auto-análisis continuo de cámara en vivo',
            stage: analyzingFrame
              ? 'Analizando escena en vivo con IA...'
              : `Monitoreando cancha en vivo cada 3.2s · ${formatSeconds(liveSeconds)}`,
            percent: analyzingFrame ? 75 : 35,
            tone: 'emerald',
            onCancel: () => setAutoAnalyzeLive(false),
          };
        }

        if (!loadBar && !analysisBar) return null;

        return (
          <div className="space-y-2.5" aria-live="polite">
            {loadBar && (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-slate-900 truncate max-w-[75%]">
                    {loadBar.title}
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={`font-mono font-semibold tabular-nums ${
                        loadBar.done ? 'text-emerald-700' : 'text-blue-700'
                      }`}
                    >
                      {loadBar.percent}%
                    </span>
                    {loadBar.onCancel && (
                      <button
                        type="button"
                        onClick={loadBar.onCancel}
                        className="text-red-700 hover:underline font-medium"
                      >
                        Cancelar
                      </button>
                    )}
                    {loadBar.onDismiss && (
                      <button
                        type="button"
                        onClick={loadBar.onDismiss}
                        className="text-slate-500 hover:text-slate-800 underline"
                      >
                        Ocultar
                      </button>
                    )}
                  </div>
                </div>
                <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all duration-300 ${
                      loadBar.done ? 'bg-emerald-600' : 'bg-blue-700'
                    }`}
                    style={{ width: `${loadBar.percent}%` }}
                  />
                </div>
                <p className="text-[11px] text-slate-600">{loadBar.stage}</p>
              </div>
            )}

            {analysisBar && (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-slate-900">
                    {analysisBar.title}
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    {analysisBar.badgeText && (
                      <span className="font-mono text-[11px] text-slate-600 tabular-nums">
                        {analysisBar.badgeText}
                      </span>
                    )}
                    <span
                      className={`font-mono font-semibold tabular-nums ${
                        analysisBar.tone === 'emerald' ? 'text-emerald-700' : 'text-blue-700'
                      }`}
                    >
                      {analysisBar.percent}%
                    </span>
                    {analysisBar.onCancel && (
                      <button
                        type="button"
                        onClick={analysisBar.onCancel}
                        className="text-red-700 hover:underline font-medium"
                      >
                        Detener
                      </button>
                    )}
                  </div>
                </div>
                <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all duration-300 ${
                      analysisBar.tone === 'emerald' ? 'bg-emerald-600' : 'bg-blue-700'
                    }`}
                    style={{ width: `${analysisBar.percent}%` }}
                  />
                </div>
                <p className="text-[11px] text-slate-600">{analysisBar.stage}</p>
              </div>
            )}
          </div>
        );
      })()}

      {/* Inline Analysis Result / Error Feedback (visible right below video controls on mobile) */}
      {analysisStatus && (
        <div
          className={`px-3 py-2.5 rounded-xl border text-xs flex flex-wrap items-start justify-between gap-2 overflow-hidden ${
            analysisStatus.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-800'
              : 'bg-emerald-50 border-emerald-200 text-emerald-900'
          }`}
        >
          <span className="min-w-0 flex-1 break-words leading-relaxed">{analysisStatus.text}</span>
          <div className="flex items-center gap-2 shrink-0">
            {analysisStatus.type === 'success' && onOpenBoard && (
              <button
                type="button"
                onClick={onOpenBoard}
                className="lg:hidden px-2.5 py-1 bg-slate-900 text-white rounded-md font-medium whitespace-nowrap"
              >
                Ver Tablero 2D
              </button>
            )}
            <button
              type="button"
              onClick={() => setAnalysisStatus(null)}
              className="underline font-medium"
            >
              Cerrar
            </button>
          </div>
        </div>
      )}

      {/* Overlay Layer Controls + Perspective Calibration Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 mr-1">
            <Layers className="w-3.5 h-3.5" />
            <span>Capas:</span>
          </span>
          {(
            [
              ['zones', 'Zonas 9×2'],
              ['heatmap', 'Zonas de calor'],
              ['trajectories', 'Trayectorias'],
              ['players', 'Dorsales (#)'],
              ['opticalFlow', 'Flujo en vivo'],
            ] as Array<[keyof OverlayVisibility, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => onToggleOverlay(key)}
              className={`px-3 py-1.5 min-h-[36px] text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
                overlays[key]
                  ? 'bg-slate-900 border-slate-900 text-white'
                  : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {hasMedia && onCalibrationChange && (
          <button
            type="button"
            onClick={() => setIsCalibrating((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
              isCalibrating
                ? 'bg-amber-50 border-amber-400 text-amber-950'
                : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Crosshair className="w-3.5 h-3.5" />
            <span>
              {isCalibrating
                ? 'Editando red y esquinas'
                : courtCalibration?.mode === 'manual'
                  ? 'Red y cancha (manual)'
                  : 'Calibrar red/cancha'}
            </span>
          </button>
        )}
      </div>
    </div>
  );
};

async function seekWithTimeout(
  video: HTMLVideoElement,
  targetTime: number,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return;
  if (Math.abs(video.currentTime - targetTime) < 0.05 && video.readyState >= 2) {
    return;
  }

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      video.removeEventListener('seeked', finish);
      video.removeEventListener('canplay', finish);
      signal.removeEventListener('abort', finish);
      window.clearTimeout(timerId);
      resolve();
    };

    const timerId = window.setTimeout(finish, timeoutMs);
    video.addEventListener('seeked', finish);
    signal.addEventListener('abort', finish);
    video.currentTime = targetTime;
  });

  if (!signal.aborted) {
    await new Promise((r) => window.setTimeout(r, 45));
  }
}

function formatSeconds(sec: number): string {
  const safe = Number.isFinite(sec) ? Math.max(0, Math.floor(sec)) : 0;
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function drawVideoOverlays(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  state: {
    overlays: OverlayVisibility;
    motionCells: OpticalMotionCell[];
    heatPoints: HeatPoint[];
    trajectories: TrajectorySegment[];
    activeEvent: AnalysisEvent | null;
    selectedJersey: string | null;
    calibration: CourtCalibration;
    showZones: boolean;
  },
) {
  const {
    overlays,
    motionCells,
    heatPoints,
    trajectories,
    activeEvent,
    selectedJersey,
    calibration,
    showZones,
  } = state;

  if (showZones) {
    ctx.save();
    // Draw projected 18 virtual zones (9 Local + 9 Visita) inside calibrated perspective
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.38)';
    ctx.setLineDash([4, 4]);
    for (const zId of ALL_ZONE_IDS) {
      const b = getZoneBounds(zId);
      const p1 = projectCourtToVideo(calibration, b.x0, b.y0);
      const p2 = projectCourtToVideo(calibration, b.x1, b.y0);
      const p3 = projectCourtToVideo(calibration, b.x1, b.y1);
      const p4 = projectCourtToVideo(calibration, b.x0, b.y1);

      ctx.beginPath();
      ctx.moveTo((p1.x / 100) * w, (p1.y / 100) * h);
      ctx.lineTo((p2.x / 100) * w, (p2.y / 100) * h);
      ctx.lineTo((p3.x / 100) * w, (p3.y / 100) * h);
      ctx.lineTo((p4.x / 100) * w, (p4.y / 100) * h);
      ctx.closePath();
      ctx.stroke();

      const center = projectCourtToVideo(calibration, (b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2);
      const cx = (center.x / 100) * w;
      const cy = (center.y / 100) * h;
      ctx.font = '600 10px JetBrains Mono, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(15, 23, 42, 0.55)';
      ctx.fillText(zId, cx + 1, cy + 1);
      ctx.fillStyle = zId.startsWith('L') ? 'rgba(147, 197, 253, 0.9)' : 'rgba(252, 165, 165, 0.9)';
      ctx.fillText(zId, cx, cy);
    }

    // Outer calibrated court boundary
    const tl = calibration.topLeft;
    const tr = calibration.topRight;
    const br = calibration.bottomRight;
    const bl = calibration.bottomLeft;
    ctx.setLineDash([]);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo((tl.x / 100) * w, (tl.y / 100) * h);
    ctx.lineTo((tr.x / 100) * w, (tr.y / 100) * h);
    ctx.lineTo((br.x / 100) * w, (br.y / 100) * h);
    ctx.lineTo((bl.x / 100) * w, (bl.y / 100) * h);
    ctx.closePath();
    ctx.stroke();

    // Calibrated net / midline
    ctx.strokeStyle = '#FACC15';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo((calibration.netTop.x / 100) * w, (calibration.netTop.y / 100) * h);
    ctx.lineTo((calibration.netBottom.x / 100) * w, (calibration.netBottom.y / 100) * h);
    ctx.stroke();
    ctx.restore();
  }

  if (overlays.opticalFlow && motionCells.length > 0) {
    ctx.save();
    for (const cell of motionCells) {
      const cx = (cell.x / 100) * w;
      const cy = (cell.y / 100) * h;
      ctx.fillStyle = `rgba(245, 158, 11, ${cell.energy * 0.25})`;
      ctx.beginPath();
      ctx.arc(cx, cy, 18, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = `rgba(255, 255, 255, ${0.45 + cell.energy * 0.4})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + cell.dx * 6, cy + cell.dy * 6);
      ctx.stroke();
    }
    ctx.restore();
  }

  if (overlays.heatmap && heatPoints.length > 0) {
    ctx.save();
    const filteredHeat = selectedJersey
      ? heatPoints.filter((hp) => hp.jerseyNumber === selectedJersey)
      : heatPoints;
    for (const pt of filteredHeat.slice(-120)) {
      const px = (pt.videoX / 100) * w;
      const py = (pt.videoY / 100) * h;
      const radius = 34 + pt.intensity * 24;
      const grad = ctx.createRadialGradient(px, py, 2, px, py, radius);
      if (pt.phase === 'defense') {
        grad.addColorStop(0, `rgba(56, 189, 248, ${0.32 * pt.intensity})`);
        grad.addColorStop(1, 'rgba(56, 189, 248, 0)');
      } else {
        grad.addColorStop(0, `rgba(239, 68, 68, ${0.35 * pt.intensity})`);
        grad.addColorStop(1, 'rgba(245, 158, 11, 0)');
      }
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(px, py, radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  if (overlays.trajectories && trajectories.length > 0) {
    ctx.save();
    const filteredTraj = (
      selectedJersey
        ? trajectories.filter((t) => t.jerseyNumber === selectedJersey)
        : trajectories
    ).slice(-14);

    for (const tr of filteredTraj) {
      const x1 = (tr.fromX / 100) * w;
      const y1 = (tr.fromY / 100) * h;
      const x2 = (tr.toX / 100) * w;
      const y2 = (tr.toY / 100) * h;
      if (Math.hypot(x2 - x1, y2 - y1) < 6) continue;

      const color =
        tr.kind === 'ball' ? '#FBBF24' : tr.kind === 'defense_shift' ? '#38BDF8' : '#34D399';
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = tr.kind === 'ball' ? 3 : 2;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      const angle = Math.atan2(y2 - y1, x2 - x1);
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - 10 * Math.cos(angle - Math.PI / 6), y2 - 10 * Math.sin(angle - Math.PI / 6));
      ctx.lineTo(x2 - 10 * Math.cos(angle + Math.PI / 6), y2 - 10 * Math.sin(angle + Math.PI / 6));
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  if (overlays.players && activeEvent) {
    ctx.save();
    const playersToDraw = selectedJersey
      ? activeEvent.players.filter((p) => p.jerseyNumber === selectedJersey)
      : activeEvent.players;

    for (const p of playersToDraw) {
      const px = (p.videoX / 100) * w;
      const py = (p.videoY / 100) * h;

      const boxColor = p.team === 'home' ? '#2563EB' : '#DC2626';
      ctx.strokeStyle = boxColor;
      ctx.lineWidth = 2;
      if (p.occluded) {
        ctx.setLineDash([4, 3]);
        ctx.globalAlpha = 0.72;
      } else {
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      }
      ctx.strokeRect(px - 18, py - 24, 36, 48);
      ctx.setLineDash([]);

      ctx.fillStyle = boxColor;
      ctx.fillRect(px - 18, py - 42, 36, 18);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 11px JetBrains Mono, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`#${p.jerseyNumber}`, px, py - 33);
      ctx.globalAlpha = 1;
    }

    if (activeEvent.ball.detected) {
      const bx = (activeEvent.ball.videoX / 100) * w;
      const by = (activeEvent.ball.videoY / 100) * h;
      ctx.strokeStyle = '#FACC15';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(bx, by, 13, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }
}
