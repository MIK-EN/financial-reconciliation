import { type RefObject, useEffect, useState, useSyncExternalStore } from "react";

const REDUCED = "(prefers-reduced-motion: reduce)";

function subscribeReduced(notify: () => void) {
  const query = window.matchMedia(REDUCED);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
}

function subscribeVisibility(notify: () => void) {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
}

/**
 * The frame of a looping scene. It moves only while the scene is on the screen, the tab is visible,
 * it is not paused and motion is welcome; with reduced motion the last frame stands.
 * At most one timer exists at a time, so nothing piles up while the scene stands.
 */
export function useSceneClock(
  scene: RefObject<HTMLElement | null>,
  durations: readonly number[],
  paused: boolean,
) {
  const [frame, setFrame] = useState(0);
  const [onScreen, setOnScreen] = useState(false);
  const reduced = useSyncExternalStore(subscribeReduced, () => window.matchMedia(REDUCED).matches);
  const visible = useSyncExternalStore(subscribeVisibility, () => document.visibilityState !== "hidden");

  useEffect(() => {
    const node = scene.current;
    if (node === null) return;
    // Without the observer the scene just plays: a decoration must never take the page down.
    if (typeof IntersectionObserver === "undefined") {
      setOnScreen(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => setOnScreen((entries.at(-1)?.intersectionRatio ?? 0) >= 0.25),
      { threshold: [0, 0.25] },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [scene]);

  const playing = onScreen && visible && !paused && !reduced;

  useEffect(() => {
    if (!playing) return;
    const timer = window.setTimeout(() => setFrame((frame + 1) % durations.length), durations[frame]);
    return () => window.clearTimeout(timer);
  }, [playing, frame, durations]);

  return { frame: reduced ? durations.length - 1 : frame, playing, reduced };
}
