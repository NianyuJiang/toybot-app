// pack.js -- turns the photos into training folders for Edge Impulse, as one zip.
//   finder/  photos with bounding_boxes.labels  -> the toy finder project
//   namer/   <category>.<id>.jpg, cut out like the Nicla does it  -> the category project ("infer from filename")
//   photos/  every photo as it was taken + photos.json
import { zipSync, strToU8 } from 'fflate';
import { photoB64 } from './store.js';
import { b64ToBytes } from './robot.js';

const SIDE = 200, TOP = 20;                         // same cut-out as CAT_SIDE / CAT_TOP in toybot_eyes.py

async function namerCrop(jpeg, toyX) {
  const img = await createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' }));
  const c = document.createElement('canvas');
  c.width = c.height = SIDE;
  const left = Math.max(0, Math.min(img.width - SIDE, Math.round(toyX - SIDE / 2)));
  c.getContext('2d').drawImage(img, left, Math.min(TOP, img.height - SIDE), SIDE, SIDE, 0, 0, SIDE, SIDE);
  img.close();
  return b64ToBytes(c.toDataURL('image/jpeg', 0.92).split(',')[1]);
}

export async function makePack(list, cats) {
  const files = {}, labels = {};
  let finder = 0, namer = 0;
  for (const p of list) {
    const jpeg = b64ToBytes(await photoB64(p.id));
    files[`photos/${p.id}.jpg`] = jpeg;
    if (!p.checked) continue;                       // only what you have checked is used for training
    if (p.boxes?.length || p.label === 'none') {
      files[`finder/${p.id}.jpg`] = jpeg;
      labels[`${p.id}.jpg`] = (p.label === 'none' ? [] : p.boxes).map((b) => ({ label: b.t, x: b.x, y: b.y, width: b.w, height: b.h }));
      finder++;
    }
    if (cats.includes(p.label)) {
      const toy = (p.boxes || []).filter((b) => b.t === 'toy').sort((a, b) => b.w * b.h - a.w * a.h)[0];
      files[`namer/${p.label}.${p.id}.jpg`] = await namerCrop(jpeg, toy ? toy.x + toy.w / 2 : 120 + (p.x || 0) * 1.2);
      namer++;
    }
  }
  if (finder) files['finder/bounding_boxes.labels'] = strToU8(JSON.stringify({ version: 1, type: 'bounding-box-labels', boundingBoxes: labels }));
  files['photos/photos.json'] = strToU8(JSON.stringify(list, null, 1));
  return { zip: zipSync(files, { level: 0 }), finder, namer };
}

export function bytesToB64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
