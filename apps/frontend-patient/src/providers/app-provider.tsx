"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Provider } from "react-redux";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { apiMe, apiRefresh } from "@/features/auth/api";
import { isSessionRejected, refreshPatientSession } from "@/lib/axios";
import {
  loadPatientSession,
  PATIENT_AUTH_STORAGE_KEY,
} from "@/features/auth/session-storage";
import { isTokenExpiringSoon } from "@/features/auth/tokenExpiry";
import { ToastProvider } from "@/features/dashboard/common/toast";
import { SocketProvider } from "@/service/ws/useSocket";
import { useAppSelector } from "./hooks";
import {
  finishHydration,
  login,
  logout,
  updateSessionTokens,
  updateUser,
} from "./loginSlice";
import store from "./store";

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: false,
        retry: 1,
      },
    },
  });
}

function AuthHydrator({ queryClient }: { queryClient: QueryClient }) {
  const startedRef = useRef(false);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;

    const storedSession = loadPatientSession();

    // Trang đăng nhập/đăng ký không cần gọi API khi chưa có phiên. Nhưng nếu đã có phiên
    // thì vẫn nạp như bình thường: trước đây bỏ qua bước này khiến store coi như đã
    // đăng xuất và xoá luôn phiên đã lưu khi người dùng chỉ mở lại trang /login.
    if (
      !storedSession &&
      (window.location.pathname.startsWith("/auth") ||
        window.location.pathname === "/login")
    ) {
      store.dispatch(finishHydration());
      return;
    }

    if (storedSession) {
      store.dispatch(
        login({
          user: storedSession.user,
          accessToken: storedSession.accessToken,
          refreshToken: storedSession.refreshToken,
        }),
      );

      void apiMe()
        .then((profileResponse) => {
          const user = profileResponse.data;
          queryClient.setQueryData(["patient", "profile"], user);
          // Chỉ cập nhật thông tin user, không ghi đè accessToken/refreshToken mới nhất
          store.dispatch(updateUser(user));
        })
        .catch(async (meError: unknown) => {
          // Mất mạng / server đang khởi động lại / Redis 503: giữ phiên đã lưu, không đá ra
          if (!isSessionRejected(meError)) return;
          if (!store.getState().login.isAuthenticated) return;
          try {
            const refreshResponse = await apiRefresh();
            const {
              accessToken,
              refreshToken,
              user: refreshedUser,
            } = refreshResponse.data;
            const user = refreshedUser ?? (await apiMe()).data;
            queryClient.setQueryData(["patient", "profile"], user);
            store.dispatch(
              login({
                user,
                accessToken,
                refreshToken,
              }),
            );
          } catch (refreshError) {
            if (isSessionRejected(refreshError)) store.dispatch(logout());
          }
        });
      return;
    }

    void apiRefresh()
      .then(async (refreshResponse) => {
        const {
          accessToken,
          refreshToken,
          user: refreshedUser,
        } = refreshResponse.data;
        store.dispatch(updateSessionTokens({ accessToken, refreshToken }));

        const user = refreshedUser ?? (await apiMe()).data;
        queryClient.setQueryData(["patient", "profile"], user);
        store.dispatch(
          login({
            user,
            accessToken,
            refreshToken,
          }),
        );
      })
      .catch((refreshError: unknown) => {
        if (isSessionRejected(refreshError)) {
          store.dispatch(logout());
        } else {
          store.dispatch(finishHydration());
        }
      });
  }, [queryClient]);

  // Đồng bộ phiên đăng nhập giữa nhiều tab trình duyệt và chủ động gia hạn token sắp hết hạn
  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleStorageSync = (event: StorageEvent) => {
      if (
        event.key !== PATIENT_AUTH_STORAGE_KEY &&
        event.key !== "access_token" &&
        event.key !== "refresh_token" &&
        event.key !== null
      ) {
        return;
      }

      const nextSession = loadPatientSession();
      const current = store.getState().login;

      if (!nextSession) {
        if (current.isAuthenticated) {
          store.dispatch(logout());
        }
        return;
      }

      if (
        current.accessToken !== nextSession.accessToken ||
        current.refreshToken !== (nextSession.refreshToken ?? "") ||
        current.user?.id !== nextSession.user.id
      ) {
        store.dispatch(
          login({
            user: nextSession.user,
            accessToken: nextSession.accessToken,
            refreshToken: nextSession.refreshToken,
          }),
        );
      }
    };

    const maybeProactiveRefresh = () => {
      if (document.visibilityState === "hidden") return;
      const { isAuthenticated, accessToken } = store.getState().login;
      if (!isAuthenticated || !accessToken) return;
      if (!isTokenExpiringSoon(accessToken, 2 * 60 * 1000)) return;
      void refreshPatientSession().catch(() => {
        // Không tự đăng xuất khi refresh sớm thất bại (mất mạng/5xx);
        // interceptor sẽ xử lý nếu request thật bị server từ chối 401/403.
      });
    };

    window.addEventListener("storage", handleStorageSync);
    document.addEventListener("visibilitychange", maybeProactiveRefresh);
    const intervalId = window.setInterval(maybeProactiveRefresh, 60_000);

    return () => {
      window.removeEventListener("storage", handleStorageSync);
      document.removeEventListener("visibilitychange", maybeProactiveRefresh);
      window.clearInterval(intervalId);
    };
  }, []);

  return null;
}

function SocketAppWrapper({ children }: { children: ReactNode }) {
  const accessToken = useAppSelector((state) => state.login.accessToken);

  const handleSocketAuthError = useCallback(async () => {
    try {
      await refreshPatientSession();
    } catch {
      // Để axios interceptor xử lý đăng xuất nếu phiên đã hết hạn hoàn toàn
    }
  }, []);

  return (
    <SocketProvider token={accessToken} onAuthError={handleSocketAuthError}>
      {children}
    </SocketProvider>
  );
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [queryClient] = useState(createQueryClient);

  return (
    <Provider store={store}>
      <QueryClientProvider client={queryClient}>
        <AuthHydrator queryClient={queryClient} />
        <SocketAppWrapper>
          {children}
          <ToastProvider />
        </SocketAppWrapper>
      </QueryClientProvider>
    </Provider>
  );
}
