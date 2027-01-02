"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";

/**
 * Moving banner: a silent 8-second loop made from our own menu photos.
 * The still picture is always there first. The film is only added once the page has loaded,
 * and not at all when the visitor asks for less movement or is saving data.
 */
export function HomeBanner({ orderHref }: { orderHref: string | null }) {
  const video = useRef<HTMLVideoElement>(null);
  const [film, setFilm] = useState(false);
  const [paused, setPaused] = useState(true);
  // Until the film really plays it stays see-through and the still picture shows.
  const [started, setStarted] = useState(false);

  useEffect(() => {
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
    if (saveData || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const start = () => setFilm(true);
    if (document.readyState === "complete") start();
    else window.addEventListener("load", start, { once: true });
    return () => window.removeEventListener("load", start);
  }, []);

  // Started here, not with autoPlay: when a phone refuses autoPlay (low power mode), Safari draws its own
  // big play button over the picture. This way the still picture stays, with our small play button.
  useEffect(() => {
    if (film) video.current?.play().catch(() => setPaused(true));
  }, [film]);

  const toggle = () => {
    const v = video.current;
    if (!v) return;
    // play() is refused on some phones in low power mode: the picture simply stays still.
    if (v.paused) v.play().catch(() => setPaused(true));
    else v.pause();
  };

  return (
    <div data-testid="home-banner" className="relative -mx-4 mb-4 aspect-[9/4] overflow-hidden bg-club-green sm:mx-0 sm:rounded-2xl">
      <Image src="/home-banner-v1.jpg" alt="" fill priority sizes="(min-width: 576px) 576px, 100vw" className="object-cover" />
      {film && (
        <video
          ref={video}
          data-testid="home-banner-film"
          className={`absolute inset-0 h-full w-full object-cover ${started ? "" : "opacity-[0.01]"}`}
          src="/home-banner-v1.mp4"
          poster="/home-banner-v1.jpg"
          muted
          loop
          playsInline
          aria-hidden="true"
          tabIndex={-1}
          onPlaying={() => {
            setStarted(true);
            setPaused(false);
          }}
          onPause={() => setPaused(true)}
        />
      )}
      <div className="absolute inset-y-0 left-0 flex w-[46%] flex-col items-start justify-center gap-3 pl-4 sm:pl-6">
        <p className="font-display text-xl leading-tight text-club-paper sm:text-3xl">Hot, loaded jackets</p>
        {orderHref && (
          <a
            href={orderHref}
            data-testid="home-banner-order"
            className="inline-flex min-h-11 items-center rounded-full bg-club-butter px-5 text-sm font-bold text-club-ink"
          >
            Order now
          </a>
        )}
      </div>
      {film && (
        <button
          type="button"
          onClick={toggle}
          data-testid="home-banner-pause"
          aria-label={paused ? "Play banner" : "Pause banner"}
          className="absolute bottom-2 right-2 flex h-9 w-9 items-center justify-center rounded-full bg-club-ink/70 text-club-paper"
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
            {paused ? <path d="M4 2l10 6-10 6z" /> : <path d="M3 2h4v12H3zM9 2h4v12H9z" />}
          </svg>
        </button>
      )}
    </div>
  );
}
