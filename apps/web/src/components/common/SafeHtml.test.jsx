import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SafeHtml, sanitizeHtml } from './SafeHtml.jsx';

describe('sanitizeHtml', () => {
  it('keeps safe formatting and strips scripts, event handlers and dangerous tags', () => {
    const dirty = [
      '<h2>Invoice #2048</h2>',
      '<p onclick="steal()">Amount due: <strong>$2,400</strong></p>',
      '<script>window.pwned = true</script>',
      '<iframe src="https://evil.example"></iframe>',
      '<form action="/steal"><input name="password"><button>Submit</button></form>',
      '<img src="https://cdn.example/logo.png" onerror="alert(1)">',
    ].join('');
    const clean = sanitizeHtml(dirty);
    expect(clean).toContain('<h2>Invoice #2048</h2>');
    expect(clean).toContain('<strong>$2,400</strong>');
    expect(clean).not.toMatch(/<script/i);
    expect(clean).not.toMatch(/onclick/i);
    expect(clean).not.toMatch(/onerror/i);
    expect(clean).not.toMatch(/<iframe/i);
    expect(clean).not.toMatch(/<form/i);
    expect(clean).not.toMatch(/window\.pwned/);
  });

  it('neutralises javascript: links but hardens safe links and images', () => {
    const clean = sanitizeHtml(
      '<a href="javascript:alert(1)">bad</a> <a href="https://example.com/docs" onclick="x()">docs</a> <img src="https://cdn.example/a.png">',
    );
    expect(clean).not.toMatch(/javascript:/i);
    expect(clean).not.toMatch(/onclick/i);
    expect(clean).toMatch(/<a[^>]*href="https:\/\/example\.com\/docs"[^>]*>docs<\/a>/);
    expect(clean).toContain('target="_blank"');
    expect(clean).toContain('rel="noopener noreferrer nofollow"');
    expect(clean).toContain('loading="lazy"');
    expect(clean).toContain('referrerpolicy="no-referrer"');
    expect(clean).not.toContain('target="_blank">bad<');
  });

  it('returns an empty string for empty input', () => {
    expect(sanitizeHtml('')).toBe('');
    expect(sanitizeHtml(null)).toBe('');
    expect(sanitizeHtml(undefined)).toBe('');
  });
});

describe('SafeHtml', () => {
  it('renders sanitised email HTML inside the prose container', () => {
    const { container } = render(
      <SafeHtml html={'<p>Hello <em>there</em><script>alert(1)</script><a href="https://example.com">read more</a></p>'} />,
    );
    const prose = container.querySelector('.prose-email');
    expect(prose).not.toBeNull();
    expect(prose.querySelector('script')).toBeNull();
    expect(screen.getByText('Hello')).toBeInTheDocument();
    expect(screen.getByText('read more')).toHaveAttribute('target', '_blank');
    expect(screen.getByText('read more')).toHaveAttribute('rel', 'noopener noreferrer nofollow');
  });

  it('shows the empty fallback for blank or empty-paragraph bodies', () => {
    const { rerender, container } = render(<SafeHtml html="" emptyText="No message body" />);
    expect(screen.getByText('No message body')).toBeInTheDocument();
    expect(container.querySelector('.prose-email')).toBeNull();

    rerender(<SafeHtml html="<p></p>" emptyText="No message body" />);
    expect(screen.getByText('No message body')).toBeInTheDocument();

    rerender(<SafeHtml html="" />);
    expect(container).toBeEmptyDOMElement();
  });
});
