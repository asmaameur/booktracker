const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { setup, teardown, createUser, createBook, api } = require('./helpers');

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

async function open(file) {
  const book = await createBook(admin.token, { pdfUrl: `http://localhost:${site.address().port}${file}` });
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
