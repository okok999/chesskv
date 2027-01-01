import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'node_modules', 'stockfish', 'bin');
const destDir = path.join(root, 'public', 'stockfish');

const files = [
  'stockfish-19.js',
  'stockfish-19.wasm',
  'stockfish-19-single.js',
  'stockfish-19-single.wasm',
];

fs.mkdirSync(destDir, { recursive: true });

function isValidTarget(filePath, isWasm) {
  if (!fs.existsSync(filePath)) return false;
  const stat = fs.statSync(filePath);
  if (isWasm) {
    if (stat.size < 50_000_000) return false; // Reject Lite NNUE or Git LFS pointers
    const fd = fs.openSync(filePath, 'r');
    const magic = Buffer.alloc(4);
    fs.readSync(fd, magic, 0, 4, 0);
    fs.closeSync(fd);
    return magic[0] === 0x00 && magic[1] === 0x61 && magic[2] === 0x73 && magic[3] === 0x6d;
  }
  return stat.size > 10_000;
}

for (const name of files) {
  const dest = path.join(destDir, name);
  const isWasm = name.endsWith('.wasm');
  if (!isValidTarget(dest, isWasm)) {
    const src = path.join(srcDir, name);
    if (!fs.existsSync(src)) {
      throw new Error(`Missing Stockfish Full NNUE file: ${src}. Run npm install.`);
    }
    fs.copyFileSync(src, dest);
    console.log(`[stockfish] Embedded Full NNUE asset: ${name}`);
  }
}

const licenseSrc = path.join(root, 'node_modules', 'stockfish', 'Copying.txt');
const licenseDest = path.join(destDir, 'Copying.txt');
if (fs.existsSync(licenseSrc) && !fs.existsSync(licenseDest)) {
  fs.copyFileSync(licenseSrc, licenseDest);
}
