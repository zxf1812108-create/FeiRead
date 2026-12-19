import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const BG = [0x1a, 0x1a, 0x1a]; // #1A1A1A FeiRead black
const FG_PRIMARY = [0xe8, 0xe8, 0xe8]; // #E8E8E8 Open book contour, spine & bookmark ribbon
const FG_LINE = [0xb8, 0xb8, 0xb8]; // #B8B8B8 Primary reading lines
const FG_MUTED = [0x8a, 0x8a, 0x8a]; // #8A8A8A Secondary closing reading lines

// Precompute CRC32 table for pure-Node PNG encoding
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter None
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = clamp01(((px - x1) * dx + (py - y1) * dy) / lenSq);
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function distToQuadrantArc(px, py, cx, cy, r, qx, qy) {
  const dx = (px - cx) * qx;
  const dy = (py - cy) * qy;
  if (dx >= 0 && dy >= 0) {
    return Math.abs(Math.hypot(dx, dy) - r);
  }
  return Math.min(Math.hypot(dx - r, dy), Math.hypot(dx, dy - r));
}

function distToArc(px, py, cx, cy, r, aStart, aEnd) {
  const dx = px - cx;
  const dy = py - cy;
  const ang = Math.atan2(dy, dx);
  if (ang >= aStart && ang <= aEnd) {
    return Math.abs(Math.hypot(dx, dy) - r);
  }
  const d1 = Math.hypot(px - (cx + r * Math.cos(aStart)), py - (cy + r * Math.sin(aStart)));
  const d2 = Math.hypot(px - (cx + r * Math.cos(aEnd)), py - (cy + r * Math.sin(aEnd)));
  return Math.min(d1, d2);
}

function sdRoundedBox(px, py, cx, cy, halfW, halfH, r) {
  const qx = Math.abs(px - cx) - (halfW - r);
  const qy = Math.abs(py - cy) - (halfH - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdPolygon(px, py, verts) {
  let minDist = Infinity;
  let inside = false;
  const n = verts.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [xi, yi] = verts[i];
    const [xj, yj] = verts[j];
    const d = distToSegment(px, py, xi, yi, xj, yj);
    if (d < minDist) minDist = d;
    if ((yi > py) !== (yj > py)) {
      const xIntersect = ((xj - xi) * (py - yi)) / (yj - yi) + xi;
      if (px < xIntersect) inside = !inside;
    }
  }
  return inside ? -minDist : minDist;
}

const BOOKMARK_VERTS = [
  [59.6, 36],
  [67.0, 36],
  [67.0, 48.4],
  [63.3, 45.3],
  [59.6, 48.4],
];

const BOTTOM_LEFT_ARC_START = -Math.PI / 2;
const BOTTOM_LEFT_ARC_END = Math.atan2(-8, 6);
const BOTTOM_RIGHT_ARC_START = Math.atan2(-8, -6);
const BOTTOM_RIGHT_ARC_END = -Math.PI / 2;

/**
 * Evaluate FeiRead's monochrome open-book + reading-lines + bookmark glyph in normalized 108x108 space.
 * Open book spans [29..79] x [36..71.5] so its optical center sits cleanly at (54, 54),
 * fitting comfortably inside Android's 66dp adaptive icon safe zone.
 */
function sampleGlyph(u, v) {
  let outR = 0;
  let outG = 0;
  let outB = 0;
  let outA = 0;

  const blend = (rgb, coverage) => {
    const a = clamp01(coverage);
    if (a <= 0.001) return;
    outR = rgb[0] * a + outR * (1 - a);
    outG = rgb[1] * a + outG * (1 - a);
    outB = rgb[2] * a + outB * (1 - a);
    outA = a + outA * (1 - a);
  };

  const aa = 0.85;
  const strokeHalf = 1.9;

  // Open book outer contour: X=[29..79] (center 54), Y=[36..71.5]
  const bookOutlineDist = Math.min(
    // Left vertical & outer corners
    distToSegment(u, v, 29, 39, 29, 66.5),
    distToQuadrantArc(u, v, 32, 39, 3, -1, -1),
    distToQuadrantArc(u, v, 32, 66.5, 3, -1, 1),
    // Top horizontal edges & spine curves
    distToSegment(u, v, 32, 36, 48.5, 36),
    distToQuadrantArc(u, v, 48.5, 41.5, 5.5, 1, -1),
    distToQuadrantArc(u, v, 59.5, 41.5, 5.5, -1, -1),
    distToSegment(u, v, 59.5, 36, 76, 36),
    // Right vertical & outer corners
    distToQuadrantArc(u, v, 76, 39, 3, 1, -1),
    distToSegment(u, v, 79, 39, 79, 66.5),
    distToQuadrantArc(u, v, 76, 66.5, 3, 1, 1),
    // Bottom horizontal edges & shallow 3-4-5 spine cradle arcs (R=10)
    distToSegment(u, v, 60, 69.5, 76, 69.5),
    distToArc(u, v, 60, 79.5, 10, BOTTOM_RIGHT_ARC_START, BOTTOM_RIGHT_ARC_END),
    distToArc(u, v, 48, 79.5, 10, BOTTOM_LEFT_ARC_START, BOTTOM_LEFT_ARC_END),
    distToSegment(u, v, 32, 69.5, 48, 69.5)
  );
  blend(FG_PRIMARY, clamp01(0.5 - (bookOutlineDist - strokeHalf) / aa));

  // Center spine crease (ends cleanly inside bottom cradle)
  const spineDist = distToSegment(u, v, 54, 41.5, 54, 70.5) - 1.8;
  blend(FG_PRIMARY, clamp01(0.5 - spineDist / aa));

  // Left page reading lines
  const leftLine1 = distToSegment(u, v, 36, 46, 47, 46) - 1.5;
  blend(FG_PRIMARY, clamp01(0.5 - leftLine1 / aa));

  const leftLine2 = distToSegment(u, v, 36, 53.5, 47, 53.5) - 1.4;
  blend(FG_LINE, clamp01(0.5 - leftLine2 / aa));

  const leftLine3 = distToSegment(u, v, 36, 61, 44, 61) - 1.4;
  blend(FG_MUTED, clamp01(0.5 - leftLine3 / aa));

  // Right page swallowtail bookmark ribbon
  const bookmarkDist = sdPolygon(u, v, BOOKMARK_VERTS);
  blend(FG_PRIMARY, clamp01(0.5 - bookmarkDist / aa));

  // Right page reading lines on matching baselines
  const rightLine2 = distToSegment(u, v, 61, 53.5, 72, 53.5) - 1.4;
  blend(FG_LINE, clamp01(0.5 - rightLine2 / aa));

  const rightLine3 = distToSegment(u, v, 61, 61, 69, 61) - 1.4;
  blend(FG_MUTED, clamp01(0.5 - rightLine3 / aa));

  return [outR, outG, outB, outA];
}

function renderIconPng(size, mode) {
  const buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let bgMask = 1;
      let u = ((x + 0.5) / size) * 108;
      let v = ((y + 0.5) / size) * 108;

      if (mode === 'square') {
        const pad = size * 0.06;
        const r = size * 0.22;
        const d = sdRoundedBox(
          x + 0.5,
          y + 0.5,
          size / 2,
          size / 2,
          size / 2 - pad,
          size / 2 - pad,
          r
        );
        bgMask = clamp01(0.5 - d);
        u = 54 + (u - 54) * 0.85;
        v = 54 + (v - 54) * 0.85;
      } else if (mode === 'round') {
        const d = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) - size * 0.46;
        bgMask = clamp01(0.5 - d);
        u = 54 + (u - 54) * 0.85;
        v = 54 + (v - 54) * 0.85;
      }

      const [gr, gg, gb, ga] = sampleGlyph(u, v);
      const idx = (y * size + x) * 4;

      if (mode === 'foreground') {
        buf[idx] = Math.round(gr);
        buf[idx + 1] = Math.round(gg);
        buf[idx + 2] = Math.round(gb);
        buf[idx + 3] = Math.round(clamp01(ga) * 255);
      } else {
        const r = gr * ga + BG[0] * (1 - ga);
        const g = gg * ga + BG[1] * (1 - ga);
        const b = gb * ga + BG[2] * (1 - ga);
        buf[idx] = Math.round(r);
        buf[idx + 1] = Math.round(g);
        buf[idx + 2] = Math.round(b);
        buf[idx + 3] = Math.round(bgMask * 255);
      }
    }
  }
  return encodePngRgba(size, size, buf);
}

export function installFeiReadAndroidIcons(appDir) {
  const resDir = path.join(appDir, 'src', 'main', 'res');
  if (!fs.existsSync(resDir)) return;

  // 1. Background color (#1A1A1A)
  const valuesDir = path.join(resDir, 'values');
  fs.mkdirSync(valuesDir, { recursive: true });
  fs.writeFileSync(
    path.join(valuesDir, 'ic_launcher_background.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#1A1A1A</color>
</resources>
`,
    'utf8'
  );

  // 2. Vector foreground drawable strictly centered at (54, 54) inside 108x108 adaptive viewport
  const fgVectorXml = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <!-- Centered open book outline: X=[29..79], Y=[36..71.5] -->
    <path
        android:pathData="M29,39 A3,3 0 0,1 32,36 H48.5 A5.5,5.5 0 0,1 54,41.5 A5.5,5.5 0 0,1 59.5,36 H76 A3,3 0 0,1 79,39 V66.5 A3,3 0 0,1 76,69.5 H60 A10,10 0 0,0 54,71.5 A10,10 0 0,0 48,69.5 H32 A3,3 0 0,1 29,66.5 Z"
        android:strokeWidth="3.8"
        android:strokeColor="#E8E8E8"
        android:strokeLineJoin="round"
        android:fillColor="#00000000" />
    <!-- Center spine crease -->
    <path
        android:pathData="M54,41.5 V70.5"
        android:strokeWidth="3.6"
        android:strokeColor="#E8E8E8"
        android:strokeLineCap="round"
        android:fillColor="#00000000" />
    <!-- Left page reading lines -->
    <path
        android:pathData="M36,46 H47"
        android:strokeWidth="3.0"
        android:strokeColor="#E8E8E8"
        android:strokeLineCap="round" />
    <path
        android:pathData="M36,53.5 H47"
        android:strokeWidth="2.8"
        android:strokeColor="#B8B8B8"
        android:strokeLineCap="round" />
    <path
        android:pathData="M36,61 H44"
        android:strokeWidth="2.8"
        android:strokeColor="#8A8A8A"
        android:strokeLineCap="round" />
    <!-- Right page bookmark ribbon (top-left of right page, aligned with text margin) -->
    <path
        android:pathData="M59.6,36 H67.0 V48.4 L63.3,45.3 L59.6,48.4 Z"
        android:fillColor="#E8E8E8" />
    <!-- Right page reading lines -->
    <path
        android:pathData="M61,53.5 H72"
        android:strokeWidth="2.8"
        android:strokeColor="#B8B8B8"
        android:strokeLineCap="round" />
    <path
        android:pathData="M61,61 H69"
        android:strokeWidth="2.8"
        android:strokeColor="#8A8A8A"
        android:strokeLineCap="round" />
</vector>
`;

  for (const dirName of ['drawable', 'drawable-v24']) {
    const dir = path.join(resDir, dirName);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ic_launcher_foreground.xml'), fgVectorXml, 'utf8');
  }

  // 3. Adaptive icon XMLs referencing @color/ic_launcher_background + @drawable/ic_launcher_foreground
  const adaptiveXml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />
</adaptive-icon>
`;
  const anydpiDir = path.join(resDir, 'mipmap-anydpi-v26');
  fs.mkdirSync(anydpiDir, { recursive: true });
  fs.writeFileSync(path.join(anydpiDir, 'ic_launcher.xml'), adaptiveXml, 'utf8');
  fs.writeFileSync(path.join(anydpiDir, 'ic_launcher_round.xml'), adaptiveXml, 'utf8');

  // 4. Crisp PNG icons across all DPI buckets for non-adaptive fallback launchers
  const densities = [
    { name: 'mdpi', legacy: 48, adaptive: 108 },
    { name: 'hdpi', legacy: 72, adaptive: 162 },
    { name: 'xhdpi', legacy: 96, adaptive: 216 },
    { name: 'xxhdpi', legacy: 144, adaptive: 324 },
    { name: 'xxxhdpi', legacy: 192, adaptive: 432 },
  ];

  for (const d of densities) {
    const dir = path.join(resDir, `mipmap-${d.name}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ic_launcher.png'), renderIconPng(d.legacy, 'square'));
    fs.writeFileSync(path.join(dir, 'ic_launcher_round.png'), renderIconPng(d.legacy, 'round'));
    fs.writeFileSync(
      path.join(dir, 'ic_launcher_foreground.png'),
      renderIconPng(d.adaptive, 'foreground')
    );
  }
}
