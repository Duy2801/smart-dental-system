"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Provider } from "react-redux";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { apiMe, apiRefresh } from "@/features/auth/api";
import { isSessionRejected } from "@/lib/axios";
import { loadPatientSession } from "@/features/auth/session-storage";
import { ToastProvider } from "@/features/dashboard/common/toast";
import { SocketProvider } from "@/service/ws/useSocket";
import { useAppSelector } from "./hooks";
import {
  finishHydration,
  login,
  logout,
  updateSessionTokens,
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
        }),
      );

      void apiMe()
        .then((profileResponse) => {
          const user = profileResponse.data;
          const accessToken =
            store.getState().login.accessToken || storedSession.accessToken;
          queryClient.setQueryData(["patient", "profile"], user);
          store.dispatch(
            login({
              user,
              accessToken,
            }),
          );
        })
        .catch(async (meError: unknown) => {
          // Mất mạng / server đang khởi động lại: giữ phiên đã lưu, không đá ra
          if (!isSessionRejected(meError)) return;
          try {
            const refreshResponse = await apiRefresh();
            const { accessToken, user: refreshedUser } = refreshResponse.data;
            const user = refreshedUser ?? (await apiMe()).data;
            queryClient.setQueryData(["patient", "profile"], user);
            store.dispatch(
              login({
                user,
                accessToken,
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
        const { accessToken, user: refreshedUser } = refreshResponse.data;
        store.dispatch(updateSessionTokens({ accessToken }));

        const user = refreshedUser ?? (await apiMe()).data;
        queryClient.setQueryData(["patient", "profile"], user);
        store.dispatch(
          login({
            user,
            accessToken,
          }),
        );
      })
      .catch(() => {
        store.dispatch(logout());
      });
  }, []);

  return null;
}

function SocketAppWrapper({ children }: { children: ReactNode }) {
  const accessToken = useAppSelector((state) => state.login.accessToken);

  const handleSocketAuthError = useCallback(async () => {
    try {
      const refreshResponse = await apiRefresh();
      const { accessToken: nextToken } = refreshResponse.data;
      if (nextToken) {
        store.dispatch(updateSessionTokens({ accessToken: nextToken }));
      }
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
