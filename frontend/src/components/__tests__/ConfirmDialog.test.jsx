import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({ effects: [], dialog: null }));

vi.mock('react', () => ({
  useEffect: (effect) => harness.effects.push(effect),
  useId: (() => { let id = 0; return () => `test-${++id}`; })(),
  useRef: () => ({ current: harness.dialog }),
}));
vi.mock('react-dom', () => ({ createPortal: (node) => node }));
vi.mock('lucide-react', () => ({ AlertTriangle: () => null, AlertCircle: () => null }));
vi.mock('../Button', () => ({ default: (props) => <button {...props} /> }));

import ConfirmDialog from '../ConfirmDialog';

class MockHTMLElement {
  constructor() { this.isConnected = true; this.focus = vi.fn(); }
}

describe('ConfirmDialog focus management', () => {
  let priorFocus;
  let first;
  let last;
  let dialog;
  let keyHandler;

  beforeEach(() => {
    harness.effects = [];
    priorFocus = new MockHTMLElement();
    first = new MockHTMLElement();
    last = new MockHTMLElement();
    dialog = new MockHTMLElement();
    dialog.querySelector = vi.fn(() => first);
    dialog.querySelectorAll = vi.fn(() => [first, last]);
    harness.dialog = dialog;
    globalThis.HTMLElement = MockHTMLElement;
    globalThis.document = { activeElement: priorFocus, body: {} };
    globalThis.window = {
      addEventListener: vi.fn((event, handler) => { if (event === 'keydown') keyHandler = handler; }),
      removeEventListener: vi.fn(),
    };
  });

  it('traps Tab and Shift+Tab inside the dialog and restores focus on dismissal', () => {
    ConfirmDialog({ open: true, title: 'Confirm', message: 'Proceed?', onCancel: vi.fn() });
    const restore = harness.effects[0]();
    const removeTrap = harness.effects[1]();
    expect(first.focus).toHaveBeenCalledTimes(1);

    document.activeElement = last;
    const forward = { key: 'Tab', shiftKey: false, preventDefault: vi.fn() };
    keyHandler(forward);
    expect(forward.preventDefault).toHaveBeenCalledOnce();
    expect(first.focus).toHaveBeenCalledTimes(2);

    document.activeElement = first;
    const backward = { key: 'Tab', shiftKey: true, preventDefault: vi.fn() };
    keyHandler(backward);
    expect(backward.preventDefault).toHaveBeenCalledOnce();
    expect(last.focus).toHaveBeenCalledOnce();

    restore();
    removeTrap();
    expect(priorFocus.focus).toHaveBeenCalledOnce();
    expect(window.removeEventListener).toHaveBeenCalledWith('keydown', keyHandler);
  });
});
