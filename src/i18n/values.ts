/**
 * 数据值 → 当前语言文案 的统一入口。
 *
 * 数据层（Progression、色彩族、节奏型……）本身不背 key，也不改字段，
 * 免得牵动分享码与进度存档；由这里的函数按 id 查键、缺键时原样返回。
 * 因此「用户自建进行的名字」永远不会被翻译，内置进行则随语言切换。
 */
import { t } from '../i18n';
import { PROGRESSION_DESC_KEY, PROGRESSION_NAME_KEY, ROMAN_KEY } from './keys';

/** 进行名：内置按语言取译文，用户自建原样显示 */
export function progressionName(p: { id: string; name: string }): string {
  const key = PROGRESSION_NAME_KEY[p.id];
  return key ? t(key) : p.name;
}

/** 进行说明：同上；纯和弦符号的说明不在键表内，原样返回 */
export function progressionDesc(p: { id: string; description: string }): string {
  const key = PROGRESSION_DESC_KEY[p.id];
  return key ? t(key) : p.description;
}

/** 罗马音注记：带中文说明的走键表，纯符号原样返回 */
export function romanText(roman: string): string {
  const key = ROMAN_KEY[roman];
  return key ? t(key) : roman;
}
