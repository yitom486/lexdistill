# LexDistill 题目盲评说明

请先独立阅读原文和题目。按现有顺序将选项视为 A、B、C、D，只使用实际出现的选项。遇到不熟悉的语言或没把握的题目，保留整个 `judgment` 为 `null`。允许分批完成，请保留所有题目并仅填写 `judgment`。不要在备注中写入任何真实学习者信息。

将已评题目的 `"judgment": null` 换成下面这种结构。示例仅说明格式。

```json
"judgment": {
  "answer": "B",
  "difficulty": "matched",
  "guidanceFit": null,
  "note": "可选，简述依据"
}
```

- `answer` 选择唯一有依据的字母。题干和选项要求的答案类别冲突时填 `mismatch`，多个选项都成立填 `ambiguous`，原文缺少作答依据填 `unsupported`。有多种问题时先判断类别，再看原文，其他问题可放在备注里。
- `difficulty` 综合原文、题干和干扰项，对照本题的 `level`，填 `easier`、`matched`、`harder` 或 `unsure`。题目有问题且无法判断难度时用 `unsure`。
- `coaching` 为空时 `guidanceFit` 必须为 `null`。有建议时，结合给出的作答证据、新题与建议，判断是否针对当前困难、可执行且没有夸大结论，填 `yes`、`no` 或 `unsure`。
- `note` 可省略，限 500 字符。请将完成的 JSON 单独保存。评审者之间请勿交换答案。
