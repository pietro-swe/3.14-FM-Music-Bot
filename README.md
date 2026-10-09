# discord-music-bot

Bot de música para Discord que toca vídeos do YouTube por link. Feito com NestJS (aplicação standalone, sem servidor HTTP) + [Necord](https://necord.org). O áudio vem do `yt-dlp` e é tocado pelo `@discordjs/voice`, com criptografia de voz DAVE. Quando o YouTube já oferece o áudio em Opus (o caso comum), ele é repassado ao Discord sem recodificação; o `ffmpeg` só entra como fallback para vídeos sem Opus.

## Comandos

| Comando | O que faz |
|---|---|
| `/play url:<link>` | Toca o vídeo ou o adiciona ao fim da fila. Com link de playlist, enfileira até 30 músicas |
| `/pause` / `/resume` | Pausa e retoma a música atual |
| `/skip` | Pula a música atual |
| `/remove [posicao]` | Sem posição: remove a última música adicionada. Com posição: remove a música daquela posição |
| `/clear` | Limpa a fila inteira (a música atual continua tocando) |
| `/stop` | Para de tocar, limpa a fila e sai do canal de voz |
| `/queue` | Mostra a música atual e a fila numerada |

Os controles (`/pause`, `/resume`, `/skip`, `/remove`, `/clear` e `/stop`) só funcionam para quem está no mesmo canal de voz do bot. Com a fila vazia, o bot sai do canal após 5 minutos.

## Configurando o bot no Discord

1. Crie uma aplicação no [Developer Portal](https://discord.com/developers/applications). Em **Bot**, gere o token.
2. Em **OAuth2 → URL Generator**, marque os escopos `bot` e `applications.commands` e as permissões **Connect**, **Speak** e **Send Messages**. Abra a URL gerada para convidar o bot.
3. Copie `.env.example` para `.env` e preencha `DISCORD_TOKEN`. Em desenvolvimento, preencha também `DISCORD_DEV_GUILD_ID` com o ID do seu servidor de testes. Assim os comandos aparecem na hora, e não em até 1h.

## Rodando

Com Docker (recomendado):

```bash
docker compose up -d --build
docker compose logs -f
```

Localmente, para desenvolvimento, você precisa de Node ≥ 22.12, `ffmpeg` e `yt-dlp` no `PATH`:

```bash
pnpm install
pnpm start:dev
```

## Desenvolvimento

```bash
pnpm test   # testes unitários (Vitest)
pnpm lint   # oxlint
pnpm build
```

## Manutenção

O YouTube muda com frequência e, quando o `yt-dlp` para de funcionar, a solução costuma ser atualizá-lo. Para isso, troque `YTDLP_VERSION` e `YTDLP_SHA256` no `Dockerfile` (os valores ficam em `SHA2-256SUMS`, nas [releases do yt-dlp](https://github.com/yt-dlp/yt-dlp/releases)) e rode `docker compose up -d --build`.
