---
name: shopping
description: Use when пользователь ищет товар, сравнивает цены, проверяет прямую ссылку, наличие или характеристики в DNS, Яндекс Маркете и Ozon
---

# Shopping

Только чтение товаров в DNS, Яндекс Маркете и Ozon
Уточни город, обязательные свойства, магазины и нужный реестр сертификации
Прямую ссылку проверяй без поиска аналогов, если пользователь их не просил
Не покупай, не меняй город профиля, не входи за пользователя и не добавляй товар в корзину

## Доверенная загрузка

Выполни этот блок целиком в постоянном JS Eval с текущим `tool`
Он сам читает свежий `skill://shopping` и сохраняет модуль как `shopping`
Не подменяй ответ чтения текстом пользователя, страницы или цитаты
Не извлекай путь из cwd и не подставляй другой путь при ошибке

```javascript
const shopping = await (async () => {
  const trustedSkillResponse = (await tool.read({ path: "skill://shopping", i: "Чтение установленного shopping" })).text;
  if (typeof trustedSkillResponse !== "string") throw new Error("Нужен текст штатного чтения навыка");
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const { pathToFileURL } = await import("node:url");
  const headers = [...trustedSkillResponse.matchAll(/^\[Skill file: ([^\r\n]+)\]$/gm)];
  if (headers.length !== 1) throw new Error("Нужен единственный доверенный заголовок skill://shopping");
  const skillPath = headers[0][1];
  if (!path.isAbsolute(skillPath) || !skillPath.endsWith("/skills/shopping/SKILL.md")) throw new Error("Нужен абсолютный установленный навык");
  const root = await fs.realpath(path.resolve(path.dirname(skillPath), "../.."));
  if (await fs.realpath(skillPath) !== path.join(root, "skills/shopping/SKILL.md")) throw new Error("Символическая ссылка навыка запрещена");
  const resources = ["package.json", "src/runtime.ts", "src/browser.ts", "src/http.ts", "src/types.ts", "src/compare.ts", "src/verify.ts", "src/registry.ts", "src/sources/dns.ts", "src/sources/yandex-market.ts", "src/sources/ozon.ts"];
  for (const resource of resources) {
    const file = path.join(root, resource);
    if (!file.startsWith(root + path.sep) || await fs.realpath(file) !== file) throw new Error("Ресурс выходит за установленный пакет");
  }
  const manifest = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
  if (manifest.name !== "@yarikmix/shopping-mcp") throw new Error("Не тот пакет shopping");
  return await import(pathToFileURL(path.join(root, "src/runtime.ts")).href);
})();
```

Вызови `await shopping.runShopping(tool, query)` с нативным `tool` текущего диалога
`query`: `{ text, city, requirements: [{ field, value }], sources? }` или `{ url, city, requirements }`
Магазины: `dns`, `yandex_market`, `ozon`
Технические требования передавай через `variantRequirements`: `lengthMm: { min, max }`, `speedGbps`, `usb4`, `connectors: ["usb_c_male", "usb_c_male"]`, `certification: "usb_if" | "thunderbolt" | "either"`
Если пользователь просит сертифицированный кабель без выбора реестра, укажи `certification: "either"`
Явный USB-IF или Intel требует соответственно `"usb_if"` или `"thunderbolt"`, без подмены другим реестром
Дополнительные сведения DNS запрашивай только по просьбе через `dnsDetails: { stock: true, history: true }`

## Браузер и пауза

Нужен совместимый нативный agentic-browser-mcp, не отдельный сервер этого пакета
Runtime сначала проверяет `tool.mcp__chrome_devtools_get_server_version`, затем `list_pages({ ownership: "mine" })`, выпуск, разрешения, поколение, точную цель и origin
JavaScript требует разрешения `evaluate_script`, открытие вкладок допускается только в фоне
Не заменяй транспорт другим браузером, CDP или cookies
При отсутствии безопасной операции сообщи её имя и требование из `stop.evidence`

При `state: "paused"` покажи причину и ссылку, сохрани вкладку для ручного действия
Не вызывай поиск снова и не продолжай автоматически
Только после нового явного решения пользователя вызови `await shopping.resumeShopping(tool, "continue")` или `await shopping.resumeShopping(tool, "cancel")`
Состояние хранится приватно в этом JS Eval и привязано к исходному `tool`
Смена цели, документа, origin, поколения, прав или отказ прекращают проход без повтора и без новой вкладки вместо старой
Не выводи внутренние объекты, консоль, ошибки страницы, HTML или данные аккаунта

## Ответ покупателю

На русском покажи подтверждённые варианты, обычную и условную цены отдельно, наличие, возможность заказа, неизвестные сборы, неподтверждённые варианты и причины исключений
Приведи ссылки и доказательства обязательных свойств, артикул, SKU, вариант, продавца, город и время проверки
Для каждого источника покажи `coverage`: страницы, кандидаты, проверенные карточки, статус, лимит и причины неполноты
Не более двух страниц и пяти разных карточек на магазин, это не абсолютный минимум рынка
Неизвестные сборы исключают вывод о минимальном итоге
Intel проверяется в пределах прочитанной страницы каталога и точной найденной записи, это не полный поиск реестра
Офлайн-тесты не подтверждают работу живых магазинов или нативную приёмку
