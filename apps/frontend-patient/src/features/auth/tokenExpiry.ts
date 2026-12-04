/**
 * Đọc thời điểm hết hạn (epoch ms) từ JWT accessToken phía client.
 * Chỉ dùng để chủ động refresh sớm khi tab hoạt động lại, không thay thế xác minh ở server.
 */
export function getJwtExpiryMs(
  token: string | null | undefined,
): number | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return null;

  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    const json =
      typeof atob === "function"
        ? atob(padded)
        : Buffer.from(padded, "base64").toString("utf8");
    const payload = JSON.parse(json) as { exp?: unknown };
    return typeof payload.exp === "number" && Number.isFinite(payload.exp)
      ? payload.exp * 1000
      : null;
  } catch {
    return null;
  }
}

export function isTokenExpiringSoon(
  token: string | null | undefined,
  bufferMs = 2 * 60 * 1000,
  nowMs = Date.now(),
): boolean {
  const expMs = getJwtExpiryMs(token);
  if (expMs === null) return false;
  return expMs - nowMs <= bufferMs;
}
