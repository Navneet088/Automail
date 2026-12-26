import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import SettingsLayout, { SETTINGS_NAV } from './SettingsLayout.jsx';

function renderLayout(initialPath = '/settings/accounts') {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route path="/settings" element={<SettingsLayout />}>
          <Route path="accounts" element={<p>Accounts outlet</p>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe('SettingsLayout', () => {
  it('renders the settings heading, every section link and the active outlet', () => {
    renderLayout();
    expect(screen.getByRole('heading', { name: 'Settings', level: 1 })).toBeInTheDocument();
    expect(screen.getByText('Accounts outlet')).toBeInTheDocument();

    for (const item of SETTINGS_NAV) {
      // Each section appears once in the mobile pill strip and once in the desktop list.
      expect(screen.getAllByRole('link', { name: new RegExp(item.label, 'i') })).toHaveLength(2);
    }
    const activeLinks = screen.getAllByRole('link', { name: /Connected Gmail accounts/i });
    for (const link of activeLinks) {
      expect(link).toHaveAttribute('href', '/settings/accounts');
      expect(link).toHaveAttribute('aria-current', 'page');
    }
  });

  it('keeps the mobile pill strip inside a shrinkable single-column track', () => {
    // Regression: the mobile nav is an overflowing pill strip; in an implicit `auto` grid
    // column it widened the whole Settings page to ~626 px on a 360 px viewport. The grid
    // must use minmax(0, 1fr) on mobile and the nav must be allowed to shrink below its
    // content width so the list scrolls inside the viewport instead.
    renderLayout();
    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    const grid = nav.parentElement;
    expect(grid.className).toContain('grid-cols-1');
    expect(grid.className).toContain('lg:grid-cols-[248px_minmax(0,1fr)]');
    expect(nav.className).toContain('min-w-0');

    const mobileList = nav.querySelector('ul');
    expect(mobileList.className).toContain('overflow-x-auto');
    expect(nav).toHaveClass('min-w-0');
  });
});
