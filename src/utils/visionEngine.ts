import type { SportType } from '../types/sports';

export interface OpticalMotionCell {
  x: number; // 0..100
  y: number; // 0..100
  dx: number;
  dy: number;
  energy: number; // 0..1
}

export function getSupportedVideoMimeType(): string {
  if (typeof MediaRecorder === 'undefined') {
    return '';
  }
  const candidates = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
    'video/mp4;codecs=avc1',
    'video/mp4',
  ];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) {
        return mime;
      }
    } catch {
      // Ignore unsupported probe
    }
  }
  return '';
}

export function captureVideoFrame(
  video: HTMLVideoElement,
  maxWidth = 768,
  quality = 0.78,
): string | null {
  if (!video || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return null;
  }
  const scale = Math.min(1, maxWidth / video.videoWidth);
  const width = Math.max(1, Math.round(video.videoWidth * scale));
  const height = Math.max(1, Math.round(video.videoHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.drawImage(video, 0, 0, width, height);
  return canvas.toDataURL('image/jpeg', quality);
}

export class MotionFlowTracker {
  private prevLuma: Uint8Array | null = null;
  private readonly cols = 20;
  private readonly rows = 12;
  private readonly sampleCanvas: HTMLCanvasElement;
  private readonly sampleCtx: CanvasRenderingContext2D | null;

  constructor() {
    this.sampleCanvas = document.createElement('canvas');
    this.sampleCanvas.width = 160;
    this.sampleCanvas.height = 96;
    this.sampleCtx = this.sampleCanvas.getContext('2d', { willReadFrequently: true });
  }

  reset() {
    this.prevLuma = null;
  }

  sample(video: HTMLVideoElement): OpticalMotionCell[] {
    return this.sampleWithEnergy(video).cells;
  }

  sampleWithEnergy(video: HTMLVideoElement): { energy: number; cells: OpticalMotionCell[] } {
    if (!this.sampleCtx || video.readyState < 2 || video.videoWidth === 0) {
      return { energy: 0, cells: [] };
    }

    const w = this.sampleCanvas.width;
    const h = this.sampleCanvas.height;
    this.sampleCtx.drawImage(video, 0, 0, w, h);
    const data = this.sampleCtx.getImageData(0, 0, w, h).data;
    const currLuma = new Uint8Array(w * h);

    for (let i = 0, p = 0; i < currLuma.length; i++, p += 4) {
      currLuma[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
    }

    if (!this.prevLuma) {
      this.prevLuma = currLuma;
      return { energy: 0, cells: [] };
    }

    const cellW = Math.floor(w / this.cols);
    const cellH = Math.floor(h / this.rows);
    const cells: OpticalMotionCell[] = [];
    let totalEnergy = 0;

    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        let diffSum = 0;
        let gradX = 0;
        let gradY = 0;
        let count = 0;

        for (let py = r * cellH; py < (r + 1) * cellH; py += 2) {
          for (let px = c * cellW; px < (c + 1) * cellW; px += 2) {
            const idx = py * w + px;
            const d = currLuma[idx] - this.prevLuma[idx];
            const absD = Math.abs(d);
            diffSum += absD;
            if (px + 1 < w) {
              gradX += d * (currLuma[idx + 1] - currLuma[idx]);
            }
            if (py + 1 < h) {
              gradY += d * (currLuma[idx + w] - currLuma[idx]);
            }
            count++;
          }
        }

        const avgDiff = count > 0 ? diffSum / count : 0;
        const energy = Math.min(1, avgDiff / 42);
        totalEnergy += energy;
        if (energy > 0.16) {
          const norm = Math.hypot(gradX, gradY) || 1;
          cells.push({
            x: ((c + 0.5) / this.cols) * 100,
            y: ((r + 0.5) / this.rows) * 100,
            dx: (-gradX / norm) * energy * 5,
            dy: (-gradY / norm) * energy * 5,
            energy,
          });
        }
      }
    }

    this.prevLuma = currLuma;
    const totalCells = this.cols * this.rows;
    const activeRatio = cells.length / totalCells;
    const meanEnergy = totalEnergy / totalCells;
    const score = Math.max(0, Math.min(100, Math.round((meanEnergy * 2.1 + activeRatio * 0.65) * 100)));
    return { energy: score, cells };
  }
}

export interface ActiveTimestampCandidate {
  timestampSec: number;
  motionScore: number;
}

async function seekVideoFast(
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
}

export async function preScanActiveTimestamps(
  video: HTMLVideoElement,
  startSec: number,
  endSec: number,
  targetSamples: number,
  signal: AbortSignal,
  onProgress?: (current: number, total: number) => void,
): Promise<ActiveTimestampCandidate[]> {
  const span = Math.max(0.5, endSec - startSec);
  const candidateCount = Math.max(targetSamples + 4, Math.min(140, Math.round(targetSamples * 2.2)));
  const tracker = new MotionFlowTracker();
  const candidates: ActiveTimestampCandidate[] = [];

  for (let i = 0; i < candidateCount; i++) {
    if (signal.aborted) return [];
    const ts =
      candidateCount === 1
        ? startSec
        : startSec + (i / (candidateCount - 1)) * span;
    await seekVideoFast(video, ts, 2200, signal);
    if (signal.aborted) return [];

    // Sample current frame and a tiny +0.25s offset if possible to measure real motion energy
    tracker.reset();
    tracker.sampleWithEnergy(video);
    const probeOffset = Math.min(endSec, ts + Math.min(0.35, span / (candidateCount * 2)));
    if (probeOffset - ts >= 0.08) {
      await seekVideoFast(video, probeOffset, 1500, signal);
      if (signal.aborted) return [];
    }
    const { energy } = tracker.sampleWithEnergy(video);
    candidates.push({ timestampSec: ts, motionScore: energy });
    onProgress?.(i + 1, candidateCount);
  }

  const minSpacing = Math.max(0.4, span / (targetSamples * 1.9));
  const ranked = [...candidates].sort((a, b) => b.motionScore - a.motionScore);
  const picked: ActiveTimestampCandidate[] = [];

  for (const cand of ranked) {
    if (picked.length >= targetSamples) break;
    const tooClose = picked.some((p) => Math.abs(p.timestampSec - cand.timestampSec) < minSpacing);
    if (!tooClose) {
      picked.push(cand);
    }
  }

  // Fill remaining slots if spacing excluded too many
  if (picked.length < targetSamples) {
    for (const cand of ranked) {
      if (picked.length >= targetSamples) break;
      if (!picked.some((p) => Math.abs(p.timestampSec - cand.timestampSec) < 0.05)) {
        picked.push(cand);
      }
    }
  }

  return picked.sort((a, b) => a.timestampSec - b.timestampSec);
}

export async function generatePracticeClip(
  sport: SportType,
  onProgress?: (pct: number) => void,
): Promise<File> {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('Tu navegador no soporta grabación sintética de video. Sube un archivo MP4 o WebM.');
  }

  const width = 960;
  const height = 540;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('No se pudo inicializar el lienzo de video.');
  }

  // Draw initial frame before captureStream so first frame is non-empty
  if (sport === 'volleyball') {
    drawVolleyballScene(ctx, width, height, 0);
  } else {
    drawFootballScene(ctx, width, height, 0);
  }

  const stream = canvas.captureStream(24);
  const preferredMime = getSupportedVideoMimeType();
  const options: MediaRecorderOptions = preferredMime
    ? { mimeType: preferredMime, videoBitsPerSecond: 2_500_000 }
    : { videoBitsPerSecond: 2_500_000 };

  const recorder = new MediaRecorder(stream, options);
  const actualMime = recorder.mimeType || preferredMime || 'video/webm';
  const ext = actualMime.includes('mp4') ? 'mp4' : 'webm';

  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  const durationMs = 5000;
  const startTime = performance.now();
  onProgress?.(2);

  return new Promise<File>((resolve, reject) => {
    recorder.onerror = () => reject(new Error('No se pudo generar el clip de práctica.'));
    recorder.onstop = () => {
      onProgress?.(100);
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(chunks, { type: actualMime });
      if (blob.size === 0) {
        reject(new Error('El navegador generó un clip vacío. Sube un video MP4 directamente.'));
        return;
      }
      const file = new File(
        [blob],
        sport === 'volleyball' ? `practica_voleibol.${ext}` : `practica_futbol.${ext}`,
        { type: actualMime },
      );
      resolve(file);
    };

    recorder.start(200);

    const drawFrame = (now: number) => {
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / durationMs);
      onProgress?.(Math.min(99, Math.max(2, Math.round(t * 100))));

      if (sport === 'volleyball') {
        drawVolleyballScene(ctx, width, height, t);
      } else {
        drawFootballScene(ctx, width, height, t);
      }

      if (elapsed < durationMs) {
        requestAnimationFrame(drawFrame);
      } else if (recorder.state !== 'inactive') {
        recorder.stop();
      }
    };

    requestAnimationFrame(drawFrame);
  });
}

function drawPlayer(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  jersey: string,
  color: string,
) {
  ctx.save();
  ctx.fillStyle = 'rgba(15,23,42,0.22)';
  ctx.beginPath();
  ctx.ellipse(x, y + 26, 16, 6, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x - 16, y - 16, 32, 34, 6);
  ctx.fill();
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = '#FDBA74';
  ctx.beginPath();
  ctx.arc(x, y - 24, 9, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 17px JetBrains Mono, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(jersey, x, y + 2);
  ctx.restore();
}

function drawVolleyballScene(ctx: CanvasRenderingContext2D, w: number, h: number, t: number) {
  ctx.fillStyle = '#E2E8F0';
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = '#F59E0B';
  ctx.globalAlpha = 0.25;
  ctx.fillRect(90, 90, w - 180, h - 160);
  ctx.globalAlpha = 1;

  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 4;
  ctx.strokeRect(90, 90, w - 180, h - 160);

  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(w * 0.36, 90);
  ctx.lineTo(w * 0.36, h - 70);
  ctx.moveTo(w * 0.64, 90);
  ctx.lineTo(w * 0.64, h - 70);
  ctx.stroke();

  ctx.strokeStyle = '#0F172A';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(w / 2, 75);
  ctx.lineTo(w / 2, h - 55);
  ctx.stroke();

  drawPlayer(ctx, 210 + t * 50, 200 - Math.sin(t * Math.PI) * 20, '4', '#1D4ED8');
  drawPlayer(ctx, 320 + Math.sin(t * 4) * 18, 290, '7', '#1D4ED8');
  drawPlayer(ctx, 415 + Math.max(0, t - 0.45) * 80, 175, '10', '#1D4ED8');

  drawPlayer(ctx, 540, 180 + Math.sin(t * 5) * 35, '12', '#DC2626');
  drawPlayer(ctx, 670 - t * 40, 320, '9', '#DC2626');
  drawPlayer(ctx, 740, 210 + Math.cos(t * 4) * 25, '15', '#DC2626');

  let bx = 220;
  let by = 200;
  if (t < 0.35) {
    const p = t / 0.35;
    bx = 220 + (330 - 220) * p;
    by = 200 + (275 - 200) * p - Math.sin(p * Math.PI) * 90;
  } else if (t < 0.68) {
    const p = (t - 0.35) / 0.33;
    bx = 330 + (445 - 330) * p;
    by = 275 + (165 - 275) * p - Math.sin(p * Math.PI) * 110;
  } else {
    const p = (t - 0.68) / 0.32;
    bx = 445 + (700 - 445) * p;
    by = 165 + (250 - 165) * p - Math.sin(p * Math.PI) * 35;
  }

  ctx.fillStyle = '#FACC15';
  ctx.beginPath();
  ctx.arc(bx, by, 12, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#1E293B';
  ctx.lineWidth = 2;
  ctx.stroke();
}

function drawFootballScene(ctx: CanvasRenderingContext2D, w: number, h: number, t: number) {
  ctx.fillStyle = '#15803D';
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = 'rgba(255,255,255,0.06)';
  for (let i = 0; i < 8; i += 2) {
    ctx.fillRect((w / 8) * i, 0, w / 8, h);
  }

  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 3;
  ctx.strokeRect(50, 50, w - 100, h - 100);
  ctx.beginPath();
  ctx.moveTo(w / 2, 50);
  ctx.lineTo(w / 2, h - 50);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(w / 2, h / 2, 65, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeRect(50, h / 2 - 110, 120, 220);
  ctx.strokeRect(w - 170, h / 2 - 110, 120, 220);

  drawPlayer(ctx, 250 + t * 210, 270, '8', '#1D4ED8');
  drawPlayer(ctx, 410 + t * 290, 155 + Math.sin(t * 3) * 20, '10', '#1D4ED8');
  drawPlayer(ctx, 440 + t * 310, 355 - Math.sin(t * 3) * 20, '9', '#1D4ED8');

  drawPlayer(ctx, 640 + t * 110, 220, '4', '#DC2626');
  drawPlayer(ctx, 660 + t * 115, 330, '5', '#DC2626');
  drawPlayer(ctx, 815, 270 + Math.sin(t * 4) * 25, '1', '#0F172A');

  let bx = 260;
  let by = 270;
  if (t < 0.4) {
    const p = t / 0.4;
    bx = 260 + (520 - 260) * p;
    by = 270 + (165 - 270) * p;
  } else if (t < 0.75) {
    const p = (t - 0.4) / 0.35;
    bx = 520 + (670 - 520) * p;
    by = 165 + (340 - 165) * p;
  } else {
    const p = (t - 0.75) / 0.25;
    bx = 670 + (850 - 670) * p;
    by = 340 + (275 - 340) * p;
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(bx, by, 10, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#0F172A';
  ctx.lineWidth = 2;
  ctx.stroke();
}
