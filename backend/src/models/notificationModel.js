const { pool } = require('../config/db');
const { coverPathFor } = require('../utils/covers');

function toNotification(row) {
  return {
    id: row.id,
    type: row.type,
    message: row.message,
    isRead: row.is_read,
    createdAt: row.created_at,
    // The book is read live, so a later change of cover or title shows here too.
    book: row.book_id
      ? {
          id: row.book_id,
          title: row.title,
          author: row.author,
          coverImageUrl: row.cover_image_url,
          coverPath: coverPathFor(row.cover_image_url),
        }
      : null,
  };
}

// One notification per reader account. Called inside the transaction that
// creates the book, so either both are saved or neither is. Readers who asked
// for the book (`requestIds`) are told so instead.
async function notifyReadersOfNewBook(book, { requestIds = [], exceptUserId = null } = {}, db = pool) {
  const { rowCount } = await db.query(
    `INSERT INTO notifications (user_id, book_id, type, message)
     SELECT u.id, $1, CASE WHEN asked.yes THEN 'request_added' ELSE 'new_book' END,
            CASE WHEN asked.yes THEN $3 ELSE $2 END
     FROM users u
     CROSS JOIN LATERAL (
       SELECT EXISTS (
         SELECT 1 FROM book_request_supporters s WHERE s.user_id = u.id AND s.request_id = ANY($4::int[])
       ) AS yes
     ) asked
     WHERE u.role = 'user' AND u.id IS DISTINCT FROM $5::int`,
    [
      book.id,
      `New in the catalogue: "${book.title}" by ${book.author}.`,
      `The book you asked for is here: "${book.title}" by ${book.author}.`,
      requestIds,
      exceptUserId,
    ]
  );
  return rowCount;
}

// One notification per admin account when a reader rates a book. Called
// inside the transaction that saves the review.
async function notifyAdminsOfReview({ review, book, readerName }, db = pool) {
  const stars = `${review.rating} star${review.rating === 1 ? '' : 's'}`;
  let message = `${readerName} rated "${book.title}" ${stars}.`;
  if (review.comment) {
    const excerpt = review.comment.length > 120 ? `${review.comment.slice(0, 117).trimEnd()}…` : review.comment;
    message += ` “${excerpt}”`;
  }
  const { rowCount } = await db.query(
    `INSERT INTO notifications (user_id, book_id, type, message)
     SELECT id, $1, 'new_review', $2 FROM users WHERE role = 'admin'`,
    [book.id, message]
  );
  return rowCount;
}

// Tells a reader that an admin removed their review, with the reason if given.
async function notifyReviewRemoved({ review, book, reason }, db = pool) {
  let message = `An administrator removed your review of "${book.title}".`;
  if (reason) message += ` Reason: ${reason}`;
  await db.query(
    `INSERT INTO notifications (user_id, book_id, type, message) VALUES ($1, $2, 'review_removed', $3)`,
    [review.userId, book.id, message]
  );
}

// One notification per admin when a reader asks for a book nobody asked for yet.
async function notifyAdminsOfRequest({ title, author, readerName }, db = pool) {
  await db.query(
    `INSERT INTO notifications (user_id, type, message) SELECT id, 'new_request', $1 FROM users WHERE role = 'admin'`,
    [`${readerName} would like to read "${title}" by ${author}.`]
  );
}

// Tells everyone who asked for a book that it was declined, and why.
async function notifyRequestDeclined(requestId, db = pool) {
  const { rowCount } = await db.query(
    `INSERT INTO notifications (user_id, type, message)
     SELECT s.user_id, 'request_declined',
            'Your request for "' || q.title || '" was declined.' || COALESCE(' Reason: ' || q.reason, '')
     FROM book_requests q JOIN book_request_supporters s ON s.request_id = q.id
     WHERE q.id = $1`,
    [requestId]
  );
  return rowCount;
}

// One notification per admin when a reader suggests a private book.
async function notifyAdminsOfSuggestion({ book, readerName }, db = pool) {
  await db.query(
    `INSERT INTO notifications (user_id, book_id, type, message)
     SELECT id, $1, 'new_suggestion', $2 FROM users WHERE role = 'admin'`,
    [book.id, `${readerName} suggests "${book.title}" by ${book.author} for the catalogue.`]
  );
}

// Removes those again once the suggestion is taken back or answered: admins
// may no longer see the book.
async function clearSuggestion(bookId, db = pool) {
  await db.query(`DELETE FROM notifications WHERE book_id = $1 AND type = 'new_suggestion'`, [bookId]);
}

async function notifySuggestionAccepted(book, db = pool) {
  await db.query(
    `INSERT INTO notifications (user_id, book_id, type, message) VALUES ($1, $2, 'suggestion_accepted', $3)`,
    [book.owner_id, book.id, `Thank you! "${book.title}" is now in the catalogue for everyone.`]
  );
}

async function notifySuggestionDeclined({ book, reason, deleted }, db = pool) {
  let message = `Your suggestion "${book.title}" was declined`;
  message += deleted ? ' and the book was removed.' : '. It stays in your library, just for you.';
  if (reason) message += ` Reason: ${reason}`;
  await db.query(
    `INSERT INTO notifications (user_id, book_id, type, message) VALUES ($1, $2, 'suggestion_declined', $3)`,
    [book.owner_id, deleted ? null : book.id, message]
  );
}

async function listForUser(userId, { limit, unreadOnly }, db = pool) {
  const { rows } = await db.query(
    `SELECT n.id, n.type, n.message, n.is_read, n.created_at, n.book_id,
            b.title, b.author, b.cover_image_url
     FROM notifications n
     LEFT JOIN books b ON b.id = n.book_id
     WHERE n.user_id = $1 ${unreadOnly ? 'AND NOT n.is_read' : ''}
     ORDER BY n.created_at DESC, n.id DESC
     LIMIT $2`,
    [userId, limit]
  );
  return rows.map(toNotification);
}

async function countUnread(userId, db = pool) {
  const { rows } = await db.query(
    'SELECT COUNT(*)::int AS count FROM notifications WHERE user_id = $1 AND NOT is_read',
    [userId]
  );
  return rows[0].count;
}

// Both updates filter on user_id: a reader can only touch their own notifications.
async function markRead(id, userId, db = pool) {
  const { rowCount } = await db.query('UPDATE notifications SET is_read = TRUE WHERE id = $1 AND user_id = $2', [
    id,
    userId,
  ]);
  return rowCount > 0;
}

async function markAllRead(userId, db = pool) {
  const { rowCount } = await db.query(
    'UPDATE notifications SET is_read = TRUE WHERE user_id = $1 AND NOT is_read',
    [userId]
  );
  return rowCount;
}

module.exports = {
  notifyReadersOfNewBook,
  notifyAdminsOfReview,
  notifyReviewRemoved,
  notifyAdminsOfRequest,
  notifyRequestDeclined,
  notifyAdminsOfSuggestion,
  clearSuggestion,
  notifySuggestionAccepted,
  notifySuggestionDeclined,
  listForUser,
  countUnread,
  markRead,
  markAllRead,
};
