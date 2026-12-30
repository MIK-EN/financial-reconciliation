import { accountRequest } from "../../account-api";
import { ApiRequestError } from "../../api";

export interface Profile {
  role: "student" | "teacher";
  student_code: string;
}

export interface Student {
  student_id: string;
  display_name: string;
}

export interface LessonLink {
  id: string;
  title: string;
  url: string;
}

export interface TeacherLessons {
  teacher_name: string | null;
  call: LessonLink | null;
  boards: LessonLink[];
}

/** A set assigned to the student; a new revision means other cards to learn. */
export interface LessonCardSet {
  id: string;
  title: string;
  revision: number;
  cards: { id: string; front: string; back: string }[];
}

/** The server's DISPLAY_NAME_MAX. */
export const NAME_MAX = 80;

const STUDENTS = "teacher/students";

export function send<T>(path: string, csrfToken: string, method: string, body?: object): Promise<T> {
  return accountRequest<T>(path, {
    method,
    headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

export const getProfile = () => accountRequest<Profile>("profile");
export const listLessons = async () =>
  (await accountRequest<{ teachers: TeacherLessons[] }>("learning")).teachers;
export const listLessonCards = async () =>
  (await accountRequest<{ sets: LessonCardSet[] }>("learning/cards")).sets;
export const listStudents = async () => (await accountRequest<{ students: Student[] }>(STUDENTS)).students;
export const addStudent = (csrfToken: string, code: string, name: string) =>
  send<Student>(STUDENTS, csrfToken, "POST", { code, display_name: name });
export const renameStudent = (csrfToken: string, id: string, name: string) =>
  send<Student>(`${STUDENTS}/${id}`, csrfToken, "PATCH", { display_name: name });
export const removeStudent = (csrfToken: string, id: string) =>
  send<void>(`${STUDENTS}/${id}`, csrfToken, "DELETE");

export const errorCode = (caught: unknown) =>
  caught instanceof ApiRequestError ? caught.body?.code : undefined;

export const sessionEnded = (caught: unknown) =>
  caught instanceof ApiRequestError && caught.status === 401;
