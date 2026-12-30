use lexdistill_runtime::practice;
use lexdistill_storage::desktop::{
    cards::Language,
    practice::{Collections, Conversion, Items},
};

crate::store_task::commands! {
    local_practice_collections(language: Language) -> Collections
        => practice::practice_collections, "练习集合读取任务异常结束。";
    local_practice_items(language: Language, collection_id: String) -> Items
        => practice::practice_items, "练习条目读取任务异常结束。";
    local_practice_to_cards(
        language: Language, collection_id: String, item_ids: Vec<String>
    ) -> Conversion
        => practice::practice_to_cards, "练习转卡任务异常结束。";
}
