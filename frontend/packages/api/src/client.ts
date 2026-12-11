import axios, { type AxiosInstance } from "axios";
import type { TokenStorage } from "./storage";

export interface ApiClientOptions {
  baseURL: string;
  storage: TokenStorage;
  /**
   * Called after a 401 response (the token has already been removed from
   * storage). Web redirects to /auth; mobile resets navigation to the login
   * screen.
   */
  onUnauthorized?: () => void;
  /**
   * What this shell understands, sent on every request as one
   * `X-LevApp-Capabilities` header (PAD-352, `eligibility.open-spot-visibility`
   * rule 12). The server withholds features from a client that doesn't list
   * them, because the App Store builds that predate a feature would draw it
   * wrongly. Default: none. A shell declares only what it renders, so a new
   * shell never inherits a promise it can't keep.
   */
  capabilities?: readonly string[];
  /**
   * Capabilities that hold only once something at runtime has happened, read on every request and sent
   * after `capabilities` (notifications.push-actions rule 10, PAD-936: `push-actions` only once the
   * notification category is registered).
   */
  extraCapabilities?: () => readonly string[];
}

/** The header the server reads capabilities from (PAD-352). */
export const CAPABILITIES_HEADER = "X-LevApp-Capabilities";

/**
 * PAD-786 (client.request-timeout rule 1): every request gives up after this long. Without it a
 * request that never settled (a half-open connection, a worker that never answers) kept a
 * screen's spinner up forever. Twenty seconds is several times prod's slowest p95 (3–6 s).
 */
export const REQUEST_TIMEOUT_MS = 20_000;

/**
 * Rule 2: the writes that legitimately run long (an import's confirm and revert) pass this per
 * request instead. Nothing else overrides the default.
 */
export const LONG_REQUEST_TIMEOUT_MS = 120_000;

/**
 * Creates an axios instance replicating the app's auth behavior:
 * - request interceptor attaches `Authorization: Bearer <token>`, and the
 *   shell's declared capabilities, if any
 * - response interceptor persists the rolling-refresh `x-new-token` header
 * - a 401 removes the token and invokes `onUnauthorized`
 */
export function createApiClient(options: ApiClientOptions): AxiosInstance {
  const { baseURL, storage, onUnauthorized, capabilities, extraCapabilities } = options;
  const fixed = capabilities ?? [];
  const declaredNow = () => [...fixed, ...(extraCapabilities?.() ?? [])].join(", ");

  const api = axios.create({ baseURL, timeout: REQUEST_TIMEOUT_MS });

  api.interceptors.request.use(async (config) => {
    const token = await storage.getToken();
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    const declared = declaredNow();
    if (declared) {
      config.headers[CAPABILITIES_HEADER] = declared;
    }
    return config;
  });

  api.interceptors.response.use(
    async (response) => {
      const newToken = response.headers["x-new-token"];
      if (newToken) {
        await storage.setToken(newToken);
      }
      return response;
    },
    async (error) => {
      const status = error?.response?.status;

      if (status === 401) {
        await storage.removeToken();
        onUnauthorized?.();
      }

      return Promise.reject(error);
    }
  );

  return api;
}

let apiSingleton: AxiosInstance | null = null;

/** Creates the shared client and registers it as the module singleton. */
export function initApi(options: ApiClientOptions): AxiosInstance {
  apiSingleton = createApiClient(options);
  return apiSingleton;
}

/** Returns the singleton created by `initApi`. */
export function getApi(): AxiosInstance {
  if (!apiSingleton) {
    throw new Error(
      "@levelup/api: initApi() must be called before using the API client"
    );
  }
  return apiSingleton;
}
