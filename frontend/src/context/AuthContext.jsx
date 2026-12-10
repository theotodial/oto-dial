import { createContext, useContext, useCallback, useMemo, useEffect } from "react";
import API from "../api";
import {
  BOOTSTRAP_PENDING_USER_ID,
  buildLoginFallbackPayload,
  emptyUsageBootstrap,
  inactiveSubscriptionBootstrap,
  useAppState,
} from "./AppStateContext";
import { ensureOtodialDebug } from "../utils/otodialDebug";
import { runtimeSetAuthState } from "../utils/otodialRuntime";
import { detachWebPushOnLogout, rebindWebPushToCurrentUser } from "../utils/webPushAccount";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const {
    token,
    user,
    isReady,
    isRefreshing,
    setAuthToken,
    clearAppState,
    refetchBootstrap,
  } = useAppState();

  useEffect(() => {
    try {
      const d = ensureOtodialDebug();
      const ready = Boolean(isReady && (!token || (user && user._id !== BOOTSTRAP_PENDING_USER_ID)));
      if (d) d.authReady = ready;
      runtimeSetAuthState(
        !token ? "anonymous" : ready ? "session" : user?._id === BOOTSTRAP_PENDING_USER_ID ? "pending" : "session"
      );
    } catch (_) {
      /* ignore */
    }
  }, [isReady, token, user]);

  const login = useCallback(async (email, password) => {
    const response = await API.post("/api/auth/login", { email, password });

    if (response.error) {
      return { success: false, error: response.error };
    }

    if (response.data?.token) {
      const newToken = response.data.token;
      const rawUser = response.data?.user || { email };
      setAuthToken(newToken);
      try {
        await refetchBootstrap();
      } catch (err) {
        console.warn(
          "[auth] Bootstrap failed after login; keeping session from login response:",
          err?.message || err
        );
        let fallback = buildLoginFallbackPayload(rawUser);
        if (!fallback) {
          const me = await API.get("/api/users/me");
          if (!me.error && me.data?.user) {
            fallback = buildLoginFallbackPayload(me.data.user);
          }
        }
        if (fallback) {
          setAuthToken(newToken, fallback);
        } else {
          setAuthToken(newToken, {
            success: true,
            user: {
              _id: "pending",
              id: "pending",
              name: "",
              email: typeof rawUser?.email === "string" ? rawUser.email : "",
              isEmailVerified: true,
            },
            subscription: inactiveSubscriptionBootstrap(),
            usage: emptyUsageBootstrap(),
          });
        }
      }
      return {
        success: true,
        user: response.data?.user || { email },
        sessionInfo: response.data?.sessionInfo || null,
      };
    }

    return { success: false, error: "No token received" };
  }, [setAuthToken, refetchBootstrap]);

  const signup = useCallback(async (email, password, additionalData = {}) => {
    const payload = {
      email,
      password,
      ...additionalData,
    };

    const response = await API.post("/api/auth/register", payload);

    if (response.error) {
      return { success: false, error: response.error };
    }

    if (response.data?.token) {
      const newToken = response.data.token;
      const rawUser = response.data?.user || { email, ...additionalData };
      setAuthToken(newToken);
      try {
        await refetchBootstrap();
      } catch (err) {
        console.warn(
          "[auth] Bootstrap failed after signup; keeping session from signup response:",
          err?.message || err
        );
        let fallback = buildLoginFallbackPayload(rawUser);
        if (!fallback) {
          const me = await API.get("/api/users/me");
          if (!me.error && me.data?.user) {
            fallback = buildLoginFallbackPayload(me.data.user);
          }
        }
        if (fallback) {
          setAuthToken(newToken, fallback);
        } else {
          setAuthToken(newToken, {
            success: true,
            user: {
              _id: "pending",
              id: "pending",
              name: "",
              email: typeof rawUser?.email === "string" ? rawUser.email : "",
              isEmailVerified: true,
            },
            subscription: inactiveSubscriptionBootstrap(),
            usage: emptyUsageBootstrap(),
          });
        }
      }
      return {
        success: true,
        user: response.data?.user || { email, ...additionalData },
        requiresEmailVerification: Boolean(response.data?.requiresEmailVerification),
        verificationEmailSent: response.data?.verificationEmailSent,
        message: response.data?.message,
      };
    }

    return { success: false, error: "No token received" };
  }, [setAuthToken, refetchBootstrap]);

  // pt62u: this browser's push endpoint must follow the signed-in account.
  const signedInUserId = user && user._id !== BOOTSTRAP_PENDING_USER_ID ? String(user._id || "") : "";
  useEffect(() => {
    if (!token || !signedInUserId) return;
    rebindWebPushToCurrentUser();
  }, [token, signedInUserId]);

  const logout = useCallback(() => {
    detachWebPushOnLogout(token);
    setAuthToken(null);
    clearAppState();
  }, [clearAppState, setAuthToken, token]);

  const refreshUser = useCallback(async () => {
    const data = await refetchBootstrap();
    return data?.user || null;
  }, [refetchBootstrap]);

  const value = useMemo(
    () => ({
      user,
      token,
      loading: Boolean(
        isRefreshing && user && user._id !== BOOTSTRAP_PENDING_USER_ID
      ),
      hydrated: Boolean(isReady && (!token || user)),
      isAuthenticated: !!token,
      login,
      signup,
      logout,
      setAuthFromToken: setAuthToken,
      refreshUser,
    }),
    [
      user,
      token,
      isRefreshing,
      isReady,
      login,
      signup,
      logout,
      setAuthToken,
      refreshUser,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}
