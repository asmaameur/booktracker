// Chooses books for one reader. Pure functions: recommendationModel.js loads
// the data, this file scores it, so the weights are easy to read and test.
//
// A book's score adds up:
//   - favourite genre: the reader chose it, so it counts most;
//   - genre taste: learned from their shelves and ratings (a low rating
//     pushes the genre down);
//   - author taste: learned the same way;
//   - similar readers: people who liked the same books also liked this one;
//   - quality: average rating, pulled towards the overall average while a
//     book has few ratings, so one 5-star review does not win;
//   - small nudges: popular books, books with a PDF, and a daily shuffle that
//     changes the order of near-equal books.
// The list is then picked one book at a time, and each pick makes more of the
// same genre or author less likely, so the suggestions stay varied.
const crypto = require('crypto');

const WEIGHTS = {
  favouriteGenre: 6,
  genre: 5,
  author: 4,
  similarReaders: 6,
  quality: 1.5,
  popularity: 0.3,
  hasPdf: 0.5,
  shuffle: 0.4,
};
const SAME_GENRE_PENALTY = 1.5;
const SAME_AUTHOR_PENALTY = 3;
const RATING_PRIOR = 3; // a book needs about this many ratings to stand on its own

const authorKey = (author) => author.trim().toLowerCase();

// How much one book says about a reader's taste: their rating if they gave
// one, otherwise how far they got with it.
function taste({ status, rating }) {
  if (rating != null) return (rating - 3) * 1.5;
  return status === 'to_read' ? 0.75 : 1.5;
}

const isLiked = ({ status, rating }) => (rating != null ? rating >= 4 : status === 'read');
const isDisliked = ({ rating }) => rating != null && rating <= 2;

function addTo(map, key, amount) {
  map.set(key, (map.get(key) || 0) + amount);
}

// 0 to 1, different for each reader, book and day.
function shuffleValue(userId, bookId, day) {
  return crypto.createHash('md5').update(`${userId}:${bookId}:${day}`).digest().readUInt32BE(0) / 2 ** 32;
}

// Scores books by what like-minded readers think of them. Readers count more
// the larger the part of their liked books they share with this one.
function similarReaderScores(likedIds, others) {
  const totals = new Map();
  const links = new Map(); // book -> (book this reader liked -> strength), for the reason shown

  const byReader = new Map();
  for (const entry of others) {
    if (!byReader.has(entry.userId)) byReader.set(entry.userId, []);
    byReader.get(entry.userId).push(entry);
  }

  for (const entries of byReader.values()) {
    const theirLikes = entries.filter(isLiked);
    const shared = theirLikes.filter((e) => likedIds.has(e.bookId));
    if (shared.length === 0) continue;
    const similarity = shared.length / Math.sqrt(likedIds.size * theirLikes.length);

    for (const entry of entries) {
      if (isDisliked(entry)) addTo(totals, entry.bookId, -similarity / 2);
      if (!isLiked(entry)) continue;
      addTo(totals, entry.bookId, similarity);
      if (!links.has(entry.bookId)) links.set(entry.bookId, new Map());
      for (const s of shared) addTo(links.get(entry.bookId), s.bookId, similarity);
    }
  }
  return { totals, links };
}

function strongest(map) {
  return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0];
}

// books:   [{ id, title, author, genreId, genre, hasPdf, ratingAverage, ratingCount, readerCount }]
// mine:    [{ bookId, status, rating }] this reader's shelves and reviews
// others:  [{ userId, bookId, status, rating }] everyone else's
// Returns [{ id, reason, matchesPreferences }], best first, without any book
// the reader already has or has reviewed.
function recommend({ userId, books, mine, others, favouriteGenreIds, limit, day }) {
  const byId = new Map(books.map((book) => [book.id, book]));
  const known = new Set(mine.map((entry) => entry.bookId));
  const favourites = new Set(favouriteGenreIds);

  const genreTaste = new Map();
  const authorTaste = new Map();
  const bestInGenre = new Map(); // genre -> the reader's favourite book in it
  for (const entry of mine) {
    const book = byId.get(entry.bookId);
    if (!book) continue;
    const value = taste(entry);
    addTo(genreTaste, book.genreId, value);
    addTo(authorTaste, authorKey(book.author), value);
    const best = bestInGenre.get(book.genreId);
    if (isLiked(entry) && (!best || value > best.value)) bestInGenre.set(book.genreId, { title: book.title, value });
  }

  const likedIds = new Set(mine.filter(isLiked).map((entry) => entry.bookId));
  const similar = similarReaderScores(likedIds, others);

  const ratings = books.reduce((sum, b) => sum + b.ratingCount, 0);
  const overall = ratings ? books.reduce((sum, b) => sum + (b.ratingAverage || 0) * b.ratingCount, 0) / ratings : 3.5;

  const candidates = books
    .filter((book) => !known.has(book.id))
    .map((book) => {
      const preferred = favourites.has(book.genreId);
      const quality = (overall * RATING_PRIOR + (book.ratingAverage || 0) * book.ratingCount) / (RATING_PRIOR + book.ratingCount);
      const parts = {
        favourite: preferred ? WEIGHTS.favouriteGenre : 0,
        // tanh: the first few books matter most, then the effect levels off.
        genre: WEIGHTS.genre * Math.tanh((genreTaste.get(book.genreId) || 0) / 4),
        author: WEIGHTS.author * Math.tanh((authorTaste.get(authorKey(book.author)) || 0) / 3),
        similar: WEIGHTS.similarReaders * Math.tanh(similar.totals.get(book.id) || 0),
      };
      const score =
        parts.favourite +
        parts.genre +
        parts.author +
        parts.similar +
        WEIGHTS.quality * (quality - overall) +
        WEIGHTS.popularity * Math.log1p(book.readerCount) +
        (book.hasPdf ? WEIGHTS.hasPdf : 0) +
        WEIGHTS.shuffle * shuffleValue(userId, book.id, day);
      return { book, preferred, parts, score };
    });

  function reasonFor({ book, parts }) {
    const linked = byId.get(strongest(similar.links.get(book.id) || new Map()));
    const best = bestInGenre.get(book.genreId);
    const reasons = [
      [parts.favourite, `Because you like ${book.genre}`],
      [linked ? parts.similar : 0, linked && `Readers who liked “${linked.title}” also liked this`],
      [parts.author, `More by ${book.author}`],
      [parts.genre, best ? `Because you enjoyed “${best.title}”` : 'Similar to books in your library'],
    ];
    const [strength, text] = reasons.reduce((top, reason) => (reason[0] > top[0] ? reason : top));
    if (strength > 0) return text;
    if (book.ratingCount > 0 && book.ratingAverage >= 4) return 'Highly rated by readers';
    return 'New to discover';
  }

  const picked = [];
  const genresPicked = new Map();
  const authorsPicked = new Map();
  while (picked.length < limit && candidates.length > 0) {
    let bestIndex = 0;
    let bestScore = -Infinity;
    candidates.forEach(({ book, score }, index) => {
      const adjusted =
        score -
        SAME_GENRE_PENALTY * (genresPicked.get(book.genreId) || 0) -
        SAME_AUTHOR_PENALTY * (authorsPicked.get(authorKey(book.author)) || 0);
      if (adjusted > bestScore) {
        bestScore = adjusted;
        bestIndex = index;
      }
    });
    const [choice] = candidates.splice(bestIndex, 1);
    addTo(genresPicked, choice.book.genreId, 1);
    addTo(authorsPicked, authorKey(choice.book.author), 1);
    picked.push({ id: choice.book.id, reason: reasonFor(choice), matchesPreferences: choice.preferred });
  }
  return picked;
}

module.exports = { recommend };
