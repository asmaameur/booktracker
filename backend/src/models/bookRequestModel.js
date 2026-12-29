const { pool } = require('../config/db');

function toRequest(row) {
  return {
    id: row.id,
    title: row.title,
    author: row.author,
    status: row.status,
    reason: row.reason,
    bookId: row.book_id,
    supporterCount: row.supporter_count,
    createdAt: row.created_at,
    closedAt: row.closed_at,
  };
}

const REQUEST_SELECT = `
  SELECT q.*, (SELECT COUNT(*)::int FROM book_request_supporters c WHERE c.request_id = q.id) AS supporter_count`;

// Everything one reader asked for or supports, with their own note.
async function listMine(userId, db = pool) {
  const { rows } = await db.query(
    `${REQUEST_SELECT}, s.note
     FROM book_requests q
     JOIN book_request_supporters s ON s.request_id = q.id AND s.user_id = $1
     ORDER BY s.created_at DESC, q.id DESC
     LIMIT 100`,
    [userId]
  );
  return rows.map((row) => ({ ...toRequest(row), note: row.note }));
}

// Open requests of other readers, most wanted first. A request can be left
// without supporters when an account is deleted; nobody waits for it any more.
async function listOthers(userId, db = pool) {
  const { rows } = await db.query(
    `SELECT * FROM (
       ${REQUEST_SELECT}
       FROM book_requests q
       WHERE q.status = 'waiting'
         AND NOT EXISTS (SELECT 1 FROM book_request_supporters s WHERE s.request_id = q.id AND s.user_id = $1)
     ) r
     WHERE supporter_count > 0
     ORDER BY supporter_count DESC, created_at, id
     LIMIT 50`,
    [userId]
  );
  return rows.map(toRequest);
}

// For admins: the requests with one status, and the notes readers left.
async function listByStatus(status, db = pool) {
  const order = status === 'waiting' ? 'supporter_count DESC, created_at, id' : 'closed_at DESC, id DESC';
  const { rows } = await db.query(
    `SELECT * FROM (
       ${REQUEST_SELECT},
         (SELECT COALESCE(json_agg(json_build_object('name', u.name, 'note', s.note) ORDER BY s.created_at), '[]')
          FROM book_request_supporters s JOIN users u ON u.id = s.user_id
          WHERE s.request_id = q.id AND s.note IS NOT NULL) AS notes
       FROM book_requests q
       WHERE q.status = $1
     ) r
     WHERE supporter_count > 0 OR status <> 'waiting'
     ORDER BY ${order}
     LIMIT 200`,
    [status]
  );
  return rows.map((row) => ({ ...toRequest(row), notes: row.notes }));
}

async function countByStatus(db = pool) {
  const { rows } = await db.query(
    `SELECT q.status, COUNT(*)::int AS count FROM book_requests q
     WHERE q.status <> 'waiting' OR EXISTS (SELECT 1 FROM book_request_supporters s WHERE s.request_id = q.id)
     GROUP BY q.status`
  );
  return { waiting: 0, added: 0, declined: 0, ...Object.fromEntries(rows.map((r) => [r.status, r.count])) };
}

async function findById(id, db = pool) {
  const { rows } = await db.query(`${REQUEST_SELECT} FROM book_requests q WHERE q.id = $1`, [id]);
  return rows[0] ? toRequest(rows[0]) : null;
}

// Keeps other transactions from changing the request until this one ends.
async function lock(id, db) {
  const { rows } = await db.query('SELECT status FROM book_requests WHERE id = $1 FOR UPDATE', [id]);
  return rows[0] ?? null;
}

// Opens a request, or returns the open one for the same book.
async function open({ title, author }, db) {
  const { rows } = await db.query(
    `INSERT INTO book_requests (title, author) VALUES ($1, $2)
     ON CONFLICT (LOWER(title), LOWER(author)) WHERE status = 'waiting'
     DO UPDATE SET title = book_requests.title
     RETURNING id, (xmax = 0) AS created`,
    [title, author]
  );
  return rows[0];
}

// Supporting twice keeps one row; a new note replaces the old one.
async function addSupporter(id, userId, note, db) {
  await db.query(
    `INSERT INTO book_request_supporters (request_id, user_id, note) VALUES ($1, $2, $3)
     ON CONFLICT (request_id, user_id) DO UPDATE SET note = COALESCE(EXCLUDED.note, book_request_supporters.note)`,
    [id, userId, note]
  );
}

// The request itself goes away with its last supporter.
async function removeSupporter(id, userId, db) {
  const { rowCount } = await db.query('DELETE FROM book_request_supporters WHERE request_id = $1 AND user_id = $2', [
    id,
    userId,
  ]);
  await db.query(
    `DELETE FROM book_requests q WHERE q.id = $1
     AND NOT EXISTS (SELECT 1 FROM book_request_supporters s WHERE s.request_id = q.id)`,
    [id]
  );
  return rowCount > 0;
}

async function decline(id, reason, db) {
  await db.query(`UPDATE book_requests SET status = 'declined', reason = $2, closed_at = NOW() WHERE id = $1`, [
    id,
    reason,
  ]);
}

// Closes the open requests a new book answers: the one the admin started from
// (its title may have been corrected since) and any for the same title and
// author. Returns their ids.
async function fulfil(book, requestId, db) {
  const { rows } = await db.query(
    `UPDATE book_requests SET status = 'added', book_id = $1, closed_at = NOW()
     WHERE status = 'waiting' AND (id = $2 OR (LOWER(title) = LOWER($3) AND LOWER(author) = LOWER($4)))
     RETURNING id`,
    [book.id, requestId, book.title, book.author]
  );
  return rows.map((row) => row.id);
}

module.exports = {
  listMine,
  listOthers,
  listByStatus,
  countByStatus,
  findById,
  lock,
  open,
  addSupporter,
  removeSupporter,
  decline,
  fulfil,
};
