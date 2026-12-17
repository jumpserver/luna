import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BrowserWindow, WebContentsView } from "electron";
import ts from "typescript";
import { WebVideoRecording } from "../src/replay/web-recording.ts";

// Run with the actual installed Electron; no display or microphone capture is used.
export async function runRecordingChecks() {
  const directory = process.env.WEB_RECORDING_TEST_OUTPUT || (await mkdtemp(path.join(os.tmpdir(), "web-video-")));
  const preload = process.env.WEB_RECORDING_TEST_PRELOAD || path.join(directory, "web-recording-preload.js");
  if (!process.env.WEB_RECORDING_TEST_PRELOAD) {
    const source = await readFile(new URL("../src/replay/web-recording-preload.ts", import.meta.url), "utf8");
    await writeFile(
      preload,
      ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 }
      }).outputText
    );
  }
  const videos = new Map<string, { format: string; chunks: Buffer[]; resized: boolean; retried: boolean }>();
  const server = createServer(async (request, response) => {
    if (request.url === "/asset") {
      response.setHeader("content-type", "text/html");
      response.end(
        '<body style="margin:0;background:#14314d;color:white"><h1>Asset page</h1><script>setInterval(()=>document.querySelector("h1").textContent="Asset frame "+Date.now(),40)</script>'
      );
      return;
    }
    assert.equal(request.headers["proxy-authorization"], `Basic ${Buffer.from("session:ticket").toString("base64")}`);
    const buffers = [];
    for await (const buffer of request) buffers.push(buffer);
    const body = Buffer.concat(buffers);
    response.setHeader("content-type", "application/json");
    if (request.url === "/_jumpserver/web-recordings") {
      const data = JSON.parse(body.toString());
      assert.ok(["mp4", "webm"].includes(data.format));
      assert.ok(data.width <= 1920 && data.height <= 1080);
      videos.set(data.session_id, { format: data.format, chunks: [], resized: false, retried: false });
      response.end(JSON.stringify({ id: data.session_id, format: data.format }));
    } else if (request.url?.includes("/chunks?")) {
      const id = request.url.split("/")[3];
      const video = videos.get(id)!;
      const { chunks, format } = video;
      const query = new URL(request.url, "http://localhost").searchParams;
      const sequence = Number(query.get("sequence"));
      video.resized ||= query.get("resized") === "1";
      if (sequence === chunks.length) {
        chunks.push(body);
        await appendFile(path.join(directory, `${id}.${format}`), body);
        // Verify an ambiguous network failure retries without duplicating bytes.
        if (sequence === 0) {
          request.socket.destroy();
          return;
        }
      } else {
        assert.equal(sequence, chunks.length - 1);
        assert.deepEqual(body, chunks[sequence]);
        video.retried = true;
      }
      response.end(JSON.stringify({ chunk_count: chunks.length }));
    } else response.end(JSON.stringify({ path: "" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const host = new BrowserWindow({ show: true, width: 700, height: 500, webPreferences: { sandbox: true } });
  const views = Array.from({ length: 3 }, (_, index) => {
    const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true } });
    host.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, width: 640, height: 360 });
    view.setVisible(index === 0);
    return view;
  });
  const [view] = views;
  const popup = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true } });
  host.contentView.addChildView(popup);
  popup.setBounds({ x: 0, y: 0, width: 640, height: 360 });
  popup.setVisible(false);
  const recordings: WebVideoRecording[] = [];
  let startedAt = 0;
  try {
    await host.loadURL("data:text/html,<body style='background:red'>Host shell must not be captured</body>");
    await Promise.all(views.map((view) => view.webContents.loadURL(`${baseUrl}/asset`)));
    await Promise.all(
      views.map(async (view, index) => {
        recordings[index] = await WebVideoRecording.start(
          {
            label: `web-proxy-video-test-${index}`,
            sessionId: `video-${index}`,
            targetUrl: `${baseUrl}/asset`,
            proxyUrl: baseUrl,
            proxyAuth: { username: "session", password: "ticket" },
            webContents: view.webContents,
            width: 640,
            height: 360,
            getPauseReasons: () => (index ? ["inactive"] : []),
            emit: () => {}
          },
          preload
        );
        if (index === 0) startedAt = Date.now();
        assert.equal(recordings[index].pauseReasons.size, 0, "background tabs must start recording normally");
        assert.equal(view.webContents.getBackgroundThrottling(), false);
      })
    );
    await popup.webContents.loadURL("data:text/html,<body style='margin:0;background:rgb(0,200,0)'>Popup</body>");
    const [recording] = recordings;
    await delay(1400);
    view.setVisible(false);
    host.minimize();
    recording.setPaused("inactive", true, "background");
    await recording.capturePending;
    const backgroundAt = (Date.now() - startedAt) / 1000 + 0.15;
    await delay(350);
    // Explicitly change hidden pages: Chromium may throttle page timers on
    // minimize, which makes comparing two nearby clock frames nondeterministic.
    await Promise.all(
      views.map((view) =>
        view.webContents.executeJavaScript(
          `document.querySelector('h1').textContent = 'Updated while hidden ' + Date.now()`
        )
      )
    );
    const backgroundNextAt = (Date.now() - startedAt) / 1000 + 0.25;
    await delay(500);
    recording.setPaused("autofill", true, "paused");
    await recording.capturePending;
    recording.setPaused("inactive", false, "foreground");
    assert.equal(recording.pauseReasons.has("autofill"), true, "tab activation must not resume credential capture");
    const pausedAt = (Date.now() - startedAt) / 1000 + 0.3;
    await delay(700);
    recording.setPaused("autofill", false, "resumed");
    await recording.capturePending;
    host.restore();
    view.setVisible(true);
    await delay(400);
    await recording.setSource(popup.webContents);
    popup.setVisible(true);
    view.setVisible(false);
    const popupAt = (Date.now() - startedAt) / 1000 + 0.3;
    await delay(900);
    recording.setPaused("autofill", true, "paused");
    await recording.capturePending;
    await recording.setSource(view.webContents);
    assert.ok(recording.pauseReasons.has("autofill"), "source changes must retain credential masking");
    recording.setPaused("autofill", false, "resumed");
    await recording.capturePending;
    popup.setVisible(false);
    view.setVisible(true);
    const closingPopup = popup.webContents;
    assert.equal(closingPopup.getBackgroundThrottling(), true);
    // Invalidate the source ID before Chromium can open the new capture.
    const encoder = recording.window.webContents;
    const send = encoder.send;
    encoder.send = (channel, ...args) => {
      if (args[0]?.command === "source") (closingPopup as any).destroy();
      send.call(encoder, channel, ...args);
    };
    try {
      await recording.setSource(closingPopup);
    } finally {
      if (!encoder.isDestroyed()) encoder.send = send;
    }
    assert.equal(closingPopup.isDestroyed(), true);
    assert.equal(recording.window.isDestroyed(), false);
    assert.equal(view.webContents.getBackgroundThrottling(), false);
    view.setBounds({ x: 0, y: 0, width: 320, height: 240 });
    const resizedAt = (Date.now() - startedAt) / 1000 + 0.7;
    host.contentView.removeChildView(views[2]);
    await recordings[2].finish();
    assert.equal(WebVideoRecording.hasActiveRecordings(), true, "finishing one tab must leave the others recording");
    await delay(1500);
    await WebVideoRecording.finishAll();
    assert.equal(WebVideoRecording.hasActiveRecordings(), false);
    views.forEach((view) => assert.equal(view.webContents.getBackgroundThrottling(), true));
    const { chunks, format, resized, retried } = videos.get("video-0")!;
    assert.ok(chunks.length >= 3);
    assert.ok(retried);
    if (process.env.WEB_RECORDING_TEST_FFPROBE) {
      const info = JSON.parse(
        execFileSync(
          process.env.WEB_RECORDING_TEST_FFPROBE,
          ["-v", "error", "-show_streams", "-show_format", "-of", "json", path.join(directory, `video-0.${format}`)],
          { encoding: "utf8", timeout: 10_000 }
        )
      );
      assert.equal(info.streams.length, 1, "recording must contain no audio track");
      assert.equal(info.streams[0].codec_name, format === "mp4" ? "h264" : "vp8");
      assert.equal(info.streams[0].width, 640);
      assert.equal(info.streams[0].height, 360);
      assert.equal(resized, false, "native capture must keep the recording size stable when the viewport changes");
      const [frames, seconds] = info.streams[0].avg_frame_rate.split("/").map(Number);
      assert.ok(frames / seconds > 10, "active recording must be smoother than the old 2fps screenshots");
      console.log(
        JSON.stringify({
          electron: process.versions.electron,
          chromium: process.versions.chrome,
          format,
          codec: info.streams[0].codec_name,
          frameRate: info.streams[0].avg_frame_rate,
          chunks: chunks.length,
          resized,
          retried,
          directory
        })
      );
    }
    if (process.env.WEB_RECORDING_TEST_FFMPEG) {
      const frame = (at: number, index = 0) =>
        execFileSync(
          process.env.WEB_RECORDING_TEST_FFMPEG,
          [
            "-v",
            "error",
            "-threads",
            "1",
            "-ss",
            at.toFixed(2),
            "-i",
            path.join(directory, `video-${index}.${videos.get(`video-${index}`)!.format}`),
            "-filter_threads",
            "1",
            "-frames:v",
            "1",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-threads",
            "1",
            "-"
          ],
          { timeout: 10_000, maxBuffer: 1 << 20 }
        );
      for (let index = 0; index < views.length; index++) {
        const background = frame(backgroundAt, index);
        assert.equal(background.length, 640 * 360 * 3);
        assert.ok(background[2] > 50 && background[0] < 40, `background tab ${index} must retain its asset pixels`);
        assert.ok(
          !background.equals(frame(backgroundNextAt, index)),
          `background tab ${index} must keep updating while the host is minimized`
        );
      }
      const popupFrame = frame(popupAt);
      assert.ok(
        popupFrame[1] > 150 && popupFrame[0] < 20 && popupFrame[2] < 20,
        "the same recording must contain the green popup after source switching"
      );
      const paused = frame(pausedAt);
      assert.equal(paused.length, 640 * 360 * 3);
      assert.ok(
        paused.every((value) => value <= 3),
        "credential pause must encode black pixels"
      );
      const afterResize = frame(resizedAt);
      const remaining = frame(resizedAt, 1);
      assert.ok(remaining[2] > 50 && remaining[0] < 40, "finishing one tab must not blank another tab");
      const pixel = (x: number, y: number) => [...afterResize.subarray((y * 640 + x) * 3, (y * 640 + x) * 3 + 3)];
      assert.ok(
        pixel(10, 340).every((value) => value <= 3),
        "changed viewport aspect ratio must add padding"
      );
      assert.ok(
        pixel(320, 340)[2] > 50 && pixel(320, 340)[0] < 40,
        "only the blue asset surface may be captured; the red host must stay excluded"
      );
    }
  } finally {
    recordings.forEach((recording) => recording.dispose());
    views.forEach((view) => {
      if (!view.webContents.isDestroyed()) view.webContents.close();
    });
    popup.webContents?.close();
    host.destroy();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (!process.env.WEB_RECORDING_TEST_OUTPUT) await rm(directory, { recursive: true, force: true });
  }
}
