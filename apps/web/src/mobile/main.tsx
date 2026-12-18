import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Review } from './Review.js';
import '../../mobile/theme.css';

const root = document.getElementById('root');
if (!root) throw new Error('缺少移动端根节点');
const client = new QueryClient();
createRoot(root).render(
  <QueryClientProvider client={client}>
    <main className="mx-auto flex min-h-screen supports-[height:100dvh]:min-h-dvh max-w-lg flex-col px-5 pt-[calc(env(safe-area-inset-top)+1rem)] pb-[calc(env(safe-area-inset-bottom)+1.5rem)]">
      <Review />
    </main>
  </QueryClientProvider>
);
