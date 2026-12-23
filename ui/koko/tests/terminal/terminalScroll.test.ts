import { Terminal } from "@xterm/xterm";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import * as Vue from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { watchTerminalScrolledUp } from "#koko/utils/terminalScroll";
import source from "../../components/Terminal/ScrollToBottom.vue?raw";
import "@xterm/xterm/css/xterm.css";

function openTerminal() {
  const container = document.createElement("div");
  container.style.cssText = "width: 600px; height: 300px";
  document.body.appendChild(container);
  const terminal = new Terminal({ cols: 40, rows: 10 });
  terminal.open(container);
  const write = (data: string) => new Promise<void>((resolve) => terminal.write(data, resolve));
  const close = () => {
    terminal.dispose();
    container.remove();
  };
  return { terminal, write, close };
}

const lines = (count: number, prefix = "line") =>
  Array.from({ length: count }, (_, index) => `${prefix} ${index}`).join("\r\n");

it.skipIf(typeof document === "undefined")(
  "reports when the viewport leaves and returns to the latest output",
  async () => {
    const { terminal, write, close } = openTerminal();
    const onChange = vi.fn();
    const stop = watchTerminalScrolledUp(terminal, onChange);
    try {
      expect(onChange.mock.calls).toEqual([[false]]);

      await write(lines(30));
      expect(onChange.mock.calls).toEqual([[false]]);

      terminal.scrollLines(-5);
      expect(onChange).toHaveBeenLastCalledWith(true);

      await write(`\r\n${lines(5, "more")}`);
      expect(onChange).toHaveBeenLastCalledWith(true);
      expect(terminal.buffer.active.viewportY).toBeLessThan(terminal.buffer.active.baseY);

      terminal.scrollToBottom();
      expect(onChange.mock.calls).toEqual([[false], [true], [false]]);

      stop();
      terminal.scrollToTop();
      expect(onChange).toHaveBeenCalledTimes(3);
    } finally {
      stop();
      close();
    }
  }
);

it.skipIf(typeof document === "undefined")("treats the alternate screen as the latest output", async () => {
  const { terminal, write, close } = openTerminal();
  const onChange = vi.fn();
  const stop = watchTerminalScrolledUp(terminal, onChange);
  try {
    await write(lines(30));
    terminal.scrollToTop();
    expect(onChange).toHaveBeenLastCalledWith(true);

    await write("\x1B[?1049h");
    expect(onChange).toHaveBeenLastCalledWith(false);
  } finally {
    stop();
    close();
  }
});

function compileScrollToBottom() {
  const { descriptor } = parse(source);
  const script = compileScript(descriptor, { id: "scroll-to-bottom-test", inlineTemplate: true });
  const { outputText } = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const scope = { ...Vue, watchTerminalScrolledUp, useI18n: () => ({ t: (key: string) => key }) };
  return new Function("require", ...Object.keys(scope), `const exports = {};\n${outputText}\nreturn exports.default;`)(
    (name: string) => (name === "vue" ? Vue : scope),
    ...Object.values(scope)
  );
}

it.skipIf(typeof document === "undefined")(
  "shows the button while scrolled up and returns to the latest output",
  async () => {
    const { terminal, write, close } = openTerminal();
    const props = Vue.shallowReactive<{ terminal: Terminal | null }>({ terminal: null });
    const app = Vue.createApp({ render: () => Vue.h(compileScrollToBottom(), props) });
    app.component(
      "UButton",
      Vue.defineComponent({
        props: { label: String },
        emits: ["click"],
        setup:
          (buttonProps, { emit }) =>
          () =>
            Vue.h("button", { onClick: () => emit("click") }, buttonProps.label)
      })
    );
    const host = document.createElement("div");
    app.mount(host);
    try {
      await write(lines(30));
      props.terminal = terminal;
      await Vue.nextTick();
      expect(host.querySelector("button")).toBeNull();

      terminal.scrollLines(-5);
      await Vue.nextTick();
      const button = host.querySelector("button");
      expect(button?.textContent).toBe("koko.terminal.scrollToBottom");

      button!.click();
      await Vue.nextTick();
      expect(terminal.buffer.active.viewportY).toBe(terminal.buffer.active.baseY);
      expect(document.activeElement).toBe(terminal.textarea);
      expect(host.querySelector("button")).toBeNull();

      terminal.scrollToTop();
      await Vue.nextTick();
      expect(host.querySelector("button")).not.toBeNull();
      props.terminal = null;
      await Vue.nextTick();
      expect(host.querySelector("button")).toBeNull();
    } finally {
      app.unmount();
      close();
    }
  }
);
