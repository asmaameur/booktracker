const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, createUser, createBook, api } = require('./helpers');
const { recommend } = require('../src/services/recommender');

let admin;
let reader;
const books = {};

before(async () => {
  await setup();
  admin = await createUser({ role: 'admin' });
  reader = await createUser();
  books.horror1 = await createBook(admin.token, { genre: 'Horror', title: 'Horror One' });
  books.horror2 = await createBook(admin.token, { genre: 'Horror', title: 'Horror Two' });
  books.thriller = await createBook(admin.token, { genre: 'Thriller', title: 'Thriller One' });
  books.romance1 = await createBook(admin.token, { genre: 'Romance', title: 'Romance One' });
  books.romance2 = await createBook(admin.token, { genre: 'Romance', title: 'Romance Two' });
  books.fiction = await createBook(admin.token, { genre: 'Fiction', title: 'Fiction One' });
});
after(teardown);

test('favourite genres are validated, saved and cleared', async () => {
  const unknown = await api('PUT', '/preferences/genres', { token: reader.token, body: { genres: ['Cooking'] } });
  assert.equal(unknown.status, 400);
  const notList = await api('PUT', '/preferences/genres', { token: reader.token, body: { genres: 'Horror' } });
  assert.equal(notList.status, 400);

  const saved = await api('PUT', '/preferences/genres', { token: reader.token, body: { genres: ['Thriller', 'horror'] } });
  assert.equal(saved.status, 200);
  assert.deepEqual((await api('GET', '/preferences/genres', { token: reader.token })).data.genres, ['Horror', 'Thriller']);

  await api('PUT', '/preferences/genres', { token: reader.token, body: { genres: [] } });
  assert.deepEqual((await api('GET', '/preferences/genres', { token: reader.token })).data.genres, []);
});

test('without favourite genres, the reader is invited to choose some', async () => {
  const { data } = await api('GET', '/recommendations', { token: reader.token });
  assert.equal(data.hasPreferences, false);
  assert.ok(data.books.length > 0);
});

test('favourite genres come first, and books in the library are left out', async () => {
  await api('PUT', '/preferences/genres', { token: reader.token, body: { genres: ['Horror', 'Thriller'] } });
  await api('POST', '/library', { token: reader.token, body: { bookId: books.horror1.id, readingStatus: 'read' } });

  const { data } = await api('GET', '/recommendations?limit=24', { token: reader.token });
  assert.equal(data.hasPreferences, true);
  const titles = data.books.map((b) => b.title);
  assert.deepEqual(new Set(titles.slice(0, 2)), new Set(['Horror Two', 'Thriller One']));
  assert.ok(!titles.includes('Horror One'));
  assert.equal(titles.length, 5);
  assert.match(data.books[0].recommendation.reason, /^Because you like/);
});

test('low ratings push a genre down', async () => {
  const other = await createUser();
  await api('POST', `/books/${books.romance1.id}/reviews`, { token: other.token, body: { rating: 1 } });
  const { data } = await api('GET', '/recommendations?limit=24', { token: other.token });
  const titles = data.books.map((b) => b.title);
  assert.ok(titles.indexOf('Romance Two') > titles.indexOf('Fiction One'));
});

test('“Readers also liked” uses shared fans first, then the same genre', async () => {
  const fans = [await createUser(), await createUser()];
  for (const fan of fans) {
    await api('POST', `/books/${books.horror2.id}/reviews`, { token: fan.token, body: { rating: 5 } });
    await api('POST', `/books/${books.romance2.id}/reviews`, { token: fan.token, body: { rating: 4 } });
  }
  const { status, data } = await api('GET', `/books/${books.horror2.id}/similar`, { token: reader.token });
  assert.equal(status, 200);
  assert.equal(data.basedOnReaders, true);
  assert.equal(data.books[0].title, 'Romance Two');
  assert.equal(data.books[0].similarity.sharedFans, 2);
  assert.ok(data.books.some((b) => b.title === 'Horror One'), 'same genre fills the list');
  assert.ok(data.books.every((b) => b.id !== books.horror2.id));

  const lonely = await api('GET', `/books/${books.thriller.id}/similar`, { token: reader.token });
  assert.equal(lonely.data.basedOnReaders, false);
  assert.equal((await api('GET', '/books/999999/similar', { token: reader.token })).status, 404);
});

test('a liked book brings up its author and what similar readers liked', async () => {
  const me = await createUser();
  const twin = await createUser();
  const liked = await createBook(admin.token, { genre: 'Mystery', title: 'Liked', author: 'Ann Author' });
  const sameAuthor = await createBook(admin.token, { genre: 'History', title: 'Same Author', author: 'ann author' });
  const twinPick = await createBook(admin.token, { genre: 'Technology', title: 'Twin Pick', author: 'Someone' });
  const review = (who, book, rating) => api('POST', `/books/${book.id}/reviews`, { token: who.token, body: { rating } });
  await review(me, liked, 5);
  await review(twin, liked, 5);
  await review(twin, twinPick, 5);

  const { data } = await api('GET', '/recommendations?limit=24', { token: me.token });
  const reasons = Object.fromEntries(data.books.map((b) => [b.title, b.recommendation.reason]));
  assert.deepEqual(new Set(data.books.slice(0, 2).map((b) => b.title)), new Set(['Same Author', 'Twin Pick']));
  assert.equal(reasons['Same Author'], 'More by ann author');
  assert.equal(reasons['Twin Pick'], 'Readers who liked “Liked” also liked this');
  assert.ok(!('Liked' in reasons), 'a reviewed book is not suggested');

  const similar = await api('GET', `/books/${sameAuthor.id}/similar`, { token: me.token });
  assert.equal(similar.data.books[0].title, 'Liked');
  assert.equal(similar.data.books[0].similarity.reason, 'Also by Ann Author');
});

// The scoring on its own, without the database.
const book = (id, over = {}) => ({
  id, title: `Book ${id}`, author: `Author ${id}`, genreId: 1, genre: 'Horror',
  hasPdf: true, ratingAverage: null, ratingCount: 0, readerCount: 0, ...over,
});
const pick = (over) =>
  recommend({ userId: 1, mine: [], others: [], favouriteGenreIds: [], limit: 6, day: '2026-01-01', ...over });

test('suggestions are varied, even with one favourite genre', () => {
  const catalogue = Array.from({ length: 40 }, (_, i) => book(i + 1, { genreId: (i % 4) + 1 }));
  const ids = pick({ books: catalogue, favouriteGenreIds: [1] }).map((p) => p.id);
  const genres = ids.map((id) => ((id - 1) % 4) + 1);
  assert.equal(genres[0], 1);
  assert.ok(genres.filter((g) => g === 1).length >= 3, 'mostly the favourite genre');
  assert.ok(new Set(genres).size > 1, 'but not only that');

  const sameAuthor = Array.from({ length: 10 }, (_, i) => book(i + 1, { author: i < 6 ? 'Prolific' : `Other ${i}` }));
  const authors = pick({ books: sameAuthor, limit: 4 }).map((p) => (p.id <= 6 ? 'Prolific' : 'Other'));
  assert.ok(authors.filter((a) => a === 'Prolific').length <= 1);
});

test('many good ratings beat a single perfect one', () => {
  const books = [
    book(1, { ratingAverage: 5, ratingCount: 1 }),
    book(2, { ratingAverage: 4.7, ratingCount: 40, genreId: 2 }),
    book(3, { ratingAverage: 2, ratingCount: 40, genreId: 3 }),
  ];
  assert.deepEqual(pick({ books }).map((p) => p.id), [2, 1, 3]);
});

test('a disliked author goes down, and readers with other tastes do not count', () => {
  const books = [book(1, { author: 'Bad' }), book(2, { author: 'Bad', genreId: 2 }), book(3, { genreId: 3 }), book(4, { genreId: 4 })];
  const disliked = pick({ books, mine: [{ bookId: 1, status: 'read', rating: 1 }] });
  assert.equal(disliked.at(-1).id, 2);
  const stranger = [{ userId: 9, bookId: 1, status: 'read', rating: 1 }, { userId: 9, bookId: 4, status: 'read', rating: 5 }];
  const picks = pick({ books, mine: [{ bookId: 1, status: 'read', rating: 5 }], others: stranger });
  assert.ok(picks.every((p) => !p.reason.startsWith('Readers who liked')));
});

test('the order is stable within a day, and nothing is invented for an empty catalogue', () => {
  const books = Array.from({ length: 30 }, (_, i) => book(i + 1, { genreId: i + 1 }));
  assert.deepEqual(pick({ books }), pick({ books }));
  assert.notDeepEqual(pick({ books }), pick({ books, day: '2026-01-02' }));
  assert.deepEqual(pick({ books: [] }), []);
  assert.deepEqual(pick({ books: [book(1)], mine: [{ bookId: 1, status: 'to_read', rating: null }] }), []);
});
