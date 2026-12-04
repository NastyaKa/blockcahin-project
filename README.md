# Cross-Blockchain Communication Prototype

Учебный прототип передачи подписанных сообщений между двумя локальными Ethereum-сетями.
Контракт в Chain A публикует событие, доверенный relayer подписывает `messageId`, а контракт
в Chain B проверяет подпись и не позволяет обработать тот же `messageId` повторно.

## Требования

- Node.js 22.13+ (проверено с Node.js 24)
- npm

## Установка

```powershell
npm install
npm run build
```

## Локальная проверка

Проверка всего прототипа занимает пару минут и требует пять терминалов в корне проекта.
Ноды (терминалы 1–2) и релейер (терминал 4) запускаются и остаются работать; команды
отправки и атаки выполняются в терминале 5.

Терминал 1 - Chain A (`chainId = 31337`, порт 8545):

```powershell
npm run node:a
```

Терминал 2 - Chain B (`chainId = 31338`, порт 8546):

```powershell
npm run node:b
```

Ожидание: список аккаунтов с 10000 ETH и строка
`Started HTTP and WebSocket JSON-RPC server at http://127.0.0.1:8545` (и 8546 во втором
терминале).

Терминал 3 - деплой в обе сети:

```powershell
npm run deploy:a
npm run deploy:b
```

Ожидание:

```text
chainA deployment complete
  chainId:          31337
  contract:         0x5FbDB2315678afecb367f032d93F642f64180aa3
  trusted relayer:  0x70997970C51812dc3A010C7d01b50e0d17dc79C8
  deployer:         0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
```

и аналогичный блок для `chainB` (chainId 31338, другой адрес контракта). Адреса
автоматически сохраняются в `deployments/chainA.json` и `deployments/chainB.json` -
вручную их никуда вставлять не нужно. Эти файлы не предназначены для коммита: после
перезапуска локальных нод контракты нужно задеплоить заново.

Терминал 4 - релейер (запустить после деплоя и оставить работать):

```powershell
npm run relayer
```

Ожидание:

```text
Relayer started
  Chain A  rpc http://127.0.0.1:8545  chainId 31337  bridge 0x…
  Chain B  rpc http://127.0.0.1:8546  chainId 31338  bridge 0x…
  Relayer  0x70997970C51812dc3A010C7d01b50e0d17dc79C8 (trustedRelayer on Chain B)
Listening for MessageSent events on Chain A...
```

Релейер слушает события `MessageSent` в Chain A, подписывает `messageId` ключом релейера
(Hardhat-аккаунт #1, тот же, что `deploy.ts` указывает как `trustedRelayer`) и отправляет
`receiveMessage` в Chain B. Сообщения, отправленные до запуска релейера, доставляются при
старте. Если по адресу нет контракта или ключ релейера не совпадает с `trustedRelayer`
контракта в Chain B, релейер откажется работать и напишет, что исправить.

Терминал 5 - отправка сообщения:

```powershell
npm run send:message -- "Hello Chain B!"
```

Ожидание в терминале 5:

```text
[Chain A] MessageSent
  sender:    0x90F79bf6EB2c4f870365E785982E1f101E93b906
  messageId: 0x…
  payload:   Hello Chain B!
  route:     chainA → chainB
  tx:        0x…
Waiting for the relayer to deliver it to Chain B...
[Chain B] delivered: processed=true
```

Ожидание в терминале 4 - три строки на каждое сообщение:

```text
[Chain A] MessageSent 0x… nonce=0 payload="Hello Chain B!" tx=0x…
[Relayer] signed 0x… with 0x70997970C51812dc3A010C7d01b50e0d17dc79C8
[Chain B] MessageReceived 0x… tx=0x… block=2 (processed=true)
```

Текст сообщения передаётся аргументом - можно отправить сколько угодно сообщений подряд,
`nonce` будет расти (0, 1, 2, …). Отправителя и маршрут тоже задают аргументами -
править файлы не нужно:

```bash
npm run send:message -- "Hello Chain B!"                      # отправитель - аккаунт #3 (по умолчанию)
npm run send:message -- --from 5 "Second message"             # отправитель - аккаунт #5
npm run send:message -- --from 0x90f79bf6eb2c4f870365e785982e1f101e93b906 "By address"
SEND_FROM=7 npm run send:message -- "From account 7"          # то же переменной окружения
```

Опции: `--from <индекс|адрес>` - отправитель на ноде Chain A (по умолчанию 3);
`--src <имя>` / `--dst <имя>` - какие файлы из `deployments/` использовать как
сеть-источник и сеть-получатель (по умолчанию `chainA` → `chainB`). Те же значения
можно задать переменными окружения `SEND_FROM` / `SEND_SRC` / `SEND_DST`, а `--help`
напечатает шпаргалку. Релейер слушает Chain A и доставляет в Chain B, поэтому сообщения
с другим `--src` пока никто не переносит.

Тот же терминал 5 - попытка replay-атаки: скрипт берёт calldata уже принятой транзакции
`receiveMessage` (подпись релеера внутри) и отправляет те же байты повторно от другого
аккаунта:

```powershell
npm run attack:replay
```

Ожидание:

```text
PASS: transaction reverted with 'Already processed'
```

Дополнительные проверки: `npm run check:replay` - та же replay-проверка одним скриптом,
без живого релейера; `npm test` - юнит-тесты контракта; `npm run typecheck` - TypeScript.

Если все шаги выше прошли - прототип работает: сообщение доставлено из Chain A в Chain B,
а повторная доставка того же `messageId` заблокирована контрактом.

### Адреса контрактов

Вручную адреса вставлять не нужно: `npm run deploy:a` / `npm run deploy:b` сохраняют их в
`deployments/chainA.json` и `deployments/chainB.json`, а релейер читает эти файлы сам.

Если адреса всё же нужно передать вручную (например, ноды запущены на другой машине) -
скопируй `.env.example` в `.env` и укажи `RELAYER_BRIDGE_A` / `RELAYER_BRIDGE_B`
(и при необходимости `RELAYER_RPC_A` / `RELAYER_RPC_B`).

## Проверка между разными сетями (Hardhat + Ganache)

Базовый сценарий поднимает две ноды одного и того же клиента Hardhat. Насколько прототип
работает «между разными сетями», лучше видно, если Chain B поднять другим клиентом -
Ganache: у него собственный набор аккаунтов и ключей, а релейер всё равно доставляет
сообщение. Ganache устанавливается вместе с зависимостями (`npm install`).

1. Терминал 1 - Chain A, как обычно: `npm run node:a`.
2. Терминал 2 - Chain B на Ganache (порт 8546, chainId 31338, свои аккаунты):

   ```powershell
   npm run node:b:ganache
   ```

3. Терминал 3: `npm run deploy:a`, затем `npm run deploy:b:ganache`. Последний
   компилирует совместимую с Ganache версию контракта (его EVM не знает опкодов
   Cancun из основной сборки), деплоит её, регистрирует адрес релейера с Chain A как
   `trustedRelayer` (аккаунта релейера на Ganache нет) и пополняет этот адрес
   1 ETH на Chain B - на чужой сети релейеру нужно платить за газ с того же адреса.
4. Терминал 4 - релейер, как обычно: `npm run relayer`.
5. Терминал 5: `npm run send:message -- "Hello Ganache!"` (опции `--from` работают
   как в базовом сценарии), затем `npm run attack:replay`.

Ожидания те же: `delivered: processed=true` и `PASS` от replay-атаки (причём в логе
Ganache виден `Revert reason: Already processed`). Обратите внимание на списки аккаунтов
в терминалах 1 и 2 - они разные: сети действительно независимые, и связывает их только
ключ релейера. Вернуться к двум нодам Hardhat: остановить Ganache, запустить
`npm run node:b` и задеплоить заново через `npm run deploy:b`.

## Как работает контракт

1. `sendMessage` вычисляет `messageId` и публикует `MessageSent`.
2. `messageId` - это `keccak256(abi.encode(...))` от обеих сетей и контрактов,
   отправителя, nonce и payload.
3. Relayer считывает событие и подписывает байты `messageId`.
4. `receiveMessage` заново вычисляет ID, восстанавливает адрес подписанта через ECDSA
   и сравнивает его с `trustedRelayer`.
5. После успеха `processedMessages[messageId]` становится `true`. Повторный вызов
   с теми же данными завершается ошибкой `Already processed`.

## Trust assumptions

Прототип предполагает честный единственный relayer. Он не может изменить уже подписанное
сообщение, но может задержать или цензурировать доставку, а при компроментации ключа -
подписывать ложные сообщения. Практические улучшения: multisig/validator set, threshold
signatures, light-client verification или ZK proofs, finality confirmations и rate limits.

## Testing & Data: benchmark

Запустите обе сети, задеплойте контракты и оставьте релейер запущенным.
В отдельном терминале выполните `npm run benchmark -- 20` (или 50/100).
Скрипт отправляет сообщения последовательно, измеряет время от вызова
sendMessage до первого наблюдения processedMessages=true на Chain B,
проверяет сохранённый payload и наличие ровно одного MessageReceived.
Опрос Chain B выполняется каждые 100 мс плюс время RPC. Таймаут — 60 с.
Avg/Min/Max рассчитываются только для успешных сообщений; ошибки учитываются
отдельно. CSV сохраняется в results/benchmark-<uuid>.csv.
Для replay-проверки после benchmark выполните `npm run attack:replay`.
Локальные измерения не отражают финальность или задержки публичных сетей.
