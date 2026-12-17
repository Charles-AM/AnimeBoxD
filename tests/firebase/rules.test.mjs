import { readFile } from "node:fs/promises";
import { after, before, beforeEach, test } from "node:test";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, updateDoc, serverTimestamp } from "firebase/firestore";

let env;
before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-animeboxd",
    firestore: { rules: await readFile("firestore.rules", "utf8") }
  });
});
beforeEach(async () => { await env.clearFirestore(); });
after(async () => { if (env) await env.cleanup(); });

test("private library belongs to its owner", async () => {
  const alice = env.authenticatedContext("alice").firestore();
  const bob = env.authenticatedContext("bob").firestore();
  const ref = doc(alice, "user_app_data", "alice");
  await assertSucceeds(setDoc(ref, { data: { library: [] }, updated_at: serverTimestamp() }));
  await assertSucceeds(getDoc(ref));
  await assertFails(getDoc(doc(bob, "user_app_data", "alice")));
  await assertFails(setDoc(doc(bob, "user_app_data", "alice"), { data: {}, updated_at: serverTimestamp() }));
});

test("users cannot grant themselves administrator access", async () => {
  const alice = env.authenticatedContext("alice", { email: "alice@example.com" }).firestore();
  await assertFails(setDoc(doc(alice, "admins", "alice"), { role: "admin" }));
  const profile = doc(alice, "profiles", "alice");
  await assertSucceeds(setDoc(profile, {
    email: "alice@example.com", username: "Alice", avatar: "✨", bio: "", is_public: false,
    created_at: serverTimestamp(), last_seen: serverTimestamp()
  }));
  await assertFails(updateDoc(profile, { is_admin: true }));
});

test("only admins read reports and analytics from other users", async () => {
  const guest = env.unauthenticatedContext().firestore();
  const alice = env.authenticatedContext("alice").firestore();
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), "admins", "admin"), { role: "admin" });
  });
  const admin = env.authenticatedContext("admin").firestore();
  const report = doc(guest, "user_reports", "report1");
  await assertSucceeds(setDoc(report, { user_id: null, name: "", email: "", category: "Suggestion",
    priority: "Normal", message: "Hello", status: "new", created_at: serverTimestamp() }));
  await assertFails(getDoc(doc(alice, "user_reports", "report1")));
  await assertSucceeds(getDoc(doc(admin, "user_reports", "report1")));
  await assertFails(setDoc(doc(guest, "page_views", "view1"), {
    session_id: "session", user_id: "alice", page: "home", referrer: "", created_at: serverTimestamp()
  }));
});

test("anonymous users own their library and may link their verified email", async () => {
  const guest = env.authenticatedContext("guest", { firebase: { sign_in_provider: "anonymous" } }).firestore();
  const profile = doc(guest, "profiles", "guest");
  await assertSucceeds(setDoc(profile, { email: "", username: "Guest", avatar: "✨", bio: "", is_public: false,
    created_at: serverTimestamp(), last_seen: serverTimestamp() }));
  await assertSucceeds(setDoc(doc(guest, "user_app_data", "guest"), { data: { library: [] }, updated_at: serverTimestamp() }));
  await assertFails(updateDoc(profile, { email: "someone@example.com" }));
  const linked = env.authenticatedContext("guest", { email: "guest@example.com" }).firestore();
  await assertSucceeds(updateDoc(doc(linked, "profiles", "guest"), { email: "guest@example.com" }));
  await assertFails(updateDoc(doc(linked, "profiles", "guest"), { email: "other@example.com" }));
});

test("legacy admin notifications are private to administrators", async () => {
  const user = env.authenticatedContext("user").firestore();
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, "admins", "admin"), { role: "admin" });
    await setDoc(doc(db, "admin_notifications", "notice"), { title: "Notice" });
  });
  const admin = env.authenticatedContext("admin").firestore();
  await assertFails(getDoc(doc(user, "admin_notifications", "notice")));
  await assertSucceeds(getDoc(doc(admin, "admin_notifications", "notice")));
  await assertFails(setDoc(doc(admin, "admin_notifications", "other"), { title: "Other" }));
});
