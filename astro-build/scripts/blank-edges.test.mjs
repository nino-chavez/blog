import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { findBlankEdges } from "./blank-edges.mjs";

const W = 1200;
const H = 675;

// A dark render like the house style: navy ground, cyan linework, and a bright
// white subject in the middle that must not count as a strip.
function darkRender() {
  const px = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      let rgb = [10, 22 + Math.round((y / H) * 18), 40 + Math.round((y / H) * 31)];
      if ((x + 2 * y) % 97 < 3) rgb = [0, 217, 255];
      if (Math.hypot(x - W / 2, y - H / 2) < 90) rgb = [255, 255, 255];
      px[i] = rgb[0]; px[i + 1] = rgb[1]; px[i + 2] = rgb[2];
    }
  }
  return px;
}

function paint(px, { x0, x1, y0, y1, rgb, holes = 0 }) {
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      n++;
      // Every holes-th pixel stays dark, to plant a strip that is not solid.
      if (holes && n % holes === 0) continue;
      const i = (y * W + x) * 3;
      px[i] = rgb[0]; px[i + 1] = rgb[1]; px[i + 2] = rgb[2];
    }
  }
  return px;
}

const webp = (px) => sharp(px, { raw: { width: W, height: H, channels: 3 } }).webp({ quality: 85 }).toBuffer();
const OFF_WHITE = [250, 250, 248];

test("a clean dark render has no strips, even with a white subject", async () => {
  const r = await findBlankEdges(await webp(darkRender()));
  assert.equal(r.dark, true);
  assert.deepEqual(r.strips, []);
});

test("finds the 31-pixel strip along the bottom", async () => {
  const px = paint(darkRender(), { x0: 0, x1: W, y0: H - 31, y1: H, rgb: OFF_WHITE });
  const r = await findBlankEdges(await webp(px));
  assert.deepEqual(r.strips, [{ edge: "bottom", px: 31 }]);
});

test("finds white bars down both sides", async () => {
  let px = paint(darkRender(), { x0: 0, x1: 50, y0: 0, y1: H, rgb: OFF_WHITE });
  px = paint(px, { x0: W - 48, x1: W, y0: 0, y1: H, rgb: OFF_WHITE });
  const r = await findBlankEdges(await webp(px));
  assert.deepEqual(r.strips, [{ edge: "left", px: 50 }, { edge: "right", px: 48 }]);
});

test("finds wide bars at top and bottom without losing the dark reading", async () => {
  let px = paint(darkRender(), { x0: 0, x1: W, y0: 0, y1: 100, rgb: OFF_WHITE });
  px = paint(px, { x0: 0, x1: W, y0: H - 100, y1: H, rgb: OFF_WHITE });
  const r = await findBlankEdges(await webp(px));
  assert.equal(r.dark, true);
  assert.deepEqual(r.strips, [{ edge: "top", px: 100 }, { edge: "bottom", px: 100 }]);
});

test("finds a strip with a few dark specks in it", async () => {
  const px = paint(darkRender(), { x0: 0, x1: W, y0: H - 12, y1: H, rgb: OFF_WHITE, holes: 25 });
  const r = await findBlankEdges(await webp(px));
  assert.deepEqual(r.strips, [{ edge: "bottom", px: 12 }]);
});

test("tolerates a single near-white line", async () => {
  const px = paint(darkRender(), { x0: 0, x1: W, y0: 0, y1: 1, rgb: OFF_WHITE });
  const r = await findBlankEdges(await webp(px));
  assert.deepEqual(r.strips, []);
});

test("a white shape that only touches the edge is not a strip", async () => {
  const px = paint(darkRender(), { x0: 400, x1: 800, y0: H - 60, y1: H, rgb: OFF_WHITE });
  const r = await findBlankEdges(await webp(px));
  assert.deepEqual(r.strips, []);
});

test("ignores white edges on a light image", async () => {
  const px = paint(Buffer.alloc(W * H * 3, 200), { x0: 0, x1: W, y0: H - 31, y1: H, rgb: OFF_WHITE });
  const r = await findBlankEdges(await webp(px));
  assert.equal(r.dark, false);
  assert.deepEqual(r.strips, []);
});
