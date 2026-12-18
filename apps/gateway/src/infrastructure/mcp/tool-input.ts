import type { StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { z } from 'zod';

// Keep the application's Zod 3 validators as the single source of truth. MCP v2
// accepts Standard Schema with JSON Schema, but raw shapes must use Zod 4.
export function toolInput(schema: z.ZodType): StandardSchemaWithJSON<unknown, Record<string, unknown>> {
  const object = toolObject(schema);
  const json = zodToJsonSchema(object, { $refStrategy: 'none', target: 'jsonSchema7' });
  return {
    '~standard': {
      version: 1,
      vendor: 'lexdistill',
      jsonSchema: { input: () => json, output: () => json },
      validate(value) {
        const parsed = object.safeParse(value);
        return parsed.success ? { value: parsed.data } : { issues: parsed.error.issues };
      },
    },
  };
}

export function toolObject(schema: z.ZodType) {
  const object = schema instanceof z.ZodEffects ? schema.innerType() : schema;
  if (!(object instanceof z.ZodObject)) throw new Error('MCP 工具参数必须是对象');
  return object;
}
