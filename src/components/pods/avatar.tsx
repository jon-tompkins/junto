'use client';

import { useState } from 'react';

/** Round avatar with an initial-letter fallback when there's no picture or it fails to load. */
export function PodAvatar({ handle, src, size = 28, ring }: { handle: string; src: string | null; size?: number; ring?: string }) {
  const [failed, setFailed] = useState(false);
  const style = { width: size, height: size, boxShadow: ring ? `0 0 0 2px ${ring}` : undefined };
  if (!src || failed) {
    return (
      <span
        className="inline-flex items-center justify-center rounded-full bg-raised text-parchment/70 font-mono shrink-0 uppercase"
        style={{ ...style, fontSize: Math.max(9, size * 0.42) }}
        aria-label={`@${handle}`}
      >
        {handle.slice(0, 1)}
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={`@${handle}`}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="rounded-full object-cover bg-raised shrink-0"
      style={style}
    />
  );
}
