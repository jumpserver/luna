import type { TerminalCommandSpec } from "#koko/composables/terminal/terminalCommandSpecs";
import { describe, expect, it, vi } from "vitest";
import {
  getTerminalCommandSpecSuggestions,
  terminalCommandSpec,
  terminalCommandSpecNames,
  terminalCommandWords
} from "#koko/composables/terminal/terminalCommandSpecs";
import { getTerminalCommandSuggestions } from "#koko/composables/terminal/terminalCommandSuggestions";

const script = vi.fn();
const generateSpec = vi.fn();
const tool: TerminalCommandSpec = {
  name: "tool",
  options: [
    { name: ["-v", "--verbose"], description: "Verbose output", isPersistent: true },
    { name: "--help", description: "Show help" }
  ],
  subcommands: [
    {
      name: ["remove", "rm"],
      description: "Remove items",
      options: [
        { name: "--force", description: "Do not ask" },
        { name: "--output", args: { suggestions: ["json", { name: "yaml", description: "YAML" }] } },
        { name: "--hidden", hidden: true }
      ],
      args: { name: "item", isVariadic: true, suggestions: ["alpha", "beta"], generators: { script } } as never
    },
    { name: "restart", description: "Restart the service", generateSpec } as never,
    { name: "old", deprecated: true }
  ]
};
const lookup = (name: string) => (name === "tool" ? tool : undefined);
const suggest = (line: string) => getTerminalCommandSpecSuggestions(line, lookup);

describe("terminal command specs", () => {
  it("splits the last command into words, skipping sudo and variable assignments", () => {
    expect(terminalCommandWords("ps aux | sudo LANG=C grep -i ")).toEqual(["grep", "-i", ""]);
    expect(terminalCommandWords('echo \'a b\' "c\\" d" e\\ f')).toEqual(["echo", "a b", 'c" d', "e f"]);
    expect(terminalCommandWords("echo 'open")).toBeUndefined();
    expect(terminalCommandWords("make && git st")).toEqual(["git", "st"]);
  });

  it("completes subcommands with their descriptions, skipping hidden and deprecated entries", () => {
    expect(suggest("tool re")).toEqual([
      { command: "tool remove", description: "Remove items" },
      { command: "tool restart", description: "Restart the service" }
    ]);
    expect(suggest("tool ").map((item) => item.command)).toEqual(["tool remove", "tool restart"]);
    expect(suggest("tool remove")).toEqual([]);
    expect(suggest("tool")).toEqual([]);
    expect(suggest("other ")).toEqual([]);
  });

  it("completes options of the resolved subcommand plus persistent parent options", () => {
    expect(suggest("tool rm --").map((item) => item.command)).toEqual([
      "tool rm --force",
      "tool rm --output",
      "tool rm --verbose"
    ]);
    expect(suggest("tool rm -").map((item) => item.command)).toContain("tool rm -v");
    expect(suggest("tool rm --force -").map((item) => item.command)).not.toContain("tool rm --force -force");
    expect(suggest("tool rm --force --").map((item) => item.command)).toEqual([
      "tool rm --force --output",
      "tool rm --force --verbose"
    ]);
    expect(suggest("tool -").map((item) => item.command)).toEqual(["tool -v", "tool --help"]);
    expect(suggest("tool rm --output=")).toEqual([]);
  });

  it("offers static option and argument values without running generators or loading other specs", () => {
    expect(suggest("tool rm --output ")).toEqual([
      { command: "tool rm --output json" },
      { command: "tool rm --output yaml", description: "YAML" }
    ]);
    expect(suggest("tool rm --output=json ").map((item) => item.command)).toEqual([
      "tool rm --output=json alpha",
      "tool rm --output=json beta"
    ]);
    expect(suggest("tool rm --output json alpha b")).toEqual([{ command: "tool rm --output json alpha beta" }]);
    // Subcommands only before the first positional argument.
    expect(suggest("tool rm alpha re")).toEqual([]);
    expect(suggest("sudo tool rm a")).toEqual([{ command: "sudo tool rm alpha" }]);
    expect(script).not.toHaveBeenCalled();
    expect(generateSpec).not.toHaveBeenCalled();
  });

  it("only completes a plainly typed word", () => {
    expect(suggest("tool 'rm' --f")).toEqual([{ command: "tool 'rm' --force", description: "Do not ask" }]);
    expect(suggest("tool 're")).toEqual([]);
    expect(suggest("tool re\\")).toEqual([]);
  });

  it("ranks history and snippets before specs and honours the spec source setting", () => {
    const options = { spec: lookup, snippets: [{ name: "Restart", command: "tool restart now" }] };
    expect(getTerminalCommandSuggestions("linux", "tool re", ["tool remove beta"], options)).toEqual([
      { command: "tool remove beta", source: "history" },
      { command: "tool restart now", source: "snippet", label: "Restart" },
      { command: "tool remove", source: "spec", description: "Remove items" },
      { command: "tool restart", source: "spec", description: "Restart the service" }
    ]);
    expect(getTerminalCommandSuggestions("linux", "tool re", ["tool remove"], options)).toContainEqual({
      command: "tool remove",
      source: "history"
    });
    expect(
      getTerminalCommandSuggestions("linux", "tool re", ["tool remove"], options).filter(
        (item) => item.command === "tool remove"
      )
    ).toHaveLength(1);
    expect(getTerminalCommandSuggestions("linux", "tool re", [], { ...options, sources: { spec: false } })).toEqual([
      { command: "tool restart now", source: "snippet", label: "Restart" }
    ]);
    expect(getTerminalCommandSuggestions("windows", "tool re", [], { spec: lookup })).toEqual([]);
  });

  it("loads allowlisted specs lazily from @withfig/autocomplete", async () => {
    expect(terminalCommandSpecNames).toEqual(expect.arrayContaining(["git", "docker", "kubectl", "systemctl"]));
    expect(terminalCommandSpecNames).not.toContain("ls");
    const onLoad = vi.fn();
    expect(terminalCommandSpec("ls", onLoad)).toBeUndefined();
    expect(terminalCommandSpec("git", onLoad)).toBeUndefined();
    await vi.waitFor(() => expect(onLoad).toHaveBeenCalledTimes(1));
    const git = terminalCommandSpec("git", onLoad)!;
    expect(getTerminalCommandSpecSuggestions("git checkou", () => git)).toContainEqual({
      command: "git checkout",
      description: "Switch branches or restore working tree files"
    });
    expect(getTerminalCommandSpecSuggestions("git commit --am", () => git)[0]?.command).toBe("git commit --amend");
  });
});
