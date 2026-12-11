export interface TextbookCard {
  id: string;
  lesson_id: string;
  prompt: string;
  answer: string;
  seen_count: number;
}

export interface TextbookUnit {
  number: number;
  released: boolean;
  total: number;
  seen: number;
}

export interface TextbookState {
  units: TextbookUnit[];
  queue: TextbookCard[];
  next_due_on: string | null;
  is_teacher: boolean;
}

export interface Student {
  id: string;
  username: string | null;
  current_unit: number;
}

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid textbook response");
  }
  return value as Record<string, unknown>;
}

function string(value: unknown): string {
  if (typeof value !== "string") throw new Error("Invalid textbook response");
  return value;
}

function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error("Invalid textbook response");
  }
  return value;
}

function boolean(value: unknown): boolean {
  if (typeof value !== "boolean") throw new Error("Invalid textbook response");
  return value;
}

function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error("Invalid textbook response");
  return value;
}

function parseState(value: unknown): TextbookState {
  const data = object(value);
  return {
    units: array(data.units).map((value) => {
      const unit = object(value);
      return {
        number: integer(unit.number), released: boolean(unit.released),
        total: integer(unit.total), seen: integer(unit.seen),
      };
    }),
    queue: array(data.queue).map((value) => {
      const card = object(value);
      return {
        id: string(card.id), lesson_id: string(card.lesson_id),
        prompt: string(card.prompt), answer: string(card.answer),
        seen_count: integer(card.seen_count),
      };
    }),
    next_due_on: data.next_due_on === null ? null : string(data.next_due_on),
    is_teacher: boolean(data.is_teacher),
  };
}

function parseStudents(value: unknown): Student[] {
  return array(value).map((value) => {
    const student = object(value);
    return {
      id: string(student.id),
      username: student.username === null ? null : string(student.username),
      current_unit: integer(student.current_unit),
    };
  });
}

function parseRelease(value: unknown): { released_unit: number | null } {
  const release = object(value);
  return { released_unit: release.released_unit === null ? null : integer(release.released_unit) };
}

async function json<T>(path: string, decode: (value: unknown) => T, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { credentials: "same-origin", ...init });
  if (!response.ok) throw new Error(`Request failed (${response.status})`);
  return decode(await response.json() as unknown);
}

function mutation(csrfToken: string, body: object): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
    body: JSON.stringify(body),
  };
}

export function getTextbook(): Promise<TextbookState> {
  return json("/api/v1/textbook", parseState);
}

export function gradeCard(
  csrfToken: string, card: TextbookCard, known: boolean,
): Promise<TextbookState> {
  return json("/api/v1/textbook/grades", parseState, mutation(csrfToken, {
    card_id: card.id, expected_seen_count: card.seen_count, known,
  }));
}

export function getStudents(): Promise<Student[]> {
  return json("/api/v1/textbook/students", parseStudents);
}

export function releaseNext(csrfToken: string, student: Student): Promise<{ released_unit: number | null }> {
  return json("/api/v1/textbook/students/release-next", parseRelease, mutation(csrfToken, {
    student_id: student.id, expected_current_unit: student.current_unit,
  }));
}
