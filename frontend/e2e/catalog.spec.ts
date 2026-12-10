import { expect, test } from "@playwright/test";
import { topics } from "../src/vocabulary/catalog";
import { shuffleRemaining } from "../src/vocabulary/round";

test("five distinct topics contain 100 unique words with translations and examples", () => {
  expect(topics).toHaveLength(5);
  expect(new Set(topics.map((topic) => topic.id)).size).toBe(5);
  const words = new Set<string>();
  for (const topic of topics) {
    expect(topic.cards).toHaveLength(20);
    for (const [word, translation, example] of topic.cards) {
      expect(word).toMatch(/^[a-z]+$/);
      expect(translation).toMatch(/[а-яё]/i);
      expect(example.toLowerCase()).toContain(word);
      words.add(word);
    }
  }
  expect(words.size).toBe(100);
});

test("shuffle keeps graded words in place and preserves every other word exactly once", () => {
  const order = ["variable", "function", "array", "value", "type"];
  const answers = [false, true];
  const shuffled = shuffleRemaining({ order, answers });
  expect(shuffled.order.slice(0, 2)).toEqual(order.slice(0, 2));
  expect(shuffled.order.slice(2).sort()).toEqual(order.slice(2).sort());
  expect(shuffled.answers).toEqual(answers);
});
