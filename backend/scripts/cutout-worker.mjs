/**
 * Runs BiRefNet-lite (the fine cut-out of Our Studio) in a process of its own, started by src/media/fine-cutout.service.ts.
 * It needs ~2.5 GB for some seconds. As a separate process that memory is given back at once, and when the server runs out
 * of memory Linux ends this process, not the API.
 * One line in = one job: "<input file> <output file>" (input: 1024 × 1024 RGB bytes, output: 1024 × 1024 mask bytes);
 * one line out: "ok" or "error <reason>".
 */
import { readFileSync, rmSync, writeFileSync } from 'fs';
import { createInterface } from 'readline';

try {
  writeFileSync('/proc/self/oom_score_adj', '1000');
} catch {
  /* not on Linux */
}
const [model, threads, dir] = process.argv.slice(2);
const mod = await import('onnxruntime-node');
const ort = mod.InferenceSession ? mod : mod.default;
const session = await ort.InferenceSession.create(model, {
  executionProviders: ['cpu'],
  intraOpNumThreads: Number(threads) || 1,
  interOpNumThreads: 1,
  enableCpuMemArena: false,
  enableMemPattern: false,
  logSeverityLevel: 3,
});
const N = 1024 * 1024;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];
console.log('ready');

for await (const line of createInterface({ input: process.stdin })) {
  const [from, to] = line.split('\t');
  if (!to) break;
  try {
    const px = readFileSync(from);
    if (px.length !== N * 3) throw new Error('wrong input size');
    const x = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) x[c * N + i] = (px[i * 3 + c] / 255 - MEAN[c]) / STD[c];
    const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, 1024, 1024]) });
    const y = out[session.outputNames[0]].data;
    const mask = Buffer.alloc(N);
    for (let i = 0; i < N; i++) mask[i] = Math.round(255 / (1 + Math.exp(-y[i])));
    writeFileSync(to, mask);
    console.log('ok');
  } catch (e) {
    console.log(`error ${String(e?.message || e).split('\n')[0]}`);
  }
}
// only reached when the API stopped during a photo: nobody else removes the folder then
if (dir) rmSync(dir, { recursive: true, force: true });
process.exit(0);
