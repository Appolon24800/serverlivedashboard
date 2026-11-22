import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const WAIT_MS = 25_000;
/* A tablet that reconnects later must not ring for an old request. */
const FRESH_MS = 60_000;
const REPEAT_MS = 30_000;

const digest = (text) => createHash('sha256').update(text).digest();

/* The alarm lives in memory only, so a server restart can never replay one. */
export function createWake({ token, now = Date.now, waitMs = WAIT_MS } = {}) {
  let alarm = null;
  let stoppedId = null;
  const waiters = new Set();

  function pending(seen) {
    if (stoppedId && stoppedId === seen) return { stop: true };
    if (alarm && now() - alarm.at <= FRESH_MS && alarm.id !== seen) return { id: alarm.id };
    return null;
  }

  function flush() {
    [...waiters].forEach((waiter) => {
      const value = pending(waiter.seen);
      if (value) waiter.finish(value);
    });
  }

  return {
    enabled: Boolean(token),
    authorized(header) {
      if (!token) return false;
      const match = /^Bearer (.+)$/.exec(header || '');
      return Boolean(match) && timingSafeEqual(digest(match[1]), digest(token));
    },
    trigger() {
      if (!alarm || now() - alarm.at >= REPEAT_MS) {
        alarm = { id: randomBytes(8).toString('hex'), at: now() };
        stoppedId = null;
      }
      const listeners = waiters.size;
      flush();
      return { id: alarm.id, listeners };
    },
    stop() {
      if (alarm) stoppedId = alarm.id;
      alarm = null;
      flush();
      return { stopped: Boolean(stoppedId) };
    },
    wait(seen, onClose) {
      const ready = pending(seen);
      if (ready) return Promise.resolve(ready);
      return new Promise((resolve) => {
        const waiter = {
          seen,
          finish(value) {
            clearTimeout(timer);
            waiters.delete(waiter);
            resolve(value);
          },
        };
        const timer = setTimeout(() => waiter.finish({}), waitMs);
        waiters.add(waiter);
        onClose?.(() => waiter.finish({}));
      });
    },
  };
}
