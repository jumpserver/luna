import { createPinia, disposePinia } from "pinia";
import piniaPluginPersistedstate from "pinia-plugin-persistedstate";
import { expect, it, onTestFinished, vi } from "vitest";
import { createApp, nextTick } from "vue";
import { useUserInfoStore } from "./userInfo";

vi.hoisted(() => {
  if (typeof window !== "undefined") return;
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key)
  });
});

// Let VueUse discover the native BroadcastChannel in the Node test runner too.
vi.mock("@vueuse/core", async (importOriginal) => {
  const core = await importOriginal<typeof import("@vueuse/core")>();
  return {
    ...core,
    useBroadcastChannel: (options: { name: string }) =>
      core.useBroadcastChannel({ ...options, window: globalThis as typeof window })
  };
});

const account = (id: string) => ({
  accountId: id,
  userId: `user-${id}`,
  site: "https://example.com",
  connectionInfo: { username: id, protocol: "ssh" },
  connectionInfoMap: {
    asset: { username: id, protocol: "ssh", rememberSecret: true, dynamicPassword: `secret-${id}` }
  },
  connectionPreferenceMap: { asset: { username: id, protocol: "ssh" } },
  protocolConnectionPreferenceMap: { ssh: { connectMethod: "web_cli" } }
});

const openWindow = (id: string) => {
  const pinia = createPinia().use(piniaPluginPersistedstate);
  createApp({}).use(pinia);
  onTestFinished(() => disposePinia(pinia));
  const store = useUserInfoStore(pinia);
  store.setUserLoggedIn(false);
  store.selectAccountForLogin(id);
  store.setUserLoggedIn(true);
  return store;
};

it.each(["a", "b"])("keeps A cleared when a second window persists account %s", async (active) => {
  const a = account("a");
  const b = account("b");
  localStorage.setItem("userInfoV2", JSON.stringify({ userMap: { a, b } }));
  onTestFinished(() => localStorage.removeItem("userInfoV2"));

  const first = openWindow("a");
  await nextTick();
  const second = openWindow(active);
  await nextTick();
  expect(second.userMap.a?.connectionInfoMap).toEqual(a.connectionInfoMap);
  expect(await first.clearSavedAssetConnections()).toBe(true);
  await expect.poll(() => second.userMap.a?.connectionInfoMap).toEqual({});

  if (active === "a") {
    expect(second.hasSavedAssetConnections).toBe(false);
    expect(second.currentUser?.connectionInfo).toEqual({ protocol: "", username: "" });
    return;
  }

  expect(second.currentAccountId).toBe("b");
  expect(second.currentUser?.connectionInfo).toEqual(b.connectionInfo);
  expect(second.currentConnectionInfoMap).toEqual(b.connectionInfoMap);
  expect(second.currentConnectionPreferenceMap).toEqual(b.connectionPreferenceMap);
  const preference = { connectMethod: "ssh_client" };
  second.setConnectionPreferenceForProtocol("ssh", preference);
  await nextTick();

  const saved = JSON.parse(localStorage.getItem("userInfoV2")!);
  expect(saved.userMap.a).toEqual({
    ...a,
    connectionInfo: { protocol: "", username: "" },
    connectionInfoMap: {},
    connectionPreferenceMap: {},
    protocolConnectionPreferenceMap: {}
  });
  expect(saved.userMap.b).toEqual({ ...b, protocolConnectionPreferenceMap: { ssh: preference } });
  expect(saved.currentConnectionInfoMap).toEqual(b.connectionInfoMap);
  expect(saved.currentConnectionPreferenceMap).toEqual(b.connectionPreferenceMap);
});

it("ignores broadcasts for a different site or user sharing the account key", async () => {
  const a = account("a");
  const b = account("b");
  localStorage.setItem("userInfoV2", JSON.stringify({ userMap: { a, b } }));
  onTestFinished(() => localStorage.removeItem("userInfoV2"));
  const store = openWindow("b");
  await nextTick();
  const sender = new BroadcastChannel("luna-clear-asset-connections");
  onTestFinished(() => sender.close());

  sender.postMessage({ accountId: "b", site: "https://other.example.com", userId: b.userId });
  sender.postMessage({ accountId: "b", site: b.site, userId: "another-user" });
  // A matching message on the same channel confirms the preceding messages were delivered.
  sender.postMessage({ accountId: "a", site: a.site, userId: a.userId });
  await expect.poll(() => store.userMap.a?.connectionInfoMap).toEqual({});
  expect(store.userMap.b).toEqual(b);
  expect(store.currentConnectionInfoMap).toEqual(b.connectionInfoMap);
});
