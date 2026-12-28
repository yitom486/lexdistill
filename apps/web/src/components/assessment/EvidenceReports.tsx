import type { AssessmentScope } from '../../queries/assessment.js';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs.js';
import { useAssessmentNavigation } from './useAssessmentNavigation.js';
import { PracticeStages } from './PracticeStages.js';
import { ReadingReport } from './ReadingReport.js';
import { PracticeRecords, sourceLabel } from './PracticeRecords.js';

export function EvidenceReports({ scope }: { scope: AssessmentScope }) {
  const nav = useAssessmentNavigation(scope);
  const en = scope.language === 'en';
  return <section aria-label="作答与复测" className="surface-card space-y-4 rounded-2xl p-5 text-ink sm:p-6">
    <Tabs defaultValue={en ? 'reading' : 'records'}>
      <TabsList aria-label="学情依据">
        {en && <TabsTrigger value="reading">英语阅读小测</TabsTrigger>}
        <TabsTrigger value="stages">分项进度</TabsTrigger>
        <TabsTrigger value="records">全部作答依据</TabsTrigger>
      </TabsList>
      {en && <TabsContent value="reading" className="mt-4"><ReadingReport scope={scope} /></TabsContent>}
      <TabsContent value="stages" className="mt-4"><PracticeStages key={JSON.stringify([scope.userId, scope.language])} scope={scope} label={sourceLabel} /></TabsContent>
      <TabsContent value="records" className="mt-4"><PracticeRecords key={JSON.stringify([scope.userId, scope.language])} scope={scope} onOpen={nav.go} /></TabsContent>
    </Tabs>
  </section>;
}
