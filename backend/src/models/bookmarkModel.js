const { pool } = require('../config/db');

const COLUMNS = 'id, book_id, page, note, created_at, updated_at';

function toBookmark(row) {
  return {
    id: row.id,
    bookId: row.book_id,
    page: row.page,
    note: row.note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// Every query filters on user_id, so a reader only sees their own bookmarks.

async function listForBook(userId, bookId, db = pool) {
  const { rows } = await db.query(`SELECT ${COLUMNS} FROM bookmarks WHERE user_id = $1 AND book_id = $2 ORDER BY page`, [
    userId,
    bookId,
  ]);
  return rows.map(toBookmark);
}

// One bookmark per page: saving again replaces its note.
async function save(userId, bookId, page, note, db = pool) {
  const { rows } = await db.query(
    `INSERT INTO bookmarks (user_id, book_id, page, note) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, book_id, page) DO UPDATE SET note = EXCLUDED.note
     RETURNING ${COLUMNS}`,
    [userId, bookId, page, note]
  );
  return toBookmark(rows[0]);
}

async function remove(userId, bookId, page, db = pool) {
  const { rowCount } = await db.query('DELETE FROM bookmarks WHERE user_id = $1 AND book_id = $2 AND page = $3', [
    userId,
    bookId,
    page,
  ]);
  return rowCount > 0;
}

module.exports = { listForBook, save, remove };
