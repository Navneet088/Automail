import { describe, it, expect, beforeEach } from 'vitest';
import { useComposeStore } from './compose.js';

beforeEach(() => {
  useComposeStore.setState({ open: false, prefill: null });
});

describe('compose store', () => {
  it('starts closed with no prefill', () => {
    expect(useComposeStore.getState().open).toBe(false);
    expect(useComposeStore.getState().prefill).toBeNull();
  });

  it('opens with prefill data and closes again', () => {
    const prefill = { to: ['ava@example.com'], subject: 'Hello', replyToMessageId: 'm1' };
    useComposeStore.getState().openCompose(prefill);
    expect(useComposeStore.getState().open).toBe(true);
    expect(useComposeStore.getState().prefill).toEqual(prefill);

    useComposeStore.getState().closeCompose();
    expect(useComposeStore.getState().open).toBe(false);
    expect(useComposeStore.getState().prefill).toBeNull();
  });

  it('opens with an empty prefill when called without arguments', () => {
    useComposeStore.getState().openCompose();
    expect(useComposeStore.getState().open).toBe(true);
    expect(useComposeStore.getState().prefill).toEqual({});
  });

  it('updates the prefill while keeping the dialog open', () => {
    useComposeStore.getState().openCompose({ subject: 'First' });
    useComposeStore.getState().setPrefill({ subject: 'Second', to: ['b@example.com'] });
    expect(useComposeStore.getState().open).toBe(true);
    expect(useComposeStore.getState().prefill).toEqual({ subject: 'Second', to: ['b@example.com'] });
  });

  it('notifies subscribers when state changes', () => {
    const seen = [];
    const unsubscribe = useComposeStore.subscribe((state) => seen.push(state.open));
    useComposeStore.getState().openCompose({ subject: 'A' });
    useComposeStore.getState().closeCompose();
    unsubscribe();
    useComposeStore.getState().openCompose({ subject: 'B' });
    expect(seen).toEqual([true, false]);
  });
});
