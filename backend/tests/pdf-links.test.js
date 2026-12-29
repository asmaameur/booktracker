const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const { setup, teardown, createUser, createBook, api, url } = require('./helpers');
const linkedPdf = require('../src/services/linkedPdf');

// A small website standing in for the sources of linked PDFs.
const PDF = Buffer.from('%PDF-1.4 test file %%EOF');
const hits = {};
let site;
let admin;

before(async () => {
  await setup();
  admin = await createUser({ role: 'admin' });
  site = http.createServer((req, res) => {
    hits[req.url] = (hits[req.url] || 0) + 1;
    const first = hits[req.url] === 1;
    if (req.url === '/drops.pdf' && first) return req.socket.destroy();
    if (req.url === '/busy.pdf' && first) return res.writeHead(503).end();
    if (req.url === '/down.pdf') return res.writeHead(503).end();
    if (req.url === '/missing.pdf') return res.writeHead(404).end();
    if (req.url === '/page.pdf') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<p>Hello</p>');
    if (req.url === '/fake.pdf') return res.writeHead(200, { 'Content-Type': 'application/pdf' }).end('not really');
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    if (range && req.url !== '/whole.pdf') {
      const start = Number(range[1]);
      const end = range[2] ? Math.min(Number(range[2]), PDF.length - 1) : PDF.length - 1;
      if (start >= PDF.length) return res.writeHead(416).end();
      const part = PDF.subarray(start, end + 1);
      const headers = { 'Content-Type': 'application/pdf', 'Content-Length': part.length };
      return res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${PDF.length}` }).end(part);
    }
    return res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': PDF.length }).end(PDF);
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

async function open(file) {
  const book = await createBook(admin.token, { pdfUrl: linkTo(file) });
  return api('GET', `/books/${book.id}/pdf`, { token: admin.token });
}

test('a linked PDF is passed on, with a second try after a passing problem', async () => {
  for (const file of ['/fine.pdf', '/drops.pdf', '/busy.pdf']) {
    const { status, res } = await open(file);
    assert.equal(status, 200, file);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PDF, file);
  }
  assert.equal(hits['/fine.pdf'], 1);
  assert.equal(hits['/drops.pdf'], 2);
});

test('a PDF that stays unavailable gives a clear error', async () => {
  const down = await open('/down.pdf');
  assert.equal(down.status, 502);
  assert.equal(down.data.code, 'PDF_UNAVAILABLE');
  assert.equal(hits['/down.pdf'], 2);
  assert.equal((await open('/missing.pdf')).data.code, 'PDF_UNAVAILABLE');
  assert.equal(hits['/missing.pdf'], 1, 'a 404 is final');
  assert.equal((await open('/page.pdf')).data.code, 'PDF_INVALID');
});

// Opens a book's PDF, or one range of it.
async function part(book, range) {
  const res = await fetch(url(`/api/books/${book.id}/pdf`), {
    headers: { Authorization: `Bearer ${admin.token}`, ...(range && { Range: range }) },
  });
  return { status: res.status, headers: res.headers, body: Buffer.from(await res.arrayBuffer()) };
}

test('parts of a linked PDF are passed on, then served from a copy', async () => {
  const book = await createBook(admin.token, { pdfUrl: linkTo('/parts.pdf') });
  const check = async () => {
    const whole = await part(book);
    assert.equal(whole.status, 200);
    assert.equal(whole.headers.get('accept-ranges'), 'bytes');
    assert.equal(whole.headers.get('content-length'), String(PDF.length));
    assert.deepEqual(whole.body, PDF);
    const some = await part(book, 'bytes=5-9');
    assert.equal(some.status, 206);
    assert.equal(some.headers.get('content-range'), `bytes 5-9/${PDF.length}`);
    assert.deepEqual(some.body, PDF.subarray(5, 10));
    const beyond = await part(book, 'bytes=9999-');
    assert.equal(beyond.status, 416);
    assert.equal(JSON.parse(beyond.body).code, 'INVALID_RANGE');
  };
  await check();
  await linkedPdf.copyNow(book.pdfUrl);
  const before = hits['/parts.pdf'];
  await check();
  assert.equal(hits['/parts.pdf'], before, 'the source is not asked again');
});

test('a source that cannot send parts still works, without offering them', async () => {
  const book = await createBook(admin.token, { pdfUrl: linkTo('/whole.pdf') });
  const whole = await part(book);
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get('accept-ranges'), null);
  assert.deepEqual(whole.body, PDF);
});

test('the copy is made once, only of real PDFs, and goes with the book', async () => {
  const link = linkTo('/once.pdf');
  const book = await createBook(admin.token, { pdfUrl: link });
  await Promise.all([linkedPdf.copyNow(link), linkedPdf.copyNow(link)]);
  assert.equal(hits['/once.pdf'], 1);
  assert.ok(fs.existsSync(linkedPdf.cachePath(link)));
  await api('DELETE', `/books/${book.id}`, { token: admin.token });
  assert.ok(!fs.existsSync(linkedPdf.cachePath(link)));

  await assert.rejects(linkedPdf.copyNow(linkTo('/fake.pdf')), /not a PDF/);
  await assert.rejects(linkedPdf.copyNow(linkTo('/missing.pdf')), /404/);
  assert.ok(!fs.existsSync(linkedPdf.cachePath(linkTo('/fake.pdf'))));
});

test('the copies opened longest ago are deleted when room runs out', async () => {
  const [old, recent] = [linkTo('/old.pdf'), linkTo('/recent.pdf')];
  await linkedPdf.copyNow(old);
  await linkedPdf.copyNow(recent);
  const past = new Date(Date.now() - 86400000);
  fs.utimesSync(linkedPdf.cachePath(old), past, past);
  await linkedPdf.trimCache(PDF.length);
  assert.ok(!fs.existsSync(linkedPdf.cachePath(old)));
  assert.ok(fs.existsSync(linkedPdf.cachePath(recent)));
});
