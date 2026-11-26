import { convertClip } from './convert.js';
import { inputLimit } from './clip-wire.mjs';

globalThis.convertRelayClip = async (base64, profile) =>
  (await convertClip(Uint8Array.fromBase64(base64), profile)).toBase64();

const form = document.querySelector('#converter');
const status = document.querySelector('#status');
const download = document.querySelector('#download');
const button = form.querySelector('button');
let clipURL;

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const file = form.elements.file.files[0];
  if (!file || button.disabled) return;
  const profile = form.elements.profile.value;
  if (clipURL) URL.revokeObjectURL(clipURL);
  download.hidden = true;
  button.disabled = true;
  try {
    if (file.size > inputLimit) throw new Error('Choose an MP4 file no larger than 4 MB.');
    const output = await convertClip(new Uint8Array(await file.arrayBuffer()), profile, (stage) => {
      status.textContent = stage + '…';
    });
    clipURL = URL.createObjectURL(new Blob([output], {type: 'application/octet-stream'}));
    download.href = clipURL;
    download.download = file.name.replace(/\.mp4$/i, '') + '-' + profile + '.mavclip';
    download.hidden = false;
    status.textContent = 'Your watch clip is ready.';
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : 'The conversion failed.';
  } finally {
    button.disabled = false;
  }
});
