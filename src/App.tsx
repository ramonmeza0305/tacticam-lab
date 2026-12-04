import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Activity,
  BarChart3,
  Camera,
  Cloud,
  FolderClock,
  LogOut,
  Map as MapIcon,
  Plus,
  Save,
  Video,
} from 'lucide-react';
import { HistoryView } from './components/HistoryView';
import { ReportView } from './components/ReportView';
import { TacticalBoard, type TacticalBoardHandle } from './components/TacticalBoard';
import { TacticalPanels } from './components/TacticalPanels';
import { VideoAnalyzer } from './components/VideoAnalyzer';
import {
  deleteCloudSession,
  fetchCloudSessions,
  saveSessionToCloud,
  signInWithGoogle,
  signOutUser,
  subscribeAuth,
} from './services/firebaseClient';
import {
  computeActionHighlights,
  computeJerseyRoster,
  computePeriodBreakdown,
  computeZoneBreakdown,
  consolidateHeatPoints,
  deleteLocalSession,
  getPeriodLabelForTime,
  loadLocalSessions,
  saveLocalSession,
} from './services/sessionStorage';
import type {
  AnalysisEvent,
  AnalysisSession,
  AnalysisSourceKind,
  CameraAngleType,
  ClipAnalysisResponse,
  CourtCalibration,
  DetectedPlayer,
  FrameAnalysisResponse,
  InputSourceType,
  OverlayVisibility,
  PeriodMarker,
  SportType,
  TrajectorySegment,
  VirtualZoneId,
} from './types/sports';
import {
  ensureTwelveActivePlayers,
  getDefaultCalibrationForAngle,
  getVirtualZoneId,
  projectVideoToCourt,
  reprojectEventWithCalibration,
} from './utils/courtGeometry';

type NavTab = 'studio' | 'board' | 'history' | 'report';

function createEmptySession(sport: SportType, source: InputSourceType): AnalysisSession {
  const now = new Date();
  const id = `sess_${now.getTime()}_${Math.random().toString(36).slice(2, 7)}`;
  const timeLabel = now.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });
  const initialLabel = sport === 'football' ? '1T' : 'Set 1';
  return {
    id,
    ownerId: 'local',
    title: `${sport === 'volleyball' ? 'Voleibol' : 'Fútbol'} · ${timeLabel}`,
    sport,
    source,
    cameraAngle: 'sideline',
    durationSec: 0,
    attackPct: 0,
    defensePct: 0,
    summary: '',
    jerseyNumbers: [],
    events: [],
    trajectories: [],
    heatPoints: [],
    periods: [{ id: `pm_${now.getTime()}`, label: initialLabel, startSec: 0 }],
    createdAtIso: now.toISOString(),
    updatedAtIso: now.toISOString(),
    cloudSynced: false,
  };
}

function deriveTrajectoriesBetweenEvents(
  prevEv: AnalysisEvent | null,
  currEv: AnalysisEvent,
): TrajectorySegment[] {
  if (!prevEv) return [];
  const derived: TrajectorySegment[] = [];
  if (
    prevEv.ball.detected &&
    currEv.ball.detected &&
    Math.hypot(currEv.ball.courtX - prevEv.ball.courtX, currEv.ball.courtY - prevEv.ball.courtY) >= 2
  ) {
    derived.push({
      id: `${currEv.id}_tr_ball`,
      timestampSec: currEv.timestampSec,
      label: 'Trayectoria balón',
      jerseyNumber: 'BAL',
      kind: 'ball',
      fromX: prevEv.ball.videoX,
      fromY: prevEv.ball.videoY,
      toX: currEv.ball.videoX,
      toY: currEv.ball.videoY,
      courtFromX: prevEv.ball.courtX,
      courtFromY: prevEv.ball.courtY,
      courtToX: currEv.ball.courtX,
      courtToY: currEv.ball.courtY,
    });
  }
  for (const p of currEv.players) {
    if (!p.jerseyNumber || p.jerseyNumber === 'S/N') continue;
    const prevP = prevEv.players.find(
      (op) => op.jerseyNumber === p.jerseyNumber && op.team === p.team,
    );
    if (prevP && Math.hypot(p.courtX - prevP.courtX, p.courtY - prevP.courtY) >= 2) {
      derived.push({
        id: `${currEv.id}_tr_${p.jerseyNumber}`,
        timestampSec: currEv.timestampSec,
        label: `Desplazamiento #${p.jerseyNumber}`,
        jerseyNumber: p.jerseyNumber,
        kind: currEv.tacticalPhase === 'defense' ? 'defense_shift' : 'attack_run',
        fromX: prevP.videoX,
        fromY: prevP.videoY,
        toX: p.videoX,
        toY: p.videoY,
        courtFromX: prevP.courtX,
        courtFromY: prevP.courtY,
        courtToX: p.courtX,
        courtToY: p.courtY,
      });
    }
  }
  return derived.slice(0, 6);
}

function findNearestEventIndex(events: AnalysisEvent[], timeSec: number): number {
  if (events.length === 0) return -1;
  let lo = 0;
  let hi = events.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (events[mid].timestampSec < timeSec) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  if (lo > 0) {
    const dPrev = Math.abs(events[lo - 1].timestampSec - timeSec);
    const dCurr = Math.abs(events[lo].timestampSec - timeSec);
    if (dPrev <= dCurr) return lo - 1;
  }
  return lo;
}

export default function App() {
  const boardRef = useRef<TacticalBoardHandle | null>(null);

  const [activeTab, setActiveTab] = useState<NavTab>('studio');
  const [session, setSession] = useState<AnalysisSession>(() =>
    createEmptySession('volleyball', 'live'),
  );
  const [overlays, setOverlays] = useState<OverlayVisibility>({
    heatmap: true,
    trajectories: true,
    players: true,
    phaseZones: true,
    opticalFlow: true,
    zones: true,
  });

  const [selectedJersey, setSelectedJersey] = useState<string | null>(null);
  const [selectedZone, setSelectedZone] = useState<VirtualZoneId | null>(null);
  const [selectedPeriod, setSelectedPeriod] = useState<string>('all');
  const [activeEventId, setActiveEventId] = useState<string | null>(null);
  const [seekTimestamp, setSeekTimestamp] = useState<number | null>(null);

  const [localSessions, setLocalSessions] = useState<AnalysisSession[]>(() => loadLocalSessions());
  const [cloudSessions, setCloudSessions] = useState<AnalysisSession[]>([]);
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);

  const [feedback, setFeedback] = useState<{ type: 'error' | 'info'; text: string } | null>(null);

  // Subscribe to Firebase Auth state
  useEffect(() => {
    const unsub = subscribeAuth((currentUser) => {
      setUser(currentUser);
      if (currentUser) {
        void fetchCloudSessions(currentUser)
          .then((list) => setCloudSessions(list))
          .catch((err) => {
            setFeedback({
              type: 'error',
              text: err instanceof Error ? err.message : 'No se pudo cargar el historial en la nube.',
            });
          });
      } else {
        setCloudSessions([]);
      }
    });
    return () => unsub();
  }, []);

  const periodFilteredEvents = useMemo(() => {
    if (selectedPeriod === 'all') return session.events;
    return session.events.filter((e) => e.periodLabel === selectedPeriod);
  }, [selectedPeriod, session.events]);

  const roster = useMemo(
    () => computeJerseyRoster(session, periodFilteredEvents),
    [periodFilteredEvents, session],
  );
  const highlights = useMemo(() => computeActionHighlights(session.events), [session.events]);
  const periodBreakdown = useMemo(() => computePeriodBreakdown(session), [session]);
  const zoneStats = useMemo(
    () => computeZoneBreakdown(periodFilteredEvents, session.sport),
    [periodFilteredEvents, session.sport],
  );

  const periodsAvailable = useMemo(() => {
    const seen = new Set<string>();
    for (const ev of session.events) {
      if (ev.periodLabel) seen.add(ev.periodLabel);
    }
    return Array.from(seen);
  }, [session.events]);

  const currentPeriodLabel = useMemo(() => {
    const markers = session.periods || [];
    return markers[markers.length - 1]?.label || (session.sport === 'football' ? '1T' : 'Set 1');
  }, [session.periods, session.sport]);

  const activeEventIndex = useMemo(() => {
    if (session.events.length === 0) return -1;
    if (activeEventId) {
      const idx = session.events.findIndex((e) => e.id === activeEventId);
      if (idx >= 0) return idx;
    }
    return session.events.length - 1;
  }, [activeEventId, session.events]);

  const activeEvent = activeEventIndex >= 0 ? session.events[activeEventIndex] : null;
  const previousEvent = activeEventIndex > 0 ? session.events[activeEventIndex - 1] : null;

  const boardPlayers = useMemo(() => {
    if (activeEvent && activeEvent.players.length > 0) {
      return activeEvent.players;
    }
    for (let i = session.events.length - 1; i >= 0; i--) {
      if (session.events[i].players.length > 0) {
        return session.events[i].players;
      }
    }
    return [];
  }, [activeEvent, session.events]);

  const boardBall = useMemo(() => {
    if (activeEvent?.ball?.detected) {
      return activeEvent.ball;
    }
    for (let i = session.events.length - 1; i >= 0; i--) {
      if (session.events[i].ball.detected) {
        return session.events[i].ball;
      }
    }
    return null;
  }, [activeEvent, session.events]);

  // Persist analyzed session cleanly outside state updaters
  useEffect(() => {
    if (session.events.length === 0 && !session.summary) return;
    const saved = saveLocalSession(session);
    setLocalSessions(saved);
  }, [session]);

  const showError = useCallback((text: string) => {
    setFeedback({ type: 'error', text });
  }, []);

  const showInfo = useCallback((text: string) => {
    setFeedback({ type: 'info', text });
  }, []);

  const handleToggleOverlay = useCallback((key: keyof OverlayVisibility) => {
    setOverlays((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const handleSportChange = (nextSport: SportType) => {
    if (session.sport === nextSport) return;
    setSelectedJersey(null);
    setSelectedZone(null);
    setSelectedPeriod('all');
    setActiveEventId(null);
    setSeekTimestamp(null);
    setSession((prev) => ({
      ...createEmptySession(nextSport, prev.source),
      cameraAngle: prev.cameraAngle,
    }));
  };

  const handleSourceChange = (nextSource: InputSourceType) => {
    setSession((prev) => ({
      ...prev,
      source: nextSource,
    }));
  };

  const handleAngleChange = (angle: CameraAngleType) => {
    setSession((prev) => ({
      ...prev,
      cameraAngle: angle,
      courtCalibration:
        prev.courtCalibration?.mode === 'manual'
          ? prev.courtCalibration
          : getDefaultCalibrationForAngle(angle),
    }));
  };

  const handleCalibrationChange = useCallback((nextCal: CourtCalibration) => {
    setSession((prev) => {
      const reprojectedEvents = prev.events.map((ev) => reprojectEventWithCalibration(ev, nextCal));
      const reprojectedHeat = prev.heatPoints.map((hp) => {
        const pt = projectVideoToCourt(nextCal, hp.videoX, hp.videoY);
        return { ...hp, courtX: pt.x, courtY: pt.y };
      });
      const reprojectedTraj = prev.trajectories.map((tr) => {
        const fromPt = projectVideoToCourt(nextCal, tr.fromX, tr.fromY);
        const toPt = projectVideoToCourt(nextCal, tr.toX, tr.toY);
        return {
          ...tr,
          courtFromX: fromPt.x,
          courtFromY: fromPt.y,
          courtToX: toPt.x,
          courtToY: toPt.y,
        };
      });
      return {
        ...prev,
        courtCalibration: nextCal,
        events: reprojectedEvents,
        heatPoints: reprojectedHeat,
        trajectories: reprojectedTraj,
        updatedAtIso: new Date().toISOString(),
      };
    });
  }, []);

  const handleVideoTimeSync = useCallback(
    (timeSec: number) => {
      if (session.events.length === 0) return;
      const idx = findNearestEventIndex(session.events, timeSec);
      const nearest = idx >= 0 ? session.events[idx] : null;
      if (nearest && nearest.id !== activeEventId) {
        setActiveEventId(nearest.id);
      }
    },
    [activeEventId, session.events],
  );

  const handleStepEvent = useCallback(
    (direction: -1 | 1) => {
      if (session.events.length === 0) return;
      const baseIdx = activeEventIndex >= 0 ? activeEventIndex : session.events.length - 1;
      const nextIdx = Math.max(0, Math.min(session.events.length - 1, baseIdx + direction));
      const target = session.events[nextIdx];
      if (!target) return;
      setActiveEventId(target.id);
      if (session.source === 'recorded') {
        setSeekTimestamp(target.timestampSec);
      }
    },
    [activeEventIndex, session.events, session.source],
  );

  const handleMarkPeriod = useCallback((timestampSec: number) => {
    setSession((prev) => {
      const currentMarkers = prev.periods || [
        { id: 'pm_0', label: prev.sport === 'football' ? '1T' : 'Set 1', startSec: 0 },
      ];
      if (currentMarkers.length >= 12) return prev;
      const nextIndex = currentMarkers.length + 1;
      const nextLabel =
        prev.sport === 'volleyball'
          ? `Set ${Math.min(5, nextIndex)}`
          : nextIndex === 2
            ? '2T'
            : `TE ${nextIndex - 2}`;

      const nextMarker: PeriodMarker = {
        id: `pm_${Date.now()}`,
        label: nextLabel,
        startSec: Math.max(0, Math.round(timestampSec * 10) / 10),
      };
      const updatedMarkers = [...currentMarkers, nextMarker].sort((a, b) => a.startSec - b.startSec);

      // Re-tag existing events cleanly according to updated markers
      const retaggedEvents = prev.events.map((ev) => ({
        ...ev,
        periodLabel: getPeriodLabelForTime(prev.sport, updatedMarkers, ev.timestampSec, prev.durationSec),
      }));

      return {
        ...prev,
        periods: updatedMarkers,
        events: retaggedEvents,
        updatedAtIso: new Date().toISOString(),
      };
    });
  }, []);

  const appendBatchToSession = useCallback(
    (
      items: Array<{
        timestampSec: number;
        raw: FrameAnalysisResponse;
        motionScore?: number;
        sourceKind?: AnalysisSourceKind;
      }>,
      durationSec: number,
      batchCalibration?: CourtCalibration,
    ) => {
      if (items.length === 0) return;
      let latestEventId = '';

      setSession((prev) => {
        const nextDur = Math.max(
          prev.durationSec,
          durationSec,
          ...items.map((it) => it.timestampSec),
        );

        const detectedCal =
          batchCalibration ??
          items.find((it) => it.raw.courtCalibration)?.raw.courtCalibration;

        const activeCal: CourtCalibration =
          prev.courtCalibration?.mode === 'manual'
            ? prev.courtCalibration
            : detectedCal || prev.courtCalibration || getDefaultCalibrationForAngle(prev.cameraAngle);

        const createdEvents: AnalysisEvent[] = [];
        const createdTrajectories: TrajectorySegment[] = [];
        const createdHeat = items.flatMap((it) =>
          it.raw.heatZones.map((hz) => {
            const pt = projectVideoToCourt(activeCal, hz.videoX, hz.videoY);
            return { ...hz, courtX: pt.x, courtY: pt.y };
          }),
        );

        let rollingPrevPlayers: DetectedPlayer[] =
          prev.events.length > 0 ? prev.events[prev.events.length - 1].players : [];

        items.forEach((item, idx) => {
          const eventId = `ev_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
          latestEventId = eventId;
          const periodLabel = getPeriodLabelForTime(
            prev.sport,
            prev.periods,
            item.timestampSec,
            nextDur,
          );

          const rawBall = item.raw.ball;
          const projectedBallPt = rawBall.detected
            ? projectVideoToCourt(activeCal, rawBall.videoX, rawBall.videoY)
            : { x: rawBall.courtX, y: rawBall.courtY };
          const ball = {
            ...rawBall,
            courtX: rawBall.detected ? projectedBallPt.x : rawBall.courtX,
            courtY: rawBall.detected ? projectedBallPt.y : rawBall.courtY,
            zoneId: rawBall.detected
              ? getVirtualZoneId(projectedBallPt.x, projectedBallPt.y)
              : undefined,
          };

          const ensuredPlayers = ensureTwelveActivePlayers(
            item.raw.players,
            rollingPrevPlayers,
            activeCal,
            rawBall.detected,
          ).map((p, pIdx) => ({
            ...p,
            id: `${eventId}_p_${pIdx}`,
          }));

          if (ensuredPlayers.length > 0) {
            rollingPrevPlayers = ensuredPlayers;
          }

          const ev: AnalysisEvent = {
            id: eventId,
            timestampSec: item.timestampSec,
            tacticalPhase: item.raw.tacticalPhase,
            attackingTeam: item.raw.attackingTeam,
            phaseConfidence: item.raw.phaseConfidence,
            tacticalNote: item.raw.tacticalNote,
            ball,
            players: ensuredPlayers,
            periodLabel,
            motionScore: item.motionScore,
            sourceKind: item.sourceKind || 'frame',
          };
          createdEvents.push(ev);

          for (let tIdx = 0; tIdx < item.raw.trajectories.length; tIdx++) {
            const tr = item.raw.trajectories[tIdx];
            const fromPt = projectVideoToCourt(activeCal, tr.fromX, tr.fromY);
            const toPt = projectVideoToCourt(activeCal, tr.toX, tr.toY);
            createdTrajectories.push({
              ...tr,
              courtFromX: fromPt.x,
              courtFromY: fromPt.y,
              courtToX: toPt.x,
              courtToY: toPt.y,
              id: `${eventId}_tr_${tIdx}`,
              timestampSec: item.timestampSec,
            });
          }
        });

        const combined = [...prev.events, ...createdEvents];
        if (prev.source === 'recorded') {
          combined.sort((a, b) => a.timestampSec - b.timestampSec);
        }
        const nextEvents = combined.slice(-240);

        const extraDerived: TrajectorySegment[] = [];
        for (const ev of createdEvents) {
          if (ev && !createdTrajectories.some((t) => t.id.startsWith(`${ev.id}_`))) {
            const pos = nextEvents.findIndex((x) => x.id === ev.id);
            const prevEv = pos > 0 ? nextEvents[pos - 1] : null;
            extraDerived.push(...deriveTrajectoriesBetweenEvents(prevEv, ev));
          }
        }

        const nextTrajectories = [...prev.trajectories, ...createdTrajectories, ...extraDerived].slice(-500);
        const nextHeat = consolidateHeatPoints([...prev.heatPoints, ...createdHeat], 800);

        const attackCount = nextEvents.filter((e) => e.tacticalPhase === 'attack').length;
        const defenseCount = nextEvents.filter((e) => e.tacticalPhase === 'defense').length;
        const total = nextEvents.length || 1;

        const jerseySet = new Set(prev.jerseyNumbers);
        for (const ev of createdEvents) {
          for (const p of ev.players) {
            if (p.jerseyNumber && p.jerseyNumber !== 'S/N') {
              jerseySet.add(p.jerseyNumber);
            }
          }
        }

        return {
          ...prev,
          courtCalibration: activeCal,
          durationSec: nextDur,
          attackPct: Math.round((attackCount / total) * 100),
          defensePct: Math.round((defenseCount / total) * 100),
          jerseyNumbers: Array.from(jerseySet).slice(0, 40),
          events: nextEvents,
          trajectories: nextTrajectories,
          heatPoints: nextHeat,
          updatedAtIso: new Date().toISOString(),
        };
      });

      if (latestEventId) {
        setActiveEventId(latestEventId);
      }
    },
    [],
  );

  const handleFrameAnalyzed = useCallback(
    (
      timestampSec: number,
      raw: FrameAnalysisResponse,
      durationSec: number,
      meta?: { motionScore?: number; sourceKind?: AnalysisSourceKind },
    ) => {
      appendBatchToSession(
        [
          {
            timestampSec,
            raw,
            motionScore: meta?.motionScore,
            sourceKind: meta?.sourceKind || 'frame',
          },
        ],
        durationSec,
      );
    },
    [appendBatchToSession],
  );

  const handleClipAnalyzed = useCallback(
    (clipResult: ClipAnalysisResponse, durationSec: number) => {
      appendBatchToSession(
        clipResult.events.map((ev) => ({
          timestampSec: ev.timestampSec,
          raw: ev,
          motionScore: 72,
          sourceKind: 'clip' as AnalysisSourceKind,
        })),
        durationSec,
        clipResult.courtCalibration,
      );
    },
    [appendBatchToSession],
  );

  const handleSaveCloud = async (target: AnalysisSession = session) => {
    if (!user) {
      showInfo('Conecta tu cuenta de Google para respaldar sesiones en la nube.');
      return;
    }
    setSyncingId(target.id);
    try {
      const synced = await saveSessionToCloud(user, target);
      const updatedLocal = saveLocalSession(synced);
      setLocalSessions(updatedLocal);
      if (synced.id === session.id) {
        setSession(synced);
      }
      const list = await fetchCloudSessions(user);
      setCloudSessions(list);
      showInfo('Sesión sincronizada en tu historial en la nube.');
    } catch (err) {
      showError(err instanceof Error ? err.message : 'No se pudo sincronizar en la nube.');
    } finally {
      setSyncingId(null);
    }
  };

  const handleAuthAction = async () => {
    setAuthLoading(true);
    try {
      if (user) {
        await signOutUser();
        showInfo('Sesión de Google cerrada. El guardado local sigue activo.');
      } else {
        const signedUser = await signInWithGoogle(session.sport);
        showInfo(`Conectado como ${signedUser.displayName || signedUser.email}`);
      }
    } catch (err) {
      showError(err instanceof Error ? err.message : 'No se pudo completar el inicio de sesión.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleNewSession = () => {
    setSelectedJersey(null);
    setSelectedZone(null);
    setSelectedPeriod('all');
    setActiveEventId(null);
    setSeekTimestamp(null);
    setSession((prev) => createEmptySession(prev.sport, prev.source));
    showInfo('Nueva sesión lista para analizar.');
  };

  const handleLoadSession = (loaded: AnalysisSession) => {
    setSession(loaded);
    setSelectedJersey(null);
    setSelectedZone(null);
    setSelectedPeriod('all');
    setActiveEventId(loaded.events[loaded.events.length - 1]?.id ?? null);
    setSeekTimestamp(null);
    setActiveTab('studio');
  };

  const handleDeleteLocal = (sessionId: string) => {
    setLocalSessions(deleteLocalSession(sessionId));
  };

  const handleDeleteCloud = async (sessionId: string) => {
    if (!user) return;
    try {
      await deleteCloudSession(user, sessionId);
      setCloudSessions((prev) => prev.filter((s) => s.id !== sessionId));
    } catch (err) {
      showError(err instanceof Error ? err.message : 'No se pudo eliminar de la nube.');
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col pb-20 md:pb-8">
      {/* Top Bar Contract: strictly 3 zones, 1-line controls */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-slate-200 no-print">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-8">
          <a
            href="#estudio"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('studio');
            }}
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            TactiCam Lab
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            {(
              [
                ['studio', 'Estudio'],
                ['board', 'Tablero 2D'],
                ['history', 'Historial'],
                ['report', 'Reporte'],
              ] as Array<[NavTab, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === key
                    ? 'border-blue-700 text-slate-900'
                    : 'border-transparent hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              disabled={authLoading}
              onClick={() => void handleAuthAction()}
              className="inline-flex items-center gap-2 px-4 py-2 min-h-[40px] text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
            >
              {user ? <LogOut className="w-3.5 h-3.5" /> : <Cloud className="w-3.5 h-3.5" />}
              <span>
                {authLoading
                  ? 'Conectando...'
                  : user
                    ? `${(user.displayName || 'Cuenta').split(' ')[0]} · Salir`
                    : 'Conectar Google'}
              </span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="max-w-7xl w-full mx-auto px-3 sm:px-6 pt-3 sm:pt-5 space-y-4 sm:space-y-6 flex-1">
        {/* Workspace Toolbar (Sport, Source, Angle & Session Controls) */}
        {activeTab !== 'history' && (
          <section className="bg-white border border-slate-200 rounded-2xl p-3 sm:p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 sm:gap-3 no-print">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                {(
                  [
                    ['volleyball', 'Voleibol'],
                    ['football', 'Fútbol'],
                  ] as Array<[SportType, string]>
                ).map(([sp, label]) => (
                  <button
                    key={sp}
                    type="button"
                    onClick={() => handleSportChange(sp)}
                    className={`px-2.5 sm:px-3 py-1.5 min-h-[34px] text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                      session.sport === sp
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => handleSourceChange('live')}
                  className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 min-h-[34px] text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    session.source === 'live'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>En vivo</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleSourceChange('recorded')}
                  className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 min-h-[34px] text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    session.source === 'recorded'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Video className="w-3.5 h-3.5" />
                  <span>Grabado</span>
                </button>
              </div>

              <select
                value={session.cameraAngle}
                onChange={(e) => handleAngleChange(e.target.value as CameraAngleType)}
                className="min-h-[36px] px-2.5 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-700"
                aria-label="Ángulo de cámara"
              >
                <option value="sideline">Ángulo: Lateral</option>
                <option value="baseline">Ángulo: Fondo</option>
                <option value="overhead">Ángulo: Elevada</option>
              </select>
            </div>

            <div className="flex items-center gap-2 w-full lg:w-auto">
              <input
                type="text"
                value={session.title}
                onChange={(e) =>
                  setSession((prev) => ({ ...prev, title: e.target.value.slice(0, 120) }))
                }
                aria-label="Título de la sesión"
                className="min-h-[36px] px-2.5 text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg text-slate-900 flex-1 min-w-[110px] lg:w-48"
              />

              <button
                type="button"
                onClick={handleNewSession}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[36px] text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Nueva</span>
              </button>

              <button
                type="button"
                disabled={syncingId === session.id}
                onClick={() => {
                  const saved = saveLocalSession(session);
                  setLocalSessions(saved);
                  if (user) {
                    void handleSaveCloud(session);
                  } else {
                    showInfo('Sesión guardada en el historial local de este dispositivo.');
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{user ? 'Guardar' : 'Guardar local'}</span>
              </button>
            </div>
          </section>
        )}

        {/* Inline Feedback Alert */}
        {feedback && (
          <div
            role="status"
            className={`px-4 py-3 rounded-xl border text-xs flex items-start justify-between gap-3 no-print ${
              feedback.type === 'error'
                ? 'bg-red-50 border-red-200 text-red-800'
                : 'bg-blue-50 border-blue-200 text-blue-900'
            }`}
          >
            <span className="min-w-0 break-words leading-relaxed">{feedback.text}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="font-medium underline shrink-0"
            >
              Cerrar
            </button>
          </div>
        )}

        {/* Studio Workspace (kept mounted across tab switches so loaded videos & active scans persist) */}
        <div className={activeTab === 'studio' ? 'space-y-6' : 'hidden'}>
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-7">
              <VideoAnalyzer
                sport={session.sport}
                source={session.source}
                cameraAngle={session.cameraAngle}
                courtCalibration={session.courtCalibration}
                onCalibrationChange={handleCalibrationChange}
                overlays={overlays}
                onToggleOverlay={handleToggleOverlay}
                events={session.events}
                heatPoints={session.heatPoints}
                trajectories={session.trajectories}
                highlights={highlights}
                selectedJersey={selectedJersey}
                activeEvent={activeEvent}
                seekToTimestamp={seekTimestamp}
                currentPeriodLabel={currentPeriodLabel}
                onMarkPeriod={handleMarkPeriod}
                onSelectHighlight={(eventId, ts) => {
                  setActiveEventId(eventId);
                  setSeekTimestamp(ts);
                }}
                onTimeSync={handleVideoTimeSync}
                onFrameAnalyzed={handleFrameAnalyzed}
                onClipAnalyzed={handleClipAnalyzed}
                onRecordedClipReady={() => {
                  handleSourceChange('recorded');
                  showInfo('Clip grabado listo para revisión cuadro a cuadro.');
                }}
                onOpenBoard={() => setActiveTab('board')}
                onError={showError}
              />
            </div>

            <div className="lg:col-span-5">
              <TacticalBoard
                ref={boardRef}
                sport={session.sport}
                heatPoints={session.heatPoints}
                trajectories={session.trajectories}
                players={boardPlayers}
                ball={boardBall}
                activeEvent={activeEvent}
                previousEvent={previousEvent}
                events={session.events}
                eventsCount={session.events.length}
                attackPct={session.attackPct}
                defensePct={session.defensePct}
                overlays={overlays}
                selectedJersey={selectedJersey}
                onSelectJersey={setSelectedJersey}
                selectedZone={selectedZone}
                onSelectZone={setSelectedZone}
                zoneStats={zoneStats}
                onStepEvent={handleStepEvent}
                sessionTitle={session.title}
                periodsAvailable={periodsAvailable}
                selectedPeriod={selectedPeriod}
                onSelectPeriod={setSelectedPeriod}
              />
            </div>
          </div>

          <TacticalPanels
            events={session.events}
            roster={roster}
            highlights={highlights}
            zoneStats={zoneStats}
            periodsAvailable={periodsAvailable}
            selectedPeriod={selectedPeriod}
            onSelectPeriod={setSelectedPeriod}
            activeEventId={activeEvent?.id ?? null}
            selectedJersey={selectedJersey}
            onSelectJersey={setSelectedJersey}
            selectedZone={selectedZone}
            onSelectZone={setSelectedZone}
            onSelectEvent={(ev) => {
              setActiveEventId(ev.id);
              if (session.source === 'recorded') {
                setSeekTimestamp(ev.timestampSec);
              }
            }}
          />
        </div>

        {/* Expanded 2D Tactical Board View */}
        {activeTab === 'board' && (
          <div className="space-y-6">
            <TacticalBoard
              sport={session.sport}
              heatPoints={session.heatPoints}
              trajectories={session.trajectories}
              players={boardPlayers}
              ball={boardBall}
              activeEvent={activeEvent}
              previousEvent={previousEvent}
              events={session.events}
              eventsCount={session.events.length}
              attackPct={session.attackPct}
              defensePct={session.defensePct}
              overlays={overlays}
              selectedJersey={selectedJersey}
              onSelectJersey={setSelectedJersey}
              selectedZone={selectedZone}
              onSelectZone={setSelectedZone}
              zoneStats={zoneStats}
              onStepEvent={handleStepEvent}
              sessionTitle={session.title}
              periodsAvailable={periodsAvailable}
              selectedPeriod={selectedPeriod}
              onSelectPeriod={setSelectedPeriod}
            />
            <TacticalPanels
              events={session.events}
              roster={roster}
              highlights={highlights}
              zoneStats={zoneStats}
              periodsAvailable={periodsAvailable}
              selectedPeriod={selectedPeriod}
              onSelectPeriod={setSelectedPeriod}
              activeEventId={activeEvent?.id ?? null}
              selectedJersey={selectedJersey}
              onSelectJersey={setSelectedJersey}
              selectedZone={selectedZone}
              onSelectZone={setSelectedZone}
              onSelectEvent={(ev) => {
                setActiveEventId(ev.id);
                setSeekTimestamp(ev.timestampSec);
                setActiveTab('studio');
              }}
            />
          </div>
        )}

        {/* Unified Local + Cloud History View */}
        {activeTab === 'history' && (
          <HistoryView
            localSessions={localSessions}
            cloudSessions={cloudSessions}
            user={user}
            syncingId={syncingId}
            onLoadSession={handleLoadSession}
            onSyncToCloud={(s) => void handleSaveCloud(s)}
            onDeleteLocal={handleDeleteLocal}
            onDeleteCloud={(id) => void handleDeleteCloud(id)}
            onGoToStudio={() => setActiveTab('studio')}
          />
        )}

        {/* Executive Report & Export View */}
        {activeTab === 'report' && (
          <ReportView
            session={session}
            roster={roster}
            periodBreakdown={periodBreakdown}
            highlights={highlights}
            onUpdateSummary={(summary) => {
              setSession((prev) => {
                const updated = {
                  ...prev,
                  summary,
                  updatedAtIso: new Date().toISOString(),
                };
                setLocalSessions(saveLocalSession(updated));
                return updated;
              });
            }}
            onExportBoardPng={() => boardRef.current?.exportPng()}
            onError={showError}
          />
        )}
      </main>

      {/* Mobile Bottom Thumb-Zone Navigation (< md) */}
      <nav
        aria-label="Navegación móvil"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 grid grid-cols-4 h-14 no-print"
      >
        {(
          [
            ['studio', 'Estudio', Activity],
            ['board', 'Tablero', MapIcon],
            ['history', 'Historial', FolderClock],
            ['report', 'Reporte', BarChart3],
          ] as Array<[NavTab, string, React.ComponentType<{ className?: string }>]>
        ).map(([key, label, Icon]) => {
          const active = activeTab === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => setActiveTab(key)}
              className={`flex flex-col items-center justify-center min-h-[44px] transition-colors ${
                active ? 'text-blue-700 font-semibold' : 'text-slate-500'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span className="text-[11px] leading-none mt-1">{label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
