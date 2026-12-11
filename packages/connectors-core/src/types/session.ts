import type { JmsComponent } from "./component";

export interface ConnectorTerminalProfile {
  protocol?: string;
  /** Scopes the client's per-asset command history. */
  assetId?: string;
  assetPlatform?: string;
  assetType?: string;
  assetCategory?: string;
}

export interface ConnectorSessionContext {
  component: JmsComponent;
  tokenId: string;
  ticket?: string;
  endpointUrl: string;
  tabId?: string;
  terminalThemeName?: string;
  colorMode?: string;
  themeType?: string;
  disableAutoHash?: string;
  wsQuery?: Record<string, string>;
  actions?: Array<string | { value?: string; label?: string }>;
  terminalProfile?: ConnectorTerminalProfile;
  terminalCommandHistoryScope?: string;
}
