import type { Layout } from "@taskroom/shared";

export type LayoutUpdate = Layout | ((layout: Layout) => Layout);

// Optimistic personal-layout edits share one versioned write queue. A failed
// batch cancels its remaining writes instead of overwriting a newer layout.
export class LayoutWrites {
  private tail: Promise<void> = Promise.resolve();
  private count = 0;
  private version = -1;
  private confirmed: Layout | null = null;
  private latest: Layout | null = null;
  private failure: unknown;
  private failed = false;

  constructor(
    private options: {
      read: () => { layout: Layout; version: number };
      write: (layout: Layout, version: number) => Promise<number>;
      pending: (layout: Layout | null) => void;
      confirm: (layout: Layout, version: number) => void;
      error: (error: unknown) => void;
    },
  ) {}

  save(update: LayoutUpdate): Promise<void> {
    if (!this.count) {
      const current = this.options.read();
      if (current.version >= this.version) {
        this.version = current.version;
        this.confirmed = current.layout;
      }
      this.latest = this.confirmed;
      this.failure = undefined;
      this.failed = false;
    }
    const layout =
      typeof update === "function" ? update(this.latest as Layout) : update;
    this.latest = layout;
    this.count++;
    this.options.pending(layout);
    const write = this.tail.then(async () => {
      if (this.failed) throw this.failure;
      try {
        this.version = await this.options.write(layout, this.version);
        this.confirmed = layout;
        this.options.confirm(layout, this.version);
      } catch (error) {
        this.failure = error;
        this.failed = true;
        this.options.error(error);
        throw error;
      }
    });
    const result = write.finally(() => {
      this.count--;
      if (!this.count) {
        this.latest = this.confirmed;
        this.options.pending(null);
      }
    });
    this.tail = result.catch(() => undefined);
    return result;
  }
}
