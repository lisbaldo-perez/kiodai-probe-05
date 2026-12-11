import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const src = resolve(process.cwd(), 'node_modules/zxing-wasm/dist/reader/zxing_reader.wasm');
const destDir = resolve(process.cwd(), 'public/wasm');
const dest = resolve(destDir, 'zxing_reader.wasm');

if (!existsSync(src)) {
  throw new Error(`No se encontró zxing_reader.wasm en ${src}. Ejecuta npm install primero.`);
}

mkdirSync(destDir, { recursive: true });
copyFileSync(src, dest);
console.log(`Copiado zxing_reader.wasm -> ${dest}`);
