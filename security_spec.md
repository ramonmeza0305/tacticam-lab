# Security Specification — TactiCam Lab Firestore

## 1. Data Invariants
1. **Owner-Isolated Profiles**: A `UserProfile` at `/users/{userId}` can only be read or written by the authenticated, email-verified user whose `request.auth.uid == userId` and `data.uid == userId`. List queries on `/users` are strictly denied to prevent user enumeration and PII scraping.
2. **Master Gate Session Ownership**: Every `AnalysisSession` at `/users/{userId}/sessions/{sessionId}` requires the parent `/users/{userId}` document to exist (`exists(...)`), `data.ownerId == request.auth.uid`, and `userId == request.auth.uid`.
3. **Immutable Identity & Temporal Integrity**: `uid`, `id`, `ownerId`, and `createdAt` are immutable after creation. `createdAt` must equal `request.time` on creation, and `updatedAt` must equal `request.time` on creation and every update.
4. **Bounded Resource & Anti-Shadow Fields**: Every document enforces exact allowlisted keys (`hasAll` + `hasOnly`), strict string `.size()` bounds, valid path IDs (`^[a-zA-Z0-9_\-]+$`, max 128 chars), and bounded array sizes (`jerseyNumbers <= 30`, `events <= 120`, `trajectories <= 200`, `heatPoints <= 400`).

## 2. The "Dirty Dozen" Attack Payloads (All Must Fail with PERMISSION_DENIED)
1. **Unauthenticated Profile Read**: Read `/users/userA` with `request.auth == null`.
2. **Cross-User Profile Read (PII Leak)**: Authenticated `userB` attempts `get` on `/users/userA`.
3. **User Collection Enumeration**: Authenticated `userA` attempts `list` on `/users`.
4. **Shadow Field Injection on Profile**: `userA` creates `/users/userA` with an extra `{ "isAdmin": true }` field.
5. **Unverified Email Spoofing**: Authenticated user with `email_verified: false` attempts to create `/users/userA`.
6. **UID Spoofing in Profile**: `userA` creates `/users/userA` with `data.uid = "userB"`.
7. **Orphan Session Creation (Bypassing Master Gate)**: `userA` creates `/users/userA/sessions/s1` when `/users/userA` does not exist.
8. **Cross-Tenant Session Write**: `userB` creates `/users/userA/sessions/s1` with `ownerId: "userB"`.
9. **ID Poisoning**: `userA` attempts to create `/users/userA/sessions/invalid..path$char` or a 200-character ID.
10. **Client Timestamp Forgery**: `userA` creates a session with `createdAt` set to a client-forged past timestamp instead of `request.time`.
11. **Immutable Owner Tampering on Update**: `userA` updates `/users/userA/sessions/s1` attempting to modify `ownerId` or `createdAt`.
12. **Unbounded Array / Payload Exhaustion**: `userA` writes a session with `events.size() == 121` or `summary.size() > 1500`.
