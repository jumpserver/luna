import { connectorUrl } from "@jumpserver/connectors-core/useConnectorEndpoint";
import { desktopInvoke } from "~/shared/desktop/bridge";
import { getWebApiMutationHeaders, isDesktopRuntime } from "~/utils/runtime";

export interface KokoTicketRequest {
  baseUrl: string;
  tokenId: string;
  orgId?: string;
}

export interface KokoTicketResult {
  ticket?: string;
}

type KokoTicketProvider = (request: KokoTicketRequest) => Promise<KokoTicketResult>;

let kokoTicketProvider: KokoTicketProvider | null = null;

/**
 * Mints tickets for the workspace's connector sessions. Registered by the workspace layout and the
 * standalone session window; other standalone connector pages fall back to cookie authentication.
 */
export async function workspaceKokoTicketProvider(request: KokoTicketRequest): Promise<KokoTicketResult> {
  if (isDesktopRuntime()) return desktopInvoke<KokoTicketResult>("create_koko_connect_ticket", { ...request });

  // Connector-owned endpoint, so raw fetch rather than apiRequest.
  const response = await fetch(connectorUrl(request.baseUrl, "/koko/api/connect-ticket/"), {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", ...getWebApiMutationHeaders() },
    body: JSON.stringify({ token_id: request.tokenId })
  });
  if (!response.ok) throw new Error(`create koko connect ticket failed: ${response.status}`);
  return response.json() as Promise<KokoTicketResult>;
}

export const useWorkspaceConnectors = () => {
  const registerKokoTicketProvider = (provider: KokoTicketProvider | null) => {
    kokoTicketProvider = provider;
  };

  const createKokoTicket = (request: KokoTicketRequest) => {
    // Standalone connector pages do not mount the workspace ticket provider.
    if (!kokoTicketProvider && isDesktopRuntime()) {
      return desktopInvoke<KokoTicketResult>("create_koko_connect_ticket", { ...request });
    }
    if (!kokoTicketProvider) return Promise.resolve<KokoTicketResult>({});
    return kokoTicketProvider(request);
  };

  return {
    createKokoTicket,
    registerKokoTicketProvider
  };
};
