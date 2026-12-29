const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const { setup, teardown, createUser, createBook, api, url } = require('./helpers');
const linkedCover = require('../src/services/linkedCover');

// A small website standing in for the sources of linked covers.
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
const hits = {};
let site;
let admin;

before(async () => {
  await setup();
  admin = await createUser({ role: 'admin' });
  site = http.createServer((req, res) => {
    hits[req.url] = (hits[req.url] || 0) + 1;
    if (req.url === '/moved.jpg') return res.writeHead(302, { Location: '/fine.jpg' }).end();
    if (req.url === '/page.jpg') return res.writeHead(200, { 'Content-Type': 'image/jpeg' }).end('<script></script>');
    if (req.url === '/huge.jpg') return res.writeHead(200).end(Buffer.concat([JPG, Buffer.alloc(6 * 1024 * 1024)]));
    return res.writeHead(200, { 'Content-Type': 'image/jpeg' }).end(JPG);
  });
  await new Promise((resolve) => {
    site.listen(0, resolve);
  });
});
after(async () => {
  site.closeAllConnections();
  await new Promise((resolve) => {
    site.close(resolve);
  });
  await teardown();
});

const linkTo = (file) => `http://localhost:${site.address().port}${file}`;
const withCover = (file, more) => createBook(admin.token, { coverImageUrl: linkTo(file), ...more });
const cover = (book) => fetch(url(`/api${book.coverPath}`), { redirect: 'manual' });
const keyOf = (book) => book.coverPath.split('/').pop();

async function until(check) {
  for (let i = 0; i < 100 && !check(); i += 1) {
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
  }
  assert.ok(check(), 'timed out');
}

test('a linked cover is sent from the source first, then from a copy', async () => {
  const book = await withCover('/moved.jpg');
  const first = await cover(book);
  assert.equal(first.status, 302);
  assert.equal(first.headers.get('location'), linkTo('/moved.jpg'));
  assert.equal(first.headers.get('cache-control'), 'no-store');

  await until(() => linkedCover.findCopy(keyOf(book)));
  const second = await cover(book);
  assert.equal(second.status, 200);
  assert.equal(second.headers.get('content-type'), 'image/jpeg');
  assert.equal(second.headers.get('cross-origin-resource-policy'), 'cross-origin');
  assert.match(second.headers.get('cache-control'), /max-age=2592000, immutable/);
  assert.deepEqual(Buffer.from(await second.arrayBuffer()), JPG);
  await cover(book);
  assert.equal(hits['/moved.jpg'], 1);

  // Deleted by hand: sent from the source again, and copied again.
  fs.unlinkSync(linkedCover.findCopy(keyOf(book)));
  assert.equal((await cover(book)).status, 302);
  await until(() => linkedCover.findCopy(keyOf(book)));
  assert.equal((await cover(book)).status, 200);
});

test('only images of a sensible size are kept', async () => {
  for (const file of ['/page.jpg', '/huge.jpg']) {
    const book = await withCover(file);
    await cover(book);
    await until(() => hits[file] === 1);
    await new Promise((resolve) => {
      setTimeout(resolve, 200);
    });
    assert.equal((await cover(book)).status, 302, file);
    assert.equal(hits[file], 1, 'not tried again straight away');
    assert.ok(!fs.readdirSync(linkedCover.CACHE_DIR).some((name) => name.startsWith(keyOf(book))));
  }
});

test('missing covers are copied when the server starts, and go with the book', async () => {
  const book = await withCover('/start.jpg');
  const other = await withCover('/start.jpg');
  await linkedCover.copyMissing();
  await until(() => linkedCover.findCopy(keyOf(book)));
  const file = linkedCover.findCopy(keyOf(book));

  await api('DELETE', `/books/${book.id}`, { token: admin.token });
  assert.ok(fs.existsSync(file), 'another book still uses it');
  await api('DELETE', `/books/${other.id}`, { token: admin.token });
  assert.ok(!fs.existsSync(file));
  assert.equal((await cover(book)).status, 404);
});

test('only covers of books in the catalogue are served', async () => {
  assert.equal((await fetch(url(`/api/covers/${'a'.repeat(64)}`))).status, 404);
  assert.equal((await fetch(url('/api/covers/..%2F..%2F.env'))).status, 404);
  assert.equal((await createBook(admin.token)).coverPath, null);
  const uploaded = `http://localhost:4000/uploads/covers/${'b'.repeat(32)}.jpg`;
  assert.equal((await createBook(admin.token, { coverImageUrl: uploaded })).coverPath, null);
});
