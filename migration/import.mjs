import { readFile } from "node:fs/promises";
import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

const args = process.argv.slice(2);
const input = args.find(arg => !arg.startsWith("--"));
if (!input) throw new Error("Usage: node import.mjs <export.json> [--apply]");
const data = JSON.parse(await readFile(input, "utf8"));
if (data.version !== 1 || !Array.isArray(data.auth_users)) throw new Error("Unsupported export.");
const apply = args.includes("--apply");
const projectId = process.env.FIREBASE_PROJECT_ID;
if (!projectId) throw new Error("Set FIREBASE_PROJECT_ID to the destination project.");
const users = data.auth_users;
const supported = [];
const unsupported = [];
for (const u of users) {
  const hash = u.password_hash || "";
  const google = (u.identities || []).find(i => i.provider === "google" && i.subject);
  if (!u.email || (hash && !/^\$2[aby]\$\d\d\$/.test(hash)) || (!hash && !google)) {
    unsupported.push(u.id);
    continue;
  }
  const record = { uid: u.id, email: u.email, emailVerified: Boolean(u.email_verified) };
  if (u.metadata?.username) record.displayName = String(u.metadata.username);
  if (u.created_at) record.metadata = { creationTime: new Date(u.created_at).toUTCString() };
  if (hash) record.passwordHash = Buffer.from(hash, "utf8");
  if (google) record.providerData = [{ providerId: "google.com", uid: google.subject, email: u.email }];
  supported.push({ record, hasPassword: Boolean(hash) });
}
console.log(JSON.stringify({ users: users.length, supported: supported.length, unsupported: unsupported.length,
  profiles: data.profiles?.length, appData: data.user_app_data?.length, apply }, null, 2));
if (unsupported.length) {
  console.error("Unsupported user IDs:", unsupported.join(", "));
  throw new Error("Resolve unsupported accounts before importing. No writes performed.");
}
if (!apply) {
  console.log("Dry run complete. No remote writes performed.");
  process.exit(0);
}

initializeApp({ credential: applicationDefault(), projectId });
const auth = getAuth();
const db = getFirestore();
// Never overwrite an existing destination account.
for (const { record } of supported) {
  try {
    await auth.getUser(record.uid);
    throw new Error("Destination UID already exists: " + record.uid);
  } catch (error) {
    if (error.code !== "auth/user-not-found") throw error;
  }
  try {
    const existing = await auth.getUserByEmail(record.email);
    throw new Error("Destination email already exists: " + existing.uid);
  } catch (error) {
    if (error.code !== "auth/user-not-found") throw error;
  }
}
for (const hasPassword of [true, false]) {
  const group = supported.filter(u => u.hasPassword === hasPassword);
  for (let offset = 0; offset < group.length; offset += 1000) {
    const batch = group.slice(offset, offset + 1000).map(u => u.record);
    const result = await auth.importUsers(batch, hasPassword ? { hash: { algorithm: "BCRYPT" } } : undefined);
    if (result.failureCount) {
      console.error(result.errors.map(e => ({ index: e.index, reason: e.error.code })));
      throw new Error("Partial auth import. Review destination before resuming.");
    }
  }
}
// Existing members should not generate new signup emails after cutover.
for (const { record } of supported) {
  await db.collection("notification_deliveries").doc("signup_" + record.uid)
    .create({ status: "migrated", created_at: new Date() });
}
const timestamp = value => value ? new Date(value) : new Date();
async function create(collection, id, value) {
  if (!id || String(id).includes("/")) throw new Error("Invalid document ID.");
  await db.collection(collection).doc(String(id)).create(value);
}
for (const p of data.profiles || []) {
  await create("profiles", p.id, {
    email: p.email || "", username: p.username || "Anime fan", avatar: p.avatar || "✨",
    bio: p.bio || "", is_public: Boolean(p.is_public),
    created_at: timestamp(p.created_at), last_seen: timestamp(p.last_seen || p.created_at)
  });
  if (p.is_admin) await create("admins", p.id, { role: "admin" });
}
for (const row of data.user_app_data || []) {
  await create("user_app_data", row.user_id, { data: row.data || {}, updated_at: timestamp(row.updated_at) });
}
for (const collection of ["user_reports", "activity_events", "page_views", "favorite_picks", "admin_notifications"]) {
  for (const row of data[collection] || []) {
    const { id, ...fields } = row;
    const docId = collection === "favorite_picks" ? (row.user_id || row.session_id) : id;
    if (collection === "page_views") fields.referrer = fields.referrer || "";
    await create(collection, docId, { ...fields, created_at: timestamp(fields.created_at) });
  }
}
console.log("Import completed. Verify counts and test sign-in before switching production.");
