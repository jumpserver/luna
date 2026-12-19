import ts from "typescript";
import { expect, it, vi } from "vitest";
import * as Vue from "vue";
import type { SetupContext } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { workspaceButtonClass } from "~/shared/theme/workspaceButton";
import sftpTabSource from "#koko/components/FileManagement/workspace/SftpRemoteMachineTabs.vue?raw";
import subTabSource from "./subTabStrip.vue?raw";

const noop = () => undefined;

function compileComponent(source: string, id: string) {
  const { descriptor } = parse(source);
  const script = compileScript(descriptor, { id, inlineTemplate: true });
  const { outputText } = ts.transpileModule(script.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS }
  });
  const scope = {
    ...Vue,
    useI18n: () => ({ t: (key: string) => key })
  };
  return new Function("require", ...Object.keys(scope), `const exports = {};\n${outputText}\nreturn exports.default;`)(
    (name: string) => (name === "vue" ? Vue : { workspaceButtonClass }),
    ...Object.values(scope)
  );
}

async function mountDragComponent(source: string, id: string, props: Record<string, unknown>, selector: string) {
  const { page, userEvent } = await import("vitest/browser");
  await page.viewport(800, 500);
  const component = compileComponent(source, id);
  const slotComponent = (tag: string, attrs: Record<string, string> = {}) =>
    Vue.defineComponent({
      setup(_props: Record<string, unknown>, { slots }: SetupContext) {
        return () => Vue.h(tag, attrs, slots.default?.());
      }
    });
  const host = document.createElement("div");
  const app = Vue.createApp({
    render: () =>
      Vue.h("div", { style: "width: 640px; padding: 24px" }, [
        Vue.h(component, props),
        Vue.h("textarea", { style: "width: 300px; height: 80px" })
      ])
  });
  app.component("UIcon", { render: () => Vue.h("span") });
  app.component("UButton", slotComponent("button", { type: "button" }));
  app.component("UBadge", slotComponent("span"));
  app.component("UDropdownMenu", slotComponent("div"));
  document.body.append(host);
  app.mount(host);
  await Vue.nextTick();
  return {
    app,
    host,
    selector: host.querySelector<HTMLElement>(selector)!,
    textarea: host.querySelector<HTMLTextAreaElement>("textarea")!,
    userEvent
  };
}

async function dragToTextarea(source: string, id: string, props: Record<string, unknown>, selector: string) {
  const mounted = await mountDragComponent(source, id, props, selector);
  try {
    let transfer = { types: [] as string[], plain: "", dedicated: "" };
    mounted.selector.addEventListener("dragstart", (event) => {
      const dataTransfer = event.dataTransfer!;
      transfer = {
        types: [...dataTransfer.types],
        plain: dataTransfer.getData("text/plain"),
        dedicated: dataTransfer.getData(
          id === "sub-tab-drag" ? "application/x-jumpserver-editor-tab" : "application/x-jumpserver-sftp-pane"
        )
      };
    });
    await mounted.userEvent.dragAndDrop(mounted.selector, mounted.textarea, { timeout: 2000 });
    await Vue.nextTick();
    return { transfer, textareaValue: mounted.textarea.value };
  } finally {
    mounted.app.unmount();
    mounted.host.remove();
  }
}

it.skipIf(typeof document === "undefined")("does not expose editor subtab IDs as plain text", async () => {
  const result = await dragToTextarea(
    subTabSource,
    "sub-tab-drag",
    {
      tabs: [{ id: "editor-tab-1", label: "Editor", icon: "i-lucide-file-code" }],
      activeId: "editor-tab-1",
      reorderable: true,
      draggedId: "",
      onContextmenu: noop,
      onDragstart: noop,
      onDragend: noop
    },
    '[role="tab"]'
  );

  expect(result.textareaValue).toBe("");
  expect(result.transfer.dedicated).toBe("editor-tab-1");
  expect(result.transfer.types).not.toContain("text/plain");
  expect(result.transfer.plain).toBe("");
});

it.skipIf(typeof document === "undefined")(
  "keeps editor subtab reordering working with its dedicated payload",
  async () => {
    const onReorder = vi.fn();
    const mounted = await mountDragComponent(
      subTabSource,
      "sub-tab-reorder",
      {
        tabs: [
          { id: "editor-tab-1", label: "First", icon: "i-lucide-file-code" },
          { id: "editor-tab-2", label: "Second", icon: "i-lucide-file-code" }
        ],
        activeId: "editor-tab-1",
        reorderable: true,
        draggedId: "",
        onReorder
      },
      '[role="tab"]'
    );
    try {
      const target = mounted.host.querySelectorAll<HTMLElement>('[role="tab"]')[1]!;
      const rect = target.getBoundingClientRect();
      await mounted.userEvent.dragAndDrop(mounted.selector, target, {
        targetPosition: { x: rect.width * 0.8, y: rect.height / 2 },
        timeout: 2000
      });
      expect(onReorder).toHaveBeenCalledWith("editor-tab-1", "editor-tab-2", "after");
    } finally {
      mounted.app.unmount();
      mounted.host.remove();
    }
  }
);

it.skipIf(typeof document === "undefined")(
  "keeps SFTP pane reordering working with its dedicated payload",
  async () => {
    const updatePanes = vi.fn();
    const panes = [
      { id: "sftp-pane-1", assetName: "First", pinned: false, transferEndpoint: { id: "sftp:asset-1" } },
      { id: "sftp-pane-2", assetName: "Second", pinned: false, transferEndpoint: { id: "sftp:asset-2" } }
    ];
    const mounted = await mountDragComponent(
      sftpTabSource,
      "sftp-tab-reorder",
      {
        panes,
        activeId: panes[0]!.id,
        transferCount: () => 0,
        isConnected: () => true,
        "onUpdate:panes": updatePanes
      },
      ".sftp-file-management__machine-tab"
    );
    try {
      const target = mounted.host.querySelectorAll<HTMLElement>(".sftp-file-management__machine-tab")[1]!;
      const rect = target.getBoundingClientRect();
      await mounted.userEvent.dragAndDrop(mounted.selector, target, {
        targetPosition: { x: rect.width * 0.8, y: rect.height / 2 },
        timeout: 2000
      });
      expect(updatePanes).toHaveBeenCalledWith([panes[1], panes[0]]);
    } finally {
      mounted.app.unmount();
      mounted.host.remove();
    }
  }
);

it.skipIf(typeof document === "undefined")("does not expose SFTP pane IDs as plain text", async () => {
  const pane = {
    id: "sftp-pane-1",
    assetName: "Linux",
    pinned: false,
    transferEndpoint: { id: "sftp:asset-1" }
  };
  const result = await dragToTextarea(
    sftpTabSource,
    "sftp-tab-drag",
    {
      panes: [pane],
      activeId: pane.id,
      transferCount: () => 0,
      isConnected: () => true,
      onPaneDragStart: noop,
      onPaneDragEnd: noop
    },
    ".sftp-file-management__machine-tab"
  );

  expect(result.textareaValue).toBe("");
  expect(result.transfer.dedicated).toBe("sftp-pane-1");
  expect(result.transfer.types).not.toContain("text/plain");
  expect(result.transfer.plain).toBe("");
});
