const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, createUser, createBook, api, pool } = require('./helpers');

let admin;
let alice;
let bob;
let carol;

before(async () => {
  await setup();
  admin = await createUser({ role: 'admin' });
  alice = await createUser({ name: 'Alice' });
  bob = await createUser({ name: 'Bob' });
  carol = await createUser({ name: 'Carol' });
});
after(teardown);

const ask = (who, title, more) =>
  api('POST', '/requests', { token: who.token, body: { title, author: 'Some Author', ...more } });
const mine = async (who) => (await api('GET', '/requests', { token: who.token })).data.mine;
const others = async (who) => (await api('GET', '/requests', { token: who.token })).data.others;
const forAdmin = async (status = 'waiting') =>
  (await api('GET', `/admin/requests?status=${status}`, { token: admin.token })).data;
const notes = async (who, type) =>
  (await api('GET', '/notifications?limit=50', { token: who.token })).data.notifications.filter((n) => n.type === type);

test('readers asking for the same book share one request', async () => {
  const first = await ask(alice, 'Shared Book', { note: 'For my book club' });
  assert.equal(first.status, 201);
  assert.equal(first.data.request.status, 'waiting');
  assert.equal((await notes(admin, 'new_request'))[0].message, 'Alice would like to read "Shared Book" by Some Author.');

  const second = await ask(bob, '  shared   BOOK ');
  assert.equal(second.status, 200);
  assert.equal(second.data.joined, true);
  assert.equal(second.data.request.id, first.data.request.id);
  assert.equal(second.data.request.supporterCount, 2);
  assert.equal((await notes(admin, 'new_request')).length, 1, 'admins are told once');

  // Asking again without a note keeps the first one.
  await ask(alice, 'Shared Book');
  assert.equal((await mine(alice))[0].note, 'For my book club');
  assert.equal((await mine(alice))[0].supporterCount, 2);

  const seen = (await others(carol))[0];
  assert.equal(seen.title, 'Shared Book');
  assert.ok(!('note' in seen) && !('notes' in seen), 'notes are only for admins');
  assert.deepEqual((await forAdmin()).requests[0].notes, [{ name: 'Alice', note: 'For my book club' }]);
});

test('the most wanted books come first; support can be taken back', async () => {
  const { request } = (await ask(alice, 'Less Wanted')).data;
  assert.deepEqual((await forAdmin()).requests.map((r) => r.title), ['Shared Book', 'Less Wanted']);
  for (const who of [bob, carol, carol]) {
    assert.equal((await api('PUT', `/requests/${request.id}/support`, { token: who.token })).status, 200);
  }
  assert.equal((await forAdmin()).requests[0].title, 'Less Wanted');
  assert.equal((await forAdmin()).requests[0].supporterCount, 3);

  const withdraw = (who) => api('DELETE', `/requests/${request.id}/support`, { token: who.token });
  assert.equal((await withdraw(alice)).status, 200);
  assert.equal((await withdraw(alice)).status, 404);
  await withdraw(bob);
  assert.equal((await others(alice)).find((r) => r.id === request.id).supporterCount, 1);
  await withdraw(carol);
  assert.equal((await forAdmin()).requests.some((r) => r.id === request.id), false, 'gone with its last supporter');
});

test('adding the book answers the request and tells the readers who asked', async () => {
  const { request } = (await ask(alice, 'Mispeled Title')).data;
  await api('PUT', `/requests/${request.id}/support`, { token: bob.token });
  const book = await createBook(admin.token, { title: 'Misspelled Title', author: 'Some Author', requestId: request.id });

  for (const who of [alice, bob]) {
    const told = (await notes(who, 'request_added')).filter((n) => n.book.id === book.id);
    assert.equal(told.length, 1);
    assert.equal(told[0].message, 'The book you asked for is here: "Misspelled Title" by Some Author.');
    assert.equal((await notes(who, 'new_book')).some((n) => n.book.id === book.id), false, 'not told twice');
  }
  assert.equal((await notes(carol, 'new_book')).some((n) => n.book.id === book.id), true);

  const answered = (await mine(alice)).find((r) => r.id === request.id);
  assert.equal(answered.status, 'added');
  assert.equal(answered.bookId, book.id);

  // Added without starting from the request: recognised by title and author.
  await createBook(admin.token, { title: 'SHARED book', author: 'some author' });
  assert.equal((await mine(bob)).find((r) => r.title === 'Shared Book').status, 'added');
  assert.equal((await forAdmin()).counts.added, 2);

  // The answer stays when the book is deleted later.
  await api('DELETE', `/books/${book.id}?force=true`, { token: admin.token });
  const after = (await mine(alice)).find((r) => r.id === request.id);
  assert.deepEqual([after.status, after.bookId], ['added', null]);
});

test('a declined request gives the reason, and cannot be answered twice', async () => {
  const { request } = (await ask(alice, 'Not Possible')).data;
  const decline = () =>
    api('POST', `/admin/requests/${request.id}/decline`, { token: admin.token, body: { reason: 'Still in copyright.' } });
  const { status, data } = await decline();
  assert.equal(status, 200);
  assert.equal(data.notifiedReaders, 1);
  assert.equal(
    (await notes(alice, 'request_declined'))[0].message,
    'Your request for "Not Possible" was declined. Reason: Still in copyright.'
  );
  assert.equal((await mine(alice))[0].reason, 'Still in copyright.');
  assert.equal((await decline()).data.code, 'REQUEST_CLOSED');
  assert.equal((await api('PUT', `/requests/${request.id}/support`, { token: bob.token })).data.code, 'REQUEST_CLOSED');
  assert.equal((await api('DELETE', `/requests/${request.id}/support`, { token: alice.token })).status, 409);
  assert.equal((await ask(bob, 'Not Possible')).status, 201, 'it can be asked for again');
});

test('books in the catalogue, wrong input and other roles are refused', async () => {
  const book = await createBook(admin.token, { title: 'Already Here', author: 'Some Author' });
  const exists = await ask(alice, 'already here');
  assert.equal(exists.status, 409);
  assert.equal(exists.data.code, 'BOOK_EXISTS');
  assert.equal(exists.data.bookId, book.id);

  const empty = await api('POST', '/requests', { token: alice.token, body: { title: ' ', note: 'x'.repeat(501) } });
  assert.deepEqual(Object.keys(empty.data.errors).sort(), ['author', 'note', 'title']);
  assert.equal((await api('GET', '/requests')).status, 401);
  assert.equal((await ask(admin, 'Admin Book')).status, 403);
  assert.equal((await api('GET', '/admin/requests', { token: alice.token })).status, 403);
  assert.equal((await api('GET', '/admin/requests?status=odd', { token: admin.token })).status, 400);
  assert.equal((await api('GET', '/admin/requests/99999', { token: admin.token })).data.code, 'REQUEST_NOT_FOUND');
});

test('two readers asking at the same moment still share one request', async () => {
  const results = await Promise.all([alice, bob, carol].map((who) => ask(who, 'Same Moment')));
  assert.equal(new Set(results.map((r) => r.data.request.id)).size, 1);
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.equal((await mine(alice)).find((r) => r.title === 'Same Moment').supporterCount, 3);
});

test('a request nobody waits for any more is hidden, and revived when asked again', async () => {
  const dave = await createUser({ name: 'Dave' });
  await ask(dave, 'Left Behind');
  await pool.query('DELETE FROM users WHERE id = $1', [dave.user.id]);
  assert.equal((await forAdmin()).requests.some((r) => r.title === 'Left Behind'), false);
  assert.equal((await others(alice)).some((r) => r.title === 'Left Behind'), false);
  assert.equal((await ask(alice, 'Left Behind')).data.request.supporterCount, 1);
});
