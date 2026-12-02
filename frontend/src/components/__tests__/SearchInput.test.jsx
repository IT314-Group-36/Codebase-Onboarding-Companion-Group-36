import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react', () => ({
  useState: (initial) => [initial, vi.fn()],
  useRef: (initial) => ({ current: initial }),
  useEffect: vi.fn(),
}));

import SearchInput from '../SearchInput';

function renderElement(value, onChange, props = {}) {
  const tree = SearchInput({ value, onChange, ...props });
  return { input: tree.props.children[1], clear: tree.props.children[2] };
}

describe('SearchInput', () => {
  beforeEach(() => vi.useFakeTimers());

  it('clears on Escape and immediately calls onChange with an empty string', () => {
    const onChange = vi.fn();
    const { input } = renderElement('query', onChange);

    input.props.onKeyDown({ key: 'Escape', preventDefault: vi.fn() });

    expect(onChange).toHaveBeenCalledWith('');
  });

  it('uses immediate updates by default for existing callers', () => {
    const onChange = vi.fn();
    const { input } = renderElement('', onChange);

    input.props.onChange({ target: { value: 'new query' } });

    expect(onChange).toHaveBeenCalledWith('new query');
  });

  it('debounces updates when debounceMs is provided', () => {
    const onChange = vi.fn();
    const { input } = renderElement('', onChange, { debounceMs: 250 });

    input.props.onChange({ target: { value: 'first' } });
    input.props.onChange({ target: { value: 'latest' } });
    expect(onChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(250);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('latest');
  });
});
