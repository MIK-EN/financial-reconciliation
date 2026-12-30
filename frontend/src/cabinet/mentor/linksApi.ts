import { accountRequest } from "../../account-api";
import { errorCode, send } from "./api";
import { studentErrorMessage } from "./errors";

export type LinkKind = "board" | "call";

export interface TeacherLink {
  id: string;
  kind: LinkKind;
  title: string;
  url: string;
  student_ids: string[];
}

/** The server's LINK_TITLE_MAX and URL_MAX. */
export const TITLE_MAX = 80;
export const URL_MAX = 2000;

const LINKS = "teacher/links";

export const listLinks = async () => (await accountRequest<{ links: TeacherLink[] }>(LINKS)).links;
export const createLink = (csrfToken: string, kind: LinkKind, title: string, url: string) =>
  send<TeacherLink>(LINKS, csrfToken, "POST", { kind, title, url });
export const updateLink = (csrfToken: string, id: string, changes: { title?: string; url?: string }) =>
  send<TeacherLink>(`${LINKS}/${id}`, csrfToken, "PATCH", changes);
export const deleteLink = (csrfToken: string, id: string) => send<void>(`${LINKS}/${id}`, csrfToken, "DELETE");
export const assignLink = (csrfToken: string, id: string, studentIds: string[]) =>
  send<TeacherLink>(`${LINKS}/${id}/students`, csrfToken, "PUT", { student_ids: studentIds });

const TEXTS: Record<string, string> = {
  links_limit_reached: "Достигнут предел числа ссылок.",
  student_not_found: "Список учеников изменился. Обновите страницу.",
  validation_error: "Проверьте название и ссылку: https:// без пробелов, до 2000 знаков.",
};

export const linkErrorMessage = (caught: unknown) => TEXTS[errorCode(caught) ?? ""] ?? studentErrorMessage(caught);
