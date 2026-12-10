import type { Topic } from "./catalog";

// A retry contains only the previous misses. Words outside it are already known.
export interface Round {
  order: string[];
  answers: boolean[];
}

export function startRound(topic: Topic): Round {
  return { order: topic.cards.map(([word]) => word), answers: [] };
}

export function difficultWords(round: Round) {
  return round.order.filter((_, index) => round.answers[index] === false);
}

export function knownCount(topic: Topic, round: Round) {
  return topic.cards.length - round.order.length + round.answers.filter(Boolean).length;
}

export function shuffleRemaining(round: Round): Round {
  const order = [...round.order];
  const start = round.answers.length;
  for (let i = order.length - 1; i > start; i--) {
    const j = start + Math.floor(Math.random() * (i - start + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return { order, answers: round.answers };
}

function storageKey(userId: string, topic: Topic) {
  return `flashcards:v1:${userId}:${topic.id}`;
}

export function loadRound(userId: string, topic: Topic): Round {
  const initial = startRound(topic);
  try {
    const raw = localStorage.getItem(storageKey(userId, topic));
    if (raw === null) return initial;
    const saved: unknown = JSON.parse(raw);
    if (!saved || typeof saved !== "object" || !("order" in saved) || !("answers" in saved)) {
      return initial;
    }
    const { order, answers } = saved;
    if (
      Array.isArray(order) && order.length > 0 && order.length <= initial.order.length &&
      new Set(order).size === order.length && order.every((word) => initial.order.includes(word)) &&
      Array.isArray(answers) && answers.length <= order.length &&
      answers.every((answer) => typeof answer === "boolean")
    ) {
      return { order, answers };
    }
  } catch {
    // Invalid or unavailable browser storage must not block a lesson.
  }
  return initial;
}

export function saveRound(userId: string, topic: Topic, round: Round): boolean {
  try {
    localStorage.setItem(storageKey(userId, topic), JSON.stringify(round));
    return true;
  } catch {
    return false;
  }
}
