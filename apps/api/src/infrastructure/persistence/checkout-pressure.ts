/** Bounded statistics for one reporting window. Times exclude tenant scope setup and SQL. */
export class CheckoutPressure {
  private peakWaiting = 0;
  private maxCheckoutMs = 0;
  private checkoutFailures = 0;
  private checkouts = 0;

  queued(waiting: number): void {
    this.peakWaiting = Math.max(this.peakWaiting, waiting);
  }

  completed(ms: number, failed: boolean): void {
    this.checkouts += 1;
    this.checkoutFailures += Number(failed);
    this.maxCheckoutMs = Math.max(this.maxCheckoutMs, ms);
  }

  take(waiting: number) {
    const window = {
      peakWaiting: Math.max(waiting, this.peakWaiting),
      maxCheckoutMs: Math.round(this.maxCheckoutMs),
      checkoutFailures: this.checkoutFailures,
      checkouts: this.checkouts,
    };
    this.peakWaiting = waiting;
    this.maxCheckoutMs = 0;
    this.checkoutFailures = 0;
    this.checkouts = 0;
    return window;
  }
}
