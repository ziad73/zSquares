<div align="center">

# zSquares

### Multiplayer Cells

A real-time multiplayer cell-claiming game with a pixel-art arcade feel.

Create a room, share the link, and race your friends to claim the board.

![zSquares game screenshot](docs/screenshot.png)

[Demo](#demo) · [Features](#features) · [Getting Started](#getting-started) · [How to Play](#how-to-play) · [Socket.IO Protocol](#socketio-protocol) · [Project Structure](#project-structure)

![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A520.11-339933?logo=node.js&logoColor=white)
![Socket.IO](https://img.shields.io/badge/Socket.IO-4.x-010101?logo=socket.io&logoColor=white)
![Express](https://img.shields.io/badge/Express-5.x-000000?logo=express&logoColor=white)
![License](https://img.shields.io/badge/License-ISC-blue)

</div>

## Overview

**zSquares** is a small full-stack multiplayer game built around real-time state
synchronization with Socket.IO. Players create or join a game, then claim empty
cells on a shared grid. The server owns the game state, so every player sees the
same board, colors, scores, and final result.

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
- Live player list and score board
- Instant claim feedback and periodic state synchronization
- Winner and tie results when the board is full
- Game-over screen with **View Board** and **Leave Game** actions
- Leave confirmation while a game is in progress
- Active games clean up a leaver's cells; finished games preserve the final board
- Responsive layout for desktop, tablet, and mobile
- Accessible native `<dialog>` popups
- No frontend framework or build step

## Tech Stack

| Layer     | Technology                                  |
| --------- | ------------------------------------------- |
| Runtime   | Node.js 20.11+                              |
| Server    | Express 5, Socket.IO 4                      |
| Frontend  | Vanilla JavaScript, HTML, CSS               |
| Storage   | In-memory `Map` (no database)               |
| Typography| Self-hosted Press Start 2P and VT323 fonts   |

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) **20.11 or newer**
- npm

### Install and run

```bash
git clone https://github.com/ziad73/zSquares.git
cd zSquares
npm install
npm run dev
```

Open <http://localhost:3000> in your browser.

### Production mode

```bash
npm start
```

Set a custom port with the `PORT` environment variable:

```bash
PORT=4000 npm start
```

### Scripts

| Command       | Description                                      |
| ------------- | ------------------------------------------------ |
| `npm run dev` | Start the server with Node.js watch mode         |
| `npm start`   | Start the server normally                        |
| `npm run check` | Run syntax checks on the server and client    |
| `npm test`    | Alias for `npm run check`                        |

> There is currently no behavioral test suite configured. `npm test` runs the
> syntax checks used during development.

## How to Play

1. Open the app and choose **New Game**.
2. Pick a board size and player count, then create the game.
3. Share the generated link or game ID with the other players.
4. Click or tap any empty cell to claim it for your color.
5. When every cell is claimed, the player with the most cells wins.

### Rules

- The first player to claim a cell owns it; cells cannot be overwritten.
- All players can claim cells at any time — there are no turns.
- The game ends when the board is full.
- The player with the most claimed cells wins.
- If two or more players tie for the highest score, the result is a tie.
- Leaving an active game clears that player's cells for the remaining players.
- Leaving a finished game keeps the final board available to the remaining players.
- A finished game does not accept new players.
- When the last active player leaves, the game is removed from memory.

## Architecture

The server is authoritative:

- Games live in an in-memory `Map` keyed by a generated UUID.
- Player sessions map each Socket.IO connection to its game, color, and player number.
- The server validates every claim and assigns colors, so clients cannot spoof
  ownership.
- The mover receives an immediate `update`; the server also broadcasts the full
  game state to each room every 500 ms.
- When the last cell is claimed, the server marks the game `finished` and emits
  `gameOver` to the room.
- Finished games keep their final roster and board so results stay stable when
  players leave.

## Socket.IO Protocol

### Client → Server

| Event    | Payload                 | Purpose                                      |
| -------- | ----------------------- | -------------------------------------------- |
| `create` | `{ cells, players }`    | Create a new game                            |
| `join`   | `{ gameId }`            | Join a game by ID                            |
| `play`   | `{ gameId, cellId }`    | Claim a cell                                 |
| `leave`  | —                       | Leave the current game without disconnecting |

### Server → Client

| Event        | Payload                          | Purpose                                      |
| ------------ | -------------------------------- | -------------------------------------------- |
| `connected`  | `{ clientId }`                   | Initial connection handshake                 |
| `create`     | `{ game }`                       | Game created                                 |
| `createError`| `{ message }`                    | Invalid create request                       |
| `join`       | `{ game }`                       | Join succeeded or room state changed         |
| `joinError`  | `{ message }`                    | Game missing, full, or already finished      |
| `update`     | `{ game }`                       | Board/player state update                    |
| `gameOver`   | `{ game }`                       | The board is full and the game has ended     |
| `leaveError` | `{ message }`                    | Leave request could not be processed         |
| `left`       | `{ gameId, gameDeleted }`        | Leave confirmed; `gameDeleted` is a boolean  |

### Game object

```js
{
  id: "uuid",
  cells: 20,
  maxPlayers: 4,
  clients: [
    { clientId: "socket-id", color: "hsl(...)", number: 1, left?: true }
  ],
  state: {
    // cellId: player color
    0: "hsl(...)",
    3: "hsl(...)"
  },
  colors: ["hsl(...)", "hsl(...)"],
  nextPlayerNumber: 2,
  finished: false
}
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
│   └── app.js
├── package.json
├── package-lock.json
└── README.md
```

## Limitations

This project is intentionally small and keeps all state in memory:

- Games are lost when the server restarts.
- The app is designed for a single server process, not horizontal scaling.
- There is no account system, persistence layer, or matchmaking service.
- There is no rate limiting or production hardening yet.

For a production deployment, move game/session state to a shared store such as
Redis and add authentication, rate limiting, and structured logging.

## Contributing

Contributions and suggestions are welcome.

1. Fork the repository.
2. Create a feature branch: `git checkout -b feature/my-change`
3. Make your changes and run `npm test`.
4. Commit your work and open a pull request.

For larger changes, please open an issue first so the approach can be discussed.

## Fonts and License

The code is released under the **ISC License** (see `package.json`).

Press Start 2P and VT323 are distributed under the SIL Open Font License. Their
license files are included in [`app/fonts/`](app/fonts/).

## Repository

<https://github.com/ziad73/zSquares>
