import { z } from 'zod';
import { effectSchema, effectTypes } from '../core/effects';
import type { ContentKind } from './registry';
import { EffectSpec, EnemyDef, LevelDef, OperatorDef } from './schema';

/** JSON Schemas with effects expanded into a (recursive) union of every registered effect. */
export function buildSchemas(): Record<ContentKind, unknown> {
  const toRef = (ctx: { zodSchema: unknown; jsonSchema: Record<string, unknown> }) => {
    if (ctx.zodSchema !== EffectSpec) return;
    for (const k of Object.keys(ctx.jsonSchema)) delete ctx.jsonSchema[k];
    ctx.jsonSchema.$ref = '#/$defs/effect';
  };
  const effect = {
    description: '效果：{ "type": 效果类型, ...参数 }',
    oneOf: effectTypes().map((t) => {
      const js = z.toJSONSchema(effectSchema(t)!, { io: 'input', unrepresentable: 'any', override: toRef }) as Record<string, unknown>;
      delete js.$schema;
      return js;
    }),
  };
  const build = (schema: z.ZodType, title: string) => {
    const js = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any', override: toRef }) as Record<string, unknown>;
    return { ...js, title, $defs: { ...((js.$defs as object) ?? {}), effect } };
  };
  return {
    operator: build(OperatorDef, '干员 Operator'),
    enemy: build(EnemyDef, '敌人 Enemy'),
    level: build(LevelDef, '关卡 Level'),
  };
}

