import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import dotenv from 'dotenv';
import express from 'express';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const MODEL_NAME = 'gemini-4-hydrogen';
const FALLBACK_MODEL_NAME = 'gemini-3.1-flash-lite';

const ALLOWED_SPORTS = new Set(['volleyball', 'football']);
const ALLOWED_ANGLES = new Set(['sideline', 'baseline', 'overhead']);
const ALLOWED_MODES = new Set(['live', 'recorded']);
const ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY no está configurada en el entorno del servidor.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function clampCoord(val: unknown): number {
  const num = typeof val === 'number' && Number.isFinite(val) ? val : 50;
  return Math.max(0, Math.min(100, Math.round(num * 10) / 10));
}

function sanitizeBase64(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/^data:image\/[a-zA-Z+]+;base64,/, '').trim();
}

function extractErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string; status?: string; code?: number } };
    if (parsed?.error?.message) {
      return `${parsed.error.code ?? ''} ${parsed.error.status ?? ''} ${parsed.error.message}`.trim();
    }
  } catch {
    // Not raw JSON
  }
  return raw;
}

function isDailyQuotaError(err: unknown): boolean {
  const msg = extractErrorMessage(err);
  return (
    msg.includes('PerDay') ||
    msg.includes('per day') ||
    msg.includes('limit: 0') ||
    msg.includes('GenerateRequestsPerDay')
  );
}

function isQuotaOrRateLimitError(err: unknown): boolean {
  const msg = extractErrorMessage(err);
  return msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.toLowerCase().includes('quota');
}

function isRetryableTransientError(err: unknown): boolean {
  if (isDailyQuotaError(err)) return false;
  const msg = extractErrorMessage(err);
  return (
    msg.includes('503') ||
    msg.includes('500') ||
    msg.includes('429') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('ECONNRESET') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('fetch failed')
  );
}

function formatGeminiHttpError(
  err: unknown,
  fallbackMsg: string,
): { status: number; code: string; error: string } {
  const msg = extractErrorMessage(err);
  if (
    msg.includes('PERMISSION_DENIED') ||
    msg.includes('API_KEY_INVALID') ||
    msg.includes('GEMINI_API_KEY') ||
    msg.includes('API key')
  ) {
    return {
      status: 403,
      code: 'AUTH_ERROR',
      error:
        'La clave de Gemini API no es válida, falta o no tiene permisos. Verifica tu clave en Settings > Secrets.',
    };
  }
  if (isQuotaOrRateLimitError(err)) {
    return {
      status: 429,
      code: 'QUOTA_EXCEEDED',
      error: isDailyQuotaError(err)
        ? 'Se alcanzó el límite gratuito diario de solicitudes de Gemini IA. Usa una clave con facturación en Settings > Secrets para mayor cuota o intenta más tarde.'
        : 'Demasiadas solicitudes seguidas a Gemini IA (límite por minuto). Espera unos segundos y vuelve a intentar.',
    };
  }
  return {
    status: 500,
    code: 'API_ERROR',
    error: msg && msg.length < 220 && !msg.startsWith('{') ? msg : fallbackMsg,
  };
}

async function generateWithFallback<T>(
  runForModel: (model: string, isFallback: boolean) => Promise<T>,
): Promise<T> {
  let lastErr: unknown;

  // 1. Primary model with transient retry (skip retries if daily quota is exhausted)
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return await runForModel(MODEL_NAME, false);
    } catch (err) {
      lastErr = err;
      if (attempt >= 2 || !isRetryableTransientError(err)) {
        break;
      }
      const delayMs = 700 + Math.floor(Math.random() * 300);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  // 2. If primary hit quota/rate-limit/unavailable, attempt secondary active Gemini model
  if (isQuotaOrRateLimitError(lastErr) || isRetryableTransientError(lastErr)) {
    try {
      return await runForModel(FALLBACK_MODEL_NAME, true);
    } catch (fallbackErr) {
      lastErr = fallbackErr;
    }
  }

  throw lastErr;
}

const point2DSchema = {
  type: Type.OBJECT,
  properties: {
    x: { type: Type.NUMBER, description: '0-100 horizontal percentage in video frame' },
    y: { type: Type.NUMBER, description: '0-100 vertical percentage in video frame' },
  },
  required: ['x', 'y'],
};

const courtCalibrationSchema = {
  type: Type.OBJECT,
  description: 'Detected perspective polygon of the playing court and net/midline in 0-100 video frame %',
  properties: {
    confidence: { type: Type.NUMBER, description: '0-100 perspective confidence' },
    topLeft: point2DSchema,
    topRight: point2DSchema,
    bottomRight: point2DSchema,
    bottomLeft: point2DSchema,
    netTop: point2DSchema,
    netBottom: point2DSchema,
  },
  required: ['confidence', 'topLeft', 'topRight', 'bottomRight', 'bottomLeft', 'netTop', 'netBottom'],
};

const frameResponseSchema = {
  type: Type.OBJECT,
  properties: {
    tacticalPhase: {
      type: Type.STRING,
      description: 'Must be one of: attack, defense, transition, set_piece',
    },
    attackingTeam: {
      type: Type.STRING,
      description: 'Must be one of: home, away, neutral',
    },
    phaseConfidence: {
      type: Type.NUMBER,
      description: 'Confidence score from 0 to 100',
    },
    tacticalNote: {
      type: Type.STRING,
      description: 'Concise tactical observation in Spanish (max 140 chars)',
    },
    ball: {
      type: Type.OBJECT,
      properties: {
        detected: { type: Type.BOOLEAN },
        videoX: { type: Type.NUMBER, description: '0-100 horizontal percent in frame' },
        videoY: { type: Type.NUMBER, description: '0-100 vertical percent in frame' },
        courtX: { type: Type.NUMBER, description: '0-100 top-down court X coordinate' },
        courtY: { type: Type.NUMBER, description: '0-100 top-down court Y coordinate' },
        actionType: {
          type: Type.STRING,
          description: 'pass, shot_spike, serve_kick, block_tackle, dribble_carry, or unknown',
        },
      },
      required: ['detected', 'videoX', 'videoY', 'courtX', 'courtY', 'actionType'],
    },
    players: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          jerseyNumber: {
            type: Type.STRING,
            description: 'Visible jersey number digits (e.g. "10", "4"), or "S/N" if unreadable',
          },
          team: { type: Type.STRING, description: 'home or away' },
          role: {
            type: Type.STRING,
            description: 'attacker, defender, setter_mid, or keeper_libero',
          },
          videoX: { type: Type.NUMBER },
          videoY: { type: Type.NUMBER },
          courtX: { type: Type.NUMBER },
          courtY: { type: Type.NUMBER },
          confidence: { type: Type.NUMBER },
        },
        required: ['jerseyNumber', 'team', 'role', 'videoX', 'videoY', 'courtX', 'courtY', 'confidence'],
      },
    },
    trajectories: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          label: { type: Type.STRING, description: 'Short Spanish action label' },
          jerseyNumber: { type: Type.STRING },
          kind: { type: Type.STRING, description: 'ball, attack_run, or defense_shift' },
          fromX: { type: Type.NUMBER },
          fromY: { type: Type.NUMBER },
          toX: { type: Type.NUMBER },
          toY: { type: Type.NUMBER },
          courtFromX: { type: Type.NUMBER },
          courtFromY: { type: Type.NUMBER },
          courtToX: { type: Type.NUMBER },
          courtToY: { type: Type.NUMBER },
        },
        required: [
          'label',
          'jerseyNumber',
          'kind',
          'fromX',
          'fromY',
          'toX',
          'toY',
          'courtFromX',
          'courtFromY',
          'courtToX',
          'courtToY',
        ],
      },
    },
    heatZones: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          courtX: { type: Type.NUMBER },
          courtY: { type: Type.NUMBER },
          videoX: { type: Type.NUMBER },
          videoY: { type: Type.NUMBER },
          intensity: { type: Type.NUMBER, description: '0.2 to 1.0' },
          phase: { type: Type.STRING, description: 'attack or defense' },
          jerseyNumber: { type: Type.STRING },
        },
        required: ['courtX', 'courtY', 'videoX', 'videoY', 'intensity', 'phase', 'jerseyNumber'],
      },
    },
    courtCalibration: courtCalibrationSchema,
  },
  required: [
    'tacticalPhase',
    'attackingTeam',
    'phaseConfidence',
    'tacticalNote',
    'ball',
    'players',
    'trajectories',
    'heatZones',
  ],
};

const clipEventSchema = {
  type: Type.OBJECT,
  properties: {
    timestampSec: {
      type: Type.NUMBER,
      description: 'Timestamp in seconds from the provided clip sequence',
    },
    ...frameResponseSchema.properties,
  },
  required: ['timestampSec', ...frameResponseSchema.required],
};

const clipResponseSchema = {
  type: Type.OBJECT,
  properties: {
    clipSummary: {
      type: Type.STRING,
      description: 'Brief 1-2 sentence Spanish tactical summary of the continuous play sequence',
    },
    courtCalibration: courtCalibrationSchema,
    events: {
      type: Type.ARRAY,
      items: clipEventSchema,
    },
  },
  required: ['clipSummary', 'events'],
};

function normalizeCourtCalibration(raw: unknown) {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const pt = (v: unknown, fbX: number, fbY: number) => {
    const p = v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
    if (!p) return { x: fbX, y: fbY };
    return {
      x: clampCoord(typeof p.x === 'number' ? p.x : fbX),
      y: clampCoord(typeof p.y === 'number' ? p.y : fbY),
    };
  };
  if (!obj.topLeft || !obj.topRight || !obj.bottomRight || !obj.bottomLeft) return undefined;
  return {
    mode: 'auto' as const,
    confidence: Math.max(0, Math.min(100, Number(obj.confidence) || 75)),
    topLeft: pt(obj.topLeft, 18, 30),
    topRight: pt(obj.topRight, 82, 30),
    bottomRight: pt(obj.bottomRight, 94, 86),
    bottomLeft: pt(obj.bottomLeft, 6, 86),
    netTop: pt(obj.netTop, 50, 26),
    netBottom: pt(obj.netBottom, 50, 88),
  };
}

function normalizeAnalysisPayload(parsed: Record<string, unknown>) {
  const safePhase = ['attack', 'defense', 'transition', 'set_piece'].includes(String(parsed.tacticalPhase))
    ? String(parsed.tacticalPhase)
    : 'transition';
  const safeTeam = ['home', 'away', 'neutral'].includes(String(parsed.attackingTeam))
    ? String(parsed.attackingTeam)
    : 'neutral';

  const normalizedPlayers = Array.isArray(parsed.players)
    ? parsed.players.slice(0, 22).map((p: Record<string, unknown>) => ({
        jerseyNumber: String(p.jerseyNumber || 'S/N').slice(0, 8),
        team: (p.team === 'away' ? 'away' : 'home') as 'home' | 'away',
        role: ['attacker', 'defender', 'setter_mid', 'keeper_libero'].includes(String(p.role))
          ? String(p.role)
          : 'attacker',
        videoX: clampCoord(p.videoX),
        videoY: clampCoord(p.videoY),
        courtX: clampCoord(p.courtX),
        courtY: clampCoord(p.courtY),
        confidence: Math.max(0, Math.min(100, Number(p.confidence) || 70)),
      }))
    : [];

  const rawBall = (parsed.ball && typeof parsed.ball === 'object' ? parsed.ball : {}) as Record<string, unknown>;
  const normalizedBall = {
    detected: Boolean(rawBall.detected),
    videoX: clampCoord(rawBall.videoX),
    videoY: clampCoord(rawBall.videoY),
    courtX: clampCoord(rawBall.courtX),
    courtY: clampCoord(rawBall.courtY),
    actionType: ['pass', 'shot_spike', 'serve_kick', 'block_tackle', 'dribble_carry', 'unknown'].includes(
      String(rawBall.actionType),
    )
      ? String(rawBall.actionType)
      : 'unknown',
  };

  const normalizedTrajectories = Array.isArray(parsed.trajectories)
    ? parsed.trajectories.slice(0, 12).map((t: Record<string, unknown>) => {
        const fromX = clampCoord(t.fromX);
        const fromY = clampCoord(t.fromY);
        const toX = clampCoord(t.toX);
        const toY = clampCoord(t.toY);
        let courtFromX = clampCoord(t.courtFromX);
        let courtFromY = clampCoord(t.courtFromY);
        let courtToX = clampCoord(t.courtToX);
        let courtToY = clampCoord(t.courtToY);
        if (
          Math.hypot(courtToX - courtFromX, courtToY - courtFromY) < 2 &&
          Math.hypot(toX - fromX, toY - fromY) >= 2
        ) {
          courtFromX = fromX;
          courtFromY = fromY;
          courtToX = toX;
          courtToY = toY;
        }
        return {
          label: String(t.label || 'Movimiento').slice(0, 60),
          jerseyNumber: String(t.jerseyNumber || 'S/N').slice(0, 8),
          kind: ['ball', 'attack_run', 'defense_shift'].includes(String(t.kind))
            ? String(t.kind)
            : 'attack_run',
          fromX,
          fromY,
          toX,
          toY,
          courtFromX,
          courtFromY,
          courtToX,
          courtToY,
        };
      })
    : [];

  const normalizedHeatZones = Array.isArray(parsed.heatZones)
    ? parsed.heatZones.slice(0, 24).map((h: Record<string, unknown>) => ({
        courtX: clampCoord(h.courtX),
        courtY: clampCoord(h.courtY),
        videoX: clampCoord(h.videoX),
        videoY: clampCoord(h.videoY),
        intensity: Math.max(0.15, Math.min(1, Number(h.intensity) || 0.6)),
        phase: (h.phase === 'defense' ? 'defense' : 'attack') as 'attack' | 'defense',
        jerseyNumber: String(h.jerseyNumber || 'S/N').slice(0, 8),
      }))
    : [];

  if (normalizedHeatZones.length === 0 && (normalizedPlayers.length > 0 || normalizedBall.detected)) {
    const derivedPhase: 'attack' | 'defense' = safePhase === 'defense' ? 'defense' : 'attack';
    for (const p of normalizedPlayers.slice(0, 12)) {
      normalizedHeatZones.push({
        courtX: p.courtX,
        courtY: p.courtY,
        videoX: p.videoX,
        videoY: p.videoY,
        intensity: Math.max(0.45, Math.min(0.95, p.confidence / 100)),
        phase: derivedPhase,
        jerseyNumber: p.jerseyNumber || 'S/N',
      });
    }
    if (normalizedBall.detected) {
      normalizedHeatZones.push({
        courtX: normalizedBall.courtX,
        courtY: normalizedBall.courtY,
        videoX: normalizedBall.videoX,
        videoY: normalizedBall.videoY,
        intensity: 0.9,
        phase: derivedPhase,
        jerseyNumber: 'BAL',
      });
    }
  }

  const normalizedCal = normalizeCourtCalibration(parsed.courtCalibration);

  return {
    tacticalPhase: safePhase,
    attackingTeam: safeTeam,
    phaseConfidence: Math.max(0, Math.min(100, Number(parsed.phaseConfidence) || 75)),
    tacticalNote: String(parsed.tacticalNote || 'Secuencia analizada').slice(0, 180),
    ball: normalizedBall,
    players: normalizedPlayers,
    trajectories: normalizedTrajectories,
    heatZones: normalizedHeatZones,
    ...(normalizedCal ? { courtCalibration: normalizedCal } : {}),
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, model: MODEL_NAME });
  });

  app.post('/api/analyze/frame', async (req, res) => {
    try {
      const {
        sport,
        cameraAngle = 'sideline',
        mode = 'live',
        timestampSec = 0,
        mimeType = 'image/jpeg',
        imageBase64,
        previousFrameBase64,
        courtCalibration,
      } = req.body ?? {};

      if (!ALLOWED_SPORTS.has(sport)) {
        return res.status(400).json({ error: 'Disciplina no válida. Usa volleyball o football.' });
      }
      if (!ALLOWED_ANGLES.has(cameraAngle)) {
        return res.status(400).json({ error: 'Ángulo de cámara no válido.' });
      }
      if (!ALLOWED_MODES.has(mode)) {
        return res.status(400).json({ error: 'Modo de análisis no válido.' });
      }
      if (!ALLOWED_MIMES.has(mimeType)) {
        return res.status(400).json({ error: 'Formato de imagen no soportado.' });
      }

      const cleanCurrent = sanitizeBase64(imageBase64);
      if (!cleanCurrent || cleanCurrent.length > 10_000_000) {
        return res.status(400).json({ error: 'Fotograma inválido o demasiado grande.' });
      }

      const cleanPrev = sanitizeBase64(previousFrameBase64);
      const ai = getGeminiClient();

      const sportLabel = sport === 'volleyball' ? 'Voleibol (cancha 9x18m, red en X=50)' : 'Fútbol (campo completo, portería izquierda X=0, portería derecha X=100)';
      const angleLabel =
        cameraAngle === 'sideline'
          ? 'Lateral (banda)'
          : cameraAngle === 'baseline'
            ? 'Fondo / Detrás de cancha'
            : 'Elevada / Cenital';

      const calNote = courtCalibration
        ? `Referencia de perspectiva calibrada (0-100% del video): esquinas TL(${courtCalibration.topLeft?.x},${courtCalibration.topLeft?.y}), TR(${courtCalibration.topRight?.x},${courtCalibration.topRight?.y}), BR(${courtCalibration.bottomRight?.x},${courtCalibration.bottomRight?.y}), BL(${courtCalibration.bottomLeft?.x},${courtCalibration.bottomLeft?.y}) y red/línea media (${courtCalibration.netTop?.x},${courtCalibration.netTop?.y})->(${courtCalibration.netBottom?.x},${courtCalibration.netBottom?.y}). Úsala como ancla exacta para proyectar courtX/courtY.`
        : 'Estima con precisión las 4 esquinas de la cancha y la línea de la red/línea media en courtCalibration según la perspectiva real de la cámara.';

      const parts: Array<{ inlineData?: { mimeType: string; data: string }; text?: string }> = [];
      if (cleanPrev) {
        parts.push({
          inlineData: { mimeType, data: cleanPrev },
        });
      }
      parts.push({
        inlineData: { mimeType, data: cleanCurrent },
      });

      const prompt = [
        `Analiza esta escena deportiva de ${sportLabel} capturada desde ángulo ${angleLabel} en t=${Number(timestampSec).toFixed(1)}s.`,
        calNote,
        cleanPrev
          ? 'La primera imagen es el fotograma anterior y la segunda es el fotograma actual: compara ambos para trazar trayectorias reales de movimiento del balón y de los jugadores.'
          : 'Estima trayectorias inmediatas a partir de la orientación corporal, línea de pase o desplazamiento del balón.',
        'Tareas obligatorias:',
        '1. PLANTILLA COMPLETA DE 12 JUGADORES EN JUGADA ACTIVA: Siempre hay 12 jugadores en cancha (6 equipo "home" en mitad X<50 y 6 equipo "away" en mitad X>50). Detecta y reporta los 12 jugadores en "players", priorizando lectura de dorsales (#); si alguno está parcialmente cubierto estima su posición táctica real en la formación.',
        '2. PERSPECTIVA, RED Y 9 ZONAS VIRTUALES POR MITAD (MODO ESPEJO): Usa la perspectiva de la cámara y la red (X=50) para dividir cada mitad en 9 zonas oficiales: fila Red (X:33.3-50 / 50-66.7) = 4-3-2, fila Medio (X:16.7-33.3 / 66.7-83.3) = 7-8-9, fila Fondo (X:0-16.7 / 83.3-100) = 5-6-1, en modo espejo respecto a la red.',
        '3. FASE TÁCTICA Y BALÓN: Clasifica en "attack", "defense", "transition" o "set_piece", ubica el balón (videoX/Y y courtX/Y) y escribe una nota táctica breve en español.',
        '4. TRAYECTORIAS Y CALOR: Incluye vectores reales en trajectories (courtFromX/Y distintos de courtToX/Y) y puntos en heatZones.',
        'Si la imagen no muestra actividad deportiva clara (por ejemplo una pared vacía o escena sin jugadores), reporta ball.detected=false, players=[] y nota indicando qué ajustar en el encuadre.',
      ].join('\n');

      parts.push({ text: prompt });

      const response = await generateWithFallback((model, isFallback) =>
        ai.models.generateContent({
          model,
          contents: { parts },
          config: {
            systemInstruction:
              'Eres un analista táctico profesional de voleibol y fútbol especializado en visión computacional, lectura de dorsales, mapas de calor espaciales y fases ofensivas/defensivas. Responde exclusivamente en JSON válido siguiendo el esquema.',
            responseMimeType: 'application/json',
            responseSchema: frameResponseSchema,
            thinkingConfig: {
              thinkingLevel: isFallback
                ? ThinkingLevel.MINIMAL
                : mode === 'live'
                  ? ThinkingLevel.LOW
                  : ThinkingLevel.MEDIUM,
            },
          },
        }),
      );

      const rawText = (response.text ?? '{}').trim();
      const parsed = JSON.parse(rawText) as Record<string, unknown>;
      return res.json(normalizeAnalysisPayload(parsed));
    } catch (err) {
      console.error('Error en /api/analyze/frame:', err);
      const formatted = formatGeminiHttpError(err, 'Error al analizar el fotograma con IA.');
      return res.status(formatted.status).json({ error: formatted.error, code: formatted.code });
    }
  });

  app.post('/api/analyze/clip', async (req, res) => {
    try {
      const {
        sport,
        cameraAngle = 'sideline',
        startSec = 0,
        endSec = 0,
        frames,
        videoBase64,
        videoMimeType = 'video/mp4',
        courtCalibration,
      } = req.body ?? {};

      if (!ALLOWED_SPORTS.has(sport)) {
        return res.status(400).json({ error: 'Disciplina no válida. Usa volleyball o football.' });
      }
      if (!ALLOWED_ANGLES.has(cameraAngle)) {
        return res.status(400).json({ error: 'Ángulo de cámara no válido.' });
      }

      const safeStart = Math.max(0, Number(startSec) || 0);
      const safeEnd = Math.max(safeStart, Number(endSec) || safeStart);
      const parts: Array<{ inlineData?: { mimeType: string; data: string }; text?: string }> = [];
      const frameList: Array<{ timestampSec: number; imageBase64: string; mimeType: string }> = [];

      if (Array.isArray(frames) && frames.length > 0) {
        if (frames.length > 20) {
          return res.status(400).json({ error: 'El tramo supera el máximo de 20 cuadros por solicitud.' });
        }
        let totalChars = 0;
        for (const item of frames) {
          const ts = Math.max(0, Number(item?.timestampSec) || 0);
          const mime = ALLOWED_MIMES.has(item?.mimeType) ? item.mimeType : 'image/jpeg';
          const clean = sanitizeBase64(item?.imageBase64);
          if (!clean) continue;
          totalChars += clean.length;
          if (totalChars > 14_000_000) {
            return res.status(413).json({ error: 'Los cuadros del tramo superan el límite permitido.' });
          }
          frameList.push({ timestampSec: ts, imageBase64: clean, mimeType: mime });
          parts.push({ text: `Fotograma t=${ts.toFixed(1)}s:` });
          parts.push({ inlineData: { mimeType: mime, data: clean } });
        }
      } else if (typeof videoBase64 === 'string' && videoBase64.trim()) {
        const cleanVideo = videoBase64.replace(/^data:video\/[a-zA-Z0-9.+-]+;base64,/, '').trim();
        const allowedVideoMimes = new Set(['video/mp4', 'video/webm']);
        if (!allowedVideoMimes.has(videoMimeType)) {
          return res.status(400).json({ error: 'Formato de clip no soportado (usa MP4 o WebM).' });
        }
        if (cleanVideo.length > 14_000_000) {
          return res.status(413).json({ error: 'El clip directo supera el límite de tamaño.' });
        }
        parts.push({ inlineData: { mimeType: videoMimeType, data: cleanVideo } });
      }

      if (parts.length === 0) {
        return res.status(400).json({ error: 'Debes enviar una secuencia de cuadros o un clip válido.' });
      }

      const ai = getGeminiClient();
      const sportLabel =
        sport === 'volleyball'
          ? 'Voleibol (cancha 9x18m, red en X=50)'
          : 'Fútbol (campo completo, portería izquierda X=0, portería derecha X=100)';
      const angleLabel =
        cameraAngle === 'sideline'
          ? 'Lateral (banda)'
          : cameraAngle === 'baseline'
            ? 'Fondo / Detrás de cancha'
            : 'Elevada / Cenital';

      const calNote = courtCalibration
        ? `Perspectiva calibrada de cancha y red en el video (0-100%): TL(${courtCalibration.topLeft?.x},${courtCalibration.topLeft?.y}), TR(${courtCalibration.topRight?.x},${courtCalibration.topRight?.y}), BR(${courtCalibration.bottomRight?.x},${courtCalibration.bottomRight?.y}), BL(${courtCalibration.bottomLeft?.x},${courtCalibration.bottomLeft?.y}), Red(${courtCalibration.netTop?.x},${courtCalibration.netTop?.y})->(${courtCalibration.netBottom?.x},${courtCalibration.netBottom?.y}).`
        : 'Detecta y reporta las 4 esquinas de la cancha y la red/línea media en courtCalibration según la perspectiva de cámara.';

      const prompt = [
        `Analiza de manera SECUENCIAL Y CONTINUA este tramo de ${sportLabel} desde ángulo ${angleLabel} (${safeStart.toFixed(1)}s a ${safeEnd.toFixed(1)}s).`,
        calNote,
        frameList.length > 0
          ? `Se adjuntan ${frameList.length} fotogramas cronológicos (${frameList.map((f) => `${f.timestampSec.toFixed(1)}s`).join(', ')}). Genera un evento en "events" por cada fotograma activo respetando su timestampSec exacto.`
          : 'Analiza la continuidad completa del clip de video y genera entre 6 y 12 eventos tácticos cronológicos.',
        'Objetivos prioritarios:',
        '1. LOS 12 JUGADORES EN CANCHA: En cada evento activo reporta los 12 jugadores (6 "home" en mitad X<50 y 6 "away" en mitad X>50), manteniendo consistencia de dorsales (#) entre cuadros.',
        '2. PERSPECTIVA Y 9 ZONAS VIRTUALES POR MITAD (MODO ESPEJO): Usa la red (X=50) y las 9 zonas oficiales por mitad (Red 4-3-2, Medio 7-8-9, Fondo 5-6-1 en espejo entre ambas mitades) para proyectar courtX/Y y encadenar la trayectoria del balón y movimientos.',
        '3. En cada evento incluye coordenadas (0-100) en video y cancha 2D, heatZones y trajectories reales respecto al cuadro previo.',
      ].join('\n');

      parts.push({ text: prompt });

      const response = await generateWithFallback((model, isFallback) =>
        ai.models.generateContent({
          model,
          contents: { parts },
          config: {
            systemInstruction:
              'Eres un analista táctico profesional de voleibol y fútbol especializado en seguimiento continuo cuadro a cuadro, lectura de dorsales, encadenamiento de trayectorias del balón y fases ofensivas/defensivas. Responde exclusivamente en JSON válido.',
            responseMimeType: 'application/json',
            responseSchema: clipResponseSchema,
            thinkingConfig: {
              thinkingLevel: isFallback ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW,
            },
          },
        }),
      );

      const rawText = (response.text ?? '{}').trim();
      const parsed = JSON.parse(rawText) as {
        clipSummary?: unknown;
        courtCalibration?: unknown;
        events?: Array<Record<string, unknown>>;
      };
      const rawEvents = Array.isArray(parsed.events) ? parsed.events : [];
      const normalizedEvents = rawEvents.slice(0, 20).map((item, idx) => {
        const base = normalizeAnalysisPayload(item);
        const fallbackTs =
          frameList[idx]?.timestampSec ??
          (safeStart + (idx / Math.max(1, rawEvents.length - 1)) * Math.max(0.5, safeEnd - safeStart));
        const ts =
          typeof item.timestampSec === 'number' && Number.isFinite(item.timestampSec)
            ? Math.max(safeStart, Math.min(safeEnd + 1, item.timestampSec))
            : fallbackTs;
        return {
          timestampSec: Math.round(ts * 10) / 10,
          ...base,
        };
      });

      normalizedEvents.sort((a, b) => a.timestampSec - b.timestampSec);

      const clipCal =
        normalizeCourtCalibration(parsed.courtCalibration) ??
        normalizedEvents.find((e) => (e as { courtCalibration?: unknown }).courtCalibration)
          ?.courtCalibration;

      return res.json({
        startSec: safeStart,
        endSec: safeEnd,
        clipSummary: String(parsed.clipSummary || '').slice(0, 320),
        ...(clipCal ? { courtCalibration: clipCal } : {}),
        events: normalizedEvents,
      });
    } catch (err) {
      console.error('Error en /api/analyze/clip:', err);
      const formatted = formatGeminiHttpError(err, 'Error al analizar la secuencia con IA.');
      return res.status(formatted.status).json({ error: formatted.error, code: formatted.code });
    }
  });

  app.post('/api/analyze/summary', async (req, res) => {
    try {
      const {
        sport,
        durationSec,
        attackPct,
        defensePct,
        jerseyRoster,
        notes,
        periodBreakdown,
        highlights,
      } = req.body ?? {};
      if (!ALLOWED_SPORTS.has(sport)) {
        return res.status(400).json({ error: 'Disciplina no válida.' });
      }

      const ai = getGeminiClient();
      const prompt = [
        `Genera un informe táctico ejecutivo en español (máximo 240 palabras, claro y directo, sin formato markdown complejo ni símbolos decorativos) para una sesión de ${sport === 'volleyball' ? 'Voleibol' : 'Fútbol'}.`,
        `Duración analizada: ${Math.round(Number(durationSec) || 0)} segundos.`,
        `Balance global de fases: Ataque ${Math.round(Number(attackPct) || 0)}% / Defensa ${Math.round(Number(defensePct) || 0)}%.`,
        Array.isArray(periodBreakdown) && periodBreakdown.length > 0
          ? `Rendimiento por set o tiempo: ${JSON.stringify(periodBreakdown.slice(0, 8))}.`
          : '',
        Array.isArray(highlights) && highlights.length > 0
          ? `Momentos de mayor acción detectados: ${JSON.stringify(highlights.slice(0, 8))}.`
          : '',
        `Dorsales más activos y acciones: ${JSON.stringify(Array.isArray(jerseyRoster) ? jerseyRoster.slice(0, 14) : [])}.`,
        `Observaciones cronológicas: ${JSON.stringify(Array.isArray(notes) ? notes.slice(0, 28) : [])}.`,
        'Incluye: 1) Balance ofensivo vs defensivo y evolución por set/tiempo, 2) Zonas de mayor densidad de juego, 3) Jugadores por dorsal destacados y su rol en remates/tiros/pases, 4) Tres ajustes tácticos concretos para el entrenador.',
      ]
        .filter(Boolean)
        .join('\n');

      const response = await generateWithFallback((model, isFallback) =>
        ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            thinkingConfig: {
              thinkingLevel: isFallback ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW,
            },
          },
        }),
      );

      return res.json({ summary: (response.text ?? '').trim() });
    } catch (err) {
      console.error('Error en /api/analyze/summary:', err);
      const formatted = formatGeminiHttpError(err, 'Error generando el resumen táctico.');
      return res.status(formatted.status).json({ error: formatted.error, code: formatted.code });
    }
  });

  // Chunked Video Transcode Fallback (for HEVC/H.265 or unsupported mobile MP4 codecs)
  const TRANSCODE_ROOT = path.join(os.tmpdir(), 'tacticam_jobs');
  fs.mkdirSync(TRANSCODE_ROOT, { recursive: true });
  const MAX_UPLOAD_BYTES = 1_500_000_000; // 1.5 GB
  const JOB_ID_RE = /^[a-zA-Z0-9_-]{8,40}$/;

  interface TranscodeJob {
    id: string;
    dir: string;
    inputPath: string;
    outputPath: string;
    uploadedBytes: number;
    status: 'uploading' | 'processing' | 'ready' | 'error';
    progress: number;
    durationSec: number;
    codecDetected: string;
    error: string;
    createdAt: number;
    proc: ChildProcess | null;
  }

  const transcodeJobs = new Map<string, TranscodeJob>();

  const cleanupJob = async (jobId: string) => {
    const job = transcodeJobs.get(jobId);
    if (job) {
      if (job.proc && !job.proc.killed) {
        try {
          job.proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
      transcodeJobs.delete(jobId);
      await fs.promises.rm(job.dir, { recursive: true, force: true }).catch(() => {});
    }
  };

  setInterval(() => {
    const cutoff = Date.now() - 20 * 60 * 1000;
    for (const [id, job] of transcodeJobs.entries()) {
      if (job.createdAt < cutoff) {
        void cleanupJob(id);
      }
    }
  }, 5 * 60 * 1000).unref();

  const probeVideo = (filePath: string): Promise<{ durationSec: number; codec: string }> =>
    new Promise((resolve) => {
      const p = spawn('ffprobe', [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=codec_name:format=duration',
        '-of',
        'json',
        filePath,
      ]);
      let out = '';
      p.stdout.on('data', (d) => {
        out += String(d);
      });
      p.on('close', () => {
        try {
          const parsed = JSON.parse(out);
          const codec = String(parsed?.streams?.[0]?.codec_name || 'desconocido');
          const dur = Number(parsed?.format?.duration || 0);
          resolve({
            durationSec: Number.isFinite(dur) ? dur : 0,
            codec,
          });
        } catch {
          resolve({ durationSec: 0, codec: 'desconocido' });
        }
      });
      p.on('error', () => resolve({ durationSec: 0, codec: 'desconocido' }));
    });

  app.post('/api/video/transcode/start', async (_req, res) => {
    try {
      const jobId = `job_${crypto.randomBytes(8).toString('hex')}`;
      const dir = path.join(TRANSCODE_ROOT, jobId);
      await fs.promises.mkdir(dir, { recursive: true });
      const job: TranscodeJob = {
        id: jobId,
        dir,
        inputPath: path.join(dir, 'input.bin'),
        outputPath: path.join(dir, 'output_h264.mp4'),
        uploadedBytes: 0,
        status: 'uploading',
        progress: 0,
        durationSec: 0,
        codecDetected: '',
        error: '',
        createdAt: Date.now(),
        proc: null,
      };
      await fs.promises.writeFile(job.inputPath, Buffer.alloc(0));
      transcodeJobs.set(jobId, job);
      return res.json({ jobId });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'No se pudo iniciar la conversión.',
      });
    }
  });

  app.post(
    '/api/video/transcode/:jobId/chunk',
    express.raw({ type: 'application/octet-stream', limit: '12mb' }),
    async (req, res) => {
      const { jobId } = req.params;
      if (!JOB_ID_RE.test(jobId)) {
        return res.status(400).json({ error: 'Identificador de conversión inválido.' });
      }
      const job = transcodeJobs.get(jobId);
      if (!job || job.status !== 'uploading') {
        return res.status(404).json({ error: 'Sesión de conversión no encontrada.' });
      }
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (job.uploadedBytes + buf.length > MAX_UPLOAD_BYTES) {
        await cleanupJob(jobId);
        return res.status(413).json({ error: 'El archivo excede el límite máximo de 1.5 GB.' });
      }
      await fs.promises.appendFile(job.inputPath, buf);
      job.uploadedBytes += buf.length;
      return res.json({ uploadedBytes: job.uploadedBytes });
    },
  );

  app.post('/api/video/transcode/:jobId/run', async (req, res) => {
    const { jobId } = req.params;
    if (!JOB_ID_RE.test(jobId)) {
      return res.status(400).json({ error: 'Identificador de conversión inválido.' });
    }
    const job = transcodeJobs.get(jobId);
    if (!job) {
      return res.status(404).json({ error: 'Sesión de conversión no encontrada.' });
    }
    if (job.status === 'processing' || job.status === 'ready') {
      return res.json({ status: job.status, codecDetected: job.codecDetected });
    }

    job.status = 'processing';
    job.progress = 1;

    const probed = await probeVideo(job.inputPath);
    job.durationSec = probed.durationSec;
    job.codecDetected = probed.codec;

    const ff = spawn('ffmpeg', [
      '-y',
      '-i',
      job.inputPath,
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      '-vf',
      "scale='min(960,iw)':-2",
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '25',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      '-c:a',
      'aac',
      '-b:a',
      '96k',
      '-progress',
      'pipe:1',
      job.outputPath,
    ]);
    job.proc = ff;

    let stderrTail = '';
    ff.stdout.on('data', (chunk) => {
      const lines = String(chunk).split('\n');
      for (const line of lines) {
        if (line.startsWith('out_time_us=')) {
          const us = Number(line.slice('out_time_us='.length));
          if (Number.isFinite(us) && job.durationSec > 0) {
            const pct = Math.round(((us / 1_000_000) / job.durationSec) * 100);
            job.progress = Math.max(1, Math.min(99, pct));
          }
        }
      }
    });

    ff.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + String(chunk)).slice(-1200);
    });

    ff.on('close', async (code) => {
      job.proc = null;
      if (!transcodeJobs.has(jobId)) return;
      if (code === 0 && fs.existsSync(job.outputPath)) {
        job.progress = 100;
        job.status = 'ready';
        await fs.promises.unlink(job.inputPath).catch(() => {});
      } else {
        job.status = 'error';
        job.error = 'No se pudo convertir el video en el servidor. Verifica que no esté dañado.';
        console.error('ffmpeg error:', stderrTail);
      }
    });

    ff.on('error', () => {
      job.proc = null;
      job.status = 'error';
      job.error = 'No se pudo ejecutar el conversor de video en el servidor.';
    });

    return res.json({ status: job.status, codecDetected: job.codecDetected, durationSec: job.durationSec });
  });

  app.get('/api/video/transcode/:jobId/status', (req, res) => {
    const { jobId } = req.params;
    if (!JOB_ID_RE.test(jobId)) {
      return res.status(400).json({ error: 'Identificador inválido.' });
    }
    const job = transcodeJobs.get(jobId);
    if (!job) {
      return res.status(404).json({ error: 'Conversión expirada o no encontrada.' });
    }
    return res.json({
      status: job.status,
      progress: job.progress,
      durationSec: job.durationSec,
      codecDetected: job.codecDetected,
      error: job.error,
    });
  });

  app.get('/api/video/transcode/:jobId/file', (req, res) => {
    const { jobId } = req.params;
    if (!JOB_ID_RE.test(jobId)) {
      return res.status(400).json({ error: 'Identificador inválido.' });
    }
    const job = transcodeJobs.get(jobId);
    if (!job || job.status !== 'ready' || !fs.existsSync(job.outputPath)) {
      return res.status(404).json({ error: 'El video convertido aún no está listo.' });
    }
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Disposition', 'inline; filename="video_h264.mp4"');
    const stream = fs.createReadStream(job.outputPath);
    stream.pipe(res);
    res.on('finish', () => {
      setTimeout(() => void cleanupJob(jobId), 3000);
    });
  });

  app.delete('/api/video/transcode/:jobId', async (req, res) => {
    const { jobId } = req.params;
    if (JOB_ID_RE.test(jobId)) {
      await cleanupJob(jobId);
    }
    return res.json({ ok: true });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distPath, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build not found');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`TactiCam Lab server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
