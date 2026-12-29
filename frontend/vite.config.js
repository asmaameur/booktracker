import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// PDF.js loads these files only when a book needs them: decoders for the
// images in scanned books (wasm), standard fonts, and character maps. They are
// served from /pdfjs/ in development and copied there by the build.
function pdfjsAssets() {
  const require = createRequire(import.meta.url);
  // The same copy of PDF.js that React-PDF uses.
  const root = path.dirname(createRequire(require.resolve('react-pdf')).resolve('pdfjs-dist/package.json'));
  const folders = ['wasm', 'standard_fonts', 'cmaps'];
  const types = { '.wasm': 'application/wasm', '.js': 'text/javascript' };

  return {
    name: 'pdfjs-assets',
    configureServer(server) {
      server.middlewares.use('/pdfjs', (req, res, next) => {
        const [folder, name] = decodeURIComponent(req.url.split('?')[0]).split('/').filter(Boolean);
        const file = path.join(root, String(folder), path.basename(String(name)));
        if (!folders.includes(folder) || !fs.existsSync(file)) return next();
        res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
        return fs.createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const folder of folders) {
        for (const name of fs.readdirSync(path.join(root, folder))) {
          this.emitFile({ type: 'asset', fileName: `pdfjs/${folder}/${name}`, source: fs.readFileSync(path.join(root, folder, name)) });
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), pdfjsAssets()],
  server: {
    port: 5173,
  },
});
