import { useState } from 'react';
import { BookOpen, ChevronDown, X } from 'lucide-react';
import { ChatSettingsMenu } from '@yitom/chat-ui';
import { Badge } from '../ui/badge.js';
import { Button } from '../ui/button.js';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/collapsible.js';
import { APPROVAL_OPTIONS } from '../agent-chat/chat-shared.js';
import { coachScopeOf, usePreferencesStore } from '../../stores/usePreferencesStore.js';
import type { AiTutorContext } from '../../stores/tutor-context.js';

interface Props {
  trackName: string;
  language: string;
  context: AiTutorContext;
  isGatewayConnected: boolean;
  onClose: () => void;
}

export function TutorDrawerHeader({ trackName, language, context, isGatewayConnected, onClose }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [settings, setSettings] = useState(false);
  const policy = usePreferencesStore(s => coachScopeOf(s, language).approvalPolicy);
  const setScope = usePreferencesStore(s => s.setCoachScope);
  const answer = (value: string) => {
    const option = context.options?.find(o => o.key === value);
    return option ? value + ' · ' + option.text : value;
  };

  return (
    <header className="max-h-[42%] shrink-0 overflow-y-auto border-b border-line bg-paper-soft px-4 py-3">
      <div className="flex items-center gap-2">
        <BookOpen className="size-4 shrink-0 text-accent-ink" />
        <h2 className="mr-auto text-sm font-semibold text-ink">{trackName} · 本题追问</h2>
        {!isGatewayConnected && <Badge variant="outline">未连接</Badge>}
        <ChatSettingsMenu
          open={settings} onOpenChange={setSettings} triggerLabel="题目导师审批设置"
          nonDefault={policy !== 'never'} title="工具审批"
          description="按语种保存，适用于本题追问和自由对话。自动模式可批准命令与文件写入。安全警告仍需确认。"
          settings={[{ id: 'approval', label: '审批方式', value: policy === 'untrusted' ? 'on-request' : policy || 'never', options: APPROVAL_OPTIONS,
            onChange: value => setScope(language, { approvalPolicy: value }) }]}
        />
        <Button size="icon" variant="ghost" onClick={onClose} aria-label="关闭题目导师" title="关闭并保留本题对话">
          <X className="size-4" />
        </Button>
      </div>
      <Collapsible open={expanded} onOpenChange={setExpanded} className="mt-1 text-sm">
        <CollapsibleTrigger className="flex w-full items-center gap-2 rounded-md py-1 text-left focus-visible:ring-2 focus-visible:ring-focus-ring">
          <span className="min-w-0 flex-1">
            <span className="block text-xs text-ink-muted">{context.skillTag} · {expanded ? '收起题目' : '查看题目'}</span>
            <span className={expanded ? 'hidden' : 'line-clamp-2 break-words text-ink'}>{context.questionText}</span>
          </span>
          <ChevronDown className={expanded ? 'size-4 rotate-180' : 'size-4'} />
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-2 whitespace-pre-wrap break-words py-2 leading-relaxed text-ink-soft">
          {context.prompt && <p>{context.prompt}</p>}
          {context.passage && <blockquote className="border-l-2 border-line-accent pl-3">{context.passage}</blockquote>}
          <p className="font-medium">{context.questionText}</p>
          {context.options?.map(option => <p key={option.key}>{option.key}. {option.text}</p>)}
          {context.chunks?.length ? <p>{context.chunks.join(' / ')}</p> : null}
          {context.userAnswer && <p>你的答案　{answer(context.userAnswer)}</p>}
          {context.correctAnswer && <p>参考答案　{answer(context.correctAnswer)}</p>}
          {context.explanation && <p>{context.explanation}</p>}
        </CollapsibleContent>
      </Collapsible>
    </header>
  );
}
