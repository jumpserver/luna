import { app, dialog, WebContentsView, session as electronSession } from "electron";
import type { WebProxyPageErrorSummary } from "./page-errors";
import { autofillAlertMessage } from "./i18n";
import { WebProxyError, webProxyErrorMessage } from "./control";
import {
  basicAutofillError,
  buildAutofillProbeScript,
  buildAutofillScript,
  buildLoginSuccessProbeScript,
  createCredentialSession,
  closeWebProxySession,
  heartbeatWebProxySession,
  normalizedWebOrigin,
  releaseCredentials
} from "./credentials";
import { WebProxyInteraction, buildInteractionGuardScript, INTERACTION_WORLD } from "./interaction";
import { observeWebProxyPageErrors } from "./page-errors";
import { WebProxyScript, installWebProxyNavigationGuard, webProxyNavigationPolicy } from "./script";
import { WebProxyRecording } from "./recording";
import { createWebsiteTabs } from "./tabs";
const parseUrl = (value) => {
  try {
    return new URL(value);
  } catch {
    throw new WebProxyError("invalid URL");
  }
};

type PageErrorLogger = (label: string, errors: WebProxyPageErrorSummary[]) => void;

interface ManagerOptions {
  emit: (name: string, payload: any, hostLabel?: string) => void;
  labelForWindow: (window: any) => string;
  log?: Pick<Console, "info" | "warn" | "error"> & { checkpoint?: (message: string) => void };
  language?: () => string;
  requireRecording?: boolean;
  direct?: boolean;
  allowManualNavigation?: boolean;
  createSession?: () => Promise<any>;
  startRecording?: (options: any) => Promise<any>;
}
export function createWebProxyManager({
  emit: emitDesktopEvent,
  labelForWindow,
  log: electronLog = console,
  language = () => app.getLocale(),
  requireRecording = false,
  direct = false,
  allowManualNavigation = false,
  createSession,
  startRecording = WebProxyRecording.start
}: ManagerOptions) {
  const webProxyViews = new Map();
  const lockedHosts = new Set<number>();
  let pageErrorLogger: PageErrorLogger | undefined;

  function setPageErrorLogger(logger?: PageErrorLogger) {
    if (pageErrorLogger === logger) return;
    pageErrorLogger = logger;
    for (const managed of webProxyViews.values()) updatePageErrorObserver(managed);
  }

  function flushPageErrors() {
    for (const managed of webProxyViews.values()) managed.pageErrorObserver?.flush();
  }

  function parseWebProxyUrl(rawUrl, schemes, description) {
    const url = parseUrl(rawUrl);
    if (!schemes.includes(url.protocol) || !url.hostname || url.username || url.password) {
      throw new WebProxyError(`${description} must use ${schemes.join("/")} and must not contain credentials`);
    }
    return url;
  }

  function validateWebProxyLabel(label) {
    if (!/^web-proxy-[\w/:-]+$/.test(label)) throw new WebProxyError("invalid Web Proxy view label");
  }

  function validateColorScheme(colorScheme) {
    if (colorScheme !== undefined && colorScheme !== "light" && colorScheme !== "dark")
      throw new WebProxyError("invalid Web Proxy color scheme");
  }

  async function setWebProxyColorScheme(webContents, colorScheme) {
    validateColorScheme(colorScheme);
    const debuggerSession = webContents.debugger;
    if (colorScheme === undefined && !debuggerSession.isAttached()) return;
    // Scope the preference to this website; nativeTheme would also override the
    // shell's OS-theme detection and break its follow-system setting.
    // ponytail: If these views gain a DevTools UI, restore the media override
    // after DevTools detaches this dedicated debugger session.
    if (!debuggerSession.isAttached()) debuggerSession.attach("1.3");
    await debuggerSession.sendCommand("Emulation.setEmulatedMedia", {
      features: colorScheme ? [{ name: "prefers-color-scheme", value: colorScheme }] : []
    });
  }

  function webProxyView(event, label) {
    validateWebProxyLabel(label);
    const managed = webProxyViews.get(label);
    if (!managed || managed.hostWebContentsId !== event.sender.id) throw new WebProxyError("Web Proxy view not found");
    return managed;
  }

  function setWebProxyCertificatePolicy(managed, urls) {
    for (const value of urls) {
      const url = parseUrl(value);
      if (url.protocol === "https:") managed.certificateHosts.add(url.hostname.replace(/^\[|\]$/g, ""));
    }
    // ponytail: trust private CAs by explicitly configured host in this isolated
    // session; certificate pinning would require server-provided fingerprints.
    managed.webContents.session.setCertificateVerifyProc((request, callback) => {
      const hostname = request.hostname.replace(/^\[|\]$/g, "").toLowerCase();
      // ERR_CERT_AUTHORITY_INVALID only; retain Chromium's other certificate checks.
      callback(request.errorCode === -202 && managed.certificateHosts.has(hostname) ? 0 : -3);
    });
  }

  function updatePageErrorObserver(managed) {
    managed.pageErrorObserver?.stop();
    const logger = pageErrorLogger;
    managed.pageErrorObserver = undefined;
    if (!logger || managed.webContents.isDestroyed()) return;
    managed.pageErrorObserver = observeWebProxyPageErrors(
      managed.webContents,
      () => {
        if (managed.interactiveStarted) return "verification";
        return managed.autofillVisibilityBlocked ? "login" : "browsing";
      },
      (errors) => logger(managed.label, errors)
    );
  }

  function activeContents(managed) {
    const contents = managed.tabs ? managed.tabs.current.webContents : managed.webContents;
    if (contents && !contents.isDestroyed()) return contents;
  }

  function alertAutofill(managed, stage: string, kind: "preview" | "error" = "error") {
    // RemoteApp hosts can serve different users on consecutive launches.
    // Only an explicitly opted-in process may display its own live failures.
    if (!app.commandLine.hasSwitch("web-autofill-alerts")) return;
    if (webProxyViews.get(managed.label) !== managed || managed.host.isDestroyed()) return;
    if (managed.autofillAlerts?.has(kind)) return;
    // Mark it before opening the modal. Focus and teardown can re-enter these handlers.
    (managed.autofillAlerts ??= new Set()).add(kind);
    try {
      dialog.showMessageBoxSync(managed.host, {
        type: kind === "preview" ? "warning" : "error",
        message: autofillAlertMessage(language(), kind),
        // Only internal operation names are safe. Native errors can contain scripts or credentials.
        detail: stage
      });
    } catch {
      electronLog.warn(`web proxy autofill dialog failed ${managed.label}`);
    }
  }

  function traceAutofill(managed, stage: string) {
    managed.autofillStage = stage;
    electronLog.checkpoint?.(`web proxy autofill ${managed.label} ${stage}`);
  }

  function emitWebProxyState(managed, overrides = {}, navigationUrl?: string) {
    if (webProxyViews.get(managed.label) !== managed) return;
    const contents = activeContents(managed);
    const error = managed.autofillFailure || managed.connectionFailure;
    if (!contents && !error) return;
    const navigationError = managed.tabs?.error || "";
    const previous = managed.shownNavigation;
    const navigationChanged = previous?.contents !== contents || previous?.error !== navigationError;
    if (navigationChanged) managed.shownNavigation = { contents, error: navigationError };
    const url =
      contents && contents !== managed.webContents
        ? contents.getURL() || "about:blank"
        : (managed.initialPageReady && contents?.getURL()) || managed.targetUrl;
    const state = {
      label: managed.label,
      pages: managed.tabs?.snapshot(),
      activePageId: contents?.id,
      initialPageReady: managed.initialPageReady,
      loading: contents?.isLoading() || false,
      error,
      autofillPending: managed.autofillPending,
      autofillStartedAt: managed.autofillStartedAt,
      autofillPreviewFrozen: managed.autofillPreviewFrozen,
      interactivePending: Boolean(managed.interactiveStarted && managed.autofillPending),
      interactiveCanComplete: Boolean(managed.interactiveStarted && managed.autofillPending),
      ...(navigationChanged ? { navigationError } : {}),
      ...overrides,
      url: navigationUrl || url,
      title: contents?.getTitle() || ""
    };
    if (state.error) state.loading = false;
    emitDesktopEvent("web-proxy-state", state, managed.hostLabel);
  }

  async function startManagedRecording(managed, options) {
    const starting = startRecording(options);
    managed.recordingReady = starting;
    try {
      const recording = await starting;
      if (webProxyViews.get(managed.label) === managed) managed.recording = recording;
      return recording;
    } finally {
      if (managed.recordingReady === starting) managed.recordingReady = null;
    }
  }

  async function captureWebProxyPreview(managed) {
    if (
      !managed.autofillPending ||
      managed.autofillPreviewFrozen ||
      !managed.active ||
      managed.webContents.isDestroyed()
    )
      return;
    if (managed.autofillPreviewPending) return managed.autofillPreviewPending;
    // Capture the visible, input-shielded page before releasing any credentials.
    managed.autofillPreviewPending = (async () => {
      let stage = "capturePage";
      try {
        traceAutofill(managed, stage);
        let image = await managed.webContents.capturePage(undefined, { stayHidden: true });
        if (
          !managed.autofillPending ||
          managed.autofillPreviewFrozen ||
          webProxyViews.get(managed.label) !== managed ||
          managed.webContents.isDestroyed() ||
          image.isEmpty()
        )
          return;
        if (image.getSize().width > 1280) {
          stage = "resize";
          traceAutofill(managed, stage);
          image = image.resize({ width: 1280 });
        }
        stage = "toJPEG";
        traceAutofill(managed, stage);
        const jpeg = image.toJPEG(65);
        traceAutofill(managed, "preview encoded");
        emitWebProxyState(managed, { preview: `data:image/jpeg;base64,${jpeg.toString("base64")}` });
      } catch {
        traceAutofill(managed, "preview failed");
        // Navigation or closing the tab can legitimately invalidate an in-flight capture.
        if (managed.autofillPending && !managed.webContents.isDestroyed() && !managed.webContents.isLoading())
          alertAutofill(managed, stage, "preview");
      }
    })();
    try {
      await managed.autofillPreviewPending;
    } finally {
      managed.autofillPreviewPending = null;
    }
  }

  function clearWebProxyAutofillWait(managed) {
    clearAutofillTimeout(managed);
    clearTimeout(managed.autofillDeadline);
    managed.autofillDeadline = null;
  }

  function startWebProxyAutofillWait(managed) {
    managed.autofillDeadline = setTimeout(() => {
      finishWebProxyAutofill(managed, "error", "WebProxy.SecureLoginTimeout");
    }, 60_000);
    emitWebProxyAutofillState(managed, "ready", "WebProxy.EstablishingSecureLogin");
    emitWebProxyState(managed);
  }

  function syncWebProxyVisibility(managed) {
    const previewing = managed.autofillPending && !managed.autofillPreviewFrozen;
    const active = managed.active && !lockedHosts.has(managed.hostWebContentsId);
    const visible = active && managed.initialPageReady && (!managed.autofillVisibilityBlocked || previewing);
    const shield = managed.inputShield;
    try {
      if (previewing && (!shield?.webContents || shield.webContents.isDestroyed())) {
        alertAutofill(managed, "WebContentsView.inputShield");
        throw new WebProxyError("WebProxy.SecureLoginShieldFailed");
      }
      if (shield) traceAutofill(managed, visible ? "show view" : "hide view");
      if (managed.tabs) managed.tabs.setVisible(visible);
      else managed.view.setVisible(visible);
      if (shield) {
        traceAutofill(managed, visible && previewing ? "show shield" : "hide shield");
        shield.setVisible(visible && previewing);
        if (visible && previewing) {
          traceAutofill(managed, "focus shield");
          shield.webContents.focus();
        }
      }
      return true;
    } catch {
      if (shield || managed.autofillPending) alertAutofill(managed, managed.autofillStage || "setVisible");
      traceAutofill(managed, "visibility failed");
      electronLog.warn(`web proxy visibility failed ${managed.label}`);
      if (managed.autofillPending) finishWebProxyAutofill(managed, "error", "WebProxy.SecureLoginShieldFailed");
      return false;
    }
  }

  function setHostLocked(hostId: number, locked: boolean) {
    if (lockedHosts.has(hostId) === locked) return;
    if (locked) lockedHosts.add(hostId);
    else lockedHosts.delete(hostId);
    for (const managed of webProxyViews.values()) {
      if (managed.hostWebContentsId === hostId) syncWebProxyVisibility(managed);
    }
  }

  function removeWebProxyInputShield(managed) {
    const shield = managed.inputShield;
    if (!shield) return true;
    try {
      const contents = shield.webContents;
      if (!managed.host.isDestroyed()) {
        traceAutofill(managed, "removeChildView");
        managed.host.contentView.removeChildView(shield);
      }
      managed.inputShield = null;
      if (contents && !contents.isDestroyed()) {
        traceAutofill(managed, "close shield");
        contents.close();
      }
      traceAutofill(managed, "shield removed");
      return true;
    } catch {
      alertAutofill(managed, managed.autofillStage);
      traceAutofill(managed, "shield removal failed");
      electronLog.warn(`web proxy shield removal failed ${managed.label}`);
      return false;
    }
  }

  function freezeAutofillPreview(managed) {
    // The shield can disappear while capturePage is pending.
    const shield = managed.inputShield?.webContents;
    if (!shield || shield.isDestroyed() || managed.host.isDestroyed()) {
      alertAutofill(managed, "WebContentsView.inputShield");
      finishWebProxyAutofill(managed, "error", "WebProxy.SecureLoginShieldFailed");
      return false;
    }
    managed.autofillPreviewFrozen = true;
    if (!syncWebProxyVisibility(managed)) return false;
    if (!removeWebProxyInputShield(managed)) {
      finishWebProxyAutofill(managed, "error", "WebProxy.SecureLoginShieldFailed");
      return false;
    }
    return managed.autofillPending && !managed.webContents.isDestroyed();
  }

  function emitWebProxyAutofillState(managed, status, message) {
    traceAutofill(managed, `status=${status}`);
    emitDesktopEvent("web-proxy-autofill-state", { label: managed.label, status, message }, managed.hostLabel);
  }

  function recordingSummary(managed, state) {
    if (!state) return null;
    const status = ["recording", "paused", "finishing", "finished"].includes(state.status) ? state.status : "error";
    return {
      label: managed.label,
      status,
      frameCount: Number.isSafeInteger(state.frameCount) && state.frameCount >= 0 ? state.frameCount : 0
    };
  }

  function emitWebProxyRecordingState(managed, state) {
    emitDesktopEvent("web-proxy-recording-state", recordingSummary(managed, state), managed.hostLabel);
  }

  function setWebProxyRecordingPaused(managed, reason, paused, message) {
    managed.recording?.setPaused(reason, paused, message);
  }

  function clearAutofillTimeout(managed) {
    clearTimeout(managed.autofillTimeout);
    managed.autofillTimeout = null;
    clearInterval(managed.autofillProbeTimer);
    managed.autofillProbeTimer = null;
  }

  function finishWebProxyAutofill(managed, status, message) {
    if (!managed.autofillPending) return;
    managed.autofillScript?.cancel();
    managed.autofillScript = null;
    clearWebProxyAutofillWait(managed);
    void managed.interaction?.dispose();
    managed.interaction = null;
    managed.interactiveStarted = false;
    managed.autofillPending = false;
    managed.autofillProbeId += 1;
    managed.credentialSession?.dispose?.();
    managed.credentialSession = null;
    managed.autofillInProgress = false;
    managed.autofillFailure = status === "error" ? message : "";
    managed.autofillVisibilityBlocked = status === "error";
    setWebProxyRecordingPaused(
      managed,
      "autofill",
      status === "error" && managed.autofillPreviewFrozen,
      status === "error" ? "WebProxy.AutofillLoginFailed" : "WebProxy.AutofillCompletedResumeRecording"
    );
    if (status === "error" && !managed.webContents.isDestroyed()) {
      try {
        managed.webContents.stop();
      } catch {
        traceAutofill(managed, "stop failed");
        electronLog.warn(`web proxy stop failed ${managed.label}`);
      }
    }
    emitWebProxyAutofillState(managed, status, message);
    emitWebProxyState(managed);
    traceAutofill(managed, "restore visibility");
    if (syncWebProxyVisibility(managed) && removeWebProxyInputShield(managed)) traceAutofill(managed, "finished");
  }

  async function completeWebProxyVerification(managed) {
    if (managed.autofillScript) return managed.autofillScript.completeVerification();
    const interaction = managed.interaction;
    if (!managed.active || !managed.autofillPending || !managed.interactiveStarted || !interaction) return false;
    if (!(await interaction.submit()) || !managed.autofillPending || managed.interaction !== interaction) return false;
    emitWebProxyAutofillState(managed, "submitted", "WebProxy.LoginSubmittedAwaitingResult");
    if (managed.autofillSuccessSelector) {
      void checkWebProxyLoginSuccess(managed);
      return true;
    }
    if (!(await interaction.complete()) || !managed.autofillPending || managed.interaction !== interaction)
      return false;
    finishWebProxyAutofill(managed, "submitted", "WebProxy.VerificationCompletedLoginSubmitted");
    return true;
  }

  async function checkWebProxyLoginSuccess(managed) {
    if (
      !managed.autofillPending ||
      !managed.autofillInProgress ||
      managed.autofillScript ||
      (!managed.autofillSuccessSelector && !managed.interaction) ||
      managed.autofillSuccessProbePending ||
      managed.webContents.isDestroyed()
    ) {
      return;
    }
    managed.autofillSuccessProbePending = true;
    try {
      const interaction = managed.interaction;
      if (interaction && !managed.interactiveStarted) {
        const phase = await interaction.advanceLogin();
        if (!managed.autofillPending || managed.interaction !== interaction) return;
        if (phase === "submitted")
          emitWebProxyAutofillState(managed, "submitted", "WebProxy.LoginSubmittedAwaitingResult");
        if (phase === "complete" && !managed.autofillSuccessSelector && !managed.interactiveStarted) {
          if (!(await interaction.complete(true)) || !managed.autofillPending || managed.interaction !== interaction)
            return;
          finishWebProxyAutofill(managed, "submitted", "WebProxy.LoginSubmittedPageClosed");
          return;
        }
      }
      if (!managed.autofillSuccessSelector) return;
      const success = await managed.view.webContents.executeJavaScript(
        buildLoginSuccessProbeScript(managed.autofillSuccessSelector, true),
        true
      );
      if (success) {
        if (managed.interaction && !(await managed.interaction.complete())) return;
        // Await credential cleanup and guard teardown before exposing the session.
        finishWebProxyAutofill(managed, "success", "WebProxy.LoginSuccessDetected");
      }
    } catch {
      // A full-page login redirects while this probe is running. The timer retries
      // against the new document until the success marker appears or times out.
    } finally {
      managed.autofillSuccessProbePending = false;
    }
  }

  function failAutofillOperation(managed, error: unknown, fallback: string) {
    // Expected form and network errors already have an inline message.
    if (!(error instanceof WebProxyError) || ["X25519", "HKDF", "AES-GCM"].includes(managed.autofillStage))
      alertAutofill(managed, managed.autofillStage);
    finishWebProxyAutofill(managed, "error", webProxyErrorMessage(error, fallback));
  }

  async function tryWebProxyAutofill(managed) {
    const session = managed.credentialSession;
    if (!session || !managed.autofillPending || managed.autofillInProgress || managed.webContents.isDestroyed()) return;
    if (session.mode === "script") {
      managed.autofillInProgress = true;
      await captureWebProxyPreview(managed);
      if (!managed.autofillPending || managed.webContents.isDestroyed()) return;
      if (!freezeAutofillPreview(managed)) return;
      setWebProxyRecordingPaused(managed, "autofill", true, "WebProxy.RecordingPausedForScript");
      emitWebProxyState(managed);
      const runner = new WebProxyScript(managed.webContents, session, {
        trace: (stage) => traceAutofill(managed, stage),
        active: () => managed.active && managed.autofillPending,
        canNavigate: managed.canNavigate,
        state: (status, message) => emitWebProxyAutofillState(managed, status, message),
        frame: (frame) => emitDesktopEvent("web-proxy-interaction", { label: managed.label, frame }, managed.hostLabel),
        interaction: (interaction, ready) => {
          managed.interaction = interaction;
          managed.interactiveStarted = ready;
          if (managed.autofillPending && !managed.webContents.isDestroyed()) emitWebProxyState(managed);
        }
      });
      managed.autofillScript = runner;
      try {
        if (managed.recording?.capturePending) await managed.recording.capturePending.catch(() => undefined);
        if (!managed.autofillPending) return;
        clearWebProxyAutofillWait(managed);
        const status = await runner.run();
        finishWebProxyAutofill(
          managed,
          status,
          status === "success" ? "WebProxy.LoginSuccessDetected" : "WebProxy.LoginScriptCompleted"
        );
      } catch (error) {
        if (managed.autofillPending) failAutofillOperation(managed, error, "WebProxy.LoginScriptFailed");
      }
      return;
    }
    let currentOrigin;
    try {
      currentOrigin = normalizedWebOrigin(managed.view.webContents.getURL());
    } catch {
      return;
    }
    if (currentOrigin !== session.origin) return;

    const probeId = ++managed.autofillProbeId;
    const isCurrent = () =>
      managed.autofillPending && probeId === managed.autofillProbeId && !managed.webContents.isDestroyed();
    try {
      traceAutofill(managed, "probe login");
      const alreadyLoggedIn = await managed.view.webContents.executeJavaScript(
        buildLoginSuccessProbeScript(session.selectors.success, true),
        true
      );
      if (alreadyLoggedIn && isCurrent() && managed.credentialSession === session) {
        managed.autofillInProgress = true;
        finishWebProxyAutofill(managed, "success", "WebProxy.LoginSuccessDetected");
        return;
      }
    } catch {
      return;
    }
    if (!isCurrent()) return;

    emitWebProxyAutofillState(managed, "ready", "WebProxy.AwaitingLoginForm");
    let ready = false;
    try {
      traceAutofill(managed, "probe form");
      ready =
        (await managed.view.webContents.executeJavaScript(buildAutofillProbeScript(session.selectors), true)) === true;
    } catch {
      return;
    }
    if (!isCurrent() || managed.credentialSession !== session) return;
    if (!ready) {
      managed.autofillInProgress = true;
      finishWebProxyAutofill(managed, "error", "WebProxy.LoginElementsTimeout");
      return;
    }

    managed.autofillInProgress = true;
    await captureWebProxyPreview(managed);
    if (!isCurrent()) return;
    // ponytail: submission uses the last safe frame; showing live submission would
    // require a trusted native compositor that redacts credentials in every frame.
    if (!freezeAutofillPreview(managed)) return;
    emitWebProxyState(managed);
    setWebProxyRecordingPaused(managed, "autofill", true, "WebProxy.RecordingPausedForAutofill");
    emitWebProxyAutofillState(
      managed,
      "filling",
      session.selectors.interactive || !session.selectors.submit
        ? "WebProxy.FillingCredentials"
        : "WebProxy.FillingAndSubmitting"
    );
    if (managed.recording?.capturePending) await managed.recording.capturePending.catch(() => undefined);

    let credentials;
    try {
      if (!isCurrent()) return;
      if (session.selectors.interactive && session.selectors.submit) {
        // Retain the original credential nodes before the site's submit handler can
        // rename or replace them. User input is still blocked by the hidden view.
        traceAutofill(managed, "install input guard");
        await managed.webContents.executeJavaScriptInIsolatedWorld(INTERACTION_WORLD, [
          {
            code: buildInteractionGuardScript(session.selectors, session.origin, false)
          }
        ]);
        if (!isCurrent()) return;
      }
      credentials = await releaseCredentials(session, managed.webContents.getURL(), (stage) =>
        traceAutofill(managed, stage)
      );
      if (!isCurrent()) return;
      const script = buildAutofillScript(session.selectors, credentials);
      credentials.username = "";
      credentials.password = "";
      traceAutofill(managed, "execute autofill");
      const filled = await managed.webContents.executeJavaScript(script, true).catch((error) => {
        const failure = basicAutofillError(error);
        if (isCurrent() && failure.message === "WebProxy.AutofillLoginFailed")
          alertAutofill(managed, "execute autofill");
        throw failure;
      });
      if (!isCurrent()) return;
      traceAutofill(managed, "autofill returned");
      if (filled !== true) throw new WebProxyError("WebProxy.LoginElementsChanged");
      if (!session.selectors.submit) {
        finishWebProxyAutofill(managed, "filled", "WebProxy.CredentialsFilledManualSubmit");
        return;
      }
      if (!session.selectors.success && !session.selectors.interactive) {
        finishWebProxyAutofill(managed, "submitted", "WebProxy.CredentialsFilledLoginSubmitted");
        return;
      }
      managed.autofillSuccessSelector = session.selectors.success;
      emitWebProxyAutofillState(
        managed,
        "filling",
        session.selectors.interactive
          ? "WebProxy.CredentialsFilledCheckingPage"
          : "WebProxy.LoginSubmittedCheckingResult"
      );
      clearAutofillTimeout(managed);
      managed.autofillTimeout = setTimeout(() => {
        finishWebProxyAutofill(
          managed,
          "error",
          session.selectors.success ? "WebProxy.LoginSuccessIndicatorTimeout" : "WebProxy.LoginCompletionTimeout"
        );
      }, 20_000);
      if (session.selectors.interactive) {
        managed.interaction = new WebProxyInteraction(
          managed.view.webContents,
          session.selectors,
          session.origin,
          () => managed.active && managed.autofillPending,
          (frame) => emitDesktopEvent("web-proxy-interaction", { label: managed.label, frame }, managed.hostLabel),
          () => {
            if (!managed.autofillPending || managed.interactiveStarted) return;
            managed.interactiveStarted = true;
            clearTimeout(managed.autofillDeadline);
            clearTimeout(managed.autofillTimeout);
            managed.autofillStartedAt = Date.now();
            managed.autofillTimeout = setTimeout(() => {
              finishWebProxyAutofill(managed, "error", "WebProxy.ManualVerificationTimeout");
            }, 180_000);
            emitWebProxyAutofillState(managed, "interactive", "WebProxy.CompleteVerificationHint");
            emitWebProxyState(managed);
          }
        );
      }
      managed.autofillProbeTimer = setInterval(() => void checkWebProxyLoginSuccess(managed), 250);
      void checkWebProxyLoginSuccess(managed);
    } catch (error) {
      if (isCurrent()) failAutofillOperation(managed, error, "WebProxy.AutofillLoginFailed");
    } finally {
      if (credentials) {
        credentials.username = "";
        credentials.password = "";
      }
    }
  }

  async function captureWebProxyFrame(managed) {
    const contents = activeContents(managed);
    if (!contents || managed.webContents.isDestroyed()) throw new WebProxyError("WebProxy.ViewClosed");
    const image = await contents.capturePage(undefined, {
      stayHidden: true
    });
    if (image.isEmpty()) throw new WebProxyError("WebProxy.ScreenshotEmpty");
    const jpeg = image.toJPEG(70);
    const bitmap = image.resize({ width: 160, height: 90, quality: "good" }).toBitmap();
    const signature = Buffer.allocUnsafe(160 * 90);
    for (let pixel = 0; pixel < signature.length; pixel += 1) {
      const offset = pixel * 4;
      signature[pixel] = Math.round(bitmap[offset + 2] * 0.299 + bitmap[offset + 1] * 0.587 + bitmap[offset] * 0.114);
    }
    return { jpeg, signature };
  }

  async function createWebProxyView(event, win, args, assertCurrent?: () => void) {
    const hostContents = win.webContents;
    const checkHost = () => {
      if (hostContents.isDestroyed()) throw new WebProxyError("Web Proxy host is closed");
      assertCurrent?.();
    };
    checkHost();
    const label = String(args.label || "");
    validateWebProxyLabel(label);
    if (webProxyViews.has(label)) throw new WebProxyError("Web Proxy view label already exists");
    const target = parseWebProxyUrl(args.targetUrl, ["http:", "https:"], "Website URL");
    const canNavigate = webProxyNavigationPolicy(target, args.allowedUrls);
    const proxy = direct ? null : parseWebProxyUrl(args.proxyUrl, ["http:"], "Koko Web Proxy URL");
    if (args.safeMode !== undefined && typeof args.safeMode !== "boolean")
      throw new WebProxyError("invalid Web Proxy safe mode");
    const safeMode = args.safeMode === true;
    validateColorScheme(args.colorScheme);
    const proxySession = electronSession.fromPartition(`web-proxy:${label}`, { cache: false });
    if (proxy) {
      await proxySession.setProxy({
        mode: "fixed_servers",
        proxyRules: `http://${proxy.host}`,
        proxyBypassRules: "<-loopback>"
      });
    } else {
      await proxySession.setProxy({ mode: "direct" });
    }
    checkHost();

    const view = new WebContentsView({
      webPreferences: {
        session: proxySession,
        devTools: allowManualNavigation && !safeMode,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    });
    view.webContents.once("destroyed", () => proxySession.setCertificateVerifyProc(null));
    try {
      // Initialize Chromium's renderer before sending its media preference.
      if (args.colorScheme) await view.webContents.loadURL("about:blank");
      // Apply before the first navigation so CSS and startup scripts agree.
      await setWebProxyColorScheme(view.webContents, args.colorScheme);
      checkHost();
    } catch (error) {
      view.webContents?.close();
      throw error;
    }
    // A separate native surface catches mouse and keyboard input above the target.
    // Unlike a DOM overlay injected into the target, the website cannot remove it.
    const inputShield = new WebContentsView({
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, devTools: false }
    });
    inputShield.setBackgroundColor("#00000000");
    inputShield.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    inputShield.webContents.on("will-navigate", (event) => event.preventDefault());
    const managed = {
      label,
      view,
      inputShield,
      webContents: view.webContents,
      initialPageReady: false,
      host: win,
      hostLabel: labelForWindow(win),
      hostWebContentsId: event.sender.id,
      targetUrl: target.toString(),
      certificateHosts: new Set(),
      proxyUrl: proxy?.toString() || "",
      proxyAuth: null,
      proxySessionId: "",
      proxyHeartbeatTimer: null,
      proxyHeartbeatPending: false,
      safeMode,
      colorScheme: args.colorScheme,
      tabs: null,
      shownNavigation: null,
      canNavigate,
      credentialSession: null,
      autofillScript: null,
      autofillPending: true,
      autofillStage: "",
      autofillStartedAt: Date.now(),
      autofillDeadline: null,
      autofillPreviewPending: null,
      autofillPreviewFrozen: false,
      autofillInProgress: false,
      interaction: null,
      interactiveStarted: false,
      autofillProbeId: 0,
      autofillTimeout: null,
      autofillProbeTimer: null,
      autofillSuccessProbePending: false,
      autofillSuccessSelector: "",
      autofillFailure: "",
      connectionFailure: "",
      autofillVisibilityBlocked: true,
      active: false,
      recording: null,
      recordingReady: null,
      recordingStopping: null,
      webSessionPromise: null,
      webSessionError: null,
      pageErrorObserver: undefined as ReturnType<typeof observeWebProxyPageErrors> | undefined
    };
    webProxyViews.set(label, managed);
    const isCurrentView = () => webProxyViews.get(label) === managed && !managed.webContents.isDestroyed();
    updatePageErrorObserver(managed);
    const proxyLogin = (authEvent, details, authInfo, callback) => {
      if (!authInfo.isProxy) return;
      authEvent.preventDefault();
      const auth = managed.proxyAuth;
      if (
        auth &&
        proxy &&
        details.firstAuthAttempt !== false &&
        authInfo.host.replace(/^\[|\]$/g, "").toLowerCase() === proxy.hostname.replace(/^\[|\]$/g, "").toLowerCase() &&
        authInfo.port === Number(proxy.port || 80) &&
        authInfo.scheme === "basic"
      ) {
        callback(auth.username, auth.password);
      } else {
        callback();
      }
    };
    view.webContents.on("login", proxyLogin);
    electronLog.info(`web proxy open ${label}`);
    try {
      traceAutofill(managed, "initialize views");
      view.setVisible(false);
      inputShield.setVisible(false);
      traceAutofill(managed, "attach views");
      win.contentView.addChildView(view);
      win.contentView.addChildView(inputShield);
      view.setBounds({
        x: Math.max(0, Math.round(Number(args.x) || 0)),
        y: Math.max(0, Math.round(Number(args.y) || 0)),
        width: Math.max(1, Math.round(Number(args.width) || 1)),
        height: Math.max(1, Math.round(Number(args.height) || 1))
      });
      inputShield.setBounds(view.getBounds());
    } catch {
      alertAutofill(managed, managed.autofillStage);
      webProxyViews.delete(label);
      managed.pageErrorObserver?.stop();
      for (const child of [inputShield, view]) {
        try {
          if (!win.isDestroyed()) win.contentView.removeChildView(child);
        } catch {
          // The view may not have been attached yet.
        }
        try {
          child.webContents?.close();
        } catch {
          electronLog.warn(`web proxy view cleanup failed ${label}`);
        }
      }
      throw new WebProxyError("WebProxy.SecureLoginShieldFailed");
    }
    // Native asset views share the host's application shortcuts, including client locking.
    for (const contents of [view.webContents, inputShield.webContents]) {
      contents.on("before-input-event", (event, input) => win.webContents.emit("before-input-event", event, input));
    }
    // Keep the shield transparent; progress and actions live in the Nuxt toolbar.
    traceAutofill(managed, "load shield");
    void inputShield.webContents.loadURL("data:text/html,<html style='background:transparent'></html>").catch(() => {
      if (isCurrentView() && managed.inputShield === inputShield && managed.autofillPending) {
        alertAutofill(managed, "load shield");
        finishWebProxyAutofill(managed, "error", "WebProxy.SecureLoginShieldFailed");
      }
    });
    view.webContents.on("before-input-event", (event, input) => {
      if (input.type === "keyDown" && !input.isAutoRepeat) {
        const isEsc = input.key === "Escape" || input.code === "Escape";
        const isFullscreenShortcut =
          (input.code === "KeyF" || input.key.toLowerCase() === "f") &&
          input.shift &&
          (input.control || input.meta) &&
          !input.alt;
        // Let the app menu handle Ctrl+Shift+F; do not swallow it during autofill.
        if (isFullscreenShortcut) return;
        if (isEsc && win.isFullScreen?.()) {
          event.preventDefault();
          emitDesktopEvent("desktop-menu-command", "toggle-fullscreen-mode", managed.hostLabel);
          return;
        }
      }
      if (managed.autofillVisibilityBlocked && !managed.interaction) event.preventDefault();
    });
    view.webContents.on("focus", () => {
      if (!managed.autofillVisibilityBlocked || !managed.active) return;
      try {
        const target = managed.inputShield?.webContents || managed.host.webContents;
        if (!target.isDestroyed()) target.focus();
      } catch {
        if (managed.autofillPending) alertAutofill(managed, "WebContents.focus");
        traceAutofill(managed, "focus failed");
        electronLog.warn(`web proxy focus failed ${label}`);
        if (managed.autofillPending) finishWebProxyAutofill(managed, "error", "WebProxy.SecureLoginShieldFailed");
      }
    });
    const rootIsActive = () => activeContents(managed) === managed.webContents;
    const blockedNavigation = (contents, message) => {
      if (managed.autofillPending) finishWebProxyAutofill(managed, "error", message);
      else {
        managed.tabs.setError(contents, message);
        if (activeContents(managed) === contents) emitWebProxyState(managed, { navigationError: message });
      }
    };
    managed.tabs = createWebsiteTabs({
      root: view,
      host: win,
      canOpen: () =>
        isCurrentView() &&
        !managed.autofillPending &&
        !managed.autofillVisibilityBlocked &&
        !lockedHosts.has(managed.hostWebContentsId) &&
        managed.active &&
        (!requireRecording || Boolean(managed.recording)),
      canNavigate,
      blocked: blockedNavigation,
      prepare: (contents) => {
        contents.on("login", proxyLogin);
        setImmediate(() => {
          if (!contents.isDestroyed()) void setWebProxyColorScheme(contents, managed.colorScheme).catch(() => {});
        });
      },
      changed: () => emitWebProxyState(managed),
      switchSource: async (contents) => {
        const recording = managed.recording || (await managed.recordingReady);
        if (requireRecording && (!recording || managed.recordingStopping))
          throw new WebProxyError("WebProxy.RecordingInterrupted");
        if (managed.recordingStopping) return;
        try {
          await recording?.setSource?.(contents);
        } catch (error) {
          // Stopping can overtake a source change queued on the recorder.
          if (requireRecording || (!managed.recordingStopping && managed.recording === recording)) throw error;
        }
      },
      failed: () => {
        if (managed.webContents.isDestroyed()) return;
        managed.connectionFailure = "WebProxy.RecordingInterrupted";
        managed.autofillVisibilityBlocked = true;
        syncWebProxyVisibility(managed);
        emitWebProxyState(managed);
      }
    });
    installWebProxyNavigationGuard(
      managed.webContents,
      (message) => blockedNavigation(managed.webContents, message),
      canNavigate
    );
    view.webContents.on("before-mouse-event", (inputEvent, mouse) => {
      if (managed.safeMode && (mouse.button === "right" || mouse.type === "contextMenu")) {
        inputEvent.preventDefault();
      }
    });
    view.webContents.on("context-menu", (contextEvent) => {
      if (managed.safeMode) contextEvent.preventDefault();
    });
    view.webContents.on("before-input-event", (inputEvent, input) => {
      if (!managed.safeMode) return;
      const key = input.key.toLowerCase();
      if (
        key === "contextmenu" ||
        (input.shift && key === "f10") ||
        ((input.control || input.meta) && ["l", "o", "t", "n"].includes(key))
      ) {
        inputEvent.preventDefault();
      }
    });
    // Chromium also fires dom-ready and did-finish-load for its network error page.
    // Only a committed HTTP(S) main document can replace the initial loading screen.
    let documentCommitted = false;
    view.webContents.on("did-start-navigation", (navigation) => {
      if (!navigation.isMainFrame) return;
      if (!navigation.isSameDocument) {
        documentCommitted = false;
        if (/^https?:\/\//i.test(navigation.url)) {
          managed.tabs.setError(managed.webContents, "");
          if (rootIsActive()) emitWebProxyState(managed, { loading: true, navigationError: "" });
        }
      }
      managed.interaction?.invalidate();
    });
    view.webContents.on("did-navigate", (_event, url) => {
      documentCommitted = /^https?:\/\//i.test(url);
    });
    view.webContents.on("did-start-loading", () => {
      if (rootIsActive()) emitWebProxyState(managed, { loading: true });
    });
    view.webContents.on("did-stop-loading", () => {
      if (rootIsActive()) emitWebProxyState(managed, { loading: false });
    });
    view.webContents.on("dom-ready", () => {
      if (!documentCommitted) return;
      if (!managed.initialPageReady) {
        managed.initialPageReady = true;
        syncWebProxyVisibility(managed);
        emitWebProxyState(managed);
      }
      if (managed.credentialSession) void tryWebProxyAutofill(managed);
    });
    view.webContents.on("did-finish-load", () => {
      if (!documentCommitted) return;
      if (managed.autofillInProgress) void checkWebProxyLoginSuccess(managed);
      else void tryWebProxyAutofill(managed);
    });
    view.webContents.on("page-title-updated", () => {
      if (rootIsActive()) emitWebProxyState(managed, { loading: false });
    });
    function failConnection(message: string, navigationUrl?: string) {
      if (managed.autofillPending) finishWebProxyAutofill(managed, "error", message);
      else {
        managed.connectionFailure = message;
        emitWebProxyState(managed, {}, navigationUrl);
      }
    }
    managed.webContents.once("destroyed", () => {
      if (webProxyViews.get(label) !== managed) return;
      managed.autofillVisibilityBlocked = true;
      failConnection("WebProxy.ViewClosed");
      syncWebProxyVisibility(managed);
    });
    let reportedLoadFailure = false;
    function reportLoadFailure(description: string, validatedUrl: string) {
      reportedLoadFailure = true;
      const failure = /^ERR_[A-Z0-9_]{1,64}$/.test(description) ? description : "";
      electronLog.warn(`web proxy load failed ${label}: ${failure || "unknown error"}`);
      if (managed.autofillPending) {
        finishWebProxyAutofill(
          managed,
          "error",
          failure ? `WebProxy.LoginPageLoadFailed: ${failure}` : "WebProxy.LoginPageLoadFailed"
        );
      } else if (allowManualNavigation) {
        const message = failure ? `WebProxy.PageLoadFailed: ${failure}` : "WebProxy.PageLoadFailed";
        managed.tabs.setError(managed.webContents, message);
        if (rootIsActive())
          emitWebProxyState(managed, { loading: false, error: "", navigationError: message }, validatedUrl);
      } else {
        failConnection(failure || "WebProxy.PageLoadFailed", validatedUrl);
      }
    }
    view.webContents.on("did-fail-load", (_loadEvent, code, description, validatedUrl, isMainFrame) => {
      if (isMainFrame && code !== -3) reportLoadFailure(description, validatedUrl);
    });
    view.webContents.on("render-process-gone", (_event, details) => {
      const stage = `renderer exited reason=${details.reason} exitCode=${details.exitCode}`;
      traceAutofill(managed, stage);
      if (managed.autofillPending) alertAutofill(managed, stage);
      electronLog.warn(`web proxy renderer exited ${label} reason=${details.reason} exitCode=${details.exitCode}`);
      const failure = `WebProxy.PageProcessExited: ${details.reason} (exitCode: ${details.exitCode})`;
      failConnection(failure);
    });
    startWebProxyAutofillWait(managed);
    traceAutofill(managed, "create session");
    managed.webSessionPromise = (
      createSession
        ? createSession()
        : createCredentialSession(
            proxy,
            target,
            String(args.tokenId || ""),
            String(args.tokenValue || ""),
            String(args.successSelector || ""),
            String(args.interactiveSelector || ""),
            String(args.ticket || "")
          )
    )
      .then(async (session) => {
        if (proxy && !session?.proxyAuth) throw new WebProxyError("WebProxy.ProxyCredentialsMissing");
        if (!managed.autofillPending || !isCurrentView()) {
          if (proxy && session?.proxyAuth) await closeWebProxySession(proxy, session.sessionId, session.proxyAuth);
          return;
        }
        setWebProxyCertificatePolicy(managed, [
          target.toString(),
          ...(args.allowedUrls || []),
          ...(session?.steps || []).map((step) => step.origin)
        ]);
        managed.proxyAuth = session?.proxyAuth || null;
        managed.proxySessionId = session?.sessionId || "";
        if (proxy) {
          managed.proxyHeartbeatTimer = setInterval(async () => {
            if (managed.proxyHeartbeatPending || !managed.proxyAuth) return;
            managed.proxyHeartbeatPending = true;
            try {
              await heartbeatWebProxySession(proxy, managed.proxySessionId, managed.proxyAuth);
            } catch (error) {
              if (!isCurrentView()) return;
              clearInterval(managed.proxyHeartbeatTimer);
              const message = webProxyErrorMessage(error, "WebProxy.SessionHeartbeatFailed");
              view.webContents.stop();
              failConnection(message);
              void releaseWebProxyAuthentication(managed);
            } finally {
              managed.proxyHeartbeatPending = false;
            }
          }, 60_000);
          managed.proxyHeartbeatTimer.unref();
        }
        managed.credentialSession = session?.autofillAvailable ? session : null;
        if (managed.credentialSession) {
          emitWebProxyAutofillState(managed, "ready", "WebProxy.LoadingLoginPage");
        } else {
          finishWebProxyAutofill(managed, "unavailable", "WebProxy.AssetAutofillDisabled");
        }
        if (requireRecording) {
          const recording = await startManagedRecording(managed, {
            label,
            sessionId: session.sessionId,
            targetUrl: target.toString(),
            proxyUrl: proxy?.toString() || "",
            proxyAuth: managed.proxyAuth,
            width: view.getBounds().width,
            height: view.getBounds().height,
            webContents: view.webContents,
            getPauseReasons: () => [
              ...(!managed.active ? ["inactive"] : []),
              ...(managed.autofillVisibilityBlocked ? ["autofill"] : [])
            ],
            capture: () => captureWebProxyFrame(managed),
            emit: (state) => emitWebProxyRecordingState(managed, state)
          });
          recording.setPaused("inactive", !managed.active, "WebProxy.AwaitingWindow");
          recording.setPaused("autofill", managed.autofillVisibilityBlocked, "WebProxy.RecordingPausedForAutofill");
          if (managed.autofillFailure || managed.connectionFailure || !isCurrentView()) {
            recording.setPaused("closed", true, "WebProxy.SessionEnded");
            try {
              await recording.finish();
            } finally {
              recording.dispose();
              if (managed.recording === recording) managed.recording = null;
            }
            return session;
          }
        }
        // Prepare the login session before loading; the first response may
        // immediately redirect to the SSO page used by the script.
        traceAutofill(managed, "load page");
        void view.webContents.loadURL(target.toString()).catch((error) => {
          if (!isCurrentView() || reportedLoadFailure) return;
          // Electron includes the complete destination URL in the rejection message.
          const code = String(error?.code || "").match(/^ERR_[A-Z0-9_]{1,64}$/)?.[0] || "";
          if (
            error?.errno === -3 ||
            error?.code === -3 ||
            code === "ERR_ABORTED" ||
            /^(?:net::)?ERR_ABORTED\b/.test(error?.message)
          )
            return;
          reportLoadFailure(code, target.toString());
        });
        return session;
      })
      .catch((error) => {
        const message = webProxyErrorMessage(error, "WebProxy.ConnectionFailed");
        managed.webSessionError = new WebProxyError(message);
        electronLog.warn(`web proxy autofill failed ${label}`, message);
        if (isCurrentView()) {
          if (requireRecording) managed.autofillPending = true;
          finishWebProxyAutofill(managed, "error", message);
        }
        return null;
      });
    return { label, url: target.toString(), title: "", loading: true, error: "" };
  }

  async function closeWebProxyView(event, label) {
    const managed = webProxyView(event, label);
    electronLog.info(`web proxy close ${label}`);
    webProxyViews.delete(label);
    managed.pageErrorObserver?.stop();
    clearInterval(managed.proxyHeartbeatTimer);
    managed.autofillPending = false;
    managed.autofillProbeId += 1;
    managed.autofillScript?.cancel();
    await managed.interaction?.dispose();
    clearWebProxyAutofillWait(managed);
    try {
      managed.tabs?.setVisible(false);
      managed.view.setVisible(false);
    } catch {
      electronLog.warn(`web proxy hide on close failed ${label}`);
    }
    removeWebProxyInputShield(managed);
    managed.credentialSession?.dispose?.();
    managed.credentialSession = null;
    managed.host.contentView.removeChildView(managed.view);
    // The desktop tracks native recorders through app exit. Let the next tab
    // activate while uploads finish, keeping the capture source alive until stop.
    const finishing = (async () => {
      try {
        await (managed.recordingStopping || managed.recording?.finish());
      } catch (error) {
        electronLog.warn(
          `failed to finish Web recording for ${label}`,
          webProxyErrorMessage(error, "WebProxy.KokoRecordingFinishFailed")
        );
      }
      managed.recording?.dispose();
      managed.tabs?.dispose();
      if (!managed.webContents.isDestroyed()) managed.webContents.close();
      await releaseWebProxyAuthentication(managed);
    })();
    if (!managed.recording) await finishing;
  }

  async function releaseWebProxyAuthentication(managed) {
    clearInterval(managed.proxyHeartbeatTimer);
    const auth = managed.proxyAuth;
    managed.proxyAuth = null;
    if (!auth) return;
    try {
      await closeWebProxySession(managed.proxyUrl, managed.proxySessionId, auth);
    } catch (error) {
      electronLog.warn(
        `failed to close Web proxy session ${managed.label}`,
        webProxyErrorMessage(error, "WebProxy.SessionEnded")
      );
    }
  }

  async function invoke(command, event, win, args, assertCurrent?: () => void) {
    try {
      return await invokeCommand(command, event, win, args, assertCurrent);
    } catch (error) {
      // Electron reports rejected IPC handlers to the console before the shell sees them.
      throw new WebProxyError(webProxyErrorMessage(error, "WebProxy.ConnectionFailed"));
    }
  }

  async function invokeCommand(command, event, win, args, assertCurrent?: () => void) {
    if (command === "create_web_proxy_view") return createWebProxyView(event, win, args, assertCurrent);
    if (command === "set_web_proxy_view_color_scheme") {
      const managed = webProxyView(event, args.label);
      validateColorScheme(args.colorScheme);
      managed.colorScheme = args.colorScheme;
      const updates = [];
      managed.tabs.forEach((contents) =>
        updates.push(
          setWebProxyColorScheme(contents, args.colorScheme).catch((error) => {
            if (!contents.isDestroyed()) throw error;
          })
        )
      );
      return Promise.all(updates);
    }
    if (command === "select_web_proxy_page" || command === "close_web_proxy_page") {
      const managed = webProxyView(event, args.label);
      if (managed.autofillVisibilityBlocked || lockedHosts.has(managed.hostWebContentsId))
        throw new WebProxyError("WebProxy.NavigationBlockedDuringLogin");
      return command === "select_web_proxy_page" ? managed.tabs.select(args.pageId) : managed.tabs.close(args.pageId);
    }
    if (command === "set_web_proxy_view_active") {
      const managed = webProxyView(event, args.label);
      const active = Boolean(args.active);
      managed.active = active;
      if (!active) managed.interaction?.invalidate();
      syncWebProxyVisibility(managed);
      setWebProxyRecordingPaused(
        managed,
        "inactive",
        !active,
        active ? "WebProxy.TabActivatedResumeRecording" : "WebProxy.TabBackgroundPauseRecording"
      );
      return null;
    }
    if (command === "set_web_proxy_view_bounds") {
      const managed = webProxyView(event, args.label);
      const bounds = {
        x: Math.max(0, Math.round(Number(args.x) || 0)),
        y: Math.max(0, Math.round(Number(args.y) || 0)),
        width: Math.max(1, Math.round(Number(args.width) || 1)),
        height: Math.max(1, Math.round(Number(args.height) || 1))
      };
      managed.interaction?.invalidate();
      // Grow the shield before the target, so resizing cannot expose an input edge.
      managed.inputShield?.setBounds(bounds);
      managed.tabs.setBounds(bounds);
      return null;
    }
    if (command === "navigate_web_proxy_view") {
      const managed = webProxyView(event, args.label);
      if (!allowManualNavigation) throw new WebProxyError("WebProxy.ManualNavigationUnsupported");
      if (managed.autofillVisibilityBlocked) throw new WebProxyError("WebProxy.NavigationBlockedDuringLogin");
      const target = parseWebProxyUrl(args.targetUrl, ["http:", "https:"], "Website URL");
      if (!managed.canNavigate(target)) throw new WebProxyError("WebProxy.AddressNotAllowed");
      const contents = activeContents(managed);
      if (!contents || managed.webContents.isDestroyed()) throw new WebProxyError("WebProxy.ViewClosed");
      const url = target.toString();
      setWebProxyCertificatePolicy(managed, [url]);
      if (contents === managed.webContents) managed.targetUrl = url;
      managed.autofillFailure = "";
      managed.connectionFailure = "";
      managed.tabs.setError(contents, "");
      emitWebProxyState(managed, { loading: true, error: "", navigationError: "" }, url);
      return contents.loadURL(url);
    }
    if (command === "reload_web_proxy_view") {
      const managed = webProxyView(event, args.label);
      if (managed.autofillVisibilityBlocked) throw new WebProxyError("WebProxy.ReloadBlockedDuringLogin");
      const contents = activeContents(managed);
      if (!contents) throw new WebProxyError("WebProxy.ViewClosed");
      return contents.reload();
    }
    if (command === "history_web_proxy_view") {
      const managed = webProxyView(event, args.label);
      if (managed.autofillVisibilityBlocked) throw new WebProxyError("WebProxy.NavigationBlockedDuringLogin");
      const contents = activeContents(managed);
      if (!contents) throw new WebProxyError("WebProxy.ViewClosed");
      const history = contents.navigationHistory;
      if (args.direction === "back" && history.canGoBack()) history.goBack();
      else if (args.direction === "forward" && history.canGoForward()) history.goForward();
      else if (!["back", "forward"].includes(args.direction)) throw new WebProxyError("invalid history direction");
      return null;
    }
    if (command === "complete_web_proxy_verification") {
      return completeWebProxyVerification(webProxyView(event, args.label));
    }
    if (command === "web_proxy_interaction_input") {
      const managed = webProxyView(event, args.label);
      if (!managed.active || !managed.autofillPending || !managed.interaction) return false;
      return managed.interaction.input(args.input);
    }
    if (command === "start_web_proxy_recording") {
      if (direct) throw new WebProxyError("WebProxy.AppletRecordingDisabled");
      const managed = webProxyView(event, args.label);
      if (managed.recording) {
        if (requireRecording)
          return recordingSummary(managed, managed.recording.state("recording", "WebProxy.WebRecordingReady"));
        throw new WebProxyError("WebProxy.TabAlreadyRecording");
      }
      const target = parseWebProxyUrl(args.targetUrl, ["http:", "https:"], "Website URL");
      const proxy = parseWebProxyUrl(args.proxyUrl, ["http:"], "Koko Web Proxy URL");
      if (target.toString() !== managed.targetUrl || proxy.toString() !== managed.proxyUrl) {
        throw new WebProxyError("WebProxy.RecordingSessionMismatch");
      }
      try {
        const webSession = await managed.webSessionPromise;
        if (!webSession?.sessionId) {
          throw managed.webSessionError || new WebProxyError("WebProxy.KokoSessionNotReady");
        }
        if (webProxyViews.get(managed.label) !== managed) return;
        if (requireRecording && managed.recording) {
          return recordingSummary(
            managed,
            managed.recording.state(
              managed.recording.pauseReasons.size ? "paused" : "recording",
              "WebProxy.WebRecordingReady"
            )
          );
        }
        if (managed.recording || managed.recordingReady) throw new WebProxyError("WebProxy.TabAlreadyRecording");
        const contents = activeContents(managed);
        if (!contents) throw new WebProxyError("WebProxy.ViewClosed");
        const recording = await startManagedRecording(managed, {
          label: managed.label,
          sessionId: webSession.sessionId,
          targetUrl: target.toString(),
          proxyUrl: proxy?.toString() || "",
          proxyAuth: managed.proxyAuth,
          width: Math.round(Number(args.width)),
          height: Math.round(Number(args.height)),
          webContents: contents,
          getPauseReasons: () => [
            ...(!managed.active ? ["inactive"] : []),
            ...(managed.autofillVisibilityBlocked ? ["autofill"] : [])
          ],
          capture: () => captureWebProxyFrame(managed),
          emit: (state) => emitWebProxyRecordingState(managed, state)
        });
        if (webProxyViews.get(managed.label) !== managed) {
          recording.setPaused("closed", true, "WebProxy.TabClosed");
          try {
            await recording.finish();
          } finally {
            recording.dispose();
          }
          return;
        }
        // Login may have completed while the native video encoder was starting.
        recording.setPaused("inactive", !managed.active, "WebProxy.TabBackgroundPauseRecording");
        recording.setPaused("autofill", managed.autofillVisibilityBlocked, "WebProxy.RecordingPausedForAutofill");
        electronLog.info(`web proxy recording start ${managed.label}`);
        return recordingSummary(
          managed,
          recording.state(recording.pauseReasons.size ? "paused" : "recording", "WebProxy.WebRecordingStarted")
        );
      } catch (error) {
        const message = webProxyErrorMessage(error, "WebProxy.KokoRecordingStartFailed");
        electronLog.error(`web proxy recording start failed ${managed.label}`, message);
        emitWebProxyRecordingState(managed, {
          label: managed.label,
          status: "error",
          frameCount: 0
        });
        throw new WebProxyError(message);
      }
    }
    if (command === "stop_web_proxy_recording") {
      const managed = webProxyView(event, args.label);
      if (managed.recordingReady) await managed.recordingReady.catch(() => undefined);
      if (managed.recordingStopping) return managed.recordingStopping;
      const recording = managed.recording;
      if (!recording) return null;
      managed.recordingStopping = Promise.resolve().then(async () => {
        try {
          electronLog.info(`web proxy recording stop ${managed.label}`);
          return recordingSummary(managed, await recording.finish());
        } catch (error) {
          const message = webProxyErrorMessage(error, "WebProxy.KokoRecordingFinishFailed");
          electronLog.error(`web proxy recording stop failed ${managed.label}`, message);
          emitWebProxyRecordingState(managed, {
            label: managed.label,
            status: "error",
            frameCount: recording.frameCount
          });
          throw new WebProxyError(message);
        } finally {
          recording.dispose();
          managed.recording = null;
          managed.recordingStopping = null;
        }
      });
      return managed.recordingStopping;
    }
    if (command === "close_web_proxy_view") return closeWebProxyView(event, args.label);

    throw new WebProxyError("Unsupported Web Proxy command");
  }
  function disposeHost(windowWebContentsId) {
    lockedHosts.delete(windowWebContentsId);
    for (const [viewLabel, managed] of webProxyViews) {
      if (managed.hostWebContentsId !== windowWebContentsId) continue;
      webProxyViews.delete(viewLabel);
      managed.pageErrorObserver?.stop();
      clearInterval(managed.proxyHeartbeatTimer);
      managed.credentialSession?.dispose?.();
      managed.autofillScript?.cancel();
      void managed.interaction?.dispose();
      managed.autofillPending = false;
      managed.autofillProbeId += 1;
      clearWebProxyAutofillWait(managed);
      removeWebProxyInputShield(managed);
      void Promise.resolve(managed.recordingStopping || managed.recording?.finish())
        .catch((error) =>
          electronLog.warn(
            `failed to finish Web recording for ${viewLabel}`,
            webProxyErrorMessage(error, "WebProxy.KokoRecordingFinishFailed")
          )
        )
        .finally(() => {
          managed.tabs?.dispose();
          if (!managed.webContents.isDestroyed()) managed.webContents.close();
          return releaseWebProxyAuthentication(managed);
        });
    }
  }
  return { invoke, disposeHost, setHostLocked, setPageErrorLogger, flushPageErrors, views: webProxyViews };
}
