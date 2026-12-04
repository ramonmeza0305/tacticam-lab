import type {
  AnalysisEvent,
  CameraAngleType,
  CourtCalibration,
  DetectedPlayer,
  PlayerRole,
  Point2D,
  SportType,
  VirtualZoneId,
} from '../types/sports';

export const HOME_ZONE_IDS: VirtualZoneId[] = [
  'L5',
  'L7',
  'L4',
  'L6',
  'L8',
  'L3',
  'L1',
  'L9',
  'L2',
];

export const AWAY_ZONE_IDS: VirtualZoneId[] = [
  'V4',
  'V7',
  'V5',
  'V3',
  'V8',
  'V6',
  'V2',
  'V9',
  'V1',
];

export const ALL_ZONE_IDS: VirtualZoneId[] = [...HOME_ZONE_IDS, ...AWAY_ZONE_IDS];

/**
 * Official 9-zone volleyball numbering by [depth: 0=Fondo, 1=Medio, 2=Red][lane: 0=Izq/Sup, 1=Cen, 2=Der/Inf]
 * Facing the net:
 *   Red:   4 | 3 | 2
 *   Medio: 7 | 8 | 9
 *   Fondo: 5 | 6 | 1
 * Opposite half (Visita) is mirrored across the net (modo espejo).
 */
const ZONE_NUM_GRID: readonly (readonly [number, number, number])[] = [
  [5, 6, 1],
  [7, 8, 9],
  [4, 3, 2],
];

const ZONE_POS_BY_NUM: Record<number, { depth: 0 | 1 | 2; row: 0 | 1 | 2 }> = {
  5: { depth: 0, row: 0 },
  6: { depth: 0, row: 1 },
  1: { depth: 0, row: 2 },
  7: { depth: 1, row: 0 },
  8: { depth: 1, row: 1 },
  9: { depth: 1, row: 2 },
  4: { depth: 2, row: 0 },
  3: { depth: 2, row: 1 },
  2: { depth: 2, row: 2 },
};

export function clampPct(val: number): number {
  if (!Number.isFinite(val)) return 50;
  return Math.max(0, Math.min(100, Math.round(val * 10) / 10));
}

export function getDefaultCalibrationForAngle(angle: CameraAngleType): CourtCalibration {
  if (angle === 'baseline') {
    return {
      mode: 'auto',
      confidence: 70,
      topLeft: { x: 28, y: 22 },
      topRight: { x: 72, y: 22 },
      bottomRight: { x: 92, y: 90 },
      bottomLeft: { x: 8, y: 90 },
      netTop: { x: 18, y: 53 },
      netBottom: { x: 82, y: 53 },
    };
  }
  if (angle === 'overhead') {
    return {
      mode: 'auto',
      confidence: 80,
      topLeft: { x: 10, y: 14 },
      topRight: { x: 90, y: 14 },
      bottomRight: { x: 90, y: 86 },
      bottomLeft: { x: 10, y: 86 },
      netTop: { x: 50, y: 12 },
      netBottom: { x: 50, y: 88 },
    };
  }
  return {
    mode: 'auto',
    confidence: 75,
    topLeft: { x: 18, y: 30 },
    topRight: { x: 82, y: 30 },
    bottomRight: { x: 94, y: 86 },
    bottomLeft: { x: 6, y: 86 },
    netTop: { x: 50, y: 26 },
    netBottom: { x: 50, y: 88 },
  };
}

/**
 * Computes planar projective homography matrix H (9 elements, H[8] = 1)
 * mapping 4 source points -> 4 destination points using Gaussian elimination.
 */
function solveHomography(src: Point2D[], dst: Point2D[]): number[] | null {
  if (src.length !== 4 || dst.length !== 4) return null;

  const A: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const sx = src[i].x;
    const sy = src[i].y;
    const dx = dst[i].x;
    const dy = dst[i].y;

    A.push([sx, sy, 1, 0, 0, 0, -dx * sx, -dx * sy]);
    b.push(dx);

    A.push([0, 0, 0, sx, sy, 1, -dy * sx, -dy * sy]);
    b.push(dy);
  }

  // Augment matrix [A | b]
  const n = 8;
  const M = A.map((row, r) => [...row, b[r]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(M[col][col]);
    for (let row = col + 1; row < n; row++) {
      const v = Math.abs(M[row][col]);
      if (v > maxVal) {
        maxVal = v;
        pivotRow = row;
      }
    }
    if (maxVal < 1e-8) return null;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }

    const pivot = M[col][col];
    for (let j = col; j <= n; j++) {
      M[col][j] /= pivot;
    }

    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = M[row][col];
      if (Math.abs(factor) < 1e-12) continue;
      for (let j = col; j <= n; j++) {
        M[row][j] -= factor * M[col][j];
      }
    }
  }

  return [M[0][8], M[1][8], M[2][8], M[3][8], M[4][8], M[5][8], M[6][8], M[7][8], 1];
}

function applyHomography(H: number[], pt: Point2D): Point2D {
  const denom = H[6] * pt.x + H[7] * pt.y + H[8];
  if (Math.abs(denom) < 1e-6) return { x: 50, y: 50 };
  const x = (H[0] * pt.x + H[1] * pt.y + H[2]) / denom;
  const y = (H[3] * pt.x + H[4] * pt.y + H[5]) / denom;
  return { x: clampPct(x), y: clampPct(y) };
}

const SIDELINE_COURT_CORNERS: Point2D[] = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 100, y: 100 },
  { x: 0, y: 100 },
];

// When camera is behind the baseline (horizontal net), bottom of video is Local back (X=0)
// and top of video is Visita back (X=100), keeping Left=Y:0 and Right=Y:100.
const BASELINE_COURT_CORNERS: Point2D[] = [
  { x: 100, y: 0 },
  { x: 100, y: 100 },
  { x: 0, y: 100 },
  { x: 0, y: 0 },
];

function getCourtTargetCorners(cal: CourtCalibration): Point2D[] {
  const netDx = Math.abs(cal.netBottom.x - cal.netTop.x);
  const netDy = Math.abs(cal.netBottom.y - cal.netTop.y);
  return netDx > netDy ? BASELINE_COURT_CORNERS : SIDELINE_COURT_CORNERS;
}

export function projectVideoToCourt(
  cal: CourtCalibration,
  videoX: number,
  videoY: number,
): Point2D {
  const src = [cal.topLeft, cal.topRight, cal.bottomRight, cal.bottomLeft];
  const H = solveHomography(src, getCourtTargetCorners(cal));
  if (!H) return { x: clampPct(videoX), y: clampPct(videoY) };
  return applyHomography(H, { x: videoX, y: videoY });
}

export function projectCourtToVideo(
  cal: CourtCalibration,
  courtX: number,
  courtY: number,
): Point2D {
  const dst = [cal.topLeft, cal.topRight, cal.bottomRight, cal.bottomLeft];
  const H = solveHomography(getCourtTargetCorners(cal), dst);
  if (!H) return { x: clampPct(courtX), y: clampPct(courtY) };
  const denom = H[6] * courtX + H[7] * courtY + H[8];
  if (Math.abs(denom) < 1e-6) return { x: 50, y: 50 };
  const x = (H[0] * courtX + H[1] * courtY + H[2]) / denom;
  const y = (H[3] * courtX + H[4] * courtY + H[5]) / denom;
  return {
    x: Math.max(-10, Math.min(110, Math.round(x * 10) / 10)),
    y: Math.max(-10, Math.min(110, Math.round(y * 10) / 10)),
  };
}

/**
 * Divides each half-court into a 3x3 grid matching official volleyball 9-zone layout:
 * Home (X: 0-50): Back (0-16.67) = L5,L6,L1 | Mid (16.67-33.33) = L7,L8,L9 | Net (33.33-50) = L4,L3,L2
 * Away (X: 50-100, mirror across net): Net = V4,V3,V2 | Mid = V7,V8,V9 | Back = V5,V6,V1
 */
export function getVirtualZoneId(courtX: number, courtY: number): VirtualZoneId {
  const cx = Math.max(0, Math.min(99.9, courtX));
  const cy = Math.max(0, Math.min(99.9, courtY));
  const row = (cy < 33.34 ? 0 : cy < 66.67 ? 1 : 2) as 0 | 1 | 2;

  if (cx < 50) {
    const depth = (cx < 16.67 ? 0 : cx < 33.34 ? 1 : 2) as 0 | 1 | 2;
    const num = ZONE_NUM_GRID[depth][row];
    return `L${num}` as VirtualZoneId;
  }

  const depth = (cx < 66.67 ? 2 : cx < 83.34 ? 1 : 0) as 0 | 1 | 2;
  const num = ZONE_NUM_GRID[depth][row];
  return `V${num}` as VirtualZoneId;
}

export function getZoneBounds(zoneId: VirtualZoneId): {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
} {
  const isHome = zoneId.startsWith('L');
  const num = Number(zoneId.slice(1));
  const pos = ZONE_POS_BY_NUM[num] || { depth: 1, row: 1 };
  const stepX = 50 / 3;
  const stepY = 100 / 3;

  const x0 = isHome ? pos.depth * stepX : 50 + (2 - pos.depth) * stepX;
  const x1 = x0 + stepX;
  const y0 = pos.row * stepY;
  const y1 = y0 + stepY;
  return { x0, x1, y0, y1 };
}

export function getZoneMeta(
  sport: SportType,
  zoneId: VirtualZoneId,
): { depth: string; lane: string; shortDesc: string } {
  const num = Number(zoneId.slice(1));
  const pos = ZONE_POS_BY_NUM[num] || { depth: 1, row: 1 };
  const depth =
    sport === 'volleyball'
      ? pos.depth === 2
        ? 'Red'
        : pos.depth === 1
          ? 'Medio'
          : 'Fondo'
      : pos.depth === 2
        ? 'Centro'
        : pos.depth === 1
          ? 'Medio'
          : 'Área';
  const lane = pos.row === 0 ? 'Izq' : pos.row === 1 ? 'Cen' : 'Der';
  return { depth, lane, shortDesc: `${depth} ${lane}` };
}

export function getZoneDisplayName(sport: SportType, zoneId: VirtualZoneId): string {
  const sideLabel = zoneId.startsWith('L') ? 'Local' : 'Visita';
  const { shortDesc } = getZoneMeta(sport, zoneId);
  return `${zoneId} (${sideLabel} · ${shortDesc})`;
}

const HOME_FORMATION_SLOTS: Array<{ x: number; y: number; role: PlayerRole }> = [
  { x: 42, y: 20, role: 'attacker' },
  { x: 42, y: 50, role: 'setter_mid' },
  { x: 42, y: 80, role: 'attacker' },
  { x: 16, y: 22, role: 'defender' },
  { x: 14, y: 50, role: 'keeper_libero' },
  { x: 16, y: 78, role: 'defender' },
];

const AWAY_FORMATION_SLOTS: Array<{ x: number; y: number; role: PlayerRole }> = [
  { x: 58, y: 20, role: 'attacker' },
  { x: 58, y: 50, role: 'setter_mid' },
  { x: 58, y: 80, role: 'attacker' },
  { x: 84, y: 22, role: 'defender' },
  { x: 86, y: 50, role: 'keeper_libero' },
  { x: 84, y: 78, role: 'defender' },
];

/**
 * Ensures an active play tracks the complete 12-player tactical formation (6 Home + 6 Away).
 * Uses detected coordinates first, reconciles occluded teammates from the previous active frame,
 * and maps unoccupied formation slots cleanly so all 12 court positions remain accounted for.
 */
export function ensureTwelveActivePlayers(
  rawPlayers: Array<Omit<DetectedPlayer, 'id'>>,
  previousPlayers: DetectedPlayer[] = [],
  calibration?: CourtCalibration | null,
  hasBall = false,
): Array<Omit<DetectedPlayer, 'id'>> {
  if (rawPlayers.length === 0 && !hasBall) {
    return [];
  }

  const withCoords = rawPlayers.map((p) => {
    const projected = calibration
      ? projectVideoToCourt(calibration, p.videoX, p.videoY)
      : { x: clampPct(p.courtX), y: clampPct(p.courtY) };
    const courtX = calibration ? projected.x : clampPct(p.courtX);
    const courtY = calibration ? projected.y : clampPct(p.courtY);
    return {
      ...p,
      courtX,
      courtY,
      zoneId: p.zoneId ?? getVirtualZoneId(courtX, courtY),
      occluded: Boolean(p.occluded),
    };
  });

  const buildSide = (
    team: 'home' | 'away',
    defaultSlots: Array<{ x: number; y: number; role: PlayerRole }>,
  ): Array<Omit<DetectedPlayer, 'id'>> => {
    const detected = withCoords.filter((p) => p.team === team).slice(0, 6);
    if (detected.length >= 6) return detected;

    const result = [...detected];
    const usedJerseys = new Set(
      result.map((p) => p.jerseyNumber).filter((n) => n && n !== 'S/N'),
    );

    // 1. Carry forward briefly occluded players from previous active frame
    const prevCandidates = previousPlayers.filter((prev) => {
      if (prev.team !== team) return false;
      if (prev.jerseyNumber !== 'S/N' && usedJerseys.has(prev.jerseyNumber)) return false;
      const tooClose = result.some(
        (cur) => Math.hypot(cur.courtX - prev.courtX, cur.courtY - prev.courtY) < 7,
      );
      return !tooClose;
    });

    for (const prev of prevCandidates) {
      if (result.length >= 6) break;
      const cx = clampPct(prev.courtX);
      const cy = clampPct(prev.courtY);
      result.push({
        jerseyNumber: prev.jerseyNumber,
        team,
        role: prev.role,
        videoX: clampPct(prev.videoX),
        videoY: clampPct(prev.videoY),
        courtX: cx,
        courtY: cy,
        confidence: Math.max(45, Math.min(75, Math.round(prev.confidence * 0.8))),
        zoneId: getVirtualZoneId(cx, cy),
        occluded: true,
      });
      if (prev.jerseyNumber !== 'S/N') usedJerseys.add(prev.jerseyNumber);
    }

    // 2. Fill remaining occluded tactical court slots (up to 6 per side = 12 total)
    for (const slot of defaultSlots) {
      if (result.length >= 6) break;
      const occupied = result.some(
        (cur) => Math.hypot(cur.courtX - slot.x, cur.courtY - slot.y) < 12,
      );
      if (occupied) continue;
      const vidPt = calibration
        ? projectCourtToVideo(calibration, slot.x, slot.y)
        : { x: slot.x, y: slot.y };
      result.push({
        jerseyNumber: 'S/N',
        team,
        role: slot.role,
        videoX: clampPct(vidPt.x),
        videoY: clampPct(vidPt.y),
        courtX: slot.x,
        courtY: slot.y,
        confidence: 42,
        zoneId: getVirtualZoneId(slot.x, slot.y),
        occluded: true,
      });
    }

    // Final guarantee of 6 slots if spacing skipped one
    let idx = 0;
    while (result.length < 6 && idx < defaultSlots.length) {
      const slot = defaultSlots[idx++];
      const vidPt = calibration
        ? projectCourtToVideo(calibration, slot.x, slot.y)
        : { x: slot.x, y: slot.y };
      result.push({
        jerseyNumber: 'S/N',
        team,
        role: slot.role,
        videoX: clampPct(vidPt.x),
        videoY: clampPct(vidPt.y),
        courtX: slot.x,
        courtY: slot.y,
        confidence: 40,
        zoneId: getVirtualZoneId(slot.x, slot.y),
        occluded: true,
      });
    }

    return result;
  };

  return [
    ...buildSide('home', HOME_FORMATION_SLOTS),
    ...buildSide('away', AWAY_FORMATION_SLOTS),
  ];
}

export function reprojectEventWithCalibration(
  ev: AnalysisEvent,
  cal: CourtCalibration,
): AnalysisEvent {
  const reprojectedPlayers = ev.players.map((p) => {
    const pt = projectVideoToCourt(cal, p.videoX, p.videoY);
    return {
      ...p,
      courtX: pt.x,
      courtY: pt.y,
      zoneId: getVirtualZoneId(pt.x, pt.y),
    };
  });

  const ballPt = ev.ball.detected
    ? projectVideoToCourt(cal, ev.ball.videoX, ev.ball.videoY)
    : { x: ev.ball.courtX, y: ev.ball.courtY };

  return {
    ...ev,
    ball: {
      ...ev.ball,
      courtX: ev.ball.detected ? ballPt.x : ev.ball.courtX,
      courtY: ev.ball.detected ? ballPt.y : ev.ball.courtY,
      zoneId: ev.ball.detected ? getVirtualZoneId(ballPt.x, ballPt.y) : undefined,
    },
    players: reprojectedPlayers,
  };
}
