import { cp, mkdir, copyFile } from 'node:fs/promises';

await mkdir('dist/vendor/core', {recursive: true});
await cp('node_modules/@ffmpeg/ffmpeg/dist/esm', 'dist/vendor/ffmpeg', {recursive: true});
for (const file of ['ffmpeg-core.js', 'ffmpeg-core.wasm']) {
  await copyFile('node_modules/@ffmpeg/core/dist/esm/' + file, 'dist/vendor/core/' + file);
}
for (const file of ['index.html', 'app.js', 'convert.js', 'styles.css', 'THIRD-PARTY.md', '.nojekyll']) {
  await copyFile(file, 'dist/' + file);
}
await copyFile('../clip-wire.mjs', 'dist/clip-wire.mjs');
