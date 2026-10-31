const LOCAL_DATA_NOT_CLEARED =
  "端末内のデータを削除できませんでした。アプリデータを削除してください。";
// Shown after the server step succeeded but this device kept some data.
export const loggedOutButLocalDataKept = `ログアウトしましたが、${LOCAL_DATA_NOT_CLEARED}`;
export const deletedButLocalDataKept = `退会しましたが、${LOCAL_DATA_NOT_CLEARED}`;

export function localCleanupFailed(
  results: readonly PromiseSettledResult<unknown>[],
) {
  return results.some((item) => item.status === "rejected");
}
