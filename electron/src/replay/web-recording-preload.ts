import { ipcRenderer } from "electron";

const channel = process.argv.find((arg) => arg.startsWith("--web-recording-channel="))?.split("=")[1];
const MAX_PENDING_BYTES = 16 << 20;
let stream: MediaStream;
let recorder: MediaRecorder;
let sourceStream: MediaStream;
let video: HTMLVideoElement;
let canvas: HTMLCanvasElement;
let drawTimer: ReturnType<typeof setInterval>;
let outputPaused = true;
let captureWidth: number;
let captureHeight: number;

async function openSource(sourceId: string) {
  const next = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      mandatory: {
        chromeMediaSource: "tab",
        chromeMediaSourceId: sourceId,
        minWidth: captureWidth,
        maxWidth: captureWidth,
        minHeight: captureHeight,
        maxHeight: captureHeight,
        maxFrameRate: 25
      }
    } as MediaTrackConstraints
  });
  const nextVideo = document.createElement("video");
  nextVideo.muted = true;
  nextVideo.srcObject = next;
  document.body.append(nextVideo);
  try {
    await nextVideo.play();
  } catch (error) {
    nextVideo.remove();
    next.getTracks().forEach((track) => track.stop());
    throw error;
  }
  const previous = sourceStream;
  sourceStream = next;
  video?.remove();
  video = nextVideo;
  previous?.getTracks().forEach((track) => track.stop());
}

function draw() {
  const context = canvas.getContext("2d", { alpha: false });
  context.fillStyle = "black";
  context.fillRect(0, 0, canvas.width, canvas.height);
  if (outputPaused || !video?.videoWidth) return;
  const scale = Math.min(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
  const width = video.videoWidth * scale;
  const height = video.videoHeight * scale;
  context.drawImage(video, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
}
let uploads = Promise.resolve();
let pendingBytes = 0;
let sequence = 0;
let failed = false;
let stopping: Promise<void>;

function fail(error: unknown) {
  if (failed) return;
  failed = true;
  clearInterval(drawTimer);
  sourceStream?.getTracks().forEach((track) => track.stop());
  stream?.getTracks().forEach((track) => track.stop());
  void ipcRenderer.invoke(channel, "error", String(error)).catch(() => undefined);
}

async function probe(stream: MediaStream, mimeType: string) {
  if (!MediaRecorder.isTypeSupported(mimeType)) return false;
  return new Promise<boolean>((resolve) => {
    let probeRecorder: MediaRecorder;
    let bytes = 0;
    const timeout = setTimeout(() => {
      probeRecorder?.state !== "inactive" && probeRecorder?.stop();
      resolve(false);
    }, 3000);
    try {
      probeRecorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 3_000_000 });
      probeRecorder.ondataavailable = (event) => {
        bytes += event.data.size;
      };
      probeRecorder.onerror = () => {
        clearTimeout(timeout);
        resolve(false);
      };
      probeRecorder.onstop = () => {
        clearTimeout(timeout);
        resolve(bytes > 0);
      };
      probeRecorder.start();
      setTimeout(() => {
        if (probeRecorder.state !== "inactive") probeRecorder.stop();
      }, 300);
    } catch {
      clearTimeout(timeout);
      resolve(false);
    }
  });
}

async function stop() {
  if (stopping) return stopping;
  stopping = (async () => {
    if (recorder && recorder.state !== "inactive") {
      await new Promise<void>((resolve) => {
        recorder.addEventListener("stop", () => resolve(), { once: true });
        recorder.stop();
      });
    }
    await uploads;
    clearInterval(drawTimer);
    sourceStream?.getTracks().forEach((track) => track.stop());
    stream?.getTracks().forEach((track) => track.stop());
  })();
  return stopping;
}

ipcRenderer.on(channel, async (_event, { id, command, paused, sourceId }) => {
  try {
    if (command === "pause") {
      outputPaused = paused;
      stream.getVideoTracks().forEach((track) => {
        track.enabled = !paused;
      });
      draw();
    } else if (command === "source") {
      try {
        await openSource(sourceId);
      } catch {
        // The previous stream is still intact. Let the main process check
        // whether the requested tab disappeared before stopping the encoder.
        await ipcRenderer.invoke(channel, "source-unavailable", id);
        return;
      }
      draw();
    } else if (command === "stop") await stop();
    else throw new Error("Invalid recorder control");
    await ipcRenderer.invoke(channel, "ack", id);
  } catch (error) {
    fail(error);
  }
});

async function start() {
  for (let attemptsLeft = 3; attemptsLeft > 0; attemptsLeft--) {
    // Source IDs expire; request a fresh one after a capture startup timeout.
    const { sourceId, width, height } = await ipcRenderer.invoke(channel, "bootstrap");
    try {
      captureWidth = width;
      captureHeight = height;
      await openSource(sourceId);
      break;
    } catch (error) {
      if (attemptsLeft === 1 || error?.name !== "AbortError" || error.message !== "Timeout starting video source")
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  canvas = document.createElement("canvas");
  document.body.append(canvas);
  canvas.width = captureWidth;
  canvas.height = captureHeight;
  draw();
  drawTimer = setInterval(draw, 40);
  stream = canvas.captureStream(25);
  const track = stream.getVideoTracks()[0];
  track.enabled = false;
  track.contentHint = "detail";
  let mimeType = "";
  for (const candidate of ["video/mp4;codecs=avc3", "video/webm;codecs=vp8"]) {
    if (await probe(stream, candidate)) {
      mimeType = candidate;
      break;
    }
  }
  if (!mimeType) throw new Error("No supported website video encoder");
  const settings = track.getSettings();
  const { paused } = await ipcRenderer.invoke(channel, "ready", {
    format: mimeType.startsWith("video/mp4") ? "mp4" : "webm",
    width: settings.width,
    height: settings.height
  });
  recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 3_000_000 });
  recorder.onerror = () => fail(new Error("Website video encoding failed"));
  recorder.ondataavailable = (event) => {
    if (!event.data.size || failed) return;
    pendingBytes += event.data.size;
    if (pendingBytes > MAX_PENDING_BYTES || event.data.size > 8 << 20) {
      fail(new Error("Website recording upload buffer is full"));
      return;
    }
    const index = sequence++;
    uploads = uploads.then(async () => {
      const bytes = new Uint8Array(await event.data.arrayBuffer());
      await ipcRenderer.invoke(channel, "chunk", { sequence: index, resized: false, bytes });
      pendingBytes -= bytes.length;
    });
    void uploads.catch(fail);
  };
  outputPaused = paused;
  draw();
  track.enabled = !paused;
  recorder.start(1000);
  await ipcRenderer.invoke(channel, "started");
}

void start().catch(fail);
