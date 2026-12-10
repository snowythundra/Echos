# 🎙️ Echos — site de chamadas de voz estilo Discord

O **Echos** é um site de comunidade com **chat de texto e chamadas de voz de verdade**,
feito para você hospedar no seu próprio PC e usar com seus amigos. Interface igual à
imagem de referência: servidores numa barra horizontal no topo, canais de texto e voz
na esquerda, chat no centro e lista de membros na direita.

## O que tem aqui

- **Login e cadastro** — cada amigo cria a própria conta (usuário + senha).
- **Banco de dados SQLite** — TUDO fica salvo em `data/echos.db`: usuários, servidores,
  canais e mensagens. Desligou o PC e ligou de novo? Continua tudo lá.
- **Conta de administrador** — pode criar servidor, criar canal, renomear canal, excluir canal e
  renomear servidor. Isso é verificado no servidor (não só na tela): quem não é admin
  recebe erro `403` ao tentar. Um servidor novo já nasce com `#geral`, `#bate-papo` e
  `Sala de encontro`, e fica salvo no banco.
- **Chat em tempo real** — mensagens salvas no banco e entregues na hora via Socket.io.
- **Voz de verdade (WebRTC)** — entrar num canal de voz abre uma chamada de áudio entre
  os participantes (mesh peer-to-peer), com mudo, silenciar, indicador de quem está
  falando e timer da chamada. Funciona na mesma rede (localhost / Wi-Fi de casa).
- **Tela da chamada (estilo Discord)** — clicar num canal de voz abre a tela da
  chamada no lugar do chat: uma grade com um tile pra cada pessoa na call, com
  avatar e nome. Clicar num canal de texto volta pro chat e a call continua
  rolando em segundo plano (o painelzinho na sidebar continua lá); clicar no
  canal de voz de novo, ou em “Ver chamada”, volta pra tela da chamada. O timer
  da chamada aparece no painel e na tela da chamada.
- **Câmeras (WebRTC, de verdade)** — dentro da call, clica no botão 📹 (no painel
  da sidebar ou na tela da chamada) pra ligar a câmera. O tile do seu avatar
  vira o seu vídeo, no mesmo lugar; quando desliga, volta a ser avatar. Todo
  mundo na call vê as câmeras na mesma grade, com anel verde em quem está falando.
- **Compartilhamento de tela** — dentro da call, clica no botão 🖥️ no painel de voz
  ou na tela da chamada e escolhe a tela, janela ou aba pra compartilhar. A tela
  aparece como um tile grande na mesma grade da chamada, junto com as câmeras
  (com o nome de quem está compartilhando), e nunca mais cobre o chat. Clica no
  botão de novo, ou em “Parar compartilhamento” no navegador, pra encerrar.
  > ⚠️ **Pra ver a tela ou as câmeras, precisa estar dentro da mesma call.** Quem está só no
  > chat vê o aviso “Tela de fulano — entra na call pra assistir”, mas o vídeo
  > só chega por WebRTC pra quem entrou na Sala de encontro / Modo foco.
  > ⚠️ **Limitação da voz:** é WebRTC mesh com um servidor STUN público do Google. Em
  > redes diferentes (amigos fora da sua casa, atrás de NAT/CGNAT) a conexão pode falhar.
  > Para jogar com amigos de fora, o jeito mais simples é usar **Tailscale** (rede
  > privada gratuita) ou liberar a porta 3000 no roteador (port forwarding). Nada aqui é
  > "voz simulada": se o áudio não conectar, a tela mostra os participantes, mas não
  > toca som — e o README deixa isso claro.

## Requisitos

- **Node.js LTS (versão 22.5 ou mais nova)** — o projeto usa o `node:sqlite`, que já vem
  dentro do Node. Não precisa instalar Visual Studio nem ferramentas de compilação.
- Windows, Linux ou Mac.

## Como instalar no Windows (passo a passo)

1. Baixe e instale o **Node.js LTS** em https://nodejs.org (botão "LTS", marque a opção
   de adicionar ao PATH durante a instalação).
2. Abra o **Prompt de Comando** (ou PowerShell) dentro da pasta do projeto.
3. Instale as dependências:
   ```bat
   npm install
   ```
4. Inicie o servidor:
   ```bat
   npm start
   ```
5. Abra o navegador em **http://localhost:3000**

Na primeira execução o banco é criado automaticamente (`data/echos.db`) já com
o servidor **Echos** e os canais vazios — sem membros falsos e sem mensagens.
Seus amigos criam as próprias contas em “Criar conta”.

> Se você já rodou a versão antiga: é só substituir os arquivos e rodar
> `npm start` de novo — o servidor apaga sozinho os membros falsos, as
> mensagens antigas e os servidores Clube lunar e Estúdio. Se preferir
> começar 100% do zero, pare o servidor, apague `data/echos.db` e inicie
> de novo.

## Login de administrador (inicial)

A conta de admin é criada na primeira execução com o usuário/senha que você
definir nas variáveis de ambiente `ADMIN_USER` / `ADMIN_PASS` — **não coloque
a senha aqui no README nem no GitHub.**

> 🔴 **Troque a senha assim que entrar!** Clique no seu nome no canto inferior
> esquerdo → ícone da chave (🔑) → digite a senha atual e a nova.

Seus amigos entram em **“Criar conta”** na tela de login — não precisam da senha de admin.

## Como seus amigos acessam

- **Na mesma casa / Wi-Fi:** descubra o IP do seu PC (no Prompt: `ipconfig`, procure
  "Endereço IPv4", ex: `192.168.0.10`) e passe `http://192.168.0.10:3000` para eles.
  Se o Windows perguntar, libere o Node.js no firewall.
- **De fora de casa:** use Tailscale (recomendado) ou libere a porta 3000 no roteador.
  Lembre-se: quem está na internet precisa de `http://SEU-IP-PUBLICO:3000`.

## Onde fica o banco e como fazer backup

- Banco: **`data/echos.db`** (um único arquivo SQLite).
- **Backup:** pare o servidor (`Ctrl+C`) e copie o arquivo `data/echos.db` para outro
  lugar. Para restaurar, é só colocar o arquivo de volta na pasta `data/`.
- O arquivo `.db` **não vai para o Git** (está no `.gitignore`) — o `.zip` do projeto
  também não inclui o banco: na primeira execução um banco novo é criado do zero.

## Configurações (variáveis de ambiente)

| Variável | Padrão | Para que serve |
|---|---|---|
| `PORT` | `3000` | Porta do servidor |
| `JWT_SECRET` | *(definir antes de iniciar)* | Segredo dos tokens de login — **defina um valor próprio e secreto** |
| `ADMIN_USER` | *(definir antes de iniciar)* | Usuário do admin criado na primeira execução |
| `ADMIN_PASS` | *(definir antes de iniciar)* | Senha do admin criado na primeira execução |

Exemplo no Windows (PowerShell):
```powershell
$env:PORT=8080; $env:JWT_SECRET="uma-frase-bem-secreta"; npm start
```

## Estrutura do projeto

```
echos-pc/
├── server.js          # Express + Socket.io + SQLite + auth + API REST + admin
├── package.json       # dependências e script "start"
├── public/
│   ├── index.html     # tela de login + layout do Echos
│   ├── style.css      # tema roxo escuro
│   └── app.js         # chat, canais, admin e voz (WebRTC)
├── data/
│   └── echos.db       # criado na primeira execução (não vai no zip)
├── README.md
└── .gitignore
```

## API (resumo)

- `POST /api/register` e `POST /api/login` — auth (token JWT, senha com bcrypt).
- `GET /api/servers` · `POST /api/servers` *(admin — criar servidor)* · `PATCH /api/servers/:id` *(admin)*.
- `GET /api/servers/:id/channels` · `POST /api/servers/:id/channels` *(admin)*.
- `PATCH /api/channels/:id` *(admin — renomear)* · `DELETE /api/channels/:id` *(admin)*.
- `GET /api/channels/:id/messages` · `POST /api/channels/:id/messages`.
- `POST /api/change-password` — trocar a própria senha.
- Socket.io: `chat:message`, `join-channel`, `voice:join`, `voice:leave`,
  `voice:signal` (sinalização WebRTC), `voice:muted`, `voice:speaking`,
  `voice:screen-started` / `voice:screen-stopped`,
  `voice:camera-started` / `voice:camera-stopped`.

## Problemas comuns

- **"npm não é reconhecido"** → o Node.js não foi instalado ou o terminal foi aberto
  antes da instalação. Feche e reabra o terminal.
- **"EADDRINUSE / porta em uso"** → já tem um Echos rodando, ou outra coisa na porta
  3000. Use `PORT=3001 npm start` (ou feche o outro).
- **Microfone não funciona** → o navegador pede permissão de microfone. No `localhost`
  funciona; se acessar pelo IP da rede, use `http://` (rede local) — o Chrome pode
  exigir HTTPS em alguns casos; aí o jeito é acessar via `localhost` no PC host ou
  usar Tailscale (que dá HTTPS/local seguro).
- **Amigo não ouve ninguém na voz** → veja a seção de voz acima (NAT/rede diferente).
  Teste primeiro com duas abas no mesmo PC: deve funcionar.
