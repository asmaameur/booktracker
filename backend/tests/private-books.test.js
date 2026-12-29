const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { setup, teardown, createUser, createBook, api, pool } = require('./helpers');
const env = require('../src/config/env');

const PDF = Buffer.from('%PDF-1.4 my own book %%EOF');
const PDF_FOLDER = path.join(env.uploadDir, 'pdfs');
let admin;
let alice;
let bob;

before(async () => {
  await setup();
  admin = await createUser({ role: 'admin' });
  alice = await createUser({ name: 'Alice' });
  bob = await createUser({ name: 'Bob' });
});
after(teardown);

const files = () => fs.readdirSync(PDF_FOLDER).length;
const upload = (who, title, { file = PDF, type = 'application/pdf', ...more } = {}) =>
  api('POST', `/my-books?${new URLSearchParams({ title, author: 'Own Author', genre: 'Horror', ...more })}`, {
    token: who.token,
    file,
    type,
  });
const suggest = (who, id) => api('PUT', `/my-books/${id}/suggestion`, { token: who.token, body: { confirmRights: true } });
const answer = (id, action, body) => api('POST', `/admin/suggestions/${id}/${action}`, { token: admin.token, body });
const notes = async (who, type) =>
  (await api('GET', '/notifications?limit=50', { token: who.token })).data.notifications.filter((n) => n.type === type);

test('an uploaded book is readable by its owner and nobody else', async () => {
  const { status, data } = await upload(alice, 'Zanzibar Diary', { publicationYear: '1999' });
  assert.equal(status, 201);
  assert.equal(data.book.isPrivate, true);
  assert.equal(data.book.publicationYear, 1999);
  const { id } = data.book;

  // The owner reads it like any other book.
  const pdf = await api('GET', `/books/${id}/pdf`, { token: alice.token });
  assert.deepEqual(Buffer.from(await pdf.res.arrayBuffer()), PDF);
  const saved = await api('PUT', `/library/${id}/progress`, { token: alice.token, body: { currentPage: 3, totalPages: 9 } });
  assert.equal(saved.status, 200);
  assert.equal((await api('PUT', `/library/${id}/bookmarks/2`, { token: alice.token, body: { note: 'mine' } })).status, 200);
  const shelf = (await api('GET', '/library', { token: alice.token })).data.items;
  assert.equal(shelf.find((item) => item.bookId === id).book.isPrivate, true);
  assert.equal((await api('GET', `/books/${id}/similar`, { token: alice.token })).status, 200);

  // Same genre and author, liked by both, so it would be recommended if it could be.
  const known = await createBook(admin.token, { title: 'Known Book', author: 'Own Author', genre: 'Horror' });
  for (const who of [alice, bob]) {
    await api('POST', '/library', { token: who.token, body: { bookId: known.id, readingStatus: 'read' } });
    await api('POST', `/books/${known.id}/reviews`, { token: who.token, body: { rating: 5 } });
  }

  // For anyone else it does not exist, whichever way they ask.
  for (const who of [bob, admin]) {
    for (const url of [`/books/${id}`, `/books/${id}/pdf`, `/books/${id}/similar`, `/books/${id}/reviews`]) {
      assert.equal((await api('GET', url, { token: who.token })).status, 404, url);
    }
  }
  const asBob = (method, url, body) => api(method, url, { token: bob.token, body });
  const attempts = [
    ['POST', '/library', { bookId: id, readingStatus: 'to_read' }],
    ['GET', `/library/${id}/progress`],
    ['PUT', `/library/${id}/progress`, { currentPage: 1 }],
    ['GET', `/library/${id}/bookmarks`],
    ['PUT', `/library/${id}/bookmarks/1`, {}],
    ['POST', `/books/${id}/reviews`, { rating: 1 }],
    ['PUT', `/my-books/${id}`, { title: 'Stolen', author: 'Bob', genre: 'Horror' }],
    ['PUT', `/my-books/${id}/suggestion`, { confirmRights: true }],
    ['DELETE', `/my-books/${id}/suggestion`],
    ['DELETE', `/my-books/${id}`],
  ];
  for (const [method, url, body] of attempts) {
    assert.equal((await asBob(method, url, body)).status, 404, `${method} ${url}`);
  }
  for (const [method, url, body] of [
    ['PUT', `/books/${id}`, { title: 'Taken', author: 'Admin', genre: 'Horror' }],
    ['DELETE', `/books/${id}?force=true`],
    ['POST', `/admin/suggestions/${id}/accept`],
    ['POST', `/admin/suggestions/${id}/decline`, { deleteBook: true }],
  ]) {
    assert.equal((await api(method, url, { token: admin.token, body })).status, 404, `${method} ${url}`);
  }

  // No list, count or suggestion of theirs mentions it.
  const lists = [
    '/books?limit=50',
    '/books?search=Zanzibar',
    '/books?genre=Horror',
    `/books/${known.id}`,
    `/books/${known.id}/similar`,
    '/notifications?limit=50',
  ];
  const forReaders = ['/library', '/recommendations?limit=12', '/stats/reading', '/requests', '/my-books'];
  const forAdmins = ['/admin/stats', '/admin/requests', '/admin/suggestions', '/admin/users'];
  for (const [who, urls] of [
    [bob, [...lists, ...forReaders]],
    [admin, [...lists, ...forAdmins]],
  ]) {
    for (const url of urls) {
      const answered = await api('GET', url, { token: who.token });
      assert.equal(answered.status, 200, url);
      assert.ok(!JSON.stringify(answered.data).includes('Zanzibar'), `${url} shows a private book`);
    }
  }
  for (const url of ['/books?limit=50', '/recommendations?limit=12']) {
    assert.ok(!JSON.stringify((await api('GET', url, { token: alice.token })).data).includes('Zanzibar'), `${url} for its owner`);
  }
  const { stats, totals } = { stats: (await api('GET', '/admin/stats', { token: admin.token })).data };
  assert.equal((totals ?? stats.totals).books, 1);
  assert.equal(stats.totals.libraryEntries, 2);
  const horror = (await api('GET', '/genres', { token: bob.token })).data.genres.find((g) => g.name === 'Horror');
  assert.equal(horror.count, 1);
  assert.equal((await api('POST', '/requests', { token: bob.token, body: { title: 'Zanzibar Diary', author: 'Own Author' } })).status, 201);
});

test('wrong files and links are refused, and leave nothing on disk', async () => {
  const before = files();
  assert.equal((await upload(alice, 'Fake', { file: Buffer.from('<html>') })).data.code, 'INVALID_FILE');
  assert.equal((await upload(alice, 'Image', { type: 'image/png' })).data.code, 'INVALID_FILE');
  assert.deepEqual(Object.keys((await upload(alice, '', { genre: '' })).data.errors).sort(), ['genre', 'title']);
  assert.ok((await upload(alice, 'Odd', { genre: 'No Such Genre' })).data.errors.genre);
  assert.equal((await upload(alice, 'known book')).data.code, 'BOOK_EXISTS');
  assert.equal((await upload(admin, 'Admin Book')).status, 403);
  assert.equal(files(), before);

  // A link is ignored, so the server never fetches an address a reader chose.
  const { book } = (await upload(alice, 'With Link', { pdfUrl: 'http://localhost/x.pdf', coverImageUrl: 'http://x.test/c.jpg' })).data;
  assert.match(book.pdfUrl, /\/uploads\/pdfs\/[a-f0-9]{32}\.pdf$/);
  assert.equal(book.coverImageUrl, null);
  const edited = await api('PUT', `/my-books/${book.id}`, {
    token: alice.token,
    body: { title: 'Renamed', author: 'Own Author', genre: 'History', pdfUrl: 'http://localhost/x.pdf' },
  });
  assert.equal(edited.data.book.title, 'Renamed');
  assert.equal(edited.data.book.genre, 'History');
  assert.equal(edited.data.book.pdfUrl, book.pdfUrl);

  assert.equal((await api('DELETE', `/library/${book.id}`, { token: alice.token })).data.code, 'PRIVATE_BOOK');
  assert.equal((await api('DELETE', `/my-books/${book.id}`, { token: alice.token })).status, 200);
  assert.equal(files(), before, 'the file goes with the book');
  assert.equal((await api('GET', `/books/${book.id}`, { token: alice.token })).status, 404);
});

test('an accepted suggestion joins the catalogue and everyone is told once', async () => {
  const { book } = (await upload(alice, 'Good Find')).data;
  await api('PUT', `/library/${book.id}/progress`, { token: alice.token, body: { currentPage: 4, totalPages: 9 } });
  await api('POST', '/requests', { token: bob.token, body: { title: 'good find', author: 'own author' } });
  const unsure = await api('PUT', `/my-books/${book.id}/suggestion`, { token: alice.token, body: {} });
  assert.equal(unsure.status, 400);

  assert.equal((await suggest(alice, book.id)).data.book.sharing, 'suggested');
  await suggest(alice, book.id);
  assert.equal((await notes(admin, 'new_suggestion')).length, 1);
  const [waiting] = (await api('GET', '/admin/suggestions', { token: admin.token })).data.suggestions;
  assert.deepEqual([waiting.id, waiting.readerName, waiting.pdfSize], [book.id, 'Alice', PDF.length]);
  assert.equal((await api('GET', '/admin/requests', { token: admin.token })).data.counts.suggestions, 1);
  assert.equal((await api('GET', `/books/${book.id}/pdf`, { token: admin.token })).status, 200);
  assert.equal((await api('GET', `/books/${book.id}`, { token: bob.token })).status, 404, 'still hidden from readers');
  const change = await api('PUT', `/my-books/${book.id}`, {
    token: alice.token,
    body: { title: 'Other', author: 'Other', genre: 'Horror' },
  });
  assert.equal(change.data.code, 'BOOK_SUGGESTED');

  assert.equal((await answer(book.id, 'accept')).status, 200);
  assert.equal((await answer(book.id, 'accept')).data.code, 'SUGGESTION_NOT_FOUND');
  assert.equal((await api('GET', `/books/${book.id}`, { token: bob.token })).data.book.isPrivate, false);
  assert.equal((await api('GET', `/books/${book.id}/pdf`, { token: bob.token })).status, 200);
  assert.equal((await notes(alice, 'suggestion_accepted')).length, 1);
  assert.equal((await notes(alice, 'new_book')).some((n) => n.book.id === book.id), false);
  assert.equal((await notes(bob, 'request_added')).some((n) => n.book.id === book.id), true);
  assert.equal((await notes(admin, 'new_suggestion')).length, 0);
  const entry = (await api('GET', `/books/${book.id}`, { token: alice.token })).data.libraryEntry;
  assert.equal(entry.currentPage, 4, 'the reader keeps their page');
  assert.equal((await api('DELETE', `/my-books/${book.id}`, { token: alice.token })).status, 404, 'it is no longer theirs');
});

test('a suggestion can be taken back, or declined with or without deleting the book', async () => {
  const { book } = (await upload(alice, 'Second Thoughts')).data;
  await suggest(alice, book.id);
  await api('DELETE', `/my-books/${book.id}/suggestion`, { token: alice.token });
  assert.equal((await api('GET', `/books/${book.id}`, { token: admin.token })).status, 404, 'admins lose access');
  assert.equal((await notes(admin, 'new_suggestion')).length, 0);
  assert.equal((await answer(book.id, 'accept')).status, 404);

  await suggest(alice, book.id);
  assert.equal((await answer(book.id, 'decline', { reason: 'Poor scan.' })).status, 200);
  const mine = (await api('GET', `/books/${book.id}`, { token: alice.token })).data.book;
  assert.deepEqual([mine.isPrivate, mine.sharing, mine.sharingReason], [true, 'declined', 'Poor scan.']);
  assert.equal((await api('GET', `/books/${book.id}`, { token: admin.token })).status, 404);
  assert.match((await notes(alice, 'suggestion_declined'))[0].message, /stays in your library, just for you\. Reason: Poor scan\./);

  const before = files();
  await suggest(alice, book.id);
  await answer(book.id, 'decline', { reason: 'In copyright.', deleteBook: true });
  assert.equal(files(), before - 1);
  const [told] = await notes(alice, 'suggestion_declined');
  assert.equal(told.book, null);
  assert.match(told.message, /the book was removed\. Reason: In copyright\./);
});

test('a book that joined the catalogue meanwhile is not added twice', async () => {
  const { book } = (await upload(alice, 'Twice')).data;
  await suggest(alice, book.id);
  await createBook(admin.token, { title: 'twice', author: 'own author' });
  assert.equal((await answer(book.id, 'accept')).data.code, 'BOOK_EXISTS');
  assert.equal((await api('GET', '/admin/suggestions', { token: admin.token })).data.suggestions.length, 1);
  await api('DELETE', `/my-books/${book.id}/suggestion`, { token: alice.token });
  assert.equal((await suggest(alice, book.id)).data.code, 'BOOK_EXISTS');
});

test('the limits hold, also for uploads at the same moment', async () => {
  const carol = await createUser({ name: 'Carol' });
  for (let i = 1; i < env.privateBooksMax; i += 1) assert.equal((await upload(carol, `Book ${i}`)).status, 201);
  const before = files();
  const both = await Promise.all([upload(carol, 'Last A'), upload(carol, 'Last B')]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  assert.equal(files(), before + 1);
  assert.equal((await upload(carol, 'One More')).data.code, 'PRIVATE_BOOKS_LIMIT');

  const dave = await createUser({ name: 'Dave' });
  const { book } = (await upload(dave, 'Heavy')).data;
  await pool.query('UPDATE books SET pdf_size = $2 WHERE id = $1', [book.id, env.privateBooksMaxMb * 1024 * 1024 - 5]);
  const full = await upload(dave, 'Too Much');
  assert.equal(full.data.code, 'PRIVATE_BOOKS_LIMIT');
  assert.match(full.data.message, /0 MB left/);

  // Deleting the account deletes the books and their files.
  const count = files();
  assert.equal((await api('DELETE', `/admin/users/${carol.user.id}`, { token: admin.token })).status, 200);
  assert.equal(files(), count - env.privateBooksMax);
  assert.equal((await pool.query('SELECT 1 FROM books WHERE owner_id = $1', [carol.user.id])).rowCount, 0);
});
