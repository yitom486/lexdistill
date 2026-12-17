import type { DailyTaskProgress } from '@lexdistill/protocol';

export const HISTORY_DAYS = 28;
export type HistoryDay = {
  id: string;
  number: number;
  weekday: number;
  today: boolean;
  record: DailyTaskProgress | undefined;
  activities: string[];
};

export function activityCalendar(rows: DailyTaskProgress[], now = new Date()) {
  const records = new Map(rows.map(row => [row.activityDate, row]));
  const days = Array.from({ length: HISTORY_DAYS }, (_, index): HistoryDay => {
    const date = new Date(now.getTime() - (HISTORY_DAYS - 1 - index) * 86_400_000);
    const id = date.toISOString().slice(0, 10);
    const record = records.get(id);
    const activities: string[] = [];
    if (record) {
      if (record.quizzesCount) activities.push(`答题 ${record.quizzesCount} 道`);
      if (record.cardsReviewedCount) activities.push(`复习闪卡 ${record.cardsReviewedCount} 张`);
      if (record.readingCount) activities.push(`阅读 ${record.readingCount} 篇`);
      if (record.listeningMinutes) activities.push(`听力 ${record.listeningMinutes} 分钟`);
      if (record.mistakesResolvedCount) activities.push(`攻克错题 ${record.mistakesResolvedCount} 项`);
    }
    return { id, number: date.getUTCDate(), weekday: (date.getUTCDay() + 6) % 7,
      today: index === HISTORY_DAYS - 1, record, activities };
  });
  const activeDays = days.filter(day => day.activities.length > 0).length;
  const goals = days.filter(day => day.record?.isGoalCompleted).length;
  return { days, activeDays, goals };
}
