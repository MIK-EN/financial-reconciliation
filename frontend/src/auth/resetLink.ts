/**
 * Reads the reset token once, before anything renders, and removes it from the
 * address bar and history. It lives only in memory: after a reload the link has
 * to be opened again. Returns undefined on every other page.
 */
export function takeResetToken(): string | null | undefined {
  if (!/^\/reset-password\/?$/.test(window.location.pathname)) return undefined;
  const token = window.location.hash.slice(1);
  window.history.replaceState(null, "", "/reset-password");
  // A second link opened in the same tab changes only the fragment.
  window.addEventListener("hashchange", () => window.location.reload());
  return token === "" ? null : token;
}
