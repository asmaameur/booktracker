const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, createUser, createBook, api, pool } = require('./helpers');

let admin;
let reader;
let other;
const year = new Date().getFullYear();
const month = new Date().getMonth();

before(async () => {
  await setup();
  admin = await createUser({ role: 'admin' });
  reader = await createUser();
  other = await createUser();
});
after(teardown);

const stats = async (who) => (await api('GET', '/stats/reading', { token: who.token })).data.stats;

test('an empty year has no goal and zero everywhere', async () => {
  const s = await stats(reader);
  assert.equal(s.year, year);
  assert.equal(s.goal, null);
  assert.equal(s.finishedThisYear, 0);
  assert.equal(s.byMonth.length, 12);
  assert.equal(s.pages.lastWeek.length, 7);
  assert.equal(s.pages.thisWeek, 0);
});

test('a yearly goal is validated, set, changed and removed', async () => {
  for (const target of [0, 1001, 'ten', 2.5]) {
    const { status } = await api('PUT', '/stats/goal', { token: reader.token, body: { target } });
    assert.equal(status, 400, `target ${target}`);
  }
  const set = await api('PUT', '/stats/goal', { token: reader.token, body: { target: 4 } });
  assert.equal(set.status, 200);
  assert.deepEqual(set.data.stats.goal, { target: 4, finished: 0, percent: 0 });

  const changed = await api('PUT', '/stats/goal', { token: reader.token, body: { target: 2 } });
  assert.equal(changed.data.stats.goal.target, 2);
  assert.equal((await stats(other)).goal, null, 'goals are per reader');
});

test('finishing books counts towards this month and the goal', async () => {
  const a = await createBook(admin.token, { genre: 'Mystery' });
  const b = await createBook(admin.token, { genre: 'Mystery' });
  await api('POST', '/library', { token: reader.token, body: { bookId: a.id, readingStatus: 'read' } });
  await api('POST', '/library', { token: reader.token, body: { bookId: b.id } });
  await api('PATCH', `/library/${b.id}`, { token: reader.token, body: { readingStatus: 'read' } });

  const s = await stats(reader);
  assert.equal(s.finishedThisYear, 2);
  assert.equal(s.byMonth[month], 2);
  assert.deepEqual(s.goal, { target: 2, finished: 2, percent: 100 });
  assert.deepEqual(s.topGenres[0], { name: 'Mystery', count: 2 });
  assert.equal(s.recentlyFinished.length, 2);

  // Moving a book back to "reading" takes it out of the finished count.
  await api('PATCH', `/library/${b.id}`, { token: reader.token, body: { readingStatus: 'reading' } });
  assert.equal((await stats(reader)).finishedThisYear, 1);
});

test('only pages not reached before count as read', async () => {
  const book = await createBook(admin.token);
  const save = (currentPage) =>
    api('PUT', `/library/${book.id}/progress`, { token: reader.token, body: { currentPage, totalPages: 300 } });
  await save(20);
  await save(50);
  await save(30); // going back is not reading
  await save(40); // rereading
  await save(50);
  await save(60); // 10 new pages
  const s = await stats(reader);
  assert.equal(s.pages.thisWeek, 60);
  await save(5); // turning back does not lower the total
  assert.equal((await stats(reader)).pages.total, 60);
  assert.equal(s.pages.lastWeek.at(-1).pages, 60);
  assert.equal((await stats(other)).pages.thisWeek, 0);
});

test('a jump of more than 500 pages is not counted, but reading on from there is', async () => {
  const book = await createBook(admin.token);
  const save = (currentPage) =>
    api('PUT', `/library/${book.id}/progress`, { token: other.token, body: { currentPage, totalPages: 900 } });
  await save(10);
  await save(600);
  assert.equal((await stats(other)).pages.thisWeek, 10);
  await save(605);
  assert.equal((await stats(other)).pages.thisWeek, 15);
});

test('saving the same page several times at once counts it once', async () => {
  const third = await createUser();
  const book = await createBook(admin.token);
  const results = await Promise.all(
    Array.from({ length: 5 }, () =>
      api('PUT', `/library/${book.id}/progress`, { token: third.token, body: { currentPage: 30, totalPages: 300 } })
    )
  );
  assert.deepEqual(results.map((r) => r.status), [200, 200, 200, 200, 200]);
  assert.equal((await stats(third)).pages.thisWeek, 30);
});

test('a page beyond the end of the book is rejected and changes nothing', async () => {
  const third = await createUser();
  const book = await createBook(admin.token);
  const url = `/library/${book.id}/progress`;
  await api('PUT', url, { token: third.token, body: { currentPage: 10, totalPages: 20 } });
  assert.equal((await api('PUT', url, { token: third.token, body: { currentPage: 25 } })).status, 400);
  assert.equal((await api('GET', url, { token: third.token })).data.progress.currentPage, 10);
  assert.equal((await stats(third)).pages.thisWeek, 10);
});

test('stats are for readers only, and the goal can be removed', async () => {
  assert.equal((await api('GET', '/stats/reading', { token: admin.token })).status, 403);
  const removed = await api('DELETE', '/stats/goal', { token: reader.token });
  assert.equal(removed.status, 200);
  assert.equal(removed.data.stats.goal, null);
});

test('the streak counts days in a row, and survives until a day is missed', async () => {
  const who = await createUser();
  const setDays = async (...daysAgo) => {
    await pool.query('DELETE FROM reading_activity WHERE user_id = $1', [who.user.id]);
    for (const n of daysAgo) {
      await pool.query('INSERT INTO reading_activity (user_id, day, pages) VALUES ($1, CURRENT_DATE - $2::int, 5)', [who.user.id, n]);
    }
    return (await stats(who)).streak;
  };
  assert.deepEqual(await setDays(), { current: 0, best: 0, readToday: false });
  assert.deepEqual(await setDays(0), { current: 1, best: 1, readToday: true });
  assert.deepEqual(await setDays(1, 2, 3), { current: 3, best: 3, readToday: false });
  assert.deepEqual(await setDays(2, 3), { current: 0, best: 2, readToday: false });
  assert.deepEqual(await setDays(0, 1, 5, 6, 7, 8), { current: 2, best: 4, readToday: true });
});

test('rereading keeps the streak going without adding pages', async () => {
  const who = await createUser();
  const book = await createBook(admin.token);
  const save = (currentPage) =>
    api('PUT', `/library/${book.id}/progress`, { token: who.token, body: { currentPage, totalPages: 100 } });
  await save(50);
  await pool.query('UPDATE reading_activity SET day = CURRENT_DATE - 1 WHERE user_id = $1', [who.user.id]);
  await save(50); // the same page: nothing was read
  assert.equal((await stats(who)).streak.readToday, false);
  await save(40);
  const s = await stats(who);
  assert.deepEqual(s.streak, { current: 2, best: 2, readToday: true });
  assert.equal(s.pages.lastWeek.at(-1).pages, 0);
});

test('skipping to the last page can be saved without finishing the book', async () => {
  const who = await createUser();
  const book = await createBook(admin.token);
  const save = (body) => api('PUT', `/library/${book.id}/progress`, { token: who.token, body: { totalPages: 100, ...body } });
  assert.equal((await save({ currentPage: 100, finished: 'no' })).status, 400);
  assert.equal((await save({ currentPage: 100, finished: false })).data.progress.readingStatus, 'reading');
  assert.equal((await stats(who)).finishedThisYear, 0);
  assert.equal((await save({ currentPage: 100 })).data.progress.readingStatus, 'read');
  // A finished book stays finished when it is opened again.
  assert.equal((await save({ currentPage: 100, finished: false })).data.progress.readingStatus, 'read');
});
