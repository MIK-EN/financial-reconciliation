import { useEffect, useRef, useState } from "react";

import {
  ApiRequestError,
  claimRun,
  createBrowserSession,
  getContext,
  getRun,
  getTelegramNonce,
  login as loginAccount,
  logout as logoutAccount,
  register as registerAccount,
  signInWithTelegram,
  startRun,
  submitAnswer,
  updateSelection,
} from "./api";
import { AccountDashboard } from "./components/AccountDashboard";
import { FlowShell, LoadingScreen } from "./components/FlowShell";
import { Landing } from "./components/Landing";
import { ResultScreen } from "./components/ResultScreen";
import { TextStep } from "./components/TextStep";
import type { AccountMode, TelegramOption } from "./components/AccountForm";
import { AccountPanel } from "./auth/AccountPanel";
import { useEmailAuth } from "./auth/useEmailAuth";
import { authErrorMessage } from "./auth/errors";
import { forgetSentAddress } from "./auth/sentAddress";
import { clearDraft } from "./draft";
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
import type { AccountContext, Level, RunState } from "./types";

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
    if (code === "registration_conflict") {
      return "Не удалось сохранить результат. Повторите вход или попробуйте без сохранения результата.";
    }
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

type Screen = "home" | "flow" | "account" | "review" | "read";

/** `/read/<id>`: a saved article; the id is in the address so a reload (F5) opens the same one. */
function readIdFromPath(): string | null {
  return /^\/read\/([^/]+)$/.exec(window.location.pathname)?.[1] ?? null;
}

function keepNewestRun(
  current: RunState | null,
  candidate: RunState,
): RunState {
  if (current?.id === candidate.id && current.revision > candidate.revision) {
    return current;
  }
  return candidate;
}

export function App() {
  const [loading, setLoading] = useState(true);
  const [screen, setScreen] = useState<Screen>("home");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [guestCsrfToken, setGuestCsrfToken] = useState<string | null>(null);
  const [account, setAccount] = useState<AccountContext | null>(null);
  const [accountMode, setAccountMode] = useState<AccountMode | null>(null);
  /** The sign-in dialog over the reader (DR11); the page behind it does not change. */
  const [readerSignIn, setReaderSignIn] = useState(false);
  const [accountOfferDismissed, setAccountOfferDismissed] = useState(false);
  const [run, setRun] = useState<RunState | null>(null);
  const [article, setArticle] = useState<Extracted | null>(null);
  /** The review screen shows the words of one article when this is set, otherwise all due words. */
  const [reviewDocument, setReviewDocument] = useState<string | null>(null);
  /** The saved article open in the reader (`screen === "read"`). */
  const [readDocument, setReadDocument] = useState<string | null>(null);
  const [focusHome, setFocusHome] = useState(false);
  const [telegram, setTelegram] = useState<TelegramState>({ status: "off" });
  const [telegramAttempt, setTelegramAttempt] = useState(0);
  const emailAuth = useEmailAuth();
  const hasRun = run !== null;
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
    if (accountMode === null && !readerSignIn) return;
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
  }, [accountMode, readerSignIn, telegramAttempt]);

  useEffect(() => {
    let cancelled = false;

    async function restore() {
      let restored: RunState | null = null;
      let signedIn = false;
      try {
        const context = await getContext();
        if (cancelled) return;
        signedIn = context.account !== null;
        setGuestCsrfToken(context.csrf_token);
        setAccount(context.account);
        if (window.location.pathname === "/account") {
          setScreen("account");
          if (context.account === null) setAccountMode("login");
        }
        // A reload between the letter and the code returns to the code.
        if (emailAuth.restore(context) !== null) {
          setAccountMode("login");
        }
        const runId =
          context.anonymous_run_id ?? context.account?.current_run_id ?? null;
        if (runId !== null) {
          restored = await getRun(runId);
        }
      } catch (caught) {
        if (!cancelled) setError(errorMessage(caught));
      }
      if (cancelled) return;

      if (window.location.pathname === "/account") {
        if (restored !== null) setRun(restored);
        setLoading(false);
        return;
      }
      // A reload of the review screen stays on it (its article filter is kept in the history entry).
      if (window.location.pathname === "/review" && signedIn) {
        const documentId: unknown = window.history.state?.documentId;
        setReviewDocument(typeof documentId === "string" ? documentId : null);
        setScreen("review");
        if (restored !== null) setRun(restored);
        setLoading(false);
        return;
      }
      // A reload of a saved article stays on it; a guest has no such article and goes home.
      const readId = readIdFromPath();
      if (readId !== null && signedIn) {
        setReadDocument(readId);
        setScreen("read");
        if (restored !== null) setRun(restored);
        setLoading(false);
        return;
      }
      const isHomeEntry = window.history.state?.screen === "home";
      if (restored !== null) {
        setRun(restored);
        if (!isHomeEntry) {
          window.history.replaceState({ screen: "flow" }, "", "/onboarding");
          setScreen("flow");
        }
      } else if (!isHomeEntry || window.location.pathname !== "/") {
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
      const readId = readIdFromPath();
      const next =
        window.location.pathname === "/account"
          ? "account"
          : readId !== null && account !== null
            ? "read"
          : event.state?.screen === "review" && account !== null
            ? "review"
            : event.state?.screen === "flow" && hasRun
              ? "flow"
              : "home";
      if (next === "read") setReadDocument(readId);
      if (next === "review") {
        const documentId: unknown = event.state?.documentId;
        setReviewDocument(typeof documentId === "string" ? documentId : null);
      }
      setScreen(next);
      setAccountMode(next === "account" && account === null ? "login" : null);
    }

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [hasRun, account]);

  function openAccount() {
    window.history.pushState({ screen: "account" }, "", "/account");
    setScreen("account");
    setAccountMode(null);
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

  function openFlow() {
    window.history.pushState({ screen: "flow" }, "", "/onboarding");
    setScreen("flow");
  }

  function handleHome() {
    window.history.pushState({ screen: "home" }, "", "/");
    setScreen("home");
    setAccountMode(null);
  }

  function openLogin() {
    setAccountError(null);
    setAccountMode("login");
  }

  function openReaderSignIn() {
    setAccountError(null);
    setReaderSignIn(true);
  }

  async function handleStart() {
    setError(null);
    if (run !== null) {
      openFlow();
      return;
    }

    setBusy(true);
    try {
      let token = guestCsrfToken;
      if (token === null) {
        const session = await createBrowserSession();
        token = session.csrf_token;
        setGuestCsrfToken(token);
      }
      const started = await startRun(token);
      setRun((current) => keepNewestRun(current, started));
      openFlow();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function handleAnswer(wordIds: string[]) {
    if (run?.status !== "active" || guestCsrfToken === null) return;
    const submittedRun = run;
    setBusy(true);
    setError(null);
    try {
      const next = await submitAnswer(submittedRun.id, guestCsrfToken, {
        step_id: submittedRun.step.id,
        mode: wordIds.length === 0 ? "all_known" : "unknown_words",
        word_ids: wordIds,
        content_version: submittedRun.bundle_version,
      });
      clearDraft(submittedRun);
      setRun((current) => keepNewestRun(current, next));
    } catch (caught) {
      if (caught instanceof ApiRequestError && caught.status === 409) {
        try {
          const restored = await getRun(submittedRun.id);
          if (
            restored.status === "completed" ||
            restored.step.id !== submittedRun.step.id
          ) {
            clearDraft(submittedRun);
          }
          setRun((current) => keepNewestRun(current, restored));
        } catch (restoreError) {
          setError(errorMessage(restoreError));
        }
      } else {
        setError(errorMessage(caught));
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSelection(level: Level) {
    if (run?.status !== "completed") return;
    const csrfToken = run.saved_to_account
      ? account?.csrf_token
      : guestCsrfToken;
    if (csrfToken == null) return;
    const submittedRun = run;
    setBusy(true);
    setError(null);
    try {
      const next = await updateSelection(
        submittedRun.id,
        csrfToken,
        level,
        submittedRun.revision,
      );
      setRun((current) => keepNewestRun(current, next));
    } catch (caught) {
      if (caught instanceof ApiRequestError && caught.status === 409) {
        try {
          const restored = await getRun(submittedRun.id);
          setRun((current) => keepNewestRun(current, restored));
        } catch (restoreError) {
          setError(errorMessage(restoreError));
        }
      } else {
        setError(errorMessage(caught));
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleRegister(username: string, password: string) {
    if (run?.status !== "completed" || guestCsrfToken === null) return;
    const completedRun = run;
    setBusy(true);
    setAccountError(null);
    try {
      const registered = await registerAccount(guestCsrfToken, {
        username,
        password,
        run_id: completedRun.id,
      });
      setAccount(registered);
      setGuestCsrfToken(null);
      openAccount();
      const saved = await getRun(completedRun.id);
      setRun((current) => keepNewestRun(current, saved));
    } catch (caught) {
      setAccountError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function handleRegistered(registered: AccountContext) {
    setAccount(registered);
    // The server ends the guest session only when its result moved to the account.
    if (registered.current_run_id !== null) setGuestCsrfToken(null);
    if (readerSignIn) setReaderSignIn(false);
    else openAccount();
    const runId = run?.id ?? registered.current_run_id;
    if (runId !== null && runId !== undefined) {
      try {
        const restored = await getRun(runId);
        setRun((current) => keepNewestRun(current, restored));
      } catch (caught) {
        setError(errorMessage(caught));
      }
    }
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
      if (run === null && loggedIn.current_run_id !== null) {
        const restored = await getRun(loggedIn.current_run_id);
        setRun((current) => keepNewestRun(current, restored));
      }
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
    const guestRun =
      run?.status === "completed" && !run.saved_to_account ? run : null;
    setBusy(true);
    setAccountError(null);
    try {
      const signedIn = await signInWithTelegram(csrfToken, {
        id_token: result.id_token,
        run_id: guestRun?.id ?? null,
      });
      setAccount(signedIn);
      if (readerSignIn) setReaderSignIn(false);
      else openAccount();
      if (guestRun !== null) {
        // A new Telegram account claims the run and revokes the guest session;
        // an existing account leaves the guest run for an explicit claim.
        const refreshed = await getRun(guestRun.id);
        if (refreshed.status === "completed" && refreshed.saved_to_account) {
          setGuestCsrfToken(null);
        }
        setRun((current) => keepNewestRun(current, refreshed));
      } else if (run === null && signedIn.current_run_id !== null) {
        const restored = await getRun(signedIn.current_run_id);
        setRun((current) => keepNewestRun(current, restored));
      }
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
        runId: run?.status === "completed" && !run.saved_to_account ? run.id : null,
        pending: emailAuth.pending,
        getCsrfToken: ensureGuestCsrf,
        onPending: emailAuth.setPending,
        onDismiss: emailAuth.dismiss,
        onRegistered: (registered: AccountContext) => void handleRegistered(registered),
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
      if (run?.status === "completed" && run.saved_to_account) {
        setRun(null);
        window.history.replaceState({ screen: "home" }, "", "/");
        setScreen("home");
      }
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function handleOpenResult() {
    if (account?.current_run_id == null) return;
    setBusy(true);
    setError(null);
    try {
      setRun(await getRun(account.current_run_id));
      openFlow();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function handleClaim() {
    if (run?.status !== "completed" || account === null || run.saved_to_account)
      return;
    const guestRun = run;
    setBusy(true);
    setError(null);
    try {
      const saved = await claimRun(
        guestRun.id,
        account.csrf_token,
        guestRun.revision,
      );
      setRun((current) => keepNewestRun(current, saved));
      setAccount({ ...account, current_run_id: guestRun.id });
      setGuestCsrfToken(null);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return <LoadingScreen />;
  }
  if (
    accountMode === "login" &&
    (screen !== "flow" || run === null || run.status === "active")
  ) {
    return (
      <FlowShell busy={busy} onHome={handleHome}>
        <AccountPanel
          registration={registration}
          mode="login"
          busy={busy}
          error={accountError}
          onSubmit={handleLogin}
          onCancel={() =>
            screen === "account" ? handleHome() : setAccountMode(null)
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
    return (
      <AccountDashboard
        account={account}
        busy={busy}
        error={error}
        onHome={handleHome}
        onStart={() => void handleStart()}
        onResult={() => void handleOpenResult()}
        onContinue={
          run && (run.status === "active" || !run.saved_to_account)
            ? openFlow
            : undefined
        }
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
        mode="login"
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
  if (screen === "home" || run === null) {
    return (
      <Landing
        busy={busy}
        error={error}
        signedIn={account !== null}
        onStart={() => void handleStart()}
        onLogin={openLogin}
        onImported={setArticle}
        dueLine={
          account === null ? null : (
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
  const headerAction =
    account === null && accountMode === null ? (
      <button
        className="btn btn-ghost btn-sm button-sm"
        type="button"
        onClick={openLogin}
      >
        Войти
      </button>
    ) : (
      accountNavigation
    );
  if (run.status === "active") {
    return (
      <TextStep
        key={run.step.id}
        run={run}
        busy={busy}
        error={error}
        onHome={handleHome}
        headerAction={headerAction}
        onSubmit={handleAnswer}
      />
    );
  }
  return (
    <ResultScreen
      run={run}
      busy={busy}
      error={error}
      account={account}
      onHome={handleHome}
      headerAction={headerAction}
      accountOfferDismissed={accountOfferDismissed}
      accountForm={
        accountMode === null ? null : (
          <AccountPanel
          registration={registration}
            key={accountMode}
            mode={accountMode}
            busy={busy}
            error={accountError}
            onSubmit={accountMode === "register" ? handleRegister : handleLogin}
            onCancel={() => setAccountMode(null)}
            telegram={telegramOption}
          />
        )
      }
      onSelectLevel={(level) => void handleSelection(level)}
      onRegister={() => {
        setAccountError(null);
        setAccountMode("register");
      }}
      onLogin={openLogin}
      onClaim={() => void handleClaim()}
      onDismissAccountOffer={() => {
        setAccountOfferDismissed(true);
        setAccountMode(null);
      }}
    />
  );
}
