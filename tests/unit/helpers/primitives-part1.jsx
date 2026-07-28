// Test helpers for area 3 (primitives part 1: actions, cards, page header
// and form controls).
//
// 1. jsdom shims that Radix Select, Radix Popover and cmdk need: pointer
//    capture, scrollIntoView and ResizeObserver. Each shim is installed only
//    when jsdom lacks the API, so this module is safe to import alongside
//    any shim that tests/unit/setup.js may install.
// 2. captureRenderError(ui): renders ui inside an error boundary and returns
//    the error the render threw (or null), with React's console noise muted.
import { Component } from 'react';
import { render } from '@testing-library/react';
import { vi } from 'vitest';

export function installPrimitiveDomShims() {
  const proto = globalThis.Element && globalThis.Element.prototype;
  if (proto) {
    if (!proto.hasPointerCapture) proto.hasPointerCapture = () => false;
    if (!proto.setPointerCapture) proto.setPointerCapture = () => {};
    if (!proto.releasePointerCapture) proto.releasePointerCapture = () => {};
    if (!proto.scrollIntoView) proto.scrollIntoView = () => {};
  }
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
}

installPrimitiveDomShims();

class CaptureBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error) {
    this.props.onError(error);
  }

  render() {
    return this.state.error ? null : this.props.children;
  }
}

export function captureRenderError(ui) {
  let caught = null;
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    render(
      <CaptureBoundary
        onError={(error) => {
          caught = caught || error;
        }}
      >
        {ui}
      </CaptureBoundary>,
    );
  } catch (error) {
    caught = caught || error;
  } finally {
    spy.mockRestore();
  }
  return caught;
}
