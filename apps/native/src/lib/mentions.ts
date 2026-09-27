import type { Person } from "@taskroom/shared";

type MentionPerson = Pick<Person, "id" | "name" | "email">;

export function mentionToken(person: MentionPerson, people: MentionPerson[]) {
  const duplicatedName = people.some(
    (other) => other.id !== person.id && other.name === person.name,
  );
  return duplicatedName
    ? `@${person.name} <${person.email}>`
    : `@${person.name}`;
}

export function hasMention(body: string, token: string) {
  let start = body.indexOf(token);
  while (start !== -1) {
    const before = start === 0 || /\s/u.test(body[start - 1]);
    const end = start + token.length;
    const after = end === body.length || /[\s.,!?。、！？]/u.test(body[end]);
    if (before && after) return true;
    start = body.indexOf(token, start + token.length);
  }
  return false;
}
