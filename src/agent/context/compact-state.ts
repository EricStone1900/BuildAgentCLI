export class CompactState {
  consecutiveFailures = 0;
  totalCompactions = 0;
  microCompactions = 0;
  totalTokensSaved = 0;

  get open() {
    return this.consecutiveFailures >= 3;
  }

  success(saved: number) {
    this.consecutiveFailures = 0;
    this.totalCompactions++;
    this.totalTokensSaved += saved;
  }
}
