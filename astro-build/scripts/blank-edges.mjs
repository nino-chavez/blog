// Finds white strips along the edges of a dark image. The renderer sometimes
// returns a letterboxed or framed picture, and resizing to 1200x675 keeps the
// white bars. On 2026-12-15 a render passed the vision check with a 31-pixel
// white strip along its bottom edge, and a scan of the 292 published feature
// images found 12 with white bars of 5 to 100 pixels and none narrower.
//
// It is free, so generate-illustration-images.js runs it before the paid vision
// check. It is a separate module so a test can import it without an API key.

import sharp from 'sharp';

// A pixel at or above this luminance (0-255) counts as near-white.
export const NEAR_WHITE = 225;

// A row or column is blank when at least this share of its pixels is near-white.
// The 31-pixel strip had more than 98% of each row near-white.
export const BLANK_LINE_SHARE = 0.9;

// One near-white line is tolerated in case resizing smears a bright detail onto
// the edge. Two or more is a strip.
export const MIN_STRIP_PX = 2;

// Only dark images are checked: every category style asks for a dark
// background, and on a light image a white edge can be the picture itself.
// "Dark" is the median of the picture inside the strips, so neither wide strips
// (30% of the height in one published image) nor a bright subject in the middle
// (a glowing window in another) can tip it.
export const DARK_MEDIAN = 128;

export async function findBlankEdges(input) {
  const { data, info } = await sharp(input)
    .removeAlpha()
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width: w, height: h, channels: c } = info;
  const lum = (x, y) => data[(y * w + x) * c];

  const blank = (length, at) => {
    let white = 0;
    for (let i = 0; i < length; i++) if (at(i) >= NEAR_WHITE) white++;
    return white / length >= BLANK_LINE_SHARE;
  };
  // How many lines in from one edge stay blank, up to half the frame.
  const depth = (lines, isBlank) => {
    let k = 0;
    while (k < lines / 2 && isBlank(k)) k++;
    return k;
  };
  const edges = {
    top: depth(h, (i) => blank(w, (x) => lum(x, i))),
    bottom: depth(h, (i) => blank(w, (x) => lum(x, h - 1 - i))),
    left: depth(w, (i) => blank(h, (y) => lum(i, y))),
    right: depth(w, (i) => blank(h, (y) => lum(w - 1 - i, y))),
  };

  const counts = new Array(256).fill(0);
  const x0 = edges.left, x1 = w - edges.right, y0 = edges.top, y1 = h - edges.bottom;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) counts[lum(x, y)]++;
  const half = ((x1 - x0) * (y1 - y0)) / 2;
  let seen = 0, median = 255;
  for (let v = 0; v < 256; v++) {
    seen += counts[v];
    if (seen >= half) { median = v; break; }
  }

  const dark = median < DARK_MEDIAN;
  const strips = dark
    ? Object.entries(edges)
        .filter(([, px]) => px >= MIN_STRIP_PX)
        .map(([edge, px]) => ({ edge, px }))
    : [];
  return { dark, median, edges, strips };
}

export function describeStrips(strips) {
  return strips.map((s) => `${s.edge} ${s.px}px`).join(', ');
}
