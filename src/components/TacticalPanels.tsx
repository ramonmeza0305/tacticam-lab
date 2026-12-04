import React from 'react';
import { Clock, Flame, Grid3X3, Shield, Sword, Users } from 'lucide-react';
import type {
  ActionHighlight,
  AnalysisEvent,
  JerseySummary,
  VirtualZoneId,
  ZoneActivityStat,
} from '../types/sports';
import { getVirtualZoneId } from '../utils/courtGeometry';

interface TacticalPanelsProps {
  events: AnalysisEvent[];
  roster: JerseySummary[];
  highlights: ActionHighlight[];
  zoneStats: ZoneActivityStat[];
  periodsAvailable: string[];
  selectedPeriod: string;
  onSelectPeriod: (period: string) => void;
  activeEventId: string | null;
  selectedJersey: string | null;
  onSelectJersey: (jersey: string | null) => void;
  selectedZone: VirtualZoneId | null;
  onSelectZone: (zone: VirtualZoneId | null) => void;
  onSelectEvent: (event: AnalysisEvent) => void;
}

const ROLE_LABELS: Record<JerseySummary['primaryRole'], string> = {
  attacker: 'Atacante / Remate',
  defender: 'Defensor / Bloqueo',
  setter_mid: 'Armador / Medio',
  keeper_libero: 'Líbero / Portero',
};

const PHASE_LABELS: Record<AnalysisEvent['tacticalPhase'], string> = {
  attack: 'Ataque',
  defense: 'Defensa',
  transition: 'Transición',
  set_piece: 'Saque / Parado',
};

const SOURCE_LABELS: Record<NonNullable<AnalysisEvent['sourceKind']>, string> = {
  frame: 'Escaneo',
  continuous: 'En play',
  clip: 'Clip IA',
};

export const TacticalPanels: React.FC<TacticalPanelsProps> = ({
  events,
  roster,
  highlights,
  zoneStats,
  periodsAvailable,
  selectedPeriod,
  onSelectPeriod,
  activeEventId,
  selectedJersey,
  onSelectJersey,
  selectedZone,
  onSelectZone,
  onSelectEvent,
}) => {
  const visibleEvents = events.filter((e) => {
    if (selectedPeriod !== 'all' && e.periodLabel !== selectedPeriod) return false;
    if (selectedZone) {
      const hasPlayerInZone = e.players.some(
        (p) => (p.zoneId || getVirtualZoneId(p.courtX, p.courtY)) === selectedZone,
      );
      const ballInZone =
        e.ball?.detected &&
        (e.ball.zoneId || getVirtualZoneId(e.ball.courtX, e.ball.courtY)) === selectedZone;
      if (!hasPlayerInZone && !ballInZone) return false;
    }
    return true;
  });

  const visibleHighlights =
    selectedPeriod === 'all'
      ? highlights
      : highlights.filter((h) => h.periodLabel === selectedPeriod);

  const attackCount = visibleEvents.filter((e) => e.tacticalPhase === 'attack').length;
  const defenseCount = visibleEvents.filter((e) => e.tacticalPhase === 'defense').length;
  const totalCount = visibleEvents.length || 1;
  const attackPct = visibleEvents.length ? Math.round((attackCount / totalCount) * 100) : 0;
  const defensePct = visibleEvents.length ? Math.round((defenseCount / totalCount) * 100) : 0;

  const selectedPlayerDetail = selectedJersey
    ? roster.find((r) => r.jerseyNumber === selectedJersey) || null
    : null;

  const homeZones = zoneStats.filter((z) => z.half === 'home');
  const awayZones = zoneStats.filter((z) => z.half === 'away');

  return (
    <div className="space-y-6">
      {/* 9 Virtual Zones per Half-Court Activity Matrix (L1-L9 vs V1-V9) */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold text-slate-900 inline-flex items-center gap-2">
              <Grid3X3 className="w-4 h-4 text-blue-700" />
              <span>Actividad por 9 Zonas Virtuales (Local vs Visita)</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              División oficial (Red 4-3-2 · Medio 7-8-9 · Fondo 5-6-1) y modo espejo en cancha contraria
            </p>
          </div>
          {selectedZone && (
            <button
              type="button"
              onClick={() => onSelectZone(null)}
              className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap"
            >
              Limpiar filtro ({selectedZone})
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {(
            [
              { title: 'Mitad Local (Fondo 5-6-1 · Medio 7-8-9 · Red 4-3-2)', list: homeZones, team: 'home' as const },
              { title: 'Mitad Visita · Espejo (Red 4-3-2 · Medio 7-8-9 · Fondo 5-6-1)', list: awayZones, team: 'away' as const },
            ]
          ).map((half) => (
            <div key={half.team} className="space-y-2">
              <p
                className={`text-xs font-medium ${
                  half.team === 'home' ? 'text-blue-800' : 'text-red-800'
                }`}
              >
                {half.title}
              </p>
              <div className="grid grid-cols-3 gap-2">
                {half.list.map((z) => {
                  const isSel = selectedZone === z.zoneId;
                  return (
                    <button
                      key={z.zoneId}
                      type="button"
                      onClick={() => onSelectZone(isSel ? null : z.zoneId)}
                      className={`p-2.5 min-h-[66px] rounded-xl border text-left transition-colors ${
                        isSel
                          ? 'bg-blue-50 border-blue-400 ring-1 ring-blue-400'
                          : z.playerAppearances + z.ballTouches > 0
                            ? 'bg-slate-50/90 border-slate-200 hover:bg-slate-100'
                            : 'bg-white border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1 text-xs">
                        <span className="font-mono font-semibold text-slate-900">{z.zoneId}</span>
                        <span className="font-mono font-semibold text-blue-700 tabular-nums">
                          {z.sharePct}%
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 truncate mt-0.5">
                        {z.shortDesc}
                      </div>
                      <div className="text-[10px] font-mono text-slate-600 tabular-nums mt-1">
                        Jug {z.playerAppearances} · Bal {z.ballTouches}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Jersey Numbers Detection Table + Expandable Action Breakdown */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Dorsales y Acciones
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Toca un dorsal para ver su desglose y aislar su trayectoria
              </p>
            </div>
            {selectedJersey && (
              <button
                type="button"
                onClick={() => onSelectJersey(null)}
                className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap"
              >
                Limpiar filtro
              </button>
            )}
          </div>

          {selectedPlayerDetail && (
            <div className="p-3.5 rounded-xl bg-blue-50/70 border border-blue-200 space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-900 font-mono">
                  Dorsal #{selectedPlayerDetail.jerseyNumber} ·{' '}
                  {selectedPlayerDetail.team === 'home' ? 'Local' : 'Visita'}
                </span>
                <span className="text-slate-600 font-mono tabular-nums">
                  Confianza media {selectedPlayerDetail.avgConfidence}%
                </span>
              </div>
              <div className="grid grid-cols-4 gap-2 text-center">
                <div className="bg-white rounded-lg p-2 border border-blue-100">
                  <p className="text-[11px] text-slate-500">Pases</p>
                  <p className="text-sm font-semibold font-mono text-slate-900 tabular-nums">
                    {selectedPlayerDetail.passes}
                  </p>
                </div>
                <div className="bg-white rounded-lg p-2 border border-blue-100">
                  <p className="text-[11px] text-slate-500">Rem/Tiro</p>
                  <p className="text-sm font-semibold font-mono text-emerald-700 tabular-nums">
                    {selectedPlayerDetail.shotsSpikes}
                  </p>
                </div>
                <div className="bg-white rounded-lg p-2 border border-blue-100">
                  <p className="text-[11px] text-slate-500">Saques</p>
                  <p className="text-sm font-semibold font-mono text-amber-700 tabular-nums">
                    {selectedPlayerDetail.servesKicks}
                  </p>
                </div>
                <div className="bg-white rounded-lg p-2 border border-blue-100">
                  <p className="text-[11px] text-slate-500">Bloq/Rec</p>
                  <p className="text-sm font-semibold font-mono text-blue-700 tabular-nums">
                    {selectedPlayerDetail.blocksTackles}
                  </p>
                </div>
              </div>
              <p className="text-xs text-slate-600">
                Zona frecuente: <span className="font-medium text-slate-900">{selectedPlayerDetail.topZoneLabel}</span> · Presencia: <span className="font-mono tabular-nums">{selectedPlayerDetail.appearances}</span> cuadros
              </p>
            </div>
          )}

          {roster.length === 0 ? (
            <div className="py-10 text-center border border-dashed border-slate-200 rounded-xl px-4">
              <Users className="w-6 h-6 text-slate-400 mx-auto mb-2" />
              <p className="text-sm font-medium text-slate-700">
                Sin dorsales detectados aún
              </p>
              <p className="text-xs text-slate-500 mt-1">
                Analiza durante la reproducción o escanea jugadas activas para listar los 12 jugadores y estadísticas.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs text-slate-500">
                    <th className="py-2 pr-2 font-medium">Dorsal</th>
                    <th className="py-2 px-2 font-medium">Rol</th>
                    <th className="py-2 px-1.5 font-medium text-right">Atq</th>
                    <th className="py-2 px-1.5 font-medium text-right">Def</th>
                    <th className="py-2 pl-1.5 font-medium text-right">Zona</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {roster.map((player) => {
                    const isSelected = selectedJersey === player.jerseyNumber;
                    return (
                      <tr
                        key={`${player.team}_${player.jerseyNumber}`}
                        onClick={() =>
                          onSelectJersey(isSelected ? null : player.jerseyNumber)
                        }
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-blue-50/80' : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="py-2.5 pr-2 font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                          #{player.jerseyNumber}
                          <span className="ml-1.5 text-[11px] font-sans font-normal text-slate-500">
                            {player.team === 'home' ? 'Loc' : 'Vis'}
                          </span>
                        </td>
                        <td className="py-2.5 px-2 text-xs text-slate-600">
                          {ROLE_LABELS[player.primaryRole]}
                        </td>
                        <td className="py-2.5 px-1.5 text-right font-mono text-xs text-emerald-700 tabular-nums">
                          {player.attackActions}
                        </td>
                        <td className="py-2.5 px-1.5 text-right font-mono text-xs text-blue-700 tabular-nums">
                          {player.defenseActions}
                        </td>
                        <td className="py-2.5 pl-1.5 text-right text-[11px] text-slate-500 whitespace-nowrap">
                          {player.topZoneLabel}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Attack vs Defense Phase Timeline + Highlights + Period Filter */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Secuencias y Momentos de Mayor Acción
              </h3>
              <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                Ataque {attackPct}% · Defensa {defensePct}% · {visibleEvents.length} cuadros analizados
                {selectedZone ? ` · Zona ${selectedZone}` : ''}
              </p>
            </div>

            <div className="flex items-center gap-3 text-xs text-slate-600">
              <span className="inline-flex items-center gap-1.5">
                <Sword className="w-3.5 h-3.5 text-emerald-600" />
                <span>Ataque</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Shield className="w-3.5 h-3.5 text-blue-600" />
                <span>Defensa</span>
              </span>
            </div>
          </div>

          {/* Period Filter Tabs */}
          {periodsAvailable.length > 1 && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              {(['all', ...periodsAvailable] as string[]).map((period) => (
                <button
                  key={period}
                  type="button"
                  onClick={() => onSelectPeriod(period)}
                  className={`px-3 py-1.5 min-h-[34px] text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                    selectedPeriod === period
                      ? 'bg-slate-900 border-slate-900 text-white'
                      : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {period === 'all' ? 'Todos' : period}
                </button>
              ))}
            </div>
          )}

          {/* Automatic Peak Action Highlights */}
          {visibleHighlights.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
                <Flame className="w-3.5 h-3.5 text-amber-600" />
                <span>Momentos clave detectados (toca para saltar):</span>
              </div>
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {visibleHighlights.map((hl) => {
                  const targetEv = events.find((e) => e.id === hl.eventId);
                  return (
                    <button
                      key={hl.eventId}
                      type="button"
                      onClick={() => targetEv && onSelectEvent(targetEv)}
                      className={`px-3 py-2 min-h-[38px] rounded-xl border text-left transition-colors shrink-0 ${
                        activeEventId === hl.eventId
                          ? 'bg-amber-50 border-amber-300 text-slate-900'
                          : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-mono font-semibold tabular-nums">
                        <span>{formatTime(hl.timestampSec)}</span>
                        <span className="text-amber-700">· {hl.score} pts</span>
                      </div>
                      <div className="text-[11px] text-slate-600 whitespace-nowrap">
                        {hl.label}
                        {hl.jerseyNumbers.length > 0
                          ? ` (${hl.jerseyNumbers.slice(0, 2).map((n) => `#${n}`).join(' ')})`
                          : ''}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Proportional Phase Bar */}
          {visibleEvents.length > 0 && (
            <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden flex">
              {visibleEvents.map((ev) => (
                <button
                  key={ev.id}
                  type="button"
                  onClick={() => onSelectEvent(ev)}
                  title={`${ev.timestampSec.toFixed(1)}s — ${PHASE_LABELS[ev.tacticalPhase]}`}
                  style={{ width: `${100 / visibleEvents.length}%` }}
                  className={`h-full transition-opacity hover:opacity-80 ${
                    ev.tacticalPhase === 'attack'
                      ? 'bg-emerald-600'
                      : ev.tacticalPhase === 'defense'
                        ? 'bg-blue-600'
                        : 'bg-amber-500'
                  }`}
                  aria-label={`Ir a ${ev.timestampSec.toFixed(1)} segundos`}
                />
              ))}
            </div>
          )}

          {visibleEvents.length === 0 ? (
            <div className="py-10 text-center border border-dashed border-slate-200 rounded-xl px-4">
              <Clock className="w-6 h-6 text-slate-400 mx-auto mb-2" />
              <p className="text-sm font-medium text-slate-700">
                Línea de tiempo vacía
              </p>
              <p className="text-xs text-slate-500 mt-1">
                Los eventos de ataque, defensa, 12 jugadores y zonas aparecerán aquí cronológicamente.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 max-h-[340px] overflow-y-auto pr-1">
              {visibleEvents.map((ev) => {
                const isActive = ev.id === activeEventId;
                const ballZone = ev.ball?.detected
                  ? ev.ball.zoneId || getVirtualZoneId(ev.ball.courtX, ev.ball.courtY)
                  : null;
                const jerseys = ev.players
                  .filter((p) => p.jerseyNumber !== 'S/N')
                  .slice(0, 6)
                  .map((p) => `#${p.jerseyNumber}`)
                  .join(', ');
                return (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => onSelectEvent(ev)}
                    className={`w-full text-left py-3 px-3 rounded-lg transition-colors flex items-start justify-between gap-3 ${
                      isActive ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="font-mono font-semibold text-slate-900 tabular-nums">
                          {formatTime(ev.timestampSec)}
                        </span>
                        {ev.periodLabel && (
                          <>
                            <span className="text-slate-300" aria-hidden="true">·</span>
                            <span className="font-mono text-slate-700">{ev.periodLabel}</span>
                          </>
                        )}
                        <span className="text-slate-300" aria-hidden="true">·</span>
                        <span
                          className={`font-medium ${
                            ev.tacticalPhase === 'attack'
                              ? 'text-emerald-700'
                              : ev.tacticalPhase === 'defense'
                                ? 'text-blue-700'
                                : 'text-amber-700'
                          }`}
                        >
                          {PHASE_LABELS[ev.tacticalPhase]}
                        </span>
                        {ballZone && (
                          <>
                            <span className="text-slate-300" aria-hidden="true">·</span>
                            <span className="font-mono text-amber-700">{ballZone}</span>
                          </>
                        )}
                        {ev.sourceKind && (
                          <>
                            <span className="text-slate-300" aria-hidden="true">·</span>
                            <span className="text-slate-500">{SOURCE_LABELS[ev.sourceKind]}</span>
                          </>
                        )}
                        <span className="text-slate-300" aria-hidden="true">·</span>
                        <span className="font-mono text-slate-500 tabular-nums">
                          {ev.players.length}/12
                        </span>
                        {jerseys && (
                          <>
                            <span className="text-slate-300" aria-hidden="true">·</span>
                            <span className="font-mono text-slate-600 truncate">
                              {jerseys}
                            </span>
                          </>
                        )}
                      </div>
                      <p className="text-xs text-slate-600 leading-relaxed">
                        {ev.tacticalNote}
                      </p>
                    </div>

                    <div className="text-right shrink-0 space-y-0.5">
                      <div className="text-xs font-mono text-slate-500 tabular-nums">
                        {ev.phaseConfidence}%
                      </div>
                      {typeof ev.motionScore === 'number' && (
                        <div className="text-[11px] font-mono text-amber-700 tabular-nums">
                          Act {ev.motionScore}%
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, '0');
  return `${String(m).padStart(2, '0')}:${s}`;
}
