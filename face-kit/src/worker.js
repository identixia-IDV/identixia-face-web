// The Identixia engine in a Web Worker: loads the WebAssembly build, puts the models in its in-memory file system,
// and runs ix.face/1 requests off the page's main thread. FaceEngine in index.js is the only client.

const PIPELINES = ["mobile.inspect.v1", "mobile.verify.v1", "mobile.pad.v1", "mobile.capture.v1"];
const ROUTES = {
  compareFaces: "mobile.verify.v1", verifyFace: "mobile.verify.v1", extractFaceTemplate: "mobile.verify.v1",
  detectPresentationAttack: "mobile.pad.v1",
  startSession: "mobile.capture.v1", submitFrame: "mobile.capture.v1", readSessionEvents: "mobile.capture.v1",
  getBestShot: "mobile.capture.v1", finishSession: "mobile.capture.v1", cancelSession: "mobile.capture.v1",
};

// Every on-device model, loaded when the page names none.
const ON_DEVICE_MODELS = [
  "detection/detection-m1.ixm", "detection/detection-m2.ixm", "detection/detection-m3.ixm", "detection/detection-m4.ixm",
  "landmarks/landmarks-m1.ixm", "landmarks/landmarks-m2.ixm",
  "recognition/recognition-m1.ixm", "recognition/recognition-m2.ixm", "recognition/recognition-m3.ixm",
  "attributes/attributes-m1.ixm", "attributes/attributes-m2.ixm", "attributes/attributes-m3.ixm",
  "quality/quality-m1.ixm", "quality/quality-m2.ixm", "quality/quality-m3.ixm", "eyes/eyes-m1.ixm",
  "liveness/liveness-m1.ixm", "liveness/liveness-m2.ixm", "liveness/liveness-m3.ixm", "liveness/liveness-m4.ixm",
];

let M = null;
const contexts = {};

function cString(text) {
  return M.stringToNewUTF8(text);
}

function takeString(pointer) {
  if (!pointer) return "";
  const text = M.UTF8ToString(pointer);
  M._ixw_free(pointer);
  return text;
}

const openCache = async (name) => (name && typeof caches !== "undefined" ? caches.open(name).catch(() => null) : null);

/** A short fingerprint for cache names, not a security check: the SDK authenticates every model file itself. */
function fingerprint(bytes) {
  let a = 0x811c9dc5, b = 0x1000193;
  for (const byte of bytes) {
    a = Math.imul(a ^ byte, 0x01000193) >>> 0;
    b = (Math.imul(b, 31) + byte) >>> 0;
  }
  return `${bytes.length.toString(36)}${a.toString(36)}${b.toString(36)}`;
}

/** The current catalog from the site. The last copy is used only when the site cannot be reached. */
async function fetchCatalog(url, cacheName) {
  const cache = await openCache(cacheName && `${cacheName}-catalogs`);
  let response;
  try {
    response = await fetch(url, { cache: "no-cache" });
  } catch (error) {
    const saved = cache && await cache.match(url);
    if (saved) return new Uint8Array(await saved.arrayBuffer());
    throw new Error(`Could not load ${url} (${error.message})`);
  }
  if (!response.ok) throw new Error(`Could not load ${url} (HTTP ${response.status})`);
  if (cache) await cache.put(url, response.clone()).catch(() => {});
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * The cache for this exact set of models. The catalog lists every model's checksum, so it changes whenever a model
 * does, and a new catalog starts a new cache. Older caches for the same folder are removed.
 */
async function modelCache(root, catalog, cacheName) {
  if (!cacheName || typeof caches === "undefined") return null;
  const folder = `${cacheName}-${fingerprint(new TextEncoder().encode(root))}-`;
  const current = folder + fingerprint(catalog);
  const names = await caches.keys().catch(() => []);
  await Promise.all(names.filter((name) => name === "identixia-models-v2" || (name.startsWith(folder) && name !== current))
    .map((name) => caches.delete(name).catch(() => false)));
  return current;
}

async function fetchCached(url, cacheName) {
  const cache = await openCache(cacheName);
  const hit = cache && await cache.match(url);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const response = await fetch(url, { cache: "no-cache" });
  if (!response.ok) throw new Error(`Could not load ${url} (HTTP ${response.status})`);
  if (cache) await cache.put(url, response.clone()).catch(() => {});
  return new Uint8Array(await response.arrayBuffer());
}

function writeFile(path, bytes) {
  M.FS.mkdirTree(path.slice(0, path.lastIndexOf("/")));
  M.FS.writeFile(path, bytes);
}

async function init({ moduleUrl, modelsUrl, modelFiles, grant, license, threads, cacheName }) {
  const { default: create } = await import(moduleUrl);
  const base = moduleUrl.slice(0, moduleUrl.lastIndexOf("/") + 1);
  M = await create({ locateFile: (file) => base + file, mainScriptUrlOrBlob: moduleUrl });
  const root = modelsUrl.endsWith("/") ? modelsUrl : modelsUrl + "/";
  const catalog = await fetchCatalog(root + "catalog.ixm", cacheName);
  const cache = await modelCache(root, catalog, cacheName);
  writeFile("/identixia/models/catalog.ixm", catalog);
  const files = modelFiles && modelFiles.length ? modelFiles : ON_DEVICE_MODELS;
  let loaded = 0;
  await Promise.all(files.map(async (path) => {
    writeFile("/identixia/models/" + path, await fetchCached(root + path, cache));
    self.postMessage({ progress: { loaded: ++loaded, total: files.length, file: path } });
  }));
  writeFile("/identixia/grant.json", new TextEncoder().encode(grant));
  for (const pipeline of PIPELINES) {
    const config = cString(JSON.stringify({ pipeline, modelRoot: "/identixia/models", licenseRef: "/identixia/grant.json", threads, device: "cpu" }));
    const ctx = M._ixw_open(config);
    M._free(config);
    if (ctx) contexts[pipeline] = ctx;
  }
  if (!Object.keys(contexts).length) throw new Error("The SDK could not open any pipeline. Check the models and grant.");
  let activated = null;
  if (license) {
    const key = cString(license.trim());
    activated = M._ixw_activate(key);
    M._free(key);
  }
  return { abi: M._ixw_abi_version(), pipelines: Object.keys(contexts), activated, files: files.length };
}

function base64Bytes(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Replaces every { base64 } or { bytes } image with { part: name } and collects the bytes, as the native kits do.
function collectParts(request) {
  const parts = new Map();
  const visit = (value, preferred) => {
    if (Array.isArray(value)) return value.map((item) => visit(item, preferred));
    if (!value || typeof value !== "object") return value;
    if (typeof value.base64 === "string" || value.bytes instanceof Uint8Array || value.bytes instanceof ArrayBuffer) {
      const bytes = typeof value.base64 === "string" ? base64Bytes(value.base64) : new Uint8Array(value.bytes);
      let name = preferred || (parts.size === 0 ? "photo" : parts.size === 1 ? "portrait" : `frame${parts.size}`);
      while (parts.has(name)) name += "_";
      parts.set(name, bytes);
      return { part: name };
    }
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (key === "frames" && Array.isArray(item)) out[key] = item.map((frame, i) => visit(frame, `frame${i + 1}`));
      else out[key] = visit(item, key === "probe" ? "photo" : key === "reference" ? "portrait" : preferred);
    }
    return out;
  };
  return { prepared: visit(request, null), parts };
}

function execute(request) {
  const { prepared, parts } = collectParts(request);
  const operation = prepared.operation || "";
  const pipeline = ROUTES[operation] || "mobile.inspect.v1";
  const ctx = contexts[pipeline];
  if (!ctx) return { status: "failed", error: { code: "pipeline_unavailable", message: `The ${pipeline} pipeline is not available.` } };
  const allocated = [];
  const alloc = (size) => { const p = M._malloc(Math.max(size, 1)); allocated.push(p); return p; };
  try {
    const count = parts.size;
    const names = alloc(4 * count), data = alloc(4 * count), lengths = alloc(4 * count);
    let i = 0;
    for (const [name, bytes] of parts) {
      const namePtr = cString(name);
      allocated.push(namePtr);
      const dataPtr = alloc(bytes.length);
      M.HEAPU8.set(bytes, dataPtr);
      M.HEAPU32[(names >> 2) + i] = namePtr;
      M.HEAPU32[(data >> 2) + i] = dataPtr;
      M.HEAPU32[(lengths >> 2) + i] = bytes.length;
      i++;
    }
    const json = cString(JSON.stringify(prepared));
    allocated.push(json);
    return JSON.parse(takeString(M._ixw_execute(ctx, json, count, names, data, lengths)));
  } finally {
    for (const p of allocated) M._free(p);
  }
}

function machineCode() {
  return takeString(M._ixw_machine_code());
}

function activate(license) {
  const key = cString(license.trim());
  try { return M._ixw_activate(key); } finally { M._free(key); }
}

const handlers = { init, execute, machineCode, activate };

self.onmessage = async ({ data }) => {
  const { id, type, payload } = data;
  try {
    if (type !== "init" && !M) throw new Error("The engine is not initialized.");
    const started = performance.now();
    const result = await handlers[type](payload);
    self.postMessage({ id, result, ms: performance.now() - started });
  } catch (error) {
    self.postMessage({ id, error: String(error && error.message || error) });
  }
};
