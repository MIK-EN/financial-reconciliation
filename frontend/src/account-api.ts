import { ApiRequestError } from "./api";
import { parseApiError } from "./types";
import type { Answers } from "./trainer/types";

export interface AccountStats {
  timezone: string;
  selected_level: string | null;
  trainer_solved: number;
  trainer_correct: number;
  active_days: number;
  current_streak: number;
  days: { date: string; count: number }[];
}

async function accountRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/v1/account/${path}`, {
    credentials: "same-origin",
    ...init,
  });
  if (!response.ok)
    throw new ApiRequestError(
      response.status,
      parseApiError(await response.json().catch(() => null)),
    );
  return response.status === 204
    ? (undefined as T)
    : ((await response.json()) as T);
}
export const getAccountStats = () => accountRequest<AccountStats>("stats");
export const getAccountProgress = (version: string) =>
  accountRequest<Answers>(
    `trainer?content_version=${encodeURIComponent(version)}`,
  );
export function saveAccountAnswer(
  csrfToken: string,
  answer: {
    attempt_id: string;
    content_version: string;
    exercise_id: string;
    option_id: string;
  },
) {
  return accountRequest<void>("trainer/answers", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
    body: JSON.stringify(answer),
  });
}
