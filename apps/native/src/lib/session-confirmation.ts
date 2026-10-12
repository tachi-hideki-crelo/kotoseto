export function confirmedSessionUserId(
  data: {
    user: { id: string };
    session: { emailConfirmed?: boolean };
  } | null,
) {
  return data?.session.emailConfirmed === true ? data.user.id : null;
}
