// A stand-in IntersectionObserver for the jsdom tests (jsdom has none), so a
// test can say when an observed element enters or leaves the viewport, as a
// browser does on a scroll. Restore with vi.unstubAllGlobals() after each
// test. Test data only.
import { act } from '@testing-library/react';
import { vi } from 'vitest';

import { settle } from './scoring-fixtures.js';

/**
 * Install the stand-in; `report(element, inView)` tells every observer watching `element` whether it is inside the
 * viewport.
 */
export function stubIntersectionObserver() {
  const observers = new Set();
  class FakeIntersectionObserver {
    constructor(callback) {
      this.callback = callback;
      this.targets = new Set();
      observers.add(this);
    }
    observe(element) {
      this.targets.add(element);
    }
    unobserve(element) {
      this.targets.delete(element);
    }
    disconnect() {
      this.targets.clear();
      observers.delete(this);
    }
    takeRecords() {
      return [];
    }
  }
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
  return {
    async report(element, inView) {
      await act(async () => {
        for (const observer of [...observers]) {
          if (observer.targets.has(element)) observer.callback([{ target: element, isIntersecting: inView }], observer);
        }
      });
      await settle(10);
    },
  };
}
