import path from "node:path";

// Share the I/O limit across panes, including batches from superseded navigations.
let available = 8;
const waiting: Array<() => void> = [];

async function readEntry<T>(file: string, read: (file: string) => Promise<T>) {
  if (available) available--;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await read(file);
  } catch {
    // The entry may have disappeared or be inaccessible since readdir.
    return null;
  } finally {
    const next = waiting.shift();
    if (next) next();
    else available++;
  }
}

export async function statBatch<T>(directory: string, names: unknown, read: (file: string) => Promise<T>) {
  if (!Array.isArray(names) || names.length > 200) throw new Error("Invalid directory batch");
  const paths = Array.from(names, (name) => {
    if (
      typeof name !== "string" ||
      !name ||
      name === "." ||
      name === ".." ||
      name.includes("\0") ||
      path.basename(name) !== name
    )
      throw new Error("Invalid directory entry");
    return path.join(directory, name);
  });
  return Promise.all(paths.map((file) => readEntry(file, read)));
}
