"""
Vehicle cut-out on a GPU (Modal), for Our Studio of the dealer platform.

The three models of backend/src/media run here instead of on the API server:
  isnet     ISNet "general use"   where is the vehicle?
  sam       EfficientSAM-Ti       WHICH car is it (cars parked behind), and the ground around an open door
  birefnet  BiRefNet-lite         the fine edge
They only answer with masks. Putting the masks together stays in own-studio.service.ts, so the pictures are the same as
with the models on the server, and the server can take over at any time.

POST /  (header X-Cutout-Key), multipart form:
  image=<photo>                      -> image/png, the vehicle with a transparent background (BiRefNet alone; for tests)
  image=<photo>, /?format=mask       -> image/png, only the gray mask, 1024 x 1024 as the model makes it: stretch it to the
                                        photo's size (header X-Cutout-Size). The same as a form field: format=mask
  jobs=<json> and its image files    -> {"results": [...], "ms": n}, one result per job (used by gpu-cutout.service.ts):
    {"model": "isnet"|"birefnet", "image": "<field>"}                 1024 x 1024 picture
    {"model": "sam_vehicle", "image": "<field>", "box": [x0,y0,x1,y1], "others": [[x0,y0,x1,y1], ...]}
        others = boxes of other vehicles right behind or beside it; the result then has a second mask, "others"
    {"model": "sam_ground", "image": "<field>", "car": "<field>"}     car = the fine mask, same size
    a result is {"mask": "<base64 PNG>"} or {"mask": null} (nothing found)

Deploy:  modal deploy modal_cutout.py      (birefnet-lite-graph.onnx must be next to this file)
Secret:  modal secret create gpu-cutout GPU_CUTOUT_KEY=...
Options, read while deploying:  CUTOUT_KEEP_WARM_S=600 CUTOUT_GPUS=L4,A10 modal deploy modal_cutout.py
"""

import base64
import hmac
import io
import json
import os
import time
from pathlib import Path

import modal

MODELS = os.environ.get("CUTOUT_MODELS", "/models")
GRAPH = "birefnet-lite-graph.onnx"
SIDE = 1024

# Tried in this order: when Modal has no L4 free, the next one is used instead of waiting in line. All run the same models.
GPUS = [g.strip() for g in os.environ.get("CUTOUT_GPUS", "L4,A10,T4").split(",") if g.strip()]
# The GPU stays ready this long after the last photo. This time is billed too: 300 s cost about $0.08 on an L4.
KEEP_WARM_S = min(1200, max(60, int(os.environ.get("CUTOUT_KEEP_WARM_S", "300"))))

MAX_BYTES = 40 * 1024 * 1024
MAX_PIXELS = 50_000_000

REMBG = "https://github.com/danielgatis/rembg/releases/download/v0.0.0/"
SAM = "https://raw.githubusercontent.com/yformer/EfficientSAM/main/weights/"
FILES = {
    "isnet-general-use.onnx": (REMBG + "isnet-general-use.onnx", "60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a"),
    "efficient_sam_vitt_encoder.onnx": (SAM + "efficient_sam_vitt_encoder.onnx", "84ed466ffcc5c1f8d08409bc34a23bb364ab2c15e402cb12d4335a42be0e0951"),
    "efficient_sam_vitt_decoder.onnx": (SAM + "efficient_sam_vitt_decoder.onnx", "a62f8fa5ea080447c0689418d69e58f1e83e0b7adf9c142e2bd9bcc8045c0b11"),
    "birefnet-lite.onnx": (REMBG + "BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx", "5600024376f572a557870a5eb0afb1e5961636bef4e1e22132025467d0f03333"),
}

image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("curl", "ca-certificates")
    # all three models are ONNX files: no torch. The CUDA libraries come with the [cuda,cudnn] extras.
    .pip_install("onnxruntime-gpu[cuda,cudnn]==1.23.2", "numpy>=2,<3", "pillow>=11", "fastapi>=0.115", "python-multipart>=0.0.18")
    # the weights are part of the image, checked while it is built
    .run_commands(
        "mkdir -p /models",
        *[f"curl -fsSL --retry 3 -o /models/{n} '{url}' && echo '{sha}  /models/{n}' | sha256sum -c -" for n, (url, sha) in FILES.items()],
    )
    .add_local_file(Path(__file__).parent / GRAPH, f"/models/{GRAPH}", copy=True)
)

app = modal.App("vehicle-cutout", image=image)


class Models:
    """the three models, loaded once"""

    def __init__(self, folder: str, gpu: bool = True):
        import numpy as np
        import onnxruntime as ort

        ort.set_default_logger_severity(3)
        providers: list = ["CPUExecutionProvider"]
        if gpu:
            ort.preload_dlls()
            providers = [("CUDAExecutionProvider", {"cudnn_conv_algo_search": "HEURISTIC", "arena_extend_strategy": "kSameAsRequested"}), "CPUExecutionProvider"]

        def load(name: str):
            s = ort.InferenceSession(f"{folder}/{name}", providers=providers)
            # onnxruntime goes on with the CPU by itself when CUDA does not work: slow and expensive here, so stop instead
            if gpu and s.get_providers()[0] != "CUDAExecutionProvider":
                raise RuntimeError("the GPU could not be used")
            return s

        self.isnet_s = load("isnet-general-use.onnx")
        self.birefnet_s = load(GRAPH)
        self.encoder = load("efficient_sam_vitt_encoder.onnx")
        self.decoder = load("efficient_sam_vitt_decoder.onnx")
        if gpu:  # the first run is slow: before the first photo, not during it
            blank = np.zeros((SIDE, SIDE, 3), np.uint8)
            self.isnet(blank)
            self.birefnet(blank)

    # same pre- and post-processing as photo-enhancer.service.ts (predictMask) and scripts/cutout-worker.mjs
    def isnet(self, px):
        import numpy as np

        if px.shape != (SIDE, SIDE, 3):
            raise ValueError("isnet needs a 1024 x 1024 picture")
        x = px.astype(np.float32) / max(1, int(px.max())) - np.array([0.485, 0.456, 0.406], np.float32)
        y = self.isnet_s.run([self.isnet_s.get_outputs()[0].name], {self.isnet_s.get_inputs()[0].name: x.transpose(2, 0, 1)[None]})[0].reshape(SIDE, SIDE)
        lo, hi = float(y.min()), float(y.max())
        return byte((y - lo) / (hi - lo)) if hi - lo > 1e-6 else None

    def birefnet(self, px):
        import numpy as np

        if px.shape != (SIDE, SIDE, 3):
            raise ValueError("birefnet needs a 1024 x 1024 picture")
        x = (px.astype(np.float32) / 255 - np.array([0.485, 0.456, 0.406], np.float32)) / np.array([0.229, 0.224, 0.225], np.float32)
        y = self.birefnet_s.run([self.birefnet_s.get_outputs()[0].name], {self.birefnet_s.get_inputs()[0].name: x.transpose(2, 0, 1)[None]})[0].reshape(SIDE, SIDE)
        if not np.isfinite(y).all():
            raise RuntimeError("birefnet gave no usable mask")
        return byte(1 / (1 + np.exp(-y)))

    def asker(self, px):
        """vehicle-finder.service.ts, run(): ask(prompt) gives three answers (soft mask, score, area)"""
        import numpy as np

        h, w = px.shape[:2]
        if max(h, w) > SIDE or min(h, w) < 16:
            raise ValueError("wrong picture size for sam")
        chw = (px.astype(np.float32) / 255).transpose(2, 0, 1)[None]
        embedding = self.encoder.run(None, {self.encoder.get_inputs()[0].name: chw})[0]
        names = [o.name for o in self.decoder.get_outputs()[:2]]

        def ask(prompt):
            logits, scores = self.decoder.run(
                names,
                {
                    "image_embeddings": embedding,
                    "batched_point_coords": np.array([[[p[0], p[1]] for p in prompt]], np.float32)[None],
                    "batched_point_labels": np.array([[p[2] for p in prompt]], np.float32)[None],
                    "orig_im_size": np.array([h, w], np.int64),
                },
            )
            soft = 1 / (1 + np.exp(-np.clip(logits.reshape(-1, h, w), -12, 12)))
            return [Answer(s, float(q)) for s, q in zip(soft, scores.reshape(-1))]

        return ask

    # vehicle-finder.service.ts, vehicle()
    def sam_vehicle(self, px, box, ask):
        import numpy as np

        h, w = px.shape[:2]
        frame = corners(box)
        first = ask(frame)
        if best(first).score < 0.8:
            return None
        tight = body_box(best(first).soft, w, h)
        if tight:
            again = ask(corners(tight))
            if best(again).score >= 0.8:
                frame, first = corners(tight), again
        good = [a for a in first if a.score >= 0.8]
        points = inner(good, w, h)
        everyone = [a for a in [*good, *ask([*frame, *points]), *ask(points)] if a.score >= 0.8] if points else good
        middle = sorted(a.area for a in everyone)[len(everyone) // 2]
        votes = [a.soft for a in everyone if middle * 0.6 < a.area < middle * 1.6]
        return byte(np.mean(votes, axis=0)) if votes else None

    # vehicle-finder.service.ts, others()
    def sam_others(self, px, boxes, ask):
        import numpy as np

        found = []
        for x0, y0, x1, y1 in boxes:
            top, most = None, 0.0
            for cut in (0, 0.15, 0.35):
                b = (x0, y0, x1, y0 + (y1 - y0) * (1 - cut))
                for a in ask([*corners(b), ((x0 + x1) / 2, y0 + (b[3] - y0) * 0.45, 1)]):
                    fit = fits(a, b) if a.score >= 0.7 else 0
                    if fit >= 0.5 and fit * a.score > most:
                        top, most = a, fit * a.score
            if top:
                found.append(top.soft)
        return byte(np.max(found, axis=0)) if found else None

    # vehicle-finder.service.ts, ground()
    def sam_ground(self, px, car):
        import numpy as np

        h, w = px.shape[:2]
        n = w * h
        if car.shape != (h, w):
            raise ValueError("the mask and the picture have different sizes")
        edge = int(np.floor(w * 0.015 + 0.5))
        free = car < 40
        free[:edge] = free[h - edge :] = False
        free[:, :edge] = free[:, w - edge :] = False
        away = dist_inside(free)
        yy, xx = np.mgrid[0:h, 0:w]
        spots = []
        while len(spots) < 12:
            d = away.copy()
            for x, y, _ in spots:
                d[np.hypot(xx - x, yy - y) < w * 0.12] = 0
            i = int(d.argmax())
            if d.flat[i] <= w * 0.02:
                break
            spots.append((i % w, i // w, 1))
        if not spots:
            return None
        ask = self.asker(px)
        found = []
        for p in spots:
            a = [q for q in ask([p]) if q.score >= 0.68 and q.area > n * 0.01 and np.count_nonzero(q.on & (car >= 128)) < q.area * 0.03]
            if a:
                top = best(a)
                found.append((top, px[top.on].mean(axis=0), p[1]))
        low = [f for f in found if f[2] > h * 0.6]
        if not low:
            return None
        main = max(low, key=lambda f: f[0].score)
        return byte(np.max([f[0].soft for f in found if np.abs(f[1] - main[1]).sum() < 75], axis=0))


class Answer:
    def __init__(self, soft, score):
        self.soft, self.score, self.on = soft, score, soft >= 0.5
        self.area = int(self.on.sum())


def byte(v):
    import numpy as np

    return np.clip(np.floor(v * 255 + 0.5), 0, 255).astype(np.uint8)


def best(answers):
    return max(answers, key=lambda a: a.score)


def fits(a, b):
    """how well the box around an answer and the box it was asked with cover each other, 0 ... 1"""
    import numpy as np

    if not a.area:
        return 0
    ys, xs = np.flatnonzero(a.on.any(axis=1)), np.flatnonzero(a.on.any(axis=0))
    x0, y0, x1, y1 = int(xs[0]), int(ys[0]), int(xs[-1]), int(ys[-1])
    both = max(0, min(b[2], x1) - max(b[0], x0)) * max(0, min(b[3], y1) - max(b[1], y0))
    return both / ((b[2] - b[0]) * (b[3] - b[1]) + (x1 - x0) * (y1 - y0) - both)


def corners(b):
    return [(b[0], b[1], 2), (b[2], b[3], 3)]


def dist_inside(m):
    """photo-enhancer.service.ts, distInside(): distance of every pixel of m to its edge (steps of 1 and sqrt 2)"""
    import numpy as np

    h, w = m.shape
    d = np.where(m, 1e9, 0.0)
    x = np.arange(w, dtype=np.float64)
    r2 = 2**0.5
    for flip in (False, True):
        v = d[::-1, ::-1] if flip else d
        for y in range(h):
            row = v[y]
            if y:
                up = v[y - 1]
                np.minimum(row, up + 1, out=row)
                np.minimum(row[1:], up[:-1] + r2, out=row[1:])
                np.minimum(row[:-1], up[1:] + r2, out=row[:-1])
            row[:] = np.minimum.accumulate(row - x) + x
    return d


def largest(m):
    """the largest connected part of m (4 neighbours), or None"""
    import numpy as np

    h, w = m.shape
    # runs of every row, joined with the runs they touch in the row above
    parent: list = []

    def root(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    runs, above = [], []
    for y in range(h):
        edges = np.flatnonzero(np.diff(np.concatenate(([0], m[y].astype(np.int8), [0]))))
        row = []
        for x0, x1 in zip(edges[::2].tolist(), edges[1::2].tolist()):
            i = len(parent)
            parent.append(i)
            for a0, a1, j in above:
                if a0 < x1 and x0 < a1:
                    p, q = root(i), root(j)
                    parent[max(p, q)] = min(p, q)
            row.append((x0, x1, i))
            runs.append((y, x0, x1, i))
        above = row
    if not runs:
        return None
    area: dict = {}
    for _, x0, x1, i in runs:
        area[root(i)] = area.get(root(i), 0) + x1 - x0
    main = max(area, key=lambda k: (area[k], -k))
    out = np.zeros((h, w), bool)
    for y, x0, x1, i in runs:
        if root(i) == main:
            out[y, x0:x1] = True
    return out


def body_box(soft, w, h):
    import numpy as np

    r = max(3, w * 0.012)
    main = largest(dist_inside(soft >= 0.5) > r)
    if main is None:
        return None
    ys, xs = np.flatnonzero(main.any(axis=1)), np.flatnonzero(main.any(axis=0))
    return [max(0, xs[0] - r), max(0, ys[0] - r), min(w, xs[-1] + 1 + r), min(h, ys[-1] + 1 + r)]


def inner(answers, w, h):
    import numpy as np

    common = np.logical_and.reduce([a.on for a in answers])
    main = largest(common)
    if main is None:
        return []
    xs = np.flatnonzero(main.any(axis=0))
    width = xs[-1] - xs[0] + 1
    d = np.where(main, dist_inside(common), 0)
    yy, xx = np.mgrid[0:h, 0:w]
    out: list = []
    while len(out) < 3:
        i = int(d.argmax())
        if d.flat[i] <= width * 0.03:
            break
        out.append((i % w, i // w, 1))
        d[np.hypot(xx - i % w, yy - i // w) < width * 0.22] = 0
    return out


def decode(data: bytes, mode: str):
    import numpy as np
    from PIL import Image

    return np.array(Image.open(io.BytesIO(data)).convert(mode))


def png(picture, level: int = 1) -> bytes:
    from PIL import Image

    out = io.BytesIO()
    Image.fromarray(picture).save(out, "PNG", compress_level=level)
    return out.getvalue()


def cut_out(models: Models, data: bytes, only_mask: bool = False) -> tuple[bytes, int, int]:
    """a photo as it was uploaded -> PNG with a transparent background, or only the mask"""
    import numpy as np
    from PIL import Image, ImageOps

    photo = ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("RGB")
    mask = models.birefnet(np.array(photo.resize((SIDE, SIDE), Image.Resampling.BICUBIC)))
    if only_mask:
        return png(mask, 6), *photo.size
    photo.putalpha(Image.fromarray(mask).resize(photo.size, Image.Resampling.BICUBIC))
    return png(np.array(photo)), *photo.size


def run_jobs(models: Models, jobs: list, files: dict) -> list:
    def b64(m):
        return None if m is None else base64.b64encode(png(m, 6)).decode()

    out = []
    for j in jobs:
        model = j.get("model")
        more = {}
        px = decode(files[j["image"]], "RGB")
        if model == "isnet":
            m = models.isnet(px)
        elif model == "birefnet":
            m = models.birefnet(px)
        elif model == "sam_vehicle":
            ask = models.asker(px)
            m = models.sam_vehicle(px, [float(v) for v in j["box"]], ask)
            boxes = [[float(v) for v in b] for b in (j.get("others") or [])[:4]]
            if any(len(b) != 4 or b[2] <= b[0] or b[3] <= b[1] for b in boxes):
                raise ValueError("others must be boxes")
            if boxes:
                more["others"] = b64(models.sam_others(px, boxes, ask))
        elif model == "sam_ground":
            m = models.sam_ground(px, decode(files[j["car"]], "L"))
        else:
            raise ValueError("unknown model")
        out.append({"mask": b64(m), **more})
    return out


def web_app(models: Models, key: str):
    from fastapi import FastAPI, Request
    from fastapi.concurrency import run_in_threadpool
    from fastapi.responses import JSONResponse, Response
    from PIL import Image

    if len(key) < 16:
        raise RuntimeError("GPU_CUTOUT_KEY is missing or too short in the Modal secret gpu-cutout")
    Image.MAX_IMAGE_PIXELS = MAX_PIXELS
    api = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @api.post("/")
    async def cutout(request: Request):
        # before anything of the request is read
        if not hmac.compare_digest(request.headers.get("x-cutout-key", "").encode(), key.encode()):
            return JSONResponse({"error": "wrong or missing X-Cutout-Key"}, 401)
        if int(request.headers.get("content-length") or 0) > MAX_BYTES:
            return JSONResponse({"error": "too large"}, 413)
        t0 = time.perf_counter()
        try:
            form = await request.form(max_files=8, max_fields=8)
            files = {k: await v.read() for k, v in form.items() if hasattr(v, "read")}
            jobs = form.get("jobs")
            if jobs is not None:
                jobs = json.loads(jobs)
                if not isinstance(jobs, list) or not 1 <= len(jobs) <= 6:
                    raise ValueError("jobs must be a list of 1 to 6")
                results = await run_in_threadpool(run_jobs, models, jobs, files)
                return {"results": results, "ms": round((time.perf_counter() - t0) * 1000)}
            if "image" not in files:
                raise ValueError("send the photo as the form field: image")
            kind = request.query_params.get("format") or form.get("format") or "rgba"
            if kind not in ("rgba", "mask"):
                raise ValueError("format must be rgba or mask")
            data, w, h = await run_in_threadpool(cut_out, models, files["image"], kind == "mask")
            ms = round((time.perf_counter() - t0) * 1000)
            return Response(data, media_type="image/png", headers={"X-Cutout-Ms": str(ms), "X-Cutout-Size": f"{w}x{h}"})
        except (ValueError, KeyError, TypeError, OSError, AttributeError, Image.DecompressionBombError) as e:
            return JSONResponse({"error": f"bad request: {type(e).__name__}: {str(e)[:200]}"}, 400)
        except Exception as e:  # noqa: BLE001 - the API server takes over with its own models
            print(f"cut-out failed: {type(e).__name__}: {e}")
            return JSONResponse({"error": "the cut-out failed"}, 500)

    return api


@app.cls(
    gpu=GPUS,
    # no region on purpose: Modal may then use every region. Naming some makes the choice smaller and costs more
    cpu=2.0,
    memory=8192,
    secrets=[modal.Secret.from_name("gpu-cutout", required_keys=["GPU_CUTOUT_KEY"])],
    min_containers=0,  # nothing runs, nothing is billed, when no photos are made
    max_containers=1,  # never two GPUs at once: more photos wait in line (the API sends one at a time anyway)
    scaledown_window=KEEP_WARM_S,
    timeout=60,
    startup_timeout=240,
)
class Cutout:
    @modal.enter()
    def load(self):
        t0 = time.perf_counter()
        self.models = Models(MODELS)
        print(f"3 models ready on the GPU in {time.perf_counter() - t0:.1f} s")

    @modal.asgi_app()
    def web(self):
        return web_app(self.models, os.environ.get("GPU_CUTOUT_KEY", ""))
