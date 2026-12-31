import type { GuacamoleConnectionErrorDetails } from "./status";

const stages = {
  "SVNC-0000": "Connection",
  "SVNC-1001": "Network",
  "SVNC-1002": "Connection",
  "SVNC-1003": "Gateway",
  "SVNC-1004": "Handshake",
  "SVNC-2001": "Auth",
  "SVNC-2002": "Auth",
  "SVNC-2003": "Auth",
  "SVNC-3001": "Desktop",
  "SVNC-3002": "Desktop",
  "SVNC-3003": "Desktop",
  "SVNC-5001": "Confirmation",
  "SVNC-5002": "Confirmation",
  "SVNC-5003": "Confirmation",
  "SVNC-5004": "Confirmation"
} as const;
type SvncCode = keyof typeof stages;

// Older proxies use 1007 for every forwarding failure. 515 may also
// represent SFTP startup failure, so neither proves a gateway problem.
const legacy: Partial<Record<number, SvncCode>> = {
  514: "SVNC-1002",
  515: "SVNC-0000",
  519: "SVNC-3001",
  520: "SVNC-3001",
  769: "SVNC-2001",
  1007: "SVNC-0000"
};

export function svncDiagnosis(protocol: string, details?: GuacamoleConnectionErrorDetails) {
  if (!details || typeof details.code !== "number") return;
  // Standalone Lion may not receive the session event before a failed dial.
  const tagged = typeof details.message === "string" && Object.hasOwn(stages, details.message);
  if (protocol ? protocol.toLowerCase() !== "svnc" : !tagged) return;
  const fallback = legacy[details.code];
  if (!fallback) return;
  const code = tagged ? (details.message as SvncCode) : fallback;
  const id = details.sessionId;
  const sessionId =
    typeof id === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) ? id : undefined;
  const time = `${new Date().toISOString().slice(0, 19).replace("T", " ")} UTC`;
  return { code, stage: stages[code], time, sessionId };
}
