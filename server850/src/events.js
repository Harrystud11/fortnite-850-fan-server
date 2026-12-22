/**
 * In-memory event inbox per account, used by the polling channel (GET /api/events).
 * Events are kept only in memory; clients poll with their last event id as cursor.
 */
export class EventBus {
  constructor({ maxPerAccount = 200 } = {}) {
    this.maxPerAccount = maxPerAccount;
    this.seq = 0;
    this.inboxes = new Map();
    this.waiters = new Map();
  }

  publish(accountIds, type, data = {}) {
    const targets = [...new Set(accountIds)].filter((id) => typeof id === 'string' && id.length > 0);
    for (const accountId of targets) {
      const event = { id: ++this.seq, type, at: new Date().toISOString(), data };
      let inbox = this.inboxes.get(accountId);
      if (!inbox) {
        inbox = [];
        this.inboxes.set(accountId, inbox);
      }
      inbox.push(event);
      if (inbox.length > this.maxPerAccount) inbox.splice(0, inbox.length - this.maxPerAccount);
      const waiting = this.waiters.get(accountId);
      if (waiting) {
        this.waiters.delete(accountId);
        for (const waiter of waiting) waiter.resolve();
      }
    }
  }

  /** Events for one account with id greater than `since`. */
  list(accountId, since = 0) {
    const inbox = this.inboxes.get(accountId) || [];
    const events = inbox.filter((event) => event.id > since);
    const cursor = events.length > 0 ? events[events.length - 1].id : Math.max(since, this.seq);
    return { cursor, events };
  }

  /** Resolve when the account has an event after `since`, or after `waitMs`. */
  waitFor(accountId, since, waitMs) {
    if (waitMs <= 0) return Promise.resolve();
    const { events } = this.list(accountId, since);
    if (events.length > 0) return Promise.resolve();
    return new Promise((resolve) => {
      let timer = null;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        const waiting = this.waiters.get(accountId);
        if (waiting) {
          waiting.delete(waiter);
          if (waiting.size === 0) this.waiters.delete(accountId);
        }
        resolve();
      };
      const waiter = { resolve: cleanup };
      let waiting = this.waiters.get(accountId);
      if (!waiting) {
        waiting = new Set();
        this.waiters.set(accountId, waiting);
      }
      waiting.add(waiter);
      timer = setTimeout(cleanup, waitMs);
      timer.unref?.();
    });
  }

  /** Release all pending long polls (used on shutdown). */
  close() {
    for (const waiting of this.waiters.values()) {
      for (const waiter of waiting) waiter.resolve();
    }
    this.waiters.clear();
  }
}
