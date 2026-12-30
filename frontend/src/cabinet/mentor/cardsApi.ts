import { accountRequest } from "../../account-api";
import { errorCode, send } from "./api";
import { linkErrorMessage } from "./linksApi";

export interface Card {
  id: string;
  front: string;
  back: string;
}

export interface CardSet {
  id: string;
  title: string;
  student_ids: string[];
  cards: Card[];
}

/** The server's SET_TITLE_MAX and CARD_TEXT_MAX. */
export const SET_TITLE_MAX = 80;
export const CARD_TEXT_MAX = 200;

const SETS = "teacher/card-sets";

export const listSets = async () => (await accountRequest<{ sets: CardSet[] }>(SETS)).sets;
export const createSet = (csrf: string, title: string) => send<CardSet>(SETS, csrf, "POST", { title });
export const renameSet = (csrf: string, id: string, title: string) =>
  send<CardSet>(`${SETS}/${id}`, csrf, "PATCH", { title });
export const deleteSet = (csrf: string, id: string) => send<void>(`${SETS}/${id}`, csrf, "DELETE");
export const assignSet = (csrf: string, id: string, studentIds: string[]) =>
  send<CardSet>(`${SETS}/${id}/students`, csrf, "PUT", { student_ids: studentIds });
export const addCard = (csrf: string, setId: string, front: string, back: string) =>
  send<CardSet>(`${SETS}/${setId}/cards`, csrf, "POST", { front, back });
export const updateCard = (csrf: string, setId: string, id: string, changes: { front?: string; back?: string }) =>
  send<CardSet>(`${SETS}/${setId}/cards/${id}`, csrf, "PATCH", changes);
export const deleteCard = (csrf: string, setId: string, id: string) =>
  send<void>(`${SETS}/${setId}/cards/${id}`, csrf, "DELETE");

const TEXTS: Record<string, string> = {
  card_exists: "Такая карточка в этом блоке уже есть.",
  cards_limit_reached: "В блоке уже предельное число карточек.",
  card_sets_limit_reached: "Достигнут предел числа блоков.",
  validation_error: "Проверьте текст: без управляющих и только невидимых символов.",
};

export const cardErrorMessage = (caught: unknown) => TEXTS[errorCode(caught) ?? ""] ?? linkErrorMessage(caught);
