// Console users, roles and login sessions. Passwords are stored as salted scrypt hashes.
import crypto from "node:crypto";

export const ROLES = ["admin", "operator", "viewer"];
export const MIN_PASSWORD = 8;
const SESSION_MS = 8 * 3600 * 1000;
const sessions = new Map(); // token → { username, expires }

const hash = (password, salt) => crypto.scryptSync(password, salt, 32).toString("hex");

export function makeUser(username, password, role, defaultPassword = false) {
  const salt = crypto.randomBytes(16).toString("hex");
  return { username, role, salt, hash: hash(password, salt), defaultPassword };
}

export function checkPassword(user, password) {
  // Hash even when the user doesn't exist, so response time doesn't reveal which names are real.
  const actual = Buffer.from(hash(String(password), user?.salt || "none"), "hex");
  return !!user && crypto.timingSafeEqual(actual, Buffer.from(user.hash, "hex"));
}

export function openSession(username) {
  const token = crypto.randomBytes(32).toString("hex");
  sessions.set(token, { username, expires: Date.now() + SESSION_MS });
  return token;
}

export function sessionUser(token, users) {
  const s = sessions.get(token);
  if (!s || s.expires < Date.now()) { sessions.delete(token); return null; }
  return users.find((u) => u.username === s.username) || null;
}

export const closeSession = (token) => sessions.delete(token);
export function closeUserSessions(username, keep) {
  for (const [token, s] of sessions) if (s.username === username && token !== keep) sessions.delete(token);
}

// 5 wrong passwords from one address for one name → wait 60 s.
const failures = new Map();
export const locked = (key) => (failures.get(key)?.until || 0) > Date.now();
export function failed(key) {
  if (failures.size > 5000) failures.clear();
  const f = failures.get(key) || { n: 0, until: 0 };
  f.n += 1;
  if (f.n >= 5) { f.n = 0; f.until = Date.now() + 60000; }
  failures.set(key, f);
}
export const succeeded = (key) => failures.delete(key);
