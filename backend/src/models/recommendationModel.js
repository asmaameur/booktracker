const { pool } = require('../config/db');
const { BOOK_SELECT, CATALOGUE_ONLY, toBook } = require('./bookModel');
const { recommend } = require('../services/recommender');

// A reader's link to each book: its place on their shelves and their rating.
// One row per reader and book, whether they shelved it, reviewed it or both.
const ACTIVITY_SQL = `
  SELECT COALESCE(ub.user_id, rv.user_id) AS user_id, COALESCE(ub.book_id, rv.book_id) AS book_id,
         ub.reading_status AS status, rv.rating
  FROM user_books ub
  FULL JOIN reviews rv ON rv.user_id = ub.user_id AND rv.book_id = ub.book_id`;

// Recommendations for one reader; services/recommender.js explains the scoring.
// The reader's own private books tell something about their taste too; those of
// other readers are left out everywhere.
async function forUser(userId, limit, db = pool) {
  const [books, activity, favourites] = await Promise.all([
    db.query(
      `SELECT b.id, b.title, b.author, b.genre_id, g.name AS genre, b.pdf_url IS NOT NULL AS has_pdf,
              r.rating_average, r.rating_count, u.reader_count, CURRENT_DATE AS today
       FROM books b
       JOIN genres g ON g.id = b.genre_id
       LEFT JOIN LATERAL (
         SELECT AVG(rating)::float8 AS rating_average, COUNT(*)::int AS rating_count FROM reviews WHERE book_id = b.id
       ) r ON TRUE
       LEFT JOIN LATERAL (SELECT COUNT(*)::int AS reader_count FROM user_books WHERE book_id = b.id) u ON TRUE
       WHERE ${CATALOGUE_ONLY} OR b.owner_id = $1
       ORDER BY b.id`,
      [userId]
    ),
    // Everyone else's activity only matters if they share a book with this reader.
    db.query(
      `WITH activity AS (${ACTIVITY_SQL}),
            mine AS (SELECT book_id FROM activity WHERE user_id = $1)
       SELECT * FROM activity
       WHERE user_id IN (SELECT user_id FROM activity WHERE book_id IN (SELECT book_id FROM mine))
         AND book_id IN (SELECT b.id FROM books b WHERE ${CATALOGUE_ONLY} OR b.owner_id = $1)`,
      [userId]
    ),
    db.query('SELECT genre_id FROM user_genre_preferences WHERE user_id = $1', [userId]),
  ]);

  const entries = activity.rows.map((row) => ({
    userId: row.user_id,
    bookId: row.book_id,
    status: row.status,
    rating: row.rating,
  }));
  const picks = recommend({
    userId,
    books: books.rows.map((row) => ({
      id: row.id,
      title: row.title,
      author: row.author,
      genreId: row.genre_id,
      genre: row.genre,
      hasPdf: row.has_pdf,
      ratingAverage: row.rating_average,
      ratingCount: row.rating_count,
      readerCount: row.reader_count,
    })),
    mine: entries.filter((entry) => entry.userId === userId),
    others: entries.filter((entry) => entry.userId !== userId),
    favouriteGenreIds: favourites.rows.map((row) => row.genre_id),
    limit,
    day: books.rows[0]?.today,
  });

  const { rows } = await db.query(`${BOOK_SELECT} WHERE b.id = ANY($1::int[]) AND ${CATALOGUE_ONLY}`, [
    picks.map((pick) => pick.id),
  ]);
  const details = new Map(rows.map((row) => [row.id, toBook(row)]));
  return picks
    .filter((pick) => details.has(pick.id))
    .map(({ id, reason, matchesPreferences }) => ({
      ...details.get(id),
      recommendation: { reason, matchesPreferences },
    }));
}

// "Readers also liked" for one book: books rated 4 or 5 stars by the readers
// who rated this one 4 or 5 stars, most shared fans first. When there are not
// enough, books by the same author and then of the same genre fill the list
// (best rated first).
const ALSO_LIKED_SQL = `
  WITH fans AS (
    SELECT user_id FROM reviews WHERE book_id = $1 AND rating >= 4
  ),
  liked AS (
    SELECT rv.book_id, COUNT(*)::int AS shared_fans
    FROM reviews rv JOIN fans f ON f.user_id = rv.user_id
    WHERE rv.book_id <> $1 AND rv.rating >= 4
    GROUP BY rv.book_id
  ),
  this_book AS (SELECT genre_id, LOWER(TRIM(author)) AS author FROM books WHERE id = $1),
  catalogue AS (${BOOK_SELECT} WHERE ${CATALOGUE_ONLY})
  SELECT c.*, COALESCE(l.shared_fans, 0) AS shared_fans, LOWER(TRIM(c.author)) = t.author AS same_author
  FROM catalogue c
  CROSS JOIN this_book t
  LEFT JOIN liked l ON l.book_id = c.id
  WHERE c.id <> $1 AND (l.shared_fans IS NOT NULL OR c.genre_id = t.genre_id OR LOWER(TRIM(c.author)) = t.author)
  ORDER BY shared_fans DESC, same_author DESC, rating_average DESC NULLS LAST, rating_count DESC, created_at DESC, id DESC
  LIMIT $2`;

async function alsoLiked(bookId, limit, db = pool) {
  const { rows } = await db.query(ALSO_LIKED_SQL, [bookId, limit]);
  return rows.map((row) => ({
    ...toBook(row),
    similarity: {
      sharedFans: row.shared_fans,
      reason:
        row.shared_fans > 0
          ? `${row.shared_fans} reader${row.shared_fans === 1 ? '' : 's'} who liked this also liked it`
          : row.same_author
            ? `Also by ${row.author}`
            : `Also ${row.genre}`,
    },
  }));
}

// Whether the reader has anything to base recommendations on besides genres.
async function hasHistory(userId, db = pool) {
  const { rows } = await db.query(
    `SELECT EXISTS (SELECT 1 FROM user_books WHERE user_id = $1)
         OR EXISTS (SELECT 1 FROM reviews WHERE user_id = $1) AS has_history`,
    [userId]
  );
  return rows[0].has_history;
}

module.exports = { forUser, alsoLiked, hasHistory };
