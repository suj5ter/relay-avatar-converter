// The Relay firmware accepts bounded 24-fps clips with per-frame and body CRCs.
export const inputLimit = 4 * 1024 * 1024;
export const frameLimit = 240;
export const fps = 24;
export const portrait = 224;
export const tile = 16;
const grid = portrait / tile;
const packetId = new Uint8Array([77, 65, 86, 67, 76, 48, 49, 0]);
const tileId = new Uint8Array([77, 84, 74, 49]);
const crcTable = Uint32Array.from({length: 256}, (_, value) => {
  for (let bit = 0; bit < 8; bit++) {
    value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  }
  return value >>> 0;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

export function clipBudget(call) {
  return (call ? 450 : 61) * 1024;
}

export function accessUnits(raw) {
  const starts = [];
  for (let i = 0; i + 5 <= raw.length; i++) {
    if (raw[i] === 0 && raw[i + 1] === 0 && raw[i + 2] === 0 && raw[i + 3] === 1 &&
        (raw[i + 4] & 31) === 9) starts.push(i);
  }
  if (starts[0] !== 0 || starts.length < 2 || starts.length > frameLimit) {
    throw new Error('The clip does not contain supported video frames.');
  }
  return starts.map((start, index) => raw.subarray(start, starts[index + 1] ?? raw.length));
}

// Read the flat movi list of the single-stream AVI emitted by FFmpeg.
export function blockFrames(raw) {
  if (raw.length < 12) return null;
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const u32 = (offset) => view.getUint32(offset, true);
  const tag = (offset, name) =>
    [...name].every((letter, i) => raw[offset + i] === letter.charCodeAt(0));
  if (!tag(0, 'RIFF') || !tag(8, 'AVI ') || u32(4) !== raw.length - 8) return null;
  for (let list = 12; list + 8 <= raw.length;) {
    const size = u32(list + 4);
    const end = list + 8 + size;
    const next = end + (size & 1);
    if (next > raw.length) return null;
    if (size >= 4 && tag(list, 'LIST') && tag(list + 8, 'movi')) {
      const frames = [];
      let bytes = 0;
      let offset = list + 12;
      while (offset + 8 <= end) {
        const length = u32(offset + 4);
        const start = offset + 8;
        offset = start + length + (length & 1);
        bytes += length + 12;
        if (!tag(start - 8, '00dc') || length < 2 || length > 32764 || offset > end ||
            frames.length >= frameLimit || bytes > clipBudget(true)) return null;
        const frame = new Uint8Array(length + 4);
        frame.set([77, 66, 50, 52]); // MB24
        frame.set(raw.subarray(start, start + length), 4);
        frames.push(frame);
      }
      return offset === end && frames.length >= 2 ? frames : null;
    }
    list = next;
  }
  return null;
}

function changedTiles(frame, previous, first, tolerance) {
  const changed = [];
  for (let index = 0; index < grid * grid; index++) {
    const x = index % grid * tile;
    const y = Math.floor(index / grid) * tile;
    let sum = 0;
    let max = 0;
    for (let row = 0; row < tile; row++) {
      const start = ((y + row) * portrait + x) * 3;
      for (let p = start; p < start + tile * 3; p++) {
        const delta = Math.abs(frame[p] - previous[p]);
        sum += delta;
        max = Math.max(max, delta);
      }
    }
    if (first || sum >= tolerance * tile * tile * 3 || max > tolerance * 9) changed.push(index);
  }
  return changed;
}

async function tileFrame(frame, previous, first, quality, tolerance, jpegEncode) {
  const changed = changedTiles(frame, previous, first, tolerance);
  const meta = new Uint8Array(8 + changed.length);
  meta.set(tileId);
  const view = new DataView(meta.buffer);
  view.setUint16(4, portrait, true);
  view.setUint16(6, changed.length, true);
  meta.set(changed, 8);
  if (!changed.length) return meta;

  const cols = Math.min(8, changed.length);
  const width = cols * tile;
  const height = Math.ceil(changed.length / cols) * tile;
  const atlas = new Uint8Array(width * height * 3);
  for (const [i, index] of changed.entries()) {
    const sourceX = index % grid * tile;
    const sourceY = Math.floor(index / grid) * tile;
    const tileX = i % cols * tile;
    const tileY = Math.floor(i / cols) * tile;
    for (let row = 0; row < tile; row++) {
      const start = ((sourceY + row) * portrait + sourceX) * 3;
      const pixels = frame.subarray(start, start + tile * 3);
      atlas.set(pixels, ((tileY + row) * width + tileX) * 3);
      previous.set(pixels, start);
    }
  }
  const jpeg = await jpegEncode(atlas, width, height, quality);
  const packet = new Uint8Array(meta.length + jpeg.length);
  packet.set(meta);
  packet.set(jpeg, meta.length);
  return packet;
}

export async function callFrames(raw, jpegEncode) {
  const frameBytes = portrait * portrait * 3;
  if (!raw.length || raw.length % frameBytes || raw.length < 2 * frameBytes ||
      raw.length > frameBytes * frameLimit) {
    throw new Error('The clip does not contain supported video frames.');
  }
  for (const [quality, tolerance, stride] of [[64,10,1],[57,15,1],[54,18,2],[44,24,3]]) {
    const previous = new Uint8Array(frameBytes);
    const frames = [];
    let bytes = 0;
    for (let i = 0; i < raw.length / frameBytes; i++) {
      const input = i % stride === 0 ? raw.subarray(i * frameBytes, (i + 1) * frameBytes) : previous;
      const frame = await tileFrame(input, previous, i === 0, quality, tolerance, jpegEncode);
      bytes += frame.length + 8;
      if (frame.length > 32768 || bytes > clipBudget(true)) break;
      frames.push(frame);
    }
    if (frames.length * frameBytes === raw.length) return frames;
  }
  throw new Error('The call animation exceeds the watch storage limit.');
}

export function packet(frames, call) {
  if (frames.length < 2 || frames.length > frameLimit) throw new Error('Unsupported frame count.');
  const length = frames.reduce((bytes, frame) => {
    if (frame.length < 6 || frame.length > 32768) throw new Error('A frame exceeds the watch storage limit.');
    return bytes + 8 + frame.length;
  }, 0);
  if (length > clipBudget(call)) throw new Error('The animation exceeds the watch storage limit.');
  const output = new Uint8Array(20 + length);
  output.set(packetId);
  const header = new DataView(output.buffer);
  header.setUint32(8, frames.length, true);
  header.setUint32(12, length, true);
  let offset = 20;
  for (const frame of frames) {
    header.setUint32(offset, frame.length, true);
    header.setUint32(offset + 4, crc32(frame), true);
    output.set(frame, offset + 8);
    offset += 8 + frame.length;
  }
  header.setUint32(16, crc32(output.subarray(20)), true);
  return output;
}
