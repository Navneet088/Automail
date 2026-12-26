import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import NotFoundPage from './NotFoundPage.jsx';

function renderAt(entries, initialIndex = entries.length - 1) {
  return render(
    <MemoryRouter initialEntries={entries} initialIndex={initialIndex}>
      <Routes>
        <Route path="/dashboard" element={<div>Dashboard destination</div>} />
        <Route path="/mail/inbox" element={<div>Inbox destination</div>} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('NotFoundPage', () => {
  it('explains the missing page and sets the document title', () => {
    renderAt(['/missing-page']);
    expect(screen.getByRole('heading', { name: /couldn’t find that page/i })).toBeInTheDocument();
    expect(screen.getByText('404')).toBeInTheDocument();
    expect(screen.getByText(/the link may be broken/i)).toBeInTheDocument();
    expect(document.title).toBe('Page not found · AutoMail');
  });

  it('offers working links back to the dashboard and inbox', () => {
    renderAt(['/missing-page']);
    const dashboard = screen.getByRole('link', { name: /back to dashboard/i });
    const inbox = screen.getByRole('link', { name: /open inbox/i });
    expect(dashboard).toHaveAttribute('href', '/dashboard');
    expect(inbox).toHaveAttribute('href', '/mail/inbox');

    fireEvent.click(inbox);
    expect(screen.getByText('Inbox destination')).toBeInTheDocument();
  });

  it('goes back to the previous page', () => {
    renderAt(['/dashboard', '/missing-page']);
    fireEvent.click(screen.getByRole('button', { name: /go back/i }));
    expect(screen.getByText('Dashboard destination')).toBeInTheDocument();
  });
});
