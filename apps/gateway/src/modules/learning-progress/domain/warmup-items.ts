import type { TargetLanguageCode } from '@lexdistill/protocol';

type Prompt = [prompt: string, right: string, wrong: string, feedback: string];
type Bank = Record<TargetLanguageCode, Record<'conversation' | 'reading', Prompt[]>>;

// Original offline practice. These are language exercises, never official exam questions.
export const warmupItems: Bank = {
  en: {
    conversation: [
      ['A colleague says “Sorry, could you say that again?” How do you respond?', 'Of course. We start at ten.', 'No, I haven’t seen it.', 'say that again 是请你重复刚才的信息。'],
      ['You want a window seat. What do you ask?', 'Could I sit by the window?', 'When does the train arrive?', 'by the window 表示靠窗，Could I… 用于礼貌请求。'],
      ['A friend offers you tea. Politely decline.', 'No thanks, I’m fine.', 'Yes please, with milk.', 'No thanks 可以礼貌拒绝，Yes please 表示接受。'],
      ['You hear “How was your weekend?” Choose a natural reply.', 'Great, I went hiking.', 'It starts at nine.', 'was 提示对方在询问过去的经历。'],
    ],
    reading: [
      ['The library closes at six except on Fridays, when it stays open until eight. Can you enter at seven on Friday evening?', 'Yes', 'No', 'except 引出例外，周五开放到八点。'],
      ['The lecture was put off until May. Did it take place in April?', 'No', 'Yes', 'put off until May 表示推迟到五月。'],
      ['Entry is free, but reservations are required. What must visitors do?', 'Book ahead', 'Buy a ticket', 'free 指免费，required 指必须预约。'],
      ['Only a minority of participants chose paper forms. Did most choose paper?', 'No', 'Yes', 'minority 是少数，不能推断为多数。'],
    ],
  },
  ja: {
    conversation: [
      ['同事先下班，说「お先に失礼します」。你如何回应？', 'お疲れさまでした。', 'いただきます。', 'お疲れさまでした 用于慰劳同事，いただきます 通常在开饭前说。'],
      ['在车站想问洗手间在哪里，怎么说？', 'トイレはどこですか。', 'いくらですか。', 'どこ 询问地点，いくら 询问价格。'],
      ['没听清对方的话，如何请他再说一遍？', 'もう一度お願いします。', 'ごちそうさまでした。', 'もう一度 是再一次，お願いします 表示请求。'],
      ['回到家，家人说「おかえり」。你怎么回应？', 'ただいま。', 'いってきます。', 'ただいま 用于回家，いってきます 用于出门。'],
    ],
    reading: [
      ['雨のため、試合は来週に延期されました。比赛何时举行？', '下周', '今天', 'ため 表示原因，来週に延期 指推迟到下周。'],
      ['予約がないと入れません。入场前需要什么？', '预约', '无需预约', 'ないと 后接否定，表示没有预约就不能入场。'],
      ['水曜日に限り、入場料が半額です。哪天门票半价？', '仅周三', '每天', 'に限り 把优惠范围限定在星期三。'],
      ['出発する前に、切符を買いました。先做了什么？', '买票', '出发', '動詞原形＋前に 表示在某动作之前。'],
    ],
  },
  ko: {
    conversation: [
      ['初次见面时怎么问好？', '안녕하세요.', '잘 자요.', '안녕하세요 是问候，잘 자요 用于道晚安。'],
      ['别人帮忙后怎么道谢？', '감사합니다.', '실례합니다.', '감사합니다 表示感谢。'],
      ['想请对方说慢一点，怎么说？', '천천히 말해 주세요.', '빨리 와 주세요.', '천천히 表示慢慢地，말하다 表示说话。'],
      ['在餐厅要水，怎么说？', '물 주세요.', '얼마예요?', '물 是水，주세요 表示请给我。'],
    ],
    reading: [
      ['오늘은 쉽니다. 今天营业吗？', '休息', '营业', '쉽니다 意为休息。'],
      ['내일 만나요. 什么时候见面？', '明天', '昨天', '내일 表示明天。'],
      ['두 시에 시작합니다. 几点开始？', '两点', '四点', '두 시 是两点。'],
      ['여기에서 사진을 찍지 마세요. 这里可以拍照吗？', '不可以', '可以', '지 마세요 用于请对方不要做某事。'],
    ],
  },
};
