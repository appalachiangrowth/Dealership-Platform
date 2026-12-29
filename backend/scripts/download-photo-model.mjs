#!/usr/bin/env node
/**
 * Downloads the models for vehicle photos into backend/models/ (each once; files already in place are kept).
 *   npm run photo-model
 *  - isnet-general-use.onnx (~170 MB): background removal (Photo Studio, "Auto White Studio Background", Our Studio).
 *    ISNet "general use" (DIS), Apache-2.0, the same file the open-source rembg project uses.
 *    Other location: PHOTO_MODEL_PATH=/path/to/file.onnx npm run photo-model   (and the same variable in .env)
 *  - efficient_sam_vitt_*.onnx (~41 MB together): tells the vehicle from the cars behind it (Our Studio only).
 *    EfficientSAM, Apache-2.0.
 *  - birefnet-lite.onnx (~214 MB) and birefnet-lite-graph.onnx (from this repo): the fine cut-out (Our Studio only).
 *    BiRefNet, MIT, the same file the open-source rembg project uses. See src/media/fine-cutout.service.ts.
 * Every file is checked before it is put in place, so a broken download is never used.
 */
import { createHash } from 'crypto';
import { copyFileSync, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync } from 'fs';
import { dirname, isAbsolute, join } from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';

const abs = (p) => (isAbsolute(p) ? p : join(process.cwd(), p));
const SAM = 'https://raw.githubusercontent.com/yformer/EfficientSAM/main/weights/';
const FILES = [
  {
    url: 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/isnet-general-use.onnx',
    to: abs(process.env.PHOTO_MODEL_PATH || join('models', 'isnet-general-use.onnx')),
    algo: 'md5',
    sum: 'fc16ebd8b0c10d971d3513d564d01e29',
  },
  { url: `${SAM}efficient_sam_vitt_encoder.onnx`, to: abs(join('models', 'efficient_sam_vitt_encoder.onnx')), algo: 'sha256', sum: '84ed466ffcc5c1f8d08409bc34a23bb364ab2c15e402cb12d4335a42be0e0951' },
  { url: `${SAM}efficient_sam_vitt_decoder.onnx`, to: abs(join('models', 'efficient_sam_vitt_decoder.onnx')), algo: 'sha256', sum: 'a62f8fa5ea080447c0689418d69e58f1e83e0b7adf9c142e2bd9bcc8045c0b11' },
  {
    url: 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx',
    to: abs(join('models', 'birefnet-lite.onnx')),
    algo: 'sha256',
    sum: '5600024376f572a557870a5eb0afb1e5961636bef4e1e22132025467d0f03333',
  },
];
const hash = (file, algo) => createHash(algo).update(readFileSync(file)).digest('hex');

let failed = false;
for (const f of FILES) {
  if (existsSync(f.to) && hash(f.to, f.algo) === f.sum) {
    console.log(`✔ already in place: ${f.to}`);
    continue;
  }
  mkdirSync(dirname(f.to), { recursive: true });
  const tmp = `${f.to}.download`;
  console.log(`Downloading ${f.url}\n  to ${f.to}`);
  try {
    const res = await fetch(f.url, { redirect: 'follow' });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    await pipeline(Readable.fromWeb(res.body), createWriteStream(tmp));
    const sum = hash(tmp, f.algo);
    if (sum !== f.sum) {
      unlinkSync(tmp);
      throw new Error(`not the expected file (${f.algo} ${sum}), nothing was changed`);
    }
    renameSync(tmp, f.to);
    console.log(`✔ ready (${Math.round(statSync(f.to).size / 1048576)} MB)`);
  } catch (e) {
    failed = true;
    console.error(`✖ download failed: ${e.message}. Try again.`);
  }
}
// the low-memory version of BiRefNet: a small file that reads its weights out of the one above
copyFileSync(abs(join('assets', 'photo-models', 'birefnet-lite-graph.onnx')), abs(join('models', 'birefnet-lite-graph.onnx')));

if (failed) process.exit(1);
console.log('Restart the API: pm2 reload dealer-platform-backend');
