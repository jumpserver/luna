import ts from "typescript";
import { expect, it, vi } from "vitest";
import * as Vue from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import source from "./DesktopModelCheck.vue?raw";

const script = compileScript(parse(source).descriptor, { id: "model-check", inlineTemplate: true });
const { outputText } = ts.transpileModule(script.content, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ESNext }
});

it.skipIf(typeof document === "undefined")(
  "checks on click, retries, and keeps late results out of a replacement desktop",
  async () => {
    const requests: { signal: AbortSignal; resolve: (value: string) => void }[] = [];
    const checkDesktopModel = vi.fn(
      (_login, signal: AbortSignal) => new Promise<string>((resolve) => requests.push({ signal, resolve }))
    );
    const component = new Function(
      "require",
      "useI18n",
      "ref",
      "shallowRef",
      "onScopeDispose",
      `const exports={};\n${outputText}\nreturn exports.default;`
    )(
      (name: string) => (name === "vue" ? Vue : { checkDesktopModel }),
      () => ({ t: (key: string) => key }),
      Vue.ref,
      Vue.shallowRef,
      Vue.onScopeDispose
    );
    const context = Vue.ref("a");
    const app = Vue.createApp({
      setup: () => () =>
        Vue.h(component, { key: context.value, site: "https://site", accountId: "user", organizationId: context.value })
    });
    app.component(
      "UButton",
      Vue.defineComponent({
        setup(_, { slots }) {
          return () => Vue.h("button", slots.default?.());
        }
      })
    );
    const root = document.createElement("div");
    app.mount(root);
    try {
      const click = () => root.querySelector("button")!.click();
      expect(root.textContent).toContain("test_image");
      expect(requests).toHaveLength(0);
      click();
      click();
      await Vue.nextTick();
      expect(requests).toHaveLength(1);
      expect(root.textContent).toContain("checking");
      expect(checkDesktopModel.mock.calls[0]![0]).toEqual({
        site: "https://site",
        accountId: "user",
        organizationId: "a"
      });
      requests[0]!.resolve("desktop_model_image_unverified");
      await vi.waitFor(() => expect(root.textContent).toContain("desktop_model_image_unverified"));
      click();
      await Vue.nextTick();
      context.value = "b";
      await Vue.nextTick();
      expect(requests[1]!.signal.aborted).toBe(true);
      requests[1]!.resolve("desktop_model_ready");
      await Vue.nextTick();
      expect(root.textContent).not.toContain("desktop_model_ready");
      click();
      requests[2]!.resolve("desktop_model_ready");
      await vi.waitFor(() => expect(root.textContent).toContain("desktop_model_ready"));
    } finally {
      app.unmount();
    }
  }
);
