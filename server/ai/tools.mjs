// Инструменты, которые получает ИИ. Исполняет их сам редактор (интерфейс),
// сервер только передаёт вызов туда и ответ обратно.

const EDIT_DESCRIPTION = `Изменить проект. ops применяются по порядку и атомарно: одна не прошла — не применяется ни одна.
- {op:"add_clip", type, assetId?, start?, duration?, trackId?, id?, ...свойства} — video/image/audio требуют assetId; без start — в конец дорожки. Текст: text:{content, ...}; элемент: component:{name, code, params, values}. Свой id — чтобы ссылаться на клип дальше в пакете.
- {op:"update_clip", id|ids, set:{...}} — любые свойства; text, filters, crop, values сливаются с текущими; keyframes:{scale:null} снимает анимацию свойства.
- {op:"remove_clip", id|ids, ripple?} — ripple сдвигает следующие клипы дорожки влево.
- {op:"split_clip", id, at} — at — время таймлайна; id правой части — в ответе.
- {op:"cut", ranges:[[from,to],...], ripple?, trackIds?} — вырезать время со всех дорожек (или trackIds); ripple=true смыкает остальное. Все ranges — во времени ДО вырезания.
- {op:"close_gaps", trackId?} — убрать пустоты.
- {op:"add_track", kind:"video"|"audio", name?, position?:"top"|"bottom", id?}; {op:"update_track", id, set:{name, muted, hidden, locked}}; {op:"remove_track", id}
- {op:"set_project", width?, height?, fps?, background?, name?}
- {op:"add_from_library", libId, start, duration?, values?, trackId?, id?} — элемент или шаблон; {op:"apply_preset", libId, id|ids}
- {op:"add_effect", id|ids, libId, values?} или {op:"add_effect", id|ids, effect:{name, code, params, values}}; {op:"remove_effect", id|ids, index?|name?} — без index и name убирает все.
- {op:"set_transition", id, type?, duration?} — переход от предыдущего клипа встык к клипу id на той же дорожке; клипы не сдвигаются, переход по центру стыка, 0.2–1 с. type: dissolve, dipBlack, dipWhite, pushLeft, pushRight, pushUp, pushDown, wipeLeft, wipeRight, wipeUp, wipeDown, iris, zoomIn, zoomOut, whipLeft, whipRight, spin, blur, glitch, pixelate. {op:"remove_transition", id|ids}
- Метки на линейке: {op:"add_marker", t, label}; {op:"set_markers", times:[...], replace?}; {op:"clear_markers"}
Ответ: результат каждой операции (id новых клипов, куда встал клип) и ошибки отрисовки кода элементов.`;

export const TOOLS = [
  {
    name: 'get_project',
    description: 'Состояние проекта. Оно уже есть в каждом сообщении — вызывай только ради свежего после своих правок или detail:"full" (полные стили текста и код элементов).',
    input_schema: {
      type: 'object',
      properties: { detail: { type: 'string', enum: ['brief', 'full'] } },
      additionalProperties: false,
    },
  },
  {
    name: 'edit',
    description: EDIT_DESCRIPTION,
    input_schema: {
      type: 'object',
      properties: {
        ops: {
          type: 'array',
          items: { type: 'object', properties: { op: { type: 'string' } }, required: ['op'], additionalProperties: true },
        },
      },
      required: ['ops'],
      additionalProperties: false,
    },
  },
  {
    name: 'view_frames',
    description: 'Кадры проекта в моменты times (до 12): один кадр или лист с подписями времени.',
    input_schema: {
      type: 'object',
      properties: { times: { type: 'array', items: { type: 'number' }, description: 'секунды таймлайна' } },
      required: ['times'],
      additionalProperties: false,
    },
  },
  {
    name: 'view_media',
    description: 'Лист кадров исходника assetId: times — секунды исходника, либо count=8 кадров равномерно по длине.',
    input_schema: {
      type: 'object',
      properties: {
        assetId: { type: 'string' },
        times: { type: 'array', items: { type: 'number' } },
        count: { type: 'number' },
      },
      required: ['assetId'],
      additionalProperties: false,
    },
  },
  {
    name: 'detect_silence',
    description: 'Паузы в звуке: с clipId — отрезки во времени таймлайна, готовые для cut; с assetId — во времени исходника. noiseDb=-35 — порог тишины; minDuration=0.35 — минимальная пауза, с; padding=0.08 — тишина, оставляемая у каждого края, чтобы не срезать слова.',
    input_schema: {
      type: 'object',
      properties: {
        clipId: { type: 'string' },
        assetId: { type: 'string' },
        noiseDb: { type: 'number' },
        minDuration: { type: 'number' },
        padding: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'library_get',
    description: 'Запись библиотеки целиком (код, параметры, пресет) — для доработки.',
    input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
  },
  {
    name: 'library_save',
    description: 'Сохранить в библиотеку (с id — обновить запись). Из клипа fromClipId: kind "component" — код и параметры элемента, "preset" — стиль (фильтры, анимации, оформление текста), "effect" — эффект номер effectIndex=0 (с нуля). Либо явно: component — code, params, duration; effect и script — code, params; preset — preset; template — clips (относительный start, поле layer).',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['component', 'preset', 'template', 'effect', 'script'] },
        name: { type: 'string' },
        description: { type: 'string', description: 'одна фраза: что это и когда применять' },
        tags: { type: 'array', items: { type: 'string' } },
        fromClipId: { type: 'string' },
        effectIndex: { type: 'number' },
        fromClipIds: { type: 'array', items: { type: 'string' }, description: 'для template: клипы, из которых собрать шаблон' },
        id: { type: 'string' },
        code: { type: 'string' },
        params: { type: 'array', items: { type: 'object', additionalProperties: true } },
        duration: { type: 'number' },
        preset: { type: 'object', additionalProperties: true },
        clips: { type: 'array', items: { type: 'object', additionalProperties: true } },
      },
      required: ['kind', 'name', 'description'],
      additionalProperties: false,
    },
  },
  {
    name: 'download_media',
    description: 'Скачать в проект картинку, видео или звук по прямой ссылке на файл (не на страницу). Возвращает assetId.',
    input_schema: {
      type: 'object',
      properties: { url: { type: 'string' }, name: { type: 'string', description: 'понятное имя файла' } },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'capture_screen',
    description: 'Запись экрана или окна (пользователь подтверждает каждую). mode: "list" — окна и экраны; "video" — запись duration секунд (до 120) в проект; "image" — снимок. source — id или часть названия из списка.',
    input_schema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['list', 'video', 'image'] },
        source: { type: 'string' },
        duration: { type: 'number' },
      },
      required: ['mode'],
      additionalProperties: false,
    },
  },
];

TOOLS.push(
  {
    name: 'run_script',
    description: 'Выполнить сценарий (libId сохранённого или code): run(project, p, u) возвращает операции edit, они применяются атомарно одним шагом отмены. project — как get_project detail:"full" плюс playhead и selection; p — params поверх значений по умолчанию. Для массовой однотипной правки и повторяемых команд (сохраняй: library_save kind:"script").',
    input_schema: {
      type: 'object',
      properties: {
        libId: { type: 'string' },
        code: { type: 'string' },
        params: { type: 'object', additionalProperties: true },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'speak',
    description: 'Озвучить text в медиа проекта; со start запись сразу встаёт на аудиодорожку с этой секунды. voice — офлайн (скачивается при первом использовании): ru-dmitri, ru-irina, ru-denis, ru-ruslan, en-ryan, en-amy, en-lessac, kk-issai, uk-tts, de-thorsten, es-davefx, fr-siwis, tr-dfki, zh-huayan; если пользователь задал ключи — openai:<имя>, eleven:<id>; без voice — голос по умолчанию. speed 0.5–2. Возвращает assetId и длительность — под неё подгоняй титры и видеоряд.',
    input_schema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        voice: { type: 'string' },
        speed: { type: 'number' },
        start: { type: 'number' },
        name: { type: 'string' },
        instructions: { type: 'string', description: 'манера речи — только для голосов openai:' },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
);

TOOLS.push(
  {
    name: 'transcribe',
    description: 'Расшифровать речь клипа (локально): фразы [начало, конец, текст] во времени таймлайна — для монтажа по смыслу (оговорки и повторы — cut, поиск мест, титры). words:true — ещё каждое слово со временем, для резки по слову. language — russian, english и т. д.; по умолчанию из настроек.',
    input_schema: {
      type: 'object',
      properties: { clipId: { type: 'string' }, language: { type: 'string' }, words: { type: 'boolean' } },
      required: ['clipId'],
      additionalProperties: false,
    },
  },
  {
    name: 'add_captions',
    description: 'Субтитры за голосом с подсветкой произносимого слова. Без clipIds — выделенные клипы со звуком или вся основная дорожка. values — оформление элемента «Субтитры по речи»: perLine, color, highlight, stroke, upper, size, y. Возвращает id клипов; слова — в values.words, JSON [[t0, t1, "слово"], ...]: ошибки распознавания правь через update_clip. phrases (время таймлайна) — свой текст вместо распознанного; перевод — фразы из transcribe с переведённым текстом и тем же временем.',
    input_schema: {
      type: 'object',
      properties: {
        clipIds: { type: 'array', items: { type: 'string' } },
        language: { type: 'string' },
        values: { type: 'object', additionalProperties: true },
        phrases: { type: 'array', items: { type: 'object', properties: { from: { type: 'number' }, to: { type: 'number' }, text: { type: 'string' } }, required: ['from', 'to', 'text'], additionalProperties: false } },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'audio_tools',
    description: 'action:\n- "beats" — доли музыки клипа clipId (время таймлайна); markers:true — метки на линейку, every — каждая N-я доля. На доли ставь склейки и акценты.\n- "duck" — музыка тише под голос: ключи громкости на клипах ids (без них музыка находится сама). voiceIds — клипы речи; без них речью считается всё остальное звучащее, включая звуковые эффекты, — при эффектах указывай voiceIds. depth=0.25 — множитель громкости, fade — плавность, с.\n- "normalize" — громкость клипов ids (или всех) к target=-16 LUFS.\n- "clean" — убрать шум и гул из голоса: исходники клипов ids (или всей речи) заменяются очищенными копиями; strength=medium. Эхо комнаты убирается лишь отчасти.',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['beats', 'duck', 'normalize', 'clean'] },
        strength: { type: 'string', enum: ['light', 'medium', 'strong'] },
        clipId: { type: 'string' },
        ids: { type: 'array', items: { type: 'string' } },
        voiceIds: { type: 'array', items: { type: 'string' } },
        markers: { type: 'boolean' },
        every: { type: 'number' },
        depth: { type: 'number' },
        fade: { type: 'number' },
        target: { type: 'number' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'search_stock',
    description: 'Бесплатные стоковые видео и фото (Pexels, Pixabay; нужен ключ стока от пользователя). query — лучше по-английски. Возвращает прямые url для download_media.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        kind: { type: 'string', enum: ['video', 'image'] },
        count: { type: 'number' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
);

TOOLS.push(
  {
    name: 'remove_fillers',
    description: 'Вырезать слова-паразиты и мычание («э-э», «ну», «типа», «как бы», um, uh…) со смыканием; длинная музыка не режется. Без clipIds — выделенные клипы или вся основная дорожка. words — свой список вместо стандартного (можно фразы из двух слов). Конкретные слова по смыслу — transcribe words:true и cut.',
    input_schema: {
      type: 'object',
      properties: {
        clipIds: { type: 'array', items: { type: 'string' } },
        words: { type: 'array', items: { type: 'string' } },
        language: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'reframe',
    description: 'Автокадр: перевести ролик в format (без него — подогнать под текущий кадр), удерживая человека в кадре. Видео и картинки во весь кадр (без clipIds — все такие) заполняют кадр и по оси, где не помещаются, плавно едут за человеком (ключи x или y). Текст и элементы остаются на своих долях кадра — проверь их через view_frames.',
    input_schema: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['9:16', '16:9', '1:1', '4:5'] },
        clipIds: { type: 'array', items: { type: 'string' } },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'make_shorts',
    description: 'Нарезать шортсы: каждый отрезок segments (секунды таймлайна) — ОТДЕЛЬНЫЙ проект, текущий не меняется; они откроются кнопками под ответом. vertical=true — вертикаль с автокадром, captions=true — субтитры по речи. Отрезки (3–6 самых цепляющих) выбирай по transcribe: законченная мысль с цепляющим началом, 15–60 с, границы — на границах фраз.',
    input_schema: {
      type: 'object',
      properties: {
        segments: {
          type: 'array',
          items: { type: 'object', properties: { from: { type: 'number' }, to: { type: 'number' }, title: { type: 'string' } }, required: ['from', 'to'], additionalProperties: false },
        },
        vertical: { type: 'boolean' },
        captions: { type: 'boolean' },
        language: { type: 'string' },
      },
      required: ['segments'],
      additionalProperties: false,
    },
  },
  {
    name: 'dub',
    description: 'Дубляж: озвучить phrases (время таймлайна) на дорожку «Дубляж» точно по времени. Фразы — из transcribe, переведённые с тем же временем и по возможности той же длины. voice — голос нужного языка, как у speak. Оригинальная речь приглушается: original=0.12 — множитель громкости (0 — выключить); originalIds — расшифрованные клипы с оригинальной речью, чтобы не приглушить лишнее. Длинная фраза ускоряется до 1.5×; не влезшие вернутся в cut — сократи их и повтори.',
    input_schema: {
      type: 'object',
      properties: {
        phrases: { type: 'array', items: { type: 'object', properties: { from: { type: 'number' }, to: { type: 'number' }, text: { type: 'string' } }, required: ['from', 'to', 'text'], additionalProperties: false } },
        voice: { type: 'string' },
        speed: { type: 'number' },
        original: { type: 'number' },
        originalIds: { type: 'array', items: { type: 'string' } },
      },
      required: ['phrases'],
      additionalProperties: false,
    },
  },
  {
    name: 'generate_image',
    description: 'Нарисовать картинку в медиа проекта (около минуты) — только то, чего нет на стоках и не сделать элементом. Нет доступного генератора — вернётся ошибка с подсказкой, передай её пользователю. prompt — подробно по-английски: сюжет, стиль, свет, композиция; текст на картинке не проси. aspect по умолчанию — как у проекта. Со start картинка сразу встаёт на таймлайн во весь кадр на duration=4 с.',
    input_schema: {
      type: 'object',
      properties: {
        prompt: { type: 'string' },
        aspect: { type: 'string', enum: ['portrait', 'landscape', 'square'] },
        name: { type: 'string' },
        start: { type: 'number' },
        duration: { type: 'number' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'style_memory',
    description: 'Заметки о вкусе пользователя; приходят в <style> во всех будущих проектах. action:"save" — notes: весь новый текст до 1500 знаков (прежнее плюс новое), коротко: шрифты, цвета, оформление субтитров, темп склеек, любимые переходы и эффекты, что пользователь не любит. action:"learn" — описание оформления текущего проекта, для заметок.',
    input_schema: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['save', 'learn'] }, notes: { type: 'string' } },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'variants',
    description: 'Варианты монтажа на выбор (2–3, заметно разные по идее). Для каждого: внеси правки → variants {action:"save", name (1–3 слова), note (идея)} — вариант запоминается, проект возвращается к началу твоего хода. В итоге проект исходный, а пользователь выбирает вариант кнопками под ответом.',
    input_schema: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['save'] }, name: { type: 'string' }, note: { type: 'string' } },
      required: ['action', 'name'],
      additionalProperties: false,
    },
  },
);

TOOLS.push(
  {
    name: 'guide',
    description: 'Справочник монтажа с числами; тему открывай один раз за разговор. cuts — склейки, ритм; transitions — выбор перехода; motion — анимация; typography — титры, субтитры, безопасные зоны; shorts — вертикальные ролики, удержание; sound — звук, музыка; color — цвет; story — структура, отбор кусков.',
    input_schema: { type: 'object', properties: { topic: { type: 'string', enum: ['cuts', 'transitions', 'motion', 'typography', 'shorts', 'sound', 'color', 'story'] } }, required: ['topic'], additionalProperties: false },
  },
  {
    name: 'sfx',
    description: 'Звуковой эффект на аудиодорожку в момент start: whoosh — под переход, за 0.1–0.3 с до стыка; impact — удар на акцент; riser — нарастание перед моментом; swish, pop, click, ding, glitch. volume=0.8.',
    input_schema: { type: 'object', properties: { kind: { type: 'string', enum: ['whoosh', 'swish', 'impact', 'riser', 'pop', 'click', 'ding', 'glitch'] }, start: { type: 'number' }, volume: { type: 'number' } }, required: ['kind', 'start'], additionalProperties: false },
  },
  {
    name: 'video_tools',
    description: 'Видеоклип clipId. "scenes" — разрезать по сменам планов (threshold=0.3, диапазон 0.05–0.9; меньше — чувствительнее). "detach_audio" — звук в отдельный аудиоклип, видео немое; края звука и картинки двигаются отдельно (J- и L-склейки). "freeze" — стоп-кадр в момент at на duration секунд, остальное на дорожке сдвигается.',
    input_schema: { type: 'object', properties: { action: { type: 'string', enum: ['scenes', 'detach_audio', 'freeze'] }, clipId: { type: 'string' }, threshold: { type: 'number' }, at: { type: 'number' }, duration: { type: 'number' } }, required: ['action', 'clipId'], additionalProperties: false },
  },
);

export const TOOL_NAMES = TOOLS.map((t) => t.name);
