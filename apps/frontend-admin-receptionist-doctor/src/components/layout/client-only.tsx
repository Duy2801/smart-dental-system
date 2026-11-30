"use client";

import { useSyncExternalStore, type ReactNode } from "react";

const subscribeNoop = () => () => {};

/**
 * Chỉ render children sau khi hydrate. Dùng cho các trang đọc cookie/localStorage
 * ngay lúc render (server không đọc được) để tránh lỗi hydration mismatch.
 */
export function ClientOnly({
  children,
  fallback = null,
}: {
  children: ReactNode;
  fallback?: ReactNode;
}) {
  const hydrated = useSyncExternalStore(
    subscribeNoop,
    () => true,
    () => false,
  );
  return hydrated ? children : fallback;
}
