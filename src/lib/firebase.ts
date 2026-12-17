import { createDefaultData, normalizeAppData } from "./storage";
import type { AdminDashboardData, AdminPageView, AppData } from "../types/anime";

// Public Firebase web identifiers. Security is enforced by Firestore rules and Auth.
// Environment variables allow a separate project for local development or previews.
const config = {
  apiKey: (import.meta.env.VITE_FIREBASE_API_KEY as string | undefined) || "AIzaSyDO3yyLv4Hat-5ozw1OPXcXCKfLpVedCps",
  authDomain: (import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined) || "animeboxd-2acda.firebaseapp.com",
  projectId: (import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined) || "animeboxd-2acda",
  appId: (import.meta.env.VITE_FIREBASE_APP_ID as string | undefined) || "1:566568407027:web:41060d9658d0f6558dcc86"
};
export const isFirebaseConfigured = Object.values(config).every(Boolean);
const siteUrl = () => (import.meta.env.VITE_SITE_URL as string | undefined) || window.location.origin + "/";
const SESSION_KEY = "animeboxd_session_id";

export function getOrCreateSessionId() {
  try {
    let id = sessionStorage.getItem(SESSION_KEY);
    if (!id) {
      id = crypto.randomUUID();
      sessionStorage.setItem(SESSION_KEY, id);
    }
    return id;
  } catch {
    return "unknown";
  }
}

// Firebase services are initialized lazily when the configured app needs them.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sdk = Record<string, any>;
type Services = { auth: Sdk; db: Sdk; authApi: Sdk; fs: Sdk };
let services: Promise<Services> | undefined;

function connect(): Promise<Services> {
  if (!isFirebaseConfigured) return Promise.reject(new Error("Firebase is not configured."));
  if (!services) {
    services = (async () => {
      const [appApi, authApi, fs] = await Promise.all([
        import("firebase/app"),
        import("firebase/auth"),
        import("firebase/firestore")
      ]) as Sdk[];
      const app = appApi.initializeApp(config);
      const auth = authApi.getAuth(app);
      const db = fs.getFirestore(app);
      await auth.authStateReady();
      return { auth, db, authApi, fs };
    })().catch((error) => {
      services = undefined;
      throw error;
    });
  }
  return services;
}

export type CloudUser = {
  id: string;
  email?: string;
  is_anonymous?: boolean;
  created_at?: string;
  user_metadata: { username?: string; avatar?: string };
};
export type CloudProfile = {
  id: string;
  email?: string;
  username: string;
  avatar: string;
  bio: string;
  is_public: boolean;
  is_admin?: boolean;
  created_at?: string;
  last_seen?: string;
};

function mapUser(user: Sdk): CloudUser {
  return {
    id: user.uid,
    is_anonymous: Boolean(user.isAnonymous),
    email: user.email || undefined,
    created_at: user.metadata?.creationTime ? new Date(user.metadata.creationTime).toISOString() : undefined,
    user_metadata: { username: user.displayName || undefined, avatar: "✨" }
  };
}

function clean<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function plain(value: unknown): unknown {
  if (value && typeof value === "object" && "toDate" in value && typeof value.toDate === "function") {
    return (value.toDate() as Date).toISOString();
  }
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)]));
  }
  return value;
}

function snapshotRow(snapshot: Sdk): Record<string, unknown> & { id: string } {
  return { ...plain(snapshot.data()) as Record<string, unknown>, id: snapshot.id as string };
}

export function userToProfileFallback(user: CloudUser): CloudProfile {
  return {
    id: user.id,
    email: user.email,
    username: user.user_metadata.username || user.email?.split("@")[0] || (user.is_anonymous ? "Guest" : "Anime fan"),
    avatar: user.user_metadata.avatar || "✨",
    bio: "",
    is_public: false,
    created_at: user.created_at
  };
}

export async function getCurrentSession() {
  const { auth } = await connect();
  if (auth.currentUser && !auth.currentUser.emailVerified && auth.currentUser.providerData.some((p: Sdk) => p.providerId === "password")) {
    const { authApi } = await connect();
    await authApi.signOut(auth);
    return null;
  }
  return auth.currentUser ? { user: mapUser(auth.currentUser) } : null;
}

export async function completeAuthSessionFromUrl() {
  const session = await getCurrentSession();
  return { type: "", session };
}

async function ensureCloudData(user: CloudUser) {
  const { db, fs } = await connect();
  const ref = fs.doc(db, "user_app_data", user.id);
  await fs.runTransaction(db, async (transaction: Sdk) => {
    const existing = await transaction.get(ref);
    if (!existing.exists()) {
      const data = createDefaultData();
      data.settings.username = userToProfileFallback(user).username;
      transaction.set(ref, { data: clean(data), updated_at: fs.serverTimestamp() });
    }
  });
}

export async function loadProfile(id: string): Promise<CloudProfile | null> {
  const { db, fs } = await connect();
  const snap = await fs.getDoc(fs.doc(db, "profiles", id));
  if (!snap.exists()) return null;
  const row = snapshotRow(snap) as CloudProfile;
  // Roles live in a separate, server-managed collection.
  const admin = await fs.getDoc(fs.doc(db, "admins", id));
  return { ...row, is_admin: admin.exists() };
}

export async function upsertProfile(profile: CloudProfile) {
  const { db, fs } = await connect();
  const ref = fs.doc(db, "profiles", profile.id);
  const existing = await fs.getDoc(ref);
  const fields = {
    username: profile.username, avatar: profile.avatar, bio: profile.bio,
    is_public: profile.is_public
  };
  if (existing.exists()) {
    await fs.updateDoc(ref, { ...fields, ...(profile.email && !existing.data().email ? { email: profile.email } : {}), last_seen: fs.serverTimestamp() });
  } else {
    await fs.setDoc(ref, {
      ...fields, email: profile.email || "", created_at: fs.serverTimestamp(),
      last_seen: fs.serverTimestamp()
    });
  }
}

export async function markProfileSeen(id: string) {
  const { db, fs } = await connect();
  await fs.updateDoc(fs.doc(db, "profiles", id), { last_seen: fs.serverTimestamp() });
}

async function notifyAdmin(kind: "signup" | "favorite") {
  if (import.meta.env.VITE_ADMIN_NOTIFICATIONS_ENABLED !== "true") return;
  try {
    const { auth } = await connect();
    const token = await auth.currentUser?.getIdToken();
    if (!token) return;
    await fetch("/.netlify/functions/notify", {
      method: "POST", keepalive: true, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ kind })
    });
  } catch {
    // Notifications never block account or library actions.
  }
}

export async function completeCloudSessionUser(user: CloudUser) {
  let profile = await loadProfile(user.id);
  if (!profile) {
    await upsertProfile(userToProfileFallback(user));
    profile = await loadProfile(user.id);
  }
  await ensureCloudData(user);
  await markProfileSeen(user.id).catch(() => undefined);
  await logActivityEvent(user.id, "sign_in").catch(() => undefined);
  if (!user.is_anonymous) void notifyAdmin("signup");
  return profile || userToProfileFallback(user);
}

export async function signUpWithEmail(email: string, password: string, username: string) {
  const { auth, authApi } = await connect();
  const credential = await authApi.createUserWithEmailAndPassword(auth, email, password);
  await authApi.updateProfile(credential.user, { displayName: username });
  const user = mapUser(credential.user);
  try {
    await upsertProfile({ ...userToProfileFallback(user), username });
    await ensureCloudData(user);
    await logActivityEvent(user.id, "sign_up", { method: "password" }).catch(() => undefined);
    await authApi.sendEmailVerification(credential.user, { url: siteUrl() });
  } finally {
    await authApi.signOut(auth);
  }
  return { user: null, session: null };
}

export async function signInWithEmail(email: string, password: string) {
  const { auth, authApi } = await connect();
  const credential = await authApi.signInWithEmailAndPassword(auth, email, password);
  if (!credential.user.emailVerified) {
    await authApi.signOut(auth);
    throw new Error("Email not confirmed");
  }
  const user = mapUser(credential.user);
  await completeCloudSessionUser(user);
  return { user, session: { user } };
}

export async function signInAsGuest() {
  const { auth, authApi } = await connect();
  const current = auth.currentUser || (await authApi.signInAnonymously(auth)).user;
  const user = mapUser(current);
  await completeCloudSessionUser(user);
  return user;
}

export async function linkGuestWithGoogle(data: AppData) {
  const { auth, authApi } = await connect();
  const guest = auth.currentUser;
  if (!guest?.isAnonymous) throw new Error("Your guest session has ended.");
  const provider = new authApi.GoogleAuthProvider();
  try {
    const linked = await authApi.linkWithPopup(guest, provider);
    await linked.user.getIdToken(true);
    await saveCloudData(guest.uid, data);
    const profile = await loadProfile(linked.user.uid);
    if (profile) await upsertProfile({ ...profile, username: profile.username === 'Guest' ? linked.user.displayName || 'Anime fan' : profile.username, email: linked.user.email || undefined });
  } catch (error) {
    if ((error as { code?: string }).code !== "auth/credential-already-in-use") throw error;
    const credential = authApi.GoogleAuthProvider.credentialFromError(error);
    if (!credential) throw new Error("Google could not finish linking. Your guest library remains on this device.");
    await saveCloudData(guest.uid, data);
    const backupKey = `animeboxd-guest-recovery-${guest.uid}`;
    const guestPick = await loadMyFavoritePick(guest.uid);
    localStorage.setItem(backupKey, JSON.stringify({ data, guestPick, guestUid: guest.uid }));
    const signed = await authApi.signInWithCredential(auth, credential);
    localStorage.setItem(backupKey, JSON.stringify({ data, guestPick, guestUid: guest.uid, targetUid: signed.user.uid }));
    try {
      const existing = await loadCloudData(signed.user.uid);
    const { mergeGuestData } = await import("./merge-guest");
    await saveCloudData(signed.user.uid, mergeGuestData(existing, data));
    if (guestPick && !(await loadMyFavoritePick(signed.user.uid))) {
      await submitFavoritePick({ userId: signed.user.uid, mediaType: guestPick.media_type, malId: guestPick.mal_id ?? undefined, title: guestPick.title, imageUrl: guestPick.image_url || undefined, reason: guestPick.reason });
    }
      localStorage.removeItem(backupKey);
      await completeCloudSessionUser(mapUser(signed.user));
    } catch {
      // The next session restore retries the saved merge.
      window.location.reload();
      return;
    }
  }
  window.location.reload();
}

export async function recoverGuestMerges(userId: string) {
  const prefix = "animeboxd-guest-recovery-";
  for (const key of Object.keys(localStorage).filter((item) => item.startsWith(prefix))) {
    const raw = localStorage.getItem(key);
    if (!raw) continue;
    const backup = JSON.parse(raw) as { targetUid?: string; data: AppData; guestPick?: FavoritePick };
    if (backup.targetUid !== userId) continue;
    const { mergeGuestData } = await import("./merge-guest");
    const existing = await loadCloudData(userId);
    await saveCloudData(userId, mergeGuestData(existing, backup.data));
    if (backup.guestPick && !(await loadMyFavoritePick(userId))) {
      const pick = backup.guestPick;
      await submitFavoritePick({ userId, mediaType: pick.media_type, malId: pick.mal_id ?? undefined, title: pick.title, imageUrl: pick.image_url || undefined, reason: pick.reason });
    }
    localStorage.removeItem(key);
  }
}

export async function signInWithGoogle() {
  const { auth, authApi } = await connect();
  const credential = await authApi.signInWithPopup(auth, new authApi.GoogleAuthProvider());
  await completeCloudSessionUser(mapUser(credential.user));
  window.location.reload();
}

export async function resendSignupConfirmation(email: string, password: string) {
  const { auth, authApi } = await connect();
  // Firebase requires an authenticated user to send another verification email.
  const credential = await authApi.signInWithEmailAndPassword(auth, email, password);
  try {
    if (!credential.user.emailVerified) await authApi.sendEmailVerification(credential.user, { url: siteUrl() });
  } finally {
    await authApi.signOut(auth);
  }
}

export async function sendPasswordResetEmail(email: string) {
  const { auth, authApi } = await connect();
  await authApi.sendPasswordResetEmail(auth, email, { url: siteUrl() });
}

export async function updateCloudPassword(password: string) {
  const { auth, authApi } = await connect();
  if (!auth.currentUser) throw new Error("Sign in again to update your password.");
  await authApi.updatePassword(auth.currentUser, password);
}

export async function signOutCloud() {
  const { auth, authApi } = await connect();
  await authApi.signOut(auth);
}

export async function loadCloudData(id: string): Promise<AppData> {
  const { db, fs } = await connect();
  const snap = await fs.getDoc(fs.doc(db, "user_app_data", id));
  return normalizeAppData(snap.exists() ? snap.data().data as Partial<AppData> : undefined);
}

export async function saveCloudData(id: string, data: AppData) {
  const { db, fs } = await connect();
  await fs.setDoc(fs.doc(db, "user_app_data", id), {
    data: clean(data), updated_at: fs.serverTimestamp()
  });
}

export async function logActivityEvent(id: string, eventType: string, metadata: Record<string, unknown> = {}) {
  const { db, fs } = await connect();
  await fs.addDoc(fs.collection(db, "activity_events"), {
    user_id: id, event_type: eventType, metadata: clean(metadata), created_at: fs.serverTimestamp()
  });
}

export async function logPageView(page: string, userId?: string | null) {
  if (!isFirebaseConfigured) return;
  try {
    const { db, fs } = await connect();
    await fs.addDoc(fs.collection(db, "page_views"), {
      session_id: getOrCreateSessionId(), user_id: userId || null,
      page: page.slice(0, 100), referrer: document.referrer ? new URL(document.referrer).origin.slice(0, 1000) : "",
      created_at: fs.serverTimestamp()
    });
  } catch {
    // Analytics must never interrupt browsing.
  }
}

export async function createReport(payload: { userId?: string; name?: string; email?: string; category: string; priority?: string; message: string }) {
  const { db, fs } = await connect();
  await fs.addDoc(fs.collection(db, "user_reports"), {
    user_id: payload.userId || null, name: payload.name || "", email: payload.email || "",
    category: payload.category, priority: payload.priority || "Normal",
    message: payload.message, status: "new", created_at: fs.serverTimestamp()
  });
}

export type FavoriteMediaType = "anime" | "manga" | "manhwa";
export type FavoritePick = {
  id: string; user_id?: string | null; media_type: FavoriteMediaType;
  mal_id?: number | null; title: string; image_url?: string | null; reason: string; created_at: string;
};

export async function submitFavoritePick(payload: {
  userId?: string | null; mediaType: FavoriteMediaType; malId?: number;
  title: string; imageUrl?: string; reason: string;
}) {
  const { db, fs } = await connect();
  // The account ID is the document ID, enforcing one pick per account.
  const id = payload.userId || getOrCreateSessionId();
  const ref = fs.doc(db, "favorite_picks", id);
  await fs.setDoc(ref, {
    user_id: payload.userId || null, session_id: getOrCreateSessionId(),
    media_type: payload.mediaType, mal_id: payload.malId ?? null,
    title: payload.title, image_url: payload.imageUrl || "", reason: payload.reason.trim(),
    created_at: fs.serverTimestamp()
  });
  if (payload.userId) void notifyAdmin("favorite");
}

export async function loadMyFavoritePick(id: string): Promise<FavoritePick | null> {
  const { db, fs } = await connect();
  const snap = await fs.getDoc(fs.doc(db, "favorite_picks", id));
  return snap.exists() ? snapshotRow(snap) as FavoritePick : null;
}

export async function loadFavoritePicks(limit = 50): Promise<FavoritePick[]> {
  const { db, fs } = await connect();
  const snaps = await fs.getDocs(fs.query(fs.collection(db, "favorite_picks"), fs.orderBy("created_at", "desc"), fs.limit(limit)));
  return snaps.docs.map(snapshotRow) as FavoritePick[];
}

export async function loadAdminDashboard(): Promise<AdminDashboardData> {
  const { db, fs } = await connect();
  const recent = (name: string, count: number) =>
    fs.getDocs(fs.query(fs.collection(db, name), fs.orderBy("created_at", "desc"), fs.limit(count)));
  const since = new Date(Date.now() - 30 * 86400000);
  const [profiles, reports, activity, picks, legacyNotifications, views, allCount, signedCount] = await Promise.all([
    recent("profiles", 100), recent("user_reports", 50), recent("activity_events", 100),
    recent("favorite_picks", 50), recent("admin_notifications", 50),
    fs.getDocs(fs.query(fs.collection(db, "page_views"), fs.where("created_at", ">=", since), fs.orderBy("created_at", "desc"), fs.limit(5000))),
    fs.getCountFromServer(fs.collection(db, "page_views")),
    fs.getCountFromServer(fs.query(fs.collection(db, "page_views"), fs.where("user_id", "!=", null)))
  ]);
  const profileRows = await Promise.all(profiles.docs.map(async (doc: Sdk) => {
    const row = snapshotRow(doc);
    const dataSnap = await fs.getDoc(fs.doc(db, "user_app_data", doc.id));
    const data = dataSnap.exists() ? dataSnap.data().data as Partial<AppData> : undefined;
    const admin = await fs.getDoc(fs.doc(db, "admins", doc.id));
    return {
      ...row, is_admin: admin.exists(),
      anime_count: data?.library?.length || 0, manga_count: data?.mangaLibrary?.length || 0,
      report_count: reports.docs.filter((r: Sdk) => r.data().user_id === doc.id).length,
      latest_activity: activity.docs.find((a: Sdk) => a.data().user_id === doc.id)?.data().created_at?.toDate().toISOString()
    };
  }));
  const importedNotifications = legacyNotifications.docs.map(snapshotRow);
  const latestImported = importedNotifications[0]?.created_at as string | undefined;
  const notifications = [
    ...profiles.docs.map((doc: Sdk) => {
      const row = snapshotRow(doc);
      return { id: "signup-" + doc.id, kind: "signup", title: "New user signup", body: String(row.username || "Anime fan"), is_read: false, created_at: row.created_at };
    }),
    ...reports.docs.map((doc: Sdk) => {
      const row = snapshotRow(doc);
      return { id: "report-" + doc.id, kind: "report", title: "New user report", body: String(row.message || "").slice(0, 160), is_read: false, created_at: row.created_at };
    }),
    ...picks.docs.map((doc: Sdk) => {
      const row = snapshotRow(doc);
      return { id: "pick-" + doc.id, kind: "favorite", title: "New favorite pick", body: String(row.title || ""), is_read: false, created_at: row.created_at };
    })
  ].filter((item) => !latestImported || String(item.created_at) > latestImported)
    .concat(importedNotifications as any[])
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 50);
  return {
    profiles: profileRows, reports: reports.docs.map(snapshotRow),
    activity: activity.docs.map(snapshotRow), notifications,
    pageViews: views.docs.map(snapshotRow) as AdminPageView[],
    allTimePageViewCount: allCount.data().count,
    allTimeSignedInViewCount: signedCount.data().count,
    allTimeSessionCount: 0
  } as unknown as AdminDashboardData;
}

export async function deleteCloudAccount() {
  const { auth, authApi, db, fs } = await connect();
  const user = auth.currentUser;
  if (!user) throw new Error("Sign in again before deleting your account.");
  // Reauthentication is required before deleting any data.
  const google = user.providerData.some((provider: Sdk) => provider.providerId === "google.com");
  if (google) {
    await authApi.reauthenticateWithPopup(user, new authApi.GoogleAuthProvider());
  } else if (!user.isAnonymous) {
    const password = window.prompt("Enter your password to delete your account.");
    if (!password || !user.email) throw new Error("Account deletion cancelled.");
    await authApi.reauthenticateWithCredential(user, authApi.EmailAuthProvider.credential(user.email, password));
  }
  const uid = user.uid as string;
  for (const collection of ["activity_events", "user_reports", "page_views", "favorite_picks"]) {
    const matches = await fs.getDocs(fs.query(fs.collection(db, collection), fs.where("user_id", "==", uid)));
    for (const doc of matches.docs) await fs.deleteDoc(doc.ref);
  }
  await fs.deleteDoc(fs.doc(db, "user_app_data", uid));
  await fs.deleteDoc(fs.doc(db, "profiles", uid));
  await fs.deleteDoc(fs.doc(db, "admins", uid));
  await authApi.deleteUser(user);
}
