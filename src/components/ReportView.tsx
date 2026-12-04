import React, { useState } from 'react';
import { FileDown, FileSpreadsheet, ImageDown, Printer, Sparkles } from 'lucide-react';
import type {
  ActionHighlight,
  AnalysisSession,
  JerseySummary,
  PeriodBreakdown,
} from '../types/sports';
import { exportSessionCsv, exportSessionJson } from '../services/sessionStorage';

interface ReportViewProps {
  session: AnalysisSession;
  roster: JerseySummary[];
  periodBreakdown: PeriodBreakdown[];
  highlights: ActionHighlight[];
  onUpdateSummary: (summary: string) => void;
  onExportBoardPng: () => void;
  onError: (msg: string) => void;
}

export const ReportView: React.FC<ReportViewProps> = ({
  session,
  roster,
  periodBreakdown,
  highlights,
  onUpdateSummary,
  onExportBoardPng,
  onError,
}) => {
  const [generating, setGenerating] = useState(false);
  const [summaryProgress, setSummaryProgress] = useState(0);

  const handleGenerateAiDebrief = async () => {
    if (session.events.length === 0) {
      onError('Analiza al menos un cuadro o video antes de generar el informe táctico.');
      return;
    }

    setGenerating(true);
    setSummaryProgress(18);
    const ticker = window.setInterval(() => {
      setSummaryProgress((p) => (p >= 90 ? 90 : p + 8));
    }, 450);

    try {
      const res = await fetch('/api/analyze/summary', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sport: session.sport,
          durationSec: session.durationSec,
          attackPct: session.attackPct,
          defensePct: session.defensePct,
          jerseyRoster: roster.slice(0, 14),
          periodBreakdown,
          highlights: highlights.slice(0, 8),
          notes: session.events.map(
            (e) =>
              `${e.timestampSec.toFixed(1)}s${e.periodLabel ? ` (${e.periodLabel})` : ''} [${e.tacticalPhase}]: ${e.tacticalNote}`,
          ),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo generar el resumen.');
      setSummaryProgress(100);
      onUpdateSummary(data.summary);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Error generando informe.');
    } finally {
      window.clearInterval(ticker);
      setGenerating(false);
      setSummaryProgress(0);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Direct Export Actions */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Reporte Táctico de Sesión
          </h2>
          <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
            {session.title} · {session.sport === 'volleyball' ? 'Voleibol' : 'Fútbol'} · {session.events.length} eventos registrados
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 no-print">
          <button
            type="button"
            onClick={onExportBoardPng}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[42px] text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
          >
            <ImageDown className="w-4 h-4" />
            <span>Mapa PNG</span>
          </button>
          <button
            type="button"
            onClick={() => exportSessionCsv(session)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[42px] text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>Exportar CSV</span>
          </button>
          <button
            type="button"
            onClick={() => exportSessionJson(session)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[42px] text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
          >
            <FileDown className="w-4 h-4" />
            <span>Exportar JSON</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-4 py-2 min-h-[42px] text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap"
          >
            <Printer className="w-4 h-4" />
            <span>Imprimir / PDF</span>
          </button>
        </div>
      </div>

      {/* Quantitative KPI Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-4">
          <p className="text-xs text-slate-500">Duración analizada</p>
          <p className="text-2xl font-semibold font-mono text-slate-900 mt-1 tabular-nums">
            {Math.round(session.durationSec)} s
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4">
          <p className="text-xs text-slate-500">Fases de Ataque</p>
          <p className="text-2xl font-semibold font-mono text-emerald-700 mt-1 tabular-nums">
            {session.attackPct}%
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4">
          <p className="text-xs text-slate-500">Fases Defensivas</p>
          <p className="text-2xl font-semibold font-mono text-blue-700 mt-1 tabular-nums">
            {session.defensePct}%
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4">
          <p className="text-xs text-slate-500">Dorsales Únicos</p>
          <p className="text-2xl font-semibold font-mono text-slate-900 mt-1 tabular-nums">
            {roster.filter((r) => r.jerseyNumber !== 'S/N').length}
          </p>
        </div>
      </div>

      {/* Period / Set Comparison Table */}
      {periodBreakdown.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Comparativa por {session.sport === 'volleyball' ? 'Set' : 'Tiempo'}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Evolución táctica y dorsales protagonistas en cada tramo del partido
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500">
                  <th className="py-2 pr-3 font-medium">Período</th>
                  <th className="py-2 px-2 font-medium text-right">Cuadros</th>
                  <th className="py-2 px-2 font-medium text-right">Ataque</th>
                  <th className="py-2 px-2 font-medium text-right">Defensa</th>
                  <th className="py-2 px-2 font-medium text-right">Claves</th>
                  <th className="py-2 pl-2 font-medium">Dorsales activos</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {periodBreakdown.map((row) => (
                  <tr key={row.label} className="hover:bg-slate-50">
                    <td className="py-2.5 pr-3 font-medium text-slate-900 whitespace-nowrap">
                      {row.label}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono text-xs text-slate-700 tabular-nums">
                      {row.eventCount}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono text-xs text-emerald-700 tabular-nums">
                      {row.attackPct}%
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono text-xs text-blue-700 tabular-nums">
                      {row.defensePct}%
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono text-xs text-amber-700 tabular-nums">
                      {row.activeHighlightCount}
                    </td>
                    <td className="py-2.5 pl-2 font-mono text-xs text-slate-600">
                      {row.topJerseys.length > 0 ? row.topJerseys.join(', ') : 'Sin dorsales'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* AI Tactical Summary */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Conclusiones y Ajustes Tácticos
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Síntesis automática basada en sets, momentos clave, calor, trayectorias y dorsales
            </p>
          </div>

          <button
            type="button"
            disabled={generating || session.events.length === 0}
            onClick={() => void handleGenerateAiDebrief()}
            className="no-print inline-flex items-center gap-2 px-4 py-2 min-h-[42px] text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-xl transition-colors disabled:opacity-50 whitespace-nowrap"
          >
            <Sparkles className="w-4 h-4" />
            <span>{generating ? 'Redactando informe...' : 'Generar síntesis táctica'}</span>
          </button>
        </div>

        {generating && (
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2 no-print">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-slate-900">
                Análisis de síntesis ejecutiva con IA
              </span>
              <span className="font-mono font-semibold text-blue-700 tabular-nums">
                {summaryProgress}%
              </span>
            </div>
            <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-700 transition-all duration-300"
                style={{ width: `${summaryProgress}%` }}
              />
            </div>
            <p className="text-[11px] text-slate-600">
              Consolidando sets/tiempos, dorsales activos y momentos clave...
            </p>
          </div>
        )}

        {session.summary ? (
          <div className="text-sm text-slate-700 leading-relaxed whitespace-pre-line bg-slate-50 border border-slate-100 rounded-xl p-4">
            {session.summary}
          </div>
        ) : (
          <p className="text-xs text-slate-500 py-4">
            Aún no se ha generado la síntesis ejecutiva. Presiona "Generar síntesis táctica" tras analizar tus jugadas.
          </p>
        )}
      </div>
    </div>
  );
};
