import type { AssetDetail } from "~/types";
import { ApiRequestError, getAssetDetailRequest, getPublicSettings } from "~/composables/useApiRequest";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { connectionRequestsEnabled, getVisibleConnectionProtocols, hasConnectionAccess } from "~/utils/connection";

export function useConnectionAccess() {
  const { openConnectionRequest } = useConnectionRequest();
  const { t } = useI18n();
  const store = useUserInfoStore();
  const scope = getCurrentScope();

  async function loadConnectionAsset(
    assetId: string,
    orgId: string,
    protocol?: string,
    fromLink = false
  ): Promise<{ detail: AssetDetail; grantedProtocol?: string } | null> {
    const account = store.currentAccountId;
    const organization = store.orgId;
    const current = () => scope?.active !== false && account === store.currentAccountId && organization === store.orgId;
    let detail: AssetDetail | undefined;
    let accessError: ApiRequestError | undefined;
    try {
      detail = await getAssetDetailRequest(assetId, orgId);
    } catch (error) {
      // A recipient without any grant cannot read the asset. Only the ticket
      // endpoint can decide whether the organization allows a new request.
      if (!fromLink || !(error instanceof ApiRequestError) || ![403, 404].includes(error.status)) throw error;
      accessError = error;
    }
    if (!current()) return null;
    if (detail && hasConnectionAccess(detail.permed_accounts, detail.permed_protocols) !== false) return { detail };
    // A standalone link can load the asset before the first workspace settings response.
    if (store.canRequestConnection === undefined) {
      const enabled = await getPublicSettings()
        .then(connectionRequestsEnabled)
        .catch(() => false);
      if (!current()) return null;
      store.canRequestConnection ??= enabled;
    }
    if (!store.canRequestConnection) {
      if (detail) return { detail };
      throw accessError;
    }
    const targetOrg = detail?.org_id || orgId;
    if (!targetOrg) return null;
    const grantedProtocol = await openConnectionRequest({ assetId, orgId: targetOrg, protocol });
    if (!grantedProtocol || !current()) return null;

    const refreshed = await getAssetDetailRequest(assetId, targetOrg, grantedProtocol);
    if (!current()) return null;
    const granted = getVisibleConnectionProtocols(refreshed.permed_protocols).find(
      (item) => item.name === grantedProtocol
    );
    if (!granted) throw new Error(t("ConnectError.ProtocolUnavailable"));
    if (!hasConnectionAccess(refreshed.permed_accounts, [granted])) throw new Error(t("ConnectionRequest.Required"));
    return { detail: refreshed, grantedProtocol };
  }

  return { loadConnectionAsset };
}
