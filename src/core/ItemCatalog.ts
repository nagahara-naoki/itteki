import { RED_ZONE_TENSION } from './constants.ts';
import type { Prng } from './Prng.ts';

export const ITEM_IDS = [
  'coin_1',
  'coin_500',
  'sugar_cube',
  'crushed_ice',
  'dry_sponge',
  'detergent_drop',
] as const;

export type ItemId = (typeof ITEM_IDS)[number];

export interface ItemSpec {
  readonly id: ItemId;
  readonly nameJa: string;
  readonly nameEn: string;
  readonly tagJa: string;
  readonly descriptionJa: string;
  readonly isCoin: boolean;
  /** Outer horizontal radius (mm) used for glass wall clamp and surface collision */
  readonly radiusMm: number;
  /** Expanded radius (mm) for items that swell (dry_sponge) */
  readonly expandedRadiusMm: number;
  /** Thickness or height (mm) */
  readonly thicknessMm: number;
  /** Immediate displaced volume upon entering water (ml) */
  readonly initialVolumeMl: number;
  /** Displaced volume when surface-floating (ml, coin_1 special case) */
  readonly floatingVolumeMl: number;
  /** Net final volume contribution after full time evolution (ml) */
  readonly finalVolumeMl: number;
  /** Intrinsic splash shock wave coefficient k_item */
  readonly rippleCoeff: number;
  /** Specific gravity relative to water (1.00) */
  readonly specificGravity: number;
  /** Base point value before multipliers */
  readonly baseScore: number;
  /** Base weighted lottery probability weight */
  readonly draftWeight: number;
  /** Characteristic Gaussian impulse radius (mm) */
  readonly impulseSigmaMm: number;
  /** UI accent hex */
  readonly accentHex: string;
}

export const ITEM_CATALOG: Readonly<Record<ItemId, ItemSpec>> = {
  coin_1: {
    id: 'coin_1',
    nameJa: 'アルミ1円玉',
    nameEn: '1-YEN ALUMINUM',
    tagJa: '条件浮遊 / 精密',
    descriptionJa: '低高度・水平(12°以下)で水面に浮遊(+0.37ml)。縦入れ静音ドロップも可能。',
    isCoin: true,
    radiusMm: 10.0,
    expandedRadiusMm: 10.0,
    thicknessMm: 1.5,
    initialVolumeMl: 0.47,
    floatingVolumeMl: 0.37,
    finalVolumeMl: 0.47,
    rippleCoeff: 0.42,
    specificGravity: 2.7,
    baseScore: 100,
    draftWeight: 30,
    impulseSigmaMm: 7.5,
    accentHex: '#cbd5e1',
  },
  coin_500: {
    id: 'coin_500',
    nameJa: '真鍮500円玉',
    nameEn: '500-YEN BRASS',
    tagJa: '主力高得点 / 縦入れ',
    descriptionJa: '水平落下は大波必至。90°垂直エッジ縦入れで衝撃を82%カットし高得点を狙え。',
    isCoin: true,
    radiusMm: 13.25,
    expandedRadiusMm: 13.25,
    thicknessMm: 1.8,
    initialVolumeMl: 0.99,
    floatingVolumeMl: 0.99,
    finalVolumeMl: 0.99,
    rippleCoeff: 1.15,
    specificGravity: 7.1,
    baseScore: 500,
    draftWeight: 25,
    impulseSigmaMm: 9.5,
    accentHex: '#eab308',
  },
  sugar_cube: {
    id: 'sugar_cube',
    nameJa: '角砂糖キューブ',
    nameEn: 'SUGAR CUBE',
    tagJa: '8秒溶解 / 鎮波',
    descriptionJa: '着水時は+2.15mlと重いが、8秒で溶けて+0.68mlへ減少し波の減衰力も強化。',
    isCoin: false,
    radiusMm: 7.5,
    expandedRadiusMm: 7.5,
    thicknessMm: 13.0,
    initialVolumeMl: 2.15,
    floatingVolumeMl: 2.15,
    finalVolumeMl: 0.68,
    rippleCoeff: 0.85,
    specificGravity: 1.58,
    baseScore: 250,
    draftWeight: 15,
    impulseSigmaMm: 8.5,
    accentHex: '#f8fafc',
  },
  crushed_ice: {
    id: 'crushed_ice',
    nameJa: 'クラッシュアイス',
    nameEn: 'CRUSHED ICE',
    tagJa: '水面浮遊 / 縁接触注意',
    descriptionJa: '水面に浮き波で漂流する。グラスの縁2mm以内に寄ると接触角ペナルティ発生。',
    isCoin: false,
    radiusMm: 8.25,
    expandedRadiusMm: 8.25,
    thicknessMm: 16.5,
    initialVolumeMl: 1.8,
    floatingVolumeMl: 1.8,
    finalVolumeMl: 1.8,
    rippleCoeff: 0.78,
    specificGravity: 0.92,
    baseScore: 300,
    draftWeight: 15,
    impulseSigmaMm: 8.4,
    accentHex: '#67e8f9',
  },
  dry_sponge: {
    id: 'dry_sponge',
    nameJa: '圧縮スポンジ玉',
    nameEn: 'DRY SPONGE',
    tagJa: '吸水救済 / 直撃厳禁',
    descriptionJa: '4秒かけて1.22mlを吸水し水位を下げる救済玉。上から直撃させると水を吐き出す！',
    isCoin: false,
    radiusMm: 4.0,
    expandedRadiusMm: 7.5,
    thicknessMm: 8.0,
    initialVolumeMl: 0.27,
    floatingVolumeMl: 0.27,
    finalVolumeMl: -0.95,
    rippleCoeff: 0.25,
    specificGravity: 0.65,
    baseScore: 150,
    draftWeight: 8,
    impulseSigmaMm: 6.2,
    accentHex: '#fb923c',
  },
  detergent_drop: {
    id: 'detergent_drop',
    nameJa: '洗剤の一滴',
    nameEn: 'SURFACTANT DROP',
    tagJa: '悪魔の契約 / 倍率×2',
    descriptionJa: '波は立たないが表面張力を-0.25削り限界水位が急低下。同ラウンド全スコア永続×2.0！',
    isCoin: false,
    radiusMm: 2.3,
    expandedRadiusMm: 2.3,
    thicknessMm: 4.6,
    initialVolumeMl: 0.05,
    floatingVolumeMl: 0.05,
    finalVolumeMl: 0.05,
    rippleCoeff: 0.08,
    specificGravity: 1.02,
    baseScore: 50,
    draftWeight: 7,
    impulseSigmaMm: 4.5,
    accentHex: '#f43f5e',
  },
};

function pickWeightedFromPool(prng: Prng, pool: readonly ItemId[]): ItemId {
  let totalWeight = 0;
  for (const id of pool) {
    totalWeight += ITEM_CATALOG[id].draftWeight;
  }
  let roll = prng.next() * totalWeight;
  for (const id of pool) {
    roll -= ITEM_CATALOG[id].draftWeight;
    if (roll <= 0) {
      return id;
    }
  }
  return pool[pool.length - 1]!;
}

/**
 * Section 5.2: 3-card Draft Lottery Algorithm.
 * - Never duplicates an item within the 3 cards.
 * - At T >= 85.0% (Red Zone):
 *   - Guarantees 1 High-Risk High-Score card ('coin_500' or 'detergent_drop')
 *   - 50% chance to guarantee 1 Tactical card ('coin_1', 'sugar_cube', or 'dry_sponge')
 */
export function drawDraftHand(prng: Prng, currentTensionPercent: number): [ItemId, ItemId, ItemId] {
  const chosen: ItemId[] = [];

  if (currentTensionPercent >= RED_ZONE_TENSION) {
    const highRiskPool: ItemId[] = ['coin_500', 'detergent_drop'];
    chosen.push(pickWeightedFromPool(prng, highRiskPool));

    if (prng.next() < 0.5) {
      const tacticalPool: ItemId[] = ['coin_1', 'sugar_cube', 'dry_sponge'];
      chosen.push(pickWeightedFromPool(prng, tacticalPool));
    }
  }

  while (chosen.length < 3) {
    const remaining = ITEM_IDS.filter((id) => !chosen.includes(id));
    chosen.push(pickWeightedFromPool(prng, remaining));
  }

  prng.shuffleInPlace(chosen);
  return [chosen[0]!, chosen[1]!, chosen[2]!];
}
