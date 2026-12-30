import { useEffect, useRef, useState } from "react";

import {
  ApiRequestError,
  createBrowserSession,
  getContext,
  getTelegramNonce,
  login as loginAccount,
  logout as logoutAccount,
  signInWithTelegram,
} from "./api";
import { AccountDashboard } from "./components/AccountDashboard";
import { FlowShell, LoadingScreen } from "./components/FlowShell";
import type { TelegramOption } from "./components/AccountForm";
import { AccountPanel } from "./auth/AccountPanel";
import { useEmailAuth } from "./auth/useEmailAuth";
import { MentorCabinet } from "./cabinet/MentorCabinet";
import { authErrorMessage } from "./auth/errors";
import { forgetSentAddress } from "./auth/sentAddress";
import { legacyFeatures } from "./features";
import { Landing } from "./landing/Landing";
import type { Extracted } from "./reader/api";
import { ContinueLine } from "./reader/ContinueLine";
import { DueLine } from "./reader/DueLine";
import { Reader } from "./reader/Reader";
import { Review } from "./reader/Review";
import { SavedReader } from "./reader/SavedReader";
import { SignInDialog } from "./reader/SignInDialog";
import {
  type TelegramAuthResult,
  loadTelegramLibrary,
  openTelegramPopup,
} from "./telegram";
import type { AccountContext } from "./types";

function errorMessage(error: unknown): string {
  if (error instanceof ApiRequestError && error.status === 503) {
    return "Сервис временно недоступен. Попробуйте ещё раз.";
  }
  if (error instanceof TypeError) {
    return "Не удалось связаться с сервером. Проверьте соединение и повторите попытку.";
  }
  return "Не удалось выполнить действие. Попробуйте ещё раз.";
}

function telegramErrorMessage(error: unknown): string {
  if (error instanceof ApiRequestError) {
    const code = error.body?.code;
    if (code === "identity_conflict") {
      return "Этот Telegram только что привязан к аккаунту. Нажмите «Войти через Telegram» ещё раз.";
    }
    if (code === "already_authenticated")
      return "Вы уже вошли в аккаунт. Обновите страницу.";
    if (code === "telegram_unavailable") {
      return "Telegram сейчас недоступен. Попробуйте позже или войдите по логину и паролю.";
    }
    if (error.status === 401)
      return "Не удалось подтвердить вход через Telegram. Попробуйте ещё раз.";
  }
  return errorMessage(error);
}

type TelegramState =
  | { status: "off" | "loading" | "unavailable" }
  | {
      status: "ready";
      api: Awaited<ReturnType<typeof loadTelegramLibrary>>;
      clientId: string;
      nonce: string;
      csrfToken: string;
    };

type Screen = "home" | "account" | "review" | "read";

/** `/read/<id>`: a saved article; the id is in the address so a reload (F5) opens the same one. */
function readIdFromPath(): string | null {
  if (!legacyFeatures) return null;
  return /^\/read\/([^/]+)$/.exec(window.location.pathname)?.[1] ?? null;
}

export function App() {
  const [loading, setLoading] = useState(true);
  const [screen, setScreen] = useState<Screen>("home");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [guestCsrfToken, setGuestCsrfToken] = useState<string | null>(null);
  const [account, setAccount] = useState<AccountContext | null>(null);
  /** The sign-in page; over the reader the dialog below is used instead. */
  const [loginOpen, setLoginOpen] = useState(false);
  /** The sign-in dialog over the reader (DR11); the page behind it does not change. */
  const [readerSignIn, setReaderSignIn] = useState(false);
  const [article, setArticle] = useState<Extracted | null>(null);
  /** The review screen shows the words of one article when this is set, otherwise all due words. */
  const [reviewDocument, setReviewDocument] = useState<string | null>(null);
  /** The saved article open in the reader (`screen === "read"`). */
  const [readDocument, setReadDocument] = useState<string | null>(null);
  const [focusHome, setFocusHome] = useState(false);
  const [telegram, setTelegram] = useState<TelegramState>({ status: "off" });
  const [telegramAttempt, setTelegramAttempt] = useState(0);
  const emailAuth = useEmailAuth();
  const sessionRequest = useRef<Promise<string> | null>(null);

  /** One guest session at a time: the Telegram setup and a quick sign-in must share the request. */
  function ensureGuestCsrf(): Promise<string> {
    if (guestCsrfToken !== null) return Promise.resolve(guestCsrfToken);
    sessionRequest.current ??= createBrowserSession()
      .then((session) => {
        setGuestCsrfToken(session.csrf_token);
        return session.csrf_token;
      })
      .finally(() => {
        sessionRequest.current = null;
      });
    return sessionRequest.current;
  }

  // Prepare Telegram while the account form is open: the nonce and the library
  // must be ready before the click, otherwise the browser blocks the popup.
  useEffect(() => {
    if (!loginOpen && !readerSignIn) return;
    let cancelled = false;

    async function prepare() {
      setTelegram({ status: "loading" });
      try {
        const csrfToken = await ensureGuestCsrf();
        const issued = await getTelegramNonce(csrfToken);
        const api = await loadTelegramLibrary();
        if (!cancelled) {
          setTelegram({
            status: "ready",
            api,
            clientId: issued.client_id,
            nonce: issued.nonce,
            csrfToken,
          });
        }
      } catch (caught) {
        if (cancelled) return;
        const disabled =
          caught instanceof ApiRequestError && caught.status === 404;
        setTelegram({ status: disabled ? "off" : "unavailable" });
      }
    }

    void prepare();
    return () => {
      cancelled = true;
    };
    // guestCsrfToken is read once per opening; a new token must not re-issue the nonce.
  }, [loginOpen, readerSignIn, telegramAttempt]);

  useEffect(() => {
    let cancelled = false;

    async function restore() {
      let signedIn = false;
      try {
        const context = await getContext();
        if (cancelled) return;
        signedIn = context.account !== null;
        setGuestCsrfToken(context.csrf_token);
        setAccount(context.account);
        if (window.location.pathname === "/account") {
          setScreen("account");
          if (context.account === null) setLoginOpen(true);
        }
        // A reload between the letter and the code returns to the code.
        if (emailAuth.restore(context) !== null) {
          setLoginOpen(true);
        }
      } catch (caught) {
        if (!cancelled) setError(errorMessage(caught));
      }
      if (cancelled) return;

      if (window.location.pathname === "/account") {
        setLoading(false);
        return;
      }
      // A reload of the review screen stays on it (its article filter is kept in the history entry).
      if (legacyFeatures && window.location.pathname === "/review" && signedIn) {
        const documentId: unknown = window.history.state?.documentId;
        setReviewDocument(typeof documentId === "string" ? documentId : null);
        setScreen("review");
        setLoading(false);
        return;
      }
      // A reload of a saved article stays on it; a guest has no such article and goes home.
      const readId = readIdFromPath();
      if (readId !== null && signedIn) {
        setReadDocument(readId);
        setScreen("read");
        setLoading(false);
        return;
      }
      // Anything else is the home page, the retired /onboarding address included.
      if (window.history.state?.screen !== "home" || window.location.pathname !== "/") {
        window.history.replaceState({ screen: "home" }, "", "/");
      }
      setLoading(false);
    }

    void restore();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    function handlePopState(event: PopStateEvent) {
      setError(null);
      // An old history entry of the retired screens or of a hidden one.
      const path = window.location.pathname;
      if (path === "/onboarding" || (!legacyFeatures && path !== "/" && path !== "/account")) {
        window.history.replaceState({ screen: "home" }, "", "/");
      }
      const readId = readIdFromPath();
      const next =
        window.location.pathname === "/account"
          ? "account"
          : readId !== null && account !== null
            ? "read"
          : legacyFeatures && event.state?.screen === "review" && account !== null
            ? "review"
            : "home";
      if (next === "read") setReadDocument(readId);
      if (next === "review") {
        const documentId: unknown = event.state?.documentId;
        setReviewDocument(typeof documentId === "string" ? documentId : null);
      }
      setScreen(next);
      setLoginOpen(next === "account" && account === null);
    }

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [account]);

  function openAccount() {
    setError(null);
    window.history.pushState({ screen: "account" }, "", "/account");
    setScreen("account");
    setLoginOpen(false);
  }

  function openReview(documentId: string | null) {
    window.history.pushState({ screen: "review", documentId }, "", "/review");
    setReviewDocument(documentId);
    setScreen("review");
  }

  function openArticle(documentId: string) {
    window.history.pushState({ screen: "read" }, "", `/read/${documentId}`);
    setReadDocument(documentId);
    setScreen("read");
  }

  function handleHome() {
    setError(null);
    window.history.pushState({ screen: "home" }, "", "/");
    setScreen("home");
    setLoginOpen(false);
  }

  function openLogin() {
    setAccountError(null);
    setLoginOpen(true);
  }

  function openReaderSignIn() {
    setAccountError(null);
    setReaderSignIn(true);
  }

  function handleRegistered(registered: AccountContext) {
    setAccount(registered);
    if (readerSignIn) setReaderSignIn(false);
    else openAccount();
  }

  async function handleLogin(username: string, password: string) {
    setBusy(true);
    setAccountError(null);
    try {
      const token = await ensureGuestCsrf();
      const loggedIn = await loginAccount(token, { username, password });
      setAccount(loggedIn);
      // The reader saves the waiting word by itself and stays where it is.
      if (readerSignIn) setReaderSignIn(false);
      else openAccount();
    } catch (caught) {
      setAccountError(
        caught instanceof ApiRequestError &&
          (caught.status === 429 || caught.body?.code === "login_unavailable")
          ? authErrorMessage(caught)
          : errorMessage(caught),
      );
    } finally {
      setBusy(false);
    }
  }

  function handleTelegramClick() {
    if (telegram.status !== "ready") return;
    const { api, clientId, nonce, csrfToken } = telegram;
    setAccountError(null);
    openTelegramPopup(api, clientId, nonce, (result) => {
      void finishTelegramSignIn(result, csrfToken);
    });
  }

  async function finishTelegramSignIn(
    result: TelegramAuthResult,
    csrfToken: string,
  ) {
    if (result.id_token === undefined) {
      if (result.error !== "popup_closed") {
        setAccountError("Telegram не подтвердил вход. Попробуйте ещё раз.");
      }
      return;
    }
    setBusy(true);
    setAccountError(null);
    try {
      const signedIn = await signInWithTelegram(csrfToken, result.id_token);
      setAccount(signedIn);
      if (readerSignIn) setReaderSignIn(false);
      else openAccount();
    } catch (caught) {
      setAccountError(telegramErrorMessage(caught));
      setTelegramAttempt((attempt) => attempt + 1); // Fetch a fresh nonce for the retry.
    } finally {
      setBusy(false);
    }
  }

  const telegramOption: TelegramOption | null =
    telegram.status === "off"
      ? null
      : telegram.status === "ready"
        ? { status: "ready", onClick: handleTelegramClick }
        : { status: telegram.status };

  const registration = emailAuth.enabled || emailAuth.pending !== null
    ? {
        enabled: emailAuth.enabled,
        pending: emailAuth.pending,
        getCsrfToken: ensureGuestCsrf,
        onPending: emailAuth.setPending,
        onDismiss: emailAuth.dismiss,
        onRegistered: handleRegistered,
      }
    : null;

  async function handleLogout() {
    if (account === null) return;
    setBusy(true);
    setError(null);
    try {
      await logoutAccount(account.csrf_token);
      forgetSentAddress();
      setAccount(null);
      handleHome();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return <LoadingScreen />;
  }
  if (loginOpen) {
    return (
      <FlowShell busy={busy} onHome={handleHome}>
        <AccountPanel
          registration={registration}
          busy={busy}
          error={accountError}
          onSubmit={handleLogin}
          onCancel={() =>
            screen === "account" ? handleHome() : setLoginOpen(false)
          }
          telegram={telegramOption}
        />
      </FlowShell>
    );
  }
  const accountNavigation =
    account !== null ? (
      <nav
        aria-label="Аккаунт"
        style={{ display: "flex", alignItems: "center", gap: 16 }}
      >
        <a
          href="/account"
          onClick={(event) => {
            event.preventDefault();
            openAccount();
          }}
        >
          Кабинет
        </a>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={busy}
          onClick={() => void handleLogout()}
        >
          Выйти
        </button>
      </nav>
    ) : null;
  if (screen === "account" && account !== null) {
    const Cabinet = legacyFeatures ? AccountDashboard : MentorCabinet;
    return (
      <Cabinet
        account={account}
        busy={busy}
        error={error}
        onHome={handleHome}
        onReview={() => openReview(null)}
        onOpenArticle={openArticle}
        onLogout={() => void handleLogout()}
        onExpired={() => {
          setAccount(null);
          openLogin();
        }}
        emailAuthEnabled={emailAuth.enabled}
        onEmailAdded={(email) => setAccount((current) => current && { ...current, email })}
      />
    );
  }
  // An ended session keeps the article open: the sign-in dialog opens over it (DR11).
  const readerDialog = readerSignIn ? (
    <SignInDialog busy={busy} onCancel={() => setReaderSignIn(false)}>
      <AccountPanel
        registration={registration}
        busy={busy}
        error={accountError}
        onSubmit={handleLogin}
        onCancel={() => setReaderSignIn(false)}
        telegram={telegramOption}
        intro="Войдите, чтобы сохранить слово. Статья останется открытой."
      />
    </SignInDialog>
  ) : null;
  const readerBank = {
    csrfToken: account?.csrf_token ?? null,
    signInOpen: readerSignIn,
    onRequestSignIn: openReaderSignIn,
    onSessionExpired: () => {
      setAccount(null);
      openReaderSignIn();
    },
  };
  if (screen === "read" && readDocument !== null && (account !== null || readerSignIn)) {
    return (
      <SavedReader
        key={readDocument}
        documentId={readDocument}
        bank={readerBank}
        dialog={readerDialog}
        onHome={handleHome}
        onCabinet={openAccount}
        onReviewArticle={openReview}
        onLoadExpired={() => {
          setAccount(null);
          handleHome();
        }}
      />
    );
  }
  if (screen === "review" && account !== null) {
    return (
      <Review
        csrfToken={account.csrf_token}
        documentId={reviewDocument}
        onHome={handleHome}
        onSessionExpired={() => {
          setAccount(null);
          handleHome();
        }}
      />
    );
  }
  if (screen === "home" && article !== null) {
    return (
      <Reader
        article={article}
        onExit={() => {
          setArticle(null);
          setReaderSignIn(false);
          setFocusHome(true);
        }}
        bank={readerBank}
        onReviewArticle={openReview}
        dialog={readerDialog}
      />
    );
  }
  return (
    <Landing
      busy={busy}
      error={error}
      signedIn={account !== null}
      onLogin={openLogin}
      onCabinet={openAccount}
      onImported={setArticle}
      dueLine={
        account === null || !legacyFeatures ? null : (
          <div className="due-line body-3">
            <ContinueLine csrfToken={account.csrf_token} onOpen={openArticle} />
            <DueLine csrfToken={account.csrf_token} onReview={() => openReview(null)} />
          </div>
        )
      }
      focusTitle={focusHome}
      onTitleFocused={() => setFocusHome(false)}
      accountNavigation={accountNavigation}
    />
  );
}
