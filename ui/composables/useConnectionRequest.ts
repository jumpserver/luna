import ConnectionRequest from "~/components/Modal/connectionRequest.vue";
import type { ConnectionRequestTarget } from "~/composables/useConnectionRequestState";

export function useConnectionRequest() {
  const overlay = useOverlay();

  async function openConnectionRequest(target: ConnectionRequestTarget): Promise<string | false> {
    if (overlay.overlays.some((item) => item.isOpen && item.component === ConnectionRequest)) return false;
    const dialog = overlay.create(ConnectionRequest, { destroyOnClose: true });
    return (await dialog.open({ target }).result) || false;
  }

  return { openConnectionRequest };
}
