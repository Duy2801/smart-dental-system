import { useRouter } from "next/navigation";
import { apiMe, apiRefresh } from "@/features/auth/api";
import {
  login,
  updateSessionTokens,
  useAppDispatch,
} from "@/providers";

type UseBookingAuthGuardParams = {
  isLoggedIn: boolean;
};

export function useBookingAuthGuard({
  isLoggedIn,
}: UseBookingAuthGuardParams) {
  const router = useRouter();
  const dispatch = useAppDispatch();

  async function ensureLoggedInBeforeBooking() {
    if (isLoggedIn) return true;

    try {
      const refreshResponse = await apiRefresh();
      const {
        accessToken: refreshedAccessToken,
        refreshToken: refreshedRefreshToken,
        user: refreshedUser,
      } = refreshResponse.data;
      dispatch(
        updateSessionTokens({
          accessToken: refreshedAccessToken,
          refreshToken: refreshedRefreshToken,
        }),
      );
      const user = refreshedUser ?? (await apiMe()).data;

      dispatch(
        login({
          user,
          accessToken: refreshedAccessToken,
          refreshToken: refreshedRefreshToken,
        }),
      );

      return true;
    } catch {
      const redirectPath =
        typeof window === "undefined"
          ? "/appointment"
          : `${window.location.pathname}${window.location.search}`;

      router.push(`/login?redirect=${encodeURIComponent(redirectPath)}`);
      return false;
    }
  }

  return {
    ensureLoggedInBeforeBooking,
  };
}
