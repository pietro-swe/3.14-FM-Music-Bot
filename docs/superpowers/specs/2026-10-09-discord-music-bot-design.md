# Bot de Música para Discord — NestJS + Necord

## Contexto

Bot de música para Discord, em projeto novo em `/home/pietro-swe/dev/personal/projects/discord-music-bot`. Escopo fechado: tocar URLs do YouTube, fila (adicionar, remover o último, remover por posição, listar), pausar/retomar e pular. Nada além disso.

**Decisões já tomadas com o usuário:**
- Stack: NestJS + Necord (viável). Áudio via **yt-dlp + ffmpeg** dentro do processo e tocado pelo `@discordjs/voice` (sem Lavalink).
- `/remove` sem argumento remove o **último item adicionado**; `/remove posicao:N` remove a posição N.
- `/pause` e `/resume` são comandos separados.
- Incluir `/queue` (somente leitura) para listar a fila com as posições.
- Deploy em **Docker**.
- Fila vazia: o bot fica no canal e **desconecta após 5 min de inatividade**.

**Restrições técnicas relevantes (verificadas):**
- Desde 01/03/2026 o Discord só aceita voz com E2EE (protocolo **DAVE**). O `@discordjs/voice` ≥ 0.19 já traz suporte (`daveEncryption: true` por padrão) via `@snazzah/davey`. Esse pacote é devDependency do voice, então **precisa ser instalado explicitamente**.
- `@discordjs/voice` exige **Node ≥ 22.12**.
- O yt-dlp atual precisa de um runtime JS para extrair do YouTube. Como o container já tem Node, usar `--js-runtimes node`. Validar isso no build.

## Arquitetura

**Aplicação standalone (sem servidor HTTP):** o `main.ts` usa `NestFactory.createApplicationContext(AppModule)` no lugar de `NestFactory.create`. Não há porta exposta, controllers nem `@nestjs/platform-express`, que é removido das dependências. O Necord funciona normalmente num application context, porque o client do discord.js faz login no bootstrap dos módulos. Ativar `app.enableShutdownHooks()` para que o SIGTERM do Docker destrua as conexões de voz e o client.

```
src/
  main.ts                     # createApplicationContext + enableShutdownHooks (sem listen)
  app.module.ts               # ConfigModule + NecordModule.forRootAsync + MusicModule
  music/
    music.module.ts
    music.commands.ts         # slash commands (Necord), finos: validam o contexto e delegam
    music.service.ts          # Map<guildId, GuildPlayer>; ponto de entrada das operações
    guild-player.ts           # 1 por guild: VoiceConnection + AudioPlayer + GuildQueue + idle timer
    guild-queue.ts            # classe pura da fila (sem I/O), 100% testável
    youtube.service.ts        # yt-dlp: validar URL, buscar metadados, criar stream de áudio
    youtube-url.ts            # função pura de validação/normalização da URL
    track.ts                  # type Track { url, title, durationSec, requestedBy }
    dto/play.dto.ts           # @StringOption url (required)
    dto/remove.dto.ts         # @IntegerOption posicao (optional, min 1)
```

**Responsabilidades:**
- **`GuildQueue`** (puro): `enqueue(track)`, `dequeue()`, `removeLast()`, `removeAt(pos1Based)`, `list()`, `size`, `clear()`. Guarda só as **próximas** faixas; a faixa atual fica no `GuildPlayer`. As posições são 1-based e se referem às próximas (a atual não pode ser removida, para isso existe `/skip`).
- **`YoutubeService`**:
  - `resolve(url)`: `yt-dlp --dump-single-json --no-playlist --js-runtimes node <url>`, que devolve `Track`. Erro claro quando o vídeo é inválido, privado ou indisponível.
  - `createStream(url)`: o processo `yt-dlp -f bestaudio --no-playlist -o - <url>` envia o áudio por pipe para `ffmpeg -i pipe:0 -vn -c:a libopus -b:a 128k -ar 48000 -ac 2 -f ogg pipe:1`. Retorna `{ stream, kill() }`. Saída em Ogg/Opus, para usar `createAudioResource(stream, { inputType: StreamType.OggOpus })` sem precisar de encoder Opus em JS.
  - Usa `child_process.spawn` (sem shell, URL passada como argumento, sem injeção).
- **`youtube-url.ts`**: aceita `youtube.com/watch?v=`, `youtu.be/`, `music.youtube.com/watch`, `youtube.com/shorts/`. Rejeita o resto antes de chamar o yt-dlp.
- **`GuildPlayer`**:
  - Faz `joinVoiceChannel` (com `selfDeaf: true`), cria o `AudioPlayer` e aguarda `entersState(Ready, 20s)`.
  - No `AudioPlayerStatus.Idle`, mata o processo anterior e toca a próxima faixa. Se a fila estiver vazia, inicia o timer de 5 min, que é cancelado no próximo `play`.
  - Expõe `play(track)` (toca na hora se ocioso, senão enfileira), `skip()` (`player.stop()`, e o Idle avança), `pause()`, `resume()`, `remove(pos?)`, `snapshot()` (atual + próximas), `destroy()`.
  - Se uma faixa falhar (erro no `player.on('error')` ou falha do yt-dlp/ffmpeg), avisa no canal de texto do último `/play` e pula para a próxima.
  - `VoiceConnectionStatus.Disconnected` (bot expulso ou canal apagado): tenta reconectar por 5s e, se não conseguir, chama `destroy()`, que remove a instância do `MusicService`.
- **`MusicService`**: cria o `GuildPlayer` sob demanda e o remove no `destroy`. Regras de acesso:
  - `/play`: o usuário precisa estar num canal de voz. Se o bot já estiver em outro canal da guild, retorna erro.
  - Controles (`skip`, `pause`, `resume`, `remove`): o usuário precisa estar no **mesmo** canal de voz do bot.
- **`MusicCommands`**: `@SlashCommand` + `@Options()` com DTOs. `/play` usa `deferReply()`, porque o yt-dlp leva alguns segundos. Erros de validação respondem `ephemeral`.

## Comandos

| Comando | Comportamento |
|---|---|
| `/play url:<link>` | Valida, resolve metadados, toca agora ou adiciona ao fim da fila ("Adicionado na posição N") |
| `/pause` | Pausa a faixa atual (erro se nada estiver tocando ou se já estiver pausada) |
| `/resume` | Retoma (erro se não estiver pausada) |
| `/skip` | Pula a faixa atual |
| `/remove [posicao]` | Sem argumento: remove o último adicionado. Com posição: remove a N-ésima das próximas |
| `/queue` | Mostra "Tocando agora" e a lista numerada das próximas (truncada em ~20, com "+X faixas") |

## Dependências

Sem `@nestjs/platform-express`. Pacotes: `@nestjs/core @nestjs/common @nestjs/config necord discord.js @discordjs/voice @snazzah/davey` + Vitest (padrão do Nest CLI 12). Intents: `Guilds` e `GuildVoiceStates`.

Env (`.env`, com `.env.example` versionado): `DISCORD_TOKEN`, `DISCORD_DEV_GUILD_ID` (opcional, passado em `development: [id]` do Necord para registrar os comandos na hora em uma guild de teste).

## Docker

- `Dockerfile` multi-stage com base `node:24-slim`: a etapa de build roda `pnpm install` e `pnpm build`. A etapa de runtime instala `ffmpeg` e `python3` via apt, baixa o binário `yt-dlp` das releases oficiais (com versão fixada via ARG) e roda `node dist/main.js`.
- `docker-compose.yml` com `env_file: .env` e `restart: unless-stopped`, **sem `ports`** (não há HTTP).
- `.dockerignore`.

## Ordem de implementação

1. `pnpm dlx @nestjs/cli new discord-music-bot --package-manager pnpm` e `git init`. Salvar este design em `docs/superpowers/specs/2026-10-09-discord-music-bot-design.md`. Remover o controller e o service de exemplo, desinstalar `@nestjs/platform-express` (e `@types/express`, `supertest`, `test/app.e2e-spec.ts`) e trocar o `main.ts` para `createApplicationContext`.
2. **TDD** de `GuildQueue` (enqueue, dequeue, removeLast, removeAt nos limites, posição inválida) e de `youtube-url.ts`.
3. `YoutubeService` (resolve + createStream), com teste unitário do parse do JSON do yt-dlp usando o `spawn` mockado.
4. `GuildPlayer` e `MusicService`, com testes unitários do `MusicService` usando um `GuildPlayer` fake (Vitest) (regras de acesso e ciclo de vida).
5. `MusicCommands` + DTOs, e `AppModule` com `NecordModule.forRootAsync`.
6. Dockerfile, compose, `.env.example` e README curto (criar o app no Developer Portal, escopos `bot` e `applications.commands`, permissões Connect/Speak/Send Messages).

## Verificação

- `pnpm test`: testes unitários da fila, da URL, do parse do yt-dlp e do `MusicService` passando.
- `pnpm build` e `pnpm lint` sem erros.
- Ao subir, o log não mostra nenhum "Nest application successfully started" em porta HTTP, e o `docker compose ps` não lista nenhuma porta.
- `docker compose build` e, dentro do container, `yt-dlp --version`, `ffmpeg -version` e um `yt-dlp --dump-single-json --js-runtimes node <url de teste>` funcionando.
- **E2E manual** num servidor de teste (com `DISCORD_DEV_GUILD_ID`), via `docker compose up`:
  1. `/play` com uma URL, e o bot entra e toca o áudio.
  2. `/play` com mais 3 URLs, e `/queue` mostra as posições 1–3.
  3. `/remove posicao:2`, e `/queue` mostra que a faixa certa saiu.
  4. `/remove` sem argumento, e a última adicionada sai.
  5. `/pause`, depois `/resume` (o áudio para e volta), e `/skip` avança.
  6. URL inválida ou não-YouTube recebe erro ephemeral. Comando de controle vindo de fora do canal do bot é recusado.
  7. Deixar a fila acabar: o bot sai após 5 min. Um `/play` antes disso cancela o timer.

## Revisão: áudio sem recodificação + limites do container

- `resolve` marca `Track.hasOpusAudio` quando existe um formato só de áudio em Opus (`acodec=opus`, `vcodec=none`).
- Com Opus: `yt-dlp -f bestaudio[acodec=opus] -o -` → `StreamType.WebmOpus`, sem ffmpeg.
- Sem Opus: o pipeline original (yt-dlp → ffmpeg libopus → `StreamType.OggOpus`).
- `docker-compose.yml`: `cpus: 1`, `mem_limit: 512m`.
- Medido no container (música de 3:33): o CPU total por música caiu de ~6,3 s para ~4,5 s. O que resta é dominado pelo yt-dlp (~2,2 s só no `resolve`), concentrado no início de cada música.

## Revisão: playlists

- `parseYoutubeUrl` reconhece `youtube.com/playlist?list=...` (e `music.youtube.com`). `watch?v=...&list=...` continua sendo só o vídeo.
- `/play` com playlist: `yt-dlp --flat-playlist --playlist-end 30` (~2 s) enfileira até 30 faixas de uma vez (`GuildPlayer.playMany`). A resposta avisa quando a playlist foi cortada.
- Em segundo plano, uma faixa por vez, o `GuildPlayer` busca os detalhes completos (`resolve`) das faixas ainda na fila e as substitui por identidade (`GuildQueue.replace`), o que libera o caminho Opus sem recodificação.
- `VideoUnavailableError` (vídeo privado, removido etc.): a faixa sai da fila com aviso "⏭️ Pulei ...". Outras falhas (timeout) mantêm a faixa, que toca pelo caminho com ffmpeg.
- Medido no container: ~2,4 s por faixa, então os 29 detalhes de uma playlist cheia ficam prontos em ~70 s, bem antes de serem necessários.
