import { useResizeObserver } from "@vueuse/core";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import * as Vue from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import * as terminalBroadcast from "#koko/composables/terminal/useTerminalBroadcast";
import { resolveAssetIconFromFields } from "~/utils/assetIcon";
import iconSource from "../AppAssetIcon.vue?raw";
import source from "./tabHeader.vue?raw";

function compileComponent(source: string, services: Record<string, unknown> = {}) {
  const { descriptor } = parse(source);
  const script = compileScript(descriptor, { id: "tab-header-test", inlineTemplate: true });
  const { outputText } = ts.transpileModule(script.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS }
  });
  const scope = {
    ...Vue,
    ...terminalBroadcast,
    useWorkspacePaneSurfaceRegistry: () => ({ focusPaneSurface: vi.fn() }),
    hasUnreadTerminalAlarm: () => false,
    hasUnreadTerminalNotification: () => false,
    useAppShortcuts: () => ({ kbds: () => [], sessionDigitShortcuts: Vue.ref(false) }),
    hasUnreadTerminalOutput: () => false,
    ...services
  };
  return new Function("require", ...Object.keys(scope), `const exports = {};\n${outputText}\nreturn exports.default;`)(
    (name: string) => (name === "vue" ? Vue : scope),
    ...Object.values(scope)
  );
}

it.skipIf(typeof document === "undefined")(
  "renders server icons without CORS masks and recovers after image failure",
  async () => {
    const props = Vue.reactive({
      src: "https://server.example/static/img/platforms/macos.123456abcdef.svg",
      fallback: "i-lucide-terminal"
    });
    const icon = compileComponent(iconSource);
    const app = Vue.createApp({ render: () => Vue.h(icon, props) });
    app.component(
      "UIcon",
      Vue.defineComponent({
        props: { name: String },
        setup: (iconProps) => () => Vue.h("span", { "data-fallback": iconProps.name })
      })
    );
    const host = document.createElement("div");
    app.mount(host);
    try {
      expect(host.querySelector("img")?.getAttribute("src")).toBe(props.src);
      expect(host.querySelector("[style*='mask']")).toBeNull();
      host.querySelector("img")!.dispatchEvent(new Event("error"));
      await Vue.nextTick();
      expect(host.querySelector("[data-fallback]")?.getAttribute("data-fallback")).toBe(props.fallback);
      props.src = "/icons/linux.svg";
      await Vue.nextTick();
      expect(host.querySelector("img")?.getAttribute("src")).toBe(props.src);
    } finally {
      app.unmount();
    }
  }
);

it.skipIf(typeof document === "undefined").each([false, true])(
  "preserves group icons and unread dots, and excludes hidden tabs from width (standalone: %s)",
  async (standalone) => {
    const group = Vue.reactive({ id: "servers", title: "Servers", collapsed: false });
    const tabs = Vue.ref([
      { id: "linux", assetName: "Linux", assetType: "linux", group, panes: [{ id: "linux-1" }] },
      { id: "mysql", assetName: "MySQL", assetType: "mysql", group, panes: [{ id: "mysql-1" }, { id: "mysql-2" }] },
      { id: "cisco", assetName: "Cisco", assetType: "cisco", panes: [{ id: "cisco-1" }] }
    ]);
    const activeTabId = Vue.ref("mysql");
    const active = Vue.ref("");
    const select = vi.fn((page: string) => {
      active.value = page;
    });
    const component = compileComponent(source, {
      useOptionalWorkbench: () => ({
        scope: Vue.ref("main"),
        labels: Vue.ref({ home: "Overview", assetList: "Assets", files: "Files" }),
        active,
        select
      }),
      workbenchIcons: { home: "overview", assetList: "list", files: "folder" },
      useResizeObserver,
      hasUnreadTerminalAlarm: (paneId: string) => paneId === "mysql-2",
      hasUnreadTerminalNotification: (paneId: string) => paneId === "cisco-1",
      hasUnreadTerminalOutput: (paneId: string) => ["linux-1", "mysql-1", "cisco-1"].includes(paneId),
      sessionGroupSaveError: Vue.ref(""),
      resolveAssetIconFromFields,
      useAssetIcon: () => resolveAssetIconFromFields,
      useUserInfoStore: () => ({ loggedIn: Vue.ref(true) }),
      storeToRefs: (store: unknown) => store,
      useI18n: () => ({ t: (key: string) => key }),
      useToast: () => ({ add: vi.fn() }),
      useRuntimeConfig: () => ({ app: { baseURL: "/" } }),
      usePlatform: () => ({ isMacOS: Vue.ref(false) }),
      useSettingsWindow: () => ({ open: Vue.ref(false) }),
      useWorkspaceTabs: () => ({
        tabs,
        activeTabId,
        activeTab: Vue.computed(() => tabs.value.find((tab) => tab.id === activeTabId.value)),
        tabGroups: Vue.ref([group]),
        draggedTabId: Vue.ref(""),
        toggleTabGroup: () => (group.collapsed = !group.collapsed)
      }),
      useWorkspaceTabMenu: () => ({}),
      useWorkspaceRestore: () => ({ canReopenClosedTab: Vue.ref(false), reopenClosedTab: vi.fn() }),
      useEventListener: vi.fn(),
      isDesktopRuntime: () => false
    });
    const host = document.createElement("div");
    host.style.setProperty("--workspace-session-tab-width", "176px");
    document.body.append(host);
    const app = Vue.createApp(component, { standalone });
    app.component("AppAssetIcon", compileComponent(iconSource));
    app.component("UIcon", { render: () => Vue.h("svg") });
    app.component(
      "UButton",
      Vue.defineComponent({
        setup:
          (_props, { slots }) =>
          () =>
            Vue.h("button", slots.default?.())
      })
    );
    app.component(
      "UTooltip",
      Vue.defineComponent({
        props: { text: String, delayDuration: Number },
        setup:
          (_props, { slots }) =>
          () =>
            slots.default?.()
      })
    );
    app.component("WorkspaceAddSessionPopover", { render: () => Vue.h("button", "+") });
    for (const name of ["UDropdownMenu", "UModal", "UInput", "WorkspaceTerminalBroadcast"])
      app.component(name, { render: () => null });
    app.mount(host);
    try {
      await Vue.nextTick();
      const pins = [...host.querySelectorAll<HTMLButtonElement>("nav button")];
      expect(pins.map((pin) => pin.getAttribute("aria-label"))).toEqual(standalone ? [] : ["Overview", "Files"]);
      for (const [index, pin] of pins.entries()) {
        expect(pin.closest(".workspace-tab-strip")).toBeNull();
        expect(pin.draggable).toBe(false);
        expect(pin.querySelector(".workspace-session-tab-close")).toBeNull();
        pin.click();
        expect(select).toHaveBeenLastCalledWith(["home", "files"][index]);
        await Vue.nextTick();
        expect(host.querySelectorAll("nav [aria-current=page]")).toHaveLength(1);
        expect(pin.getAttribute("aria-current")).toBe("page");
      }
      active.value = "";
      await Vue.nextTick();
      expect(host.querySelectorAll("nav [aria-current=page]")).toHaveLength(0);
      expect(host.querySelectorAll("nav button")).toHaveLength(standalone ? 0 : 2);
      expect(host.querySelector('nav [aria-label="Assets"]')).toBeNull();
      const images = [...host.querySelectorAll("img")];
      expect(images).toHaveLength(3);
      expect(host.querySelector('[data-tab-id="cisco"] img')?.getAttribute("src")).toBe("/icons/cisco.svg");
      const unreadLabels = (tabId: string) =>
        [...host.querySelectorAll(`[data-tab-id="${tabId}"] .sr-only`)].map((element) => element.textContent);
      expect(unreadLabels("linux")).toEqual(["WorkspacePane.UnreadOutput"]);
      expect(unreadLabels("mysql")).toEqual(["TerminalAlarm.Unread"]);
      expect(unreadLabels("cisco")).toEqual(["TerminalAlarm.UnreadNotification"]);
      const capsule = host.querySelector<HTMLElement>(".workspace-tab-capsule")!;
      const expandedWidth = getComputedStyle(capsule).width;
      for (let i = 0; i < 3; i++) {
        const label = host.querySelector<HTMLButtonElement>(".workspace-tab-group-label");
        if (label) label.click();
        else group.collapsed = true;
        await Vue.nextTick();
        const buttons = [...host.querySelectorAll<HTMLElement>("[data-tab-id]")];
        expect(buttons.filter((button) => button.style.display !== "none")).toHaveLength(standalone ? 3 : 1);
        expect(Number.parseFloat(expandedWidth) - Number.parseFloat(getComputedStyle(capsule).width)).toBe(
          standalone ? 0 : 360
        );
        expect(host.querySelector("[data-group-active='true']") !== null).toBe(!standalone);
        if (label) label.click();
        else group.collapsed = false;
        await Vue.nextTick();
        expect(getComputedStyle(capsule).width).toBe(expandedWidth);
        const currentImages = [...host.querySelectorAll("img")];
        images.forEach((image, index) => expect(currentImages[index]).toBe(image));
      }
    } finally {
      app.unmount();
      host.remove();
    }
  }
);
