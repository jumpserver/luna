/**
 * Offline command structure from `@withfig/autocomplete` specs: subcommands, options and static argument values, each
 * with its description. Only static data is read. Fig generators, scripts, `loadSpec` and `generateSpec` are never
 * called, so computing a suggestion never runs anything on the asset, whose commands Koko audits.
 */

type FigName = string | string[];

interface FigItem {
  name?: FigName;
  description?: string;
  hidden?: boolean;
  deprecated?: unknown;
}

interface FigArg {
  suggestions?: Array<string | FigItem>;
  isOptional?: boolean;
  isVariadic?: boolean;
}

interface FigOption extends FigItem {
  args?: FigArg | FigArg[];
  isPersistent?: boolean;
  isRepeatable?: boolean | number;
}

export interface TerminalCommandSpec extends FigItem {
  subcommands?: TerminalCommandSpec[];
  options?: FigOption[];
  args?: FigArg | FigArg[];
}

export interface TerminalCommandSpecSuggestion {
  command: string;
  description?: string;
}

// Each spec is its own lazy chunk. The coreutils specs for ls, cp, df, du, find and top are left out: they list
// BSD/macOS flags that mean something else, or fail, on GNU/Linux assets.
const loaders = import.meta.glob<{ default?: unknown }>(
  "../../../../node_modules/@withfig/autocomplete/build/{apt,chmod,chown,curl,docker,docker-compose,git,grep,helm,kill,kubectl,lsof,mv,podman,ps,rm,rsync,scp,ssh,systemctl,tar,wget}.js"
);
const specLoaders = new Map(
  Object.entries(loaders).map(([path, load]) => [path.slice(path.lastIndexOf("/") + 1, -".js".length), load])
);
// ponytail: a failed chunk load stays failed until the page reloads; retry with backoff if that shows up in practice.
const loading = new Map<string, Promise<void>>();
const loaded = new Map<string, TerminalCommandSpec>();

export const terminalCommandSpecNames = [...specLoaders.keys()];

/** The spec for `name` once loaded; starts loading it and calls `onLoad` when it arrives. */
export function terminalCommandSpec(name: string, onLoad: () => void): TerminalCommandSpec | undefined {
  const spec = loaded.get(name);
  if (spec) return spec;
  const load = specLoaders.get(name);
  if (!load) return undefined;
  let pending = loading.get(name);
  if (!pending) {
    pending = load().then((module) => {
      if (module.default && typeof module.default === "object") loaded.set(name, module.default as TerminalCommandSpec);
    });
    loading.set(name, pending);
  }
  pending.then(
    () => loaded.has(name) && onLoad(),
    () => {}
  );
  return undefined;
}

function list<T>(value: T | T[] | undefined): T[] {
  if (Array.isArray(value)) return value;
  return value ? [value] : [];
}

function names(item: FigItem) {
  return list(item.name).filter((name): name is string => typeof name === "string" && name.length > 0);
}

/**
 * Words of the last command in `line` (after `|`, `;` or `&`), the last one being the word under the cursor. Undefined
 * inside an open quote.
 */
export function terminalCommandWords(line: string) {
  let words: string[] = [];
  let word = "";
  let inWord = false;
  let quote = "";
  for (let index = 0; index < line.length; index++) {
    const char = line[index]!;
    if (quote) {
      if (char === quote) quote = "";
      else word += quote === '"' && char === "\\" ? (line[++index] ?? "") : char;
    } else if (char === "'" || char === '"') {
      quote = char;
      inWord = true;
    } else if (char === "\\") {
      word += line[++index] ?? "";
      inWord = true;
    } else if (/\s/.test(char)) {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
    } else if (char === "|" || char === ";" || char === "&") {
      words = [];
      word = "";
      inWord = false;
    } else {
      word += char;
      inWord = true;
    }
  }
  if (quote) return undefined;
  words.push(word);
  // ponytail: only plain `sudo` and leading VAR=value prefixes are skipped; `sudo -u user cmd` gets no spec.
  while (words.length > 1 && (words[0] === "sudo" || /^[A-Z_]\w*=/i.test(words[0]!))) words.shift();
  return words;
}

/**
 * Subcommands, options and static argument values that complete the word under the cursor. `lookup` returns the spec
 * of a command name, or nothing when it has none (yet).
 */
export function getTerminalCommandSpecSuggestions(
  line: string,
  lookup: (name: string) => TerminalCommandSpec | undefined
): TerminalCommandSpecSuggestion[] {
  const words = terminalCommandWords(line);
  const current = line.split(/\s/).at(-1) ?? "";
  // The word under the cursor must be typed plainly (no quotes or escapes) so its completion continues the line.
  if (!words || words.length < 2 || words.at(-1) !== current) return [];
  const spec = lookup(words[0]!);
  if (!spec) return [];
  let node = spec;

  const persistent: FigOption[] = [];
  const used = new Set<FigOption>();
  let pendingArgs: FigArg[] = [];
  let argIndex = 0;
  for (const word of words.slice(1, -1)) {
    if (pendingArgs.length) {
      pendingArgs.shift();
      continue;
    }
    if (word.startsWith("-") && word !== "-") {
      const [name, value] = word.split(/=(.*)/s);
      const option = [...list(node.options), ...persistent].find((item) => names(item).includes(name!));
      if (option) {
        used.add(option);
        if (value === undefined) pendingArgs = list(option.args).filter((arg) => !arg.isOptional);
      }
      continue;
    }
    const subcommand = argIndex === 0 ? list(node.subcommands).find((item) => names(item).includes(word)) : undefined;
    if (subcommand) {
      persistent.push(...list(node.options).filter((option) => option.isPersistent));
      node = subcommand;
    } else {
      argIndex++;
    }
  }

  let candidates: FigItem[];
  if (pendingArgs.length) {
    candidates = argumentValues(pendingArgs[0]!);
  } else if (current.startsWith("-")) {
    candidates = current.includes("=")
      ? []
      : [...list(node.options), ...persistent].filter((option) => !used.has(option) || option.isRepeatable);
  } else {
    const args = list(node.args);
    const arg = args[argIndex] ?? (args.at(-1)?.isVariadic ? args.at(-1) : undefined);
    candidates = [...(argIndex === 0 ? list(node.subcommands) : []), ...(arg ? argumentValues(arg) : [])];
  }

  const base = line.slice(0, line.length - current.length);
  const seen = new Set<string>();
  const result: TerminalCommandSpecSuggestion[] = [];
  for (const item of candidates) {
    if (item.hidden || item.deprecated) continue;
    const name = names(item).find((value) => value.startsWith(current) && value !== current);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const description = typeof item.description === "string" ? item.description.trim() || undefined : undefined;
    result.push({ command: base + name, description });
  }
  return result;
}

function argumentValues(arg: FigArg): FigItem[] {
  return list(arg.suggestions).map((item) => (typeof item === "string" ? { name: item } : item));
}
