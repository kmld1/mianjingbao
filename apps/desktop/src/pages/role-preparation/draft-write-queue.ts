export class DraftWriteQueue<T> {
  private revision = 0;
  private savedRevision = 0;
  private pending: Promise<boolean> | undefined;

  constructor(
    private value: T,
    private version: number | undefined,
    private readonly write: (value: T, version?: number) => Promise<number>,
  ) {}

  update(value: T) {
    this.value = value;
    this.revision += 1;
  }

  flush(): Promise<boolean> {
    return this.pending ??= this.drain().finally(() => { this.pending = undefined; });
  }

  get persistedVersion() {
    return this.version;
  }

  private async drain() {
    let wrote = false;
    while (this.savedRevision < this.revision) {
      const revision = this.revision;
      this.version = await this.write(this.value, this.version);
      this.savedRevision = revision;
      wrote = true;
    }
    return wrote;
  }
}
