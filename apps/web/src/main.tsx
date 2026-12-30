import React from 'react';
import ReactDOM from 'react-dom/client';
import {
  QueryClient,
  QueryClientProvider,
  MutationCache,
  QueryCache,
} from '@tanstack/react-query';
import { toast, Toaster } from 'sonner';
import { useAutomaticUpdates } from './hooks/useAppUpdates.js';
import { LocalReview } from './components/review/LocalReview.js';
import { ErrorBoundary } from './components/common/ErrorBoundary.js';
import { ensureTtsEngines } from './tts/tts-engines.js';
// 每个字体按 Unicode 范围加载本地可变字重，完整许可随 public/licenses/fonts 交付。
import '@fontsource-variable/geist/wght.css';
import '@fontsource-variable/geist-mono/wght.css';
import '@fontsource-variable/newsreader/wght.css';
import '@fontsource-variable/noto-sans-jp/wght.css';
import '@fontsource-variable/noto-sans-kr/wght.css';
import './index.css';

// 注册包驱动的统一 TTS 播放入口。
ensureTtsEngines();

/** 后端 BusinessError 透出的 retryable 标记（error 为未知形状时一律视为可重试）。 */
function isRetryableFalse(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'retryable' in error &&
    (error as { retryable?: unknown }).retryable === false
  );
}

/** 优先取 BusinessError.userMessage，其次 Error.message，最后安抚性兜底。 */
function toUserMessage(error: unknown, fallback: string): string {
  return getUserMessage(error) ?? (error instanceof Error ? error.message : fallback);
}

/** 仅当 error 携带字符串 userMessage 时返回，否则 undefined（Query 全局拦截用）。 */
function getUserMessage(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'userMessage' in error) {
    const userMessage = (error as { userMessage?: unknown }).userMessage;
    if (typeof userMessage === 'string' && userMessage) return userMessage;
  }
  return undefined;
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5, // 5 分钟内视为新鲜数据
      gcTime: 1000 * 60 * 30, // 30 分钟缓存回收期
      refetchOnWindowFocus: false,
      retry: (failureCount, error: unknown) => {
        // 如果后端明确告知 retryable 为 false，则不再进行重试
        if (isRetryableFalse(error)) return false;
        return failureCount < 2;
      },
    },
  },
  // 全局 Query 错误统一拦截
  queryCache: new QueryCache({
    onError: (error: unknown) => {
      const userMessage = getUserMessage(error);
      if (userMessage) {
        toast.error(userMessage);
      }
    },
  }),
  // 全局 Mutation 变更失败统一拦截与友好安抚
  mutationCache: new MutationCache({
    onError: (error: unknown, _variables, _context, mutation) => {
      if (mutation.meta?.['reportsErrorInline'] === true) return;
      toast.error(toUserMessage(error, '学习数据保存失败，请检查网络后重试。'));
    },
  }),
});

function DesktopApp() {
  useAutomaticUpdates();
  return (
    <>
      <Toaster position="top-center" richColors />
      <LocalReview />
    </>
  );
}

const rootElement = document.getElementById('root');
if (rootElement) {
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <ErrorBoundary variant="fullscreen" title="应用遇到了意外错误" message="请重试或重新启动 LexDistill。">
        <QueryClientProvider client={queryClient}>
          <DesktopApp />
        </QueryClientProvider>
      </ErrorBoundary>
    </React.StrictMode>
  );
}
