import { describe, expect, it, vi } from "vitest";

import { ApiClient, ApiError, type AuthProvider } from "@/lib/api/client";

const BASE = "http://api.test";

function envelope(status: number, code: string, details: Record<string, unknown> = {}) {
  return new Response(
    JSON.stringify({ error: { code, message: `msg ${code}`, details, request_id: "rid-1" } }),
    { status, headers: { "content-type": "application/json", "x-request-id": "rid-1" } },
  );
}

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function setup(responses: Array<Response | Error | DOMException>, auth?: Partial<AuthProvider>) {
  const fetchMock = vi.fn<typeof fetch>();
  for (const r of responses) {
    if (r instanceof Response) fetchMock.mockResolvedValueOnce(r);
    else fetchMock.mockRejectedValueOnce(r);
  }
  const provider: AuthProvider = {
    getAccessToken: vi.fn(async () => "token-1"),
    refresh: vi.fn(async () => "token-2"),
    ...auth,
  };
  const client = new ApiClient({ baseUrl: `${BASE}/`, auth: provider, fetch: fetchMock });
  return { client, fetchMock, provider };
}

async function catchError(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }
  throw new Error("expected the request to fail");
}

function headersOf(call: Parameters<typeof fetch> | undefined): Record<string, string> {
  return (call?.[1]?.headers ?? {}) as Record<string, string>;
}

describe("ApiClient", () => {
  it("attaches the bearer token and parses JSON, ETag and request id", async () => {
    const { client, fetchMock } = setup([
      json(200, { id: "n1" }, { etag: '"3"', "x-request-id": "abc" }),
    ]);
    const res = await client.get<{ id: string }>("/api/v1/notes/n1");
    expect(res.data).toEqual({ id: "n1" });
    expect(res.etag).toBe('"3"');
    expect(res.requestId).toBe("abc");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${BASE}/api/v1/notes/n1`);
    expect(headersOf([url, init]).Authorization).toBe("Bearer token-1");
    expect(init?.credentials).toBe("omit");
  });

  it("sends JSON bodies, custom headers and skips empty query values", async () => {
    const { client, fetchMock } = setup([json(200, {})]);
    await client.patch("/api/v1/notes/n1", {
      body: { title: "x" },
      headers: { "If-Match": '"2"' },
      query: { q: "مرحبا", tag_id: undefined, limit: 30, cursor: "" },
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(new URL(String(url)).searchParams.get("q")).toBe("مرحبا");
    expect(new URL(String(url)).searchParams.has("tag_id")).toBe(false);
    expect(new URL(String(url)).searchParams.has("cursor")).toBe(false);
    expect(init?.body).toBe(JSON.stringify({ title: "x" }));
    expect(headersOf([url, init])["If-Match"]).toBe('"2"');
    expect(headersOf([url, init])["Content-Type"]).toBe("application/json");
  });

  it("handles 204 with no body", async () => {
    const { client } = setup([new Response(null, { status: 204 })]);
    const res = await client.delete("/api/v1/notes/n1");
    expect(res.status).toBe(204);
    expect(res.data).toBeNull();
  });

  it("maps an aborted request to kind 'aborted'", async () => {
    const controller = new AbortController();
    controller.abort();
    const { client } = setup([new DOMException("aborted", "AbortError")]);
    const err = await catchError(client.get("/api/v1/notes", { signal: controller.signal }));
    expect(err.kind).toBe("aborted");
  });

  it("maps a network failure to kind 'network'", async () => {
    const { client } = setup([new TypeError("Failed to fetch")]);
    const err = await catchError(client.get("/api/v1/notes"));
    expect(err.kind).toBe("network");
    expect(err.status).toBe(0);
  });

  it.each([
    [403, "NOT_FOUND", "notFound"],
    [404, "NOT_FOUND", "notFound"],
    [409, "NOTE_VERSION_CONFLICT", "conflict"],
    [409, "DUPLICATE_TAG", "conflict"],
    [413, "PAYLOAD_TOO_LARGE", "validation"],
    [415, "UNSUPPORTED_MEDIA_TYPE", "validation"],
    [422, "VALIDATION_ERROR", "validation"],
    [428, "PRECONDITION_REQUIRED", "preconditionRequired"],
    [429, "RATE_LIMITED", "rateLimited"],
    [500, "INTERNAL_ERROR", "service"],
    [503, "SERVICE_UNAVAILABLE", "service"],
  ] as const)("maps %i %s to kind %s", async (status, code, kind) => {
    const { client } = setup([envelope(status, code)]);
    const err = await catchError(client.get("/x"));
    expect(err.kind).toBe(kind);
    expect(err.status).toBe(status);
    expect(err.code).toBe(code);
    expect(err.message).toBe(`msg ${code}`);
    expect(err.requestId).toBe("rid-1");
  });

  it("exposes conflict details and validation fields", async () => {
    const { client } = setup([
      envelope(409, "NOTE_VERSION_CONFLICT", {
        current_version: 7,
        current_updated_at: "2026-12-02T10:00:00Z",
      }),
    ]);
    const conflict = await catchError(client.patch("/x"));
    expect(conflict.details.current_version).toBe(7);

    const { client: c2 } = setup([
      envelope(422, "VALIDATION_ERROR", { fields: [{ field: "title", message: "required" }] }),
    ]);
    const invalid = await catchError(c2.post("/x"));
    expect(invalid.fields).toEqual([{ field: "title", message: "required" }]);
  });

  it("reads retry_after_seconds for 429", async () => {
    const { client } = setup([envelope(429, "RATE_LIMITED", { retry_after_seconds: 12 })]);
    const err = await catchError(client.post("/x"));
    expect(err.kind).toBe("rateLimited");
    expect(err.retryAfterSeconds).toBe(12);
  });

  it("falls back to kind by status when the body is not an envelope", async () => {
    const { client } = setup([new Response("<html>bad gateway</html>", { status: 502 })]);
    const err = await catchError(client.get("/x"));
    expect(err.kind).toBe("service");
    expect(err.code).toBeNull();
  });

  it("on 401 refreshes exactly once and retries with the new token", async () => {
    const { client, fetchMock, provider } = setup([
      envelope(401, "UNAUTHORIZED"),
      json(200, { ok: true }),
    ]);
    const res = await client.get<{ ok: boolean }>("/x");
    expect(res.data.ok).toBe(true);
    expect(provider.refresh).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(headersOf(fetchMock.mock.calls[1]).Authorization).toBe("Bearer token-2");
  });

  it("on a second 401 emits sessionExpired once and does not refresh again", async () => {
    const { client, fetchMock, provider } = setup([
      envelope(401, "UNAUTHORIZED"),
      envelope(401, "UNAUTHORIZED"),
    ]);
    const listener = vi.fn();
    client.onSessionExpired(listener);
    const err = await catchError(client.get("/x"));
    expect(err.kind).toBe("sessionExpired");
    expect(provider.refresh).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("when refresh yields no session, reports sessionExpired without retrying", async () => {
    const { client, fetchMock } = setup([envelope(401, "UNAUTHORIZED")], {
      refresh: vi.fn(async () => null),
    });
    const listener = vi.fn();
    client.onSessionExpired(listener);
    const err = await catchError(client.get("/x"));
    expect(err.kind).toBe("sessionExpired");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("ACCOUNT_DELETED is terminal: no refresh, no sessionExpired event", async () => {
    const { client, provider } = setup([envelope(401, "ACCOUNT_DELETED")]);
    const listener = vi.fn();
    client.onSessionExpired(listener);
    const err = await catchError(client.get("/x"));
    expect(err.kind).toBe("accountDeleted");
    expect(provider.refresh).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();
  });

  it("ACCOUNT_DELETED tells the onAccountDeleted listeners (US6)", async () => {
    const { client } = setup([envelope(401, "ACCOUNT_DELETED")]);
    const listener = vi.fn();
    const unsubscribe = client.onAccountDeleted(listener);
    const err = await catchError(client.get("/x"));
    expect(listener).toHaveBeenCalledWith(err);
    unsubscribe();
  });

  it("ACCOUNT_DELETED after a refresh is reported the same way", async () => {
    const { client } = setup([envelope(401, "UNAUTHORIZED"), envelope(401, "ACCOUNT_DELETED")]);
    const deleted = vi.fn();
    const expired = vi.fn();
    client.onAccountDeleted(deleted);
    client.onSessionExpired(expired);
    const err = await catchError(client.get("/x"));
    expect(err.kind).toBe("accountDeleted");
    expect(deleted).toHaveBeenCalledTimes(1);
    expect(expired).not.toHaveBeenCalled();
  });

  it("maps a 2xx non-JSON body to an ApiError of kind 'service'", async () => {
    const { client } = setup([new Response("<html>proxy</html>", { status: 200 })]);
    const err = await catchError(client.get("/x"));
    expect(err.kind).toBe("service");
  });

  it("does not send Authorization when signed out", async () => {
    const { client, fetchMock } = setup([json(200, {})], {
      getAccessToken: vi.fn(async () => null),
    });
    await client.get("/api/v1/health");
    expect(headersOf(fetchMock.mock.calls[0]).Authorization).toBeUndefined();
  });
});
