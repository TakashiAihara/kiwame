export type ApiClientOptions = {
  baseUrl: string;
  token?: string | undefined;
};

export class ApiError extends Error {
  constructor(
    public status: number,
    public body: string,
  ) {
    super(`API ${status}: ${body.slice(0, 2000)}`);
  }
}

export function resolveApiOptions(opts: {
  apiUrl?: string | undefined;
  token?: string | undefined;
}): ApiClientOptions {
  const baseUrl = opts.apiUrl ?? process.env.KIWAME_API_URL ?? "http://localhost:3000";
  const token = opts.token ?? process.env.KIWAME_API_TOKEN;
  return { baseUrl: baseUrl.replace(/\/+$/, ""), token };
}

export async function apiFetch<T>(
  options: ApiClientOptions,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  const requestInit: RequestInit = {
    method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
    headers,
  };
  if (init.body !== undefined) requestInit.body = JSON.stringify(init.body);
  const res = await fetch(`${options.baseUrl}/api/v1${path}`, requestInit);
  const text = await res.text();
  if (!res.ok) throw new ApiError(res.status, text);
  return JSON.parse(text) as T;
}
