# @identixia/face-ui

Camera-only automatic face capture for browsers, as a custom element on top of `@identixia/face-kit`.

```bash
npm install @identixia/face-kit @identixia/face-ui
```

```html
<identixia-face-capture id="camera" quality="0.6" seconds="8"></identixia-face-capture>
<script type="module">
  import { FaceEngine } from "@identixia/face-kit";
  import "@identixia/face-ui";

  const camera = document.getElementById("camera");
  camera.engine = await FaceEngine.create({ modelsUrl: "/identixia/models/", grantUrl: "/identixia/grant.json", licenseUrl: "/identixia/license.txt" });
  camera.addEventListener("hint", (e) => (prompt.textContent = e.detail.hint));
  camera.addEventListener("capture", (e) => upload(e.detail.face));   // a JPEG Blob of the face
  camera.start();
</script>
```

The element shows the camera and nothing else. It captures when a single face fills enough of the frame,
looks straight ahead, and reaches the best-shot score; after `seconds` it uses the best frame so far.

| Attribute | Default | Meaning |
|---|---|---|
| `quality` | 0.6 | best-shot score that triggers the capture |
| `seconds` | 8 | longest wait before the best frame so far is used |
| `back` | off | use the rear camera |
| `max-side` | 640 | longest side of the frames analyzed |

Events: `hint` (`{ hint, progress }`) for your own prompts, `capture` (`{ blob, face, frame, box, score }`),
and `error`. Style the frame with `--identixia-radius`.

The page must be served over HTTPS (or `localhost`) for camera access.
