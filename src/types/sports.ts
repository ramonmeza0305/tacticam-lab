export type SportType = 'volleyball' | 'football';
export type InputSourceType = 'live' | 'recorded';
export type CameraAngleType = 'sideline' | 'baseline' | 'overhead';
export type TacticalPhaseType = 'attack' | 'defense' | 'transition' | 'set_piece';
export type TeamSide = 'home' | 'away' | 'neutral';
export type PlayerRole = 'attacker' | 'defender' | 'setter_mid' | 'keeper_libero';
export type AnalysisSourceKind = 'frame' | 'continuous' | 'clip';

export type VirtualZoneId =
  | 'L1'
  | 'L2'
  | 'L3'
  | 'L4'
  | 'L5'
  | 'L6'
  | 'L7'
  | 'L8'
  | 'L9'
  | 'V1'
  | 'V2'
  | 'V3'
  | 'V4'
  | 'V5'
  | 'V6'
  | 'V7'
  | 'V8'
  | 'V9';

export interface Point2D {
  x: number;
  y: number;
}

export interface CourtCalibration {
  mode: 'auto' | 'manual';
  confidence: number;
  topLeft: Point2D;
  topRight: Point2D;
  bottomRight: Point2D;
  bottomLeft: Point2D;
  netTop: Point2D;
  netBottom: Point2D;
}

export interface BallDetection {
  detected: boolean;
  videoX: number;
  videoY: number;
  courtX: number;
  courtY: number;
  actionType: 'pass' | 'shot_spike' | 'serve_kick' | 'block_tackle' | 'dribble_carry' | 'unknown';
  zoneId?: VirtualZoneId;
}

export interface DetectedPlayer {
  id: string;
  jerseyNumber: string;
  team: 'home' | 'away';
  role: PlayerRole;
  videoX: number;
  videoY: number;
  courtX: number;
  courtY: number;
  confidence: number;
  zoneId?: VirtualZoneId;
  occluded?: boolean;
}

export interface TrajectorySegment {
  id: string;
  timestampSec: number;
  label: string;
  jerseyNumber: string;
  kind: 'ball' | 'attack_run' | 'defense_shift';
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  courtFromX: number;
  courtFromY: number;
  courtToX: number;
  courtToY: number;
}

export interface HeatPoint {
  courtX: number;
  courtY: number;
  videoX: number;
  videoY: number;
  intensity: number;
  phase: 'attack' | 'defense';
  jerseyNumber: string;
}

export interface PeriodMarker {
  id: string;
  label: string;
  startSec: number;
}

export interface AnalysisEvent {
  id: string;
  timestampSec: number;
  tacticalPhase: TacticalPhaseType;
  attackingTeam: TeamSide;
  phaseConfidence: number;
  tacticalNote: string;
  ball: BallDetection;
  players: DetectedPlayer[];
  periodLabel?: string;
  motionScore?: number;
  sourceKind?: AnalysisSourceKind;
}

export interface ActionHighlight {
  eventId: string;
  timestampSec: number;
  label: string;
  score: number;
  phase: TacticalPhaseType;
  periodLabel?: string;
  jerseyNumbers: string[];
}

export interface PeriodBreakdown {
  label: string;
  eventCount: number;
  attackPct: number;
  defensePct: number;
  activeHighlightCount: number;
  topJerseys: string[];
  startSec: number;
}

export interface JerseySummary {
  jerseyNumber: string;
  team: 'home' | 'away';
  appearances: number;
  attackActions: number;
  defenseActions: number;
  passes: number;
  shotsSpikes: number;
  servesKicks: number;
  blocksTackles: number;
  avgConfidence: number;
  topZoneLabel: string;
  primaryRole: PlayerRole;
  avgCourtX: number;
  avgCourtY: number;
}

export interface ZoneActivityStat {
  zoneId: VirtualZoneId;
  half: 'home' | 'away';
  label: string;
  shortDesc: string;
  playerAppearances: number;
  attackCount: number;
  defenseCount: number;
  ballTouches: number;
  sharePct: number;
}

export interface AnalysisSession {
  id: string;
  ownerId: string;
  title: string;
  sport: SportType;
  source: InputSourceType;
  cameraAngle: CameraAngleType;
  durationSec: number;
  attackPct: number;
  defensePct: number;
  summary: string;
  jerseyNumbers: string[];
  events: AnalysisEvent[];
  trajectories: TrajectorySegment[];
  heatPoints: HeatPoint[];
  periods?: PeriodMarker[];
  courtCalibration?: CourtCalibration;
  createdAtIso: string;
  updatedAtIso: string;
  cloudSynced?: boolean;
}

export interface OverlayVisibility {
  heatmap: boolean;
  trajectories: boolean;
  players: boolean;
  phaseZones: boolean;
  opticalFlow: boolean;
  zones: boolean;
}

export interface FrameAnalysisResponse {
  tacticalPhase: TacticalPhaseType;
  attackingTeam: TeamSide;
  phaseConfidence: number;
  tacticalNote: string;
  ball: BallDetection;
  players: Array<Omit<DetectedPlayer, 'id'>>;
  trajectories: Array<Omit<TrajectorySegment, 'id' | 'timestampSec'>>;
  heatZones: HeatPoint[];
  courtCalibration?: CourtCalibration;
}

export interface ClipFrameAnalysis extends FrameAnalysisResponse {
  timestampSec: number;
}

export interface ClipAnalysisResponse {
  startSec: number;
  endSec: number;
  events: ClipFrameAnalysis[];
  clipSummary?: string;
  courtCalibration?: CourtCalibration;
}
