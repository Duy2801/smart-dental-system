"use client";

import React, {
  createContext,
  ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { io, Socket } from "socket.io-client";
import { useQueryClient } from "@tanstack/react-query";
import { appointmentQueryKeys } from "@/features/dashboard/appointment/hooks/useAppointmentQueries";
import { toast } from "@/features/dashboard/common/toast";
import {
  applyConsultationUpdateToCache,
  consultationQueryKeys,
} from "@/features/dashboard/consultation/hooks/useConsultationQueries";
import type { ConsultationRealtimePatch } from "@/features/dashboard/consultation/realtimeSync";
import { notificationQueryKeys } from "@/features/dashboard/notification/hooks/useNotificationQueries";
import { patientInvoicesQueryKey } from "@/features/dashboard/payment/api";
import { recordsQueryKeys } from "@/features/dashboard/records/hooks/useRecordsQueries";

interface SocketContextType {
  socket: Socket | null;
  isConnected: boolean;
}

interface SocketProviderProps {
  children: ReactNode;
  token: string | null;
  onAuthError?: () => Promise<void> | void;
}

const SocketContext = createContext<SocketContextType>({
  socket: null,
  isConnected: false,
});

function getSocketUrl(): string {
  const raw =
    process.env.NEXT_PUBLIC_SOCKET_URL ||
    process.env.NEXT_PUBLIC_API_URL ||
    "http://localhost:3000";
  return raw.replace(/\/api\/v1\/?$/, "");
}

export const SocketProvider = ({
  children,
  token,
  onAuthError,
}: SocketProviderProps) => {
  const [socket, setSocket] = useState<Socket | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const queryClient = useQueryClient();
  const tokenRef = useRef<string | null>(token);
  const onAuthErrorRef = useRef(onAuthError);

  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  useEffect(() => {
    onAuthErrorRef.current = onAuthError;
  }, [onAuthError]);

  useEffect(() => {
    if (!token) {
      return;
    }

    const socketUrl = getSocketUrl();
    let disposed = false;
    let authRetrying = false;

    const socketInstance = io(socketUrl, {
      auth: (cb) => cb({ token: tokenRef.current }),
      transports: ["websocket", "polling"],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 2000,
      reconnectionDelayMax: 10000,
    });

    socketInstance.on("connect", () => {
      setSocket(socketInstance);
      setIsConnected(true);
      // Đồng bộ lại các danh sách đang mở sau khi kết nối / kết nối lại
      void queryClient.invalidateQueries({
        queryKey: consultationQueryKeys.myConsultations(),
      });
    });

    socketInstance.on("disconnect", () => {
      setIsConnected(false);
    });

    socketInstance.on("support:auth_error", () => {
      if (authRetrying || disposed) return;
      authRetrying = true;
      void Promise.resolve(onAuthErrorRef.current?.()).finally(() => {
        authRetrying = false;
      });
    });

    // Realtime system listeners
    socketInstance.on(
      "notification",
      (payload: { title?: string; message?: string; content?: string }) => {
        toast.info(
          payload?.title || "Thông báo mới",
          payload?.message ||
            payload?.content ||
            "Bạn có thông báo mới từ hệ thống phòng khám.",
        );
        void queryClient.invalidateQueries({
          queryKey: notificationQueryKeys.all,
        });
      },
    );

    socketInstance.on("payment_updated", () => {
      toast.success(
        "Thanh toán thành công!",
        "Hệ thống đã nhận được tiền và xác nhận hóa đơn của bạn.",
      );
      void queryClient.invalidateQueries({
        queryKey: notificationQueryKeys.all,
      });
      void queryClient.invalidateQueries({
        queryKey: consultationQueryKeys.all,
      });
      void queryClient.invalidateQueries({
        queryKey: appointmentQueryKeys.all,
      });
      void queryClient.invalidateQueries({
        queryKey: patientInvoicesQueryKey,
      });
      void queryClient.invalidateQueries({
        queryKey: recordsQueryKeys.all,
      });
    });

    socketInstance.on(
      "consultation_updated",
      (payload?: ConsultationRealtimePatch) => {
        if (payload?.id) {
          const { previousItem, statusChanged } =
            applyConsultationUpdateToCache(queryClient, payload);

          if (previousItem && statusChanged) {
            const doctorLabel = previousItem.doctorName || "Bác sĩ";
            if (payload.status === "COMPLETED") {
              toast.info(
                "Buổi tư vấn đã hoàn thành",
                `${doctorLabel} đã kết thúc buổi tư vấn trực tuyến của bạn.`,
              );
            } else if (payload.status === "IN_PROGRESS") {
              toast.success(
                "Bác sĩ đã bắt đầu buổi tư vấn",
                `${doctorLabel} đang ở trong phòng gọi. Bạn có thể vào Video Call ngay.`,
              );
            } else if (payload.status === "DOCTOR_MISSED") {
              toast.warning(
                "Bác sĩ vắng mặt",
                "Hệ thống đã ghi nhận hoàn 100% phí tư vấn cho bạn.",
              );
            }
          }
        }

        void queryClient.invalidateQueries({
          queryKey: consultationQueryKeys.all,
        });
      },
    );

    socketInstance.on("appointment_updated", () => {
      void queryClient.invalidateQueries({
        queryKey: appointmentQueryKeys.all,
      });
    });

    return () => {
      disposed = true;
      socketInstance.removeAllListeners();
      socketInstance.disconnect();
      setSocket(null);
      setIsConnected(false);
    };
  }, [token, queryClient]);

  const value = useMemo(
    () => ({
      socket: token ? socket : null,
      isConnected: token ? isConnected : false,
    }),
    [token, socket, isConnected],
  );

  return (
    <SocketContext.Provider value={value}>
      {children}
    </SocketContext.Provider>
  );
};

export const useSocket = () => {
  const context = useContext(SocketContext);
  if (context === undefined) {
    throw new Error("useSocket must be used within a SocketProvider");
  }
  return context;
};

/**
 * Custom hook to listen to custom socket events easily in components
 */
export const useSocketEvent = <T,>(
  eventName: string,
  handler: (data: T) => void,
) => {
  const { socket } = useSocket();
  const handlerRef = useRef(handler);

  useEffect(() => {
    handlerRef.current = handler;
  }, [handler]);

  useEffect(() => {
    if (!socket) return;

    const listener = (data: T) => {
      handlerRef.current(data);
    };

    socket.on(eventName, listener);
    return () => {
      socket.off(eventName, listener);
    };
  }, [socket, eventName]);
};
