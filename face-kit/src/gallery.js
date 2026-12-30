// The on-device 1:N gallery for browsers. It answers the ix.face/1 gallery operations from templates kept in IndexedDB,
// sealed with AES-GCM under a WebCrypto key that cannot be exported from this origin.

export const GALLERY_OPERATIONS = ["createGallery", "getGalleryStatus", "enrollFace", "listEnrollments", "removeEnrollment",
  "deleteGallery", "identifyFace", "searchFaces"];
const FORMAT = "mobile.v5";

function request(store, method, ...args) {
  return new Promise((resolve, reject) => {
    const r = store[method](...args);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function openDatabase(name) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name, 1);
    open.onupgradeneeded = () => {
      const db = open.result;
      db.createObjectStore("keys");
      db.createObjectStore("galleries", { keyPath: "galleryId" });
      db.createObjectStore("templates", { keyPath: ["galleryId", "templateId"] }).createIndex("gallery", "galleryId");
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

const ok = (operation, result) => ({ schema: "ix.face/1", operation, status: "succeeded", result, metadata: { status: 0, pipeline: "gallery.local.v1" } });
const fail = (operation, code, message) => ({ schema: "ix.face/1", operation, status: "failed", error: { code, message }, metadata: { status: -1, pipeline: "gallery.local.v1" } });

function bytesOf(image) {
  if (!image) return null;
  if (image.bytes) return new Uint8Array(image.bytes);
  if (typeof image.base64 === "string") return Uint8Array.from(atob(image.base64), (c) => c.charCodeAt(0));
  return null;
}

const toBase64 = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

async function crop(bytes, box, margin = 0.25, maxSide = 320) {
  const image = await createImageBitmap(new Blob([bytes]));
  const grow = Math.max(box.width, box.height) * margin;
  const x = Math.max(0, box.x - grow), y = Math.max(0, box.y - grow);
  const w = Math.min(image.width, box.x + box.width + grow) - x, h = Math.min(image.height, box.y + box.height + grow) - y;
  const scale = Math.max(w, h) > maxSide ? maxSide / Math.max(w, h) : 1;
  const canvas = new OffscreenCanvas(Math.round(w * scale), Math.round(h * scale));
  canvas.getContext("2d").drawImage(image, x, y, w, h, 0, 0, canvas.width, canvas.height);
  image.close();
  return new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 })).arrayBuffer());
}

function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export class LocalGallery {
  constructor(engine, { databaseName = "identixia-gallery" } = {}) {
    this.engine = engine;
    this.db = openDatabase(databaseName);
  }

  async key() {
    const db = await this.db;
    const existing = await request(db.transaction("keys").objectStore("keys"), "get", "gallery");
    if (existing) return existing;
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    await request(db.transaction("keys", "readwrite").objectStore("keys"), "put", key, "gallery");
    return key;
  }

  async seal(value) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await this.key(), new TextEncoder().encode(JSON.stringify(value)));
    return { iv, data };
  }

  async open(sealed) {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.iv }, await this.key(), sealed.data);
    return JSON.parse(new TextDecoder().decode(plain));
  }

  async gallery(galleryId) {
    return request((await this.db).transaction("galleries").objectStore("galleries"), "get", galleryId);
  }

  async records(galleryId) {
    const db = await this.db;
    const rows = await request(db.transaction("templates").objectStore("templates").index("gallery"), "getAll", galleryId);
    return Promise.all(rows.map(async (row) => ({ ...row, ...(await this.open(row.sealed)) })));
  }

  async bump(galleryId) {
    const db = await this.db;
    const store = db.transaction("galleries", "readwrite").objectStore("galleries");
    const g = (await request(store, "get", galleryId)) || { galleryId, revision: 0, createdAt: Date.now() };
    g.revision += 1;
    await request(store, "put", g);
    return g.revision;
  }

  async largestFace(bytes) {
    const r = await this.engine.raw({ schema: "ix.face/1", operation: "detectFaces", input: { image: { bytes } }, options: { faceSelection: "largest" } });
    const faces = (r.result && r.result.faces) || [];
    return faces.reduce((a, f) => (!a || f.boundingBox.width * f.boundingBox.height > a.boundingBox.width * a.boundingBox.height ? f : a), null);
  }

  async template(bytes, role) {
    const r = await this.engine.call("extractFaceTemplate", { input: { subject: { image: { bytes } } }, options: { role, purpose: "identity.gallery" } });
    return r.result.template.values;
  }

  /** Answers a gallery operation, or returns null for any other operation. */
  async handle(req) {
    const op = req.operation, input = req.input || {}, options = req.options || {};
    if (!GALLERY_OPERATIONS.includes(op)) return null;
    const galleryId = String(input.galleryId || "default");
    try {
      const db = await this.db;
      const existing = await this.gallery(galleryId);
      if (op === "createGallery") {
        if (!existing) await request(db.transaction("galleries", "readwrite").objectStore("galleries"), "put", { galleryId, revision: 0, createdAt: Date.now() });
        return ok(op, { galleryId, created: !existing });
      }
      if (!existing) return fail(op, "not_found", `Gallery ${galleryId} does not exist.`);
      if (op === "getGalleryStatus") {
        const count = (await request(db.transaction("templates").objectStore("templates").index("gallery"), "count", galleryId));
        return ok(op, { galleryId, count, revision: existing.revision, formatId: FORMAT, location: "this browser · encrypted" });
      }
      if (op === "listEnrollments") {
        const items = (await this.records(galleryId)).sort((a, b) => a.enrolledAt - b.enrolledAt).slice(0, options.limit || input.limit || 1000)
          .map(({ templateId, subjectId, enrolledAt }) => ({ templateId, subjectId, enrolledAt: new Date(enrolledAt).toISOString(), formatId: FORMAT }));
        return ok(op, { galleryId, items, count: items.length });
      }
      if (op === "removeEnrollment") {
        await request(db.transaction("templates", "readwrite").objectStore("templates"), "delete", [galleryId, String(input.templateId)]);
        return ok(op, { galleryId, templateId: input.templateId, removed: true, revision: await this.bump(galleryId) });
      }
      if (op === "deleteGallery") {
        if (input.confirmId !== galleryId) return fail(op, "argument", "confirmId must repeat the galleryId.");
        const tx = db.transaction(["galleries", "templates"], "readwrite");
        const keys = await request(tx.objectStore("templates").index("gallery"), "getAllKeys", galleryId);
        await Promise.all(keys.map((k) => request(tx.objectStore("templates"), "delete", k)));
        await request(tx.objectStore("galleries"), "delete", galleryId);
        return ok(op, { galleryId, deleted: true });
      }
      if (op === "enrollFace") {
        const bytes = bytesOf(input.source && input.source.subject && input.source.subject.image);
        if (!bytes) return fail(op, "argument", "input.source.subject.image is missing.");
        const face = await this.largestFace(bytes);
        if (!face) return fail(op, "no_face", "No face in the enrollment photo.");
        if (this.engine.has("assessFaceQuality")) {
          const quality = await this.engine.call("assessFaceQuality", { input: { image: { bytes } }, options: { faceSelection: "largest" }, fields: ["faces.quality.bestShot"] });
          const score = quality?.result?.faces?.[0]?.quality?.bestShot;
          const value = typeof score === "number" ? score : score?.value;
          const minimum = Number(globalThis.ixBestShot ?? 0.7);
          if (Number.isFinite(value) && value < minimum) return fail(op, "quality", `Best shot ${(value * 100).toFixed(1)}% is below the ${(minimum * 100).toFixed(1)}% threshold.`);
        }
        const faceCrop = await crop(bytes, face.boundingBox);
        const values = await this.template(faceCrop, "enrollment");
        const templateId = "t_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
        const subjectId = String(input.subjectId || templateId);
        const sealed = await this.seal({ subjectId, values, crop: toBase64(faceCrop) });
        await request(db.transaction("templates", "readwrite").objectStore("templates"), "put", { galleryId, templateId, enrolledAt: Date.now(), sealed });
        return ok(op, { galleryId, templateId, subjectId, revision: await this.bump(galleryId), formatId: FORMAT });
      }
      // identifyFace and searchFaces: every face in the probe, ranked by template, scored by the SDK's calibrated matcher.
      const bytes = bytesOf(input.probe && input.probe.subject && input.probe.subject.image);
      if (!bytes) return fail(op, "argument", "input.probe.subject.image is missing.");
      const records = await this.records(galleryId);
      if (!records.length) return fail(op, "gallery_empty", "The gallery is empty. Enroll people first.");
      const detected = await this.engine.call("detectFaces", { input: { image: { bytes } }, options: { maxFaces: options.maxFaces || 10 } });
      const topK = Math.max(1, Math.min(50, options.topK || 5)), threshold = options.threshold ?? 0.7;
      const faces = [];
      for (const [i, face] of (detected.result.faces || []).entries()) {
        const probeCrop = await crop(bytes, face.boundingBox);
        const probe = await this.template(probeCrop, "probe");
        const ranked = records.map((r) => ({ r, c: cosine(probe, r.values) })).sort((a, b) => b.c - a.c).slice(0, topK);
        const candidates = [];
        for (const { r } of ranked) {
          const s = await this.engine.call("compareFaces", { input: { probe: { subject: { image: { bytes: probeCrop } } }, reference: { subject: { image: { base64: r.crop } } } }, options: { faceSelection: "largest" } });
          const value = s.result.similarityScore.value;
          candidates.push({ subjectId: r.subjectId, templateId: r.templateId, similarityScore: s.result.similarityScore, match: value >= threshold });
        }
        candidates.sort((a, b) => b.similarityScore.value - a.similarityScore.value);
        faces.push({ faceId: face.faceId || `f${i + 1}`, boundingBox: face.boundingBox, candidates });
      }
      return ok(op, { galleryId, revision: existing.revision, faces });
    } catch (error) {
      return fail(op, error.code || "gallery_error", error.message || String(error));
    }
  }
}
