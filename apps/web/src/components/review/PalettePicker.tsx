import type { ComponentProps } from 'react';
import { Check } from 'lucide-react';
import { studyPalettes, type StudyPalette, usePreferencesStore } from '../../stores/usePreferencesStore.js';
import { Button } from '../ui/button.js';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover.js';

const colors = {
  forest: ['松林青', 'bg-[var(--swatch-forest)]'],
  ocean: ['海湾蓝', 'bg-[var(--swatch-ocean)]'],
  iris: ['紫藤', 'bg-[var(--swatch-iris)]'],
  clay: ['陶土', 'bg-[var(--swatch-clay)]'],
} satisfies Record<StudyPalette, [string, string]>;

export default function PalettePicker({ trigger }: { trigger: NonNullable<ComponentProps<typeof PopoverTrigger>['render']> }) {
  const palette = usePreferencesStore(s => s.palette);
  const setPalette = usePreferencesStore(s => s.setPalette);
  return (
    <Popover defaultOpen>
      <PopoverTrigger render={trigger} />
      <PopoverContent align="end" aria-label="外观主题">
        <h2 className="mb-3 text-sm font-semibold">配色方案</h2>
        <div className="grid grid-cols-2 gap-2">
          {studyPalettes.map(id => {
            const [name, swatch] = colors[id];
            return (
              <Button key={id} variant="outline" aria-pressed={palette === id} onClick={() => setPalette(id)}
                className="h-11 justify-start px-3 aria-pressed:border-action aria-pressed:bg-selection aria-pressed:text-selection-ink">
                <span className={`size-4 rounded-full ${swatch}`} />
                {name}
                {palette === id && <Check className="ml-auto size-4" />}
              </Button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
