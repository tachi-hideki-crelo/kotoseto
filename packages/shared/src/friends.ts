import type { Person } from "./index";

export interface Friend {
  id: string;
  email: string;
  name: string;
  image: string | null;
  userId: string | null;
  createdAt: string;
}
export type FriendSource =
  | { invitationId: string }
  | { projectId: string; userId: string };
export interface FriendCandidate {
  source: FriendSource;
  email: string;
  name: string;
  image: string | null;
  isFriend?: boolean;
  resolved?: boolean;
}
export interface ReceivedInvitation {
  id: string;
  projectName: string;
  expiresAt: string;
  inviter: (FriendCandidate & { id: string }) | null;
}
export function friendPerson(friend: Friend | FriendCandidate): Person {
  return {
    id: "id" in friend ? friend.id : friend.email,
    name: friend.name,
    email: friend.email,
    image: friend.image,
  };
}
// Prefer an accepted account source; keep the newest when sources are equal.
export function uniqueFriendCandidates(candidates: FriendCandidate[]) {
  const chosen = new Map<string, FriendCandidate>();
  for (const candidate of candidates) {
    const key = candidate.email.toLowerCase();
    const previous = chosen.get(key);
    if (!previous || (!previous.resolved && candidate.resolved))
      chosen.set(key, candidate);
  }
  return [...chosen.values()];
}
