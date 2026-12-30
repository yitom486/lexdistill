import { Moon, Palette, Sun } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { usePreferencesStore } from '../../stores/usePreferencesStore.js';
import { Button } from '../ui/button.js';

const PalettePicker = lazy(() => import('./PalettePicker.js'));

export function AppearanceMenu() {
  const [activated, setActivated] = useState(false);
  const dark = usePreferencesStore(s => s.theme === 'dark');
  const toggleTheme = usePreferencesStore(s => s.toggleTheme);
  const mode = dark ? '切换到浅色' : '切换到深色';
  const trigger = (
    <Button size="icon" variant="ghost" aria-label="外观主题" title="外观主题" aria-haspopup="dialog"
      onClick={() => setActivated(true)}>
      <Palette className="size-5" />
    </Button>
  );
  return (
    <>
      {activated ? (
        <Suspense fallback={trigger}>
          <PalettePicker trigger={trigger} />
        </Suspense>
      ) : trigger}
      <Button size="icon" variant="ghost" aria-label={mode} title={mode} onClick={toggleTheme}>
        {dark ? <Sun className="size-5" /> : <Moon className="size-5" />}
      </Button>
    </>
  );
}
