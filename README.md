<div align="center">

# zSquares

### Multiplayer Cells

A real-time multiplayer cell-claiming game with a pixel-art arcade feel.

Create a room, share the link, and race your friends to claim the board.

![zSquares game screenshot](docs/screenshot.png)

[Demo](#demo) · [Features](#features) · [Getting Started](#getting-started) · [How to Play](#how-to-play) · [System Design](#system-design) · [Project Structure](#project-structure)

![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A520.11-339933?logo=node.js&logoColor=white)
![Socket.IO](https://img.shields.io/badge/Socket.IO-4.x-010101?logo=socket.io&logoColor=white)
![Express](https://img.shields.io/badge/Express-5.x-000000?logo=express&logoColor=white)
![License](https://img.shields.io/badge/License-ISC-blue)

</div>

## Overview

**zSquares** is a small full-stack multiplayer game built around real-time state
synchronization with Socket.IO. Players create or join a game, then claim empty
cells on a shared grid. The server keeps the live game state in Redis, so every
player sees the same board, colors, scores, and final result. A per-tab session
token lets a reload or brief disconnect rejoin the same player.

The interface is built with vanilla JavaScript and CSS, a responsive grid, and a
pixel-art theme with self-hosted arcade fonts.

## Demo

[![zSquares gameplay demo](docs/demo.gif)](https://github.com/ziad73/zSquares/raw/main/docs/demo.mp4)

_Silent, looping preview. Click the demo to open the full-quality MP4._

> GitHub does not render repository-hosted MP4 files inline, so the README uses a
> GIF preview. The MP4 is available at [`docs/demo.mp4`](docs/demo.mp4).

## Features

- Real-time board updates over Socket.IO
- Create games with **1–200 cells** and **1–8 players**
- Join with a game ID or a full share link
- Color-coded players with a stable server-assigned palette
- Live player list and score board, including away and left players
- Instant claim feedback and periodic state synchronization
- Winner and tie results when the board is full
- Game-over screen with **View Board** and **Leave Game** actions
- Leave confirmation while a game is in progress
- Active games clean up a leaver's cells; finished games preserve the final board
- Per-tab session tokens with a 60-second reconnect grace window
- Reload or brief disconnect resumes the same player, color, and cells
- Duplicate-tab takeover returns the older tab to the lobby
- Redis-backed live state with expiry and cleanup for abandoned data
- Responsive layout for desktop, tablet, and mobile
- Accessible native `<dialog>` popups and polite status announcements
- No frontend framework or build step

## Tech Stack

| Layer      | Technology                                 |
| ---------- | ------------------------------------------ |
| Runtime    | Node.js 20.11+                             |
| Server     | Express 5, Socket.IO 4                     |
| Frontend   | Vanilla JavaScript, HTML, CSS              |
| Storage    | Redis 7 (live state only, no history)      |
| Typography | Self-hosted Press Start 2P and VT323 fonts |

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) **20.11 or newer**
- npm
- Docker (for the bundled Redis helper) or a Redis 7 server

### Install and run

```bash
git clone https://github.com/ziad73/zSquares.git
cd zSquares
npm install
npm run redis:up
npm run dev
```

`npm run redis:up` starts a `redis:7-alpine` container named `zsquares-redis` on
port `6379`. If Redis is already running elsewhere, skip that command and point
`REDIS_URL` at it instead.

Open <http://localhost:3000> in your browser.

### Configuration

| Variable             | Default                     | Purpose                                       |
| -------------------- | --------------------------- | --------------------------------------------- |
| `PORT`               | `3000`                      | HTTP port                                     |
| `REDIS_URL`          | `redis://localhost:6379`    | Redis connection URL                          |
| `RECONNECT_GRACE_MS` | `60000`                     | How long an away player keeps their slot      |
| `SWEEP_INTERVAL_MS`  | `1000`                      | Grace-expiry sweep interval                   |
| `EMPTY_GAME_TTL_MS`  | `600000`                    | TTL for games that nobody joins               |
| `CLEANUP_INTERVAL_MS` | `60000`                    | Stale-game and orphan-session cleanup interval |

`REDIS_URL` can include credentials, for example
`redis://:<password>@localhost:6379`.

### Production mode

```bash
npm start
```

Set a custom port with the `PORT` environment variable:

```bash
PORT=4000 npm start
```

The server exits at startup if it cannot reach Redis.

### Scripts

| Command                  | Description                                         |
| ------------------------ | --------------------------------------------------- |
| `npm run dev`            | Start the server with Node.js watch mode            |
| `npm start`              | Start the server normally                           |
| `npm run check`          | Run syntax checks on the server and client          |
| `npm test`               | Run syntax checks and the integration suite         |
| `npm run redis:up`       | Start local Redis on port 6379                      |
| `npm run redis:down`     | Stop local Redis                                    |
| `npm run redis:test:up`  | Start a disposable test Redis on port 6380          |
| `npm run redis:test:down`| Stop the test Redis                                 |

The integration suite needs a dedicated Redis because it flushes that database:

```bash
npm run redis:test:up
npm test
npm run redis:test:down
```

It uses `TEST_REDIS_URL` (default `redis://localhost:6380/0`). Do not point it at
a Redis instance that holds data you care about.

## How to Play

1. Open the app and choose **New Game**.
2. Pick a board size and player count, then create the game.
3. Share the generated link or game ID with the other players.
4. Click or tap any empty cell to claim it for your color.
5. When every cell is claimed, the player with the most cells wins.
6. If you reload or briefly lose your connection, return within 60 seconds to
   reclaim your color and cells.

### Rules

- The first player to claim a cell owns it; cells cannot be overwritten.
- All players can claim cells at any time — there are no turns.
- The game ends when the board is full.
- The player with the most claimed cells wins.
- If two or more players tie for the highest score, the result is a tie.
- Leaving an active game clears that player's cells for the remaining players.
- Leaving a finished game keeps the final board available to the remaining players.
- A finished game does not accept new players.
- When the last active player leaves, the game is deleted.
- A disconnected player is shown as **away** and keeps their slot, color, and
  cells for 60 seconds. In an active game, if they do not return, those cells are
  freed.
- A player who leaves a finished game is shown as **left**; the final board stays
  available until the last active player leaves.
- Reusing a tab's session token in another connection takes over the session and
  returns the older tab to the lobby.
- Games that are created but never joined expire after 10 minutes by default.
  Abandoned sessions and finished games with no remaining players are cleaned up
  as well.
- There are no accounts and no durable match history.

## Architecture

The server is authoritative, and Redis holds the live state:

- A game consists of a metadata hash, a clients hash, and a board-state hash
  under `zsquares:game:{id}`. The `zsquares:games` set lists live game IDs.
- Each tab generates a UUID token in `sessionStorage` and sends it in the
  Socket.IO handshake. A session hash maps that token to a game, color, player
  number, socket, and reconnect deadline; a sorted set tracks those deadlines.
- Join/resume, claim, disconnect, and leave run as atomic Lua scripts, so
  concurrent claims and joins stay consistent. The first claim wins with
  `HSETNX`.
- The server assigns colors and player numbers and validates every cell. The
  claiming client gets an immediate `update`; every room also receives a full
  state broadcast every 500 ms.
- On disconnect, the player is marked away and keeps their slot, color, and
  cells for `RECONNECT_GRACE_MS` (60 seconds by default). A sweeper finalizes
  expired players in small batches. On boot, existing sessions are marked away
  with a fresh grace window.
- When the same token connects again, it takes over the session. The server
  notifies and disconnects the old socket, and the older tab returns to the
  lobby with a new token.
- When the last cell is claimed, the game is marked `finished` and `gameOver`
  is emitted to the room. The final roster and board stay available until the
  last active player leaves.
- Games that are never joined receive a TTL. A periodic cleanup pass removes
  stale game IDs, empty games, finished games with only left players, and
  sessions or clients whose game no longer exists.
- Socket.IO rooms remain in the single Node.js process. No Redis adapter is
  used because the app is intentionally single-instance.

## System Design

The system runs as one Node.js process that serves the app and handles all
Socket.IO traffic. Redis is the live source of truth for game metadata and game
state. Player sessions and reconnect deadlines are also stored in Redis. State
is not durable: finished and abandoned data expires rather than becoming a
match history.

```mermaid
flowchart TB
    subgraph Browsers["Players' browsers"]
        A["Player A<br/>vanilla JS client"]
        B["Player B<br/>vanilla JS client"]
    end

    subgraph Node["Single Node.js process"]
        HTTP["HTTP server"]
        EX["Express<br/>(static app/)"]
        IO["Socket.IO<br/>(events + rooms)"]
        ROOMS[("Socket.IO rooms<br/>keyed by gameId")]
        STORE["Game store<br/>Lua + TTL"]
        SWEEP["Sweeper<br/>grace + cleanup"]
        BC["Broadcaster<br/>every 500 ms"]

        HTTP --- EX
        HTTP --- IO
        IO --- ROOMS
        IO --- STORE
        BC --> STORE
        SWEEP --> STORE
    end

    subgraph Redis["Redis (source of truth)"]
        GM[("Game metadata<br/>game:{id}")]
        GS[("Game state<br/>game:{id}:state")]
    end

    A <-->|"HTTP + WebSocket"| HTTP
    B <-->|"HTTP + WebSocket"| HTTP
    STORE <--> Redis

    classDef store fill:#1b2740,stroke:#5be38a,color:#e8f0ff;
    class ROOMS,GM,GS store;
```

## Project Structure

```text
.
├── app/
│   ├── fonts/
│   │   ├── OFL-PressStart2P.txt
│   │   ├── OFL-VT323.txt
│   │   ├── press-start-2p.woff2
│   │   └── vt323.woff2
│   ├── favicon.svg
│   ├── index.html
│   ├── index.js
│   └── style.css
├── docs/
│   ├── demo.gif
│   ├── demo.mp4
│   └── screenshot.png
├── server/
│   ├── app.js
│   ├── redis.js
│   └── store.js
├── test/
│   ├── helpers.js
│   └── server.test.js
├── .env.example
├── package.json
├── package-lock.json
└── README.md
```

## Limitations

This project is intentionally small:

- Redis is required. The server exits at startup if it cannot connect.
- The app is designed for a single server process, not horizontal scaling.
  Socket.IO rooms are in-process and are rebuilt when clients reconnect.
- Live state only: there is no account system, durable history, replay, or
  matchmaking service. Finished and abandoned data expires.
- The session token identifies a browser tab, not a user. Anyone with the token
  can take over that session, so it is not an authentication mechanism.
- There is no rate limiting or production hardening yet.

A production deployment would need authentication, rate limiting, structured
logging, and a Socket.IO adapter if more than one server instance is required.

## Contributing

Contributions and suggestions are welcome.

1. Fork the repository.
2. Create a feature branch: `git checkout -b feature/my-change`
3. Make your changes and run `npm test`.
4. Commit your work and open a pull request.

The test suite expects the disposable Redis started by
`npm run redis:test:up`. For larger changes, please open an issue first so the
approach can be discussed.

## Fonts and License

The code is released under the **ISC License** (see `package.json`).

Press Start 2P and VT323 are distributed under the SIL Open Font License. Their
license files are included in [`app/fonts/`](app/fonts/).

## Repository

<https://github.com/ziad73/zSquares>
