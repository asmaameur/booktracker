// PDFs that a book links to on another website. The first reader gets them
// passed on from there, in the small pieces the PDF viewer asks for; the
// server then keeps a copy on disk (uploads/pdf-cache), so later pages and
// readers no longer wait for the other site.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const env = require('../config/env');
const { UPLOAD_ROOT } = require('../utils/uploads');

const CACHE_DIR = path.join(UPLOAD_ROOT, 'pdf-cache');
const MAX_BYTES = 100 * 1024 * 1024;

// How long a source may stay silent. It limits the wait for an answer and for
// each next piece, not the whole download, which can take minutes.
const STALL_MS = 30 * 1000;
// Copying waits until nobody has asked for a piece for a moment, so it does
// not slow down the page being opened.
const COPY_DELAY_MS = 4 * 1000;
const RETRY_COPY_MS = 10 * 60 * 1000;
const REDIRECT_TTL_MS = 10 * 60 * 1000;

const redirects = new Map(); // link -> { url, until }: saves a redirect per piece
const timers = new Map(); // link -> timer of a copy about to start
const copies = new Map(); // link -> promise of a copy being made
const failedAt = new Map(); // link -> when copying it last failed

function cachePath(link) {
  return path.join(CACHE_DIR, `${crypto.createHash('sha256').update(link).digest('hex')}.pdf`);
}

// Asks the source for the PDF, or for one `range` of it, trying a second time
// if it does not answer or has a passing problem (5xx). Call `stop` when done.
async function openSource(link, range) {
  const known = redirects.get(link);
  let url = known && known.until > Date.now() ? known.url : link;

  for (let attempt = 1; ; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), STALL_MS);
    try {
      const response = await fetch(url, {
        redirect: 'follow',
        signal: controller.signal,
        headers: { Range: range || 'bytes=0-', 'Accept-Encoding': 'identity' },
      });
      const passing = response.status >= 500 || (!response.ok && url !== link);
      if (!passing || attempt === 2) {
        if (response.ok && response.url !== link) {
          redirects.set(link, { url: response.url, until: Date.now() + REDIRECT_TTL_MS });
        }
        const stop = () => clearTimeout(timer);
        // Passes the data on and restarts the stall timer with every piece.
        const body = () =>
          Readable.fromWeb(response.body).compose(
            new Transform({
              transform(chunk, encoding, done) {
                timer.refresh();
                done(null, chunk);
              },
            })
          );
        return { response, body, stop };
      }
      if (response.body) await response.body.cancel().catch(() => {});
      clearTimeout(timer);
    } catch (err) {
      clearTimeout(timer);
      if (attempt === 2) throw err;
    }
    redirects.delete(link);
    url = link;
  }
}

// The copy on disk, or null. Marks it as just used, so it is deleted last.
async function findCopy(link) {
  const file = cachePath(link);
  try {
    const now = new Date();
    await fs.promises.utimes(file, now, now);
    return file;
  } catch {
    return null;
  }
}

// Deletes the copies that have not been opened for longest, once they take
// more room than PDF_CACHE_MAX_MB.
async function trimCache(maxBytes = env.pdfCacheMaxMb * 1024 * 1024) {
  const names = (await fs.promises.readdir(CACHE_DIR)).filter((name) => name.endsWith('.pdf'));
  const files = await Promise.all(
    names.map(async (name) => {
      const file = path.join(CACHE_DIR, name);
      const { size, mtimeMs } = await fs.promises.stat(file);
      return { file, size, mtimeMs };
    })
  );
  let total = files.reduce((sum, f) => sum + f.size, 0);
  for (const { file, size } of files.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
    if (total <= maxBytes) break;
    // Windows refuses to delete a file that is being read: leave it for next time.
    await fs.promises.unlink(file).then(
      () => {
        total -= size;
      },
      () => {}
    );
  }
}

async function download(link) {
  const target = cachePath(link);
  const partial = `${target}.${crypto.randomBytes(4).toString('hex')}.part`;
  const { response, body, stop } = await openSource(link);
  try {
    if (!response.ok || !response.body) throw new Error(`the source answered ${response.status}`);
    let size = 0;
    const check = new Transform({
      transform(chunk, encoding, done) {
        if (size === 0 && chunk.subarray(0, 5).toString('latin1') !== '%PDF-') return done(new Error('not a PDF file'));
        size += chunk.length;
        return done(size > MAX_BYTES ? new Error('the file is too large') : null, chunk);
      },
    });
    await pipeline(body(), check, fs.createWriteStream(partial, { flags: 'wx' }));
    const expected = Number(response.headers.get('content-length')) || size;
    if (size === 0 || (size !== expected && !response.headers.get('content-encoding'))) throw new Error('the download is incomplete');
    await fs.promises.rename(partial, target);
  } catch (err) {
    if (response.body && !response.bodyUsed) await response.body.cancel().catch(() => {});
    await fs.promises.unlink(partial).catch(() => {});
    throw err;
  } finally {
    stop();
  }
  await trimCache();
}

// Makes the copy now, unless it exists. Two calls at once share one download.
async function copyNow(link) {
  if (await findCopy(link)) return;
  if (!copies.has(link)) {
    copies.set(
      link,
      download(link).finally(() => copies.delete(link))
    );
  }
  await copies.get(link);
}

// Makes the copy in the background, once the reader has stopped loading.
function scheduleCopy(link, delay = COPY_DELAY_MS) {
  if (env.pdfCacheMaxMb <= 0 || copies.has(link)) return;
  if (Date.now() - (failedAt.get(link) ?? -Infinity) < RETRY_COPY_MS) return;
  clearTimeout(timers.get(link));
  const timer = setTimeout(() => {
    timers.delete(link);
    copyNow(link).then(
      () => failedAt.delete(link),
      (err) => {
        failedAt.set(link, Date.now());
        console.warn(`Could not keep a copy of ${link}: ${err.message}`);
      }
    );
  }, delay);
  timer.unref();
  timers.set(link, timer);
}

// Forgets the copy of a link that no book uses any more.
async function removeCopy(link) {
  clearTimeout(timers.get(link));
  timers.delete(link);
  await fs.promises.unlink(cachePath(link)).catch(() => {});
}

// Creates the folder and clears downloads cut short by a restart.
function prepareCache() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  for (const name of fs.readdirSync(CACHE_DIR)) {
    if (name.endsWith('.part')) fs.rmSync(path.join(CACHE_DIR, name), { force: true });
  }
}

module.exports = { MAX_BYTES, openSource, findCopy, copyNow, scheduleCopy, removeCopy, trimCache, prepareCache, cachePath };
