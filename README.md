# Identixia FaceSDK for browsers

Browser Face SDK for face recognition and liveness detection using WebAssembly, with JavaScript and TypeScript packages.

<!-- identixia-sample-links -->
See the [Identixia Face SDK sample apps](https://github.com/identixia-IDV/identixia-face-samples) for platform examples and [release downloads](https://github.com/identixia-IDV/identixia-face-samples/releases).

WebAssembly face recognition, face detection, and liveness detection.

```bash
npm install @identixia/face-kit @identixia/face-ui
```

The npm packages contain the four WebAssembly builds. They do not contain models.

Download the mobile models your license covers, with `catalog.ixm`, from Identixia or from:

```
https://downloads.identixia.com/facesdk/2.0.4/models/
```

Then serve those files from your own site, for example `/identixia/models/`. Also serve `grant.json` and `license.txt`. Browser licenses are bound to the site domain.

| Type | Models |
|---|---|
| Full | 20 mobile models, 39.7 MB |
| Liveness | 15 mobile models, 24.0 MB |
| Recognition | 16 mobile models, 25.7 MB |
