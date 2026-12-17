import { PracticeSetSize, type PracticeTransfer } from '@lexdistill/protocol';
import { Button } from '../ui/button.js';
import { formatCheckTime } from './reading-time.js';

type Props = {
  result: PracticeTransfer;
  go: (id: string, ordinal: number) => void;
};

export function TransferEvidence({ result, go }: Props) {
  const { anchor, eligibleAt, recent, example, state } = result;
  const hint = {
    collect: `还需 ${PracticeSetSize - recent.total} 篇符合条件的材料才能判断。`,
    practice: '原题重做答对了。换材料后还需巩固，先核对下面的错题。',
    met: '这组新材料已达标。继续用不同材料检验是否稳定。',
  };
  return <section aria-label="换材料验证" className="space-y-2 rounded-lg border border-line p-3 text-sm">
    <h5 className="font-semibold">换材料验证</h5>
    <p>{recent.total > 0 && `重做后首次开卷的材料答对 ${recent.correct}/${recent.total}。`}{hint[state]}</p>
    <p className="text-xs leading-5 text-ink-muted">
      原题跨日重做答对后，统计从 {formatCheckTime(eligibleAt)} 起开卷的同类独立首答。
      交卷前已存入原文库的同文不计入。只看最近一组。
    </p>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" onClick={() => go(anchor.paperId, anchor.ordinal)}>查看重做依据</Button>
      {example && <Button size="sm" variant="outline" onClick={() => go(example.paperId, example.ordinal)}>
        {recent.correct < recent.total ? '查看换材料错题' : '查看新材料原题'}
      </Button>}
    </div>
  </section>;
}
