// @identixia/face-ui for browsers: camera-only auto capture as a custom element.
import { BestShotCapture, encodeFrame } from "@identixia/face-kit/capture";

const STYLE = `:host{display:block;position:relative;overflow:hidden;background:#0b1220;aspect-ratio:3/4;border-radius:var(--identixia-radius,16px)}
video{width:100%;height:100%;object-fit:cover;display:block}:host(:not([back])) video{transform:scaleX(-1)}`;

/**
 * `<identixia-face-capture>` shows the camera and nothing else, and captures the best frame by itself.
 *
 * Set `element.engine` to a started FaceEngine, then call `start()`. Attributes: `quality` (best-shot score, default 0.6),
 * `seconds` (time limit, default 8), `back` (rear camera), `max-side` (analysis frame size, default 640).
 * Events: `hint` ({ hint, progress }) for your own prompts, `capture` ({ blob, face, frame, box, score }), and `error`.
 */
export class IdentixiaFaceCapture extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: "open" });
    root.innerHTML = `<style>${STYLE}</style><video playsinline muted autoplay></video>`;
    this.video = root.querySelector("video");
    this.engine = null;
    this._running = false;
  }

  disconnectedCallback() {
    this.stop();
  }

  async start() {
    if (this._running) return;
    if (!this.engine) throw new Error("Set the element's engine to a started FaceEngine first.");
    this._running = true;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: this.hasAttribute("back") ? "environment" : "user", width: { ideal: 1280 }, height: { ideal: 960 } } });
      this.video.srcObject = this.stream;
      await this.video.play();
      const capture = new BestShotCapture(this.engine, { quality: Number(this.getAttribute("quality") || 0.6), seconds: Number(this.getAttribute("seconds") || 8) });
      this._capture = capture;
      await capture.start();
      const maxSide = Number(this.getAttribute("max-side") || 640);
      while (this._running) {
        const frame = await encodeFrame(this.video, null, 0, maxSide, 0.85);
        const done = await capture.submit(frame);
        this.dispatchEvent(new CustomEvent("hint", { detail: { hint: capture.hint, progress: capture.progress } }));
        if (done) {
          const { frame: best, box, score } = capture.best;
          const image = await createImageBitmap(best.blob);
          const face = await encodeFrame(image, box, 0.4, 0, 0.92);
          this.dispatchEvent(new CustomEvent("capture", { detail: { blob: best.blob, face: face.blob, frame: best, box, score } }));
          break;
        }
      }
    } catch (error) {
      this.dispatchEvent(new CustomEvent("error", { detail: error }));
    } finally {
      this.stop();
    }
  }

  stop() {
    this._running = false;
    this._capture?.cancel();
    this._capture = null;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
  }
}

if (!customElements.get("identixia-face-capture")) customElements.define("identixia-face-capture", IdentixiaFaceCapture);
