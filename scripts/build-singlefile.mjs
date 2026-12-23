import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const outDir = path.join(rootDir, 'standalone');

fs.mkdirSync(outDir, { recursive: true });

let html = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
const assetsDir = path.join(distDir, 'assets');
const files = fs.readdirSync(assetsDir);
const cssFile = files.find((f) => f.endsWith('.css'));
const jsFile = files.find((f) => f.endsWith('.js'));

if (!cssFile || !jsFile) {
  throw new Error('Could not find compiled CSS/JS assets in dist/assets. Run `npm run build` first.');
}

const css = fs.readFileSync(path.join(assetsDir, cssFile), 'utf8');
const js = fs
  .readFileSync(path.join(assetsDir, jsFile), 'utf8')
  .replace(/<\/script/gi, '<\\/script');
const svgIcon = fs.readFileSync(path.join(distDir, 'favicon.svg'), 'utf8');
const iconDataUri = `data:image/svg+xml;base64,${Buffer.from(svgIcon).toString('base64')}`;

html = html.replace(/<link rel="icon"[^>]*>/i, `<link rel="icon" type="image/svg+xml" href="${iconDataUri}" />`);
html = html.replace(/<link rel="manifest"[^>]*>/i, '');
html = html.replace(/<link rel="stylesheet"[^>]*href="[^"]*\.css"[^>]*>/i, () => `<style>\n${css}\n</style>`);
html = html.replace(
  /<script type="module"[^>]*src="[^"]*\.js"[^>]*><\/script>/i,
  () => `<script type="module">\n${js}\n</script>`
);

const outPath = path.join(outDir, 'RadiLite.html');
fs.writeFileSync(outPath, html, 'utf8');
console.log(`Built standalone single-file app: ${outPath} (${(fs.statSync(outPath).size / 1024).toFixed(1)} KB)`);
