/** The header actions of the cabinet: where the user is and the way out. */
export function CabinetNav({ busy, onLogout }: { busy: boolean; onLogout: () => void }) {
  return (
    <nav aria-label="Аккаунт" className="account-nav">
      <a href="/account" aria-current="page">
        Кабинет
      </a>
      <button className="btn btn-ghost btn-sm" disabled={busy} onClick={onLogout}>
        Выйти
      </button>
    </nav>
  );
}
