import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, FieldValue } from "firebase-admin/firestore";

// Secrets are available only to the Netlify function runtime.
function services() {
  if (!process.env.FIREBASE_SERVICE_ACCOUNT_JSON) throw new Error("Notifications not configured");
  if (!getApps().length) {
    initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)) });
  }
  return { auth: getAuth(), db: getFirestore() };
}

export async function handler(event) {
  const reply = (statusCode, body) => ({ statusCode, body: JSON.stringify(body),
    headers: { "content-type": "application/json", "cache-control": "no-store" } });
  if (event.httpMethod !== "POST") return reply(405, { error: "Method not allowed" });
  const token = (event.headers.authorization || event.headers.Authorization || "").match(/^Bearer (.+)$/)?.[1];
  if (!token) return reply(401, { error: "Authentication required" });
  if (!process.env.RESEND_API_KEY || !process.env.ADMIN_EMAIL || !process.env.ADMIN_EMAIL_FROM ||
      !process.env.FIREBASE_SERVICE_ACCOUNT_JSON) return reply(503, { error: "Notifications not configured" });

  let kind;
  try { kind = JSON.parse(event.body || "{}").kind; } catch { return reply(400, { error: "Invalid request" }); }
  if (!["signup", "favorite"].includes(kind)) return reply(400, { error: "Invalid notification" });
  const { auth, db } = services();
  let user;
  try { user = await auth.verifyIdToken(token, true); } catch { return reply(401, { error: "Invalid session" }); }
  if (!user.email_verified) return reply(403, { error: "Verified email required" });

  const record = await db.collection(kind === "signup" ? "profiles" : "favorite_picks").doc(user.uid).get();
  if (!record.exists) return reply(404, { error: "Record not found" });
  const data = record.data();
  if (kind === "favorite" && data.user_id !== user.uid) return reply(403, { error: "Access denied" });

  const delivery = db.collection("notification_deliveries").doc(kind + "_" + user.uid);
  try {
    await delivery.create({ created_at: FieldValue.serverTimestamp(), status: "pending" });
  } catch (error) {
    if (error.code === 6 || error.code === "already-exists") return reply(200, { delivered: false, duplicate: true });
    throw error;
  }
  try {
    const subject = kind === "signup" ? "AnimeBoxD: new signup" : "AnimeBoxD: new favorite pick";
    const text = kind === "signup"
      ? `New member: ${String(data.username || "Anime fan").slice(0, 100)}\nEmail: ${user.email || ""}`
      : `Member: ${user.email || ""}\nTitle: ${String(data.title || "").slice(0, 300)}\nReason: ${String(data.reason || "").slice(0, 280)}`;
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json",
        "Idempotency-Key": `animeboxd-${kind}-${user.uid}` },
      body: JSON.stringify({ from: process.env.ADMIN_EMAIL_FROM, to: [process.env.ADMIN_EMAIL], subject, text })
    });
    if (!response.ok) throw new Error("Email delivery failed");
    await delivery.update({ status: "sent" });
    return reply(200, { delivered: true });
  } catch {
    await delivery.delete().catch(() => undefined);
    return reply(502, { error: "Delivery failed" });
  }
}
