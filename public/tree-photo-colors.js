// Shared by the background worker and unit tests. No rendering dependencies.
export const PHOTO_LEVEL = 17;
export const PHOTO_URL = 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857';
export const COLOR_VERSION = 'swissimage-z17-canopy-v3-woodland';

export function photoPixel(longitude, latitude) {
  const size = 256 * 2 ** PHOTO_LEVEL, phi = latitude * Math.PI / 180;
  return [(longitude + 180) / 360 * size,
    (1 - Math.log(Math.tan(Math.PI / 4 + phi / 2)) / Math.PI) / 2 * size];
}

function geographic(x, y, z) {
  const radius = Math.hypot(x, y), e2 = 0.0066943799901413165;
  let latitude = Math.atan2(z, radius * (1 - e2));
  for (let i = 0; i < 6; i++) {
    const n = 6378137 / Math.sqrt(1 - e2 * Math.sin(latitude) ** 2);
    latitude = Math.atan2(z + e2 * n * Math.sin(latitude), radius);
  }
  return [Math.atan2(y, x) * 180 / Math.PI, latitude * 180 / Math.PI];
}

export function treeInstances(buffer, frame) {
  const leaves = [], decoder = new TextDecoder();
  function read(offset, limit) {
    const view = new DataView(buffer, offset, limit), length = view.getUint32(8, true);
    if (length !== limit || view.getUint32(4, true) !== 1) throw Error('Invalid tree tile');
    const magic = decoder.decode(new Uint8Array(buffer, offset, 4));
    if (magic === 'cmpt') {
      let child = 16;
      for (let i = 0; i < view.getUint32(12, true); i++) {
        const size = view.getUint32(child + 8, true);
        if (size < 32 || child + size > limit) throw Error('Invalid composite tree tile');
        read(offset + child, size); child += size;
      }
      return;
    }
    if (magic !== 'i3dm') throw Error('Expected instanced trees');
    const jsonLength = view.getUint32(12, true), binary = 32 + jsonLength;
    const table = JSON.parse(decoder.decode(new Uint8Array(buffer, offset + 32, jsonLength)).replace(/\0/g, '').trim());
    if (!table.POSITION || !Number.isInteger(table.INSTANCES_LENGTH)) throw Error('Unsupported tree positions');
    const rtc = table.RTC_CENTER || [0, 0, 0], points = [];
    for (let i = 0; i < table.INSTANCES_LENGTH; i++) {
      const p = binary + table.POSITION.byteOffset + i * 12;
      const x = view.getFloat32(p, true) + rtc[0], y = view.getFloat32(p + 4, true) + rtc[1], z = view.getFloat32(p + 8, true) + rtc[2];
      let id = i;
      if (table.BATCH_ID) {
        const type = table.BATCH_ID.componentType || 'UNSIGNED_SHORT';
        const size = {UNSIGNED_BYTE: 1, UNSIGNED_SHORT: 2, UNSIGNED_INT: 4}[type];
        if (!size) throw Error('Unsupported tree feature IDs');
        id = view[`getUint${size * 8}`](binary + table.BATCH_ID.byteOffset + i * size, true);
      }
      if (id >= table.INSTANCES_LENGTH || points[id]) throw Error('Unexpected tree feature IDs');
      points[id] = geographic(frame[0]*x + frame[4]*y + frame[8]*z + frame[12],
        frame[1]*x + frame[5]*y + frame[9]*z + frame[13], frame[2]*x + frame[6]*y + frame[10]*z + frame[14]);
    }
    leaves.push(points);
  }
  read(0, buffer.byteLength);
  return leaves;
}

// Preserve woodland browns, olives and greens; neutral pavement stays olive.
export function greenColor(rgb) {
  const [r, g, b] = rgb.map(v => v / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
  const lightness = (max + min) / 2;
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1));
  let hue = 90; // Near-neutral samples have no reliable hue: use olive green.
  if (saturation >= 0.06) {
    hue = 60 * (max === r ? ((g - b) / delta + 6) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4);
  }
  const h = Math.max(30, Math.min(145, hue)) / 60;
  const s = saturation < 0.06 ? 0.25 : Math.max(0.12, Math.min(0.65, saturation));
  const l = Math.max(0.12, Math.min(0.55, lightness));
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(h % 2 - 1)), m = l - c / 2;
  // Brown/orange, yellow/olive, and green sectors of the HSL wheel.
  return (h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : [0, c, x]).map(v => Math.round((v + m) * 255));
}

export function treePhotoColor(rgb, key) {
  return greenColor(jitterColor(greenColor(rgb), key));
}

export function jitterColor(rgb, key) {
  let hash = 2166136261;
  for (const c of key) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  const brightness = 0.95 + (hash >>> 0) / 4294967295 * 0.10;
  return rgb.map((value, channel) => {
    const tint = 0.99 + ((hash >>> (channel * 8)) & 255) / 255 * 0.02;
    return Math.round(Math.max(0, Math.min(255, value * brightness * tint)));
  });
}

// Trim the brightest/darkest samples to reduce road and shadow contamination.
export function canopyColor(samples) {
  const sorted = [...samples].sort((a, b) => a.reduce((s, v) => s + v, 0) - b.reduce((s, v) => s + v, 0));
  const trim = Math.floor(sorted.length / 4), middle = sorted.slice(trim, sorted.length - trim);
  return [0, 1, 2].map(c => middle.reduce((sum, rgb) => sum + rgb[c], 0) / middle.length);
}
