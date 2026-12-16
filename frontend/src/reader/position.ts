const PREFIX = "reader:position:";

/** Guest reading position: the paragraph index, keyed by the text hash. */
export function loadPosition(sha: string, paragraphs: number): number {
  try {
    const value = Number(window.localStorage.getItem(PREFIX + sha));
    return Number.isInteger(value) && value >= 0 && value < paragraphs ? value : 0;
  } catch {
    return 0;
  }
}

export function savePosition(sha: string, paragraph: number): void {
  try {
    window.localStorage.setItem(PREFIX + sha, String(paragraph));
  } catch {
    // Storage may be disabled or full; the position is a convenience only.
  }
}
