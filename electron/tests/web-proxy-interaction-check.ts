import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { BrowserWindow, WebContentsView, nativeImage } from "electron";
import {
  buildAutofillProbeScript,
  buildAutofillScript,
  buildLoginSuccessProbeScript
} from "../../packages/web-proxy/src/credentials.ts";
import {
  WebProxyInteraction,
  INTERACTION_WORLD,
  buildInteractionGuardScript
} from "../../packages/web-proxy/src/interaction.ts";

const page = `<!doctype html><html><body style="margin:0">
<form id="login"><input id="username"><input id="password" type="password"><button id="login-btn" disabled>Login</button></form>
<section id="mfa" style="display:none;position:absolute;left:60px;top:100px;width:420px;height:240px;background:white">
<button id="send">Send code</button><input id="otp" aria-label="Code"><button id="verify">Verify</button>
<div id="slider" style="position:absolute;left:20px;top:100px;width:300px;height:40px;background:gray;touch-action:none;cursor:grab">Drag</div>
<span id="result"></span></section><div id="success" style="display:none">Dashboard</div>
<script>
let sent = 0, dragged = false, start = null;
const submissions = [], usernameField = document.querySelector('#username'), passwordField = document.querySelector('#password');
const challengeMode = new URL(location.href).searchParams.get('challenge') || 'initial';
document.querySelector('#login-btn').disabled = challengeMode === 'initial';
passwordField.oninput = () => { if(passwordField.value && challengeMode === 'initial') document.querySelector('#mfa').style.display = 'block'; };
document.querySelector('#otp').oninput = () => {document.querySelector('#login-btn').disabled = !document.querySelector('#otp').value;};
document.querySelector('#login').onsubmit = e => {
  e.preventDefault();
  submissions.push({username: usernameField.value, password: passwordField.value, otp: document.querySelector('#otp').value});
  if(challengeMode === 'none' || document.querySelector('#otp').value === '123456') {document.querySelector('#mfa').remove();document.querySelector('#login').style.display='none';document.querySelector('#success').style.display='block';}
  else {document.querySelector('#result').textContent = 'Wrong code';setTimeout(() => {document.querySelector('#mfa').style.display='block';}, 150);}
};
document.querySelector('#send').onclick = () => { sent++; document.querySelector('#send').textContent = 'Sent'; };
document.querySelector('#verify').onclick = () => {document.querySelector('#result').textContent = document.querySelector('#otp').value === '123456' ? 'Code ready' : 'Wrong code';};
const slider = document.querySelector('#slider');
slider.onpointerdown = e => { start = e.clientX; slider.style.cursor='grabbing'; slider.setPointerCapture(e.pointerId); };
slider.onpointermove = e => { if(start !== null && e.clientX-start > 100) { dragged = true; slider.textContent = 'Done'; } };
slider.onpointerup = () => { start = null; slider.style.cursor='grab'; };
</script></body></html>`;

export async function run() {
  await runBasicSubmitChecks();
  await runZoneAwarePromiseChecks();
  await runOptionalSelectorChecks();
  for (const success of ["id=success", ""]) {
    for (const challenge of ["initial", "after-failed", "none"]) await runCase(success, challenge);
  }
}

async function runZoneAwarePromiseChecks() {
  const host = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  const evaluate = (code: string) => host.webContents.executeJavaScript(code, true);
  try {
    const selectors = {
      username: "name=username",
      password: "type=password",
      submit: "css=button.login-button",
      interactive: "",
      success: ""
    };
    const html = `<!doctype html><body><div id="app">Loading...</div><script>
      (function () {
        function ZoneAwarePromise(executor) {
          this.__zone_symbol__state = null;
          this.__zone_symbol__value = [];
          const self = this;
          const settle = (state, value) => {
            if (self.__zone_symbol__state !== null) return;
            self.__zone_symbol__state = state;
            const queue = self.__zone_symbol__value;
            self.__zone_symbol__value = value;
            queueMicrotask(() => { for (const fn of queue) fn(); });
          };
          try { executor((v) => settle(true, v), (e) => settle(false, e)); } catch (e) { settle(false, e); }
        }
        ZoneAwarePromise.prototype.then = function (onFulfilled, onRejected) {
          const self = this;
          return new ZoneAwarePromise((resolve, reject) => {
            const run = () => {
              try {
                if (self.__zone_symbol__state === true) resolve(onFulfilled ? onFulfilled(self.__zone_symbol__value) : self.__zone_symbol__value);
                else if (onRejected) resolve(onRejected(self.__zone_symbol__value));
                else reject(self.__zone_symbol__value);
              } catch (err) { reject(err); }
            };
            if (self.__zone_symbol__state === null) self.__zone_symbol__value.push(run);
            else queueMicrotask(run);
          });
        };
        window.Promise = ZoneAwarePromise;
      })();
      globalThis.submissions = [];
      setTimeout(() => {
        const form = document.createElement("form");
        const username = Object.assign(document.createElement("input"), { name: "username", type: "text", required: true });
        const password = Object.assign(document.createElement("input"), { type: "password", required: true });
        const submit = Object.assign(document.createElement("button"), { className: "login-button", textContent: "Login", disabled: true });
        password.oninput = () => {
          if (username.value && password.value) setTimeout(() => { submit.disabled = false; }, 100);
        };
        form.onsubmit = (event) => {
          event.preventDefault();
          submissions.push({ username: username.value, password: password.value });
        };
        form.append(username, password, submit);
        document.getElementById("app").replaceChildren(form);
      }, 400);
    </script></body>`;
    await host.loadURL(`data:text/html,${encodeURIComponent(html)}`);
    const startedAt = Date.now();
    const ready = await evaluate(buildAutofillProbeScript(selectors));
    const elapsed = Date.now() - startedAt;
    assert.equal(ready, true, "probe must wait for delayed form even when window.Promise is replaced by zone.js");
    assert.ok(elapsed >= 600, `probe resolved too early (${elapsed}ms) instead of waiting for delayed form`);
    assert.equal(
      await evaluate(buildAutofillScript(selectors, { username: "managed-user", password: "managed-secret" })),
      true
    );
    assert.deepEqual(await evaluate("submissions"), [{ username: "managed-user", password: "managed-secret" }]);
    assert.equal(await evaluate("document.querySelector('[name=\"username\"]').value"), "");
    assert.equal(await evaluate("document.querySelector('[type=\"password\"]').value"), "");
    assert.equal(await evaluate("document.querySelector('[data-jms-secure-login]') === null"), true);
  } finally {
    host.destroy();
  }
  console.log("Web Proxy basic autofill: ZoneAwarePromise delayed form passed");
}

async function runBasicSubmitChecks() {
  const host = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  const evaluate = (code: string) => host.webContents.executeJavaScript(code, true);
  try {
    for (const mode of ["enabled", "sync", "async", "replaced", "never"]) {
      const selectors = {
        username: "xpath=//input[@id='username']",
        password: "xpath=//input[@id='password']",
        submit: "xpath=//button[@id='submit']",
        interactive: "",
        success: mode === "never" ? "id=success" : ""
      };
      const html = `<!doctype html><form>
        <input id="username" required><input id="password" type="password" required>
        <button id="submit" ${mode === "enabled" ? "" : "disabled"}>Login</button>
        </form><script>
        globalThis.submissions = [];
        const mode = ${JSON.stringify(mode)};
        const username = document.querySelector('#username'), password = document.querySelector('#password');
        document.querySelector('form').onsubmit = event => {
          event.preventDefault();
          submissions.push({ username: username.value, password: password.value });
        };
        password.oninput = () => {
          if (!username.value || !password.value || mode === 'never') return;
          if (mode === 'sync') document.querySelector('#submit').disabled = false;
          if (mode === 'async' || mode === 'replaced') setTimeout(() => {
            const button = document.querySelector('#submit');
            if (mode === 'replaced') button.replaceWith(Object.assign(document.createElement('button'), { id: 'submit', textContent: 'Login' }));
            else button.disabled = false;
          }, 150);
        };</script>`;
      await host.loadURL(`data:text/html,${encodeURIComponent(html)}`);
      assert.equal(await evaluate(buildAutofillProbeScript(selectors)), true, `basic form readiness: ${mode}`);
      const fill = evaluate(buildAutofillScript(selectors, { username: "managed-user", password: "managed-secret" }));
      if (mode === "never") {
        await assert.rejects(fill, /登录提交按钮不可用/);
        assert.deepEqual(await evaluate("submissions"), [], "a disabled button must never submit");
      } else {
        assert.equal(await fill, true, `basic form submission: ${mode}`);
        assert.deepEqual(await evaluate("submissions"), [{ username: "managed-user", password: "managed-secret" }]);
      }
      assert.equal(await evaluate("document.querySelector('#username').value"), "", `username cleanup: ${mode}`);
      assert.equal(await evaluate("document.querySelector('#password').value"), "", `password cleanup: ${mode}`);
      assert.equal(await evaluate("document.querySelector('[data-jms-secure-login]') === null"), true);
      assert.equal(
        await evaluate(`(() => {
          const event = new MouseEvent('click', { bubbles: true, cancelable: true });
          document.body.dispatchEvent(event);
          return event.defaultPrevented;
        })()`),
        false,
        `input blocker cleanup: ${mode}`
      );
    }
  } finally {
    host.destroy();
  }
  console.log("Web Proxy basic autofill: enabled, input-enabled, delayed, replaced and disabled buttons passed");
}

async function runOptionalSelectorChecks() {
  const host = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  const evaluate = (code: string) => host.webContents.executeJavaScript(code, true);
  try {
    for (let mask = 0; mask < 12; mask++) {
      const selectors = {
        username: mask & 1 ? "id=username" : "",
        password: mask & 2 ? "id=password" : "",
        submit: mask & 4 ? "id=submit" : "",
        interactive: mask & 8 ? "id=mfa" : "",
        success: mask & 8 ? "id=success" : ""
      };
      const html = `<!doctype html><form>
        ${selectors.username ? '<input id="username">' : ""}
        ${selectors.password ? '<input id="password" type="password">' : ""}
        <input id="untouched" value="user-entered"><button id="${selectors.submit ? "submit" : "manual"}">Login</button>
        </form><section id="mfa">Verification</section><script>
        globalThis.submissions = [];
        document.querySelector('form').onsubmit = event => {
          event.preventDefault();
          submissions.push({ username: document.querySelector('#username')?.value || '', password: document.querySelector('#password')?.value || '' });
        };</script>`;
      await host.loadURL(`data:text/html,${encodeURIComponent(html)}`);
      assert.equal(await evaluate(buildAutofillProbeScript(selectors)), true, `optional selectors, mask ${mask}`);
      assert.equal(
        await evaluate(buildAutofillScript(selectors, { username: "managed-user", password: "managed-secret" })),
        true
      );
      assert.equal(await evaluate("document.querySelector('#untouched').value"), "user-entered");
      assert.equal(await evaluate("document.querySelector('[data-jms-secure-login]') === null"), true);
      if (!selectors.submit) {
        assert.equal(await evaluate("submissions.length"), 0, "fill-only must not submit implicitly");
        await evaluate("document.querySelector('#manual').click()");
      }
      assert.deepEqual(await evaluate("submissions"), [
        {
          username: selectors.username ? "managed-user" : "",
          password: selectors.password ? "managed-secret" : ""
        }
      ]);
    }
    const guarded = (code: string) => host.webContents.executeJavaScriptInIsolatedWorld(INTERACTION_WORLD, [{ code }]);
    await guarded(
      buildInteractionGuardScript({ username: "id=username", submit: "id=submit", interactive: "id=missing" }, "null")
    );
    assert.equal(await guarded("globalThis.__jmsVerification.advanceLogin(false)"), "waiting");
    await delay(600);
    assert.equal(
      await guarded("globalThis.__jmsVerification.advanceLogin(false)"),
      "waiting",
      "a username-only form must not be mistaken for a completed login"
    );
  } finally {
    host.destroy();
  }
}

async function runCase(successSelector: string, challenge: string) {
  const server = createServer((_req, res) => {
    res.setHeader("content-type", "text/html");
    res.end(page);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const host = new BrowserWindow({
    width: 1000,
    height: 800,
    show: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true }
  });
  const view = new WebContentsView({
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true }
  });
  host.contentView.addChildView(view);
  view.setBounds({ x: 0, y: 0, width: 800, height: 600 });
  view.setVisible(false);
  await host.loadURL('data:text/html,<textarea id="keyboard" autofocus></textarea>');
  host.show();
  host.focus();
  // Mirror the manager's focus guard while the full target page is hidden.
  view.webContents.on("focus", () => host.webContents.focus());
  let active = true;
  let frame: any;
  let interaction: WebProxyInteraction | undefined;
  const selectors = {
    username: "id=username",
    password: "id=password",
    submit: "id=login-btn",
    success: successSelector,
    interactive: "id=mfa"
  };
  const evaluate = (code: string) => view.webContents.executeJavaScript(code, true);
  const waitFor = async (predicate: () => boolean | Promise<boolean>, message: string) => {
    for (let i = 0; i < 100; i++) {
      if (await predicate()) return;
      await delay(50);
    }
    throw new Error(message);
  };
  const point = async (selector: string, rx = 0.5, ry = 0.5) =>
    evaluate(
      `(() => {const a=document.querySelector('#mfa').getBoundingClientRect(), b=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x:(b.left+ b.width*${rx}-a.left)/a.width,y:(b.top+b.height*${ry}-a.top)/a.height};})()`
    );
  const input = (value: object) => interaction!.input({ ...value, revision: frame?.revision });
  const hover = async (selector: string, cursor: string) => {
    assert.equal(await input({ type: "mouseMove", ...(await point(selector)) }), true);
    await waitFor(() => frame?.cursor === cursor, `cursor did not follow ${selector}: ${cursor}`);
  };
  const click = async (selector: string) => {
    const coords = await point(selector);
    assert.equal(await input({ type: "mouseDown", ...coords }), true);
    assert.equal(await input({ type: "mouseUp", ...coords }), true);
    await delay(80);
  };
  // Inspect the transmitted pixels, not just DOM focus: a hidden page can have
  // an active input without actually painting its insertion caret.
  const caretX = () => {
    if (!frame) return -1;
    const image = nativeImage.createFromDataURL(frame.image);
    const pixels = image.toBitmap();
    const width = image.getSize().width;
    const positions: number[] = [];
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 2] > 150 && pixels[i + 1] < 110 && pixels[i] < 110) positions.push((i / 4) % width);
    }
    return positions.length ? positions.reduce((sum, x) => sum + x, 0) / positions.length : -1;
  };
  try {
    view.setVisible(true);
    await view.webContents.loadURL(`${origin}?challenge=${challenge}`);
    await delay(200);
    await view.webContents.capturePage();
    view.setVisible(false);
    host.webContents.focus();
    await host.webContents.executeJavaScript("document.querySelector('#keyboard').focus()");
    assert.equal(
      await evaluate(buildAutofillProbeScript(selectors)),
      true,
      "a submit button disabled until verification must not prevent autofill"
    );
    assert.equal(
      await evaluate(buildLoginSuccessProbeScript(selectors.success, true)),
      false,
      "hidden success marker is not success"
    );
    await view.webContents.executeJavaScriptInIsolatedWorld(INTERACTION_WORLD, [
      { code: buildInteractionGuardScript(selectors, origin, false) }
    ]);
    await evaluate(buildAutofillScript(selectors, { username: "managed-user", password: "managed-secret" }));
    assert.equal(await evaluate("submissions.length"), 0, "autofill must not click submit before verification");
    assert.equal(await evaluate("passwordField.value"), "managed-secret");
    view.webContents.debugger.attach("1.3");
    await view.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: "dark" }]
    });
    interaction = new WebProxyInteraction(
      view.webContents,
      selectors,
      origin,
      () => active,
      (value) => {
        frame = value;
      },
      () => {}
    );
    const phase = await interaction.advanceLogin();
    assert.equal(phase, challenge === "initial" ? "interactive" : "submitted");
    assert.equal(await evaluate("submissions.length"), challenge === "initial" ? 0 : 1);
    if (challenge === "none") {
      assert.equal(frame, undefined, "a normal login must not enter verification mode");
      await waitFor(async () => (await interaction!.advanceLogin()) === "complete", "normal login did not settle");
      assert.equal(await evaluate("submissions.length"), 1, "automatic login must not submit twice");
      assert.deepEqual(await evaluate("submissions[0]"), {
        username: "managed-user",
        password: "managed-secret",
        otp: ""
      });
      assert.equal(await interaction.complete(true), true);
      assert.equal(await evaluate("passwordField.value"), "");
      return;
    }
    await waitFor(() => Boolean(frame), "verification area did not render");
    assert.equal(await interaction.advanceLogin(), "interactive");
    assert.equal(
      await evaluate("submissions.length"),
      challenge === "initial" ? 0 : 1,
      "visible verification must not be automatically submitted"
    );
    assert.equal(
      await interaction.complete(true),
      false,
      "a late verification region must prevent automatic completion"
    );
    assert.equal(frame.width, 420);
    assert.equal(frame.height, 240);
    assert.equal(view.getVisible(), false, "full page stays hidden");
    await hover("#otp", "text");
    await hover("#send", "pointer");
    await evaluate("document.querySelector('#send').disabled=true");
    await hover("#send", "not-allowed");
    await evaluate("document.querySelector('#send').disabled=false");
    await evaluate("document.querySelector('#otp').style.cursor='none'");
    await hover("#otp", "text");
    await click("#send");
    assert.equal(await evaluate("sent"), 1);
    const sendPoint = await point("#send");
    await input({ type: "mouseDown", ...sendPoint });
    await input({ type: "cancel" });
    await delay(80);
    assert.equal(await evaluate("sent"), 1, "canceling a press must not click Send");
    await click("#otp");
    await evaluate("document.querySelector('#otp').style.caretColor='red'");
    await waitFor(() => caretX() >= 0, "hidden verification input must paint its native caret");
    const emptyCaretX = caretX();
    assert.equal(
      await host.webContents.executeJavaScript("document.activeElement.id"),
      "keyboard",
      "caret rendering must preserve the shell's text input"
    );
    await host.webContents.insertText("local input");
    assert.equal(
      await host.webContents.executeJavaScript("document.querySelector('#keyboard').value.includes('local input')"),
      true
    );
    assert.equal(
      await evaluate("document.querySelector('#otp').value"),
      "",
      "only forwarded input reaches verification"
    );
    assert.equal(await input({ type: "text", text: "bad" }), true);
    await waitFor(() => caretX() > emptyCaretX + 2, "caret must follow typed text");
    const endCaretX = caretX();
    assert.equal(await input({ type: "key", key: "ArrowLeft" }), true);
    await waitFor(() => caretX() >= 0 && caretX() < endCaretX - 2, "caret must follow the insertion position");
    await input({ type: "key", key: "End" });
    await click("#verify");
    assert.equal(await evaluate("document.querySelector('#result').textContent"), "Wrong code");
    assert.equal(await evaluate(buildLoginSuccessProbeScript(selectors.success, true)), false);
    if (successSelector) {
      const attempts = await evaluate("submissions.length");
      assert.equal(await interaction.submit(), true);
      assert.equal(await evaluate("submissions.length"), attempts + 1);
      assert.equal(
        await evaluate("passwordField.value"),
        "managed-secret",
        "failed verification retains credentials for retry"
      );
    }
    await click("#otp");
    for (let i = 0; i < 3; i++) await input({ type: "key", key: "Backspace" });
    assert.equal(await input({ type: "text", text: "123456" }), true);
    assert.equal(await evaluate("document.querySelector('#otp').value"), "123456");
    // Browser focus, keyboard, clipboard shortcuts and IPC must not reach credentials.
    await evaluate("document.querySelector('#password').focus()");
    assert.equal(await input({ type: "text", text: "overwrite" }), false);
    assert.equal(await input({ type: "key", key: "F12" }), false);
    assert.equal(await input({ type: "mouseDown", x: -1, y: 0 }), false);
    assert.equal(await interaction.input({ type: "text", text: "stale", revision: -1 }), false);
    assert.equal(await evaluate("document.querySelector('#password').value"), "managed-secret");
    // Main-world scripts cannot access the guard or disable it.
    assert.equal(await evaluate("globalThis.__jmsVerification"), undefined);
    for (let i = 0; i < 8; i++) await input({ type: "key", key: "Tab" });
    assert.equal(await evaluate("['username','password'].includes(document.activeElement.id)"), false);
    const start = await point("#slider", 0.1);
    const end = await point("#slider", 0.85);
    assert.equal(await input({ type: "mouseDown", ...start }), true);
    await waitFor(() => frame?.cursor === "grabbing", "dragging must show the target cursor");
    for (let i = 1; i <= 10; i++)
      assert.equal(await input({ type: "mouseMove", x: start.x + ((end.x - start.x) * i) / 10, y: start.y }), true);
    assert.equal(await input({ type: "mouseUp", ...end }), true);
    await waitFor(() => frame?.cursor === "grab", "release must restore the target cursor");
    await waitFor(() => evaluate("dragged"), "slider did not receive continuous input");
    active = false;
    interaction.invalidate();
    assert.equal(frame, null);
    await waitFor(
      async () => !(await evaluate("document.hasFocus()")),
      "background verification must release emulated focus"
    );
    assert.equal(await input({ type: "text", text: "background" }), false);
    active = true;
    await waitFor(() => Boolean(frame), "frame not restored on activation");
    assert.equal(
      await evaluate("document.querySelector('#otp').value"),
      "123456",
      "collapsing the view retains verification input"
    );
    await evaluate("document.querySelector('#mfa').appendChild(document.querySelector('#password'))");
    await waitFor(() => frame === null, "credential overlap must withdraw the verification area");
    await evaluate(
      "document.querySelector('#password').id='renamed-secret'; document.querySelector('#renamed-secret').type='text'"
    );
    await interaction.capture();
    assert.equal(frame, null, "renaming the credential field must not release its protection");
    await evaluate(
      "document.querySelector('#renamed-secret').id='password';document.querySelector('#password').type='password';document.querySelector('#login').appendChild(document.querySelector('#password'))"
    );
    await waitFor(() => Boolean(frame), "frame not restored after removing protected field");
    await evaluate("document.querySelector('#mfa').appendChild(document.createElement('iframe'))");
    await waitFor(() => frame === null, "unguarded frames must not be exposed");
    await evaluate("document.querySelector('#mfa iframe').remove()");
    await waitFor(() => Boolean(frame), "frame not restored after removing embedded document");
    const old = frame.revision;
    await evaluate("document.querySelector('#mfa').style.left='120px'");
    assert.equal(await interaction.input({ type: "text", text: "moved", revision: old }), false);
    await waitFor(() => frame && frame.revision !== old, "layout change must invalidate old input coordinates");
    await evaluate(
      "document.querySelector('#password').id='renamed-secret';document.querySelector('#renamed-secret').type='text'"
    );
    await click("#verify");
    assert.equal(await evaluate(buildLoginSuccessProbeScript("id=success", true)), false);
    const beforeSubmit = await evaluate("submissions.length");
    assert.equal(await interaction.submit(), true);
    await waitFor(() => evaluate(buildLoginSuccessProbeScript("id=success", true)), "login did not complete");
    assert.equal(await evaluate("submissions.length"), beforeSubmit + 1);
    assert.deepEqual(
      await evaluate("submissions.at(-1)"),
      { username: "managed-user", password: "managed-secret", otp: "123456" },
      "submit receives both managed credentials and user verification"
    );
    await waitFor(() => frame === null, "the removed verification region must withdraw its frame");
    assert.equal(
      await evaluate("document.querySelector('#renamed-secret').value"),
      "managed-secret",
      "credentials are retained until login submission has completed"
    );
    await evaluate(
      "globalThis.restoreSecret=true;document.querySelector('#renamed-secret').addEventListener('input', e => {if(globalThis.restoreSecret) e.target.value='managed-secret';})"
    );
    assert.equal(await interaction.complete(), false, "refuse completion if credentials cannot be cleared");
    await evaluate("globalThis.restoreSecret=false");
    if (!successSelector) {
      assert.equal(await interaction.submit(), true);
      assert.equal(await evaluate("submissions.length"), beforeSubmit + 1, "cleanup retries must not resubmit login");
    }
    assert.equal(await interaction.complete(), true);
    assert.equal(await interaction.input({ type: "text", text: "late", revision: 1 }), false);
    assert.equal(
      await evaluate("document.querySelector('#renamed-secret').value"),
      "",
      "original credentials cleared before exposing the page"
    );
    await interaction.dispose();
    assert.equal(await evaluate("document.hasFocus()"), false, "disposing verification must restore real page focus");
    assert.equal(view.webContents.debugger.isAttached(), true, "keep the shared theme debugger attached");
    assert.equal(await evaluate("matchMedia('(prefers-color-scheme: dark)').matches"), true);
    assert.equal(
      await view.webContents.executeJavaScriptInIsolatedWorld(INTERACTION_WORLD, [
        { code: "globalThis.__jmsVerification" }
      ]),
      undefined
    );
  } finally {
    await interaction?.dispose();
    host.destroy();
    server.close();
  }
}
