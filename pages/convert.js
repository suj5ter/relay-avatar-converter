import { FFmpeg } from './vendor/ffmpeg/index.js';
import { accessUnits, blockFrames, callFrames, fps, frameLimit, inputLimit, packet, portrait } from './clip-wire.mjs';

const coreURL = new URL('./vendor/core/ffmpeg-core.js', import.meta.url).href;
const wasmURL = new URL('./vendor/core/ffmpeg-core.wasm', import.meta.url).href;
const inputPath = 'relay-input.mp4';
const outputPath = 'relay-output';
const head = ['-hide_banner', '-loglevel', 'error', '-xerror', '-threads', '1',
  '-filter_threads', '1', '-protocol_whitelist', 'file', '-f', 'mov', '-enable_drefs', '0',
  '-i', inputPath, '-map', '0:v:0', '-an', '-sn', '-dn', '-t', '10', '-frames:v', String(frameLimit)];

function faceArgs(dark) {
  const filter = `fps=${fps},scale=160:160:force_original_aspect_ratio=decrease:flags=lanczos,pad=160:160:(ow-iw)/2:(oh-ih)/2:${dark ? 'black' : 'white'},setsar=1`;
  return ['-vf', filter, '-c:v', 'libx264', '-threads', '1', '-preset', 'veryfast', '-tune', 'fastdecode',
    '-profile:v', 'baseline', '-level:v', '2.0', '-pix_fmt', 'yuv420p', '-crf', '26',
    '-maxrate', '44k', '-bufsize', '30k', '-x264-params',
    'aud=1:repeat-headers=1:ref=1:bframes=0:cabac=0:keyint=240:min-keyint=240:scenecut=0:open-gop=0',
    '-f', 'h264', outputPath];
}

const callFilter = `crop='min(iw,ih)':'min(iw,ih)':'(iw-ow)/2':'trunc((ih-oh)*0.12/2)*2',fps=${fps},scale=${portrait}:${portrait}:flags=lanczos,setsar=1`;
const rawCallArgs = ['-vf', callFilter, '-pix_fmt', 'rgb24', '-c:v', 'rawvideo', '-threads', '1',
  '-f', 'rawvideo', outputPath];
// A small spatial filter reduces RGB555 block churn while keeping every 24-fps frame.
const blockCallArgs = ['-vf', callFilter + ',hqdn3d=3:2:7:5,gblur=sigma=.55', '-pix_fmt', 'rgb555le',
  '-c:v', 'msvideo1', '-threads', '1', '-g', String(frameLimit), '-f', 'avi', outputPath];

async function encodeJpeg(rgb, width, height, quality) {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', {alpha: false});
  const image = context.createImageData(width, height);
  for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
    image.data[j] = rgb[i];
    image.data[j + 1] = rgb[i + 1];
    image.data[j + 2] = rgb[i + 2];
    image.data[j + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  const blob = await canvas.convertToBlob({type: 'image/jpeg', quality: quality / 100});
  return new Uint8Array(await blob.arrayBuffer());
}

export async function convertClip(bytes, profile, onStage = () => {}) {
  if (!['dark', 'light', 'call', 'call-mb24'].includes(profile)) throw new Error('Choose an animation profile.');
  if (!(bytes instanceof Uint8Array) || bytes.length < 12 || bytes.length > inputLimit ||
      String.fromCharCode(...bytes.subarray(4, 8)) !== 'ftyp') {
    throw new Error('Choose a local MP4 file no larger than 4 MB.');
  }
  const ffmpeg = new FFmpeg();
  const call = profile === 'call' || profile === 'call-mb24';
  try {
    onStage('Loading converter');
    await ffmpeg.load({coreURL, wasmURL});
    await ffmpeg.writeFile(inputPath, bytes);
    onStage('Converting animation');
    if (profile === 'call-mb24' && await ffmpeg.exec([...head, ...blockCallArgs], 9000) === 0) {
      const frames = blockFrames(await ffmpeg.readFile(outputPath));
      if (frames) {
        onStage('Packing watch frames');
        return packet(frames, true);
      }
    }
    const code = await ffmpeg.exec([...head, ...(call ? rawCallArgs : faceArgs(profile === 'dark'))], 22000);
    if (code !== 0) throw new Error('The converter could not read this video.');
    const raw = await ffmpeg.readFile(outputPath);
    onStage('Packing watch frames');
    return packet(call ? await callFrames(raw, encodeJpeg) : accessUnits(raw), call);
  } finally {
    ffmpeg.terminate();
  }
}
