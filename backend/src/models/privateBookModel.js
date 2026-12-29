const { pool } = require('../config/db');
const { BOOK_SELECT, toBook } = require('./bookModel');

// Readers' own uploads (books with an owner). Every query filters on the owner,
// or on 'suggested' for admins, so nobody else can reach them.

async function listForOwner(ownerId, db = pool) {
  const { rows } = await db.query(`${BOOK_SELECT} WHERE b.owner_id = $1 ORDER BY b.created_at DESC, b.id DESC`, [ownerId]);
  return rows.map(toBook);
}

async function usage(ownerId, db = pool) {
  const { rows } = await db.query(
    'SELECT COUNT(*)::int AS books, COALESCE(SUM(pdf_size), 0)::float8 AS bytes FROM books WHERE owner_id = $1',
    [ownerId]
  );
  return rows[0];
}

// Makes uploads by one reader wait for each other, so two at once cannot
// both use the last free place.
async function lockOwner(ownerId, db) {
  await db.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [ownerId]);
}

async function create(ownerId, { title, author, genreId, publicationYear, pdfUrl, pdfSize }, db) {
  const { rows } = await db.query(
    `INSERT INTO books (owner_id, title, author, genre_id, publication_year, pdf_url, pdf_size)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [ownerId, title, author, genreId, publicationYear, pdfUrl, pdfSize]
  );
  return rows[0].id;
}

// Locks the reader's book until the transaction ends. Null when it is not
// theirs, or has joined the catalogue in the meantime.
async function lock(id, ownerId, db) {
  const { rows } = await db.query('SELECT id, title, author, sharing, pdf_url FROM books WHERE id = $1 AND owner_id = $2 FOR UPDATE', [
    id,
    ownerId,
  ]);
  return rows[0] ?? null;
}

async function updateDetails(id, { title, author, genreId, publicationYear }, db) {
  await db.query('UPDATE books SET title = $2, author = $3, genre_id = $4, publication_year = $5 WHERE id = $1', [
    id,
    title,
    author,
    genreId,
    publicationYear,
  ]);
}

// `sharing` is 'suggested', 'declined' (with an optional reason) or null.
async function setSharing(id, sharing, reason, db) {
  await db.query(
    `UPDATE books SET sharing = $2::varchar, sharing_reason = $3,
            suggested_at = CASE WHEN $2::varchar = 'suggested' THEN NOW() ELSE suggested_at END
     WHERE id = $1`,
    [id, sharing, reason]
  );
}

// Suggestions waiting for an admin, oldest first.
async function listSuggested(db = pool) {
  const { rows } = await db.query(
    `SELECT s.*, u.name AS owner_name FROM (${BOOK_SELECT}) s JOIN users u ON u.id = s.owner_id
     WHERE s.sharing = 'suggested' ORDER BY s.suggested_at, s.id`
  );
  return rows.map((row) => ({
    ...toBook(row),
    readerName: row.owner_name,
    pdfSize: row.pdf_size,
    suggestedAt: row.suggested_at,
  }));
}

async function countSuggested(db = pool) {
  const { rows } = await db.query(`SELECT COUNT(*)::int AS count FROM books WHERE sharing = 'suggested'`);
  return rows[0].count;
}

async function lockSuggested(id, db) {
  const { rows } = await db.query(
    `SELECT id, owner_id, title, author, pdf_url FROM books WHERE id = $1 AND sharing = 'suggested' FOR UPDATE`,
    [id]
  );
  return rows[0] ?? null;
}

// Moves the book to the catalogue. It counts as new there.
async function publish(id, db) {
  await db.query(
    `UPDATE books SET owner_id = NULL, sharing = NULL, sharing_reason = NULL, suggested_at = NULL, created_at = NOW()
     WHERE id = $1`,
    [id]
  );
}

// Deletes a private book with its library entry (bookmarks go by themselves).
async function remove(id, db) {
  await db.query('DELETE FROM user_books WHERE book_id = $1', [id]);
  await db.query('DELETE FROM books WHERE id = $1 AND owner_id IS NOT NULL', [id]);
}

// Before an account is deleted. Returns the addresses of the files to delete.
async function removeAllForOwner(ownerId, db) {
  const { rows } = await db.query('SELECT id, pdf_url FROM books WHERE owner_id = $1 FOR UPDATE', [ownerId]);
  for (const row of rows) await remove(row.id, db);
  return rows.map((row) => row.pdf_url);
}

module.exports = {
  listForOwner,
  usage,
  lockOwner,
  create,
  lock,
  updateDetails,
  setSharing,
  listSuggested,
  countSuggested,
  lockSuggested,
  publish,
  remove,
  removeAllForOwner,
};
