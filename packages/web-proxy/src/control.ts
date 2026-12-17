import http from "node:http";

// Only construct these in the main process with a local message and validated fields.
export class WebProxyError extends Error {}

export function webProxyErrorMessage(error: unknown, fallback: string) {
  return error instanceof WebProxyError ? error.message : fallback;
}

export async function readWebProxyJson(response: Response, action: string, parseAction = action) {
  if (!response.ok) throw new WebProxyError(`${action}: HTTP ${response.status}`);
  try {
    const value: unknown = await response.json();
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // JSON parse errors can contain parts of the response.
  }
  throw new WebProxyError(`${parseAction}: HTTP ${response.status}`);
}

function controlUrl(proxyUrl, path) {
  let proxy: URL;
  try {
    proxy = proxyUrl instanceof URL ? proxyUrl : new URL(proxyUrl);
  } catch {
    throw new WebProxyError("Koko Web Proxy 地址不是有效 URL");
  }
  if (proxy.protocol !== "http:" || !proxy.hostname || proxy.username || proxy.password) {
    throw new WebProxyError("Koko Web Proxy 地址必须是不含凭据的 HTTP URL");
  }

  let target: URL;
  try {
    target = new URL(path, proxy);
  } catch {
    throw new WebProxyError("无效的 Koko Web Proxy 控制接口地址");
  }
  if (target.origin !== proxy.origin || !target.pathname.startsWith("/_jumpserver/")) {
    throw new WebProxyError("无效的 Koko Web Proxy 控制接口地址");
  }
  return {
    proxy,
    target
  };
}

interface WebProxyControlOptions {
  action?: string;
  body?: string | Uint8Array | null;
  headers?: Record<string, string>;
  method?: string;
  signal?: AbortSignal;
  proxyAuth?: { username: string; password: string };
  agent?: http.Agent;
}

export async function requestWebProxyControl(proxyUrl, path, options: WebProxyControlOptions = {}): Promise<Response> {
  const { proxy, target } = controlUrl(proxyUrl, path);
  const body =
    options.body == null
      ? null
      : typeof options.body === "string"
        ? Buffer.from(options.body)
        : Buffer.from(options.body.buffer, options.body.byteOffset, options.body.byteLength);
  const headers = { ...options.headers };
  if (options.proxyAuth) {
    headers["Proxy-Authorization"] =
      `Basic ${Buffer.from(`${options.proxyAuth.username}:${options.proxyAuth.password}`).toString("base64")}`;
  }
  if (body && !Object.keys(headers).some((name) => name.toLowerCase() === "content-length")) {
    headers["content-length"] = String(body.length);
  }

  try {
    const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const request = http.request(
        {
          hostname: proxy.hostname.replace(/^\[|\]$/g, ""),
          port: proxy.port || 80,
          method: options.method || "GET",
          path: `${target.pathname}${target.search}`,
          headers: { ...headers, host: target.host },
          signal: options.signal ?? AbortSignal.timeout(15_000),
          agent: options.agent
        },
        resolve
      );
      request.on("error", reject);
      request.end(body);
    });
    const status = response.statusCode || 500;
    const keepBody = status >= 200 && status < 300 && status !== 204 && status !== 205;
    const chunks: Buffer[] = [];
    for await (const chunk of response) {
      if (keepBody) chunks.push(chunk);
    }
    const responseHeaders = new Headers();
    for (const [name, value] of Object.entries(response.headers)) {
      if (Array.isArray(value)) {
        for (const item of value) responseHeaders.append(name, item);
      } else if (value !== undefined) {
        responseHeaders.set(name, String(value));
      }
    }
    return new Response(keepBody ? new Uint8Array(Buffer.concat(chunks)) : null, { status, headers: responseHeaders });
  } catch {
    // Socket and parser errors can carry hostnames, request paths or raw packets.
    throw new WebProxyError(options.action || "WebProxy.ConnectionFailed");
  }
}
