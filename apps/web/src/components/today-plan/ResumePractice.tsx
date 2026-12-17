import { ArrowRight } from 'lucide-react';
import { usePracticeResume } from '../../hooks/usePracticeResume.js';
import { useUserProfileStore } from '../../stores/useUserProfileStore.js';
import { Button } from '../ui/button.js';

export function ResumePractice() {
  const ready = useUserProfileStore(s => s.profileLoaded);
  const userId = useUserProfileStore(s => s.profile.userId);
  return ready && userId ? <SavedExercises userId={userId} /> : null;
}

function SavedExercises({ userId }: { userId: string }) {
  const exercises = usePracticeResume(userId);
  if (!exercises.length) return null;
  return (
    <section aria-label="继续上次练习" className="flex flex-wrap items-center gap-3">
      <h2 className="text-sm font-semibold text-ink-mute">继续上次练习</h2>
      {exercises.map(({ title, detail, icon: Icon, open }) => (
        <Button key={title + detail} type="button" variant="outline" onClick={open}
          className="h-auto min-w-0 max-w-full gap-3 px-3 py-2 text-left">
          <Icon aria-hidden className="size-4 shrink-0 text-action" />
          <span className="min-w-0">
            <span className="block truncate text-sm text-ink">{title}</span>
            <span className="block whitespace-normal text-xs font-normal text-ink-mute">{detail}</span>
          </span>
          <ArrowRight aria-hidden className="size-4 shrink-0 text-ink-ghost" />
        </Button>
      ))}
    </section>
  );
}
