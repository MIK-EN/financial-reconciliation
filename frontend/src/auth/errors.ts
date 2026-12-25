import { ApiRequestError } from "../api";

function wait(seconds: number): string {
  if (seconds < 60) return `${seconds} с`;
  const minutes = Math.ceil(seconds / 60);
  return minutes < 60 ? `${minutes} мин` : `${Math.ceil(minutes / 60)} ч`;
}

/** The server's code decides the text; an nginx 429 carries no time of its own. */
export function authErrorMessage(error: unknown): string {
  if (error instanceof TypeError) {
    return "Не удалось связаться с сервером. Проверьте соединение и повторите попытку.";
  }
  if (!(error instanceof ApiRequestError)) return "Не удалось выполнить действие.";
  if (error.status === 429) {
    const seconds = error.body?.retry_after;
    return `Слишком много запросов. Попробуйте через ${seconds === undefined ? "минуту" : wait(seconds)}.`;
  }
  switch (error.body?.code) {
    case "invalid_code":
      return "Код не подошёл. Проверьте цифры и попробуйте ещё раз.";
    case "code_expired":
      return "Код больше не действует. Начните заново.";
    case "email_already_set":
      return "У аккаунта уже есть почта. Обновите страницу.";
    case "authentication_required":
      return "Сессия закончилась. Войдите снова.";
    case "invalid_email":
      return "Проверьте адрес почты: такой адрес не поддерживается.";
    case "validation_error":
      return "Проверьте адрес почты и пароль.";
    case "mail_unavailable":
      return "Сейчас не получается отправить письмо. Попробуйте позже.";
    case "login_unavailable":
      return "Вход по паролю временно недоступен. Попробуйте позже.";
    case "busy":
      return "Сервис занят. Повторите через несколько секунд.";
    case "already_authenticated":
      return "Вы уже вошли в аккаунт. Обновите страницу.";
    case "email_auth_disabled":
      return "Регистрация по почте сейчас выключена. Обновите страницу.";
    default:
      return "Не удалось выполнить действие. Попробуйте ещё раз.";
  }
}
