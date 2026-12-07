// Модель данных проекта. Время везде в секундах, координаты нормализованы (0..1 от кадра).

export type AssetKind = 'video' | 'audio' | 'image';

export interface Asset {
  id: string;
  name: string;
  kind: AssetKind;
  /** URL, по которому файл отдаёт локальный сервер */
  url: string;
  /** Длительность в секундах (у картинок 0) */
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  thumb?: string;
  /** Спрайт с кадрами для ленты на таймлайне */
  strip?: { url: string; count: number; w: number; h: number; interval: number };
  /** URL JSON-файла с пиками звука */
  peaks?: string;
  /** Откуда взят файл: исходный URL, "capture" и т.п. */
  source?: string;
  size?: number;
}

export type ClipType = 'video' | 'image' | 'audio' | 'text' | 'component';
export type TrackKind = 'video' | 'audio';

export type EaseName = 'linear' | 'in' | 'out' | 'inOut' | 'outBack' | 'outElastic' | 'outBounce' | 'hold';
export type KfProp = 'x' | 'y' | 'scale' | 'rotation' | 'opacity' | 'volume';

export interface Keyframe {
  /** Секунды от начала клипа */
  t: number;
  v: number;
  /** Как идти от этого ключа к следующему */
  ease?: EaseName;
}

export type AnimType =
  | 'none' | 'fade' | 'slideUp' | 'slideDown' | 'slideLeft' | 'slideRight'
  | 'zoomIn' | 'zoomOut' | 'pop' | 'blur' | 'typewriter';

export interface Anim {
  type: AnimType;
  duration: number;
}

export interface Filters {
  brightness: number; // 1 = норма
  contrast: number;
  saturate: number;
  hue: number;        // градусы
  blur: number;       // px в координатах проекта
  grayscale: number;  // 0..1
  sepia: number;
  invert: number;
}

export interface TextStyle {
  content: string;
  font: string;
  /** Размер шрифта в пикселях проекта */
  size: number;
  weight: number;
  italic: boolean;
  upper: boolean;
  color: string;
  align: 'left' | 'center' | 'right';
  lineHeight: number;
  letterSpacing: number;
  stroke: string;
  strokeWidth: number;
  shadow: string;
  shadowBlur: number;
  shadowX: number;
  shadowY: number;
  bg: string;
  bgPad: number;
  bgRadius: number;
  /** Максимальная ширина блока в долях ширины кадра */
  maxWidth: number;
}

/** words — слова со временем (JSON-строка [[t0, t1, "слово"], ...]): для субтитров по речи */
export type ParamType = 'text' | 'number' | 'color' | 'boolean' | 'select' | 'words';

export interface ParamDef {
  key: string;
  label?: string;
  type: ParamType;
  default: unknown;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
}

/** Элемент, нарисованный кодом (его пишет ИИ): function render(ctx, t, p, W, H, dur, u) */
export interface ComponentDef {
  name: string;
  libId?: string;
  code: string;
  params: ParamDef[];
  values: Record<string, unknown>;
}

export interface Crop { l: number; t: number; r: number; b: number }

export interface Clip {
  id: string;
  type: ClipType;
  trackId: string;
  start: number;
  duration: number;
  name?: string;

  assetId?: string;
  /** Точка входа в исходнике (секунды исходника) */
  in: number;
  speed: number;

  volume: number;
  muted: boolean;
  fadeIn: number;
  fadeOut: number;

  x: number;
  y: number;
  scale: number;
  rotation: number;
  opacity: number;
  fit: 'contain' | 'cover';
  flipH: boolean;
  flipV: boolean;
  crop: Crop;
  blend: string;
  filters: Filters;
  animIn: Anim;
  animOut: Anim;
  keyframes: Partial<Record<KfProp, Keyframe[]>>;

  /** Переход от предыдущего клипа встык на той же дорожке к этому: стоит по центру стыка */
  transition?: { type: string; duration: number };

  text?: TextStyle;
  component?: ComponentDef;
  /** Эффекты кодом: function effect(ctx, src, t, p, W, H, dur, u). Применяются по порядку. */
  effects?: ComponentDef[];
}

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  muted: boolean;
  hidden: boolean;
  locked: boolean;
}

export interface Marker { id: string; t: number; label: string }

export interface Project {
  version: 1;
  id: string;
  name: string;
  width: number;
  height: number;
  fps: number;
  background: string;
  assets: Asset[];
  /** Сверху вниз: дорожка с индексом 0 рисуется поверх остальных */
  tracks: Track[];
  clips: Clip[];
  markers: Marker[];
}

// ---------- Библиотека ----------

export type LibKind = 'component' | 'preset' | 'template' | 'effect' | 'script';

export interface LibItem {
  id: string;
  kind: LibKind;
  name: string;
  description: string;
  tags: string[];
  createdAt: number;
  updatedAt: number;
  uses: number;
  /** component, effect, script — код */
  code?: string;
  params?: ParamDef[];
  duration?: number;
  /** preset: кусок свойств клипа, который накладывается на любой клип */
  preset?: Partial<Clip>;
  /** К каким типам клипов применим пресет */
  appliesTo?: ClipType[];
  /** template: группа клипов с относительным временем */
  clips?: TemplateClip[];
}

/** Клип шаблона: start считается от точки вставки, layer — номер слоя снизу вверх */
export type TemplateClip = Partial<Clip> & { type: ClipType; start: number; duration: number; layer: number };

// ---------- ИИ ----------

export type ProviderId = 'claude' | 'codex' | 'anthropic-api' | 'openrouter' | 'agentrouter';

export interface ProviderStatus {
  id: ProviderId;
  title: string;
  hint: string;
  available: boolean;
  loggedIn: boolean;
  detail?: string;
  models: { id: string; title: string }[];
  /** Вход по ключу (а не через аккаунт): ключ вводится прямо в редакторе */
  auth?: 'account' | 'key';
  /** Где получить ключ */
  keyUrl?: string;
  /** Для шлюзов: адрес сервера, адрес по умолчанию и своя модель */
  baseUrl?: string;
  defaultBaseUrl?: string;
  customModel?: string;
}

export type ChatPart =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; id: string; name: string; summary: string; status: 'run' | 'ok' | 'error'; detail?: string }
  | { kind: 'error'; text: string }
  /** Проекты, которые создал AI (например, шортсы): кнопки «открыть» */
  | { kind: 'projects'; items: { id: string; name: string; duration: number }[] };

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  parts: ChatPart[];
  /** Сколько шагов истории сделал ИИ за этот ход — для кнопки «Откатить» */
  undoDepth?: number;
  /** Длина истории сразу после хода: если она изменилась, откат уже небезопасен */
  pastLen?: number;
  usage?: { input?: number; output?: number; cost?: number; /** сколько из входных токенов взято из кэша (они дешевле) */ cached?: number };
  pending?: boolean;
}
