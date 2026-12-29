const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, createUser, createBook, api } = require('./helpers');

let admin;
let reader;
let other;
let book;

before(async () => {
  await setup();
  admin = await createUser({ role: 'admin' });
  reader = await createUser();
  other = await createUser();
  book = await createBook(admin.token);
});
after(teardown);

const url = (page) => `/library/${book.id}/bookmarks${page === undefined ? '' : `/${page}`}`;
const list = async (who) => (await api('GET', url(), { token: who.token })).data.bookmarks;

test('a page can be bookmarked with or without a note, once per page', async () => {
  const plain = await api('PUT', url(30), { token: reader.token, body: {} });
  assert.equal(plain.status, 200);
  assert.equal(plain.data.bookmark.note, null);
  await api('PUT', url(12), { token: reader.token, body: { note: '  A great line  ' } });
  await api('PUT', url(30), { token: reader.token, body: { note: 'Added later' } });

  const saved = await list(reader);
  assert.deepEqual(saved.map((b) => [b.page, b.note]), [[12, 'A great line'], [30, 'Added later']]);
});

test('bookmarks are private to each reader', async () => {
  assert.deepEqual(await list(other), []);
  assert.equal((await api('DELETE', url(12), { token: other.token })).status, 404);
  assert.equal((await list(reader)).length, 2);
  assert.equal((await api('GET', url(), { token: admin.token })).status, 403);
  assert.equal((await api('GET', url())).status, 401);
});

test('invalid pages, notes and books are refused', async () => {
  for (const page of [0, -1, 'abc', 1.5]) {
    assert.equal((await api('PUT', url(page), { token: reader.token, body: {} })).status, 400, `page ${page}`);
  }
  assert.equal((await api('PUT', url(5), { token: reader.token, body: { note: 'x'.repeat(2001) } })).status, 400);
  assert.equal((await api('PUT', url(5), { token: reader.token, body: { note: 7 } })).status, 400);
  assert.equal((await api('PUT', '/library/999999/bookmarks/1', { token: reader.token, body: {} })).status, 404);
});

test('bookmarks can be removed, survive leaving the library, and go with the book', async () => {
  assert.equal((await api('DELETE', url(12), { token: reader.token })).status, 200);
  await api('POST', '/library', { token: reader.token, body: { bookId: book.id } });
  await api('DELETE', `/library/${book.id}`, { token: reader.token });
  assert.deepEqual((await list(reader)).map((b) => b.page), [30]);
  assert.equal((await api('DELETE', `/books/${book.id}`, { token: admin.token })).status, 200);
  assert.equal((await api('GET', url(), { token: reader.token })).status, 404);
});
