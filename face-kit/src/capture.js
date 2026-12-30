// Capture sessions on the engine: faces are followed across video frames, and BestShotCapture waits for a good frame.

const facesOf = (response) => (response && response.result && response.result.faces) || [];
const scoreOf = (value) => (typeof value === "number" ? value : value && typeof value.value === "number" ? value.value : null);

/** A JPEG of a canvas or video frame, optionally cropped to a face box grown by `margin` and scaled to `maxSide`. */
export async function encodeFrame(source, box = null, margin = 0, maxSide = 0, quality = 0.9) {
  const width = source.videoWidth || source.width, height = source.videoHeight || source.height;
  let sx = 0, sy = 0, sw = width, sh = height;
  if (box) {
    const grow = Math.max(box.width, box.height) * margin;
    sx = Math.max(0, box.x - grow); sy = Math.max(0, box.y - grow);
    sw = Math.min(width, box.x + box.width + grow) - sx; sh = Math.min(height, box.y + box.height + grow) - sy;
  }
  const scale = maxSide && Math.max(sw, sh) > maxSide ? maxSide / Math.max(sw, sh) : 1;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(sw * scale); canvas.height = Math.round(sh * scale);
  canvas.getContext("2d").drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
  return { blob, width: canvas.width, height: canvas.height, bytes: new Uint8Array(await blob.arrayBuffer()) };
}

/** A capture session on the engine; every frame is matched to tracks by the SDK. */
export class FaceTracker {
  constructor(engine, { attributes = [], maxMissedFrames = 3 } = {}) {
    this.engine = engine;
    this.attributes = attributes;
    this.maxMissedFrames = maxMissedFrames;
    this.sessionId = null;
    this.sequence = 0;
    this.startedAt = performance.now();
  }

  get eventFields() {
    const field = (name) => (name === "headPose" ? "faces.headPose" : name === "occludedZones" ? "faces.quality.occludedZones" : `faces.attributes.${name}`);
    return ["faces.boundingBox", "faces.quality.bestShot", ...this.attributes.map(field)];
  }

  async start() {
    const r = await this.engine.call("startSession", { input: { kind: "capture", eventFields: this.eventFields, trackMaxMissedFrames: this.maxMissedFrames } });
    this.sessionId = r.result.sessionId;
  }

  /** Runs one encoded frame and returns its faces as `{ trackId, box, bestShot, face }`. */
  async submit(frame) {
    this.sequence += 1;
    const input = { sessionId: this.sessionId, frame: { frameSequence: this.sequence, timestampMs: Math.round(performance.now() - this.startedAt), image: { bytes: frame.bytes } } };
    return facesOf(await this.engine.call("submitFrame", { input })).filter((f) => f.trackId && f.boundingBox)
      .map((face) => ({ trackId: face.trackId, box: face.boundingBox, bestShot: scoreOf(face.quality && face.quality.bestShot), face }));
  }

  async finish() {
    const id = this.sessionId;
    if (!id) return;
    this.sessionId = null;
    await this.engine.call("finishSession", { input: { sessionId: id, drain: false } }).catch(() => {});
  }
}

/**
 * Waits for a frame good enough to enroll or identify: one face, filling `minFaceFraction` of the frame width, within
 * `maxAngle` degrees of frontal, with a best-shot score of at least `quality`. After `seconds`, the best frame so far is used.
 */
export class BestShotCapture {
  constructor(engine, { quality = 0.6, seconds = 8, maxAngle = 15, minFaceFraction = 0.22 } = {}) {
    Object.assign(this, { engine, quality, seconds, maxAngle, minFaceFraction });
    this.tracker = new FaceTracker(engine, { attributes: engine.has("estimateHeadPose") ? ["headPose"] : [] });
    this.best = null;
    this.bestScore = -1;
    this.hint = "Look at the camera";
    this.progress = 0;
  }

  async start() {
    await this.tracker.start();
    this.started = performance.now();
  }

  /** Feeds a frame from encodeFrame(); returns true when the capture is complete. `best` then holds `{ frame, box, score }`. */
  async submit(frame) {
    const faces = await this.tracker.submit(frame);
    const face = faces.reduce((a, b) => (!a || b.box.width * b.box.height > a.box.width * a.box.height ? b : a), null);
    const elapsed = (performance.now() - this.started) / 1000;
    if (!face) {
      this.hint = "No face in view";
    } else {
      const pose = face.face.headPose || {};
      const yaw = Math.abs(pose.yaw || 0), pitch = Math.abs(pose.pitch || 0);
      const fraction = face.box.width / frame.width, score = face.bestShot || 0;
      this.hint = faces.length > 1 ? "Only one person, please" : fraction < this.minFaceFraction ? "Move closer"
        : yaw > this.maxAngle || pitch > this.maxAngle ? "Look straight at the camera" : score < this.quality ? "Hold still in good light" : "Captured";
      const usable = faces.length === 1 && fraction >= this.minFaceFraction && yaw <= this.maxAngle && pitch <= this.maxAngle;
      if (usable && score > this.bestScore) {
        this.bestScore = score;
        this.best = { frame, box: face.box, score };
      }
      this.progress = Math.min(1, Math.max(0, this.bestScore) / this.quality);
      if (usable && score >= this.quality) { await this.tracker.finish(); return true; }
    }
    if (elapsed >= this.seconds && this.best && this.bestScore >= this.quality) { await this.tracker.finish(); this.hint = "Captured"; return true; }
    if (elapsed >= this.seconds) this.hint = "Need a better shot";
    return false;
  }

  cancel() {
    return this.tracker.finish();
  }
}
