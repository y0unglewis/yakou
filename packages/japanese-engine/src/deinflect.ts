/**
 * Rule-based Japanese morphological deinflector.
 *
 * Uses POS compatibility bitmasks so multi-step chains (e.g. 食べさせられなかった -> 食べる,
 * 美しくなかった -> 美しい, 諦めてしまいました -> 諦める) only fire grammatically valid
 * suffix transitions.
 */

export const RULE_V1 = 1 << 0; // Ichidan verb
export const RULE_V5 = 1 << 1; // Godan verb
export const RULE_VS = 1 << 2; // Suru verb
export const RULE_VK = 1 << 3; // Kuru verb
export const RULE_ADJ_I = 1 << 4; // i-adjective
export const RULE_ADJ_NA = 1 << 5; // na-adjective
export const RULE_ALL_VERB = RULE_V1 | RULE_V5 | RULE_VS | RULE_VK;
export const RULE_ANY = RULE_ALL_VERB | RULE_ADJ_I | RULE_ADJ_NA;

interface DeinflectRule {
  kanaIn: string;
  kanaOut: string;
  rulesIn: number; // Required bitmask of the *resulting* form
  rulesOut: number; // Bitmask produced by this suffix (consumed when chaining)
  reason: string;
}

const RULES: DeinflectRule[] = [
  // --- Polite / auxiliary compound endings (matched longest first) ---
  { kanaIn: 'ませんでした', kanaOut: 'ます', rulesIn: 0x100, rulesOut: RULE_ALL_VERB, reason: 'polite past negative' },
  { kanaIn: 'ませんでした', kanaOut: 'る', rulesIn: RULE_V1, rulesOut: RULE_ANY, reason: 'polite past negative' },
  { kanaIn: 'ませんでした', kanaOut: 'する', rulesIn: RULE_VS, rulesOut: RULE_ANY, reason: 'polite past negative' },
  { kanaIn: 'ませんでした', kanaOut: 'い', rulesIn: RULE_V5, rulesOut: 0, reason: 'placeholder' },
  // Polite endings transforming back to dictionary form
  { kanaIn: 'ました', kanaOut: 'る', rulesIn: RULE_V1, rulesOut: 0, reason: 'polite past' },
  { kanaIn: 'ました', kanaOut: 'う', rulesIn: RULE_V5, rulesOut: 0, reason: 'polite past' },
  { kanaIn: 'ました', kanaOut: 'く', rulesIn: RULE_V5, rulesOut: 0, reason: 'polite past' },
  { kanaIn: 'ました', kanaOut: 'ぐ', rulesIn: RULE_V5, rulesOut: 0, reason: 'polite past' },
  { kanaIn: 'ました', kanaOut: 'す', rulesIn: RULE_V5, rulesOut: 0, reason: 'polite past' },
  { kanaIn: 'ました', kanaOut: 'つ', rulesIn: RULE_V5, rulesOut: 0, reason: 'polite past' },
  { kanaIn: 'ました', kanaOut: 'ぬ', rulesIn: RULE_V5, rulesOut: 0, reason: 'polite past' },
  { kanaIn: 'ました', kanaOut: 'ぶ', rulesIn: RULE_V5, rulesOut: 0, reason: 'polite past' },
  { kanaIn: 'ました', kanaOut: 'む', rulesIn: RULE_V5, rulesOut: 0, reason: 'polite past' },
  { kanaIn: 'ました', kanaOut: 'る', rulesIn: RULE_V5, rulesOut: 0, reason: 'polite past' },

  // Use clean masu-stem intermediate flag (0x100 = masu-stem)
  { kanaIn: 'ませんでした', kanaOut: '', rulesIn: 0x100, rulesOut: 0, reason: 'polite past negative' },
  { kanaIn: 'ましょう', kanaOut: '', rulesIn: 0x100, rulesOut: 0, reason: 'polite volitional' },
  { kanaIn: 'ません', kanaOut: '', rulesIn: 0x100, rulesOut: 0, reason: 'polite negative' },
  { kanaIn: 'ました', kanaOut: '', rulesIn: 0x100, rulesOut: 0, reason: 'polite past' },
  { kanaIn: 'まして', kanaOut: '', rulesIn: 0x100, rulesOut: 0, reason: 'polite te-form' },
  { kanaIn: 'ます', kanaOut: '', rulesIn: 0x100, rulesOut: 0, reason: 'polite' },
  { kanaIn: 'なさい', kanaOut: '', rulesIn: 0x100, rulesOut: 0, reason: 'polite imperative' },
  { kanaIn: 'すぎる', kanaOut: '', rulesIn: 0x100, rulesOut: RULE_V1, reason: 'too much (-sugiru)' },
  { kanaIn: 'すぎた', kanaOut: '', rulesIn: 0x100, rulesOut: 0, reason: 'too much past' },
  { kanaIn: 'たい', kanaOut: '', rulesIn: 0x100, rulesOut: RULE_ADJ_I, reason: 'want to (-tai)' },
  { kanaIn: 'ながら', kanaOut: '', rulesIn: 0x100, rulesOut: 0, reason: 'while (-nagara)' },
  { kanaIn: 'やすい', kanaOut: '', rulesIn: 0x100, rulesOut: RULE_ADJ_I, reason: 'easy to (-yasui)' },
  { kanaIn: 'にくい', kanaOut: '', rulesIn: 0x100, rulesOut: RULE_ADJ_I, reason: 'hard to (-nikui)' },
  { kanaIn: 'そう', kanaOut: '', rulesIn: 0x100, rulesOut: RULE_ADJ_NA, reason: 'seems (-sou)' },
  { kanaIn: 'にいく', kanaOut: '', rulesIn: 0x100, rulesOut: RULE_V5, reason: 'go to do' },

  // Masu-stem -> base dictionary forms
  { kanaIn: '', kanaOut: 'る', rulesIn: RULE_V1, rulesOut: 0x100, reason: 'polite stem' },
  { kanaIn: 'い', kanaOut: 'う', rulesIn: RULE_V5, rulesOut: 0x100, reason: 'polite stem' },
  { kanaIn: 'き', kanaOut: 'く', rulesIn: RULE_V5, rulesOut: 0x100, reason: 'polite stem' },
  { kanaIn: 'ぎ', kanaOut: 'ぐ', rulesIn: RULE_V5, rulesOut: 0x100, reason: 'polite stem' },
  { kanaIn: 'し', kanaOut: 'す', rulesIn: RULE_V5, rulesOut: 0x100, reason: 'polite stem' },
  { kanaIn: 'ち', kanaOut: 'つ', rulesIn: RULE_V5, rulesOut: 0x100, reason: 'polite stem' },
  { kanaIn: 'に', kanaOut: 'ぬ', rulesIn: RULE_V5, rulesOut: 0x100, reason: 'polite stem' },
  { kanaIn: 'び', kanaOut: 'ぶ', rulesIn: RULE_V5, rulesOut: 0x100, reason: 'polite stem' },
  { kanaIn: 'み', kanaOut: 'む', rulesIn: RULE_V5, rulesOut: 0x100, reason: 'polite stem' },
  { kanaIn: 'り', kanaOut: 'る', rulesIn: RULE_V5, rulesOut: 0x100, reason: 'polite stem' },
  { kanaIn: 'し', kanaOut: 'する', rulesIn: RULE_VS, rulesOut: 0x100, reason: 'suru stem' },
  { kanaIn: 'き', kanaOut: 'くる', rulesIn: RULE_VK, rulesOut: 0x100, reason: 'kuru stem' },
  { kanaIn: '来', kanaOut: '来る', rulesIn: RULE_VK, rulesOut: 0x100, reason: 'kuru stem' },

  // --- Negative forms (nai-stem flag = 0x200) ---
  { kanaIn: 'なかった', kanaOut: 'ない', rulesIn: RULE_ADJ_I, rulesOut: 0, reason: 'past negative' },
  { kanaIn: 'なかった', kanaOut: '', rulesIn: 0x200, rulesOut: 0, reason: 'past negative' },
  { kanaIn: 'なくて', kanaOut: '', rulesIn: 0x200, rulesOut: 0, reason: 'negative te-form' },
  { kanaIn: 'なければ', kanaOut: '', rulesIn: 0x200, rulesOut: 0, reason: 'negative conditional' },
  { kanaIn: 'なきゃ', kanaOut: '', rulesIn: 0x200, rulesOut: 0, reason: 'must (colloquial)' },
  { kanaIn: 'ないで', kanaOut: '', rulesIn: 0x200, rulesOut: 0, reason: 'without doing' },
  { kanaIn: 'ない', kanaOut: '', rulesIn: 0x200, rulesOut: RULE_ADJ_I, reason: 'negative' },
  { kanaIn: 'ず', kanaOut: '', rulesIn: 0x200, rulesOut: 0, reason: 'negative (literary)' },
  { kanaIn: 'ぬ', kanaOut: '', rulesIn: 0x200, rulesOut: 0, reason: 'negative (archaic)' },
  { kanaIn: 'ん', kanaOut: '', rulesIn: 0x200, rulesOut: 0, reason: 'negative (colloquial)' },

  // Nai-stem -> base dictionary forms
  { kanaIn: '', kanaOut: 'る', rulesIn: RULE_V1, rulesOut: 0x200, reason: 'negative stem' },
  { kanaIn: 'わ', kanaOut: 'う', rulesIn: RULE_V5, rulesOut: 0x200, reason: 'negative stem' },
  { kanaIn: 'か', kanaOut: 'く', rulesIn: RULE_V5, rulesOut: 0x200, reason: 'negative stem' },
  { kanaIn: 'が', kanaOut: 'ぐ', rulesIn: RULE_V5, rulesOut: 0x200, reason: 'negative stem' },
  { kanaIn: 'さ', kanaOut: 'す', rulesIn: RULE_V5, rulesOut: 0x200, reason: 'negative stem' },
  { kanaIn: 'た', kanaOut: 'つ', rulesIn: RULE_V5, rulesOut: 0x200, reason: 'negative stem' },
  { kanaIn: 'な', kanaOut: 'ぬ', rulesIn: RULE_V5, rulesOut: 0x200, reason: 'negative stem' },
  { kanaIn: 'ば', kanaOut: 'ぶ', rulesIn: RULE_V5, rulesOut: 0x200, reason: 'negative stem' },
  { kanaIn: 'ま', kanaOut: 'む', rulesIn: RULE_V5, rulesOut: 0x200, reason: 'negative stem' },
  { kanaIn: 'ら', kanaOut: 'る', rulesIn: RULE_V5, rulesOut: 0x200, reason: 'negative stem' },
  { kanaIn: 'し', kanaOut: 'する', rulesIn: RULE_VS, rulesOut: 0x200, reason: 'suru negative' },
  { kanaIn: 'せ', kanaOut: 'する', rulesIn: RULE_VS, rulesOut: 0x200, reason: 'suru negative (literary)' },
  { kanaIn: 'こ', kanaOut: 'くる', rulesIn: RULE_VK, rulesOut: 0x200, reason: 'kuru negative' },
  { kanaIn: '来', kanaOut: '来る', rulesIn: RULE_VK, rulesOut: 0x200, reason: 'kuru negative' },

  // --- Auxiliary te-form chains (te-stem flag = 0x400) ---
  { kanaIn: 'ている', kanaOut: 'て', rulesIn: 0x400, rulesOut: RULE_V1, reason: 'progressive (-te iru)' },
  { kanaIn: 'てる', kanaOut: 'て', rulesIn: 0x400, rulesOut: RULE_V1, reason: 'progressive (-teru)' },
  { kanaIn: 'でいる', kanaOut: 'で', rulesIn: 0x400, rulesOut: RULE_V1, reason: 'progressive (-de iru)' },
  { kanaIn: 'でる', kanaOut: 'で', rulesIn: 0x400, rulesOut: RULE_V1, reason: 'progressive (-deru)' },
  { kanaIn: 'ていた', kanaOut: 'て', rulesIn: 0x400, rulesOut: 0, reason: 'past progressive' },
  { kanaIn: 'てた', kanaOut: 'て', rulesIn: 0x400, rulesOut: 0, reason: 'past progressive' },
  { kanaIn: 'でいた', kanaOut: 'で', rulesIn: 0x400, rulesOut: 0, reason: 'past progressive' },
  { kanaIn: 'でた', kanaOut: 'で', rulesIn: 0x400, rulesOut: 0, reason: 'past progressive' },
  { kanaIn: 'てしまう', kanaOut: 'て', rulesIn: 0x400, rulesOut: RULE_V5, reason: 'completive (-te shimau)' },
  { kanaIn: 'てしまった', kanaOut: 'て', rulesIn: 0x400, rulesOut: 0, reason: 'completive past' },
  { kanaIn: 'てしまいました', kanaOut: 'て', rulesIn: 0x400, rulesOut: 0, reason: 'polite completive past' },
  { kanaIn: 'ちゃう', kanaOut: 'て', rulesIn: 0x400, rulesOut: RULE_V5, reason: 'completive (-chau)' },
  { kanaIn: 'じゃう', kanaOut: 'で', rulesIn: 0x400, rulesOut: RULE_V5, reason: 'completive (-jau)' },
  { kanaIn: 'ちゃった', kanaOut: 'て', rulesIn: 0x400, rulesOut: 0, reason: 'completive past (-chatta)' },
  { kanaIn: 'じゃった', kanaOut: 'で', rulesIn: 0x400, rulesOut: 0, reason: 'completive past (-jatta)' },
  { kanaIn: 'ておく', kanaOut: 'て', rulesIn: 0x400, rulesOut: RULE_V5, reason: 'preparatory (-te oku)' },
  { kanaIn: 'てみる', kanaOut: 'て', rulesIn: 0x400, rulesOut: RULE_V1, reason: 'try doing (-te miru)' },
  { kanaIn: 'てくる', kanaOut: 'て', rulesIn: 0x400, rulesOut: RULE_VK, reason: 'come to (-te kuru)' },
  { kanaIn: 'ていく', kanaOut: 'て', rulesIn: 0x400, rulesOut: RULE_V5, reason: 'go on (-te iku)' },
  { kanaIn: 'てもいい', kanaOut: 'て', rulesIn: 0x400, rulesOut: 0, reason: 'permission (-te mo ii)' },
  { kanaIn: 'てください', kanaOut: 'て', rulesIn: 0x400, rulesOut: 0, reason: 'polite request' },
  { kanaIn: 'でください', kanaOut: 'で', rulesIn: 0x400, rulesOut: 0, reason: 'polite request' },
  { kanaIn: 'てある', kanaOut: 'て', rulesIn: 0x400, rulesOut: RULE_V5, reason: 'resultative (-te aru)' },
  { kanaIn: 'て', kanaOut: 'て', rulesIn: 0x400, rulesOut: 0, reason: 'te-form' },
  { kanaIn: 'で', kanaOut: 'で', rulesIn: 0x400, rulesOut: 0, reason: 'te-form' },
  { kanaIn: 'たら', kanaOut: 'た', rulesIn: 0x400, rulesOut: 0, reason: 'conditional (-tara)' },
  { kanaIn: 'だら', kanaOut: 'だ', rulesIn: 0x400, rulesOut: 0, reason: 'conditional (-dara)' },
  { kanaIn: 'たり', kanaOut: 'た', rulesIn: 0x400, rulesOut: 0, reason: 'listing (-tari)' },
  { kanaIn: 'だり', kanaOut: 'だ', rulesIn: 0x400, rulesOut: 0, reason: 'listing (-dari)' },
  { kanaIn: 'た', kanaOut: 'た', rulesIn: 0x400, rulesOut: 0, reason: 'past' },
  { kanaIn: 'だ', kanaOut: 'だ', rulesIn: 0x400, rulesOut: 0, reason: 'past' },

  // Te/Ta-stem -> dictionary forms (match both direct surface and post-auxiliary te/ta stems)
  { kanaIn: 'て', kanaOut: 'る', rulesIn: RULE_V1, rulesOut: 0x400 | RULE_ANY, reason: 'te-form' },
  { kanaIn: 'た', kanaOut: 'る', rulesIn: RULE_V1, rulesOut: 0x400 | RULE_ANY, reason: 'past' },
  { kanaIn: 'って', kanaOut: 'う', rulesIn: RULE_V5, rulesOut: 0x400 | RULE_ANY, reason: 'te-form' },
  { kanaIn: 'って', kanaOut: 'つ', rulesIn: RULE_V5, rulesOut: 0x400 | RULE_ANY, reason: 'te-form' },
  { kanaIn: 'って', kanaOut: 'る', rulesIn: RULE_V5, rulesOut: 0x400 | RULE_ANY, reason: 'te-form' },
  { kanaIn: 'った', kanaOut: 'う', rulesIn: RULE_V5, rulesOut: 0x400 | RULE_ANY, reason: 'past' },
  { kanaIn: 'った', kanaOut: 'つ', rulesIn: RULE_V5, rulesOut: 0x400 | RULE_ANY, reason: 'past' },
  { kanaIn: 'った', kanaOut: 'る', rulesIn: RULE_V5, rulesOut: 0x400 | RULE_ANY, reason: 'past' },
  { kanaIn: 'いて', kanaOut: 'く', rulesIn: RULE_V5, rulesOut: 0x400 | RULE_ANY, reason: 'te-form' },
  { kanaIn: 'いた', kanaOut: 'く', rulesIn: RULE_V5, rulesOut: 0x400 | RULE_ANY, reason: 'past' },
  { kanaIn: 'いで', kanaOut: 'ぐ', rulesIn: RULE_V5, rulesOut: 0x400 | RULE_ANY, reason: 'te-form' },
  { kanaIn: 'いだ', kanaOut: 'ぐ', rulesIn: RULE_V5, rulesOut: 0x400 | RULE_ANY, reason: 'past' },
  { kanaIn: 'して', kanaOut: 'す', rulesIn: RULE_V5, rulesOut: 0x400 | RULE_ANY, reason: 'te-form' },
  { kanaIn: 'した', kanaOut: 'す', rulesIn: RULE_V5, rulesOut: 0x400 | RULE_ANY, reason: 'past' },
  { kanaIn: 'んで', kanaOut: 'ぬ', rulesIn: RULE_V5, rulesOut: 0x400 | RULE_ANY, reason: 'te-form' },
  { kanaIn: 'んで', kanaOut: 'ぶ', rulesIn: RULE_V5, rulesOut: 0x400 | RULE_ANY, reason: 'te-form' },
  { kanaIn: 'んで', kanaOut: 'む', rulesIn: RULE_V5, rulesOut: 0x400 | RULE_ANY, reason: 'te-form' },
  { kanaIn: 'んだ', kanaOut: 'ぬ', rulesIn: RULE_V5, rulesOut: 0x400 | RULE_ANY, reason: 'past' },
  { kanaIn: 'んだ', kanaOut: 'ぶ', rulesIn: RULE_V5, rulesOut: 0x400 | RULE_ANY, reason: 'past' },
  { kanaIn: 'んだ', kanaOut: 'む', rulesIn: RULE_V5, rulesOut: 0x400 | RULE_ANY, reason: 'past' },
  { kanaIn: 'して', kanaOut: 'する', rulesIn: RULE_VS, rulesOut: 0x400 | RULE_ANY, reason: 'suru te-form' },
  { kanaIn: 'した', kanaOut: 'する', rulesIn: RULE_VS, rulesOut: 0x400 | RULE_ANY, reason: 'suru past' },
  { kanaIn: 'きて', kanaOut: 'くる', rulesIn: RULE_VK, rulesOut: 0x400 | RULE_ANY, reason: 'kuru te-form' },
  { kanaIn: 'きた', kanaOut: 'くる', rulesIn: RULE_VK, rulesOut: 0x400 | RULE_ANY, reason: 'kuru past' },
  { kanaIn: '来て', kanaOut: '来る', rulesIn: RULE_VK, rulesOut: 0x400 | RULE_ANY, reason: 'kuru te-form' },
  { kanaIn: '来た', kanaOut: '来る', rulesIn: RULE_VK, rulesOut: 0x400 | RULE_ANY, reason: 'kuru past' },
  // Special irregular 行く (iku -> itte/itta)
  { kanaIn: 'いって', kanaOut: 'いく', rulesIn: RULE_V5, rulesOut: 0x400 | RULE_ANY, reason: 'iku irregular te-form' },
  { kanaIn: 'いった', kanaOut: 'いく', rulesIn: RULE_V5, rulesOut: 0x400 | RULE_ANY, reason: 'iku irregular past' },
  { kanaIn: '行って', kanaOut: '行く', rulesIn: RULE_V5, rulesOut: 0x400 | RULE_ANY, reason: 'iku irregular te-form' },
  { kanaIn: '行った', kanaOut: '行く', rulesIn: RULE_V5, rulesOut: 0x400 | RULE_ANY, reason: 'iku irregular past' },

  // --- Passive / Potential / Causative / Causative-Passive ---
  { kanaIn: 'させられる', kanaOut: 'る', rulesIn: RULE_V1, rulesOut: RULE_V1, reason: 'causative-passive' },
  { kanaIn: 'させられる', kanaOut: 'する', rulesIn: RULE_VS, rulesOut: RULE_V1, reason: 'causative-passive' },
  { kanaIn: 'こさせられる', kanaOut: 'くる', rulesIn: RULE_VK, rulesOut: RULE_V1, reason: 'causative-passive' },
  { kanaIn: 'られる', kanaOut: 'る', rulesIn: RULE_V1, rulesOut: RULE_V1, reason: 'passive/potential' },
  { kanaIn: 'こられる', kanaOut: 'くる', rulesIn: RULE_VK, rulesOut: RULE_V1, reason: 'passive/potential' },
  { kanaIn: '来られる', kanaOut: '来る', rulesIn: RULE_VK, rulesOut: RULE_V1, reason: 'passive/potential' },
  { kanaIn: 'される', kanaOut: 'する', rulesIn: RULE_VS, rulesOut: RULE_V1, reason: 'passive' },
  { kanaIn: 'させる', kanaOut: 'る', rulesIn: RULE_V1, rulesOut: RULE_V1, reason: 'causative' },
  { kanaIn: 'させる', kanaOut: 'する', rulesIn: RULE_VS, rulesOut: RULE_V1, reason: 'causative' },
  { kanaIn: 'こさせる', kanaOut: 'くる', rulesIn: RULE_VK, rulesOut: RULE_V1, reason: 'causative' },
  { kanaIn: '来させる', kanaOut: '来る', rulesIn: RULE_VK, rulesOut: RULE_V1, reason: 'causative' },
  { kanaIn: 'できる', kanaOut: 'する', rulesIn: RULE_VS, rulesOut: RULE_V1, reason: 'potential (suru)' },

  // Godan passive/causative/potential
  { kanaIn: 'われる', kanaOut: 'う', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'passive' },
  { kanaIn: 'かれる', kanaOut: 'く', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'passive' },
  { kanaIn: 'がれる', kanaOut: 'ぐ', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'passive' },
  { kanaIn: 'される', kanaOut: 'す', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'passive' },
  { kanaIn: 'たれる', kanaOut: 'つ', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'passive' },
  { kanaIn: 'なれる', kanaOut: 'ぬ', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'passive' },
  { kanaIn: 'ばれる', kanaOut: 'ぶ', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'passive' },
  { kanaIn: 'まれる', kanaOut: 'む', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'passive' },
  { kanaIn: 'られる', kanaOut: 'る', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'passive' },
  { kanaIn: 'わせる', kanaOut: 'う', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'causative' },
  { kanaIn: 'かせる', kanaOut: 'く', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'causative' },
  { kanaIn: 'がせる', kanaOut: 'ぐ', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'causative' },
  { kanaIn: 'させる', kanaOut: 'す', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'causative' },
  { kanaIn: 'たせる', kanaOut: 'つ', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'causative' },
  { kanaIn: 'なせる', kanaOut: 'ぬ', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'causative' },
  { kanaIn: 'ばせる', kanaOut: 'ぶ', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'causative' },
  { kanaIn: 'ませる', kanaOut: 'む', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'causative' },
  { kanaIn: 'らせる', kanaOut: 'る', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'causative' },
  // Godan potential (e-dan + ru)
  { kanaIn: 'える', kanaOut: 'う', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'potential' },
  { kanaIn: 'ける', kanaOut: 'く', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'potential' },
  { kanaIn: 'げる', kanaOut: 'ぐ', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'potential' },
  { kanaIn: 'せる', kanaOut: 'す', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'potential' },
  { kanaIn: 'てる', kanaOut: 'つ', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'potential' },
  { kanaIn: 'ねる', kanaOut: 'ぬ', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'potential' },
  { kanaIn: 'べる', kanaOut: 'ぶ', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'potential' },
  { kanaIn: 'める', kanaOut: 'む', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'potential' },
  { kanaIn: 'れる', kanaOut: 'る', rulesIn: RULE_V5, rulesOut: RULE_V1, reason: 'potential' },

  // --- Conditional (-ba) / Volitional / Imperative ---
  { kanaIn: 'れば', kanaOut: 'る', rulesIn: RULE_V1, rulesOut: 0, reason: 'conditional (-ba)' },
  { kanaIn: 'れば', kanaOut: 'る', rulesIn: RULE_V5, rulesOut: 0, reason: 'conditional (-ba)' },
  { kanaIn: 'えば', kanaOut: 'う', rulesIn: RULE_V5, rulesOut: 0, reason: 'conditional (-ba)' },
  { kanaIn: 'けば', kanaOut: 'く', rulesIn: RULE_V5, rulesOut: 0, reason: 'conditional (-ba)' },
  { kanaIn: 'げば', kanaOut: 'ぐ', rulesIn: RULE_V5, rulesOut: 0, reason: 'conditional (-ba)' },
  { kanaIn: 'せば', kanaOut: 'す', rulesIn: RULE_V5, rulesOut: 0, reason: 'conditional (-ba)' },
  { kanaIn: 'てば', kanaOut: 'つ', rulesIn: RULE_V5, rulesOut: 0, reason: 'conditional (-ba)' },
  { kanaIn: 'ねば', kanaOut: 'ぬ', rulesIn: RULE_V5, rulesOut: 0, reason: 'conditional (-ba)' },
  { kanaIn: 'べば', kanaOut: 'ぶ', rulesIn: RULE_V5, rulesOut: 0, reason: 'conditional (-ba)' },
  { kanaIn: 'めば', kanaOut: 'む', rulesIn: RULE_V5, rulesOut: 0, reason: 'conditional (-ba)' },
  { kanaIn: 'すれば', kanaOut: 'する', rulesIn: RULE_VS, rulesOut: 0, reason: 'conditional (-ba)' },
  { kanaIn: 'くれば', kanaOut: 'くる', rulesIn: RULE_VK, rulesOut: 0, reason: 'conditional (-ba)' },
  { kanaIn: '来れば', kanaOut: '来る', rulesIn: RULE_VK, rulesOut: 0, reason: 'conditional (-ba)' },
  { kanaIn: 'よう', kanaOut: 'る', rulesIn: RULE_V1, rulesOut: 0, reason: 'volitional' },
  { kanaIn: 'しよう', kanaOut: 'する', rulesIn: RULE_VS, rulesOut: 0, reason: 'volitional' },
  { kanaIn: 'こよう', kanaOut: 'くる', rulesIn: RULE_VK, rulesOut: 0, reason: 'volitional' },
  { kanaIn: '来よう', kanaOut: '来る', rulesIn: RULE_VK, rulesOut: 0, reason: 'volitional' },
  { kanaIn: 'おう', kanaOut: 'う', rulesIn: RULE_V5, rulesOut: 0, reason: 'volitional' },
  { kanaIn: 'こう', kanaOut: 'く', rulesIn: RULE_V5, rulesOut: 0, reason: 'volitional' },
  { kanaIn: 'ごう', kanaOut: 'ぐ', rulesIn: RULE_V5, rulesOut: 0, reason: 'volitional' },
  { kanaIn: 'そう', kanaOut: 'す', rulesIn: RULE_V5, rulesOut: 0, reason: 'volitional' },
  { kanaIn: 'とう', kanaOut: 'つ', rulesIn: RULE_V5, rulesOut: 0, reason: 'volitional' },
  { kanaIn: 'のう', kanaOut: 'ぬ', rulesIn: RULE_V5, rulesOut: 0, reason: 'volitional' },
  { kanaIn: 'ぼう', kanaOut: 'ぶ', rulesIn: RULE_V5, rulesOut: 0, reason: 'volitional' },
  { kanaIn: 'もう', kanaOut: 'む', rulesIn: RULE_V5, rulesOut: 0, reason: 'volitional' },
  { kanaIn: 'ろう', kanaOut: 'る', rulesIn: RULE_V5, rulesOut: 0, reason: 'volitional' },
  { kanaIn: 'ろ', kanaOut: 'る', rulesIn: RULE_V1, rulesOut: 0, reason: 'imperative' },
  { kanaIn: 'しろ', kanaOut: 'する', rulesIn: RULE_VS, rulesOut: 0, reason: 'imperative' },
  { kanaIn: 'こい', kanaOut: 'くる', rulesIn: RULE_VK, rulesOut: 0, reason: 'imperative' },

  // --- i-adjective inflections ---
  { kanaIn: 'くなかった', kanaOut: 'い', rulesIn: RULE_ADJ_I, rulesOut: 0, reason: 'past negative' },
  { kanaIn: 'くない', kanaOut: 'い', rulesIn: RULE_ADJ_I, rulesOut: RULE_ADJ_I, reason: 'negative' },
  { kanaIn: 'くなくて', kanaOut: 'い', rulesIn: RULE_ADJ_I, rulesOut: 0, reason: 'negative te-form' },
  { kanaIn: 'かった', kanaOut: 'い', rulesIn: RULE_ADJ_I, rulesOut: 0, reason: 'past' },
  { kanaIn: 'かったら', kanaOut: 'い', rulesIn: RULE_ADJ_I, rulesOut: 0, reason: 'conditional (-tara)' },
  { kanaIn: 'ければ', kanaOut: 'い', rulesIn: RULE_ADJ_I, rulesOut: 0, reason: 'conditional (-ba)' },
  { kanaIn: 'くて', kanaOut: 'い', rulesIn: RULE_ADJ_I, rulesOut: 0, reason: 'te-form' },
  { kanaIn: 'く', kanaOut: 'い', rulesIn: RULE_ADJ_I, rulesOut: 0, reason: 'adverbial' },
  { kanaIn: 'さ', kanaOut: 'い', rulesIn: RULE_ADJ_I, rulesOut: 0, reason: 'noun (-sa)' },
  { kanaIn: 'すぎる', kanaOut: 'い', rulesIn: RULE_ADJ_I, rulesOut: RULE_V1, reason: 'too much (-sugiru)' },
  { kanaIn: 'そう', kanaOut: 'い', rulesIn: RULE_ADJ_I, rulesOut: RULE_ADJ_NA, reason: 'seems (-sou)' },
  // Irregular いい -> よい
  { kanaIn: 'よかった', kanaOut: 'いい', rulesIn: RULE_ADJ_I, rulesOut: 0, reason: 'past (ii)' },
  { kanaIn: 'よくない', kanaOut: 'いい', rulesIn: RULE_ADJ_I, rulesOut: RULE_ADJ_I, reason: 'negative (ii)' },
  { kanaIn: 'よく', kanaOut: 'いい', rulesIn: RULE_ADJ_I, rulesOut: 0, reason: 'adverbial (ii)' },

  // --- na-adjective / copula endings ---
  { kanaIn: 'じゃなかった', kanaOut: '', rulesIn: RULE_ADJ_NA, rulesOut: 0, reason: 'past negative' },
  { kanaIn: 'ではない', kanaOut: '', rulesIn: RULE_ADJ_NA, rulesOut: RULE_ADJ_I, reason: 'negative' },
  { kanaIn: 'じゃない', kanaOut: '', rulesIn: RULE_ADJ_NA, rulesOut: RULE_ADJ_I, reason: 'negative' },
  { kanaIn: 'でした', kanaOut: '', rulesIn: RULE_ADJ_NA, rulesOut: 0, reason: 'polite past' },
  { kanaIn: 'だった', kanaOut: '', rulesIn: RULE_ADJ_NA, rulesOut: 0, reason: 'past' },
  { kanaIn: 'です', kanaOut: '', rulesIn: RULE_ADJ_NA, rulesOut: 0, reason: 'polite' },
  { kanaIn: 'だ', kanaOut: '', rulesIn: RULE_ADJ_NA, rulesOut: 0, reason: 'copula' },
  { kanaIn: 'な', kanaOut: '', rulesIn: RULE_ADJ_NA, rulesOut: 0, reason: 'attributive (-na)' },
  { kanaIn: 'に', kanaOut: '', rulesIn: RULE_ADJ_NA, rulesOut: 0, reason: 'adverbial (-ni)' },
  { kanaIn: 'さ', kanaOut: '', rulesIn: RULE_ADJ_NA, rulesOut: 0, reason: 'noun (-sa)' },
];

export interface DeinflectionCandidate {
  term: string;
  reasons: string[];
  rules: number;
}

const VALID_RULES = RULES.filter((r) => r.reason !== 'placeholder' && !(r.kanaIn === 'ませんでした' && r.kanaOut !== ''));

export function deinflect(source: string, maxDepth = 6): DeinflectionCandidate[] {
  const results: DeinflectionCandidate[] = [{ term: source, reasons: [], rules: RULE_ANY }];
  const seen = new Map<string, number>([[source, RULE_ANY]]);

  for (let i = 0; i < results.length; i++) {
    const current = results[i]!;
    if (current.reasons.length >= maxDepth) continue;

    for (const rule of VALID_RULES) {
      if (rule.rulesOut !== 0 && (current.rules & rule.rulesOut) === 0) {
        continue;
      }
      if (rule.kanaIn.length > 0 && !current.term.endsWith(rule.kanaIn)) {
        continue;
      }
      // Prevent stripping the entire word down to empty string
      if (current.term.length === rule.kanaIn.length && rule.kanaOut.length === 0) {
        continue;
      }
      // Avoid explosive empty-kana loops on already-stemmed intermediate terms
      if (rule.kanaIn.length === 0 && current.reasons.includes(rule.reason)) {
        continue;
      }
      // Only allow empty kanaIn rule when specifically moving from masu/nai stem to base
      if (rule.kanaIn.length === 0 && (current.rules & (0x100 | 0x200)) === 0) {
        continue;
      }
      const nextTerm =
        current.term.slice(0, current.term.length - rule.kanaIn.length) + rule.kanaOut;
      if (!nextTerm || nextTerm === current.term) continue;

      const prevMask = seen.get(nextTerm) ?? 0;
      if ((prevMask & rule.rulesIn) === rule.rulesIn && prevMask !== 0) {
        continue;
      }
      seen.set(nextTerm, prevMask | rule.rulesIn);

      results.push({
        term: nextTerm,
        reasons: [rule.reason, ...current.reasons],
        rules: rule.rulesIn,
      });

      // Bound worst-case branching on pathological inputs
      if (results.length >= 256) {
        return results;
      }
    }
  }

  return results;
}

export function isPosCompatible(entryPos: string[], ruleMask: number): boolean {
  if (ruleMask === 0 || (ruleMask & RULE_ANY) === RULE_ANY) return true;
  if (entryPos.length === 0) return true;

  for (const pos of entryPos) {
    if ((ruleMask & RULE_V1) !== 0 && (pos === 'v1' || pos === 'v1-s')) return true;
    if ((ruleMask & RULE_V5) !== 0 && pos.startsWith('v5')) return true;
    if ((ruleMask & RULE_VS) !== 0 && (pos === 'vs' || pos === 'vs-i' || pos === 'vs-s')) return true;
    if ((ruleMask & RULE_VK) !== 0 && pos === 'vk') return true;
    if ((ruleMask & RULE_ADJ_I) !== 0 && (pos === 'adj-i' || pos === 'adj-ix')) return true;
    if ((ruleMask & RULE_ADJ_NA) !== 0 && pos === 'adj-na') return true;
  }

  // Allow plain nouns/suru nouns when matching vs rule via appended する
  if ((ruleMask & RULE_VS) !== 0 && entryPos.includes('n')) return true;
  return false;
}
