// @identixia/face-kit for browsers: the Identixia Face SDK compiled to WebAssembly, run in a Web Worker.
import { GALLERY_OPERATIONS, LocalGallery } from "./gallery.js";

const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
const LICENSE_KEY = "identixia.license";
const SITE_KEY = "identixia.license.site"; // the site's own key at the time a visitor activated another one

function savedLicense(site) {
  if (typeof localStorage === "undefined") return null;
  const saved = localStorage.getItem(LICENSE_KEY);
  if (!saved || !site || localStorage.getItem(SITE_KEY) === site) return saved;
  // The site ships a different key than when this one was saved, for example a renewal: the site's key wins.
  FaceEngine.forgetLicense();
  return null;
}
const LICENSING = ["getMachineCode", "getLicenseStatus", "activateLicense"];

/** An error from the SDK, with its `code` and the full `response` when there is one. */
export class FaceError extends Error {
  constructor(message, code = null, response = null) {
    super(message);
    this.name = "FaceError";
    this.code = code;
    this.response = response;
  }
}

/**
 * The build `variant: "auto"` uses: `simd` where WebAssembly SIMD runs, else `scalar`. The threaded builds are
 * opt-in: they start a pool of workers and, with XNNPACK, gain about 30% only on presentation attack detection.
 */
export function detectVariant() {
  const simd = typeof WebAssembly === "object" && WebAssembly.validate(SIMD_PROBE);
  return simd ? "simd" : "scalar";
}

/** True when the page can run the threaded builds: SharedArrayBuffer under cross-origin isolation. */
export function canUseThreads() {
  return typeof SharedArrayBuffer === "function" && globalThis.crossOriginIsolated === true;
}

/** True when a response carries an error or a negative `metadata.status`. */
export function failed(response) {
  return !!(response && (response.error || (response.metadata && response.metadata.status < 0)));
}

/** The faces of a response's result. */
export const facesOf = (response) => (response && response.result && response.result.faces) || [];

/** A score that is either a number or `{ value }`. */
export const scoreOf = (value) => (typeof value === "number" ? value : value && typeof value.value === "number" ? value.value : null);

async function text(url) {
  const response = await fetch(url);
  if (!response.ok) throw new FaceError(`Could not load ${url} (HTTP ${response.status})`, "asset_missing");
  return (await response.text()).trim();
}

export class FaceEngine {
  /**
   * Starts the engine.
   *
   * - `modelsUrl`: the folder holding `catalog.ixm` and the model files.
   * - `modelFiles`: the model paths to load, relative to `modelsUrl`; every on-device model when omitted.
   * - `grant` or `grantUrl`: the grant JSON shipped with the license.
   * - `license` or `licenseUrl`: the license key, bound to the domains the page is served from.
   * - `wasmUrl`: the folder holding `<variant>/identixia_face.{mjs,wasm}`; defaults to this package's `wasm/` folder.
   * - `variant`: `auto` (default: `simd`, or `scalar` without SIMD), `simd-mt`, `simd`, `mt`, or `scalar`. Threaded builds need COOP and COEP headers.
   * - `threads`: inference threads for the threaded builds (default: up to 4).
   * - `cacheName`: prefix of the Cache Storage buckets for models, or `null` to always download. New models start a new bucket.
   * - `onProgress({ loaded, total, file })`: model download progress.
   */
  static async create(options = {}) {
    const engine = new FaceEngine(options);
    await engine.ready;
    return engine;
  }

  constructor(options) {
    const variant = !options.variant || options.variant === "auto" ? detectVariant() : options.variant;
    const wasmUrl = new URL(options.wasmUrl || new URL("../wasm/", import.meta.url), location.href).href.replace(/\/?$/, "/");
    this.variant = variant;
    this.operations = options.operations || null;
    this.license = null;
    this.gallery = options.gallery === false || typeof indexedDB === "undefined" ? null : new LocalGallery(this, typeof options.gallery === "object" ? options.gallery : {});
    this._next = 1;
    this._pending = new Map();
    this._onProgress = options.onProgress || null;
    this.worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module", name: "identixia-face" });
    this.worker.onmessage = ({ data }) => {
      if (data.progress) { this._onProgress?.(data.progress); return; }
      const pending = this._pending.get(data.id);
      if (!pending) return;
      this._pending.delete(data.id);
      if (data.error) pending.reject(new FaceError(data.error, "engine_error"));
      else pending.resolve({ result: data.result, ms: data.ms });
    };
    this.worker.onerror = (event) => {
      const error = new FaceError(event.message || "The engine worker stopped.", "engine_error");
      for (const pending of this._pending.values()) pending.reject(error);
      this._pending.clear();
    };
    this.ready = (async () => {
      this._siteLicense = String(options.license || (options.licenseUrl ? await text(options.licenseUrl).catch(() => "") : "")).trim();
      const license = savedLicense(this._siteLicense) || this._siteLicense;
      const grant = options.grant ? (typeof options.grant === "string" ? options.grant : JSON.stringify(options.grant)) : await text(options.grantUrl || "grant.json");
      const { result } = await this._post("init", {
        moduleUrl: wasmUrl + variant + "/identixia_face.mjs",
        modelsUrl: new URL(options.modelsUrl || "models/", location.href).href,
        modelFiles: options.modelFiles || null,
        grant, license,
        threads: variant.endsWith("mt") ? options.threads || Math.min(4, navigator.hardwareConcurrency || 2) : 1,
        cacheName: options.cacheName === undefined ? "identixia-models-v3" : options.cacheName,
      });
      this.info = result;
      return this;
    })();
  }

  _post(type, payload) {
    const id = this._next++;
    return new Promise((resolve, reject) => {
      this._pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, type, payload });
    });
  }

  has(operation) {
    return !this.operations || this.operations.includes(operation) || LICENSING.includes(operation);
  }

  allows(operation) {
    if (!this.has(operation)) return false;
    const status = this.license;
    if (!status?.active) return true;
    const denied = status.permissions?.deniedOperations || [];
    if (denied.includes(operation)) return false;
    const allowed = status.permissions?.operations || [];
    return !allowed.length || allowed.includes(operation);
  }

  /** Sends a request as-is and returns the SDK response, with `timing.workerMs`, without checking it. */
  async raw(request) {
    await this.ready;
    if (this.gallery && GALLERY_OPERATIONS.includes(request.operation)) {
      const started = performance.now();
      const response = await this.gallery.handle(request);
      return Object.assign(response, { timing: { workerMs: Math.round((performance.now() - started) * 10) / 10 } });
    }
    const { result, ms } = await this._post("execute", request);
    if (request.operation === "activateLicense" && result?.metadata?.status >= 0 && request.license && typeof localStorage !== "undefined") {
      localStorage.setItem(LICENSE_KEY, String(request.license).trim());
      localStorage.setItem(SITE_KEY, this._siteLicense || "");
    }
    return Object.assign(result, { timing: { ...(result.timing || {}), workerMs: Math.round(ms * 10) / 10 } });
  }

  /** Runs an operation and throws FaceError when the response is an error. */
  async call(operation, body = {}) {
    const response = await this.raw({ schema: "ix.face/1", operation, input: {}, ...body });
    if (failed(response)) {
      const error = typeof response.error === "string" ? { message: response.error } : response.error || {};
      throw new FaceError(error.message || error.code || "The operation failed.", error.code || null, response);
    }
    if (operation === "getLicenseStatus" || operation === "activateLicense") this.license = response.result || null;
    return response;
  }

  /** This page's machine code, which names the domain a license must be issued for. */
  async machineCode() {
    return (await this._post("machineCode")).result;
  }

  async licenseStatus() {
    return (await this.call("getLicenseStatus")).result;
  }

  /** Activates a license key and keeps it for the next visit. */
  async activate(license) {
    return this.call("activateLicense", { license: String(license).trim() });
  }

  /** Forgets the license saved by activate(). */
  static forgetLicense() {
    if (typeof localStorage === "undefined") return;
    localStorage.removeItem(LICENSE_KEY);
    localStorage.removeItem(SITE_KEY);
  }

  terminate() {
    this.worker.terminate();
  }
}

/** An image for a request: a Blob or File, ArrayBuffer, typed array, canvas, or ImageBitmap, encoded as JPEG when needed. */
export async function imageOf(source, quality = 0.92) {
  if (source instanceof ArrayBuffer || ArrayBuffer.isView(source)) {
    return { bytes: new Uint8Array(source.buffer || source, source.byteOffset || 0, source.byteLength) };
  }
  if (source instanceof Blob) return { bytes: new Uint8Array(await source.arrayBuffer()) };
  const canvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(source.width, source.height) : Object.assign(document.createElement("canvas"), { width: source.width, height: source.height });
  canvas.getContext("2d").drawImage(source, 0, 0);
  const blob = canvas.convertToBlob ? await canvas.convertToBlob({ type: "image/jpeg", quality }) : await new Promise((r) => canvas.toBlob(r, "image/jpeg", quality));
  return { bytes: new Uint8Array(await blob.arrayBuffer()) };
}

export { BestShotCapture, FaceTracker, encodeFrame } from "./capture.js";
export { GALLERY_OPERATIONS, LocalGallery } from "./gallery.js";
