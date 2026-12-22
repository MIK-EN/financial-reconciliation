// The letter outlives a reload or a visit to another cabinet page: so must the
// code step. The server ties the code to one session, so the entry does too and
// another account in the same tab never sees the address.
const SENT = "eds-add-email";
const CODE_LIFETIME = 15 * 60 * 1000;

export function sentAddress(session: string): string | null {
  try {
    const value = JSON.parse(window.sessionStorage.getItem(SENT) ?? "null") as {
      email: string;
      session: string;
      until: number;
    } | null;
    if (value === null) return null;
    if (value.session === session && value.until > Date.now()) return value.email;
    forgetSentAddress();
  } catch {
    // Unreadable or blocked storage: start from the offer.
  }
  return null;
}

export function rememberSent(session: string, email: string | null) {
  if (email === null) return forgetSentAddress();
  try {
    const value = { email, session, until: Date.now() + CODE_LIFETIME };
    window.sessionStorage.setItem(SENT, JSON.stringify(value));
  } catch {
    // Storage is blocked: the address has to be typed again after a reload.
  }
}

export function forgetSentAddress() {
  try {
    window.sessionStorage.removeItem(SENT);
  } catch {
    // Nothing was stored.
  }
}
