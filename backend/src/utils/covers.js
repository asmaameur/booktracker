const crypto = require('crypto');
const { localPathFor } = require('./uploads');

const coverKey = (link) => crypto.createHash('sha256').update(link).digest('hex');

// Where the API serves its own copy of a linked cover, relative to /api.
// Null when there is no cover, or it was uploaded here and is fast already.
function coverPathFor(link) {
  return link && !localPathFor(link) ? `/covers/${coverKey(link)}` : null;
}

module.exports = { coverKey, coverPathFor };
