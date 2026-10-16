import {
  hasMention,
  insertMention,
  mentionCandidates,
  mentionedIds,
  mentionQuery,
  mentionSegments,
  mentionToken,
} from "@taskroom/shared";
import { expect, it } from "vitest";

const people = [
  { id: "a", name: "佐藤 美咲", email: "misaki@example.test" },
  { id: "b", name: "Alex", email: "alex@example.test" },
  { id: "c", name: "Alex Smith", email: "smith@example.test" },
];

it("detects at-sign queries at the cursor, including Japanese and space-containing names", () => {
  expect(mentionQuery("確認を @佐藤 美 後半", 9)).toEqual({
    start: 4,
    end: 9,
    query: "佐藤 美",
  });
  expect(mentionQuery("@", 1)?.query).toBe("");
  expect(mentionQuery("（@佐藤", 4)?.query).toBe("佐藤");
  expect(mentionCandidates(people, "美咲").map((p) => p.id)).toEqual(["a"]);
  expect(mentionCandidates(people, "SMITH@").map((p) => p.id)).toEqual(["c"]);
  for (const body of [
    "a@example.test",
    "https://example.test/@Alex",
    "@Alex\n改行",
    `@${"a".repeat(101)}`,
  ])
    expect(mentionQuery(body, body.length)).toBeNull();
  expect(mentionQuery("@Alex", 2, 3)).toBeNull();
  expect(mentionQuery("@Alex", 0)).toBeNull();
});

it("replaces the typed query and preserves text following the caret", () => {
  const body = "確認を @佐藤 後半です";
  const range = mentionQuery(body, 7);
  expect(range).toBeTruthy();
  if (!range) throw new Error("Missing mention query");
  const inserted = insertMention(body, mentionToken(people[0], people), range);
  expect(inserted.body).toBe("確認を @佐藤 美咲  後半です");
  expect(inserted.body.slice(0, inserted.cursor)).toBe("確認を @佐藤 美咲 ");
  expect(insertMention("本文", "@Alex", { start: 2, end: 2 }).body).toBe(
    "本文 @Alex ",
  );
});

it("highlights member names literally and notifies only explicitly selected recipients", () => {
  const body = "（@佐藤 美咲） @Alex Smith。 @Alexさん a@Alex.com @見知らぬ人";
  const parts = mentionSegments(body, people);
  expect(parts.map((p) => p.text).join("")).toBe(body);
  expect(parts.filter((p) => p.mention).map((p) => p.text)).toEqual([
    "@佐藤 美咲",
    "@Alex Smith",
  ]);
  expect(mentionedIds(body, people)).toEqual([]);
  expect(
    mentionedIds(body, people, [
      { id: "a", token: "@佐藤 美咲" },
      { id: "c", token: "@Alex Smith" },
    ]),
  ).toEqual(["a", "c"]);
  expect(mentionedIds("本文のみ", people)).toEqual([]);
  expect(
    mentionedIds("@Alex Smithers", people, [{ id: "b", token: "@Alex" }]),
  ).toEqual(["b"]);
  expect(
    mentionedIds("https://example.test/?q=(@Alex)", people, [
      { id: "b", token: "@Alex" },
    ]),
  ).toEqual([]);
  const url = "https://example.test/?q=(@Alex";
  expect(mentionQuery(url, url.length)).toBeNull();
});

it("keeps names with regex and HTML characters as plain text and distinguishes duplicate names", () => {
  const a = { id: "d", name: "A+B (QA)", email: "a@example.test" };
  const b = { id: "e", name: "A+B (QA)", email: "b@example.test" };
  const malicious = {
    id: "f",
    name: "<img src=x onerror=alert(1)>",
    email: "x@example.test",
  };
  const members = [a, b, malicious];
  const token = mentionToken(b, members);
  const body = `${token}、 @${malicious.name}`;
  expect(
    mentionedIds(body, members, [
      { id: b.id, token },
      { id: malicious.id, token: `@${malicious.name}` },
    ]),
  ).toEqual(["e", "f"]);
  expect(
    mentionSegments(body, members)
      .filter((p) => p.mention)
      .map((p) => p.text),
  ).toEqual([token, `@${malicious.name}`]);
  expect(hasMention(`${token}さん`, token)).toBe(false);
  expect(mentionedIds("@A+B (QA) ", members)).toEqual([]);
  expect(
    mentionSegments(body, [])
      .map((p) => p.text)
      .join(""),
  ).toBe(body);
});

it("does not reopen a selected mention while typing the following text", () => {
  const inserted = insertMention("@Al", "@Alex", { start: 0, end: 3 });
  const continued = `${inserted.body}S`;
  expect(
    mentionQuery(
      continued,
      continued.length,
      continued.length,
      inserted.mention,
    ),
  ).toBeNull();
  expect(mentionQuery("@Alex S", 7)).toEqual({
    start: 0,
    end: 7,
    query: "Alex S",
  });
  expect(
    mentionQuery(
      `${continued} @佐`,
      continued.length + 3,
      continued.length + 3,
      inserted.mention,
    )?.query,
  ).toBe("佐");
});

it("preserves an explicitly chosen recipient when subsequent words match another member's name", () => {
  const alex = insertMention("", mentionToken(people[1], people), {
    start: 0,
    end: 0,
  });
  expect(
    mentionedIds(`${alex.body}Smith will send the file.`, people, [
      { id: "b", token: mentionToken(people[1], people) },
    ]),
  ).toEqual(["b"]);
  expect(
    mentionedIds(`@Alex Smith will send the file.`, people, [
      { id: "c", token: "@Alex Smith" },
    ]),
  ).toEqual(["c"]);
});

it("never redirects an old qualified mention to a different member after membership changes", () => {
  const first = { id: "a", name: "Alex", email: "a@example.test" };
  const second = { id: "b", name: "Alex", email: "b@example.test" };
  const token = mentionToken(first, [first, second]);
  const selected = [{ id: first.id, token }];
  const body = `${token} 確認をお願いします`;
  expect(mentionedIds(body, [first], selected)).toEqual(["a"]);
  expect(mentionedIds(body, [second], selected)).toEqual([]);
  expect(mentionSegments(body, [second]).filter((p) => p.mention)).toEqual([]);
  expect(
    mentionedIds(
      `${body} @Alex`,
      [second],
      [...selected, { id: second.id, token: "@Alex" }],
    ),
  ).toEqual(["b"]);
  expect(mentionedIds("@Alex <unknown@example.test>さん", [second])).toEqual(
    [],
  );
});

it("retains selected identities when membership or overlapping names change during drafting", () => {
  const first = { id: "a", name: "Alex", email: "a@example.test" };
  const second = { id: "b", name: "Alex", email: "b@example.test" };
  const plain = mentionToken(first, [first]);
  expect(
    mentionedIds(
      "@Alex please review",
      [{ ...first, name: "Blair" }, second],
      [
        { id: first.id, token: plain },
        { id: second.id, token: plain },
      ],
    ),
  ).toEqual([second.id]);
  expect(
    mentionedIds(
      `${plain} 確認をお願いします`,
      [second],
      [{ id: first.id, token: plain }],
    ),
  ).toEqual([]);
  expect(
    mentionedIds(`${plain} Smith will send the file.`, people, [
      { id: "b", token: plain },
    ]),
  ).toEqual(["b"]);
});

it("keeps selected mentions intact before bracketed URLs and email notes", () => {
  const alex = people[1];
  const selected = [{ id: alex.id, token: "@Alex" }];
  expect(
    mentionedIds("@Alex please email <user@example.test>", [alex], selected),
  ).toEqual(["b"]);
  expect(
    mentionedIds("@Alex please check <https://example.test>", [alex], selected),
  ).toEqual(["b"]);
  expect(
    mentionedIds(
      "@Alex please check <https://user@example.test>",
      [alex],
      selected,
    ),
  ).toEqual(["b"]);
});

it("renders both qualified recipients and preserves another mention after email notes", () => {
  const a = { id: "a", name: "Alex", email: "a@example.test" };
  const b = { id: "b", name: "Alex", email: "b@example.test" };
  const selected = [a, b].map((p) => ({
    id: p.id,
    token: mentionToken(p, [a, b]),
  }));
  expect(
    mentionSegments(selected.map((p) => p.token).join(" "), [a, b])
      .filter((p) => p.mention)
      .map((p) => p.text),
  ).toEqual(selected.map((p) => p.token));
  const bob = { id: "bob", name: "Bob", email: "bob@example.test" };
  const other = { ...bob, id: "other", email: "other@example.test" };
  const picks = [
    { id: a.id, token: "@Alex" },
    { id: bob.id, token: mentionToken(bob, [bob, other]) },
  ];
  expect(
    mentionedIds(
      `@Alex please email <user@example.test> ${picks[1].token}`,
      [a, bob, other],
      picks,
    ),
  ).toEqual([a.id, bob.id]);
  const old = { ...a, name: "<QA> Alex" },
    peer = { ...b, name: "<QA> Alex" };
  const token = mentionToken(old, [old, peer]);
  expect(mentionedIds(token, [peer], [{ id: old.id, token }])).toEqual([]);
});

it("retains the first selected spelling after a membership change and deleting the second spelling", () => {
  const alex = { id: "alex", name: "Alex", email: "alex@example.test" };
  const other = {
    id: "other",
    name: "Alex Smith",
    email: "other@example.test",
  };
  const first = { id: alex.id, token: mentionToken(alex, [alex]) };
  const second = { id: alex.id, token: mentionToken(alex, [alex, other]) };
  expect(
    mentionedIds(`${first.token} 残した本文`, [alex, other], [first, second]),
  ).toEqual([alex.id]);
});
