// Copies of the book covers that are linked from other websites. Those sites
// can take several seconds per image, so the server keeps each one on disk
// (uploads/cover-cache) and sends it from there. A copy is named after its
// link's hash: a new link gets a new address, so browsers can keep the image.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bookModel = require('../models/bookModel');
const { UPLOAD_ROOT, KINDS, detectExtension } = require('../utils/uploads');
const { coverKey } = require('../utils/covers');

const CACHE_DIR = path.join(UPLOAD_ROOT, 'cover-cache');
const TIMEOUT_MS = 30 * 1000;
const RETRY_MS = 10 * 60 * 1000;
const AT_ONCE = 3; // downloads at a time, to go easy on the other website

const files = new Map(); // key -> file name of the copy
const waiting = new Map(); // key -> link still to be copied, or being copied
const failedAt = new Map(); // key -> when copying it last failed
const queue = [];
let running = 0;

async function download(key, link) {
  const response = await fetch(link, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok || !response.body) throw new Error(`the source answered ${response.status}`);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > KINDS.cover.maxBytes) throw new Error('the image is too large');
    chunks.push(chunk);
  }
  const image = Buffer.concat(chunks);
  const extension = detectExtension(image);
  if (!extension || extension === 'pdf') throw new Error('not a JPG, PNG or WebP image');

  // Written under another name first, so a half-written file is never sent.
  const name = `${key}.${extension}`;
  const partial = path.join(CACHE_DIR, `${key}.${crypto.randomBytes(4).toString('hex')}.part`);
  await fs.promises.writeFile(partial, image);
  await fs.promises.rename(partial, path.join(CACHE_DIR, name));
  // The book may have been deleted, or its cover changed, in the meantime.
  if (waiting.has(key)) files.set(key, name);
  else await fs.promises.unlink(path.join(CACHE_DIR, name));
}

function work() {
  while (running < AT_ONCE && queue.length) {
    const key = queue.shift();
    const link = waiting.get(key);
    if (!link) continue;
    running += 1;
    download(key, link)
      .then(() => failedAt.delete(key))
      .catch((err) => {
        failedAt.set(key, Date.now());
        console.warn(`Could not keep a copy of the cover ${link}: ${err.message}`);
      })
      .finally(() => {
        waiting.delete(key);
        running -= 1;
        work();
      });
  }
}

// Copies a cover in the background, unless that is done or under way.
function startCopy(link) {
  const key = coverKey(link);
  if (files.has(key) || waiting.has(key)) return;
  if (Date.now() - (failedAt.get(key) ?? -Infinity) < RETRY_MS) return;
  waiting.set(key, link);
  queue.push(key);
  work();
}

// The copy on disk, or null.
function findCopy(key) {
  return files.has(key) ? path.join(CACHE_DIR, files.get(key)) : null;
}

// Forgets the copy of a link that no book uses any more.
async function removeCopy(link) {
  const key = coverKey(link);
  const file = findCopy(key);
  waiting.delete(key);
  files.delete(key);
  if (file) await fs.promises.unlink(file).catch(() => {});
}

// Creates the folder, lists the copies in it and clears unfinished ones.
function prepareCache() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  for (const name of fs.readdirSync(CACHE_DIR)) {
    const match = /^([a-f0-9]{64})\.(jpg|png|webp)$/.exec(name);
    if (match) files.set(match[1], name);
    else if (name.endsWith('.part')) fs.rmSync(path.join(CACHE_DIR, name), { force: true });
  }
}

// Copies every cover that has no copy yet (when the server starts).
async function copyMissing() {
  for (const link of await bookModel.findLinkedCovers()) startCopy(link);
}

module.exports = { CACHE_DIR, prepareCache, copyMissing, startCopy, findCopy, removeCopy };
