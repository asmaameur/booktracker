// Files uploaded by admins (book covers and PDFs), stored on the server's disk
// under backend/uploads/ (or UPLOAD_DIR). Each file gets a random name; the book keeps the
// file's full URL in cover_image_url or pdf_url, like an external link.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const env = require('../config/env');
const { pool } = require('../config/db');

const UPLOAD_ROOT = path.resolve(env.uploadDir);

const KINDS = {
  cover: {
    folder: 'covers',
    maxBytes: 5 * 1024 * 1024,
    mimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    label: 'a JPG, PNG or WebP image',
  },
  avatar: {
    folder: 'avatars',
    maxBytes: 2 * 1024 * 1024,
    mimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    label: 'a JPG, PNG or WebP image',
  },
  pdf: {
    folder: 'pdfs',
    maxBytes: 100 * 1024 * 1024,
    mimeTypes: ['application/pdf'],
    label: 'a PDF file',
  },
};

// Matches the URLs this server hands out, e.g. http://host/uploads/covers/<32 hex>.jpg
const UPLOAD_URL_PATTERN = /\/uploads\/(covers|avatars|pdfs)\/([a-f0-9]{32}\.(?:jpg|png|webp|pdf))$/;

function ensureUploadFolders() {
  for (const { folder } of Object.values(KINDS)) {
    fs.mkdirSync(path.join(UPLOAD_ROOT, folder), { recursive: true });
  }
  // Uploads cut short by a restart.
  const pdfs = path.join(UPLOAD_ROOT, KINDS.pdf.folder);
  for (const name of fs.readdirSync(pdfs)) {
    if (name.endsWith('.part')) fs.rmSync(path.join(pdfs, name), { force: true });
  }
}

// Identifies the file type from its first bytes, so a renamed file cannot
// pass for an image or a PDF. Returns the file extension, or null.
function detectExtension(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'png';
  }
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    return 'webp';
  }
  if (buffer.length >= 5 && buffer.toString('ascii', 0, 5) === '%PDF-') return 'pdf';
  return null;
}

async function saveUpload(kind, buffer) {
  const name = `${crypto.randomBytes(16).toString('hex')}.${detectExtension(buffer)}`;
  const folder = KINDS[kind].folder;
  await fs.promises.writeFile(path.join(UPLOAD_ROOT, folder, name), buffer, { flag: 'wx' });
  return `/uploads/${folder}/${name}`;
}

// Saves a PDF straight from the request to disk, so big files do not fill the
// memory. The caller has checked Content-Length, which limits what arrives.
// Returns the file's path, or null when it is not a PDF.
async function receivePdf(req) {
  const relative = `/uploads/${KINDS.pdf.folder}/${crypto.randomBytes(16).toString('hex')}.pdf`;
  const target = path.join(UPLOAD_ROOT, relative.slice('/uploads/'.length));
  const partial = `${target}.part`;
  try {
    await pipeline(req, fs.createWriteStream(partial, { flags: 'wx' }));
    const file = await fs.promises.open(partial);
    const { buffer, bytesRead } = await file.read(Buffer.alloc(16), 0, 16, 0).finally(() => file.close());
    if (detectExtension(buffer.subarray(0, bytesRead)) !== 'pdf') {
      await fs.promises.unlink(partial);
      return null;
    }
    await fs.promises.rename(partial, target);
    return relative;
  } catch (err) {
    await fs.promises.unlink(partial).catch(() => {});
    throw err;
  }
}

// The file on disk behind one of our upload URLs, or null for external links.
function localPathFor(url) {
  if (!url) return null;
  let pathname;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return null;
  }
  const match = UPLOAD_URL_PATTERN.exec(pathname);
  return match ? path.join(UPLOAD_ROOT, match[1], match[2]) : null;
}

// Deletes uploaded files that no book uses any more (after a book is edited
// or deleted). Files still in use are left alone.
// `removeCopy(url)` is called for unused external links, which may have a copy.
async function removeUnusedUploads(urls, { removeCopy, db = pool } = {}) {
  for (const url of new Set(urls.filter(Boolean))) {
    const file = localPathFor(url);
    if (!file && !removeCopy) continue;
    const { rowCount } = await db.query('SELECT 1 FROM books WHERE cover_image_url = $1 OR pdf_url = $1 LIMIT 1', [url]);
    if (rowCount === 0) {
      if (file) await fs.promises.unlink(file).catch(() => {});
      else await removeCopy(url);
    }
  }
}

// Deletes one uploaded file (for example a replaced profile picture).
async function deleteUpload(url) {
  const file = localPathFor(url);
  if (file) await fs.promises.unlink(file).catch(() => {});
}

module.exports = { deleteUpload, UPLOAD_ROOT, KINDS, ensureUploadFolders, detectExtension, saveUpload, receivePdf, localPathFor, removeUnusedUploads };
