'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';

const DEBOUNCE_MS = 1000;

/** Escucha el SSE del panel y refresca la página (con debounce) ante cualquier evento. */
export function LiveRefresh() {
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const source = new EventSource('/api/admin/events');
    const refresh = () => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => router.refresh(), DEBOUNCE_MS);
    };
    for (const type of ['report.created', 'report.updated', 'publication.updated']) {
      source.addEventListener(type, refresh);
    }
    return () => {
      clearTimeout(timer.current);
      source.close();
    };
  }, [router]);

  return null;
}
