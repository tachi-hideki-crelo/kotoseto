import type { Person } from "./index";

type MentionPerson = Pick<Person, "id" | "name" | "email">;
export type MentionQuery = { start: number; end: number; query: string };
export type MentionAnchor = { start: number; text: string };
export type SelectedMention = { id: string; token: string };
const mentionEnd = /[\s.,!?。、！？:：;；)）\]」』]/u;
const beforeMention = (body: string, start: number) =>
  start === 0 || /[\s(（[「『、。!?！？:：]/u.test(body[start - 1]);
const afterMention = (body: string, end: number) =>
  end === body.length || mentionEnd.test(body[end]);

export function mentionToken(person: MentionPerson, people: MentionPerson[]) {
  // Include the address when a later word could turn one member's name into another's.
  return people.some(
    (p) =>
      p.id !== person.id &&
      (p.name === person.name ||
        p.name.startsWith(`${person.name} `) ||
        person.name.startsWith(`${p.name} `)),
  )
    ? `@${person.name} <${person.email}>`
    : `@${person.name}`;
}

export function hasMention(body: string, token: string) {
  let start = body.indexOf(token);
  while (start !== -1) {
    if (beforeMention(body, start) && afterMention(body, start + token.length))
      return true;
    start = body.indexOf(token, start + token.length);
  }
  return false;
}

export function mentionQuery(
  body: string,
  start: number,
  end = start,
  committed?: MentionAnchor | null,
) {
  if (start !== end || start < 0 || start > body.length) return null;
  const at = body.lastIndexOf("@", start - 1);
  if (at < 0 || at >= start || !beforeMention(body, at)) return null;
  if (/https?:\/\/[^\s<>]*$/u.test(body.slice(0, start))) return null;
  if (
    committed?.start === at &&
    start >= at + committed.text.length &&
    body.slice(at, at + committed.text.length) === committed.text
  )
    return null;
  const query = body.slice(at + 1, start);
  if (query.length > 100 || /[\r\n@<>]/u.test(query)) return null;
  return { start: at, end: start, query } satisfies MentionQuery;
}

export function mentionCandidates<T extends MentionPerson>(
  people: T[],
  query: string,
) {
  const search = query.toLocaleLowerCase();
  return people.filter(
    (p) =>
      p.name.toLocaleLowerCase().includes(search) ||
      p.email.toLocaleLowerCase().includes(search),
  );
}

export function insertMention(
  body: string,
  token: string,
  range: { start: number; end: number },
) {
  const prefix = body.slice(0, range.start);
  const space = prefix && !beforeMention(body, range.start) ? " " : "";
  const replacement = `${space}${token} `;
  const next = body.slice(range.end);
  return {
    body: `${prefix}${replacement}${next}`,
    cursor: prefix.length + replacement.length,
    mention: { start: prefix.length + space.length, text: `${token} ` },
  };
}

export function mentionedIds(
  body: string,
  people: MentionPerson[],
  selected: SelectedMention[] = [],
) {
  // Mention notifications keep the identity explicitly chosen in the picker.
  const choices = new Map(selected.map((m) => [m.token, m.id]));
  const recipients = new Set<string>();
  for (const part of mentionSegments(body, [], [...choices.keys()])) {
    const id = choices.get(part.text);
    if (id && people.some((p) => p.id === id)) recipients.add(id);
  }
  return people.filter((p) => recipients.has(p.id)).map((p) => p.id);
}

// Return plain text segments. Neither renderer interprets member names as HTML.
export function mentionSegments(
  body: string,
  people: MentionPerson[],
  preferred: string[] = [],
) {
  const tokens = [
    ...new Set(
      people.flatMap((p) => [`@${p.name} <${p.email}>`, `@${p.name}`]),
    ),
  ].sort((a, b) => b.length - a.length);
  const parts: { text: string; mention: boolean; start: number }[] = [];
  if (!tokens.length && !preferred.length)
    return [{ text: body, mention: false, start: 0 }];
  const qualified = new Set(people.map((p) => `@${p.name} <${p.email}>`));
  const qualifiedSuffix = / <[^<>\s@:/]+@[^<>\s@:/]+>/u.source;
  const alternatives = [...new Set([...tokens, ...preferred])]
    .sort((a, b) => b.length - a.length)
    .map((token) => {
      const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const guard =
        qualified.has(token) || preferred.includes(token)
          ? ""
          : `(?!${qualifiedSuffix})`;
      return `(?:${escaped})(?=$|${mentionEnd.source})${guard}`;
    });
  const urls = /https?:\/\/[^\s<>]+/u.source;
  const matches = body.matchAll(
    new RegExp(`${urls}|${alternatives.join("|")}`, "gu"),
  );
  let cursor = 0;
  for (const match of matches) {
    if (/^https?:\/\//u.test(match[0])) continue;
    const start = match.index;
    const end = start + match[0].length;
    if (!beforeMention(body, start) || !afterMention(body, end)) continue;
    if (start > cursor)
      parts.push({
        text: body.slice(cursor, start),
        mention: false,
        start: cursor,
      });
    parts.push({ text: match[0], mention: tokens.includes(match[0]), start });
    cursor = end;
  }
  if (cursor < body.length)
    parts.push({ text: body.slice(cursor), mention: false, start: cursor });
  return parts;
}
