# Flowseal через SOCKS5

Compose запускает 3proxy и один из двух оригинальных Linux-движков. EXP и ALT13 взяты из Flowseal 1.10.4 и работают на `nfqws v72.9`. ALT14 взят из Flowseal 2.0.0-rc и работает на `nfqws2` из того же коммита, что и `winws2.exe` в релизе, `038c97e5819df10f8e8c22a2f1fffe57f2f7379b` (v1.0.7, Lua API 6).

- [Релиз Flowseal 1.10.4](https://github.com/Flowseal/zapret-discord-youtube/releases/tag/1.10.4)
- [Релиз bol-van/zapret v72.9](https://github.com/bol-van/zapret/releases/tag/v72.9)
- [Релиз Flowseal 2.0.0-rc](https://github.com/Flowseal/zapret-discord-youtube/releases/tag/2.0.0-rc)
- [Исходники nfqws2](https://github.com/bol-van/zapret2/tree/038c97e5819df10f8e8c22a2f1fffe57f2f7379b)

## Запуск

Нужны Docker Compose, Linux-контейнеры и поддержка NFQUEUE в ядре Docker. Compose создаёт отдельную bridge-сеть. Правила nftables и TCP timestamps действуют в сетевом пространстве контейнера.

3proxy принимает SOCKS5-подключения с авторизацией на `10805/tcp` и сообщает Xray доступный IPv4-адрес и порт UDP-реле из диапазона `40000–40063`. Обработка исходящего трафика по выбранной стратегии работает в том же контейнере.

На хосте zapret запустите в Linux-терминале эти команды. В первой строке укажите IPv4, доступный **с хоста Xray**. Пароль будет запрошен без вывода на экран. Для постоянной конфигурации эти переменные можно задать в локальном `.env`.

```bash
export SOCKS_UDP_ADVERTISE_ADDR=10.0.100.10
read -rs -p 'SOCKS5 password: ' SOCKS_UDP_PASSWORD
export SOCKS_UDP_PASSWORD
docker compose up -d --build
```

Для имени пользователя и пароля доступны латинские буквы, цифры, точка, дефис и подчёркивание. Имя пользователя по умолчанию `xray`, его можно изменить через `SOCKS_UDP_USERNAME`.

По умолчанию Compose выбирает ALT14. Для переключения задайте `STRATEGY=alt13` или `STRATEGY=exp` в `.env` рядом с `compose.yaml` и выполните `docker compose up -d --build`. `SOCKS_PORT` меняет опубликованный TCP-порт. `SOCKS_BIND_ADDR` задаёт адрес публикации TCP и UDP, по умолчанию `0.0.0.0`.

## UDP для 3x-ui на другом хосте

В 3x-ui укажите SOCKS outbound с адресом `SOCKS_UDP_ADVERTISE_ADDR`, TCP-портом `10805` (или `SOCKS_PORT`), именем и паролем. В правиле маршрутизации включите `tcp,udp`. Доступ между хостами должен пропускать и управляющее TCP-подключение, и UDP-диапазон. Если между ними есть VPN, используйте его адрес. SOCKS5-пароль в этом режиме передаётся без шифрования.

## Журналы

При запуске контейнер пишет выбранную стратегию, готовность NFQUEUE и UDP-адрес, который SOCKS5 сообщает Xray. Строки `[socks5] [tcp]` и `[socks5] [udp]` содержат адреса клиента и назначения, код результата, длительность и объём данных. `UDPMAP` с ненулевыми `in_bytes` и `out_bytes` подтверждает обмен датаграммами в обе стороны. Итоговая статистика также записывается при закрытии соединения. Обычный HTTPS-запрос через `curl` проверяет только TCP.

```bash
docker compose logs -f --tail=50 socks5
```

Для временного включения подробного журнала обработки пакетов выполните `NFQWS_DEBUG=1 docker compose up -d socks5`. Вернуть обычный журнал можно командой `NFQWS_DEBUG=0 docker compose up -d socks5`.

## Перенос и проверка

При сборке Dockerfile проверяет SHA-256 исходных архивов и запускает `--dry-run` на соответствующем Linux-движке для каждой стратегии. Парсер читает строку запуска из BAT, сохраняет порядок профилей и повторяющиеся параметры, заменяет ссылки на списки, Lua-файлы и payload путями в контейнере. Windows-фильтры портов задают порты для NFQUEUE. Windows-скрипты и программы при сборке и запуске не выполняются.

```powershell
docker compose run --rm --no-deps socks5 validate exp
docker compose run --rm --no-deps socks5 validate alt13
docker compose run --rm --no-deps socks5 validate alt14
```

Команда `validate` выводит движок, аргументы, диапазоны перехвата, размер и SHA-256 каждого используемого файла. Она запускает проверку `--dry-run` без установки правил nftables. Для ALT14 запуск Lua-функций и обработка пакетов проверяются при обычном запуске контейнера.

Игровые профили и диапазоны Game Filter пропускаются. Общие профили применяются без списков включения и исключения. `list-google.txt` выбирает отдельный профиль Google. Остальные домены обслуживает общий профиль.
