import assert from "node:assert/strict";
import { randomBytes, randomUUID, scryptSync } from "node:crypto";

// Seed only the disposable local D1 database, then authenticate through the real API.
export async function verifiedUser({ query, base, origin, email, password }) {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, Buffer.from(salt, "hex"), 32, {
    N: 16384, r: 8, p: 5, maxmem: 33554432,
  }).toString("hex");
  assert.match(email, /^[a-z0-9._-]+@example\.invalid$/);
  await query(`INSERT INTO auth_users (id,email,password_algorithm,password_salt,password_hash,created_at,email_verified_at) VALUES ('${randomUUID()}','${email}','scrypt-16384-8-5-v1','${salt}','${hash}',unixepoch(),unixepoch())`);
  const response = await fetch(base + "/api/v1/auth/login", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  const cookie = response.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
  return cookie.split(";")[0].slice("finance_session=".length);
}
