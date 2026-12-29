// Downloads a copy of every linked PDF ahead of time, so that even the first
// reader of a book does not wait for another website. Books that already have
// a copy are skipped. Usage: npm run pdf:cache
const env = require('../src/config/env');
const { pool } = require('../src/config/db');
const { localPathFor } = require('../src/utils/uploads');
const { copyNow, findCopy, prepareCache } = require('../src/services/linkedPdf');
const describeDbError = require('../src/utils/describeDbError');

async function run() {
  if (env.pdfCacheMaxMb <= 0) {
    console.log('Copies are turned off (PDF_CACHE_MAX_MB=0).');
    return;
  }
  prepareCache();
  const { rows } = await pool.query('SELECT title, pdf_url FROM books WHERE pdf_url IS NOT NULL ORDER BY id');
  const books = rows.filter((book) => !localPathFor(book.pdf_url));
  let next = 0;
  let failed = 0;
  async function worker() {
    while (next < books.length) {
      const index = next;
      next += 1;
      const { title, pdf_url: link } = books[index];
      const label = `[${index + 1}/${books.length}] ${title}`;
      try {
        if (await findCopy(link)) {
          console.log(`${label}: already copied`);
          continue;
        }
        await copyNow(link);
        console.log(`${label}: copied`);
      } catch (err) {
        failed += 1;
        console.log(`${label}: failed (${err.message})`);
      }
    }
  }
  await Promise.all([worker(), worker()]);
  console.log(failed ? `${failed} book(s) could not be copied. Run this again to retry them.` : 'Every linked PDF has a copy.');
}

run()
  .catch((err) => {
    console.error(`Copying failed: ${describeDbError(err)}`);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
