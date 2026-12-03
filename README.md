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

## Локальный запуск

Откройте четыре терминала в корне проекта.

Терминал 1 — Chain A (`chainId = 31337`):

```powershell
npm run node:a
```

Терминал 2 — Chain B (`chainId = 31338`):

```powershell
npm run node:b
```

Терминал 3 — деплой в обе сети:

```powershell
npm run deploy:a
npm run deploy:b
```

Адреса печатаются в терминал и сохраняются локально в `deployments/chainA.json` и
`deployments/chainB.json`. Эти файлы не предназначены для коммита: после перезапуска
локальных нод контракты нужно задеплоить заново.

Терминал 4 — сквозная проверка и replay-атака:

```powershell
npm run check:replay
```

Ожидаемый финал:

```text
PASS: transaction reverted with 'Already processed'
```

## Тесты

```powershell
npm test
npm run typecheck
```

## Как работает контракт

1. `sendMessage` вычисляет `messageId` и публикует `MessageSent`.
2. `messageId` — это `keccak256(abi.encode(...))` от обеих сетей и контрактов,
   отправителя, nonce и payload.
3. Relayer считывает событие и подписывает байты `messageId`.
4. `receiveMessage` заново вычисляет ID, восстанавливает адрес подписанта через ECDSA
   и сравнивает его с `trustedRelayer`.
5. После успеха `processedMessages[messageId]` становится `true`. Повторный вызов
   с теми же данными завершается ошибкой `Already processed`.

## Trust assumptions

Прототип предполагает честный единственный relayer. Он не может изменить уже подписанное
сообщение, но может задержать или цензурировать доставку, а при компрометации ключа —
подписывать ложные сообщения. Практические улучшения: multisig/validator set, threshold
signatures, light-client verification или ZK proofs, finality confirmations и rate limits.
