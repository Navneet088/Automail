import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Trash2 } from 'lucide-react';
import { ConfirmDialog } from './confirm-dialog.jsx';

function setup(overrides = {}) {
  const props = {
    open: true,
    onOpenChange: vi.fn(),
    onConfirm: vi.fn(),
    title: 'Delete contact?',
    description: 'This removes the contact from every group and stops active follow-ups.',
    confirmLabel: 'Delete contact',
    cancelLabel: 'Keep contact',
    destructive: true,
    icon: Trash2,
    ...overrides,
  };
  const utils = render(<ConfirmDialog {...props} />);
  return { ...utils, props };
}

describe('ConfirmDialog', () => {
  it('renders nothing while closed', () => {
    setup({ open: false });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows the title, description, extra content and action labels', () => {
    setup({
      children: <input aria-label="Type DELETE to confirm" />,
    });
    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText('Delete contact?')).toBeInTheDocument();
    expect(screen.getByText(/removes the contact from every group/)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /type delete to confirm/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete contact' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Keep contact' })).toBeEnabled();
  });

  it('calls onConfirm once when the confirm button is clicked', () => {
    const { props } = setup();
    fireEvent.click(screen.getByTestId('confirm-action'));
    expect(props.onConfirm).toHaveBeenCalledTimes(1);
    expect(props.onOpenChange).not.toHaveBeenCalled();
  });

  it('closes through cancel, the close icon and the dialog change callback', () => {
    const { props } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Keep contact' }));
    expect(props.onOpenChange).toHaveBeenCalledWith(false);

    props.onOpenChange.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
  });

  it('disables the confirm button when confirmation is not allowed yet', () => {
    const { props } = setup({ confirmDisabled: true, confirmLabel: 'Delete everything' });
    const confirm = screen.getByTestId('confirm-action');
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(props.onConfirm).not.toHaveBeenCalled();
  });

  it('locks both buttons and shows a spinner while loading', () => {
    const { props } = setup({ loading: true });
    const confirm = screen.getByTestId('confirm-action');
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveAttribute('aria-busy', 'true');
    expect(confirm.querySelector('.animate-spin')).toBeInTheDocument();
    const cancel = screen.getByRole('button', { name: 'Keep contact' });
    expect(cancel).toBeDisabled();
    fireEvent.click(confirm);
    fireEvent.click(cancel);
    expect(props.onConfirm).not.toHaveBeenCalled();
    expect(props.onOpenChange).not.toHaveBeenCalled();
  });

  it('uses the destructive button style only for destructive confirmations', () => {
    const { unmount } = setup({ destructive: true });
    const destructiveClass = screen.getByTestId('confirm-action').className;
    expect(destructiveClass).toContain('bg-destructive');
    unmount();

    setup({ destructive: false, title: 'Send campaign?', confirmLabel: 'Send now', icon: undefined });
    const normalClass = screen.getByTestId('confirm-action').className;
    expect(normalClass).toContain('bg-orangeAccent');
    expect(normalClass).not.toContain('bg-destructive');
    expect(screen.getByText('Send campaign?')).toBeInTheDocument();
  });
});
