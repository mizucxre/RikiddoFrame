// Инструменты, которые получает ИИ. Исполняет их сам редактор (интерфейс),
// сервер только передаёт вызов туда и ответ обратно.

const EDIT_DESCRIPTION = `Изменить проект. ops — массив операций; применяются по порядку и атомарно: если одна не прошла, не применяется ни одна.
Операции:
- {op:"add_clip", type, assetId?, start?, duration?, trackId?, id?, ...свойства} — для video/image/audio нужен assetId; без start клип встаёт в конец дорожки. Текст: text:{content, ...}. Элемент: component:{name, code, params, values}. Свой id можно задать, чтобы ссылаться на клип дальше в том же пакете.
- {op:"update_clip", id|ids, set:{...}} — любые свойства клипа. text, filters, crop и values сливаются с текущими. keyframes:{scale:null} убирает анимацию свойства.
- {op:"remove_clip", id|ids, ripple?} — с ripple следующие клипы этой дорожки сдвигаются влево.
- {op:"split_clip", id, at} — at в секундах таймлайна; id правой части вернётся в ответе.
- {op:"cut", ranges:[[from,to],...], ripple?, trackIds?} — вырезать промежутки времени со всех (или указанных) дорожек. ripple по умолчанию true: остальное смыкается. Все диапазоны одного вызова задаются во времени ДО вырезания.
- {op:"close_gaps", trackId?} — убрать пустоты на дорожке.
- {op:"add_track", kind:"video"|"audio", name?, position?:"top"|"bottom", id?}; {op:"update_track", id, set:{name, muted, hidden, locked}}; {op:"remove_track", id}
- {op:"set_project", width?, height?, fps?, background?, name?}
- {op:"add_from_library", libId, start, duration?, values?, trackId?, id?} — элемент или шаблон из библиотеки.
- {op:"apply_preset", libId, id|ids} — наложить пресет из библиотеки на клипы.
- {op:"add_effect", id|ids, libId, values?} или {op:"add_effect", id|ids, effect:{name, code, params, values}} — добавить клипу эффект кодом; {op:"remove_effect", id|ids, index?|name?} — убрать (без index и name — все).
- {op:"add_transition", id, type?, duration?} — настоящий переход от клипа id к следующему клипу встык на той же дорожке (crossfade, slideLeft, slideRight, slideUp, slideDown, zoomIn, zoomOut, blur). Клипы начинают перекрываться, следующий переезжает на дорожку выше; нужен запас исходника за краями клипов.
- {op:"add_marker", t, label}; {op:"set_markers", times:[...], replace?} — метки на линейке (например, доли ритма); {op:"clear_markers"}
В ответе — результат каждой операции (id новых клипов, куда встал клип) и ошибки кода элементов, если они падают при отрисовке.`;

export const TOOLS = [
  {
    name: 'get_project',
    description: 'Текущее состояние проекта: размеры, медиафайлы, дорожки, клипы. Состояние уже есть в каждом сообщении пользователя; вызывай, только если нужно свежее после своих правок или полные стили текста и код элементов (detail:"full").',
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
    description: 'Посмотреть готовые кадры проекта в указанные моменты времени (до 12). Возвращает картинку: один кадр или лист кадров с подписями времени. Используй, чтобы проверить вёрстку и анимацию после заметных визуальных правок.',
    input_schema: {
      type: 'object',
      properties: { times: { type: 'array', items: { type: 'number' }, description: 'секунды таймлайна' } },
      required: ['times'],
      additionalProperties: false,
    },
  },
  {
    name: 'view_media',
    description: 'Посмотреть, что внутри исходного видео или картинки: лист кадров из медиафайла. times — секунды исходника; либо count — сколько кадров взять равномерно по всей длине (по умолчанию 8).',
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
    description: 'Найти паузы (тишину) в звуке. С clipId возвращает отрезки во времени таймлайна — их можно сразу передать в операцию cut. С assetId — во времени исходника. noiseDb — порог тишины (по умолчанию -35), minDuration — минимальная длина паузы в секундах (по умолчанию 0.35), padding — сколько тишины оставить с каждого края паузы, чтобы не обрезать слова (по умолчанию 0.08).',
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
    description: 'Получить элемент библиотеки целиком (код, параметры, пресет) — когда нужно доработать сохранённую вещь, а не просто использовать её.',
    input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
  },
  {
    name: 'library_save',
    description: 'Сохранить в библиотеку, чтобы потом использовать без повторной работы. Проще всего — fromClipId: kind:"component" сохранит код и параметры клипа-элемента, kind:"preset" — стиль клипа (фильтры, анимации, оформление текста), kind:"effect" — эффект клипа (effectIndex — какой по счёту, по умолчанию первый). Либо передай содержимое явно: code+params(+duration) для component, code+params для effect и script, preset для preset, clips для template (клипы с относительным start и полем layer). С id обновляет существующую запись.',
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
    description: 'Скачать медиафайл из интернета в проект по прямой ссылке на картинку, видео или звук (ссылка на веб-страницу не подойдёт). Возвращает assetId — его можно сразу класть на таймлайн.',
    input_schema: {
      type: 'object',
      properties: { url: { type: 'string' }, name: { type: 'string', description: 'понятное имя файла' } },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'capture_screen',
    description: 'Запись экрана или окна. mode:"list" — список доступных окон и экранов; mode:"video" — записать duration секунд (до 120) и добавить в проект; mode:"image" — сделать снимок. source — id или часть названия из списка. Пользователь подтверждает каждую запись.',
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
    description: 'Выполнить сценарий — функцию function run(project, p, u), которая смотрит на проект и возвращает массив операций (тех же, что у edit); они применяются атомарно одним шагом отмены. project — как в get_project с detail:"full", плюс поля playhead и selection. Передай libId сохранённого сценария или code. Используй для однотипной массовой правки (на каждый клип, на каждую склейку) и для новых команд, которые стоит сохранить в библиотеку (library_save kind:"script").',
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
    description: 'Озвучить текст голосом и добавить запись в медиа проекта. voice: встроенные офлайн-голоса ru-dmitri, ru-irina, ru-denis, ru-ruslan, en-ryan, en-amy, en-lessac, а для других языков kk-issai, uk-tts, de-thorsten, es-davefx, fr-siwis, tr-dfki, zh-huayan (при первом использовании голос скачивается); облачные — openai:<имя> и eleven:<id>, если пользователь задал ключи. Без voice берётся голос по умолчанию. speed 0.5–2. С start запись сразу ставится на аудиодорожку с этой секунды. В ответе — assetId и длительность: по ней подгоняй длину титров и картинок.',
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
    description: 'Расшифровать речь в клипе (распознавание работает на компьютере пользователя). Возвращает фразы [начало, конец, текст] во времени таймлайна — по ним можно монтировать по смыслу: вырезать оговорки и повторы операцией cut, находить нужные места, писать титры. С words:true дополнительно вернёт каждое слово со временем — когда резать нужно точно по слову. language — russian, english и т. д. (по умолчанию язык из настроек).',
    input_schema: {
      type: 'object',
      properties: { clipId: { type: 'string' }, language: { type: 'string' }, words: { type: 'boolean' } },
      required: ['clipId'],
      additionalProperties: false,
    },
  },
  {
    name: 'add_captions',
    description: 'Сделать субтитры, идущие точно за голосом (подсвечивается произносимое слово). Без clipIds — для выделенных клипов со звуком или для всей основной дорожки. values — оформление элемента «Субтитры по речи»: perLine, color, highlight, stroke, upper, size, y. Возвращает id созданных клипов; слова лежат в values.words как JSON [[t0, t1, "слово"], ...] — так можно поправить ошибки распознавания через update_clip. С phrases ([{from, to, text}, ...] во времени таймлайна) ставит субтитры с твоим текстом вместо распознанного — так делается перевод: возьми фразы из transcribe, переведи текст, время оставь.',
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
    description: 'Работа со звуком. action:"beats" — найти темп и доли в музыке клипа clipId (времена на таймлайне; markers:true ставит метки на линейку, every — брать каждую N-ю долю); по долям расставляй склейки и акценты. action:"duck" — музыка тише под голос: на музыкальных клипах (ids, иначе определяются сами) появляются ключи громкости; voiceIds — клипы с речью (если не указать, речью считается всё остальное звучащее, включая звуковые эффекты — при них указывай voiceIds явно), depth — во сколько раз тише (по умолчанию 0.25), fade — плавность в секундах. action:"normalize" — выровнять громкость клипов ids (или всех) к уровню target в LUFS (по умолчанию -16). action:"clean" — убрать шум и гул из голоса: исходники клипов ids (или всей речи) заменяются копиями с чистым звуком; strength — light, medium (по умолчанию) или strong; эхо комнаты убирается лишь отчасти.',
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
    description: 'Поиск бесплатных стоковых видео и фото (Pexels, Pixabay; работает, если пользователь задал ключ стока). Запрос лучше писать по-английски. Возвращает список с прямыми ссылками url — подходящий вариант скачивай через download_media.',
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
    description: 'Вырезать слова-паразиты и мычание из речи («э-э», «ну», «типа», «короче», «как бы», um, uh, you know…); остальное смыкается, длинная музыка не режется. Без clipIds — выделенные клипы или вся основная дорожка. words — свой список вместо стандартного (можно фразы из двух слов). Возвращает, что вырезано; если нужно убрать конкретные слова по смыслу — вместо этого возьми transcribe с words:true и вырежи операцией cut.',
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
    description: 'Автокадр: перевести ролик в другой формат кадра так, чтобы человек остался в кадре. format — "9:16" (вертикальный), "16:9", "1:1" или "4:5"; без format клипы подгоняются под текущий кадр. Видео и картинки во весь кадр растягиваются на кадр, а по оси, где исходник не помещается, плавно едут за человеком (ключи x или y). Без clipIds — все клипы во весь кадр. Текст и элементы остаются на своих местах в долях кадра — после смены формата проверь их через view_frames.',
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
    description: 'Нарезать длинный ролик на короткие: каждый отрезок segments [{from, to, title}] (секунды таймлайна) становится ОТДЕЛЬНЫМ проектом, текущий проект не меняется. По умолчанию шортс вертикальный с автокадром (vertical:false — оставить формат) и с субтитрами по речи (captions:false — без них). Отрезки выбирай по расшифровке (transcribe): законченная мысль с цепляющим началом, 15–60 секунд, начало и конец — на границах фраз. Пользователь откроет готовые шортсы кнопками под твоим ответом.',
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
    description: 'Дубляж: озвучить фразы phrases [{from, to, text}, ...] (время таймлайна) и поставить их на отдельную дорожку «Дубляж» точно по времени. Оригинальная речь приглушается (original — во сколько раз, по умолчанию 0.12; 0 — выключить; originalIds — клипы с оригинальной речью, то есть те, что ты расшифровывал: укажи их, чтобы не приглушить лишнее). Порядок работы: transcribe → переведи каждую фразу, сохранив её время и стараясь уложиться в ту же длину → dub. voice — голос нужного языка (как у speak: ru-*, en-*, kk-issai, uk-tts, de-thorsten, es-davefx, fr-siwis, tr-dfki, zh-huayan, openai:<имя>, eleven:<id>). Слишком длинная фраза ускоряется до 1.5×; что всё равно не влезло, вернётся в cut — сократи эти фразы и повтори для них.',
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
    description: 'Нарисовать картинку по описанию (фон, иллюстрация, обложка, вставка) и добавить её в медиа проекта. Работает через аккаунт ChatGPT пользователя, его ключ OpenAI или бесплатный генератор, если он включён (если ничего из этого нет, вернётся ошибка с подсказкой — передай её пользователю); одна картинка — около минуты, поэтому рисуй только то, чего нет на стоках и что нельзя сделать элементом кодом. prompt — подробное описание по-английски: сюжет, стиль, свет, композиция; текст на картинке не проси. aspect — portrait, landscape или square (по умолчанию как у проекта). Со start картинка сразу встаёт на таймлайн во весь кадр на duration секунд (по умолчанию 4).',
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
    description: 'Память о вкусе пользователя — короткие заметки, которые приходят тебе в блоке <style> в каждом запросе всех будущих проектов. action:"save" — записать заметки целиком (notes — полный новый текст до 1500 знаков: то, что было, плюс новое; пиши коротко и по делу: шрифты, цвета, оформление субтитров, темп склеек, любимые переходы и эффекты, что пользователь не любит). action:"learn" — получить описание оформления текущего проекта, чтобы составить из него заметки. Сохраняй, когда пользователь просит запомнить или поправляет тебя по вкусу («шрифт не тот», «слишком быстро», «всегда делай так»).',
    input_schema: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['save', 'learn'] }, notes: { type: 'string' } },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'variants',
    description: 'Несколько вариантов монтажа на выбор. Порядок: внеси правки первого варианта → variants {action:"save", name, note} — вариант запомнится, а проект вернётся к состоянию на начало твоего хода; так же сделай следующие (2–3 варианта, заметно разных по идее). В конце проект останется в исходном состоянии, а под твоим ответом появятся кнопки вариантов — пользователь сам посмотрит и выберет. name — 1–3 слова, note — в чём идея варианта.',
    input_schema: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['save'] }, name: { type: 'string' }, note: { type: 'string' } },
      required: ['action', 'name'],
      additionalProperties: false,
    },
  },
);

export const TOOL_NAMES = TOOLS.map((t) => t.name);
