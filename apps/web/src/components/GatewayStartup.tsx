import { useState, type ReactNode } from 'react';
import { LocalReview } from './review/LocalReview.js';
import { useQuery } from '@tanstack/react-query';
import { GatewayNotReady, configureGatewayForRuntime } from '../platform/gateway-runtime.js';
import { detectTauri } from '../platform/capabilities.js';
import { DesktopWindowControls } from './DesktopWindowControls.js';
import { Button } from './ui/button.js';

export function GatewayStartup({ children }: { children: ReactNode }) {
  const desktop = detectTauri();
  const [local, setLocal] = useState(false);
  const startup = useQuery({
    queryKey: ['desktop', 'gateway-startup'],
    queryFn: ({ signal }) => configureGatewayForRuntime(signal),
    enabled: desktop,
    networkMode: 'always',
    staleTime: 'static',
    retry: (count, error) => error instanceof GatewayNotReady && count < 5,
    retryDelay: attempt => Math.min(250 * 2 ** attempt, 3_000),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  if (!desktop || startup.data === true) return children;
  if (startup.data === false) return <LocalReview />;
  if (local) return <LocalReview onReturn={() => setLocal(false)} />;
  return (
    <main className="grid min-h-dvh grid-rows-[auto_1fr] bg-surface text-ink">
      <header data-tauri-drag-region className="flex items-center justify-between border-b border-line pl-5">
        LexDistill
        <DesktopWindowControls showDivider={false} />
      </header>
      <div className="m-auto max-w-md space-y-4 p-6 text-center">
        {startup.isError ? (
          <>
            <h1 className="text-xl font-semibold">无法连接学习服务</h1>
            <p role="alert" className="text-sm text-ink-mute">{startup.error.message}</p>
            <div className="flex justify-center gap-3">
              <Button onClick={() => void startup.refetch()}>重新连接</Button>
              <Button variant="outline" onClick={() => setLocal(true)}>本地复习</Button>
            </div>
          </>
        ) : <p role="status">正在连接本地学习服务…</p>}
      </div>
    </main>
  );
}
