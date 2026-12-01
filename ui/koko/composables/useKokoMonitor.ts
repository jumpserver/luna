import { connectorUrl } from "@jumpserver/connectors-core/useConnectorEndpoint";

export async function getKokoMonitorComponent(sessionId: string, endpointUrl: string, ticket: string) {
  const url = new URL(connectorUrl(endpointUrl, `/koko/api/monitor/${encodeURIComponent(sessionId)}/`));
  if (ticket) url.searchParams.set("ticket", ticket);
  const response = await fetch(url, { credentials: "include" });
  if (!response.ok) throw new Error((await response.text()) || `HTTP ${response.status}`);
  return response.json() as Promise<{ component: "koko" | "lion" }>;
}
