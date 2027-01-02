/* 法语测试语言包（非全量）：只覆盖顶部菜单、模式标签与配置面板的常用词条；
   缺失的键由 i18n 运行时回退到中文源。 */
import type { I18nKey } from './chs';

export const fr: Partial<Record<I18nKey, string>> = {
  'app.chordflow-go': 'ChordFlow · Au rythme des accords.',
  'app.chordflow-go-2': 'ChordFlow · Au rythme des accords. — Entraîneur d’accords MIDI local et hors ligne.',
  'pod.go-with-the-chord': 'Au rythme des accords.',
  'pod.activated': 'Inactif',
  'app.start': 'Démarrer',
  'app.start-timer-and-beat': 'Démarrer le chrono et le métronome',
  'app.pause-timer-and-beat': 'Mettre le chrono et le métronome en pause',
  'app.back': 'Précédent',
  'app.continue': 'Suivant',
  'app.text': 'On',
  'pod.off': 'Off',

  // 顶部控制舱 / 模式标签
  'pod.free-play': 'Jeu libre',
  'pod.chord': 'Accord seul',
  'pod.progressions': 'Progressions',
  'pod.sight-reading': 'Lecture',
  'pod.play-along': 'Suivre',
  'pod.more': 'Plus',
  'pod.config': 'Réglages',
  'pod.start-timer': 'Démarrer le chrono',
  'app.theme': 'Thème',
  'pod.transpose': 'Transposer',
  'report.report': 'Rapport',

  // 配置面板
  'app.tone-touch': 'Timbre et toucher',
  'app.timbre': 'Timbre',
  'app.sampled-ep': 'EP échantillonné',
  'app.fm-ep': 'EP FM',
  'app.analog-ep': 'EP analogique',
  'app.synth-brass': 'Cuivres synthé',
  'app.sine': 'Sinus',
  'app.velocity-curve': 'Courbe de vélocité',
  'app.soft': 'Doux',
  'app.linear': 'Linéaire',
  'app.hard': 'Dur',

  'app.audio': 'Audio',
  'app.audio-buffer': 'Tampon audio',
  'app.audio-buffer-low': 'Faible latence',
  'app.audio-buffer-stable': 'Stable',
  'app.drum-volume': 'Volume batterie',
  'app.instrument-volume': 'Volume instruments',

  'app.keyboard-octave': 'Clavier et octave',
  'app.keyboard-size': 'Taille du clavier',
  'app.octave-shift': 'Décalage d’octave',

  'app.judgement-aids': 'Évaluation et aides',
  'app.judgement': 'Mode de jugement',
  'app.lenient': 'Souple',
  'app.strict': 'Strict',
  'app.brutal': 'Brutal',
  'app.root-adaptation': 'Adaptation de la fondamentale',
  'app.fingering': 'Doigté',
  'app.family-tags': 'Familles de couleur',
  'app.guess-mode': 'Mode « devine »',

  'app.interface-language': 'Interface et langue',
  'app.language': 'Langue',
  'app.ui-scale': 'Échelle UI',
  'app.control-pod': 'Affichage du panneau',
  'app.startup-jingle': 'Jingle de démarrage',
  'app.other': 'Autres',
  'app.up-roll': 'Roulé ascendant',
  'app.down-roll': 'Roulé descendant',
  'editor.export': 'Exporter',
  'follow.import': 'Importer',

  // 识谱练习（主界面选项行）
  'app.sight-reading-settings': 'Lecture de partition',
};

export const frMeta = { code: 'fr', name: 'Français', dir: 'ltr' as const };