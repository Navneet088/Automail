import { useState } from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { TagInput } from './tag-input.jsx';

function Harness({ initial = [], ...props }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <TagInput value={value} onChange={setValue} ariaLabel="Tags" {...props} />
      <output data-testid="value">{value.join('|')}</output>
    </>
  );
}

const valueOf = () => screen.getByTestId('value').textContent;
const input = () => screen.getByLabelText('Tags');
const type = (text) => fireEvent.change(input(), { target: { value: text } });

describe('TagInput', () => {
  it('commits trimmed values on Enter, comma and semicolon', () => {
    render(<Harness />);
    type('  vip  ');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(valueOf()).toBe('vip');
    expect(input()).toHaveValue('');

    type('lead');
    fireEvent.keyDown(input(), { key: ',' });
    expect(valueOf()).toBe('vip|lead');

    type('newsletter');
    fireEvent.keyDown(input(), { key: ';' });
    expect(valueOf()).toBe('vip|lead|newsletter');
    expect(input()).toHaveValue('');
  });

  it('splits multiple comma or newline separated items in one entry and ignores blanks', () => {
    render(<Harness />);
    type('  alpha ,  beta,gamma  ');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(valueOf()).toBe('alpha|beta|gamma');

    type('delta; epsilon');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(valueOf()).toBe('alpha|beta|gamma|delta|epsilon');

    type('   ');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(valueOf()).toBe('alpha|beta|gamma|delta|epsilon');
  });

  it('skips duplicates case-insensitively and explains what happened', () => {
    render(<Harness initial={['vip']} />);
    type('VIP');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(valueOf()).toBe('vip');
    expect(screen.getByText('Duplicate or limit reached — skipped one item.')).toBeInTheDocument();

    type('lead, VIP, LEAD, partner');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(valueOf()).toBe('vip|lead|partner');
    expect(screen.getByText('Skipped 2 duplicate items.')).toBeInTheDocument();

    // Typing clears the hint.
    type('x');
    expect(screen.queryByText(/duplicate/i)).not.toBeInTheDocument();
  });

  it('commits on blur without showing duplicate hints', () => {
    render(<Harness initial={['vip']} />);
    type('lead');
    fireEvent.blur(input());
    expect(valueOf()).toBe('vip|lead');
    expect(screen.queryByText(/duplicate/i)).not.toBeInTheDocument();

    type('LEAD');
    fireEvent.blur(input());
    expect(valueOf()).toBe('vip|lead');
    expect(screen.queryByText(/duplicate/i)).not.toBeInTheDocument();
  });

  it('removes the last chip on Backspace only when the draft is empty, and via the remove button', () => {
    render(<Harness initial={['vip', 'lead', 'partner']} />);
    type('new');
    fireEvent.keyDown(input(), { key: 'Backspace' });
    expect(valueOf()).toBe('vip|lead|partner');

    type('');
    fireEvent.keyDown(input(), { key: 'Backspace' });
    expect(valueOf()).toBe('vip|lead');

    fireEvent.click(screen.getByRole('button', { name: 'Remove vip' }));
    expect(valueOf()).toBe('lead');
    expect(screen.queryByRole('button', { name: 'Remove vip' })).not.toBeInTheDocument();
  });

  it('enforces the maxItems limit while entering several values at once', () => {
    render(<Harness maxItems={2} />);
    type('one, two, three');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(valueOf()).toBe('one|two');
    expect(screen.getByText('Duplicate or limit reached — skipped one item.')).toBeInTheDocument();
    expect(input()).toHaveValue('');
  });

  it('applies normalisation before de-duplicating', () => {
    render(<Harness normalize={(s) => s.toLowerCase()} initial={['vip']} />);
    type('VIP,  LEAD_1 ');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(valueOf()).toBe('vip|lead_1');
  });

  it('supports splitOnSpace for whitespace separated lists', () => {
    render(<Harness splitOnSpace />);
    type('one two  three');
    fireEvent.keyDown(input(), { key: ',' });
    expect(valueOf()).toBe('one|two|three');
  });

  it('marks invalid entries and warns until they are removed', () => {
    const validate = (value) => value.includes('@');
    render(<Harness initial={['good@example.com', 'not-an-email']} validate={validate} />);
    expect(screen.getByText('Some entries are not valid — remove or fix them before continuing.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove good@example.com' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove not-an-email' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Remove not-an-email' }));
    expect(screen.queryByText(/not valid/i)).not.toBeInTheDocument();
    expect(valueOf()).toBe('good@example.com');

    type('also-bad');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(screen.getByText(/not valid/i)).toBeInTheDocument();
  });

  it('disables input and hides remove buttons when disabled', () => {
    render(<Harness initial={['vip']} disabled />);
    expect(input()).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Remove vip' })).not.toBeInTheDocument();
  });

  it('shows the placeholder only while the input is empty and focuses the input on container click', () => {
    render(<Harness placeholder="Add a tag…" />);
    expect(input()).toHaveAttribute('placeholder', 'Add a tag…');
    expect(input()).toHaveAttribute('aria-label', 'Tags');
    fireEvent.click(input().parentElement);
    expect(document.activeElement).toBe(input());

    type('vip');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(input()).toHaveAttribute('placeholder', '');
  });
});
