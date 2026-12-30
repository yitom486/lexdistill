import { Suspense, useDeferredValue, type ReactNode } from 'react';

/** Retire the old selection immediately. Keep the boundary mounted while React
 * loads the next panel in the background, including during rapid navigation. */
export function StudyPanelBoundary({ selection, message, children }: {
  selection: string | undefined; message: string; children: ReactNode;
}) {
  const ready = useDeferredValue(selection) === selection;
  const status = <p className="flex-1" role="status">{message}</p>;
  return <Suspense fallback={status}>{ready ? children : status}</Suspense>;
}
