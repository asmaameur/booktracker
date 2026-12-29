import { useEffect, useState } from 'react';
import { buildUrl } from '../../api/client';

function TypesetCover({ book }) {
  return (
    <span className="cover__typeset" aria-hidden="true">
      <span className="cover__ph-title">{book.title}</span>
      <span className="cover__ph-rule" />
      <span className="cover__ph-author">{book.author}</span>
    </span>
  );
}

// Shows a typeset cover in the brand colours straight away, and fades the
// real image in once it has loaded. If it fails or there is none, the typeset
// cover simply stays. Covers linked from other websites, which can take several
// seconds, come from the API's own copy (`coverPath`).
export default function BookCover({ book, eager = false, className = '' }) {
  const [state, setState] = useState('loading');
  const src = book?.coverPath ? buildUrl(book.coverPath) : book?.coverImageUrl;

  useEffect(() => {
    setState('loading');
  }, [src]);

  if (!book) return <div className={`cover ${className}`} aria-hidden="true" />;

  const hasImage = Boolean(src) && state !== 'failed';

  return (
    <div
      className={`cover ${state === 'loaded' ? 'cover--loaded' : ''} ${className}`}
      role={hasImage ? undefined : 'img'}
      aria-label={hasImage ? undefined : `Cover of ${book.title}`}
    >
      {state !== 'loaded' && <TypesetCover book={book} />}
      {hasImage && (
        <img
          className="cover__img"
          src={src}
          alt={`Cover of ${book.title} by ${book.author}`}
          loading={eager ? 'eager' : 'lazy'}
          decoding="async"
          ref={(img) => {
            if (img?.complete && img.naturalWidth > 0 && state === 'loading') setState('loaded');
          }}
          onLoad={() => setState('loaded')}
          onError={() => setState('failed')}
        />
      )}
    </div>
  );
}
