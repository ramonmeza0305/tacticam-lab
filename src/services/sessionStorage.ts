import type {
  ActionHighlight,
  AnalysisEvent,
  AnalysisSession,
  HeatPoint,
  JerseySummary,
  PeriodBreakdown,
  PeriodMarker,
  SportType,
  VirtualZoneId,
  ZoneActivityStat,
} from '../types/sports';
import {
  ALL_ZONE_IDS,
  getVirtualZoneId,
  getZoneDisplayName,
  getZoneMeta,
} from '../utils/courtGeometry';

const LOCAL_STORAGE_KEY = 'tacticam_sessions_v1';

export function loadLocalSessions(): AnalysisSession[] {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveLocalSession(session: AnalysisSession): AnalysisSession[] {
  const existing = loadLocalSessions();
  const idx = existing.findIndex((s) => s.id === session.id);
  const next = idx >= 0
    ? existing.map((s) => (s.id === session.id ? session : s))
    : [session, ...existing];
  const trimmed = next.slice(0, 40);
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(trimmed.slice(0, 10)));
    } catch {
      try {
        localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify([session]));
      } catch {
        // Ignore storage quota exhaustion so UI state still updates
      }
    }
  }
  return trimmed;
}

export function deleteLocalSession(sessionId: string): AnalysisSession[] {
  const next = loadLocalSessions().filter((s) => s.id !== sessionId);
  localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(next));
  return next;
}

export function getPeriodLabelForTime(
  sport: SportType,
  periods: PeriodMarker[] | undefined,
  timestampSec: number,
  durationSec = 0,
): string {
  if (periods && periods.length > 0) {
    const sorted = [...periods].sort((a, b) => a.startSec - b.startSec);
    let current = sorted[0].label;
    for (const marker of sorted) {
      if (timestampSec + 0.5 >= marker.startSec) {
        current = marker.label;
      }
    }
    return current;
  }

  if (durationSec >= 180) {
    if (sport === 'football') {
      return timestampSec >= durationSec * 0.5 ? '2T' : '1T';
    }
    if (durationSec >= 900) {
      const third = durationSec / 3;
      if (timestampSec >= third * 2) return 'Set 3';
      if (timestampSec >= third) return 'Set 2';
    } else if (timestampSec >= durationSec * 0.5) {
      return 'Set 2';
    }
  }
  return sport === 'football' ? '1T' : 'Set 1';
}

function getZoneLabel(sport: SportType, x: number, y: number): string {
  const zoneId = getVirtualZoneId(x, y);
  return getZoneDisplayName(sport, zoneId);
}

export function computeZoneBreakdown(
  events: AnalysisEvent[],
  sport: SportType,
): ZoneActivityStat[] {
  const counts = new Map<
    VirtualZoneId,
    { playerAppearances: number; attackCount: number; defenseCount: number; ballTouches: number }
  >();
  for (const id of ALL_ZONE_IDS) {
    counts.set(id, { playerAppearances: 0, attackCount: 0, defenseCount: 0, ballTouches: 0 });
  }

  let totalTouches = 0;
  for (const ev of events) {
    for (const p of ev.players) {
      const z = p.zoneId || getVirtualZoneId(p.courtX, p.courtY);
      const entry = counts.get(z);
      if (!entry) continue;
      entry.playerAppearances += 1;
      if (ev.tacticalPhase === 'attack') entry.attackCount += 1;
      else if (ev.tacticalPhase === 'defense') entry.defenseCount += 1;
      totalTouches += 1;
    }
    if (ev.ball?.detected) {
      const bz = ev.ball.zoneId || getVirtualZoneId(ev.ball.courtX, ev.ball.courtY);
      const entry = counts.get(bz);
      if (entry) {
        entry.ballTouches += 1;
        totalTouches += 1;
      }
    }
  }

  const denom = Math.max(1, totalTouches);
  return ALL_ZONE_IDS.map((zoneId) => {
    const c = counts.get(zoneId)!;
    const isHome = zoneId.startsWith('L');
    const { shortDesc } = getZoneMeta(sport, zoneId);
    return {
      zoneId,
      half: isHome ? 'home' : 'away',
      label: zoneId,
      shortDesc,
      playerAppearances: c.playerAppearances,
      attackCount: c.attackCount,
      defenseCount: c.defenseCount,
      ballTouches: c.ballTouches,
      sharePct: Math.round(((c.playerAppearances + c.ballTouches) / denom) * 100),
    };
  });
}

export function computeJerseyRoster(
  session: AnalysisSession,
  eventsOverride?: AnalysisEvent[],
): JerseySummary[] {
  const sourceEvents = eventsOverride ?? session.events;
  const map = new Map<string, {
    team: 'home' | 'away';
    appearances: number;
    attackActions: number;
    defenseActions: number;
    passes: number;
    shotsSpikes: number;
    servesKicks: number;
    blocksTackles: number;
    confidenceSum: number;
    roles: Record<string, number>;
    sumX: number;
    sumY: number;
  }>();

  for (const ev of sourceEvents) {
    let closestPlayerKey = '';
    let closestDist = Infinity;
    if (ev.ball?.detected) {
      for (const player of ev.players) {
        const d = Math.hypot(player.courtX - ev.ball.courtX, player.courtY - ev.ball.courtY);
        if (d < closestDist) {
          closestDist = d;
          closestPlayerKey = `${player.team}_${player.jerseyNumber}`;
        }
      }
    }

    for (const player of ev.players) {
      const key = `${player.team}_${player.jerseyNumber}`;
      const curr = map.get(key) || {
        team: player.team,
        appearances: 0,
        attackActions: 0,
        defenseActions: 0,
        passes: 0,
        shotsSpikes: 0,
        servesKicks: 0,
        blocksTackles: 0,
        confidenceSum: 0,
        roles: {},
        sumX: 0,
        sumY: 0,
      };
      curr.appearances += 1;
      if (ev.tacticalPhase === 'attack') curr.attackActions += 1;
      if (ev.tacticalPhase === 'defense') curr.defenseActions += 1;
      curr.confidenceSum += Number(player.confidence) || 70;
      curr.roles[player.role] = (curr.roles[player.role] || 0) + 1;
      curr.sumX += player.courtX;
      curr.sumY += player.courtY;

      const isBallActor =
        ev.ball?.detected &&
        (key === closestPlayerKey || closestDist <= 20) &&
        ev.ball.actionType !== 'unknown';
      if (isBallActor) {
        if (ev.ball.actionType === 'pass' || ev.ball.actionType === 'dribble_carry') {
          curr.passes += 1;
        } else if (ev.ball.actionType === 'shot_spike') {
          curr.shotsSpikes += 1;
        } else if (ev.ball.actionType === 'serve_kick') {
          curr.servesKicks += 1;
        } else if (ev.ball.actionType === 'block_tackle') {
          curr.blocksTackles += 1;
        }
      }

      map.set(key, curr);
    }
  }

  const roster: JerseySummary[] = [];
  for (const [key, val] of map.entries()) {
    const jerseyNumber = key.split('_').slice(1).join('_');
    const topRole = Object.entries(val.roles).sort((a, b) => b[1] - a[1])[0]?.[0] || 'attacker';
    const avgCourtX = Math.round((val.sumX / val.appearances) * 10) / 10;
    const avgCourtY = Math.round((val.sumY / val.appearances) * 10) / 10;
    roster.push({
      jerseyNumber,
      team: val.team,
      appearances: val.appearances,
      attackActions: val.attackActions,
      defenseActions: val.defenseActions,
      passes: val.passes,
      shotsSpikes: val.shotsSpikes,
      servesKicks: val.servesKicks,
      blocksTackles: val.blocksTackles,
      avgConfidence: Math.round(val.confidenceSum / val.appearances),
      topZoneLabel: getZoneLabel(session.sport, avgCourtX, avgCourtY),
      primaryRole: topRole as JerseySummary['primaryRole'],
      avgCourtX,
      avgCourtY,
    });
  }

  return roster.sort((a, b) => b.appearances - a.appearances);
}

const ACTION_HIGHLIGHT_LABELS: Record<string, string> = {
  shot_spike: 'Remate / Tiro clave',
  serve_kick: 'Saque / Balón parado',
  block_tackle: 'Bloqueo / Corte',
  pass: 'Secuencia de pase',
  dribble_carry: 'Conducción / Ataque',
  unknown: 'Pico de acción',
};

export function computeActionHighlights(events: AnalysisEvent[]): ActionHighlight[] {
  if (events.length === 0) return [];

  const scored = events.map((ev) => {
    const motion = typeof ev.motionScore === 'number' ? ev.motionScore : 35;
    const ballBonus = ev.ball?.detected ? 16 : 0;
    const actionBonus =
      ev.ball?.actionType === 'shot_spike'
        ? 30
        : ev.ball?.actionType === 'block_tackle' || ev.ball?.actionType === 'serve_kick'
          ? 22
          : ev.ball?.actionType === 'pass' || ev.ball?.actionType === 'dribble_carry'
            ? 10
            : 0;
    const phaseBonus = ev.tacticalPhase === 'attack' ? 12 : ev.tacticalPhase === 'set_piece' ? 10 : 4;
    const score = Math.min(100, Math.round(motion * 0.55 + ballBonus + actionBonus + phaseBonus));
    const jerseys = ev.players
      .map((p) => p.jerseyNumber)
      .filter((n) => n && n !== 'S/N')
      .slice(0, 4);

    return {
      eventId: ev.id,
      timestampSec: ev.timestampSec,
      label:
        ev.ball?.detected && ev.ball.actionType !== 'unknown'
          ? ACTION_HIGHLIGHT_LABELS[ev.ball.actionType] || 'Pico de acción'
          : ev.tacticalPhase === 'attack'
            ? 'Jugada ofensiva'
            : ev.tacticalPhase === 'defense'
              ? 'Acción defensiva'
              : 'Transición rápida',
      score,
      phase: ev.tacticalPhase,
      periodLabel: ev.periodLabel,
      jerseyNumbers: jerseys,
    };
  });

  const ranked = [...scored].sort((a, b) => b.score - a.score);
  const picked: ActionHighlight[] = [];
  for (const item of ranked) {
    if (picked.length >= 10) break;
    if (picked.some((p) => Math.abs(p.timestampSec - item.timestampSec) < 2.5)) continue;
    if (item.score >= 45 || picked.length < 3) {
      picked.push(item);
    }
  }

  return picked.sort((a, b) => a.timestampSec - b.timestampSec);
}

export function computePeriodBreakdown(session: AnalysisSession): PeriodBreakdown[] {
  if (session.events.length === 0) return [];
  const highlights = new Set(computeActionHighlights(session.events).map((h) => h.eventId));
  const groups = new Map<string, AnalysisEvent[]>();

  for (const ev of session.events) {
    const label =
      ev.periodLabel ||
      getPeriodLabelForTime(session.sport, session.periods, ev.timestampSec, session.durationSec);
    const list = groups.get(label) || [];
    list.push(ev);
    groups.set(label, list);
  }

  const result: PeriodBreakdown[] = [];
  for (const [label, list] of groups.entries()) {
    const total = list.length || 1;
    const atk = list.filter((e) => e.tacticalPhase === 'attack').length;
    const def = list.filter((e) => e.tacticalPhase === 'defense').length;
    const jerseyCounts = new Map<string, number>();
    let highCount = 0;
    let minStart = Infinity;

    for (const ev of list) {
      if (ev.timestampSec < minStart) minStart = ev.timestampSec;
      if (highlights.has(ev.id)) highCount += 1;
      for (const p of ev.players) {
        if (p.jerseyNumber && p.jerseyNumber !== 'S/N') {
          jerseyCounts.set(p.jerseyNumber, (jerseyCounts.get(p.jerseyNumber) || 0) + 1);
        }
      }
    }

    const topJerseys = Array.from(jerseyCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([num]) => `#${num}`);

    result.push({
      label,
      eventCount: list.length,
      attackPct: Math.round((atk / total) * 100),
      defensePct: Math.round((def / total) * 100),
      activeHighlightCount: highCount,
      topJerseys,
      startSec: Number.isFinite(minStart) ? minStart : 0,
    });
  }

  return result.sort((a, b) => a.startSec - b.startSec);
}

export function consolidateHeatPoints(points: HeatPoint[], maxPoints = 800): HeatPoint[] {
  if (points.length <= maxPoints) return points;
  const keepRecent = Math.floor(maxPoints * 0.45);
  const older = points.slice(0, points.length - keepRecent);
  const recent = points.slice(-keepRecent);

  const buckets = new Map<string, { sumCX: number; sumCY: number; sumVX: number; sumVY: number; maxInt: number; count: number; phase: HeatPoint['phase']; jerseyNumber: string }>();
  for (const pt of older) {
    const gx = Math.floor(Math.max(0, Math.min(99, pt.courtX)) / 5);
    const gy = Math.floor(Math.max(0, Math.min(99, pt.courtY)) / 8.5);
    const key = `${gx}_${gy}_${pt.phase}_${pt.jerseyNumber}`;
    const curr = buckets.get(key) || {
      sumCX: 0,
      sumCY: 0,
      sumVX: 0,
      sumVY: 0,
      maxInt: 0,
      count: 0,
      phase: pt.phase,
      jerseyNumber: pt.jerseyNumber,
    };
    curr.sumCX += pt.courtX;
    curr.sumCY += pt.courtY;
    curr.sumVX += pt.videoX;
    curr.sumVY += pt.videoY;
    curr.maxInt = Math.max(curr.maxInt, pt.intensity);
    curr.count += 1;
    buckets.set(key, curr);
  }

  const mergedOlder: HeatPoint[] = Array.from(buckets.values()).map((b) => ({
    courtX: Math.round((b.sumCX / b.count) * 10) / 10,
    courtY: Math.round((b.sumCY / b.count) * 10) / 10,
    videoX: Math.round((b.sumVX / b.count) * 10) / 10,
    videoY: Math.round((b.sumVY / b.count) * 10) / 10,
    intensity: Math.min(1, b.maxInt + Math.min(0.2, b.count * 0.04)),
    phase: b.phase,
    jerseyNumber: b.jerseyNumber,
  }));

  const maxOlderAllowed = maxPoints - recent.length;
  return [...mergedOlder.slice(-maxOlderAllowed), ...recent];
}

export function exportSessionJson(session: AnalysisSession): void {
  const blob = new Blob([JSON.stringify(session, null, 2)], { type: 'application/json' });
  triggerDownload(blob, `${slugify(session.title)}_reporte.json`);
}

export function exportSessionCsv(session: AnalysisSession): void {
  const headers = [
    'Tiempo_s',
    'Periodo',
    'Modo_Origen',
    'Movimiento_%',
    'Fase_Tactica',
    'Equipo_Atacante',
    'Confianza_%',
    'Balon_Detectado',
    'Zona_Balon',
    'Accion_Balon',
    'Jugadores_Activos',
    'Dorsales_y_Zonas',
    'Nota_Tactica',
  ];

  const rows = session.events.map((ev) => {
    const dorsales = ev.players
      .map((p) => {
        const z = p.zoneId || getVirtualZoneId(p.courtX, p.courtY);
        return `#${p.jerseyNumber}(${p.team === 'home' ? 'Loc' : 'Vis'}:${z})`;
      })
      .join(' | ');
    const ballZone = ev.ball?.detected
      ? ev.ball.zoneId || getVirtualZoneId(ev.ball.courtX, ev.ball.courtY)
      : '';
    return [
      ev.timestampSec.toFixed(1),
      `"${(ev.periodLabel || '').replace(/"/g, '""')}"`,
      ev.sourceKind || 'frame',
      String(ev.motionScore ?? ''),
      ev.tacticalPhase,
      ev.attackingTeam,
      String(ev.phaseConfidence),
      ev.ball.detected ? 'Si' : 'No',
      ballZone,
      ev.ball.actionType,
      String(ev.players.length),
      `"${dorsales.replace(/"/g, '""')}"`,
      `"${ev.tacticalNote.replace(/"/g, '""')}"`,
    ].join(',');
  });

  const csv = [headers.join(','), ...rows].join('\n');
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  triggerDownload(blob, `${slugify(session.title)}_eventos.csv`);
}

export function exportCanvasPng(canvas: HTMLCanvasElement | null, title: string): void {
  if (!canvas) return;
  canvas.toBlob((blob) => {
    if (!blob) return;
    triggerDownload(blob, `${slugify(title)}_mapa_calor.png`);
  }, 'image/png');
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function slugify(str: string): string {
  return (str || 'sesion_tactica')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}
