use super::Language;
use super::Prompt;

// A fixed offline conversation, explicitly labelled in the UI. Each line
// asks for a communicative intent and allows other natural answers.
pub(super) fn cafe(lang: Language) -> [Prompt; 3] {
    let rows = match lang {
        Language::En => [
            (
                "你刚到咖啡店。店员问 “What can I get you?” 请点一杯热茶。",
                "用礼貌的请求开头。",
                "试试用 Could I… 开头。",
                "Could I have a hot tea, please?",
                "Could I have… 和 I’d like… 都可以点单。",
            ),
            (
                "店员问 “For here or to go?” 你想带走，怎么说？",
                "回答你想在哪里喝。",
                "带走可以用 go 来表达。",
                "To go, please.",
                "To go 表示外带。堂食可以说 For here。",
            ),
            (
                "你还想知道能不能刷卡，怎么问？",
                "询问店里是否接受某种付款方式。",
                "可以用 Can I pay… 开头。",
                "Can I pay by card?",
                "by card 表示刷卡，也可以问 Do you take cards?",
            ),
        ],
        Language::Ja => [
            (
                "你刚到咖啡店。店员问「ご注文は？」请点一杯热红茶。",
                "先说饮品和数量，再礼貌地提出请求。",
                "可以用「一つ」表示一份。",
                "温かい紅茶を一つお願いします。",
                "「名词＋を＋お願いします」可用于点单。",
            ),
            (
                "店员问「店内でお召し上がりですか？」你想带走，怎么说？",
                "告诉店员你想外带。",
                "想一想「持ち帰り」的用法。",
                "持ち帰りでお願いします。",
                "「で」在这里表示所选的方式。",
            ),
            (
                "你还想知道能不能刷卡，怎么问？",
                "询问是否能使用某种付款方式。",
                "用「使えますか」询问能否使用。",
                "カードは使えますか。",
                "「使えます」是「使う」的可能形式的礼貌说法。",
            ),
        ],
        Language::Ko => [
            (
                "你刚到咖啡店。店员问「무엇을 드릴까요?」请点一杯热红茶。",
                "先说饮品，再说数量。",
                "一杯可以说「한 잔」。",
                "따뜻한 홍차 한 잔 주세요.",
                "「주세요」接在所需物品后，表示礼貌请求。",
            ),
            (
                "店员问「드시고 가세요?」你想带走，怎么说？",
                "告诉店员你需要打包。",
                "打包可以用「포장」。",
                "포장해 주세요.",
                "「해 주세요」可以礼貌地请对方做某事。",
            ),
            (
                "你还想知道能不能刷卡，怎么问？",
                "询问能否用卡付款。",
                "表示使用某种方式可以用「로」。",
                "카드로 결제할 수 있나요?",
                "「할 수 있나요?」用于询问能否做某事。",
            ),
        ],
    };
    rows.map(|(q, one, two, answer, why)| Prompt {
        question: q.into(),
        hints: [one.into(), two.into()],
        reference: answer.into(),
        explanation: why.into(),
    })
}
