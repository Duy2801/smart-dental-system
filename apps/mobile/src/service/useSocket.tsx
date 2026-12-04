import {
  createContext,
  ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { io, Socket } from 'socket.io-client';
import { getSocketUrl } from '~src/config';
import { queryClient, queryKeys } from '~src/config/queryClient';
import type { PatientConsultation } from '~src/features/patient/api';

type ConsultationUpdatedPayload = {
  id?: string;
  status?: PatientConsultation['status'];
  meetingUrl?: string | null;
  scheduledAt?: string;
  notes?: string | null;
};

const TERMINAL_STATUSES = new Set([
  'COMPLETED',
  'CANCELLED',
  'EXPIRED',
  'DOCTOR_MISSED',
]);
interface socketProviderProps {
  children: ReactNode;
  token: string | null;
}
interface SocketContextType {
  socket: Socket | null;
  isConnected: boolean;
}

const SocketContext = createContext<SocketContextType>({
  socket: null,
  isConnected: false,
});

export const SocketProvider = ({ children, token }: socketProviderProps) => {
  const [socket, setSocket] = useState<Socket | null>(null);
  const [isConnected, setIsConnected] = useState(false);

  useEffect(() => {
    if (!token) {
      setSocket(null);
      setIsConnected(false);
      return;
    }

    const socketInstance = io(getSocketUrl(), {
      auth: { token },
      transports: ['websocket'],
    });
    socketInstance.on('connect', () => {
      console.log('Socket connected with ID:', socketInstance.id);
      setIsConnected(true);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.consultations.myList,
      });
    });
    socketInstance.on('disconnect', reason => {
      console.log('Socket disconnected. Reason:', reason);
      setIsConnected(false);
    });
    socketInstance.on('connect_error', err => {
      console.log('Connect Error:', err.message);
    });
    socketInstance.on(
      'consultation_updated',
      (payload?: ConsultationUpdatedPayload) => {
        if (payload?.id && payload?.status) {
          queryClient.setQueryData<PatientConsultation[]>(
            queryKeys.consultations.myList,
            old => {
              if (!Array.isArray(old)) return old;
              return old.map(item => {
                if (item.id !== payload.id) return item;
                const isTerminal = TERMINAL_STATUSES.has(payload.status!);
                return {
                  ...item,
                  status: payload.status!,
                  ...(payload.meetingUrl !== undefined
                    ? { meetingUrl: payload.meetingUrl }
                    : isTerminal
                    ? { meetingUrl: null }
                    : {}),
                  ...(payload.scheduledAt
                    ? { scheduledAt: payload.scheduledAt }
                    : {}),
                  ...(payload.notes !== undefined
                    ? { notes: payload.notes ?? '' }
                    : {}),
                };
              });
            },
          );
        }
        void queryClient.invalidateQueries({
          queryKey: queryKeys.consultations.all,
        });
      },
    );
    socketInstance.on('payment_updated', () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.consultations.all,
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.appointments.all,
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.records.all,
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.notifications,
      });
    });
    socketInstance.on('appointment_updated', () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.appointments.all,
      });
    });
    setSocket(socketInstance);

    return () => {
      socketInstance.removeAllListeners();
      socketInstance.disconnect();
    };
  }, [token]);

  const value = useMemo(() => ({ socket, isConnected }), [socket, isConnected]);

  return (
    <SocketContext.Provider value={value}>{children}</SocketContext.Provider>
  );
};

export const useSocket = () => {
  const context = useContext(SocketContext);
  if (context === undefined) {
    throw new Error('useSocket must be used within a SocketProvider');
  }
  return context;
};
