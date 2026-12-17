import { readFile } from "node:fs/promises";
import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

const projectId = process.env.FIREBASE_PROJECT_ID;
if (!projectId || !process.argv[2]) throw new Error("Set FIREBASE_PROJECT_ID and provide the private export path.");
const data = JSON.parse(await readFile(process.argv[2], "utf8"));
initializeApp({ credential: applicationDefault(), projectId });
const auth = getAuth();
const db = getFirestore();
let failures = 0;
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(
    Object.keys(value).sort().map(key => [key, canonical(value[key])])
  );
  return value;
}
for (const collection of ["profiles", "user_app_data", "user_reports", "activity_events", "page_views", "favorite_picks", "admin_notifications"]) {
  const actual = (await db.collection(collection).count().get()).data().count;
  const expected = (data[collection] || []).length;
  console.log(collection, { expected, actual });
  if (actual !== expected) failures++;
}
let matchingUsers = 0;
for (let i = 0; i < data.auth_users.length; i += 100) {
  const batch = data.auth_users.slice(i, i + 100);
  const result = await auth.getUsers(batch.map(u => ({ uid: u.id })));
  for (const user of result.users) {
    const expected = batch.find(u => u.id === user.uid);
    if (expected && user.email?.toLowerCase() === expected.email?.toLowerCase()) matchingUsers++;
  }
}
console.log("Matching accounts", matchingUsers, "/", data.auth_users.length);
if (matchingUsers !== data.auth_users.length) failures++;
let matchingLibraries = 0;
for (const row of data.user_app_data || []) {
  const snap = await db.collection("user_app_data").doc(row.user_id).get();
  if (snap.exists && JSON.stringify(canonical(snap.data().data)) === JSON.stringify(canonical(row.data))) matchingLibraries++;
}
console.log("Matching library documents", matchingLibraries, "/", (data.user_app_data || []).length);
if (matchingLibraries !== (data.user_app_data || []).length) failures++;
for (const profile of (data.profiles || []).filter(p => p.is_admin)) {
  if (!(await db.collection("admins").doc(profile.id).get()).exists) failures++;
}
if (failures) {
  console.error("Verification found mismatches:", failures);
  process.exitCode = 1;
} else console.log("Verification passed.");
