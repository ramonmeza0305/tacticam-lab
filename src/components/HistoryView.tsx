import React, { useState } from 'react';
import type { User } from 'firebase/auth';
import { Cloud, CloudUpload, FolderOpen, Search, Trash2 } from 'lucide-react';
import type { AnalysisSession, SportType } from '../types/sports';

interface HistoryViewProps {
  localSessions: AnalysisSession[];
  cloudSessions: AnalysisSession[];
  user: User | null;
  syncingId: string | null;
  onLoadSession: (session: AnalysisSession) => void;
  onSyncToCloud: (session: AnalysisSession) => void;
  onDeleteLocal: (sessionId: string) => void;
  onDeleteCloud: (sessionId: string) => void;
  onGoToStudio: () => void;
}

export const HistoryView: React.FC<HistoryViewProps> = ({
  localSessions,
  cloudSessions,
  user,
  syncingId,
  onLoadSession,
  onSyncToCloud,
  onDeleteLocal,
  onDeleteCloud,
  onGoToStudio,
}) => {
  const [search, setSearch] = useState('');
  const [sportFilter, setSportFilter] = useState<'all' | SportType>('all');

  // Merge cloud & local sessions cleanly by id (prefer cloud metadata when synced)
  const mergedMap = new Map<string, { session: AnalysisSession; origin: 'cloud' | 'local' | 'both' }>();
  for (const s of localSessions) {
    mergedMap.set(s.id, { session: s, origin: 'local' });
  }
  for (const s of cloudSessions) {
    const existing = mergedMap.get(s.id);
    mergedMap.set(s.id, {
      session: { ...s, cloudSynced: true },
      origin: existing ? 'both' : 'cloud',
    });
  }

  const allItems = Array.from(mergedMap.values())
    .sort((a, b) => b.session.updatedAtIso.localeCompare(a.session.updatedAtIso))
    .filter(({ session }) => {
      if (sportFilter !== 'all' && session.sport !== sportFilter) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        const matchTitle = session.title.toLowerCase().includes(q);
        const matchJersey = session.jerseyNumbers.some((j) => j.toLowerCase().includes(q));
        return matchTitle || matchJersey;
      }
      return true;
    });

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Historial de Sesiones
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            {user
              ? `Cuenta conectada (${user.email}) · Guardado local automático y respaldo en la nube`
              : 'Guardado automático en este dispositivo · Inicia sesión para sincronizar en la nube'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar sesión o dorsal..."
              className="pl-9 pr-3 py-2 min-h-[40px] text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-2 focus:outline-blue-700"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {(['all', 'volleyball', 'football'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setSportFilter(f)}
                className={`px-3 py-1.5 min-h-[34px] text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  sportFilter === f
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {f === 'all' ? 'Todos' : f === 'volleyball' ? 'Voleibol' : 'Fútbol'}
              </button>
            ))}
          </div>
        </div>
      </div>

      {allItems.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-3">
          <FolderOpen className="w-8 h-8 text-slate-400 mx-auto" />
          <p className="text-sm font-semibold text-slate-900">
            No hay sesiones guardadas todavía
          </p>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Analiza un video en vivo o grabado en el Estudio y guárdalo para consultar mapas de calor, dorsales y reportes en cualquier momento.
          </p>
          <button
            type="button"
            onClick={onGoToStudio}
            className="inline-flex items-center px-4 py-2.5 min-h-[44px] text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-xl transition-colors"
          >
            Ir al Estudio de Análisis
          </button>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-2xl divide-y divide-slate-100">
          {allItems.map(({ session, origin }) => {
            const isCloud = origin === 'cloud' || origin === 'both';
            const dateText = new Date(session.updatedAtIso).toLocaleString('es-MX', {
              dateStyle: 'medium',
              timeStyle: 'short',
            });

            return (
              <div
                key={session.id}
                className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-slate-900 truncate">
                      {session.title}
                    </h3>
                    {isCloud && (
                      <span className="inline-flex items-center gap-1 text-xs text-blue-700 font-medium">
                        <Cloud className="w-3.5 h-3.5" />
                        <span>Nube</span>
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
                    <span>{session.sport === 'volleyball' ? 'Voleibol' : 'Fútbol'}</span>
                    <span aria-hidden="true">·</span>
                    <span>{session.source === 'live' ? 'Cámara en vivo' : 'Video grabado'}</span>
                    <span aria-hidden="true">·</span>
                    <span>{dateText}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      Atq {session.attackPct}% / Def {session.defensePct}%
                    </span>
                    {session.jerseyNumbers.length > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono text-slate-700">
                          Dorsales: {session.jerseyNumbers.slice(0, 6).map((j) => `#${j}`).join(' ')}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onLoadSession(session)}
                    className="px-3.5 py-2 min-h-[40px] text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap"
                  >
                    Abrir análisis
                  </button>

                  {user && !isCloud && (
                    <button
                      type="button"
                      disabled={syncingId === session.id}
                      onClick={() => onSyncToCloud(session)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap disabled:opacity-50"
                    >
                      <CloudUpload className="w-3.5 h-3.5" />
                      <span>{syncingId === session.id ? 'Subiendo...' : 'Subir a nube'}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      if (origin === 'cloud') onDeleteCloud(session.id);
                      else if (origin === 'local') onDeleteLocal(session.id);
                      else {
                        onDeleteLocal(session.id);
                        onDeleteCloud(session.id);
                      }
                    }}
                    className="inline-flex items-center justify-center min-w-[40px] min-h-[40px] text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                    title="Eliminar sesión"
                    aria-label="Eliminar sesión"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
