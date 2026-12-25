/**
 * Typed API client for the FastAPI backend (T036; research R13, R21).
 *
 * - Base URL from validated config; `Authorization: Bearer <access token>` from the session.
 * - `AbortController` support (stale searches are cancelled).
 * - Errors are parsed from the envelope `{"error": {code, message, details, request_id}}` into
 *   a typed `ApiError` whose `kind` drives the UI:
 *     401 → refresh the session once and retry; still 401 → `sessionExpired` (+ event)
 *     401 ACCOUNT_DELETED → `accountDeleted` (no refresh; `onAccountDeleted` listeners told)
 *     403/404 → `notFound`;  409 → `conflict`;  413/415/422 → `validation`;
 *     428 → `preconditionRequired`;  429 → `rateLimited` (`retryAfterSeconds`);
 *     5xx → `service`;  fetch failure → `network`;  abort → `aborted`.
 */

export type ErrorCode =
  | "VALIDATION_ERROR"
  | "UNAUTHORIZED"
  | "ACCOUNT_DELETED"
  | "NOT_FOUND"
  | "NOTE_VERSION_CONFLICT"
  | "DUPLICATE_TAG"
  | "ATTACHMENT_LIMIT"
  | "ATTACHMENT_NOT_PENDING"
  | "PRECONDITION_REQUIRED"
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "RATE_LIMITED"
  | "SERVICE_UNAVAILABLE"
  | "INTERNAL_ERROR";

export interface FieldError {
  field: string;
  message: string;
}

export interface ErrorDetails {
  current_version?: number;
  current_updated_at?: string;
  retry_after_seconds?: number;
  fields?: FieldError[];
  [key: string]: unknown;
}

export interface ErrorEnvelope {
  error: { code: ErrorCode; message: string; details: ErrorDetails; request_id: string };
}

export type ApiErrorKind =
  | "sessionExpired"
  | "accountDeleted"
  | "notFound"
  | "conflict"
  | "validation"
  | "preconditionRequired"
  | "rateLimited"
  | "service"
  | "network"
  | "aborted";

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status: number;
  readonly code: ErrorCode | null;
  readonly details: ErrorDetails;
  readonly requestId: string | null;

  constructor(init: {
    kind: ApiErrorKind;
    status: number;
    code?: ErrorCode | null;
    message?: string;
    details?: ErrorDetails;
    requestId?: string | null;
  }) {
    super(init.message ?? init.kind);
    this.name = "ApiError";
    this.kind = init.kind;
    this.status = init.status;
    this.code = init.code ?? null;
    this.details = init.details ?? {};
    this.requestId = init.requestId ?? null;
  }

  get retryAfterSeconds(): number | null {
    const value = this.details.retry_after_seconds;
    return typeof value === "number" ? value : null;
  }

  get fields(): FieldError[] {
    return Array.isArray(this.details.fields) ? this.details.fields : [];
  }
}

export interface AuthProvider {
  /** The current access token, or null when signed out. */
  getAccessToken(): Promise<string | null>;
  /** Refresh the session once; resolves to the new token or null. */
  refresh(): Promise<string | null>;
}

export interface ApiClientOptions {
  baseUrl: string;
  auth: AuthProvider;
  fetch?: typeof fetch;
}

export interface RequestOptions {
  body?: unknown;
  query?: Record<string, string | number | boolean | null | undefined>;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** Upload progress from 0 to 1. Sends with XMLHttpRequest, which (unlike fetch) reports it. */
  onUploadProgress?: (fraction: number) => void;
}

export interface ApiResponse<T> {
  data: T;
  status: number;
  etag: string | null;
  requestId: string | null;
}

type Listener = (error: ApiError) => void;

function kindForStatus(status: number): ApiErrorKind {
  if (status === 401) return "sessionExpired";
  if (status === 403 || status === 404) return "notFound";
  if (status === 409) return "conflict";
  if (status === 413 || status === 415 || status === 422) return "validation";
  if (status === 428) return "preconditionRequired";
  if (status === 429) return "rateLimited";
  return "service";
}

function isEnvelope(value: unknown): value is ErrorEnvelope {
  if (typeof value !== "object" || value === null || !("error" in value)) return false;
  const err = (value as { error: unknown }).error;
  return typeof err === "object" && err !== null && "code" in err && "message" in err;
}

async function toApiError(response: Response): Promise<ApiError> {
  const headerId = response.headers.get("x-request-id");
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (isEnvelope(body)) {
    const { code, message, details, request_id } = body.error;
    const kind = code === "ACCOUNT_DELETED" ? "accountDeleted" : kindForStatus(response.status);
    const merged: ErrorDetails = { ...(details ?? {}) };
    if (kind === "rateLimited" && merged.retry_after_seconds === undefined) {
      const header = Number(response.headers.get("retry-after"));
      if (Number.isFinite(header) && header > 0) merged.retry_after_seconds = header;
    }
    return new ApiError({
      kind,
      status: response.status,
      code,
      message,
      details: merged,
      requestId: request_id ?? headerId,
    });
  }
  return new ApiError({
    kind: kindForStatus(response.status),
    status: response.status,
    message: response.statusText || "Request failed",
    requestId: headerId,
  });
}

function isAbort(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

export class ApiClient {
  private readonly baseUrl: string;
  private readonly auth: AuthProvider;
  private readonly fetchImpl: typeof fetch;
  private readonly sessionExpiredListeners = new Set<Listener>();
  private readonly accountDeletedListeners = new Set<Listener>();

  constructor(options: ApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.auth = options.auth;
    this.fetchImpl = options.fetch ?? ((...args) => fetch(...args));
  }

  /** Subscribe to "session expired" (401 after one refresh). Returns an unsubscribe function. */
  onSessionExpired(listener: Listener): () => void {
    this.sessionExpiredListeners.add(listener);
    return () => this.sessionExpiredListeners.delete(listener);
  }

  /** Subscribe to "account deleted" (401 ACCOUNT_DELETED: the user requested deletion, US6).
   * Returns an unsubscribe function. */
  onAccountDeleted(listener: Listener): () => void {
    this.accountDeletedListeners.add(listener);
    return () => this.accountDeletedListeners.delete(listener);
  }

  /** Tell the listeners; one that throws never replaces the ApiError the caller gets. */
  private reportAccountDeleted(error: ApiError): ApiError {
    for (const listener of this.accountDeletedListeners) {
      try {
        listener(error);
      } catch (listenerError) {
        console.error("onAccountDeleted listener failed", listenerError);
      }
    }
    return error;
  }

  get<T>(path: string, options?: RequestOptions): Promise<ApiResponse<T>> {
    return this.request<T>("GET", path, options);
  }

  post<T>(path: string, options?: RequestOptions): Promise<ApiResponse<T>> {
    return this.request<T>("POST", path, options);
  }

  patch<T>(path: string, options?: RequestOptions): Promise<ApiResponse<T>> {
    return this.request<T>("PATCH", path, options);
  }

  put<T>(path: string, options?: RequestOptions): Promise<ApiResponse<T>> {
    return this.request<T>("PUT", path, options);
  }

  delete<T = null>(path: string, options?: RequestOptions): Promise<ApiResponse<T>> {
    return this.request<T>("DELETE", path, options);
  }

  async request<T>(
    method: string,
    path: string,
    options: RequestOptions = {},
  ): Promise<ApiResponse<T>> {
    const url = this.buildUrl(path, options.query);
    let token = await this.auth.getAccessToken();
    let response = await this.send(method, url, token, options);

    if (response.status === 401) {
      const error = await toApiError(response.clone());
      if (error.kind === "accountDeleted") throw this.reportAccountDeleted(error);
      // Refresh exactly once, then retry once.
      token = await this.auth.refresh();
      if (token) {
        response = await this.send(method, url, token, options);
      }
      if (!token || response.status === 401) {
        const expired = token ? await toApiError(response) : error;
        const final =
          expired.kind === "accountDeleted"
            ? expired
            : new ApiError({
                kind: "sessionExpired",
                status: 401,
                code: expired.code ?? "UNAUTHORIZED",
                message: expired.message,
                requestId: expired.requestId,
              });
        if (final.kind === "sessionExpired") {
          for (const listener of this.sessionExpiredListeners) listener(final);
        } else {
          this.reportAccountDeleted(final);
        }
        throw final;
      }
    }

    if (!response.ok) {
      throw await toApiError(response);
    }

    const requestId = response.headers.get("x-request-id");
    const etag = response.headers.get("etag");
    const text = response.status === 204 ? "" : await response.text();
    let data: T;
    try {
      data = (text ? JSON.parse(text) : null) as T;
    } catch {
      // e.g. a proxy error page served with 200: report it as a service failure.
      throw new ApiError({
        kind: "service",
        status: response.status,
        message: "Unexpected response from the server.",
        requestId,
      });
    }
    return { data, status: response.status, etag, requestId };
  }

  private buildUrl(path: string, query?: RequestOptions["query"]): string {
    const url = new URL(`${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== null && value !== "") {
        url.searchParams.set(key, String(value));
      }
    }
    return url.toString();
  }

  private async send(
    method: string,
    url: string,
    token: string | null,
    options: RequestOptions,
  ): Promise<Response> {
    const headers: Record<string, string> = { Accept: "application/json", ...options.headers };
    if (token) headers.Authorization = `Bearer ${token}`;
    let body: BodyInit | undefined;
    if (options.body instanceof FormData) {
      body = options.body;
    } else if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(options.body);
    }
    try {
      if (options.onUploadProgress && typeof XMLHttpRequest !== "undefined") {
        return await sendWithProgress(method, url, headers, body, options);
      }
      return await this.fetchImpl(url, {
        method,
        headers,
        body,
        signal: options.signal,
        credentials: "omit",
        cache: "no-store",
      });
    } catch (error) {
      if (isAbort(error) || options.signal?.aborted) {
        throw new ApiError({ kind: "aborted", status: 0, message: "Request cancelled" });
      }
      throw new ApiError({
        kind: "network",
        status: 0,
        message: "Network error. Check your connection and try again.",
      });
    }
  }
}

/** fetch() cannot report upload progress; XHR can. The answer is turned into a Response so the
 * client handles it exactly like a fetch answer (401 refresh, error envelope, JSON). */
function sendWithProgress(
  method: string,
  url: string,
  headers: Record<string, string>,
  body: BodyInit | undefined,
  options: RequestOptions,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abortError = () => new DOMException("Request cancelled", "AbortError");
    if (options.signal?.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = () => xhr.abort();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    const done = () => options.signal?.removeEventListener("abort", onAbort);

    xhr.open(method, url);
    xhr.withCredentials = false;
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        options.onUploadProgress?.(Math.min(1, event.loaded / event.total));
      }
    };
    xhr.onload = () => {
      done();
      const responseHeaders = new Headers();
      for (const line of xhr
        .getAllResponseHeaders()
        .trim()
        .split(/[\r\n]+/)) {
        const at = line.indexOf(":");
        if (at > 0) responseHeaders.append(line.slice(0, at).trim(), line.slice(at + 1).trim());
      }
      const nullBody = xhr.status === 204 || xhr.status === 205 || xhr.status === 304;
      resolve(
        new Response(nullBody ? null : xhr.responseText, {
          status: xhr.status,
          statusText: xhr.statusText,
          headers: responseHeaders,
        }),
      );
    };
    xhr.onerror = () => {
      done();
      reject(new TypeError("Network error"));
    };
    xhr.onabort = () => {
      done();
      reject(abortError());
    };
    xhr.send((body ?? null) as XMLHttpRequestBodyInit | null); // only FormData reaches here
  });
}
