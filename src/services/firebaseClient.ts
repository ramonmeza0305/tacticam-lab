import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type { AnalysisSession, SportType } from '../types/sports';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
      return false;
    }
    return true;
  }
}

void testConnection();

export function subscribeAuth(callback: (user: User | null) => void) {
  return onAuthStateChanged(auth, callback);
}

export async function signInWithGoogle(preferredSport: SportType = 'volleyball'): Promise<User> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const result = await signInWithPopup(auth, provider);
  await ensureUserProfile(result.user, preferredSport);
  return result.user;
}

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}

function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
  return cleaned || `sess_${Date.now()}`;
}

export async function ensureUserProfile(user: User, preferredSport: SportType): Promise<void> {
  const safeUid = sanitizeId(user.uid);
  const path = `users/${safeUid}`;
  const ref = doc(db, 'users', safeUid);

  try {
    const snap = await getDoc(ref);
    const displayName = (user.displayName || 'Analista Deportivo').slice(0, 100);
    const email = (user.email || 'usuario@tacticam.app').slice(0, 160);

    if (!snap.exists()) {
      await setDoc(ref, {
        uid: safeUid,
        displayName,
        email,
        preferredSport,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(
        ref,
        {
          displayName,
          email,
          preferredSport,
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      );
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveSessionToCloud(user: User, session: AnalysisSession): Promise<AnalysisSession> {
  await ensureUserProfile(user, session.sport);
  const safeUid = sanitizeId(user.uid);
  const safeSessionId = sanitizeId(session.id);
  const path = `users/${safeUid}/sessions/${safeSessionId}`;
  const ref = doc(db, 'users', safeUid, 'sessions', safeSessionId);

  const payloadBase = {
    id: safeSessionId,
    ownerId: safeUid,
    title: (session.title || 'Sesión Táctica').slice(0, 120),
    sport: session.sport,
    source: session.source,
    cameraAngle: session.cameraAngle,
    durationSec: Math.max(0, Math.min(86400, Number(session.durationSec) || 0)),
    attackPct: Math.max(0, Math.min(100, Number(session.attackPct) || 0)),
    defensePct: Math.max(0, Math.min(100, Number(session.defensePct) || 0)),
    summary: (session.summary || '').slice(0, 2500),
    jerseyNumbers: session.jerseyNumbers.slice(0, 40).map((j) => String(j).slice(0, 12)),
    events: session.events.slice(0, 240).map((ev) => ({
      id: String(ev.id).slice(0, 64),
      timestampSec: Number(ev.timestampSec) || 0,
      tacticalPhase: ev.tacticalPhase,
      attackingTeam: ev.attackingTeam,
      phaseConfidence: Number(ev.phaseConfidence) || 0,
      tacticalNote: String(ev.tacticalNote || '').slice(0, 180),
      ...(ev.periodLabel ? { periodLabel: String(ev.periodLabel).slice(0, 24) } : {}),
      ...(typeof ev.motionScore === 'number'
        ? { motionScore: Math.max(0, Math.min(100, Math.round(ev.motionScore))) }
        : {}),
      ...(ev.sourceKind ? { sourceKind: ev.sourceKind } : {}),
      ball: {
        detected: Boolean(ev.ball?.detected),
        videoX: Number(ev.ball?.videoX) || 50,
        videoY: Number(ev.ball?.videoY) || 50,
        courtX: Number(ev.ball?.courtX) || 50,
        courtY: Number(ev.ball?.courtY) || 50,
        actionType: ev.ball?.actionType || 'unknown',
      },
      players: (ev.players || []).slice(0, 22).map((p) => ({
        id: String(p.id).slice(0, 64),
        jerseyNumber: String(p.jerseyNumber || 'S/N').slice(0, 8),
        team: p.team === 'away' ? 'away' : 'home',
        role: p.role,
        videoX: Number(p.videoX) || 50,
        videoY: Number(p.videoY) || 50,
        courtX: Number(p.courtX) || 50,
        courtY: Number(p.courtY) || 50,
        confidence: Number(p.confidence) || 70,
        ...(p.zoneId ? { zoneId: String(p.zoneId).slice(0, 8) } : {}),
        ...(typeof p.occluded === 'boolean' ? { occluded: p.occluded } : {}),
      })),
    })),
    trajectories: session.trajectories.slice(0, 500).map((t) => ({
      id: String(t.id).slice(0, 64),
      timestampSec: Number(t.timestampSec) || 0,
      label: String(t.label || '').slice(0, 60),
      jerseyNumber: String(t.jerseyNumber || 'S/N').slice(0, 8),
      kind: t.kind,
      fromX: Number(t.fromX) || 50,
      fromY: Number(t.fromY) || 50,
      toX: Number(t.toX) || 50,
      toY: Number(t.toY) || 50,
      courtFromX: Number(t.courtFromX) || 50,
      courtFromY: Number(t.courtFromY) || 50,
      courtToX: Number(t.courtToX) || 50,
      courtToY: Number(t.courtToY) || 50,
    })),
    heatPoints: session.heatPoints.slice(0, 800).map((h) => ({
      courtX: Number(h.courtX) || 50,
      courtY: Number(h.courtY) || 50,
      videoX: Number(h.videoX) || 50,
      videoY: Number(h.videoY) || 50,
      intensity: Number(h.intensity) || 0.5,
      phase: h.phase === 'defense' ? 'defense' : 'attack',
      jerseyNumber: String(h.jerseyNumber || 'S/N').slice(0, 8),
    })),
    periods: (session.periods || []).slice(0, 12).map((pm) => ({
      id: String(pm.id).slice(0, 64),
      label: String(pm.label || 'Set 1').slice(0, 24),
      startSec: Math.max(0, Number(pm.startSec) || 0),
    })),
    ...(session.courtCalibration
      ? {
          courtCalibration: {
            mode: session.courtCalibration.mode === 'manual' ? 'manual' : 'auto',
            confidence: Number(session.courtCalibration.confidence) || 75,
            topLeft: {
              x: Number(session.courtCalibration.topLeft?.x) || 18,
              y: Number(session.courtCalibration.topLeft?.y) || 30,
            },
            topRight: {
              x: Number(session.courtCalibration.topRight?.x) || 82,
              y: Number(session.courtCalibration.topRight?.y) || 30,
            },
            bottomRight: {
              x: Number(session.courtCalibration.bottomRight?.x) || 94,
              y: Number(session.courtCalibration.bottomRight?.y) || 86,
            },
            bottomLeft: {
              x: Number(session.courtCalibration.bottomLeft?.x) || 6,
              y: Number(session.courtCalibration.bottomLeft?.y) || 86,
            },
            netTop: {
              x: Number(session.courtCalibration.netTop?.x) || 50,
              y: Number(session.courtCalibration.netTop?.y) || 26,
            },
            netBottom: {
              x: Number(session.courtCalibration.netBottom?.x) || 50,
              y: Number(session.courtCalibration.netBottom?.y) || 88,
            },
          },
        }
      : {}),
  };

  try {
    const existingSnap = await getDoc(ref);
    if (!existingSnap.exists()) {
      await setDoc(ref, {
        ...payloadBase,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(
        ref,
        {
          ...payloadBase,
          createdAt: existingSnap.data().createdAt,
          updatedAt: serverTimestamp(),
        },
      );
    }

    return {
      ...session,
      id: safeSessionId,
      ownerId: safeUid,
      cloudSynced: true,
      updatedAtIso: new Date().toISOString(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchCloudSessions(user: User): Promise<AnalysisSession[]> {
  const safeUid = sanitizeId(user.uid);
  const path = `users/${safeUid}/sessions`;
  try {
    const q = query(
      collection(db, 'users', safeUid, 'sessions'),
      where('ownerId', '==', safeUid),
      orderBy('updatedAt', 'desc'),
    );
    const snap = await getDocs(q);
    return snap.docs.map((docSnap) => {
      const data = docSnap.data();
      const createdAtIso =
        data.createdAt instanceof Timestamp ? data.createdAt.toDate().toISOString() : new Date().toISOString();
      const updatedAtIso =
        data.updatedAt instanceof Timestamp ? data.updatedAt.toDate().toISOString() : new Date().toISOString();
      return {
        id: String(data.id || docSnap.id),
        ownerId: String(data.ownerId || safeUid),
        title: String(data.title || 'Sesión Táctica'),
        sport: data.sport === 'football' ? 'football' : 'volleyball',
        source: data.source === 'recorded' ? 'recorded' : 'live',
        cameraAngle: ['sideline', 'baseline', 'overhead'].includes(data.cameraAngle)
          ? data.cameraAngle
          : 'sideline',
        durationSec: Number(data.durationSec) || 0,
        attackPct: Number(data.attackPct) || 0,
        defensePct: Number(data.defensePct) || 0,
        summary: String(data.summary || ''),
        jerseyNumbers: Array.isArray(data.jerseyNumbers) ? data.jerseyNumbers : [],
        events: Array.isArray(data.events) ? data.events : [],
        trajectories: Array.isArray(data.trajectories) ? data.trajectories : [],
        heatPoints: Array.isArray(data.heatPoints) ? data.heatPoints : [],
        periods: Array.isArray(data.periods) ? data.periods : [],
        ...(data.courtCalibration && typeof data.courtCalibration === 'object'
          ? { courtCalibration: data.courtCalibration }
          : {}),
        createdAtIso,
        updatedAtIso,
        cloudSynced: true,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function deleteCloudSession(user: User, sessionId: string): Promise<void> {
  const safeUid = sanitizeId(user.uid);
  const safeSessionId = sanitizeId(sessionId);
  const path = `users/${safeUid}/sessions/${safeSessionId}`;
  try {
    await deleteDoc(doc(db, 'users', safeUid, 'sessions', safeSessionId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
