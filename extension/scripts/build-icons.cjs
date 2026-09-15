/**
 * Renders logo.svg → public/icons/icon{48,128}.png and logo-16.svg → icon16.png.
 * The toolbar size gets its own simplified source: the padded outline mark
 * shrinks to a ~12px tile at 16px and its strokes stop reading.
 * Run: node scripts/build-icons.cjs
 */
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const SOURCES = {
  16: path.join(__dirname, 'logo-16.svg'),
  48: path.join(__dirname, 'logo.svg'),
  128: path.join(__dirname, 'logo.svg'),
};
const OUT_DIR = path.join(__dirname, '..', 'public', 'icons');

for (const src of new Set(Object.values(SOURCES))) {
  if (!fs.existsSync(src)) {
    console.error('Missing logo source at', src);
    process.exit(1);
  }
}

fs.mkdirSync(OUT_DIR, { recursive: true });

(async () => {
  for (const [size, src] of Object.entries(SOURCES)) {
    const out = path.join(OUT_DIR, `icon${size}.png`);
    const svg = fs.readFileSync(src);
    await sharp(svg, { density: 384 }).resize(Number(size), Number(size)).png().toFile(out);
    console.log(`✓ icon${size}.png`);
  }
})();
