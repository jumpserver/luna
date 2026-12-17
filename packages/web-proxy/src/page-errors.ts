export interface WebProxyPageErrorSummary {
  kind: string;
  phase: "login" | "verification" | "browsing";
  lastSeen: number;
  count: number;
}

// Page messages and source URLs can contain credentials. Keep only standard
// error names and HTTP status codes from Chromium's resource-load message.
const errorClass =
  /^(?:Uncaught (?:\(in promise\) )?)?(Error|TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError|AggregateError)(?=:|$)/;
const resourceStatus = /^Failed to load resource: the server responded with a status of ([45]\d\d)\b/;

export function observeWebProxyPageErrors(
  contents: Electron.WebContents,
  getPhase: () => WebProxyPageErrorSummary["phase"],
  publish: (errors: WebProxyPageErrorSummary[]) => void
) {
  const pending = new Map<string, WebProxyPageErrorSummary>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  function flush() {
    if (!pending.size) return;
    const errors = [...pending.values()];
    pending.clear();
    publish(errors);
  }

  function publishInterval() {
    timer = undefined;
    if (pending.size) {
      timer = setTimeout(publishInterval, 1000);
      flush();
    }
  }

  function onConsoleMessage({ level, message }: Electron.WebContentsConsoleMessageEventParams) {
    if (level !== "error") return;
    const status = resourceStatus.exec(message)?.[1];
    const kind = status ? `HTTP ${status}` : (errorClass.exec(message)?.[1] ?? "Other");
    const phase = getPhase();
    const key = `${phase}:${kind}`;
    pending.set(key, { kind, phase, lastSeen: Date.now(), count: (pending.get(key)?.count ?? 0) + 1 });
    if (!timer) publishInterval();
  }

  function stop() {
    contents.off("console-message", onConsoleMessage);
    contents.off("destroyed", stop);
    clearTimeout(timer);
    timer = undefined;
    flush();
  }

  contents.on("console-message", onConsoleMessage);
  contents.once("destroyed", stop);
  return { flush, stop };
}
