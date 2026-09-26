export interface PendingOperation {
  value: string;
  id: string;
}

export function operationFor(
  previous: PendingOperation | null,
  value: unknown,
  createId: () => string,
): PendingOperation {
  const serialized = JSON.stringify(value);
  return previous?.value === serialized
    ? previous
    : { value: serialized, id: createId() };
}
