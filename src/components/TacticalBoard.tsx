import React, { useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Users } from 'lucide-react';
import type {
  AnalysisEvent,
  BallDetection,
  DetectedPlayer,
  HeatPoint,
  OverlayVisibility,
  SportType,
  TrajectorySegment,
  VirtualZoneId,
  ZoneActivityStat,
} from '../types/sports';
import { exportCanvasPng } from '../services/sessionStorage';
import {
  ALL_ZONE_IDS,
  getVirtualZoneId,
  getZoneBounds,
} from '../utils/courtGeometry';

interface TacticalBoardProps {
  sport: SportType;
  heatPoints: HeatPoint[];
  trajectories: TrajectorySegment[];
  players: DetectedPlayer[];
  ball?: BallDetection | null;
  activeEvent?: AnalysisEvent | null;
  previousEvent?: AnalysisEvent | null;
  events?: AnalysisEvent[];
  eventsCount?: number;
  attackPct?: number;
  defensePct?: number;
  overlays: OverlayVisibility;
  selectedJersey: string | null;
  onSelectJersey: (jersey: string | null) => void;
  selectedZone?: VirtualZoneId | null;
  onSelectZone?: (zone: VirtualZoneId | null) => void;
  zoneStats?: ZoneActivityStat[];
  onStepEvent?: (direction: -1 | 1) => void;
  sessionTitle: string;
  periodsAvailable?: string[];
  selectedPeriod?: string;
  onSelectPeriod?: (period: string) => void;
}

export interface TacticalBoardHandle {
  exportPng: () => void;
}

const PHASE_TEXT: Record<AnalysisEvent['tacticalPhase'], string> = {
  attack: 'Ataque',
  defense: 'Defensa',
  transition: 'Transición',
  set_piece: 'Balón parado / Saque',
};

const ACTION_SHORT: Record<BallDetection['actionType'], string> = {
  pass: 'Pase',
  shot_spike: 'Remate / Tiro',
  serve_kick: 'Saque',
  block_tackle: 'Bloqueo / Corte',
  dribble_carry: 'Conducción',
  unknown: 'En juego',
};

const ROLE_SHORT: Record<DetectedPlayer['role'], string> = {
  attacker: 'Atq',
  defender: 'Def',
  setter_mid: 'Arm/Med',
  keeper_libero: 'Lib/Por',
};

export const TacticalBoard = React.forwardRef<TacticalBoardHandle, TacticalBoardProps>(
  function TacticalBoard(
    {
      sport,
      heatPoints,
      trajectories,
      players,
      ball = null,
      activeEvent = null,
      previousEvent = null,
      events = [],
      eventsCount = 0,
      attackPct = 0,
      defensePct = 0,
      overlays,
      selectedJersey,
      onSelectJersey,
      selectedZone = null,
      onSelectZone,
      zoneStats = [],
      onStepEvent,
      sessionTitle,
      periodsAvailable = [],
      selectedPeriod = 'all',
      onSelectPeriod,
    },
    ref,
  ) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const [phaseFilter, setPhaseFilter] = useState<'all' | 'attack' | 'defense'>('all');
    const [viewScope, setViewScope] = useState<'all' | 'current'>('all');

    const width = 900;
    const height = sport === 'volleyball' ? 450 : 540;

    const scopedEvents = useMemo(() => {
      if (viewScope === 'current' && activeEvent) {
        return [activeEvent];
      }
      if (selectedPeriod !== 'all') {
        return events.filter((e) => e.periodLabel === selectedPeriod);
      }
      return events;
    }, [activeEvent, events, selectedPeriod, viewScope]);

    const scopedHeatPoints = useMemo(() => {
      if (viewScope === 'current' && activeEvent) {
        const derivedPhase: 'attack' | 'defense' =
          activeEvent.tacticalPhase === 'defense' ? 'defense' : 'attack';
        const pts: HeatPoint[] = activeEvent.players.map((p) => ({
          courtX: p.courtX,
          courtY: p.courtY,
          videoX: p.videoX,
          videoY: p.videoY,
          intensity: Math.max(0.5, Math.min(1, p.confidence / 100)),
          phase: derivedPhase,
          jerseyNumber: p.jerseyNumber,
        }));
        if (activeEvent.ball.detected) {
          pts.push({
            courtX: activeEvent.ball.courtX,
            courtY: activeEvent.ball.courtY,
            videoX: activeEvent.ball.videoX,
            videoY: activeEvent.ball.videoY,
            intensity: 0.95,
            phase: derivedPhase,
            jerseyNumber: 'BAL',
          });
        }
        return pts;
      }
      if (selectedPeriod !== 'all' && scopedEvents.length > 0) {
        const derived: HeatPoint[] = [];
        for (const ev of scopedEvents) {
          const ph: 'attack' | 'defense' = ev.tacticalPhase === 'defense' ? 'defense' : 'attack';
          for (const p of ev.players) {
            derived.push({
              courtX: p.courtX,
              courtY: p.courtY,
              videoX: p.videoX,
              videoY: p.videoY,
              intensity: Math.max(0.45, Math.min(0.95, p.confidence / 100)),
              phase: ph,
              jerseyNumber: p.jerseyNumber,
            });
          }
          if (ev.ball.detected) {
            derived.push({
              courtX: ev.ball.courtX,
              courtY: ev.ball.courtY,
              videoX: ev.ball.videoX,
              videoY: ev.ball.videoY,
              intensity: 0.9,
              phase: ph,
              jerseyNumber: 'BAL',
            });
          }
        }
        return derived;
      }
      return heatPoints;
    }, [activeEvent, heatPoints, scopedEvents, selectedPeriod, viewScope]);

    const scopedTrajectories = useMemo(() => {
      if (viewScope === 'current' && activeEvent) {
        const around = trajectories.filter(
          (t) => Math.abs(t.timestampSec - activeEvent.timestampSec) <= 3.5,
        );
        return around.length > 0 ? around : trajectories.slice(-12);
      }
      if (selectedPeriod !== 'all' && scopedEvents.length > 0) {
        const minTs = scopedEvents[0].timestampSec - 0.5;
        const maxTs = scopedEvents[scopedEvents.length - 1].timestampSec + 0.5;
        return trajectories.filter((t) => t.timestampSec >= minTs && t.timestampSec <= maxTs);
      }
      return trajectories;
    }, [activeEvent, scopedEvents, selectedPeriod, trajectories, viewScope]);

    const filteredHeat = scopedHeatPoints.filter((hp) => {
      if (phaseFilter !== 'all' && hp.phase !== phaseFilter) return false;
      if (selectedJersey && hp.jerseyNumber !== selectedJersey) return false;
      if (selectedZone && getVirtualZoneId(hp.courtX, hp.courtY) !== selectedZone) return false;
      return true;
    });

    const filteredTrajectories = scopedTrajectories.filter((tr) => {
      if (phaseFilter === 'attack' && tr.kind === 'defense_shift') return false;
      if (phaseFilter === 'defense' && tr.kind === 'attack_run') return false;
      if (selectedJersey && tr.jerseyNumber !== selectedJersey) return false;
      if (
        selectedZone &&
        getVirtualZoneId(tr.courtFromX, tr.courtFromY) !== selectedZone &&
        getVirtualZoneId(tr.courtToX, tr.courtToY) !== selectedZone
      ) {
        return false;
      }
      return true;
    });

    const continuousBallPoints = useMemo(() => {
      if (selectedJersey) return [];
      const source =
        viewScope === 'current' && activeEvent
          ? events.filter(
              (e) => Math.abs(e.timestampSec - activeEvent.timestampSec) <= 8 && e.ball?.detected,
            )
          : scopedEvents.filter((e) => e.ball?.detected);
      return source.slice(-36).map((e) => ({
        x: e.ball.courtX,
        y: e.ball.courtY,
        ts: e.timestampSec,
      }));
    }, [activeEvent, events, scopedEvents, selectedJersey, viewScope]);

    const filteredPlayers = players.filter((p) => {
      if (selectedJersey && p.jerseyNumber !== selectedJersey) return false;
      if (selectedZone) {
        const z = p.zoneId || getVirtualZoneId(p.courtX, p.courtY);
        if (z !== selectedZone) return false;
      }
      return true;
    });

    const showBall = Boolean(ball?.detected) && !selectedJersey;

    const currentEventIndex = useMemo(() => {
      if (!activeEvent || events.length === 0) return -1;
      return events.findIndex((e) => e.id === activeEvent.id);
    }, [activeEvent, events]);

    // Quick-lookup map of each player's previous zone for instant movement delta readout
    const prevZoneByPlayer = useMemo(() => {
      const map = new Map<string, VirtualZoneId>();
      if (!previousEvent) return map;
      for (const p of previousEvent.players) {
        const z = p.zoneId || getVirtualZoneId(p.courtX, p.courtY);
        if (p.jerseyNumber && p.jerseyNumber !== 'S/N') {
          map.set(`${p.team}_${p.jerseyNumber}`, z);
        }
      }
      return map;
    }, [previousEvent]);

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.clearRect(0, 0, width, height);
      drawCourtBackground(ctx, sport, width, height);

      if (overlays.zones) {
        drawVirtualZonesLayer(ctx, width, height, zoneStats, selectedZone);
      }

      if (overlays.heatmap && filteredHeat.length > 0) {
        drawHeatmapLayer(ctx, filteredHeat, width, height);
      }

      if (overlays.trajectories && continuousBallPoints.length >= 2) {
        drawContinuousBallPath(ctx, continuousBallPoints, width, height);
      }

      if (overlays.trajectories && filteredTrajectories.length > 0) {
        drawTrajectoriesCanvas(ctx, filteredTrajectories, width, height);
      }

      if (overlays.players && filteredPlayers.length > 0) {
        drawPlayersCanvas(ctx, filteredPlayers, width, height, selectedJersey);
      }

      if (showBall && ball) {
        drawBallCanvas(ctx, ball, width, height);
      }
    }, [
      sport,
      width,
      height,
      overlays,
      zoneStats,
      selectedZone,
      filteredHeat,
      filteredTrajectories,
      continuousBallPoints,
      filteredPlayers,
      selectedJersey,
      showBall,
      ball,
    ]);

    useImperativeHandle(ref, () => ({
      exportPng: () => exportCanvasPng(canvasRef.current, sessionTitle),
    }));

    const hasAnyVisibleLayers =
      filteredHeat.length > 0 ||
      filteredTrajectories.length > 0 ||
      continuousBallPoints.length >= 2 ||
      filteredPlayers.length > 0 ||
      showBall;

    const homeRosterInstant = useMemo(
      () => players.filter((p) => p.team === 'home').slice(0, 6),
      [players],
    );
    const awayRosterInstant = useMemo(
      () => players.filter((p) => p.team === 'away').slice(0, 6),
      [players],
    );

    const ballZone = ball?.detected
      ? ball.zoneId || getVirtualZoneId(ball.courtX, ball.courtY)
      : null;

    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 flex flex-col gap-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Tablero Táctico 2D ({sport === 'volleyball' ? 'Voleibol 9×18 m' : 'Fútbol'})
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {eventsCount} cuadros · {players.length}/12 jugadores activos · 18 zonas (9×2)
              {selectedJersey ? ` · Dorsal #${selectedJersey}` : ''}
              {selectedZone ? ` · Zona ${selectedZone}` : ''}
              {selectedPeriod !== 'all' ? ` · ${selectedPeriod}` : ''}
            </p>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(['all', 'current'] as const).map((sc) => (
                <button
                  key={sc}
                  type="button"
                  onClick={() => setViewScope(sc)}
                  className={`px-2.5 py-1 min-h-[32px] text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    viewScope === sc
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {sc === 'all' ? 'Acumulado' : 'Jugada actual'}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(['all', 'attack', 'defense'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setPhaseFilter(tab)}
                  className={`px-2.5 py-1 min-h-[32px] text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    phaseFilter === tab
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab === 'all' ? 'Todas' : tab === 'attack' ? 'Ataque' : 'Defensa'}
                </button>
              ))}
            </div>

            {periodsAvailable.length > 1 && onSelectPeriod && (
              <select
                value={selectedPeriod}
                onChange={(e) => onSelectPeriod(e.target.value)}
                aria-label="Filtrar tablero por set o tiempo"
                className="min-h-[36px] px-2.5 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-700"
              >
                <option value="all">Todos los períodos</option>
                {periodsAvailable.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={() => exportCanvasPng(canvasRef.current, sessionTitle)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>PNG</span>
            </button>
          </div>
        </div>

        {/* Active Frame / Quick Play Readout with Instant Prev/Next Stepper */}
        {eventsCount > 0 && activeEvent ? (
          <div className="px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 font-medium text-slate-900">
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {formatClock(activeEvent.timestampSec)}
                </span>
                <span className="text-slate-300" aria-hidden="true">·</span>
                <span
                  className={
                    activeEvent.tacticalPhase === 'attack'
                      ? 'text-emerald-700'
                      : activeEvent.tacticalPhase === 'defense'
                        ? 'text-blue-700'
                        : 'text-amber-700'
                  }
                >
                  {PHASE_TEXT[activeEvent.tacticalPhase]}
                </span>
                {activeEvent.periodLabel && (
                  <>
                    <span className="text-slate-300" aria-hidden="true">·</span>
                    <span className="font-mono text-slate-700">{activeEvent.periodLabel}</span>
                  </>
                )}
                {ballZone && ball && (
                  <>
                    <span className="text-slate-300" aria-hidden="true">·</span>
                    <span className="text-amber-700 font-mono">
                      Balón {ballZone} ({ACTION_SHORT[ball.actionType]})
                    </span>
                  </>
                )}
                <span className="text-slate-300" aria-hidden="true">·</span>
                <span className="font-mono text-slate-500 tabular-nums">
                  Atq {attackPct}% / Def {defensePct}%
                </span>
              </div>

              {onStepEvent && events.length > 1 && (
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={currentEventIndex <= 0}
                    onClick={() => onStepEvent(-1)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[34px] text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-100 disabled:opacity-40 whitespace-nowrap"
                    aria-label="Jugada anterior"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>Ant</span>
                  </button>
                  <span className="font-mono text-[11px] text-slate-500 px-1.5 tabular-nums">
                    {currentEventIndex >= 0 ? `${currentEventIndex + 1}/${events.length}` : ''}
                  </span>
                  <button
                    type="button"
                    disabled={currentEventIndex >= events.length - 1}
                    onClick={() => onStepEvent(1)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[34px] text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-100 disabled:opacity-40 whitespace-nowrap"
                    aria-label="Siguiente jugada"
                  >
                    <span>Sig</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
            <p className="text-slate-600 leading-relaxed">{activeEvent.tacticalNote}</p>
          </div>
        ) : (
          <div className="px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-500">
            Activa Auto-análisis al reproducir o Escaneo inteligente para proyectar los 12 jugadores y las 18 zonas virtuales.
          </div>
        )}

        {/* 2D Court Canvas with Clickable 9+9 Virtual Zones & 12 Players */}
        <div className="relative w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
          <canvas
            ref={canvasRef}
            width={width}
            height={height}
            className="w-full h-auto block"
          />

          {/* Interactive Clickable 18 Virtual Zones Overlay */}
          {overlays.zones &&
            onSelectZone &&
            ALL_ZONE_IDS.map((zId) => {
              const b = getZoneBounds(zId);
              const leftPct = (toBoardPx(b.x0, width) / width) * 100;
              const rightPct = (toBoardPx(b.x1, width) / width) * 100;
              const topPct = (toBoardPx(b.y0, height) / height) * 100;
              const bottomPct = (toBoardPx(b.y1, height) / height) * 100;
              return (
                <button
                  key={zId}
                  type="button"
                  onClick={() => onSelectZone(selectedZone === zId ? null : zId)}
                  style={{
                    left: `${leftPct}%`,
                    top: `${topPct}%`,
                    width: `${rightPct - leftPct}%`,
                    height: `${bottomPct - topPct}%`,
                  }}
                  title={`Filtrar zona ${zId}`}
                  aria-label={`Filtrar por zona virtual ${zId}`}
                  className="absolute bg-transparent hover:bg-blue-500/5 focus-visible:outline-2 focus-visible:outline-blue-700 cursor-pointer"
                />
              );
            })}

          {eventsCount > 0 && !hasAnyVisibleLayers && (
            <div className="absolute inset-x-4 bottom-3 bg-white/95 backdrop-blur-sm border border-slate-200 rounded-lg px-3 py-2 text-xs text-slate-700 text-center pointer-events-none">
              {selectedJersey || selectedZone || phaseFilter !== 'all' || selectedPeriod !== 'all'
                ? 'No hay marcas para el filtro actual. Prueba limpiar dorsal, zona o período.'
                : 'Los fotogramas se registraron, pero no hubo jugadores ni balón visibles en este encuadre.'}
            </div>
          )}

          {overlays.players &&
            filteredPlayers.map((p) => (
              <button
                key={p.id}
                type="button"
                title={`Dorsal #${p.jerseyNumber} (${p.team === 'home' ? 'Local' : 'Visita'}) · ${p.zoneId || getVirtualZoneId(p.courtX, p.courtY)}`}
                onClick={() =>
                  onSelectJersey(selectedJersey === p.jerseyNumber ? null : p.jerseyNumber)
                }
                style={{
                  left: `${(toBoardPx(p.courtX, width) / width) * 100}%`,
                  top: `${(toBoardPx(p.courtY, height) / height) * 100}%`,
                }}
                className="absolute -translate-x-1/2 -translate-y-1/2 w-8 h-8 rounded-full focus-visible:outline-2 focus-visible:outline-blue-700 cursor-pointer bg-transparent z-10"
                aria-label={`Filtrar por dorsal ${p.jerseyNumber}`}
              />
            ))}
        </div>

        {/* Quick 12-Player Instant Movement & Zone Inspector */}
        {players.length > 0 && (
          <div className="border-t border-slate-100 pt-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900">
                <Users className="w-3.5 h-3.5 text-blue-700" />
                <span>Ficha rápida · 12 jugadores en cancha</span>
              </span>
              <span className="text-[11px] text-slate-500 tabular-nums">
                Local ({homeRosterInstant.length}/6) · Visita ({awayRosterInstant.length}/6)
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {(
                [
                  { label: 'Local (Red 4-3-2 · Med 7-8-9 · Fon 5-6-1)', items: homeRosterInstant, team: 'home' as const },
                  { label: 'Visita · Espejo (Red 4-3-2 · Med 7-8-9 · Fon 5-6-1)', items: awayRosterInstant, team: 'away' as const },
                ]
              ).map((group) => (
                <div
                  key={group.team}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 space-y-1.5"
                >
                  <p
                    className={`text-[11px] font-semibold ${
                      group.team === 'home' ? 'text-blue-800' : 'text-red-800'
                    }`}
                  >
                    {group.label}
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {group.items.map((p) => {
                      const currZ = p.zoneId || getVirtualZoneId(p.courtX, p.courtY);
                      const prevZ =
                        p.jerseyNumber !== 'S/N'
                          ? prevZoneByPlayer.get(`${p.team}_${p.jerseyNumber}`)
                          : undefined;
                      const moved = prevZ && prevZ !== currZ;
                      const isSel = selectedJersey === p.jerseyNumber && p.jerseyNumber !== 'S/N';
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() =>
                            p.jerseyNumber !== 'S/N' &&
                            onSelectJersey(isSel ? null : p.jerseyNumber)
                          }
                          className={`text-left px-2 py-1.5 min-h-[36px] rounded-lg border text-[11px] transition-colors flex items-center justify-between gap-1 ${
                            isSel
                              ? 'bg-blue-100 border-blue-400 text-slate-900'
                              : 'bg-white border-slate-200 hover:bg-slate-100 text-slate-700'
                          }`}
                        >
                          <span className="font-mono font-semibold truncate tabular-nums">
                            #{p.jerseyNumber}
                            <span className="font-sans font-normal text-slate-500 ml-1">
                              {ROLE_SHORT[p.role]}
                            </span>
                          </span>
                          <span className="font-mono text-[10px] text-slate-600 shrink-0 tabular-nums">
                            {moved ? `${prevZ}→${currZ}` : currZ}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
          <div className="flex flex-wrap items-center gap-4">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-emerald-600 inline-block" />
              Ataque
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-blue-600 inline-block" />
              Defensa
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-amber-500 inline-block" />
              Estela balón
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full border border-dashed border-slate-500 inline-block" />
              Seguimiento continuo
            </span>
          </div>
          <div className="flex items-center gap-3">
            {selectedZone && onSelectZone && (
              <button
                type="button"
                onClick={() => onSelectZone(null)}
                className="text-blue-700 hover:underline font-medium whitespace-nowrap"
              >
                Limpiar zona {selectedZone}
              </button>
            )}
            {selectedJersey && (
              <button
                type="button"
                onClick={() => onSelectJersey(null)}
                className="text-blue-700 hover:underline font-medium whitespace-nowrap"
              >
                Mostrar todos los dorsales
              </button>
            )}
          </div>
        </div>
      </div>
    );
  },
);

function formatClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function drawCourtBackground(
  ctx: CanvasRenderingContext2D,
  sport: SportType,
  w: number,
  h: number,
) {
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);

  const pad = 36;
  const cw = w - pad * 2;
  const ch = h - pad * 2;

  ctx.fillStyle = sport === 'volleyball' ? '#FFFBEB' : '#F0FDF4';
  ctx.fillRect(pad, pad, cw, ch);

  ctx.strokeStyle = '#94A3B8';
  ctx.lineWidth = 2;
  ctx.strokeRect(pad, pad, cw, ch);

  if (sport === 'volleyball') {
    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(w / 2, pad - 10);
    ctx.lineTo(w / 2, h - pad + 10);
    ctx.stroke();

    const offset3m = cw / 6;
    ctx.strokeStyle = '#94A3B8';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(w / 2 - offset3m, pad);
    ctx.lineTo(w / 2 - offset3m, h - pad);
    ctx.moveTo(w / 2 + offset3m, pad);
    ctx.lineTo(w / 2 + offset3m, h - pad);
    ctx.stroke();
  } else {
    ctx.strokeStyle = '#64748B';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(w / 2, pad);
    ctx.lineTo(w / 2, h - pad);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(w / 2, h / 2, ch * 0.16, 0, Math.PI * 2);
    ctx.stroke();

    const boxW = cw * 0.15;
    const boxH = ch * 0.56;
    ctx.strokeRect(pad, h / 2 - boxH / 2, boxW, boxH);
    ctx.strokeRect(w - pad - boxW, h / 2 - boxH / 2, boxW, boxH);

    const smallW = cw * 0.055;
    const smallH = ch * 0.26;
    ctx.strokeRect(pad, h / 2 - smallH / 2, smallW, smallH);
    ctx.strokeRect(w - pad - smallW, h / 2 - smallH / 2, smallW, smallH);
  }
}

function drawVirtualZonesLayer(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  zoneStats: ZoneActivityStat[],
  selectedZone: VirtualZoneId | null,
) {
  ctx.save();
  const statMap = new Map(zoneStats.map((z) => [z.zoneId, z]));

  for (const zId of ALL_ZONE_IDS) {
    const b = getZoneBounds(zId);
    const x1 = toBoardPx(b.x0, w);
    const x2 = toBoardPx(b.x1, w);
    const y1 = toBoardPx(b.y0, h);
    const y2 = toBoardPx(b.y1, h);
    const stat = statMap.get(zId);
    const share = stat ? stat.sharePct : 0;
    const isSel = selectedZone === zId;

    if (share > 0) {
      const alpha = Math.min(0.24, 0.04 + share * 0.012);
      ctx.fillStyle = zId.startsWith('L')
        ? `rgba(37, 99, 235, ${alpha})`
        : `rgba(220, 38, 38, ${alpha})`;
      ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
    }

    if (isSel) {
      ctx.fillStyle = 'rgba(29, 78, 216, 0.14)';
      ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
      ctx.strokeStyle = '#1D4ED8';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([]);
      ctx.strokeRect(x1 + 1, y1 + 1, x2 - x1 - 2, y2 - y1 - 2);
    } else {
      ctx.strokeStyle = 'rgba(100, 116, 139, 0.35)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
    }

    ctx.setLineDash([]);
    ctx.fillStyle = isSel ? '#1E3A8A' : 'rgba(71, 85, 105, 0.72)';
    ctx.font = '600 11px JetBrains Mono, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(zId, x1 + 6, y1 + 5);

    if (stat && (stat.playerAppearances > 0 || stat.ballTouches > 0)) {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.6)';
      ctx.font = '500 10px JetBrains Mono, monospace';
      ctx.textAlign = 'right';
      ctx.fillText(`${stat.sharePct}%`, x2 - 6, y1 + 6);
    }
  }
  ctx.restore();
}

function toBoardPx(val: number, total: number): number {
  const pad = 36;
  return pad + (Math.max(0, Math.min(100, val)) / 100) * (total - pad * 2);
}

function drawHeatmapLayer(
  ctx: CanvasRenderingContext2D,
  points: HeatPoint[],
  w: number,
  h: number,
) {
  ctx.save();
  for (const pt of points) {
    const px = toBoardPx(pt.courtX, w);
    const py = toBoardPx(pt.courtY, h);
    const radius = 36 + pt.intensity * 24;
    const grad = ctx.createRadialGradient(px, py, 2, px, py, radius);
    const alpha = Math.min(0.42, 0.14 + pt.intensity * 0.25);

    if (pt.phase === 'defense') {
      grad.addColorStop(0, `rgba(37, 99, 235, ${alpha})`);
      grad.addColorStop(0.55, `rgba(56, 189, 248, ${alpha * 0.45})`);
      grad.addColorStop(1, 'rgba(56, 189, 248, 0)');
    } else {
      grad.addColorStop(0, `rgba(220, 38, 38, ${alpha})`);
      grad.addColorStop(0.55, `rgba(245, 158, 11, ${alpha * 0.5})`);
      grad.addColorStop(1, 'rgba(245, 158, 11, 0)');
    }

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(px, py, radius, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawContinuousBallPath(
  ctx: CanvasRenderingContext2D,
  points: Array<{ x: number; y: number; ts: number }>,
  w: number,
  h: number,
) {
  if (points.length < 2) return;
  ctx.save();
  ctx.strokeStyle = 'rgba(217, 119, 6, 0.48)';
  ctx.lineWidth = 2.5;
  ctx.setLineDash([6, 4]);
  ctx.beginPath();
  points.forEach((pt, idx) => {
    const px = toBoardPx(pt.x, w);
    const py = toBoardPx(pt.y, h);
    if (idx === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.stroke();

  ctx.setLineDash([]);
  points.forEach((pt, idx) => {
    const px = toBoardPx(pt.x, w);
    const py = toBoardPx(pt.y, h);
    const ratio = (idx + 1) / points.length;
    ctx.fillStyle = `rgba(217, 119, 6, ${0.35 + ratio * 0.55})`;
    ctx.beginPath();
    ctx.arc(px, py, 3.5, 0, Math.PI * 2);
    ctx.fill();
  });
  ctx.restore();
}

function drawTrajectoriesCanvas(
  ctx: CanvasRenderingContext2D,
  trajectories: TrajectorySegment[],
  w: number,
  h: number,
) {
  ctx.save();
  const recent = trajectories.slice(-60);

  for (const tr of recent) {
    const x1 = toBoardPx(tr.courtFromX, w);
    const y1 = toBoardPx(tr.courtFromY, h);
    const x2 = toBoardPx(tr.courtToX, w);
    const y2 = toBoardPx(tr.courtToY, h);
    const dist = Math.hypot(x2 - x1, y2 - y1);
    if (dist < 4) continue;

    const color =
      tr.kind === 'ball' ? '#D97706' : tr.kind === 'defense_shift' ? '#2563EB' : '#059669';

    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = tr.kind === 'ball' ? 2.5 : 2;
    if (tr.kind === 'defense_shift') {
      ctx.setLineDash([5, 4]);
    } else {
      ctx.setLineDash([]);
    }

    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    const angle = Math.atan2(y2 - y1, x2 - x1);
    const headLen = 9;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function drawPlayersCanvas(
  ctx: CanvasRenderingContext2D,
  players: DetectedPlayer[],
  w: number,
  h: number,
  selectedJersey: string | null,
) {
  ctx.save();
  for (const p of players) {
    const px = toBoardPx(p.courtX, w);
    const py = toBoardPx(p.courtY, h);
    const isSel = selectedJersey && p.jerseyNumber === selectedJersey;

    if (isSel) {
      ctx.strokeStyle = '#FACC15';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(px, py, 19, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.fillStyle = p.team === 'home' ? '#1D4ED8' : '#DC2626';
    if (p.occluded) {
      ctx.globalAlpha = 0.78;
    }
    ctx.beginPath();
    ctx.arc(px, py, 13.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;

    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2;
    if (p.occluded) {
      ctx.setLineDash([3, 3]);
    } else {
      ctx.setLineDash([]);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 10.5px JetBrains Mono, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(p.jerseyNumber, px, py + 0.5);
  }
  ctx.restore();
}

function drawBallCanvas(
  ctx: CanvasRenderingContext2D,
  ball: BallDetection,
  w: number,
  h: number,
) {
  ctx.save();
  const bx = toBoardPx(ball.courtX, w);
  const by = toBoardPx(ball.courtY, h);

  ctx.fillStyle = '#FACC15';
  ctx.beginPath();
  ctx.arc(bx, by, 9, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = '#0F172A';
  ctx.lineWidth = 2.5;
  ctx.stroke();

  ctx.strokeStyle = 'rgba(217, 119, 6, 0.45)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(bx, by, 14, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}
