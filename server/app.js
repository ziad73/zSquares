import express from 'express'
import { createServer } from 'node:http'
import { Server } from 'socket.io'
import path from 'node:path'

import { connectRedis } from './redis.js'
import { store } from './store.js' // CRUD atomic helper functions for redis store

const app = express()
const server = createServer(app) // the ONE server
const io = new Server(server) // Socket.IO upgrades this same server

const PORT = process.env.PORT || 3000
const clientDir = path.join(import.meta.dirname, '../app')

// Keep these in sync with the input limits in app/index.html and app/index.js.
const MAX_CELLS = 200
const MAX_PLAYERS = 8

// Serve index.html, index.js, style.css from /app
app.use(express.static(clientDir))

// Build a random, distinct palette: evenly spaced hues with a random start.
function makeColors(count) {
  const start = Math.random() * 360
  const step = 360 / count

  const colors = Array.from({ length: count }, (_, index) => {
    const hue = (start + index * step) % 360
    return `hsl(${hue.toFixed(1)}, 70%, 65%)`
  })

  // Shuffle so join order does not follow hue order.
  for (let i = colors.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const temp = colors[i]
    colors[i] = colors[j]
    colors[j] = temp
  }

  return colors
}

// Push the current room state to everyone in the game's room.
async function emitRoomGame(gameId) {
  const game = await store.getGame(gameId)
  if (game) io.to(gameId).emit('join', { game })
  return game
}

// Handle Socket.IO connections
io.on('connection', (socket) => {
  console.log(`connected: ${socket.id}`)

  // responded with clientId to the client
  socket.emit('connected', { clientId: socket.id })

  // create a new game
  socket.on('create', async ({ cells, players } = {}) => {
    try {
      if (await store.getSession(socket.id)) {
        socket.emit('createError', { message: 'You are already in a game' })
        return
      }

      const cellCount = Number(cells)
      const playerCount = Number(players)

      if (!Number.isInteger(cellCount) || cellCount < 1 || cellCount > MAX_CELLS) {
        socket.emit('createError', {
          message: `Cells must be between 1 and ${MAX_CELLS}`,
        })
        return
      }

      if (!Number.isInteger(playerCount) || playerCount < 1 || playerCount > MAX_PLAYERS) {
        socket.emit('createError', {
          message: `Players must be between 1 and ${MAX_PLAYERS}`,
        })
        return
      }

      const game = await store.createGame({
        cells: cellCount,
        maxPlayers: playerCount,
        colors: makeColors(playerCount),
      })

      console.log(`game created: ${game.id} (${cellCount} cells, ${playerCount} players)`)

      // responded with the game object to the client
      socket.emit('create', { game })
    } catch (error) {
      console.error(`create failed: ${error.message}`)
      socket.emit('createError', { message: 'Could not create game' })
    }
  })

  // join an existing game
  socket.on('join', async ({ gameId } = {}) => {
    try {
      // A connection can only be in one game at a time
      const existing = await store.getSession(socket.id)
      if (existing) {
        if (existing.gameId === gameId) {
          const game = await store.getGame(gameId)
          if (game) {
            socket.emit('join', { game })
          } else {
            socket.emit('joinError', { message: 'Game not found' })
          }
        } else {
          socket.emit('joinError', { message: 'You are already in another game' })
        }
        return
      }

      const result = await store.joinGame({
        gameId,
        identity: socket.id,
        clientId: socket.id,
      })

      if (!result.ok) {
        socket.emit('joinError', { message: result.error })
        return
      }

      // Put this socket in the game's room so we can broadcast to it
      socket.join(gameId)
      console.log(`joined: ${socket.id} -> ${gameId} as P${result.number} (${result.color})`)

      // Tell every player in the game's room (including the newcomer)
      await emitRoomGame(gameId)
    } catch (error) {
      console.error(`join failed: ${error.message}`)
      socket.emit('joinError', { message: 'Could not join game' })
    }
  })

  // claim a cell
  socket.on('play', async ({ gameId, cellId } = {}) => {
    try {
      const player = await store.getSession(socket.id)
      if (!player || player.gameId !== gameId) return

      const game = await store.getGame(gameId)
      if (!game) return

      const index = Number(cellId)
      if (!Number.isInteger(index) || index < 0 || index >= game.cells) return
      if (game.state[index]) return
      if (game.finished) return

      // First claim wins; the server uses its own color, not a client value.
      const result = await store.claimCell({
        gameId,
        cellId: index,
        color: player.color,
      })

      if (result === -1 || result === 0) return

      const updated = await store.getGame(gameId)
      if (!updated) return

      if (result === 2) {
        console.log(`game over: ${gameId}`)
        io.to(gameId).emit('gameOver', { game: updated })
        return
      }

      console.log(`play: P${player.number} claimed cell ${index} in ${gameId}`)

      // Instant feedback to the mover; the 500 ms interval broadcasts the
      // same state to the whole room.
      socket.emit('update', { game: updated })
    } catch (error) {
      console.error(`play failed: ${error.message}`)
    }
  })

  // Leave the current game without disconnecting the socket.
  socket.on('leave', async () => {
    try {
      const player = await store.getSession(socket.id)
      if (!player) {
        socket.emit('leaveError', { message: 'You are not in a game' })
        return
      }

      // Leave the room before notifying it so the leaver does not receive
      // the updated join event after the client resets to the lobby.
      socket.leave(player.gameId)
      const { gameDeleted } = await store.leaveGame({
        gameId: player.gameId,
        identity: socket.id,
      })

      socket.emit('left', { gameId: player.gameId, gameDeleted })
      console.log(`left: ${socket.id} -> ${player.gameId}`)

      if (!gameDeleted) await emitRoomGame(player.gameId)
    } catch (error) {
      console.error(`leave failed: ${error.message}`)
      socket.emit('leaveError', { message: 'Could not leave game' })
    }
  })

  socket.on('disconnect', async (reason) => {
    console.log(`disconnected: ${socket.id} (${reason})`)

    try {
      const player = await store.getSession(socket.id)
      if (!player) return

      const { gameDeleted } = await store.leaveGame({
        gameId: player.gameId,
        identity: socket.id,
      })

      if (!gameDeleted) await emitRoomGame(player.gameId)
    } catch (error) {
      console.error(`disconnect cleanup failed: ${error.message}`)
    }
  })
})

// Broadcast each active game's state to its room every 500 ms.
let broadcasting = false
setInterval(async () => {
  if (broadcasting) return
  broadcasting = true

  try {
    const games = await store.listGames()
    for (const game of games) {
      if (game.clients.length === 0) continue
      io.to(game.id).emit('update', { game })
    }
  } catch (error) {
    console.error(`broadcast failed: ${error.message}`)
  } finally {
    broadcasting = false
  }
}, 500)

try {
  await connectRedis()
  console.log('redis connected')
} catch (error) {
  console.error(`could not connect to redis: ${error.message}`)
  process.exit(1)
}

server.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`)
})
