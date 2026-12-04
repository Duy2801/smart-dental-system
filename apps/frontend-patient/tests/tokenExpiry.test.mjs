import assert from "node:assert/strict";
import test from "node:test";
import {
  getJwtExpiryMs,
  isTokenExpiringSoon,
} from "../src/features/auth/tokenExpiry.ts";

function makeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.signature`;
}

test("getJwtExpiryMs đọc đúng exp từ JWT base64url", () => {
  const token = makeJwt({ sub: "user-1", exp: 1_800_000_000, note: "a+b/c?~" });
  assert.equal(getJwtExpiryMs(token), 1_800_000_000_000);
});

test("getJwtExpiryMs trả null với token rỗng hoặc sai định dạng", () => {
  assert.equal(getJwtExpiryMs(null), null);
  assert.equal(getJwtExpiryMs(""), null);
  assert.equal(getJwtExpiryMs("not-a-jwt"), null);
  assert.equal(getJwtExpiryMs("a.!!!.c"), null);
  assert.equal(getJwtExpiryMs(makeJwt({ sub: "no-exp" })), null);
});

test("isTokenExpiringSoon phát hiện đúng token sắp hết hạn hoặc đã hết hạn", () => {
  const now = 1_700_000_000_000;
  const freshToken = makeJwt({ exp: Math.floor((now + 10 * 60_000) / 1000) });
  const soonToken = makeJwt({ exp: Math.floor((now + 90_000) / 1000) });
  const expiredToken = makeJwt({ exp: Math.floor((now - 5_000) / 1000) });

  assert.equal(isTokenExpiringSoon(freshToken, 120_000, now), false);
  assert.equal(isTokenExpiringSoon(soonToken, 120_000, now), true);
  assert.equal(isTokenExpiringSoon(expiredToken, 120_000, now), true);
  assert.equal(isTokenExpiringSoon("invalid", 120_000, now), false);
});
