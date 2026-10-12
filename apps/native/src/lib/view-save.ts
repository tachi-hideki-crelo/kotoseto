// Keep a committed write separate from reloading and leaving the editor. A
// retry after a failed refresh must not append the same new view a second time.
export class ViewSave {
  saved = false;
  busy = false;
  private left = false;
  async run({
    write,
    refresh,
    settled,
    leave,
  }: {
    write: () => Promise<void>;
    refresh: () => Promise<boolean>;
    settled: () => void;
    leave: () => void;
  }) {
    if (this.busy || this.left) return;
    this.busy = true;
    let refreshed = false;
    try {
      if (!this.saved) {
        await write();
        this.saved = true;
      }
      refreshed = await refresh();
    } finally {
      this.busy = false;
      settled();
    }
    if (refreshed && !this.left) {
      this.left = true;
      leave();
    }
    return refreshed;
  }
}
