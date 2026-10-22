const AI_CATEGORIES = new Set(["ai-models", "ai-products"]);
const AI_TOPIC_TAGS = new Set(["Agent", "推理", "多模态", "图像生成", "RAG", "数据/训练", "具身智能", "MCP/工具调用"]);
// Chinese model vendors are matched by name because their stories often carry no English term:
// "智谱发布新模型" has no "AI" in it, and without these names a pure domestic-model day would
// starve the daily. Latin names stay inside the word-boundary group so "kimi" cannot match mid-word.
const AI_TERMS = /\b(?:ai|agi|llm|gpt|chatgpt|openai|anthropic|deepseek|deepmind|gemini|claude|grok|llama|qwen|mistral|copilot|glm|kimi|minimax|moonshot|stepfun|sensetime|baichuan|ernie|hunyuan|doubao|minicpm|kling|vidu|hugging\s?face)\b|人工智能|生成式\s*AI|大模型|大语言模型|基础模型|语言模型|智能体|AI安全|AI治理|AI监管|AI芯片|AI算力|AI基础设施|机器学习|深度学习|神经网络|模型训练|模型推理|模型安全|推理模型|多模态模型|检索增强生成|图像生成|具身智能|深度求索|智谱|月之暗面|阶跃星辰|百川智能|零一万物|面壁智能|昆仑万维|寒武纪|昇腾|通义|文心|混元|豆包|讯飞星火|腾讯元宝|可灵|即梦|商汤|华为盘古/iu;

export interface AiDailyCandidate {
  category: string | null;
  tags: readonly string[];
  title: string;
  summary: string | null;
}

/**
 * Dedicated AI categories pass directly; shared categories need explicit AI-topic evidence.
 * Naming an AI company is not evidence of an AI story: a PHP vulnerability notice is tagged
 * "OpenAI" when a model is credited with finding it, and starring that as the AI daily's lead
 * is wrong. Entities therefore count only through AI_TERMS, which reads the title and the
 * summary — where the subject sits, rather than a mention buried in the body. A topic tag
 * still passes on its own.
 */
export function isAiDailyCandidate(item: AiDailyCandidate): boolean {
  if (AI_CATEGORIES.has(item.category ?? "")) return true;
  if (item.tags.some((tag) => AI_TOPIC_TAGS.has(tag))) return true;
  return AI_TERMS.test(`${item.title}\n${item.summary ?? ""}`);
}
