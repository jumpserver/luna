import { afterEach, expect, it, vi } from "vitest";
import { shallowRef } from "vue";
import { writeKokoTerminalCommand } from "#koko";
import { useTerminalSnippetWriter } from "./useSnippets";

vi.mock("#koko", () => ({ writeKokoTerminalCommand: vi.fn(() => true) }));
vi.mock("~/components/Modal/terminalSnippetVariables.vue", () => ({ default: {} }));
vi.mock("~/composables/useApiRequest", () => ({}));
vi.mock("~/store/modules/userInfo", () => ({}));
const group = { sourceId: "one", targetIds: ["two"] };
const broadcast = shallowRef<typeof group | null>(null);
const activePaneId = shallowRef("one");
const open = vi.fn();

vi.mock("#koko/composables/terminal/useTerminalBroadcast", () => ({
  useKokoTerminalBroadcast: () => ({ broadcast })
}));

function setup() {
  vi.stubGlobal("useI18n", () => ({ t: (key: string) => key }));
  vi.stubGlobal("useToast", () => ({ add: vi.fn() }));
  vi.stubGlobal("useOverlay", () => ({ create: () => ({ open }) }));
  vi.stubGlobal("useWorkspaceTabs", () => ({ activePaneId }));
  return useTerminalSnippetWriter();
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  activePaneId.value = "one";
  broadcast.value = null;
});

it("prompts for a script placeholder and leaves literal history untouched", async () => {
  const write = setup();
  const args = "echo {{ jms_name }}";
  open.mockReturnValueOnce({ result: Promise.resolve("echo example") });
  expect(await write({ name: "demo", args, variable: [] }, "one", false)).toBe(true);
  expect(writeKokoTerminalCommand).toHaveBeenCalledWith("one", "echo example", false);
  expect(await write(args, "one", false)).toBe(true);
  expect(open).toHaveBeenCalledTimes(1);
  expect(writeKokoTerminalCommand).toHaveBeenLastCalledWith("one", args, false);
});

it("does not send a cancelled multiline paste or run against changed broadcast targets", async () => {
  const write = setup();
  open.mockReturnValueOnce({ result: Promise.resolve(null) });
  expect(await write("pwd\nls", "one", false)).toBe(false);
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ riskyPaste: true }));
  broadcast.value = group;
  open.mockReturnValueOnce({ result: Promise.resolve("pwd") });
  const pending = write("pwd", "one", true);
  expect(open).toHaveBeenLastCalledWith(expect.objectContaining({ count: 2, run: true }));
  broadcast.value = { sourceId: "one", targetIds: ["three"] };
  expect(await pending).toBe(false);
  expect(writeKokoTerminalCommand).not.toHaveBeenCalled();
});
