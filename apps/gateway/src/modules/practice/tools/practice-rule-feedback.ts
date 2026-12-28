// Shared by the Gateway rule grader and the desktop catalog.
export const practiceRuleFeedback = {
  exact: {
    grammarFeedback: '完全契合标准范例，句式结构与用词规范严谨。',
    nativeNuanceAdvice: '表达地道自然，用词与语境调性高度吻合。',
  },
  general: {
    grammarFeedback: '整体语义通顺，但助词或动词接续与母语思维有所偏差。',
    nativeNuanceAdvice: '建议遵循日语“名词 + 格助词 + 谓语”的标准语序节奏。',
  },
  de: {
    negativeTransferTag: 'ZH_TRANSFER_LOCATION_DE_INSTEAD_OF_NI',
    grammarFeedback: '检测到母语负迁移：中文“在”常被习惯性映射为「で」，但在静态存在句中必须用「に」。',
    nativeNuanceAdvice: '请牢记：“静态落脚用 に，动态发力才用 で”。',
  },
  ni: {
    negativeTransferTag: 'PARTICLE_NI_INSTEAD_OF_DE',
    grammarFeedback: '助词选择偏差：动作行为发生地需要格助词「で」，「に」用于归着点。',
  },
} as const;
