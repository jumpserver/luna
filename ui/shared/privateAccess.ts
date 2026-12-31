// Only non-sensitive values leave the main process. Never include a grant,
// a session identifier, OAuth material, wireguard keys, or a certificate.
export interface PrivateOptions {
  auto: boolean;
  retry: boolean;
  direct: boolean;
}

// A saved account uses the service VIP, but sign-in always uses the HTTPS
// issuer. Only the installed profile can establish this exact alias.
export type PrivateLoginSite = Pick<PrivateSnapshot, "issuer" | "origin">;
export function loginSiteAddress(site: string, installed?: PrivateLoginSite) {
  return installed && site === installed.origin ? installed.issuer : site;
}

export type PrivateEvent = "opening" | "up" | "renew" | "retry" | "denied" | "expired" | "closed" | "failed";
export interface TunnelCounters {
  handshake: number;
  rx: number;
  tx: number;
}

export interface PrivateSnapshot {
  issuer: string;
  origin: string;
  endpoint: string;
  pool: string;
  address?: string;
  status: "offline" | "connecting" | "connected" | "retrying";
  remaining: number;
  started?: number;
  direct?: boolean;
  options: PrivateOptions;
  counters?: TunnelCounters;
  events: { kind: PrivateEvent; at: number }[];
  available: boolean;
  managed: boolean;
}

export interface PrivateDiagnostics {
  public: boolean;
  helper: boolean;
  latency: number | null;
}

export type PrivateAction = "connect" | "disconnect" | "chrome" | "reauth" | "repair" | "remove";

export function tunnelRate(previous: TunnelCounters | undefined, current: TunnelCounters | undefined, elapsed: number) {
  if (!previous || !current || elapsed <= 0 || elapsed > 10000 || current.rx < previous.rx || current.tx < previous.tx)
    return;
  return {
    rx: ((current.rx - previous.rx) * 1000) / elapsed,
    tx: ((current.tx - previous.tx) * 1000) / elapsed
  };
}
