# @identixia/face-kit

The Identixia Face SDK for browsers. Face detection, quality, head pose, landmarks, attributes, age, 1:1
verification, 1:N identification, passive liveness, and capture sessions run on the user's device in
WebAssembly, on a Web Worker, so no image leaves the browser and the page stays responsive.

## Install

```bash
npm install @identixia/face-kit
```

Serve these with your app:

- `node_modules/@identixia/face-kit/wasm/` (the four engine builds; bundlers that understand
  `new URL(..., import.meta.url)` copy them for you, otherwise copy the folder and pass `wasmUrl`)
- the Identixia models your license covers, with `catalog.ixm`. Download the raw files from
  `https://downloads.identixia.com/facesdk/2.0.4/models/`, then serve the edition you licensed
  from your own site
- `grant.json` and your license key

## Use

```js
import { FaceEngine } from "@identixia/face-kit";

const engine = await FaceEngine.create({
  modelsUrl: "/identixia/models/",
  grantUrl: "/identixia/grant.json",
  licenseUrl: "/identixia/license.txt",
  onProgress: ({ loaded, total }) => console.log(`models ${loaded}/${total}`),
});

const photo = { bytes: new Uint8Array(await file.arrayBuffer()) };   // or { base64 }
const faces = await engine.call("detectFaces", { input: { image: photo } });
const match = await engine.call("verifyFace", {
  input: { probe: { subject: { image: photo } }, reference: { subject: { image: idPhoto } } },
  options: { threshold: 0.7 },
});
console.log(match.result.decision.verdict, match.result.similarityScore.value);
```

Every operation takes the same `ix.face/1` request as the Identixia server and the mobile kits, so code and
results carry over between platforms. `call` throws `FaceError` (with `code` and `response`) on failure;
`raw` returns the response as is.

## Builds

| Build | Needs | Use |
|---|---|---|
| `simd` | WebAssembly SIMD (every current browser) | Default |
| `scalar` | WebAssembly | Default where SIMD is missing |
| `simd-mt` | SIMD, SharedArrayBuffer, cross-origin isolation | Opt-in, for heavy presentation attack checks |
| `mt` | SharedArrayBuffer, cross-origin isolation | Opt-in, without SIMD |

Every build runs the models through XNNPACK. Measured in Chrome on an Apple M2 Pro Mac (10 cores), median of
five runs on a 637 × 796 JPEG portrait with one face:

| Operation | `scalar` | `simd` | `simd-mt` |
|---|---|---|---|
| `detectFaces` | 31 ms | 19 ms | 20 ms |
| `extractFaceTemplate` | 84 ms | 33 ms | 33 ms |
| `compareFaces` (two photos) | 162 ms | 60 ms | 60 ms |
| `detectPresentationAttack` | 1476 ms | 505 ms | 345 ms |
| `submitFrame` (capture session) | 31 ms | 19 ms | 19 ms |

Threads help only the presentation attack models, so the threaded builds are opt-in: they need the page to send
`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, and start a pool of
workers when the engine loads.

`detectVariant()` reports the automatic choice, `canUseThreads()` whether a threaded build can run here, and
`variant` picks one.

## Gallery

`identifyFace`, `enrollFace`, `listEnrollments`, `removeEnrollment`, `getGalleryStatus`, `createGallery`, and
`deleteGallery` work on a gallery kept in IndexedDB. Templates and face crops are sealed with AES-256-GCM
under a WebCrypto key that cannot be exported. Pass `gallery: false` to use your server's gallery instead.

## Capture

`BestShotCapture` and `FaceTracker` follow faces across video frames and pick the best frame, the same logic
as the Android and iOS kits. `@identixia/face-ui` wraps them in a camera element.

## Licensing

Browser licenses are bound to domains. `await engine.machineCode()` returns a code that names the page's
host; send it to Identixia to get a key for `app.example.com` or `*.example.com`. The SDK refuses a key for
another domain, platform, or device, and a key that was changed or has expired. `engine.activate(key)` keeps
an activated key in local storage for the next visit. If the site later ships a different key, the site's key is used.

Models are cached in the browser per release: when `catalog.ixm` on your site changes, the new models are downloaded and
the old ones are removed.

See the Identixia Face SDK documentation for every operation, option, and result field.
