import { zRecipeDto } from '@aaif/goose-acp-client';
import { z } from 'zod';

type JsonSchema = Record<string, unknown>;

// 工作流结构说明的中文映射：schema 本身由 @aaif/goose-acp-client 生成
// （描述来自上游，改生成物会在再生成时丢失），所以在 UI 层后处理翻译。
const FIELD_DESCRIPTIONS_ZH: Record<string, string> = {
  instructions: '指令（必填）：告诉 agent 这次任务要做什么的完整说明',
  title: '标题：工作流的显示名称',
  description: '描述：这个工作流用途的说明',
  prompt: '提示词（可选）：启动会话时作为首条消息发送的文本',
  parameters: '参数：占位符定义，运行时以表单形式填写',
  activities: '活动：工作流包含的操作步骤声明',
  extensions: '扩展：本工作流允许使用的扩展（工具来源）',
  settings: '设置：随工作流传递的配置项',
  context: '上下文：随工作流附带的文件或资料',
  subrecipes: '子工作流：可在本工作流中嵌套调用',
  author: '作者',
  model: '模型：指定使用的模型（可选）',
};

function translateDescriptions(node: unknown, keyHint = ''): void {
  if (Array.isArray(node)) {
    node.forEach((item) => translateDescriptions(item, keyHint));
    return;
  }
  if (!node || typeof node !== 'object') {
    return;
  }
  const obj = node as Record<string, unknown>;
  // 命中已知字段的描述则替换为中文
  const field = (obj['title'] as string) === keyHint ? keyHint : keyHint;
  if (typeof obj['description'] === 'string' && FIELD_DESCRIPTIONS_ZH[field]) {
    obj['description'] = FIELD_DESCRIPTIONS_ZH[field];
  }
  // properties 里每个子键以键名作为线索下传
  const props = obj['properties'];
  if (props && typeof props === 'object' && !Array.isArray(props)) {
    for (const [key, value] of Object.entries(props as Record<string, unknown>)) {
      const sub = value as Record<string, unknown>;
      if (sub && typeof sub === 'object' && typeof sub['description'] === 'string') {
        if (FIELD_DESCRIPTIONS_ZH[key]) {
          sub['description'] = FIELD_DESCRIPTIONS_ZH[key];
        }
      }
      translateDescriptions(value, key);
    }
  }
  const items = obj['items'];
  if (items) {
    translateDescriptions(items, keyHint);
  }
  const defs = obj['definitions'] ?? obj['$defs'];
  if (defs && typeof defs === 'object') {
    for (const value of Object.values(defs as Record<string, unknown>)) {
      translateDescriptions(value, keyHint);
    }
  }
}

let recipeJsonSchema: JsonSchema | null = null;

export function getRecipeJsonSchema(): JsonSchema {
  if (!recipeJsonSchema) {
    recipeJsonSchema = {
      ...(z.toJSONSchema(zRecipeDto, { target: 'draft-07', reused: 'inline' }) as JsonSchema),
      title: '工作流',
      description:
        '工作流（Recipe）是一份可复用的 agent 配置：包含指令、可选提示词、参数、允许使用的扩展、设置项和子工作流。按下方结构编写 YAML/JSON 即可导入。',
    };
    translateDescriptions(recipeJsonSchema);
  }

  return recipeJsonSchema;
}
