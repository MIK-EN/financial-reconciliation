import { ApiRequestError } from "../../api";
import { errorCode } from "./api";

export const ROLE_REVOKED = "Роль учителя отозвана. Обновите страницу.";

const TEXTS: Record<string, string> = {
  student_not_found: "Ученик с таким кодом не найден. Проверьте код.",
  student_already_added: "Этот ученик уже в списке.",
  own_code: "Это ваш собственный код.",
  students_limit_reached: "Достигнут предел числа учеников.",
  teacher_required: ROLE_REVOKED,
  csrf_not_allowed: "Вход изменился, возможно в другой вкладке. Обновите страницу.",
  validation_error: "Проверьте введённое: имя до 80 знаков, без управляющих символов.",
};

export function studentErrorMessage(caught: unknown): string {
  if (caught instanceof TypeError) {
    return "Не удалось связаться с сервером. Проверьте соединение и повторите попытку.";
  }
  // The limit is nginx's: its answer carries no time.
  if (caught instanceof ApiRequestError && caught.status === 429) {
    return "Слишком много попыток. Подождите минуту и повторите.";
  }
  return TEXTS[errorCode(caught) ?? ""] ?? "Не удалось выполнить действие. Попробуйте ещё раз.";
}
