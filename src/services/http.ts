import { invoke } from "@tauri-apps/api/core";

export interface HttpResponse {
  status: number;
  body: string;
}

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function nativeFetch(
  url: string,
  options?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  }
): Promise<HttpResponse> {
  if (isTauri()) {
    return invoke<HttpResponse>("http_fetch", {
      req: {
        url,
        method: options?.method ?? "GET",
        headers: options?.headers,
        body: options?.body,
        timeout_ms: options?.timeoutMs ?? 10000,
      },
    });
  }
  const res = await fetch(url, {
    method: options?.method ?? "GET",
    headers: options?.headers,
    body: options?.body,
  });
  return { status: res.status, body: await res.text() };
}

export async function fetchJson<T = any>(
  url: string,
  options?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  }
): Promise<T> {
  const res = await nativeFetch(url, options);
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return JSON.parse(res.body) as T;
}
