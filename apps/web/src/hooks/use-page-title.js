import { useEffect } from 'react';

/** Set the document title for a page. */
export function usePageTitle(title) {
  useEffect(() => {
    const previous = document.title;
    document.title = title ? `${title} · AutoMail` : 'AutoMail — AI Email Workspace';
    return () => {
      document.title = previous;
    };
  }, [title]);
}
