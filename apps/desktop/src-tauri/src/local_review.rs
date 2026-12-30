//! Keep window handles and blocking task scheduling in the desktop adapter.
use lexdistill_runtime::review::{self, LocalLookup};
use lexdistill_storage::desktop::{
    self,
    cards::{Language, Page, PageRequest},
    dictionary_collection, dictionary_history, dictionary_packages, encounters,
    progress::{self, manual, settings, DailyTask, Snapshot},
    skills,
    wordlists::daily_pick,
    Review, Schedule,
};

crate::store_task::commands! {
    local_dictionary_packages() -> dictionary_packages::Packages
        => review::dictionary_packages, "读取词典包状态的任务异常结束。";
    local_learning_progress(language: Option<Language>) -> Snapshot
        => review::learning_progress, "读取学习进度的任务异常结束。";
    local_dictionary_lookup(language: Language, query: String) -> LocalLookup
        => review::dictionary_lookup, "本机查词任务异常结束。";
    local_daily_pick(request: daily_pick::Request) -> daily_pick::Report
        => review::daily_pick, "本机选词任务异常结束。";
    local_collect_vocabulary(
        request: desktop::vocabulary::collection::Request
    ) -> desktop::vocabulary::collection::Collection
        => review::collect_vocabulary, "加入复习的任务异常结束，请刷新词汇库。";
    local_add_cards(language: Language, cards: Vec<desktop::batch::Content>) -> desktop::batch::Receipt
        => review::add_cards, "批量加卡任务异常结束。";
    local_backfill_encounters(language: Language) -> desktop::backfill::Counts
        => review::backfill_encounters, "查词历史回填任务异常结束。";
    local_change_card_draft(request: desktop::card_drafts::Change) -> desktop::card_drafts::Draft
        => review::change_card_draft, "操作草稿的任务异常结束，请刷新草稿列表。";
    local_propose_card_drafts(
        drafts: Vec<desktop::card_drafts::Proposal>
    ) -> Vec<desktop::card_drafts::Draft>
        => review::propose_card_drafts, "添加草稿的任务异常结束，请刷新草稿列表。";
    local_card_drafts(language: Language) -> desktop::card_drafts::Report
        => review::card_drafts, "读取生词草稿的任务异常结束。";
    local_vocabulary(
        language: Language, scope: desktop::vocabulary::Scope
    ) -> desktop::vocabulary::Report
        => review::vocabulary, "读取本机词汇库的任务异常结束。";
    local_wordlists(language: Language) -> desktop::wordlists::Report
        => review::wordlists, "读取本机单词表的任务异常结束。";
    local_mark_card_studied(language: Language, card_id: String) -> desktop::studied::StudyReceipt
        => review::mark_card_studied, "本机标记讲透任务异常结束。";
    local_collect_dictionary_entry(
        request: dictionary_collection::Request
    ) -> dictionary_collection::Collection
        => review::collect_dictionary_entry, "收藏任务异常结束，请核对生词本。";
    local_update_dictionary_source(edit: dictionary_packages::Edit) -> dictionary_packages::Saved
        => review::update_dictionary_source, "保存词典设置的任务异常结束。";
    local_dictionary_history(language: Language, limit: i64) -> dictionary_history::History
        => review::dictionary_history, "读取最近查词记录的任务异常结束。";
    local_encountered_terms(language: Language, limit: i64) -> encounters::RecentTerms
        => review::encountered_terms, "读取相遇词的任务异常结束。";
    local_learning_analysis(language: Language) -> progress::Report
        => review::learning_analysis, "读取学习分析的任务异常结束。";
    local_skill_radar(language: Language) -> skills::Radar
        => review::skill_radar, "读取技能画像的任务异常结束。";
    local_activity_history(language: Language, days: u32) -> Vec<DailyTask>
        => review::activity_history, "读取学习历史的任务异常结束。";
    local_record_activity(entry: manual::Entry) -> DailyTask
        => review::record_activity, "保存任务异常结束，请核对今日记录。";
    local_save_profile(edit: settings::Edit) -> Snapshot
        => review::save_profile, "保存学习设置的任务异常结束。";
    local_review_page(request: PageRequest) -> Page
        => review::review_page, "读取任务异常结束。";
    local_review_grade(review: Review) -> Schedule
        => review::review_grade, "评分任务异常结束。";
}

#[tauri::command]
pub fn local_pitch_lexicon(query: String) -> Result<desktop::pitch::Matches<'static>, String> {
    review::pitch_lexicon(query)
}
