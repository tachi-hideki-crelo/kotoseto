import type { QueryClient } from "@tanstack/react-query";
import type { Snapshot } from "@taskroom/shared";

export async function refreshWorkspaceSnapshot(
  client: QueryClient,
  userId: string,
): Promise<Snapshot> {
  if (navigator.onLine === false)
    throw new Error("オンラインで再読み込みしてください。");
  const queryKey = ["workspace"];
  const read = client.getQueryCache().find<Snapshot | null>({
    queryKey,
    exact: true,
  })?.options.queryFn;
  if (typeof read !== "function")
    throw new Error("画面を開き直して、もう一度お試しください。");
  // Invalidation skips disabled queries. Reuse the guarded/cache-aware query
  // function for an explicit read, after cancelling any pre-write request.
  await client.cancelQueries({ queryKey, exact: true });
  await client.invalidateQueries({
    queryKey,
    exact: true,
    refetchType: "none",
  });
  const data = await client.fetchQuery({
    queryKey,
    queryFn: read,
    staleTime: 0,
    retry: false,
    networkMode: "always",
  });
  if (!data || data.user.id !== userId)
    throw new Error("ログイン状態を確認して、画面を開き直してください。");
  return data;
}
