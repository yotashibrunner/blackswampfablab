// Site photo slots. Each slot is uploaded in Admin → Photos; until then a branded placeholder shows.
const path = require('path');
const fs = require('fs');
const { UPLOAD_DIR, getSetting, setSetting, token } = require('./db');

const SLOTS = [
  { key: 'hero', label: 'Scanning a part', hint: 'Scanner in hand on a real part, live scan on the laptop behind.', ratio: '4/3' },
  { key: 'printer', label: 'Printer at work', hint: 'Close-up of the nozzle laying layers, enclosure light on.', ratio: '4/3' },
  { key: 'before_after', label: 'Before and after', hint: 'Broken original next to the printed replacement, same angle.', ratio: '4/3' },
  { key: 'flatlay', label: 'Finished parts flat-lay', hint: '6–10 printed parts from straight above on a plain surface.', ratio: '16/9' },
  { key: 'shop', label: 'The shop', hint: 'Wide shot of the bench, printers, filament and tools.', ratio: '4/3' },
  { key: 'scan_mesh', label: 'Process 1: the scan', hint: 'The part as a mesh on screen.', ratio: '4/3' },
  { key: 'scan_cad', label: 'Process 2: the CAD model', hint: 'The same part as a CAD model on screen, same angle.', ratio: '4/3' },
  { key: 'scan_part', label: 'Process 3: the finished print', hint: 'The finished print, same angle.', ratio: '4/3' },
  { key: 'calipers', label: 'Measuring with calipers', hint: 'Hands and calipers on a part. For reverse engineering.', ratio: '4/3' },
  { key: 'installed', label: 'Part installed and working', hint: 'A printed part on a machine, appliance, tool or vehicle.', ratio: '4/3' },
  { key: 'gridfinity', label: 'Gridfinity drawer', hint: 'A full drawer of tools from straight above.', ratio: '4/3' },
  { key: 'detail', label: 'Print quality close-up', hint: 'Layer lines, crisp edges, threads.', ratio: '1/1' },
  { key: 'scout', label: 'Black Swamp Scout: main shot', hint: 'The Scout handheld, best angle, clean background.', ratio: '4/3' },
  { key: 'scout_colors', label: 'Black Swamp Scout: all colors', hint: 'Black, green, orange and white cases side by side.', ratio: '4/3' },
  { key: 'scout_mount', label: 'Black Swamp Scout: magnet mount', hint: 'The Scout stuck to a truck, toolbox or rack.', ratio: '4/3' },
];
const byKey = Object.fromEntries(SLOTS.map(s => [s.key, s]));

// stored as "/uploads/site-<key>-<id>" ; files are <base>-1200.webp and <base>-2400.webp
const get = key => getSetting('photo_' + key) || '';

async function save(key, filePath) {
  const sharp = require('sharp');
  const base = `site-${key}-${token(5)}`;
  // .rotate() applies EXIF orientation; output carries no EXIF (GPS stripped) since withMetadata is not used
  for (const w of [1200, 2400]) {
    await sharp(filePath).rotate().resize({ width: w, withoutEnlargement: true })
      .webp({ quality: w > 1200 ? 72 : 76 }).toFile(path.join(UPLOAD_DIR, `${base}-${w}.webp`));
  }
  remove(key);
  setSetting('photo_' + key, '/uploads/' + base);
  fs.unlink(filePath, () => {});
}

function remove(key) {
  const cur = get(key);
  if (cur) for (const w of [1200, 2400]) fs.unlink(path.join(UPLOAD_DIR, path.basename(cur) + `-${w}.webp`), () => {});
  setSetting('photo_' + key, '');
}

module.exports = { SLOTS, byKey, get, save, remove };
